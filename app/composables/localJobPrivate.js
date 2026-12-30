/**
 * PR5 (Mode Local productisé, J-077/J-082) : job local de bout en bout dont
 * les RÉSULTATS restent 100 % navigateur (IndexedDB) — le serveur ne reçoit
 * QUE la comptabilité (local-quota) ou le refund (local-fail). AUCUNE
 * géométrie ne sort.
 *
 * Flux : local-payload (entrante, enrichie parts/outputUnit/addOutShape par
 * le worker) → bytes sources pré-fetchés (données d'entrée DU PROPRIÉTAIRE,
 * sens entrante — le claim J-077 porte sur le sortant) → solve worker moteur
 * → artefacts navigateur via localBridge (SVG coloré + rapport mesuré + DXF
 * combiné par tôle, parité avec la finalisation serveur) → saveLocalResult
 * (record riche : relecture + téléchargements hors-ligne) → POST local-quota
 * (scalaires) OU local-fail (échec = refund, jamais de quota consommé).
 */
import { markRaw } from 'vue'
import { createLocalDeadline } from '../utils/localDeadline'
import { boundedAccounting, recoverPublication, reportLocalFailure } from './localAccounting'
import { saveLocalResult } from './localResultsStore'
import { confirmPublishedResult, invalidateLocalRecords } from './localHydrate'
import { currentOrderOwner, orderCompatibilityKey, orderResultFields, previousOrderResult } from './orderComparison'
import { previousPlan, resumeSeedFor } from './resumeOrder'
import { manualSeed } from '../utils/manualLayout'
import { prepareArcRecord } from './arcImport'
import {
    normalizeLayouts,
    layoutTransforms,
    perClassCountsMatch,
    verifySourceClearance,
    realSheetDims,
    decorateLiveLayout,
    expandMeta,
    edgeShiftOf,
    shiftLiveItems,
    liveFrameToReal,
    maxFillPinnedIds,
} from './localBridge'
import { assembleBrowserArtifactsOffThread } from './finalizeClient'
import { dropPositionsUnlessBrowserBuilt } from './finalizeLocal'
import { canTryDirectSeries } from './repackPlan'
// Import STATIQUE (audit 2026-08-31 §R-i) : la sentinelle d'annulation des
// zones est comparée dans runLocalJobPrivate — référencée sans import, elle
// ne résolvait que par l'auto-import Nuxt (fragile : ReferenceError pile
// dans le chemin d'annulation hors transform Nuxt). Le reste du pass
// structurel reste en import dynamique (lazy).
import { ZONE_CANCELLED, rotationAllowed } from './structureClient'
import { serverRefusalCode } from '~/utils/failureReason'
import { liveShapeFields, withLiveShapes } from '~~/app/utils/sheetDraw.js'
import { liveFormatFields } from '~~/app/utils/liveSheetFormats.js'
import { perimeterSplitOf } from '~~/app/utils/sheetShape.js'
import { maxFillSlugs } from '~~/app/utils/maxFillReport.js'
import { sameSheetCamSource, SheetCamJobError } from '~~/shared/sheetcamJob.js'

const sheetcamExportError = (error) => error instanceof SheetCamJobError
    ? { code: error.code, params: error.params }
    : { code: 'sheetcamJob.writeFailed', params: {} }

/**
 * Lot J4 : un `.job` SheetCam par tôle pour chaque alternative AFFICHÉE ; MUTE
 * `alternatives` (champ `jobs`). Les tôles du rang k sont `jobSheets[k]`, tirées
 * par la finalisation des containers de CETTE alternative (repère réel, poses du
 * SVG, du DXF et du CSV : ni la mutation des layouts, ni le retour du worker, ni
 * un appariement par rang n'en décident). À défaut (record d'avant), les layouts
 * de `result.alternatives[k]`, que la finalisation remet dans l'ordre affiché.
 * Une erreur d'écriture est portée par l'alternative concernée.
 * `lib` : { buildNestedJobs, buildNestedJobsFromSources, sheetsFromLayouts, parseSheetCamJob,
 * layoutTransforms, nestedInForLayout, normalizeLayouts }.
 */
export function attachSheetcamJobs(alternatives, { jobSheets, result, payload, sheetcamContext }, lib) {
    const sources = sheetcamContext.jobSources
    const job = sources ? null : lib.parseSheetCamJob(sheetcamContext.jobBytes)
    const partsById = new Map((payload?.parts || []).map((p) => [String(p.id), p]))
    const base = (sheetcamContext.baseName || 'nestorcut').replace(/\.job$/i, '')
    for (let k = 0; k < alternatives.length; k++) {
        let sheets = Array.isArray(jobSheets?.[k]) ? jobSheets[k] : null
        if (!sheets) {
            // `normalizeLayouts` prend la SOLUTION, pas l'alternative :
            // c'est la convention de tout le fichier (localBridge 1303 et
            // 1576, finalizeLocal 17 et 197). Lui passer l'alternative
            // rendait une liste VIDE, donc aucun `.job` — sans erreur,
            // ce qui est le pire des cas. Trouvé par le harnais.
            const alt = result?.alternatives?.[k]
            const layouts = lib.normalizeLayouts(alt?.solution || alt || result?.solution || result)
            sheets = layouts.length
                ? lib.sheetsFromLayouts(layouts, partsById, {
                    layoutTransforms: lib.layoutTransforms, nestedInForLayout: lib.nestedInForLayout,
                })
                : []
        }
        if (!sheets.length) continue
        // La finalisation a déjà rétabli le repère réel et trié les options.
        // Un contour importé ne se résume pas à sa boîte englobante.
        const { dxfs, report } = alternatives[k]
        const rows = Array.isArray(report?.sheets) ? report.sheets : []
        const byIndex = new Map(rows.map(s => [s?.index, s]))
        const options = {
            sheets,
            sheetSizes: sheets.map((_, i) => {
                const row = byIndex.get(i)
                if (row?.shaped || (!row && payload?.shapedSheets?.length)) return null
                const box = dxfs?.length === sheets.length ? dxfs[i]?.box : null
                return box ?? (row && [row.widthMm, row.heightMm])
            }),
            ringsByFileSlug: sheetcamContext.ringsByFileSlug,
            fileNamesBySlug: sheetcamContext.fileNamesBySlug,
            startsByFileSlug: sheetcamContext.startsByFileSlug,
            baseName: base,
            // Lot J9 : le rang `[Part N]` PROPRE à chaque fiche (sa
            // section originale) — quatre originales du même dessin
            // rendent quatre sections, pas une + trois copies.
            partIndexByFileSlug: sheetcamContext.partIndexByFileSlug || null,
        }
        let built
        try {
            built = sources
                ? lib.buildNestedJobsFromSources(sources, sheetcamContext.sourceByFileSlug, options)
                : lib.buildNestedJobs(job, options)
        } catch (e) {
            alternatives[k] = {
                ...alternatives[k],
                sheetcamJobError: sheetcamExportError(e),
            }
            continue
        }
        alternatives[k] = {
            ...alternatives[k],
            jobs: built.map((f, s) => ({
                fileName: f.fileName,
                bytes: f.bytes,
                // Le nichage, en RANGS `[Part N]` du fichier écrit :
                // `[rang de la nichée, rang de son hôte]`. C'est ce
                // dont le verrou d'ordre de coupe a besoin — mesurer
                // sur `[OpOrder]` seul ne mesurerait que lui-même.
                // Champ ADDITIF, quelques entiers.
                nestedPairs: (sheets[s] || []).flatMap((item, i) => {
                    const host = item.nestedIn
                    if (host == null) return []
                    // `f.ranks` = le rang ECRIT de chaque exemplaire.
                    // `placements[i].part` est le rang du DESSIN, pas
                    // celui de la section : les confondre produit des
                    // paires fausses (mesure du lot J4-bis).
                    return [[f.ranks[i], f.ranks[host]]]
                }),
                // L'ordre de coupe ECRIT dans CE fichier, en rangs.
                // Persiste a cote des paires pour que le verrou
                // compare les deux d'un MEME fichier : un resultat
                // porte plusieurs alternatives, et comparer les paires
                // de l'une a l'ordre de l'autre ne mesure rien.
                order: f.order.map(([rank]) => rank),
            })),
        }
    }
    return alternatives
}

/** Champ du record pour un décalage de tôle importée raccourci : { edgeAppliedMm }
 * (bord effectivement tenu, mm) quand le constructeur l'a posé sur un payload à
 * distance au bord, {} sinon (record d'avant, au bit près). */
export function edgeAppliedFields(payload) {
    if (!edgeShiftOf(payload)) return {}
    const v = Number(payload?.edgeAppliedMm)
    return payload?.edgeAppliedMm !== undefined && payload?.edgeAppliedMm !== null && Number.isFinite(v)
        ? { edgeAppliedMm: v }
        : {}
}

/** Refus « distance au bord » du builder : ils gardent leur PROPRE code jusqu'à
 * la page (comme `strip_height`), avec leur détail chiffré (`edgeDetail`). */
const EDGE_REFUSALS = new Set(['edge_overhang_too_large', 'edge_too_large', 'edge_offset_failed'])

/**
 * Distance au bord : les VRAIES tôles d'un payload pour capacityReport (option
 * `edge`), indexées comme les conteneurs moteur — dimensions de `sheetFrames`,
 * stock du conteneur ; tôle importée : aire utile réelle (`shapedSheets`) et
 * périmètre partagé contour / zones, mesuré sur la forme livrée comme
 * `perimeterMm`.
 */
