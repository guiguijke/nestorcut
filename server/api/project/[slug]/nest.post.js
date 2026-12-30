import { randomUUID } from 'node:crypto'
import { activateReservation, concurrentLimitError } from '~~/server/utils/localQuotaReservation'
import { assertServerProcessingAllowed } from '~~/server/utils/browserOnly'
import { assertExpectedProjectOwner } from '~~/server/utils/projectOwner'
import { computePolicy } from '~~/app/utils/computePolicy'
import { defineEventHandler, getCookie, readBody } from 'h3'
import { checkLocalJobSession, localJobSessionRef } from '~~/server/utils/localJobSession'
import { connectDB } from '~~/server/db/mongo'
import { DOMAINS } from '~~/server/core/domains'
import { enqueueNestingJob } from '~~/server/core/project/service'
import { browserDemo, browserDemoFiles } from '~~/server/core/project/browserDemo'
import { trackEvent } from '~~/server/tracking/add'
import { edgeShiftMm } from '~~/app/utils/spacingParams'
import { buildRotationAngles, readPieceRotation } from '~~/app/utils/rotationChoice'
import { effectiveSheets } from '~~/app/utils/sheetStock'
import { assertCanNest, assertCanNestDemo, assertSheetCountWithinMax, BROWSER_COMPUTE, browserWalksForTier, COMPUTE_TIERS, QUALITY_WALKS, getComputeProfile, getComputeTier, maxParallelNestsForTier, refundNestCharge, resolveComputeLocation, validateDirections, NEST_DIRECTIONS } from '~~/server/utils/entitlement'
import {
    DEMO_MAX_DIRECTIONS,
    DEMO_MAX_PARTS,
    DEMO_OWNER_ID,
    DEMO_PRIORITY,
    DEMO_TIME_BUDGET_SEC,
    DEMO_VCORES,
    resolveDemoWalks,
} from '../../../../shared/constants/demo.constants'
import { MAX_SHEET_FORMATS } from '../../../../shared/constants/payment.constants'

// Forme exacte des slugs de tôle importée (newSheetSlug, app/utils/
// sheetImportModel.js) : « sheet-<horodatage base 36>-<6 caractères base 36> ».
const SHEET_SHAPE_ID = /^sheet-[0-9a-z]{1,12}-[0-9a-z]{6}$/
// Borne de la distance au bord (mm), valeur absolue : au-delà, une faute de frappe.
const MAX_EDGE_DISTANCE_MM = 5000