export function edgeCapacitySheets(payload) {
    const frames = Array.isArray(payload?.sheetFrames) ? payload.sheetFrames : []
    const bins = payload?.instance?.bins
    return frames.map((f, i) => {
        const bin = Array.isArray(bins) ? bins[i] : null
        const shaped = (payload?.shapedSheets || []).find((s) => s.id === i)
        const base = { width: Number(f.width), height: Number(f.height), count: bin ? (Number(bin.stock) || 1) : 1 }
        if (!shaped) return base
        const split = perimeterSplitOf(shaped.shape
            ? { outer: f.outer, inner: f.inner, deliver: shaped.shape }
            : { outer: f.outer, inner: f.inner })
        return { ...base, usableAreaMm2: shaped.usableAreaMm2, perimeterMm: shaped.perimeterMm, ...split }
    })
}

/**
 * Pass structurel navigateur (miroir de core/structure.py + intégration
 * main.py) : détecte le cas « rectangle dominant + petites pièces » sur la
 * vue ORIGINALE de l'instance (constat 2026-08-29 : « trous d'abord »
 * J-085 extrait les petites pièces vers les trous des hôtes — à demande
 * exacte l'instance réduite n'a plus qu'1 classe et la grille ne se
 * déclenchait JAMAIS), construit la grille canonique (zones remplies par
 * mini-pools wasm mono-walk, trous des hôtes en 2e réservoir) et rend une
 * alternative moteur-shaped {structural: true} si elle reste à STRUCT_TOL
 * de la meilleure moteur.
 */
/**
 * Laisse le navigateur peindre « Finalisation… » avant la suite, sans jamais
 * l'attendre indéfiniment : onglet caché, aucune attente ; sinon deux images
 * (requestAnimationFrame) ou `maxMs` au plus. Un panneau que le navigateur ne
 * dessine plus suspend requestAnimationFrame sans passer l'onglet en « caché ».
 */
export function yieldForPaint(maxMs = 200) {
    if (typeof requestAnimationFrame !== 'function') return Promise.resolve()
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve()
    return new Promise((r) => {
        const timer = setTimeout(r, maxMs)
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); r() }))
    })
}

async function buildGridAlternative(jobSlug, payload, result, { onZone, concurrency, cutSources, deadline } = {}) {
    if (!deadline.searchMs()) return null
    // The global trial has intentionally dropped the hole plan. A grid
    // built without it could outrank the verified layout with empty frames.
    if (payload?.openStripTrial) return null
    if ((result?.problem || payload?.problem) !== 'spp') return null
    const instance = payload?.instance || {}
    const items = instance.items || []
    if (!items.length || Array.isArray(instance.bins)) return null
    // Tôle importée : toujours BPP (donc déjà écartée ci-dessus) ; garde
    // explicite pour qu'un payload SPP à tôle à forme n'obtienne jamais de
    // grille rectangulaire.
    if (Array.isArray(payload?.shapedSheets) && payload.shapedSheets.length) return null
    const sheetW = Number(payload?.engineConfig?.max_strip_width) || 0
    const sheetH = Number(instance.strip_height) || 0
    if (sheetW <= 0 || sheetH <= 0) return null
    const space = Number(payload?.engineConfig?.min_item_separation) || 0
    const parts = payload?.parts || []
    // D3 (audit 2026-09-03) : garde non-quart-de-tour — la grille canonique
    // et sa validation (rotatedBbox/rotateRing) ne savent calculer que les
    // quarts de tour ; un angle libre (45°, 30°… autorisé par l'UI)
    // produirait des anneaux faux → poses chevauchantes acceptées.
    const isQuarter = (deg) => {
        const m = Math.abs(deg) % 90
        return m < 1e-6 || 90 - m < 1e-6
    }
    for (const part of parts) {
        for (const r of (part.rotations?.length ? part.rotations : [0, 90, 180, 270])) {
            if (!isQuarter(Number(r) || 0)) return null
        }
    }
    const idMap = payload?.meta?.idMap
    const partsById = new Map(parts.map((p) => [Number(p.id), p]))
    const best = result?.alternatives?.[0]
    // Objectif : −Y natif si le job ne demande QUE bottom (la grille doit
    // répondre à la question posée) ; −X sinon ; Mixed SEUL : pas de grille
    // (l'objectif « bras équilibrés » n'a pas de canon rectangulaire —
    // miroir du garde côté serveur).
    const biases = payload?.engineConfig?.biases || []
    const objective = !Array.isArray(biases) || biases.length !== 1
        ? 'x'
        : (biases[0] === 'bottom' ? 'y' : (biases[0] === 'balanced' ? null : 'x'))
    if (objective == null) return null
    const bestExtent = Number(
        objective === 'y'
            ? (best?.used_height ?? best?.solution?.used_height)
            : (best?.solution?.strip_width ?? best?.strip_width),
    )
    if (!Number.isFinite(bestExtent) || bestExtent <= 0) return null

    // Vue ORIGINALE à 2 classes : parts porte les quantités complètes
    // (l'instance de solve est RÉDUITE : ids réindexés, fillers extraits).
    // Les angles absolus de chaque fiche survivent à la réduction dans parts.
    // Les angles du moulinet sont relatifs à l'hôte, réservé au 0° pour la
    // grille structurelle. Repli pour les anciennes entrées sans rotations.
    const meta = payload?.meta || null
    const instByOrig = new Map(items.map((it) => [
        Array.isArray(idMap) && Number.isInteger(it.id) && it.id >= 0 && it.id < idMap.length
            ? idMap[it.id]
            : it.id,
        it,
    ]))
    const unionRingRotations = (ringRotations) => {
        const u = []
        for (const rr of ringRotations || []) {
            for (const r of rr || []) if (!u.includes(r)) u.push(r)
        }
        return u
    }
    const origItems = []
    const rotationsByOrig = new Map()
    for (const p of parts) {
        if (!(p.count > 0)) continue
        const inst = instByOrig.get(Number(p.id))
        let rotations = p.rotations?.length ? p.rotations : inst?.allowed_orientations || null
        if (!rotations && meta && !meta.packs && Number(meta.fill) === Number(p.id)) {
            rotations = unionRingRotations(meta.ringRotations)
        }
        origItems.push({ id: Number(p.id), demand: p.count })
        rotationsByOrig.set(Number(p.id), rotations)
    }
    const geomOf = (itemId) => {
        const part = partsById.get(Number(itemId))
        if (!part) return null
        // E4-a : le drapeau bloc voyage jusqu'à detectStructuralCase
        // (exclusion des deux rôles, §8.1.4).
        return {
            coords: part.coords,
            rotations: rotationsByOrig.get(Number(itemId)),
            ...(part.block ? { block: part.block } : {}),
        }
    }

    const { runPool, deriveSeed } = await import('./localPool')
    const {
        STRUCT_TOL, buildStructuralLayout, layoutUsedExtent, layoutFitsSheet,
    } = await import('./structureClient')
    const { detectStructuralCase } = await import('./structureClient')
    let totalArea = 0
    for (const it of origItems) {
        const g = geomOf(it.id)
        if (!g) return null
        totalArea += Math.abs(polygonArea(g.coords)) * (Number(it.demand) || 0)
    }
    const caseInfo = detectStructuralCase(origItems, geomOf, totalArea)
    if (!caseInfo) return null

    const masterSeed = String(payload?.engineConfig?.prng_seed ?? '0')
    // P6 : la graine d'un sous-solve de zone ne vient plus d'un compteur
    // mutable (l'ordre d'exécution deviendrait observable dès que deux
    // tronçons tournent en parallèle) mais d'un INDEX fourni par
    // structureClient — celui qu'aurait consommé le parcours séquentiel.
    // Même index ⇒ même graine ⇒ même géométrie, quelle que soit la
    // taille du pool.
    const smallId = caseInfo.small.id
    const smallRotations = rotationsByOrig.get(smallId) || [0, 90, 180, 270]
    const solveZone = async (count, stripH, maxW, budgetSec, transposed = false, seedIdx = 0) => {
        if (!deadline.searchMs()) return null
        // P6 : sonde de mesure — combien de sous-solves moteur, et combien
        // de temps cumule/mur (le verrou du chantier est le rapport entre
        // les deux quand le pool s'elargit).
        const zoneT0 = (typeof performance !== 'undefined' ? performance.now() : Date.now())
        if (typeof window !== 'undefined') {
            const d = window.__zoneDiag || (window.__zoneDiag = { calls: 0, cpuMs: 0, inFlight: 0, maxInFlight: 0, wallMs: 0, t0: zoneT0 })
            d.calls += 1
            d.inFlight += 1
            d.maxInFlight = Math.max(d.maxInFlight, d.inFlight)
        }
        const smallPart = partsById.get(Number(smallId))
        if (!smallPart) return null
        const coords = smallPart.coords || []
        const zoneShape = transposed
            ? { type: 'simple_polygon', data: coords.map(([x, y]) => [y, -x]) }
            : { type: 'simple_polygon', data: coords }
        const zonePayload = {
            problem: 'spp',
            instance: {
                name: `${instance.name || 'job'}-zone`,
                strip_height: stripH,
                items: [{
                    id: 0,
                    demand: count,
                    allowed_orientations: smallRotations,
                    shape: zoneShape,
                }],
            },
            engineConfig: {
                ...payload?.engineConfig,
                time_budget_sec: budgetSec,
                plateau_patience_sec: 4,
                max_strip_width: maxW,
                biases: ['left'],
                n_workers: 1,
                separator_workers: 1,
                live_events: false,
                browser_walks: 1,
                browser_concurrency: 1,
                prng_seed: deriveSeed(masterSeed, 1000 + seedIdx).toString(),
            },
        }
        const outcome = await runPool(`${jobSlug}-zone${seedIdx + 1}`, zonePayload,
            { walks: 1, concurrency: 1, deadline })
        if (typeof window !== 'undefined' && window.__zoneDiag) {
            const d = window.__zoneDiag
            const now = (typeof performance !== 'undefined' ? performance.now() : Date.now())
            d.inFlight -= 1
            d.cpuMs += now - zoneT0
            d.wallMs = now - d.t0
        }
        if (!outcome.ok) {
            // Annulation : les pools de zones sont tués par préfixe
            // (cancelPool) — propager la sentinelle, ne PAS retry.
            if (outcome.error === 'cancelled') {
                throw ZONE_CANCELLED
            }
            return null
        }
        const alt = outcome.result?.alternatives?.[0]
        const layout = alt?.solution?.layout || alt?.solution?.layouts?.[0]
        return layout?.placed_items || null
    }
    function polygonArea(coords) {
        // Anneau fermé OU non : boucle circulaire (bord de fermeture nul
        // quand first == last — exact dans les deux cas).
        let s = 0
        for (let i = 0; i < coords.length; i++) {
            const [x1, y1] = coords[i]
            const [x2, y2] = coords[(i + 1) % coords.length]
            s += x1 * y2 - x2 * y1
        }
        return s / 2
    }

    // Trous des hôtes (mode « trous d'abord ») : rotations pinwheel validées
    // par anneau. Un plan intégral conserve les assemblages. Autrement,
    // remplir A/C, puis les trous et enfin la zone B.
    const rectPart = partsById.get(Number(caseInfo.rect.id))
    let holePlan = null
    let holeRotations = null
    if (meta && !meta.packs && Array.isArray(meta.ringRotations)
        && Number(meta.host) === Number(caseInfo.rect.id)
        && Number(meta.fill) === Number(smallId)
        && (rectPart?.holes || []).length) {
        holePlan = {
            hostId: Number(caseInfo.rect.id),
            fillId: Number(smallId),
            rings: rectPart.holes,
            ringRotations: meta.ringRotations,
            slots: meta.slots,
            hostSource: payload.leadInReserve?.length ? null : cutSources?.[rectPart.file_slug],
            requestedSpace: payload.requestedSpace,
        }
        holeRotations = meta.ringRotations
    }

    const struct = await buildStructuralLayout(origItems, geomOf, sheetW, sheetH,
        space, solveZone, objective, onZone, holePlan,
        holePlan
            ? (hostId, fillId, slots, layouts) => expandMeta(
                parts, hostId, fillId, slots, layouts, holeRotations)
            : null,
        // P6 : les tronçons d'une zone tournent sur le POOL DU TIER
        // (1 / 4 / 8 — jamais navigator.hardwareConcurrency).
        { concurrency })
    if (!struct) return null
    // Garde anti-perte (miroir du part-loss guard serveur) : un layout
    // structurel incomplet ne doit JAMAIS remplacer le résultat moteur
    // (bug réel 2026-08-29 : placements de la zone B non poussés → 689/900
    // livrés en rang 0).
    const totalRequested = origItems.reduce((n, it) => n + (Number(it.demand) || 0), 0)
    if (struct.placed_items.length !== totalRequested) return null
    // P-4 (audit 2026-08-31 §P-4) : garde POSITION en aval du garde COMPTE
    // (piège #45) — le layout grille ne se répare pas, une pièce hors tôle
    // = repli moteur. buildStructuralLayout vérifie déjà en interne ; ce
    // double filet protège contre toute divergence entre les deux appels.
    if (!layoutFitsSheet(struct, geomOf, sheetW, sheetH)) return null
    const axis = objective === 'y' ? 'y' : 'x'
    const structExtent = layoutUsedExtent(struct, geomOf, space, axis)
    if (typeof window !== 'undefined') {
        window.__structDiag = { ...(window.__structDiag || {}), objective,
            structExtent, bestExtent, tol: STRUCT_TOL, case: struct.case }
    }
    if (structExtent > bestExtent * (1 + STRUCT_TOL)) return null
    const layout = { container_id: 0, placed_items: struct.placed_items }
    // Densité à l'échelle moteur (aire MATÉRIAU placée / bande utilisée —
    // l'aire des trous n'est pas de la matière, sinon >1 quand les fans
    // y vivent) : sans elle, la frame live et le repli du modal affichent
    // 0 % pour la grille (stats « cassées », constat 2026-08-28).
    const cross = objective === 'y' ? sheetW : sheetH
    let placedArea = 0
    for (const it of origItems) {
        const part = partsById.get(Number(it.id))
        if (!part) return null
        const holesArea = (part.holes || [])
            .reduce((s, h) => s + Math.abs(polygonArea(h)), 0)
        placedArea += Math.max(0, Math.abs(polygonArea(part.coords)) - holesArea)
            * (Number(it.demand) || 0)
    }
    const structDensity = placedArea / (structExtent * cross)
    return {
        rank: 0,
        seed: null,
        bias: null,
        structural: true,
        // Layout AUTO-SUFFISANT quand le solve était réduit (ids d'origine,
        // trous remplis ici) : buildAlternativeArtifacts saute remap idMap /
        // expansion meta / post-pass hole-fill pour CETTE alternative.
        // R-m.4 (audit 2026-08-31 §R-m.4) : suit holePlan, pas meta — un
        // meta packs SANS hole_plan ne rend PAS la grille auto-suffisante
        // (le serveur applique apply_hole_fill, miroir main.py::1233).
        selfContained: Boolean(holePlan),
        ...(struct.case.rawClearance ? { rawClearance: true } : {}),
        strip_width: objective === 'x' ? structExtent : null,
        used_height: objective === 'y' ? structExtent : null,
        density: structDensity,
        solution: {
            layout,
            layouts: [layout],
            strip_width: objective === 'x' ? structExtent : null,
            density: structDensity,
            cost: 1,
        },
    }
}

/** Bytes des fichiers sources (bucket validDxf, toujours DXF mm — piège #31),
 * un par slug distinct du payload. Best-effort : une source manquante
 * dégrade seulement le téléchargement DXF (SVG/rapport restent). */
async function fetchSources(payload) {
    const sources = {}
    const slugs = [...new Set((payload?.parts || []).map((p) => p.file_slug).filter(Boolean))]
    for (const slug of slugs) {
        try {
            const buf = await $fetch(`/api/files/project/dxf/${slug}`, { responseType: 'arrayBuffer' })
            sources[slug] = new Uint8Array(buf)
        } catch (e) {
            console.warn('local source fetch failed', slug, e)
        }
    }
    return sources
}

/**
 * J-090 — projet « 100 % privé » : assemble le payload moteur 100 %
 * navigateur. local-payload n'a servi QUE des métadonnées (params, comptes,
 * rotations, profil imposé) ; la géométrie est lue d'IndexedDB, l'instance
 * est construite par localPayloadBuilder (miroir exact du worker Python),
 * les bytes sources pour l'export DXF viennent du store local.
 */
export async function buildClientPayload(meta) {
    const [{ buildLocalPayload, attachRingHulls }, { getLocalFile }, { geoOpenHoles, geoPinwheelCapacity, geoOffsetRing }] = await Promise.all([
        import('./localPayloadBuilder'),
        import('./localFilesStore'),
        import('./geometryClient'),
    ])
    const files = []
    const sources = {}
    const records = []
    for (const f of meta.files || []) {
        const stored = await getLocalFile(f.slug)
        const record = await prepareArcRecord(stored).catch(() => { throw new Error('cut_geometry_unverified') })
        if (record) records.push(record)
        if (!record) {
            // Fichier importé sur un autre appareil, ou IndexedDB vidée :
            // erreur explicite — le job sera refundé (local-fail).
            throw new Error('local_geometry_missing')
        }
        files.push({
            slug: f.slug,
            name: record.name,
            count: f.count,
            rotations: f.rotations,
            // Remplissage maximum : proportion de la fiche cochée (clé absente sinon).
            ...(f.ratio != null ? { ratio: f.ratio } : {}),
            ...(f.maxFillPriority != null ? { maxFillPriority: f.maxFillPriority } : {}),
            parts: record.parts,
            ...(record.polylineArcs ? { polylineArcs: true } : {}),
            // Lot J4 — ce qu'un `.job` SheetCam nous apprend sur la COUPE de
            // ce dessin : longueur d'amorce et coin de départ, lus par
            // opération. Absent pour tout fichier importé normalement, et
            // alors la réserve d'amorce ne s'applique pas (chemin inchangé).
            ...(record.sheetcam ? { sheetcam: record.sheetcam } : {}),
        })
        sources[f.slug] = new Uint8Array(record.dxfBytes)
    }
    const { payload, openStrip, pendingCapacity, cutSources, itemMap, ringHulls, placementSheets } = await buildLocalPayload(
        { files, params: meta.params, profile: meta.localConfig, sources },
        {
            trySeriesOnRefusal: true,
            importTemplateGeometry: async (bytes, tolerance) => (await import('./geometryClient')).geoImportFile(bytes, tolerance),
            openHoles: (coords, holes, spaceMm) => geoOpenHoles(coords, holes, spaceMm),
            pinwheelCapacity: (ring, coords, spaceMm, allowed) => geoPinwheelCapacity(ring, coords, spaceMm, allowed),
            // Distance au bord sur une tôle importée : contour décalé par le wasm
            // géométrie (distance positive = vers l'extérieur). Appelé seulement
            // à bord réglé ; un échec est un refus (edge_offset_failed). `opts`
            // ({ keepVoids }) passe tel quel : les vides deviennent des zones.
            offsetRing: (ring, distanceMm, opts) => {
                if (typeof geoOffsetRing !== 'function') throw new Error('offset_unavailable')
                return geoOffsetRing(ring, distanceMm, opts)
            },
            // Tôle importée : la forme se relit dans le navigateur (jamais du
            // serveur). Importé seulement si un shapeId est présent.
            getSheetRecord: async (slug) => {
                const { getSheet } = await import('./localSheetsStore')
                return getSheet(slug)
            },
        },
    )
    // Enveloppe de l'anneau d'origine de chaque pièce (CSV des positions) : sur le payload.
    attachRingHulls(payload, ringHulls)
    // Lot J4 — de quoi réécrire un `.job` SheetCam à la fin du solve : le
    // fichier déposé, les noms de dessins, et les anneaux RÉELS (ceux du
    // dessin, jamais les anneaux réservés ni les anneaux simplifiés — les
    // poses `.job` se calculent sur ce que SheetCam va couper).
    const sheetcam = jobContextFromRecords(records)
    // Noms AFFICHÉS des fichiers (ceux de la carte), pour le CSV des positions :
    // gardés dans le record du navigateur, le slug opaque n'a aucun sens pour
    // l'utilisateur et le fichier peut être supprimé ensuite.
    const fileNames = Object.fromEntries(records.map((r) => [r.slug, String(r.name || '')]))
    const revisions = records.map(r => r.storageRevision)
    // Send only the canonical marks and handle groups to the finalizer.
    // Keep source names, original scales and all linework out of the solver.
    const marked = records.filter(r => r.layerPlan)
    const layerPlans = marked.length ? Object.fromEntries(marked.map(({ slug, layerPlan }) =>
        [slug, { marks: layerPlan.marks, groups: layerPlan.groups }])) : null
    return { payload, openStrip, pendingCapacity, cutSources, sources, itemMap, placementSheets, fileNames, revisions,
        ...(layerPlans ? { layerPlans } : {}), ...(sheetcam ? { sheetcam } : {}) }
}