export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId
    if (!userId) {
        throw createError({
            statusCode: 401,
            statusMessage: 'Unauthorized',
        })
    }
    assertExpectedProjectOwner(event)
    const db = await connectDB()
    const user = await db.collection('users').findOne({ id: userId })
    if (!user) {
        throw createError({
            statusCode: 401,
            statusMessage: 'Unauthorized',
        })
    }

    const projectSlug = getRouterParam(event, 'slug')

    trackEvent(event, 'request_nesting', {
        projectSlug: projectSlug,
    })

    // The shared demo project is nestable by everyone (its own free quota);
    // regular projects require ownership (404, never reveal existence).
    const config = useRuntimeConfig(event)
    const localDemo = projectSlug === browserDemo.slug && computePolicy(config.public).browserOnly
    const project = localDemo ? browserDemo : await db.collection('projects').findOne({
        slug: projectSlug,
        $or: [{ ownerId: userId, isDemo: { $ne: true } }, { ownerId: DEMO_OWNER_ID, isDemo: true }],
    })
    if (!project) {
        throw createError({
            statusCode: 404,
            statusMessage: 'Project not found',
        })
    }
    const isDemo = Boolean(project.isDemo)
    if (!localDemo && (isDemo || project.local !== true)) assertServerProcessingAllowed(event)

    const body = await readBody(event)
    /**
     * @type {{originFiles: {name: string, count: int}[], params: {height: float, width: float, space: float}}}
     **/
    const { files, params } = body

    const filteredFiles = files.filter((file) => file.count > 0)
    if (localDemo) {
        // A demo can neither point to private IndexedDB files nor duplicate
        // a source under the same key. Reject before touching quota or jobs.
        const allowed = new Set(browserDemoFiles.map(file => file.slug))
        if (files.some(file => !allowed.delete(file.slug))) {
            throw createError({ statusCode: 409, statusMessage: 'browser_only' })
        }
    }

    // Une liste invalide ne doit jamais élargir les orientations d'une pièce.
    const globalRotations = buildRotationAngles(params?.rotationCount)
    const parseFileRotations = (raw) => {
        if (raw == null) return globalRotations
        const parsed = readPieceRotation(raw)
        if (!parsed) {
            throw createError({
                statusCode: 400,
                statusMessage: 'Invalid rotation list (expected integer angles between 0 and 359).',
            })
        }
        return parsed
    }

    // P-m.7 / Q-m.3 (audit 2026-08-31) : count ENTIER ≥ 1 + plafond TOTAL
    // de pièces par job (le chemin démo plafonnait déjà via DEMO_MAX_PARTS ;
    // un count énorme sur un vrai projet explosait le PairMatrix moteur en
    // OOM — size*(size+1)/2 entrées).
    const MAX_TOTAL_PARTS = 10_000
    const normalizeCount = (raw) => Math.max(0, Math.floor(Number(raw) || 0))

    // Local file identifiers belong to IndexedDB only. For server-prepared
    // orders every source must belong to this project and its owner.
    const requestedSlugs = filteredFiles.map(file => file.slug)
    if (!project.local && (requestedSlugs.some(slug => typeof slug !== 'string' || !slug)
        || new Set(requestedSlugs).size !== requestedSlugs.length)) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid file identifier' })
    }
    const userDxfFilesDatabase = project.local ? [] : await db
        .collection('user_dxf_files')
        .find({
            projectSlug,
            ownerId: isDemo ? DEMO_OWNER_ID : userId,
            ...(isDemo ? { isDemo: true } : {}),
            slug: { $in: requestedSlugs },
        })
        .project({
            _id: 0,
            slug: 1,
            name: 1,
            purgedAt: 1,
            // Plan 2026-09-05 §1.2a : pré-contrôle de capacité (aire
            // gonflée par l'espacement) AVANT la charge de quota.
            polygonParts: 1,
        })
        .toArray()

    // Reject the whole request before revealing expiry or charging quota.
    if (!project.local) {
        const found = new Set(userDxfFilesDatabase.map(file => file.slug))
        if (found.size !== userDxfFilesDatabase.length || requestedSlugs.some(slug => !found.has(slug))) {
            throw createError({ statusCode: 404, statusMessage: 'File not found' })
        }
    }

    // Purge 24 h (D-PRV-10) : un fichier expiré (géométrie purgée) ne peut
    // plus être nesté — 409 explicite plutôt qu'un job raté opaque côté
    // worker. Les fichiers démo ne sont jamais purgés.
    if (!isDemo) {
        const expired = userDxfFilesDatabase.filter((file) => Boolean(file.purgedAt))
        if (expired.length > 0) {
            throw createError({
                statusCode: 409,
                statusMessage: `files_expired: ${expired.map((f) => f.name).join(', ')}`,
            })
        }
    }

    // Remplissage maximum : proportion par fiche (entier de 1 à 999) et option
    // `params.maxFill = { exact }`. Les deux vont ensemble, pour un projet « cet
    // appareil » seulement, sans tôle en quantité illimitée. Refus 400 AVANT toute
    // charge de quota, comme unlimited_sheet_local_only.
    const maxFillRefusal = (reason) =>
        createError({ statusCode: 400, statusMessage: reason, data: { reason } })
    const rawMaxFill = params?.maxFill
    const hasRatio = (file) => file?.ratio !== undefined && file?.ratio !== null
    const isRatioValue = (raw) => Number.isInteger(raw) && raw >= 1 && raw <= 999
    const maxFillOn = files.some(hasRatio) || (rawMaxFill !== undefined && rawMaxFill !== null)
    if (files.some(f => f?.maxFillPriority != null && (!hasRatio(f) || !isRatioValue(f.maxFillPriority)))) {
        throw maxFillRefusal('max_fill_invalid')
    }
    if (maxFillOn) {
        const validRatios = files.filter(hasRatio).every((file) => isRatioValue(file.ratio) && file.count === file.ratio)
        const validOption = rawMaxFill != null && typeof rawMaxFill === 'object' && !Array.isArray(rawMaxFill)
            && typeof rawMaxFill.exact === 'boolean'
        if (!validRatios || !validOption || !files.some(hasRatio)) throw maxFillRefusal('max_fill_invalid')
        if (isDemo || !project.local) throw maxFillRefusal('max_fill_local_only')
        if (Array.isArray(params.sheets) && params.sheets.some((sheet) => sheet?.unlimited === true)) {
            throw maxFillRefusal('max_fill_unlimited')
        }
    }
    const maxFill = maxFillOn ? { exact: rawMaxFill.exact } : null

    const fileMetadata = project.local
        ? // J-090 : projet 100 % client — aucun doc fichier côté serveur.
          // Slug opaque + compte + rotations ; le nom d'origine (s'il est
          // encore envoyé par un vieux client) est ignoré.
          filteredFiles
              .map((file) => ({
                  slug: String(file.slug || '').slice(0, 64),
                  count: normalizeCount(file.count),
                  rotations: parseFileRotations(file.rotation),
                  // Remplissage maximum : proportion de la fiche cochée (clé
                  // absente sinon, le document reste ce qu'il était).
                  ...(file.ratio != null ? { ratio: file.ratio } : {}),
                  ...(file.maxFillPriority != null && !maxFill?.exact ? { maxFillPriority: file.maxFillPriority } : {}),
              }))
              .filter((file) => file.count > 0 && file.slug)
        : userDxfFilesDatabase.map((file) => {
              const requestFile = filteredFiles.find((f) => f.slug === file.slug)
              return {
                  slug: file.slug,
                  simpleName: file.name.replace('.dxf', ''),
                  count: normalizeCount(requestFile?.count),
                  // Per-file override wins; otherwise apply the global rotation setting.
                  rotations: parseFileRotations(requestFile?.rotation),
              }
          }).filter((file) => file.count > 0)

    const totalPartsRequested = fileMetadata.reduce((sum, file) => sum + file.count, 0)
    if (fileMetadata.length > 0 && totalPartsRequested > MAX_TOTAL_PARTS) {
        throw createError({
            statusCode: 400,
            statusMessage: `Nestings are limited to ${MAX_TOTAL_PARTS} parts per job.`,
        })
    }

    if (isDemo) {
        const totalParts = fileMetadata.reduce((sum, file) => sum + file.count, 0)
        if (fileMetadata.length === 0 || totalParts === 0) {
            throw createError({
                statusCode: 400,
                statusMessage: 'Please request at least one demo part.',
            })
        }
        if (totalParts > DEMO_MAX_PARTS) {
            throw createError({
                statusCode: 400,
                statusMessage: `Demo nestings are limited to ${DEMO_MAX_PARTS} parts.`,
            })
        }
    }

    // Une tôle exploitable : largeur et hauteur finies > 0, count fini ≥ 1.
    // Même règle pour le nouveau format (les tôles invalides sont écartées)
    // et pour l'ancien (la tôle unique invalide est refusée en 400).
    const isValidSheet = (sheet) =>
        Number.isFinite(sheet.width) &&
        sheet.width > 0 &&
        Number.isFinite(sheet.height) &&
        sheet.height > 0 &&
        Number.isFinite(sheet.count) &&
        sheet.count >= 1
    const invalidSheetError = () =>
        createError({
            statusCode: 400,
            statusMessage: 'Please provide at least one valid sheet (width, height, count).',
        })

    // Identifiant d'une tôle importée (DXF) : une tôle à forme n'existe que
    // dans un projet « cet appareil » (la forme reste dans le navigateur).
    // Sur la démo ou un projet serveur il n'y a aucun dossier de forme à
    // retrouver : le refuser vaut mieux que d'imbriquer dans un rectangle
    // complet une tôle qui ne l'est pas. Un identifiant mal formé est REFUSÉ
    // plutôt qu'écarté : l'écarter ferait nicher dans le rectangle englobant,
    // c'est-à-dire sur du vide, sans rien dire à l'utilisateur.
    const checkedShapeId = (raw) => {
        if (isDemo || !project.local) {
            throw createError({
                statusCode: 400,
                statusMessage: 'imported_sheet_not_local',
                data: { reason: 'imported_sheet_not_local' },
            })
        }
        if (typeof raw !== 'string' || !SHEET_SHAPE_ID.test(raw)) {
            throw createError({
                statusCode: 400,
                statusMessage: 'invalid_sheet_shape_id',
                data: { reason: 'invalid_sheet_shape_id' },
            })
        }
        return raw
    }

    // Quantité illimitée dans les projets personnels. La démo garde ses
    // limites avant toute charge de quota. `false`
    // n'écrit rien : la clé n'existe même pas, le document reste ce qu'il était.
    const checkedUnlimited = (raw) => {
        if (typeof raw !== 'boolean') {
            throw createError({
                statusCode: 400,
                statusMessage: 'unlimited_sheet_invalid',
                data: { reason: 'unlimited_sheet_invalid' },
            })
        }
        if (!raw) return {}
        if (isDemo) {
            throw createError({
                statusCode: 400,
                statusMessage: 'unlimited_sheet_local_only',
                data: { reason: 'unlimited_sheet_local_only' },
            })
        }
        return { unlimited: true }
    }

    // Multi-sheet: the client sends params.sheets (list of sheet types with
    // their own dimensions and stock). Legacy clients send a single
    // width/height/sheetCount — normalized to the same shape. Demo nestings
    // accept the client's sheets exactly like regular projects (the demo is
    // a playground); the anti-abuse lives in the imposed compute profile and
    // the DEMO_MAX_PARTS cap, not in fixed geometry.
    let sheets = null
    if (Array.isArray(params.sheets) && params.sheets.length > 0) {
        sheets = params.sheets
            .map((sheet) => ({
                width: Number(sheet.width),
                height: Number(sheet.height),
                count: sheet.unlimited === true ? 1 : Math.floor(Number(sheet.count)),
                // Tôle importée d'un DXF : SEUL son identifiant opaque (le slug
                // du dossier IndexedDB du navigateur) peut arriver ici, jamais
                // un nom ni une forme. Absent pour une tôle rectangulaire : la
                // clé n'existe même pas, le document reste ce qu'il était.
                ...(sheet.shapeId != null ? { shapeId: checkedShapeId(sheet.shapeId) } : {}),
                ...(sheet.unlimited !== undefined ? checkedUnlimited(sheet.unlimited) : {}),
            }))
            .filter(isValidSheet)
        // Jamais de troncature muette : une tôle en trop serait perdue sans un mot.
        // 400 AVANT toute charge, comme too_many_sheets.
        if (sheets.length > MAX_SHEET_FORMATS) {
            throw createError({
                statusCode: 400,
                statusMessage: 'too_many_formats',
                data: { reason: 'too_many_formats', max: MAX_SHEET_FORMATS },
            })
        }
        if (sheets.length === 0) {
            throw invalidSheetError()
        }
    }

    // Spacing must be a finite non-negative number — validated explicitly on
    // the demo path too since it is a public free surface.
    const space = Number(params.space)
    if (params.space != null && (!Number.isFinite(space) || space < 0)) {
        throw createError({
            statusCode: 400,
            statusMessage: 'Please provide a valid spacing.',
        })
    }

    // Distance au bord de tôle (mm, négative = débordement admis). Absente ou
    // null : rien du tout (document du job identique à avant). Strictement un
    // nombre fini borné : une chaîne vide ou un texte ne devient jamais 0.
    // Démo : jamais (champ grisé à l'écran). Projet « cet appareil » : tel quel.
    // Projet « Nos serveurs » : le calcul se fait TOUJOURS dans le navigateur
    // (le worker Python ne fait que préparer le payload), donc il faut que le
    // calcul navigateur soit activé et qu'aucun fichier ne soit un DWG (conversion
    // serveur, jamais compatible). Refus 400 AVANT toute charge de quota.
    let edgeDistance = null
    let edgeForcesLocal = false
    if (params.edgeDistance != null) {
        const e = params.edgeDistance
        if (typeof e !== 'number' || !Number.isFinite(e) || Math.abs(e) > MAX_EDGE_DISTANCE_MM) {
            throw createError({
                statusCode: 400,
                statusMessage: 'edge_distance_invalid',
                data: { reason: 'edge_distance_invalid' },
            })
        }
        const localComputeOn =
            useRuntimeConfig(event).public.localComputeEnabled === true ||
            useRuntimeConfig(event).public.localComputeEnabled === 'true'
        if (isDemo || (!project.local && !localComputeOn)) {
            throw createError({
                statusCode: 400,
                statusMessage: 'edge_distance_local_only',
                data: { reason: 'edge_distance_local_only' },
            })
        }
        if (!project.local) {
            if (filteredFiles.some((f) => String(f.slug).toLowerCase().endsWith('.dwg'))) {
                throw createError({
                    statusCode: 400,
                    statusMessage: 'edge_distance_dwg',
                    data: { reason: 'edge_distance_dwg' },
                })
            }
            // Un bord égal à l'espacement ne change rien au calcul : il ne force
            // pas le navigateur (même règle que edgeShiftMm).
            if (edgeShiftMm(space, e) !== 0) edgeForcesLocal = true
        }
        edgeDistance = e
    }

    // ------------------------------------------------------------------
    // Plan 2026-09-05 §1.2a — pré-contrôle de capacité AVEC espacement.
    // Le test « tout tient sur une tôle » ignorait le gonflement
    // Minkowski : à 4 mm chaque fan occupe ~45 % de plus, le job partait
    // en bande et le moteur livrait hors tôle après 4 min (piège #6).
    // Ici : refus 422 immédiat, SANS consommer de quota, avec les trois
    // leviers de l'utilisateur. Les projets 100 % client (J-090) n'ont
    // pas de géométrie serveur — le navigateur applique le même contrôle
    // (capacityClient) avant de démarrer le calcul.
    // ------------------------------------------------------------------
    const normalizedSheets = sheets || [{
        width: Number(params.width),
        height: Number(params.height),
        count: Math.floor(Number(params.sheetCount) || 1),
    }]
    // Ancien format (sans `sheets[]`) : la tôle unique obéit à la même règle
    // que le nouveau — 400 AVANT toute charge. Sans cela, `width:'3_000'`
    // (NaN ici, 3000 pour le float() Python du worker) sautait le 422
    // capacité, et un `sheetCount` négatif partait au worker sans aucune
    // tôle. Un `sheetCount` absent, 0 ou illisible garde son défaut historique
    // (1) : la valeur contrôlée est celle qui est ENREGISTRÉE (cf. dbParams).
    if (!sheets && !isValidSheet(normalizedSheets[0])) {
        throw invalidSheetError()
    }
    // d6 : borne technique, tous paliers, démo comprise — avant le 422 et toute charge.
    // Les formats illimités se partagent la capacité restante après le stock.
    assertSheetCountWithinMax(normalizedSheets.reduce((sum, s) => sum + (s.unlimited ? 0 : Number(s.count) || 0), 0))
    if (!project.local) {
        const partsBySlug = new Map(
            userDxfFilesDatabase.map((f) => [f.slug, f.polygonParts || []]),
        )
        const rotationsBySlug = new Map(fileMetadata.map((f) => [f.slug, f.rotations]))
        const parts = []
        for (const file of filteredFiles) {
            const polys = partsBySlug.get(file.slug) || []
            for (const poly of polys) {
                parts.push({
                    coords: poly.coordinates,
                    count: normalizeCount(file.count),
                    // Rotations permises, comme la requête les porte (repli : quarts de tour).
                    rotations: rotationsBySlug.get(file.slug) || [0, 90, 180, 270],
                })
            }
        }
        if (parts.length > 0) {
            const { capacityReport } = await import('~~/app/composables/capacityClient')
            // Le worker et le calcul sur l'appareil jugent la capacité à
            // l'espacement INTERNE (demandé + marge de courbes) : le même
            // calcul ici, sur les mêmes polygonParts, évite une bande de jobs
            // acceptés puis refusés et remboursés.
            const { computeSpacingMargin, userMaxSpacing, f32AtOrBelow, itemFitsSheets } = await import('~~/app/composables/localPayloadBuilder')
            const curveMargin = computeSpacingMargin(
                filteredFiles.map((f) => ({ parts: partsBySlug.get(f.slug) || [] })), space)
            // Distance au bord réglée (d = bord − espacement demandé, la marge de
            // courbes s'annule) : le moteur reçoit une tôle décalée de d, comme dans
            // le constructeur du navigateur (arrondi par défaut au f32). Une tôle
            // active qui n'a plus de place (dimension moteur <= 0) : pas de
            // pré-contrôle, le worker refuse avec la valeur maximale.
            const d = edgeDistance === null ? 0 : edgeShiftMm(space, edgeDistance)
            const availableSheets = effectiveSheets(normalizedSheets)
            let engineSheets = availableSheets
            let skipCapacity = false
            if (d !== 0) {
                engineSheets = availableSheets.map((s) => ({
                    width: f32AtOrBelow(s.width - 2 * d),
                    height: f32AtOrBelow(s.height - 2 * d),
                    count: s.count,
                }))
                skipCapacity = engineSheets.some((s) => s.count > 0 && (s.width <= 0 || s.height <= 0))
                // Une pièce qui ne tient sur aucune tôle moteur active : pas de
                // pré-contrôle non plus, le worker refuse avec edge_too_large et la
                // valeur maximale, comme le navigateur. Même test que le
                // constructeur (itemFitsSheets) avec les rotations permises de
                // chaque fichier. Une fiche à plusieurs pièces (bloc) reste testée
                // pièce par pièce, sans son enveloppe : cela ne saute le
                // pré-contrôle que moins souvent, jamais à tort.
                if (!skipCapacity) {
                    const active = engineSheets.filter((s) => s.count > 0)
                    const inner = space + curveMargin
                    skipCapacity = parts.some((p) =>
                        !itemFitsSheets(p.coords, p.rotations, active, inner).fits)
                }
            }
            const cap = skipCapacity ? null : capacityReport(parts, engineSheets, space + curveMargin)
            if (cap && cap.refused) {
                // Levier « espacement max » à BORD FIXE : vraies tôles, bord interne
                // = demandé + marge (comme le constructeur du navigateur).
                const lever = d === 0
                    ? cap
                    : (capacityReport(parts, availableSheets, space + curveMargin, { edge: edgeDistance + curveMargin }) || cap)
                const totalMax = Object.values(cap.maxPartsAtSpacing || {})
                    .reduce((n, v) => n + Number(v || 0), 0)
                throw createError({
                    statusCode: 422,
                    statusMessage: 'capacity_exceeded',
                    data: {
                        unfit: {
                            reason: 'capacity',
                            ratio: cap.ratio,
                            sheetsNeeded: cap.sheetsNeeded,
                            maxPartsAtSpacing: totalMax,
                            ...userMaxSpacing(lever.maxSpacingForFitMm, curveMargin),
                        },
                    },
                })
            }
        }
    }

    let dbParams
    let charge
    let compute
    // R-1 : la route restitue les refus avant l'envoi au service. Ensuite,
    // la charge appartient au service puis au job persisté. Un drapeau en
    // mémoire sur charge ne protégerait pas sa copie dans Mongo.
    const sessionId = project.local && event.node?.req?.headers?.cookie ? getCookie(event, 'sessionId') : null
    const localSessionRef = localJobSessionRef(sessionId)
    let sessionEnqueueToken
    let routeOwnsCharge = true
    try {
        if (isDemo) {
            // Demo gate: its own monthly free quota (never touches the user's
            // regular free nestings). Geometry params (sheets, spacing, hole
            // filling, rotations) come from the client like a regular project —
            // but the COMPUTE profile stays server-imposed (4 vcores, 90 s wall
            // cap, 3 directions max) so the free demo can never be abused into
            // more machine time.
            // Local compute (flag ON) burns no server vcores — skip the monthly
            // demo quota. Server-side demo still consumes it (anti-abuse).
            const demoLocal = localDemo ||
                resolveComputeLocation(config.public.localComputeEnabled, true, 'demo', project) === 'local'
            charge = demoLocal
                ? { type: 'demo', skippedQuota: true }
                : await assertCanNestDemo(userId)
            const directions = validateDirections(params.directions, DEMO_MAX_DIRECTIONS)
            dbParams = sheets
                ? {
                      sheets,
                      space: params.space,
                      addOutShape: params.addOutShape,
                      fillHoles: params.fillHoles !== false,
                      ...(maxFill ? { maxFill } : {}),
                  }
                : {
                      // Valeurs CONTRÔLÉES (nombres finis > 0), pas les chaînes
                      // brutes que le worker lirait autrement qu'ici.
                      height: normalizedSheets[0].height,
                      width: normalizedSheets[0].width,
                      space: params.space,
                      sheetCount: normalizedSheets[0].count,
                      addOutShape: params.addOutShape,
                      fillHoles: params.fillHoles !== false,
                      ...(maxFill ? { maxFill } : {}),
                  }
            dbParams.timeBudgetSec = DEMO_TIME_BUDGET_SEC
            dbParams.alternativesCount = directions.length
            dbParams.computeLevel = 'demo'
            dbParams.vcores = DEMO_VCORES
            dbParams.directions = directions
            dbParams.walks = QUALITY_WALKS
            compute = { priority: DEMO_PRIORITY }
        } else if (project.local) {
            // J-090 — projet 100 % client : la géométrie n'est JAMAIS côté
            // serveur. Après réservation éventuelle, awaiting_local (aucun worker
            // ne prépare de payload) ; le navigateur assemble l'instance depuis
            // IndexedDB et résout en WASM. Ici : validations + quota uniquement
            // (P3) — le profil compute est imposé par le bloc
            // computeLocation === 'local' commun, plus bas.
            if (!computePolicy(config.public).localImport) {
                throw createError({ statusCode: 404, statusMessage: 'Not found' })
            }
            // DWG = conversion serveur (dwgread, D-PRV-2) — jamais compatible
            // avec un projet dont les fichiers ne quittent pas le navigateur.
            if (filteredFiles.some((f) => String(f.slug).toLowerCase().endsWith('.dwg'))) {
                throw createError({ statusCode: 400, statusMessage: 'dwg_requires_cloud' })
            }
            dbParams = sheets
                ? {
                      sheets,
                      space: params.space,
                      addOutShape: params.addOutShape,
                      fillHoles: params.fillHoles !== false,
                      ...(maxFill ? { maxFill } : {}),
                  }
                : {
                      height: normalizedSheets[0].height,
                      width: normalizedSheets[0].width,
                      space: params.space,
                      sheetCount: normalizedSheets[0].count,
                      addOutShape: params.addOutShape,
                      fillHoles: params.fillHoles !== false,
                      ...(maxFill ? { maxFill } : {}),
                  }
            // Quota puis profil par palier (quota consommé une fois la requête
            // validée ; refundé si échec).
            const tier = await getComputeTier(userId, null)
            // Au plafond Free, le débit refuserait la commande avant même
            // le contrôle des calculs simultanés. Libérer les expirés ici.
            const { refreshLocalQuota } = await import('~~/server/utils/expireOrphanAwaitingLocal')
            await refreshLocalQuota(db, user, config)
            charge = await assertCanNest(userId, { local: true })
            const tierProfile = COMPUTE_TIERS[tier] || COMPUTE_TIERS.free
            compute = {
                priority: tierProfile.priority,
                level: tier,
                maxDirections: tierProfile.maxDirections,
            }
        } else {
            dbParams = sheets
                ? {
                      sheets,
                      space: params.space,
                      addOutShape: params.addOutShape,
                      fillHoles: params.fillHoles !== false,
                      ...(maxFill ? { maxFill } : {}),
                  }
                : {
                      height: normalizedSheets[0].height,
                      width: normalizedSheets[0].width,
                      space: params.space,
                      sheetCount: normalizedSheets[0].count,
                      addOutShape: params.addOutShape,
                      fillHoles: params.fillHoles !== false,
                      ...(maxFill ? { maxFill } : {}),
                  }

            // Subscription / free-quota gate. Consumes a unit only once the request is
            // fully validated. The charge is stored on the job so the worker can refund
            // it if the nesting fails.
            charge = await assertCanNest(userId)

            // Server-side compute profile by tier (never trust the client for this):
            // vcores (parallel walks), wall-clock cap, and the direction allowance.
            // The client only picks WHICH directions (fewer = faster result).
            compute = await getComputeProfile(userId, charge)
            const directions = validateDirections(params.directions, compute.maxDirections)
            dbParams.timeBudgetSec = compute.wallCapSec
            dbParams.alternativesCount = directions.length
            dbParams.computeLevel = compute.level
            dbParams.vcores = compute.vcores
            dbParams.directions = directions
            // D-PAY-12 : taille de recherche identique (8 walks) ; vcores =
            // concurrence rayon seulement. Le chemin local écrase plus bas.
            dbParams.walks = QUALITY_WALKS
        }

        // Phase 2 (flag-gated internal QA — NOT a privacy feature): route the job
        // to the browser WASM engine. Written SERVER-SIDE (P3): flag OFF writes
        // nothing (pipeline strictly unchanged); 'local' swaps the compute
        // profile for the explicit browser budget (BROWSER_COMPUTE, 13 s) — the
        // Python worker then only PREPARES the payload and the client solves.
        // J-090 : un projet « local » part TOUJOURS en compute navigateur — le
        // serveur n'a pas la géométrie, aucun autre routage n'est possible.
        if (edgeDistance !== null && !isDemo) dbParams.edgeDistance = edgeDistance
        // Distance au bord sur « Nos serveurs » : calcul navigateur, quel que
        // soit le palier (le profil navigateur du palier s'applique).
        const computeLocation = project.local || edgeForcesLocal
            ? 'local'
            : resolveComputeLocation(
                  config.public.localComputeEnabled,
                  isDemo,
                  isDemo ? 'demo' : compute.level,
                  project,
              )
        if (computeLocation) {
            dbParams.computeLocation = computeLocation
        }
        if (computeLocation === 'local') {
            // D-PAY-12 : même recherche (QUALITY_WALKS jusqu'au plateau) pour
            // tous. Le tier / le sélecteur démo ne règle que la CONCURRENCE
            // (vitesse). Le mur est le filet COMPUTE_TIERS, plus le 13 s QA.
            const concurrency = isDemo
                ? resolveDemoWalks(params.demoWalks)
                : browserWalksForTier(compute.level)
            const wall = isDemo
                ? COMPUTE_TIERS.free.wallCapSec
                : (COMPUTE_TIERS[compute.level]?.wallCapSec ?? COMPUTE_TIERS.free.wallCapSec)
            const maxDirs = isDemo ? DEMO_MAX_DIRECTIONS : (compute.maxDirections ?? 1)
            const directions = validateDirections(params.directions, maxDirs)
            dbParams.timeBudgetSec = wall
            dbParams.alternativesCount = directions.length
            dbParams.computeLevel = isDemo ? 'demo' : (compute.level === 'free' ? 'browser' : compute.level)
            dbParams.vcores = concurrency
            dbParams.directions = directions
            compute.priority = isDemo ? DEMO_PRIORITY : (compute.priority ?? BROWSER_COMPUTE.priority)
            dbParams.browser_walks = QUALITY_WALKS
            dbParams.browser_concurrency = concurrency
            dbParams.walks = QUALITY_WALKS
        }
        // Unit for the exported result DXF, taken from the server-side user
        // profile (never the client). Internal geometry stays mm — the worker
        // converts only at the export boundary.
        dbParams.outputUnit = user.preferredUnit === 'inch' ? 'inch' : 'mm'

        // Nestings simultanés par utilisateur (gratuit 1, Pro plusieurs — la
        // limite est SERVEUR, P3). Compte les jobs actifs hors démo, local
        // compris (awaiting_local occupe un slot tant que le client n'a pas
        // livré). 409 stable exploitable côté UI.
        if (!isDemo) {
            if (!project.local) {
                const { expireOrphanAwaitingLocalForEvent } = await import('~~/server/utils/expireOrphanAwaitingLocal')
                await expireOrphanAwaitingLocalForEvent(event, userId)
            }
            // find().toArray() (et pas countDocuments) : le fakeMongo des tests
            // serveur ne l'implémente pas — sémantique identique côté Mongo réel.
            const activeJobs = (await db.collection('nesting_jobs').find({
                ownerId: userId,
                projectSlug: { $ne: browserDemo.slug },
                status: { $in: ['pending', 'processing', 'awaiting_local', 'reserving_local'] },
            }).project({ _id: 1 }).toArray()).length
            const maxParallel = maxParallelNestsForTier(compute.level)
            if (activeJobs >= maxParallel) {
                throw concurrentLimitError(activeJobs)
            }
        }

        // Vault gate + job insertion (the already-consumed charge is passed so
        // the quota is not consumed twice). Demo jobs skip the vault gate: the
        // demo files are plaintext and shared — a privacy-tier user with a locked
        // vault can still try the demo. Projets locaux (J-090) : gate sauté aussi
        // — aucun worker ne lit de fichier, la session DEK n'a pas à exister.
        // N-14 : le comptage ci-dessus et l'insertion ne sont pas atomiques
        // (deux onglets dans la même seconde passent tous deux). Un jeton
        // propre à cette requête permet de retrouver NOTRE job après
        // l'insertion et de re-vérifier la limite (voir plus bas).
        const enqueueToken = charge.reservation ?? randomUUID()
        const request = {
            userId,
            projectSlug,
            fileMetadata,
            params: dbParams,
            extraFields: {
                enqueueToken,
                ...(localSessionRef ? { localSessionRef } : {}),
                priority: isDemo ? DEMO_PRIORITY : compute.priority,
                // J-090 : pas de worker pour renseigner `requested` plus tard.
                // À l'enqueue, le serveur d'un projet « cet appareil » ne
                // connaît QUE des quantités de fichiers (verrou de
                // confidentialité : slug + compte + rotations, rien d'autre) —
                // le compte d'ITEMS demandés (quantité × pièces) est envoyé
                // avec la comptabilité de fin par le navigateur, qui est le
                // seul à connaître la géométrie (lot E1).
                ...(project.local
                    ? { requested: fileMetadata.reduce((sum, f) => sum + (f.count || 0), 0) }
                    : {}),
            },
            charge,
            skipVaultGate: isDemo || Boolean(project.local),
            // J-090 : exécution 100 % navigateur dès la création — le job attend
            // le client, aucune préparation worker. localConfig = le profil
            // imposé serveur que le navigateur appliquera (P3).
            initialStatus: project.local ? 'awaiting_local' : 'pending',
            localConfig: project.local
                ? {
                      timeBudgetSec: dbParams.timeBudgetSec,
                      vcores: dbParams.vcores,
                      maxDirections: dbParams.directions?.length || 1,
                      directions: dbParams.directions,
                      level: dbParams.computeLevel,
                      walks: dbParams.browser_walks ?? QUALITY_WALKS,
                      concurrency: dbParams.browser_concurrency ?? 1,
                  }
                : null,
        }
        if (localSessionRef) sessionEnqueueToken = enqueueToken
        routeOwnsCharge = false
        const enqueued = await enqueueNestingJob(DOMAINS.bin, request)

        // N-14 : contrôle APRÈS insertion. Les jobs actifs du propriétaire sont
        // classés par _id (ordre d'insertion, total) : les `maxParallel`
        // premiers passent. Seule une suppression confirmée rend la charge
        // à la route, jamais une panne du classement ou de la suppression.
        if (!isDemo) {
            const maxParallel = maxParallelNestsForTier(compute.level)
            const active = (await db.collection('nesting_jobs').find({
                ownerId: userId,
                projectSlug: { $ne: browserDemo.slug },
                status: { $in: ['pending', 'processing', 'awaiting_local', 'reserving_local'] },
            }).project({ _id: 1, enqueueToken: 1, status: 1 }).toArray())
                // Un provisoire arrivé tardivement ne déloge jamais un job déjà actif.
                .sort((a, b) => Number(a.status === 'reserving_local') - Number(b.status === 'reserving_local')
                    || (String(a._id) < String(b._id) ? -1 : String(a._id) > String(b._id) ? 1 : 0))
            const rank = active.findIndex((job) => job.enqueueToken === enqueueToken)
            if (rank >= maxParallel) {
                const removed = await db.collection('nesting_jobs').deleteOne({
                    _id: active[rank]._id,
                    ownerId: userId,
                    projectSlug,
                    enqueueToken,
                    takenAt: { $exists: false },
                    status: enqueued.provisional ? 'reserving_local' : { $in: ['pending', 'awaiting_local'] },
                })
                // Déjà pris par un worker (cas extrême) : on le laisse vivre,
                // la charge reste consommée avec lui.
                if (removed?.deletedCount === 1) {
                    await refundNestCharge(userId, charge).catch(() => {})
                    throw concurrentLimitError(rank)
                }
                // Un provisoire n'est jamais pris par un worker. Une suppression
                // non confirmée laisse la reprise trancher, sans activation.
                if (enqueued.provisional) throw concurrentLimitError(rank)
            }
            if (enqueued.provisional) {
                if (rank < 0 || !await activateReservation(db, userId, charge, active[rank]._id, enqueued.slug)) {
                    throw concurrentLimitError(active.length)
                }
                return { slug: enqueued.slug }
            }
        }
        return enqueued
    } catch (error) {
        if (routeOwnsCharge) await refundNestCharge(userId, charge, { beforeInsert: true }).catch(() => {})
        throw error
    } finally {
        // Aussi en cas de perte de l'accusé d'insertion ou d'activation.
        // La route n'a plus la charge, seul closeLocalJob peut la restituer.
        if (sessionEnqueueToken) await checkLocalJobSession(db, userId, sessionId, sessionEnqueueToken)
    }
})