/**
 * Contexte `.job` d'un projet, depuis les fiches lues d'IndexedDB.
 *
 * Rend `null` dès qu'aucune fiche ne vient d'un `.job` : un projet ordinaire
 * ne paie rien et ne voit rien changer. Les octets du `.job` sont portés par
 * chaque fiche issue du dépôt (quelques kilo-octets, dupliqués pour que
 * chaque fiche soit autonome). Les rangs sont relatifs à la source de chaque fiche.
 */
export function jobContextFromRecords(records) {
    const ringsByFileSlug = {}
    const fileNamesBySlug = {}
    const startsByFileSlug = {}
    // Lot J9 : le rang `[Part N]` DE LA SECTION ORIGINALE de chaque fiche —
    // le `.job` rendu réutilise les sections existantes au lieu d'en
    // ajouter (quatre originales entrent, quatre sections sortent).
    const partIndexByFileSlug = {}
    const jobSources = []
    const sourceByFileSlug = {}
    let baseName = null
    for (const rec of records) {
        if (!rec.sheetcam) continue
        if (rec.sheetcamJobBytes) {
            const bytes = new Uint8Array(rec.sheetcamJobBytes)
            let source = jobSources.findIndex((previous) => sameSheetCamSource(previous, bytes))
            if (source < 0) {
                source = jobSources.length
                if (source === 0) baseName = rec.sheetcam.jobName || null
                jobSources.push(bytes)
            }
            sourceByFileSlug[rec.slug] = source
        }
        fileNamesBySlug[rec.slug] = rec.sheetcam.drawingName || rec.name
        if (Number.isInteger(rec.sheetcam.partIndex)) {
            partIndexByFileSlug[rec.slug] = rec.sheetcam.partIndex
        }
        // Lot J4-ter : les points de départ APPARIÉS de ce dessin, avec le
        // rang de son bloc — c'est ce que l'écrivain réécrit dans le cache.
        if (Array.isArray(rec.sheetcam.starts) && rec.sheetcam.starts.length) {
            startsByFileSlug[rec.slug] = {
                blockIndex: rec.sheetcam.blockIndex ?? null,
                starts: rec.sheetcam.starts,
            }
        }
        ringsByFileSlug[rec.slug] = (rec.parts || [])
            .flatMap((p) => [p.coordinates, ...(p.holes || [])])
            .filter((ring) => Array.isArray(ring) && ring.length >= 3)
    }
    if (!jobSources.length) return null
    return {
        jobSources, sourceByFileSlug, ringsByFileSlug, fileNamesBySlug, startsByFileSlug, baseName,
        ...(Object.keys(partIndexByFileSlug).length ? { partIndexByFileSlug } : {}),
    }
}



/** Remplissage maximum : l'orchestrateur, avec la marque d'annulation du pool
 * (lue avant chaque sous-calcul et avant la finalisation). */
async function runMaxFillJob(jobSlug, payload, { runPool, onLive, walks, concurrency, deadline }) {
    const [{ runMaxFill }, { isPoolCancelled }] = await Promise.all([import('./localMaxFill'), import('./localPool')])
    return runMaxFill(jobSlug, payload, {
        runPool, onLive, walks, concurrency, deadline, isCancelled: () => isPoolCancelled(jobSlug),
    })
}

// A strip run may return a partial layout. Check every requested reference
// and the original contours before giving up the multi-sheet fallback.
export async function completeStripAlternatives(alternatives, payload, cutSources) {
    const parts = new Map(payload.parts.map(p => [String(p.id), p]))
    const requested = new Map(payload.parts.filter(p => p.count > 0).map(p => [String(p.id), p.count]))
    const accepted = new Map()
    // As in merge.rs, balance the two remaining strips before breaking
    // ties by compactness. Use the actual sheet dimensions in both axes.
    const width = payload.engineConfig.max_strip_width
    const height = payload.instance.strip_height
    const extent = alt => {
        if (alt.bias === 'bottom') return alt.used_height
        if (alt.bias !== 'balanced') return alt.strip_width
        return Math.round(Math.abs((height - alt.used_height) - (width - alt.strip_width)) * 1e4) / 1e4
    }
    const compare = (a, b) => extent(a) - extent(b) || a.strip_width - b.strip_width || a.used_height - b.used_height
    for (const alt of [...(alternatives || [])].sort(compare)) {
        if (accepted.has(alt.bias)) continue
        const layouts = normalizeLayouts(alt.solution)
        if (layouts.length !== 1) continue
        const [layout] = layouts
        if (layout.placed_items?.some(pi => {
            const allowed = parts.get(String(pi.item_id))?.rotations
            return allowed?.length && !rotationAllowed(allowed, pi.transformation?.rotation ?? 0)
        })) continue
        const containers = [{
            bin_width: width, bin_height: height,
            transforms: layoutTransforms(layout, parts),
        }]
        if (!perClassCountsMatch(containers, requested)) continue
        const verified = await verifySourceClearance(payload.parts, cutSources, containers,
            payload.requestedSpace, payload.requestedSpace)
        if (verified) accepted.set(alt.bias, alt)
    }
    const directions = payload.engineConfig.biases || [...accepted.keys()]
    return directions.filter(d => accepted.has(d)).slice(0, payload.engineConfig.n_alternatives)
        .map((d, rank) => ({ ...accepted.get(d), rank }))
}

export async function runLocalJobPrivate(jobSlug, { projectSlug, onLive, itemMap: seedItemMap, isCancelled, stopSignal } = {}) {
    const deadline = createLocalDeadline()
    const ownerId = currentOrderOwner()
    // Figé pour cette tentative, hors de la publication écrite en IndexedDB.
    const scope = ownerId ? authStore.getters.user?.resultsScope : undefined
    const obsolete = () => stopSignal?.aborted || isCancelled?.() || ownerId !== currentOrderOwner()
    // §M.3 (audit 2026-08-29, durci 2026-08-31) : fetch SANS timeout — un
    // serveur qui ne répond jamais laissait le slot du registre occupé à vie
    // (running=1, bouton « Imbriquer » muet jusqu'au rechargement). Borné :
    // l'erreur remonte, le job passe en error (re-filable — R-5 registre).
    let fetched
    try {
        fetched = await $fetch(`/api/results/${jobSlug}/local-payload`, {
            timeout: 60_000,
        })
    } catch (e) {
        // Un autre onglet a déjà clos la commande. Ce 409 à la prise
        // n'est ni un échec du moteur à signaler ni un reçu de publication.
        if ((e?.response?.status ?? e?.statusCode ?? e?.status) === 409) return { ok: false, error: 'cancelled' }
        throw e
    }
    if (obsolete()) return { ok: false, error: 'cancelled' }
    let payload
    let sources
    // J-090 : correspondance id moteur → {slug, part} — construite par le
    // builder client (le job d'un projet local n'a pas d'itemMap serveur).
    // Lot E0 : pour un job PRÉPARÉ PAR LE SERVEUR (compte Free sur un projet
    // serveur), elle vient du document job via le registre — sans elle, un
    // refus de géométrie retomberait sur le message générique.
    let itemMap = seedItemMap || null
    let placementSheets = null
    // Lot J4 : de quoi reecrire un `.job` SheetCam a la fin du solve. Reste
    // `null` pour tout projet ordinaire — le chemin est alors inchange.
    let sheetcamContext = null
    let localCutSources = null
    let openStrip = null
    let pendingCapacity = null
    // Slug -> nom affiché du fichier (projet « Cet appareil » seulement).
    let fileNames = null
    let revisions = null
    let layerPlans = null
    if (fetched?.mode === 'client-built') {
        try {
            const built = await buildClientPayload(fetched)
            if (obsolete()) return { ok: false, error: 'cancelled' }
            payload = built.payload
            sources = built.sources
            localCutSources = built.cutSources
            layerPlans = built.layerPlans
            openStrip = built.openStrip
            pendingCapacity = built.pendingCapacity
            itemMap = built.itemMap
            placementSheets = built.placementSheets
            sheetcamContext = built.sheetcam || null
            fileNames = built.fileNames || null
            revisions = built.revisions
        } catch (e) {
            if (obsolete()) return { ok: false, error: 'cancelled' }
            // Géométrie locale absente ou instance invalide : refund propre,
            // jamais de quota consommé sur un job qui n'a pas pu démarrer.
            // Plan 2026-09-05 §1.2a : refus de CAPACITÉ (espacement) —
            // l'unfit du builder part au local-fail (bandeau + leviers).
            // Lot A1 (audit P3-4/P3-6d) : les refus ACTIONNABLES du builder
            // (pièce/bloc trop grand pour toute tôle ; espacement plus grand
            // que la bande initiale) portent leur marqueur structuré — ils
            // gardent leur PROPRE code au lieu de retomber sur « payload_build »
            // puis le générique « arrêté de façon inattendue » à l'écran.
            const isCapacity = e?.message === 'capacity_exceeded'
            const tooLarge = e?.__tooLarge || null
            const spacingTooLarge = e?.__spacingTooLarge || null
            // Remplissage maximum : refus du constructeur, chacun avec son propre code.
            const maxFillCode = e?.__maxFill?.code === 'max_fill_unlimited' || e?.__maxFill?.code === 'max_fill_invalid'
                ? e.__maxFill.code
                : null
            // Distance au bord : refus chiffré du builder (code + détail :
            // { maxOverhangMm, part } / { maxEdgeMm } / { reason }).
            const edgeDetail = e?.__edge && EDGE_REFUSALS.has(e?.message) ? e.__edge : null
            const errorCode = e?.message === 'local_geometry_missing' ? 'geometry_missing'
                : e?.message === 'cut_geometry_unverified' ? 'cut_geometry_unverified'
                : e?.message === 'sheet_shape_missing' ? 'sheet_shape_missing'
                : e?.message === 'sheet_shape_unreadable' ? 'sheet_shape_unreadable'
                : isCapacity ? 'capacity_exceeded'
                : tooLarge ? 'part_too_large'
                : spacingTooLarge ? 'spacing_too_large'
                : maxFillCode ? maxFillCode
                : edgeDetail ? e.message
                : 'payload_build'
            if (!await reportLocalFailure(jobSlug, {
                error: errorCode,
                ...(isCapacity && e.__unfit ? { unfit: e.__unfit } : {}),
            })) return { ok: false, error: 'publication_unconfirmed' }
            return {
                ok: false,
                error: errorCode,
                unfit: isCapacity ? e.__unfit : undefined,
                ...(tooLarge ? { tooLarge } : {}),
                ...(e?.__diagnostic ? { diagnostic: e.__diagnostic } : {}),
                ...(spacingTooLarge ? { spacingTooLarge } : {}),
                ...(edgeDetail ? { edgeDetail } : {}),
            }
        }
    } else {
        payload = fetched
        // Avant le solve : tout ce dont les téléchargements ont besoin doit
        // être dans le navigateur (test d'acceptation : réseau coupé après
        // payload).
        sources = await fetchSources(payload)
    }

    // Keep the configured budget before a single-sheet trial divides it
    // between two searches. It is not the elapsed time of the whole job.
    const searchBudgetSec = payload?.engineConfig?.time_budget_sec
    // J-093 : taille du pool imposée serveur (localConfig = projet 100 %
    // client ; payload.walks = préparé worker). Résolue ici pour les frames
    // live ; le swap runInWorker → runPool consomme la même valeur.
    const { resolvePoolShape } = await import('./localPool')
    const { walks: poolWalks, concurrency: poolConc } = resolvePoolShape({
        localConfig: fetched?.localConfig,
        payload,
    })
    // Taille du pool affichée par la vue (voir plus bas pour le remplissage maximum).
    let liveWalks = poolConc

    // J-085 : l'instance réduite est réindexée — les frames live du moteur
    // portent les ids réduits, la vue live (itemMap) les ids d'origine.
    // Tôle importée avec PLUSIEURS formats : une frame du moteur donne le RANG
    // de chaque tôle, pas son format (bpp/mod.rs::layout_event), et l'ordre des
    // rangs n'est pas celui des formats (vu : le moteur ouvre la plus petite
    // tôle d'abord). Sans le format, la vue dessinait des rectangles jusqu'à
    // l'image finale. On le DÉDUIT des pièces posées (dans quel contour elles
    // tiennent, zones comprises, stock respecté) : `binFormats` et la boîte de
    // chaque rang partent avec la frame, comme sur la frame finale. Choix
    // gardé stable d'une frame à l'autre, par walk. Job à un seul format ou
    // sans tôle importée : rien n'est ajouté, la frame est celle d'avant.
    const formatHints = new Map()
    // Remplissage maximum : pas de « posées sur demandées » (une fiche cochée n'a pas de
    // quantité demandée), la vue dit les lots à la place.
    const requestedTotal = payload?.maxFill
        ? 0
        : (payload?.parts || []).reduce((n, p) => n + (p.count || 0), 0)
    const liveHandler = !onLive
        ? undefined
        : (evt) => {
              const idMap = payload?.meta?.idMap
              const remapped = Array.isArray(idMap)
                  ? (evt?.items || []).map((it) => [idMap[it[0]] ?? it[0], ...it.slice(1)])
                  : evt?.items
              const decorated = decorateLiveLayout({ ...evt, items: remapped }, payload)
              // Distance au bord : le format de chaque rang se déduit contre les
              // conteneurs MOTEUR, donc sur les poses du repère moteur (une frame
              // déjà réelle y est ramenée pour la déduction seulement) ; la frame
              // passe ensuite au repère réel, une fois (`liveFrameToReal`).
              const edgeD = edgeShiftOf(payload)
              const formatItems = edgeD && decorated?.edgeReal
                  ? shiftLiveItems(decorated.items, -edgeD)
                  : decorated?.items
              // Tôle illimitée : la frame finale porte déjà la tôle EXACTE de
              // chaque rang (stock d'abord), la déduction ne la remplace pas.
              const knowsFormats = payload?.stockPriority && decorated?.stage === 'final'
              onLive(liveFrameToReal({
                  ...decorated,
                  ...(knowsFormats ? {} : liveFormatFields(payload, formatItems, formatHints, evt?.worker ?? 0)),
                  // Tôle importée : contour + zones (chemins prêts à dessiner,
                  // par format) pour la vue live ; {} pour un job rectangulaire.
                  // Reste dans le navigateur : jamais envoyé, jamais stocké.
                  ...liveShapeFields(payload),
                  // J-090 : la vue puise itemMap dans la frame quand le job est
                  // 100 % client (pas d'itemMap sur le doc serveur).
                  itemMap: itemMap || evt?.itemMap,
                  // J-093 : taille du pool affichée par la vue (stat libellée).
                  walks: liveWalks,
                  // Pièces demandées au total : la vue live en tire « n sur m
                  // pièces posées » tant qu'aucune disposition ne tient.
                  requested: requestedTotal,
              }, payload))
          }

    // J-093 : pool de walks (taille imposée serveur, 1 = chemin mono-walk
    // historique inchangé). runPool orchestre spawn/seeds/merge moteur.
    // Remplissage maximum : l'orchestrateur 3i (sous-calculs à une recherche,
    // même forme de retour). Sans fiche cochée, le chemin d'avant, inchangé.
    const pool = await import('./localPool')
    const { runPool } = pool
    // Remplissage maximum : les sens tournent ensemble, une recherche chacun, au plus
    // effectiveWalks (2 sur téléphone) ; la vue affiche ce nombre, pas la concurrence du palier.
    if (payload?.maxFill) liveWalks = Math.max(1, Math.min(pool.dirBiases(payload?.engineConfig?.biases).length, pool.effectiveWalks(poolConc)))
    const poolOptions = { onLive: liveHandler, walks: poolWalks, concurrency: poolConc, deadline }
    // Une seule lecture de l'historique, même après une tentative directe.
    // Les poses précédentes ne font partie ni du payload ni de sa graine.
    let previous = null
    let resume = null
    let historyRead = false
    const finalPayload = () => localCutSources
        ? { ...payload, cutSources: localCutSources, ...(layerPlans ? { layerPlans } : {}) } : payload
    const assemble = async (result, requested, fallbacks) => {
        if (!historyRead && ownerId && projectSlug && fetched?.mode === 'client-built') {
            historyRead = true
            try {
                previous = await previousOrderResult({ projectSlug, jobSlug, ownerId })
                resume = previousPlan(previous, payload, revisions, orderCompatibilityKey(fetched))
            } catch { /* historique local indisponible : conserver le calcul libre */ }
        }
        return assembleBrowserArtifactsOffThread({
            result, payload: finalPayload(), sources, jobSlug,
            ...(resume ? { resume } : {}),
            withPositions: fetched?.mode === 'client-built',
            // §17.2 : état avant post-pass pour le harnais, hors graine.
            qa: { dumpPrePostPass: typeof window !== 'undefined' && window.__QA_DUMP_PRE_POSTPASS === true },
        }, { fallbacks, requested, isCancelled, deadline })
    }
    // Stock serré : le worker de finalisation cherche le motif et contrôle
    // ses coupes en une passe, sans envoyer une commande refusée au solveur.
    let compact = pendingCapacity
        ? { ok: true, result: { problem: 'bpp', alternatives: [], capacityTrial: true } }
        : null
    // Stock suffisant : seul un plan complet, contrôlé et déjà exporté peut
    // remplacer le pool. À défaut, le solveur garde son budget intégral.
    let directPlan = null
    if (!pendingCapacity && !openStrip && fetched?.mode === 'client-built'
        && typeof Worker !== 'undefined' && canTryDirectSeries(finalPayload())) {
        try {
            const candidate = await assemble({ problem: 'bpp', alternatives: [], directSeries: true }, requestedTotal)
            if (candidate.cancelled) return { ok: false, error: 'cancelled' }
            if (!candidate.cutExportError && !candidate.allAlternativesInvalid
                && candidate.placed === requestedTotal && candidate.liveLayout?.items?.length === requestedTotal
                && candidate.alternatives?.length === 1 && candidate.result?.alternatives?.length === 1
                && candidate.alternatives[0].strategy === payload.engineConfig.biases[0]
                && candidate.alternatives[0].report?.cutClearance?.status === 'measured') {
                directPlan = candidate
                compact = { ok: true, result: candidate.result }
                liveWalks = 1
            }
        } catch (error) {
            console.warn('[local] direct series failed', error)
        }
        if (isCancelled?.() || pool.isPoolCancelled(jobSlug)) return { ok: false, error: 'cancelled' }
    }
    if (openStrip) {
        const original = payload
        const budget = original.engineConfig.time_budget_sec
        const trial = Math.min(8, Math.floor(budget / 2))
        payload = {
            ...original, problem: 'spp', instance: openStrip.instance, meta: null, openStripTrial: true,
            engineConfig: {
                ...original.engineConfig, time_budget_sec: trial, two_phase: false,
                max_strip_width: openStrip.maxWidth, raw_holes: openStrip.rawHoles,
            },
        }
        const start = performance.now()
        try {
            // A strip that fits the engine's bounding box can still fail on
            // the original DXF. Skip queued retries only after verifying a
            // complete plan for every requested direction.
            let verifiedWave
            const verifyStripWave = async runs => {
                const valid = await completeStripAlternatives(runs, payload, localCutSources)
                const directions = payload.engineConfig.biases
                if (!valid.length || !directions?.every(d => valid.some(a => a.bias === d))) return false
                verifiedWave = valid
                return true
            }
            const attempt = await runPool(jobSlug, payload, { ...poolOptions, verifyStripWave })
            if (attempt.error === 'cancelled') return { ok: false, error: 'cancelled' }
            if (attempt.ok) {
                const valid = verifiedWave ?? await completeStripAlternatives(attempt.result.alternatives, payload, localCutSources)
                if (valid.length) compact = { ...attempt, result: { ...attempt.result, alternatives: valid } }
            }
        } catch (error) {
            console.warn('Single-sheet trial failed', error)
        }
        if (pool.isPoolCancelled(jobSlug)) return { ok: false, error: 'cancelled' }
        if (!compact) {
            const used = Math.min(trial, Math.ceil((performance.now() - start) / 1000))
            payload = { ...original, engineConfig: { ...original.engineConfig, time_budget_sec: budget - used } }
        }
    }
    const outcome = compact ?? (payload?.touchingCircleLayouts ? {
        ok: true,
        result: {
            problem: 'bpp',
            alternatives: [{ structural: true, selfContained: true, solution: { layouts: payload.touchingCircleLayouts } }],
        },
    } : payload?.maxFill
        ? await runMaxFillJob(jobSlug, payload, { ...poolOptions, runPool })
        : await runPool(jobSlug, payload, { ...poolOptions, keepFallbacks: true }))
    if (!outcome.ok) {
        // J-093 : annulation — le serveur a déjà finalisé + refundé via
        // POST /cancel ; JAMAIS de local-fail ensuite.
        if (outcome.error === 'cancelled') {
            return { ok: false, error: 'cancelled' }
        }
        // Échec (engine, memory_cap, crash) = refund, pas de quota consommé.
        // Plan 2026-09-05 §1.2b : un `unfit` structuré (infaisabilité
        // bande/capacité) part avec le local-fail pour l'UI (bandeau).
        const unfit = outcome.result?.unfit
            || (String(outcome.error || '').includes('no feasible solution')
                ? { reason: 'strip' }
                : null)
        // Lot E0 : le moteur refuse la géométrie d'UN item — on nomme le
        // fichier et la pièce au lieu de « arrêté de façon inattendue ».
        const { itemGeometryTarget } = await import('./localGeomError')
        const geomHit = itemGeometryTarget(outcome.error, itemMap || payload?.itemMap, payload?.meta?.idMap)
        // Lot A : le moteur n'a trouvé de place pour UNE pièce nulle part
        // (pièce à la cote exacte) — même nommage fichier + rang, autre code.
        const { itemUnplaceableTarget } = await import('./localGeomError')
        const unplaceable = geomHit ? null : itemUnplaceableTarget(outcome.error, itemMap || payload?.itemMap, payload?.meta?.idMap)
        const geom = geomHit || unplaceable
        // Moteur : la bande n'a pas de place pour le conteneur (tôle trop petite pour
        // les pièces et l'espacement) — son message anglais ne part pas à l'écran.
        const stripTooSmall = !geomHit && !unplaceable && serverRefusalCode(outcome.error) === 'strip_height'
        // Remplissage maximum : rien à poser du tout (aucune fiche fixe, aucun lot,
        // aucune pièce en plus) — refus remboursé, avec son propre code.
        const maxFillNone = outcome.error === 'max_fill_none'
        const code = geomHit ? 'item_geometry' : unplaceable ? 'item_unplaceable' : stripTooSmall ? 'strip_height'
            : maxFillNone ? 'max_fill_none' : null
        if (obsolete()) return { ok: false, error: 'cancelled' }
        if (!await reportLocalFailure(jobSlug, {
            error: code || outcome.error,
            ...(unfit ? { unfit } : {}),
            ...(geom ? { geom } : {}),
        })) return { ok: false, error: 'publication_unconfirmed' }
        // Le diagnostic reste dans le registre local. Le remboursement ne
        // dépend jamais de sa disponibilité.
        let diagnostic = null
        if (unplaceable && placementSheets) {
            const { diagnoseUnplaced } = await import('./localPayloadBuilder')
            diagnostic = diagnoseUnplaced(unplaceable, itemMap, payload, placementSheets)
        }
        return {
            ok: false,
            error: code || outcome.error,
            ...(diagnostic ? { diagnostic } : {}),
            memory: outcome.memory,
            unfit,
            geom,
        }
    }

    const result = outcome.result
    // P4 : fin du solve wasm — tout l'aval (grille, post-pass, SVG) est
    // la finalisation. Horodatage harnais + état « Finalisation… ».
    if (typeof performance !== 'undefined') {
        try { globalThis.__solveDoneAt = performance.now() } catch { /* */ }
    }
    if (onLive && !directPlan) {
        try { onLive({ stage: 'finalizing' }) } catch { /* */ }
    }
    // Two rAF: let Vue paint « Finalisation… » before the (possibly
    // synchronous) post-pass starts. Without this the champion lock and a
    // fast worker collapse the stage into `final` in the same tick.
    // Jamais d'attente sans fin : un onglet caché (ou un panneau que le
    // navigateur ne dessine plus) suspend requestAnimationFrame, et le calcul,
    // fini côté moteur, restait « en recherche » jusqu'au retour sur l'onglet
    // (constat du 26/11 : 5 min pour une pièce, fin au premier affichage).
    // Onglet caché : pas d'attente ; sinon deux images ou 200 ms au plus.
    if (!directPlan) await yieldForPaint()
    // AC6 (L2-ter) : miroir minimal de l'observabilité serveur — les
    // alternatives écartées laissent un diagnostic (raison + stratégie),
    // jamais une perte silencieuse. Portée FONCTION : le return et le
    // record y accèdent (une déclaration de bloc provoquait un
    // ReferenceError APRÈS le post de quota — job réussi affiché en crash).
    const localDiscarded = []
    // AA3(c) (vérif L1 2026-09-05) : la géométrie de la solution ne doit
    // vivre sous AUCUN proxy réactif — les passes et la finalisation
    // parcourent des dizaines de milliers de coordonnées (profil V8 :
    // 0,15 s de seul proxy get) et le stockage registre n'a pas besoin de
    // la réactivité profonde (les frames live, elles, restent réactives).
    markRaw(result)
    markRaw(payload)
    // QA (vérif 2026-09-04) : pré-état moteur AVANT post-pass, pour les
    // diagnostics de parité navigateur/serveur (e2e le dump).
    if (typeof window !== 'undefined') {
        // P4 : le clone profond est un long task — hors chemin critique
        // (le worker a déjà sa copie via postMessage).
        const snap = result
        setTimeout(() => {
            try { window.__lastSolveResult = JSON.parse(JSON.stringify(snap)) } catch { /* */ }
        }, 0)
    }
    // Total réel demandé = somme des quantités d'origine (payload.parts porte
    // les counts complets, indépendamment de l'instance réduite meta).
    // Remplissage maximum : le demandé vaut le posé, plus les pièces fixes qui manquent
    // (le calcul d'avant lirait une fiche cochée comme sa proportion).
    let requested = (payload?.parts || []).reduce((n, p) => n + (p.count || 0), 0)

    // Pass structurel (grille canonique) — miroir de core/structure.py :
    // SPP, item rectangulaire dominant + petites pièces → alternative
    // 'grid' (colonnes exactes + zones denses), comparée à la tolérance
    // STRUCT_TOL puis AJOUTÉE aux alternatives moteur AVANT les artefacts
    // (le remap J-085 de buildAlternativeArtifacts s'applique pareil).
    // Échec quelconque ⇒ silencieux, résultat moteur inchangé. onZone remonte
    // la progression de remplissage (feedback pendant la phase silencieuse).
    // L'annulation réelle transite par cancelPool (préfixe zones) qui fait
    // lever ZONE_CANCELLED par les sous-solves — l'ancien hook isCancelled
    // (drapeau jamais armé) était du code mort, supprimé (audit 2026-08-31).
    try {
        const struct = await buildGridAlternative(jobSlug, payload, result, {
            deadline,
            onZone: (z) => onLive && onLive({ type: 'zone', ...z }),
            concurrency: poolConc,
            cutSources: localCutSources || payload.cutSources,
        })
        if (typeof window !== 'undefined') {
            // Fusion et non écrasement : le second write détruisait le
            // diagnostic détaillé de buildGridAlternative (sonde QA).
            window.__structDiag = struct
                ? { ...(window.__structDiag || {}), built: true, width: struct.strip_width }
                : { ...(window.__structDiag || {}), built: false }
        }
        if (struct) result.alternatives = [struct, ...(result.alternatives || [])]
    } catch (e) {
        if (e === ZONE_CANCELLED) {
            // Annulation utilisateur pendant les zones : sortie propre, la
            // carte du job suit le flux « cancelled » — JAMAIS de local-fail.
            return { ok: false, error: 'cancelled' }
        }
        if (typeof window !== 'undefined') {
            window.__structDiag = { ...(window.__structDiag || {}), built: false, error: String(e) }
        }
        console.warn('structural grid pass failed', e)
    }

    let reoptimization = null

    // Artefacts calculés navigateur (SVG/rapport/DXF), forme serveur.
    // assembleBrowserArtifacts applique l'expansion meta + post-pass et
    // MUTE les layouts — `placed` est donc recalculé APRÈS. P4 : Worker
    // (repli thread principal si indisponible).
    let alternatives = []
    let liveLayout = null
    let placed = 0
    let allAlternativesInvalid = false
    // Tôles du `.job` SheetCam de chaque alternative affichée (même rang).
    let jobSheets = null
    {
        const assembled = directPlan ?? await assemble(result, requested, outcome.fallbacks)
        if (assembled.cancelled || obsolete()) return { ok: false, error: 'cancelled' }
        if (pendingCapacity && (assembled.allAlternativesInvalid || assembled.cutExportError
            || assembled.placed !== requested || !assembled.alternatives?.length)) {
            const refusal = { error: 'capacity_exceeded', unfit: pendingCapacity }
            if (!await reportLocalFailure(jobSlug, refusal)) return { ok: false, error: 'publication_unconfirmed' }
            return { ok: false, ...refusal }
        }
        if (assembled.cutExportError) {
            if (!await reportLocalFailure(jobSlug, { error: assembled.cutExportError })) return { ok: false, error: 'publication_unconfirmed' }
            return { ok: false, error: assembled.cutExportError }
        }
        alternatives = assembled.alternatives || []
        reoptimization = assembled.reoptimization
        liveLayout = assembled.liveLayout || null
        placed = assembled.placed || 0
        if (assembled.maxFillStats) requested = assembled.maxFillStats.requested
        allAlternativesInvalid = !!assembled.allAlternativesInvalid
        if (assembled.localDiscarded?.length) {
            localDiscarded.push(...assembled.localDiscarded)
        }
        if (assembled.result?.alternatives) {
            result.alternatives = assembled.result.alternatives
        }
        jobSheets = Array.isArray(assembled.jobSheets) ? assembled.jobSheets : null
        if (typeof window !== 'undefined' && assembled.structMultiDiag) {
            window.__structMultiDiag = assembled.structMultiDiag
        }
        // §17.2 : quand TOUTES les alternatives sont écartées, il n'y a ni
        // record ni artefact — sans ce relais, le cas le plus grave est
        // aussi le seul qu'on ne peut pas mesurer. QA seulement.
        if (typeof window !== 'undefined' && assembled.qaDiscarded?.length) {
            window.__QA_LAST_DISCARDED = assembled.qaDiscarded
        }
        if (liveHandler && liveLayout) {
            try { liveHandler(liveLayout) } catch { /* reveal reste la source */ }
        }
    }

    // V8 : toutes les alternatives rejetées par la garde physique →
    // local-fail (refund), message dédié — JAMAIS un job done à 0 pièce.
    if (allAlternativesInvalid) {
        if (obsolete()) return { ok: false, error: 'cancelled' }
        if (!await reportLocalFailure(jobSlug, { error: 'all_alternatives_invalid' })) return { ok: false, error: 'publication_unconfirmed' }
        return { ok: false, error: 'all_alternatives_invalid' }
    }

    // La VRAIE tôle (distance au bord : `sheetFrames` ; sinon sheetDims, inchangé).
    const [sheetWidth, sheetHeight] = realSheetDims(payload, 0)
    const edgeD = edgeShiftOf(payload)
    // Z3 (vérif 2026-09-05) : solution partielle UTILE → leviers structurés
    // (miroir du serveur) : « n pièces non posées » + tôles nécessaires,
    // pièces max, espacement max. Aucun refund (décision propriétaire).
    let partialUnfit = null
    if (placed < requested) {
        try {
            const { capacityReport } = await import('./capacityClient')
            const { userMaxSpacing } = await import('./localPayloadBuilder')
            const inst = payload?.instance || {}
            // Distance au bord réglée : leviers sur les VRAIES tôles à BORD FIXE
            // (option `edge`, convention interne) — l'espacement max ne fait pas
            // bouger le bord. Sinon : le calcul d'avant, sur les conteneurs.
            const sheets = edgeD
                ? edgeCapacitySheets(payload)
                : Array.isArray(inst.bins)
                ? inst.bins.map((b, bi) => {
                    const outer = b.shape?.data?.outer || []
                    let w = 0, h = 0
                    for (const [x, y] of outer) { w = Math.max(w, x); h = Math.max(h, y) }
                    // Tôle importée : l'aire utile, pas la boîte.
                    const shaped = (payload?.shapedSheets || []).find((s) => s.id === bi)
                    return {
                        width: w,
                        height: h,
                        count: Number(b.stock) || 1,
                        ...(shaped
                            ? { usableAreaMm2: shaped.usableAreaMm2, perimeterMm: shaped.perimeterMm }
                            : {}),
                    }
                })
                : [{ width: sheetWidth, height: sheetHeight, count: 1 }]
            const spaceMm = Number(payload?.engineConfig?.min_item_separation) || 0
            const requestedMm = Number(payload?.requestedSpace ?? spaceMm) || 0
            // Remplissage maximum : les leviers parlent des pièces fixes (une fiche cochée
            // n'a pas de quantité à tenir).
            const tickedIds = maxFillPinnedIds(payload)
            const capParts = (payload?.parts || []).map((p) => ({
                coords: p.coords,
                count: tickedIds?.has(String(p.id)) ? 0 : p.count,
            }))
            const cap = edgeD
                ? capacityReport(capParts, sheets, spaceMm,
                    { edge: Number(payload.requestedEdge) + (spaceMm - requestedMm) })
                : capacityReport(capParts, sheets, spaceMm)
            partialUnfit = {
                reason: 'partial',
                unplaced: requested - placed,
                ...(cap ? {
                    ratio: cap.ratio,
                    sheetsNeeded: cap.sheetsNeeded,
                    maxPartsAtSpacing: Object.values(cap.maxPartsAtSpacing || {})
                        .reduce((n, v) => n + Number(v || 0), 0),
                    // Sortie : espacement DEMANDÉ (interne - marge).
                    ...userMaxSpacing(cap.maxSpacingForFitMm, spaceMm - requestedMm, payload.zeroSpacingMargin),
                } : {}),
            }
        } catch { /* leviers best-effort : le badge unplaced reste */ }
    }
    // --- lot J4 : un `.job` SheetCam par tôle, si le projet vient d'un `.job`
    //
    // On l'attache aux alternatives JUSTE AVANT l'enregistrement, sur les
    // layouts APRÈS post-pass — c'est l'état livré, celui que l'utilisateur
    // voit et coupe. Best-effort ENCADRÉ : un `.job` impossible à écrire
    // (dessin absent du fichier déposé, règle 5 de l'étude) ne doit pas
    // faire perdre le résultat de nesting lui-même, mais il ne doit pas non
    // plus se taire — la raison est enregistrée et la fiche l'affiche.
    let jobError = null
    if (sheetcamContext && alternatives.length) {
        try {
            // `sheetcamJobResult` ré-exporte le lecteur : un import DYNAMIQUE
            // relatif vers `../../shared/…` ne resterait pas valide dans le
            // bundle serveur (Rollup résout depuis l'emplacement du CHUNK, pas
            // de la source — le build de l'image le refuse, celui du poste ne
            // le voit pas). Les imports dynamiques VOISINS (`./…`) sont sûrs.
            const {
                buildNestedJobs, buildNestedJobsFromSources, sheetsFromLayouts, parseSheetCamJob,
            } = await import('./sheetcamJobResult')
            const { layoutTransforms, nestedInForLayout } = await import('./localBridge')
            attachSheetcamJobs(alternatives, { jobSheets, result, payload, sheetcamContext }, {
                buildNestedJobs, buildNestedJobsFromSources, sheetsFromLayouts, parseSheetCamJob,
                layoutTransforms, nestedInForLayout, normalizeLayouts,
            })
        } catch (e) {
            // `SheetCamJobError.code` est DÉJÀ une clé i18n : elle voyage
            // telle quelle jusqu'à la fiche, jamais un message technique
            // brut à l'écran (piège #24).
            jobError = sheetcamExportError(e)
        }
    }

    // Noms affichés des fichiers posés (CSV des positions) : un record sans eux
    // retombe sur le slug. Additif, jamais envoyé au serveur.
    // Positions : seulement pour un job construit DANS le navigateur (projet « Cet
    // appareil »). Les noms de fichiers nécessaires au CSV proviennent des fiches locales.
    dropPositionsUnlessBrowserBuilt(alternatives, fetched?.mode)
    if (fileNames) {
        for (const alt of alternatives) {
            // Noms des fichiers posés : ceux des positions et ceux des formes d'aperçu (rapport PDF).
            const used = new Set([
                ...(alt.positions || []).flatMap((s) => s.rows.map((r) => r.fileSlug)),
                ...(alt.svgSlugs || []).flatMap((l) => l || []),
                // Remplissage maximum : toute fiche nommée par le rapport des lots (même à 0 pièce
                // posée) garde son nom dans le record.
                ...maxFillSlugs(alt.report?.maxFill, payload?.maxFill),
            ])
            const names = Object.fromEntries([...used].filter((k) => fileNames[k]).map((k) => [k, fileNames[k]]))
            if (Object.keys(names).length) alt.fileNames = names
        }
    }

    let orderFields = {}
    if (ownerId && projectSlug && fetched?.mode === 'client-built') {
        try {
            orderFields = orderResultFields({
                fetched, payload, alternatives, projectSlug, jobSlug, ownerId, previous, fileNames, itemMap,
            })
            if (orderFields?.orderSnapshot) {
                const seed = resumeSeedFor(payload, result, revisions)
                if (seed) orderFields.resumeSeed = seed
                if (reoptimization) orderFields.reoptimization = reoptimization
                if (seed && !sheetcamContext && !jobError) {
                    const edit = manualSeed(fetched, payload, result, normalizeLayouts)
                    if (edit) orderFields.manual = edit
                }
            }
        } catch { /* un échec du comparatif ne doit pas faire perdre les DXF */ }
    }
    if (obsolete()) return { ok: false, error: 'cancelled' }
    // Préparer la comptabilité avant la transaction. Aucun import différé
    // entre la validation locale et le POST de fin de calcul.
    const { thinPartsSummary } = await import('./localGeomError')
    const { parts: thinParts, count: thinCount } = thinPartsSummary(
        result?.thin_items, itemMap || payload?.itemMap, payload?.meta?.idMap,
    )
    const publication = {
        slug: jobSlug, projectSlug: projectSlug || null, createdAt: Date.now(),
        ...(ownerId ? { ownerId } : {}), quotaPending: true,
    }
    try {
        await saveLocalResult({
            ...publication,
            ...orderFields,
            ...(jobError ? { sheetcamJobError: jobError } : {}),
            // Lot J4-bis : les constats de reserve d'amorce (refus, trous
            // retires du nesting) voyagent jusqu'au record, donc jusqu'a
            // l'ecran. Sans cela la degradation est SURE mais MUETTE :
            // l'utilisateur ne sait pas qu'un trou a ete laisse vide.
            ...(payload?.leadInReserve?.length
                ? { leadInReserve: payload.leadInReserve }
                : {}),
            // Payload préparé par nos serveurs (projet « Nos serveurs » calculé ici,
            // par exemple à cause d'une distance au bord) : le rapport PDF dit alors
            // « calcul fait sur nos serveurs », pas « avant cette version ».
            ...(fetched?.mode === 'client-built' ? {} : { serverPrepared: true }),
            problem: result?.problem || payload?.problem || null,
            isSpp: (result?.problem || payload?.problem) === 'spp',
            sheets: [[sheetWidth, sheetHeight]],
            // Distance au bord DEMANDÉE (mm), seulement quand elle diffère de
            // l'espacement (sinon aucune clé, record d'avant) : l'aperçu élargit
            // son cadre du dépassement permis.
            ...(edgeD && Number.isFinite(Number(payload?.requestedEdge))
                ? { requestedEdgeMm: Number(payload.requestedEdge) }
                : {}),
            // Tôle importée dont le décalage vers l'extérieur a été raccourci
            // (contour trop fin pour décaler si peu) : le bord effectivement tenu
            // (mm), plus prudent que le demandé ; la fenêtre de résultat le dit.
            ...edgeAppliedFields(payload),
            requested,
            placed,
            alternatives,
            liveLayout,
            ...(partialUnfit ? { unfit: partialUnfit } : {}),
            // AC6 (L2-ter) : miroir navigateur — les options écartées par
            // la garde physique restent tracées dans le record (compteur +
            // raisons), hydratées comme le champ serveur.
            ...(localDiscarded?.length ? { discardedAlternatives: localDiscarded } : {}),
            meta: { memory: outcome.memory, searchBudgetSec },
        }, {
            sourceSlugs: fetched?.mode === 'client-built' && projectSlug
                ? fetched.files.map(file => file.slug) : [],
            isCancelled: obsolete,
        })
    } catch (cause) {
        invalidateLocalRecords()
        if (obsolete()) return { ok: false, error: 'cancelled' }
        // Ne pas transmettre le message IndexedDB, qui peut citer un fichier.
        // Un échec du signalement ne doit pas provoquer un 2e POST du registre.
        const error = cause?.message === 'local_geometry_missing' ? 'geometry_missing' : 'local_storage_failed'
        if (!await reportLocalFailure(jobSlug, { error })) return { ok: false, error: 'publication_unconfirmed' }
        return { ok: false, error }
    }
    // Le statut terminé peut arriver par SSE avant la réponse de local-quota.
    invalidateLocalRecords()
    const best = alternatives[0] || {}
    if (obsolete()) return { ok: false, error: 'cancelled' }
    const receipt = await boundedAccounting(signal => $fetch(`/api/results/${jobSlug}/local-quota`, {
        method: 'POST', retry: 0, signal,
        body: {
            placed,
            // Lot E1 : le compte d'ITEMS demandés (quantité × pièces de
            // chaque fichier ; E4-a : une fiche multi-pièces non éclatée
            // compte SES BLOCS — 1 item par pose de dessin rigide). Le
            // serveur d'un projet « cet appareil » ne connaît que des
            // quantités de fichiers : sans ce scalaire, il annonçait
            // « 1 pièce demandée » pour un fichier de 17 pièces et le
            // badge « toutes les pièces posées » sortait en rouge sur un
            // résultat complet.
            requested,
            // Lot E2 : pièces plus fines que l'espacement (le gonflement
            // d'import a pris le repli). Même champ que le chemin serveur.
            ...(thinParts.length ? { thinParts, thinCount } : {}),
            // Livraison dégradée (fusion en échec : meilleur walk sans
            // finition) : le code seul, pour que la base et l'admin la voient.
            ...(result?.degraded?.reason ? { degraded: String(result.degraded.reason) } : {}),
            layoutCount: best.layoutCount ?? 0,
            density: best.density ?? null,
            ...(partialUnfit ? { unfit: partialUnfit } : {}),
        },
    }), undefined, stopSignal).then(value => ({ value }), error => ({ error }))
    if (obsolete()) return { ok: false, error: 'cancelled' }
    if (receipt.value?.ok === true) {
        // Une panne de ménage ne remet pas en cause un reçu valide.
        await boundedAccounting(() => confirmPublishedResult(publication), 3000).catch(() => {})
    } else {
        const error = receipt.error
        const conflict = (error?.response?.status ?? error?.statusCode ?? error?.status) === 409
        const status = await recoverPublication(publication, {
            placed, requested, layoutCount: best.layoutCount ?? 0,
        }, obsolete, conflict, scope)
        if (obsolete()) return { ok: false, error: 'cancelled' }
        if (status !== 'confirmed') return { ok: false, error: status }
    }
    if (obsolete()) return { ok: false, error: 'cancelled' }
    // J1 : la révélation finale dessine chaque tôle avec SA forme (la frame
    // enregistrée dans le record, elle, ne porte aucun chemin de forme).
    return { ok: true, alternatives, liveLayout: withLiveShapes(liveLayout, payload), itemMap, discarded: localDiscarded }
}
