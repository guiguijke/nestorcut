/**
 * Dépôt d'un `.job` SheetCam — lot J4 de
 * `docs/ETUDE-JOB-SHEETCAM-2026-09-11.md` §8, point 1 de la consigne.
 *
 * ---------------------------------------------------------------------------
 * CE QU'UN `.job` EST, ET CE QU'IL N'EST PAS.
 *
 * Un `.job` porte la MISE EN PAGE d'un job de découpe (quelles pièces, à
 * quelle pose, dans quel ordre, avec quel outil) et un cache binaire de la
 * géométrie des dessins — cache que nous recopions sans jamais le décoder
 * (règle 6 de l'étude). Il ne porte PAS les dessins eux-mêmes : `DrawingFile`
 * est un chemin absolu vers le disque de l'utilisateur (règle 9).
 *
 * Un `.job` déposé seul ne peut donc produire AUCUNE pièce. Ce que l'on peut
 * faire, et qui est honnête, c'est :
 *   - dire exactement quels dessins il réclame, et en quelle quantité ;
 *   - prendre ceux qui sont déposés en même temps ;
 *   - pré-remplir la tôle et l'espacement avec ce que le fichier DIT, jamais
 *     avec une valeur inventée ;
 *   - et nommer ceux qui manquent, au lieu d'importer à moitié en silence.
 *
 * ---------------------------------------------------------------------------
 * L'APPARIEMENT SE FAIT SUR LE NOM DE FICHIER, et c'est la règle 9 qui
 * l'impose : le `.job` ne connaît de ses dessins que leur chemin, dont seul
 * le nom a un sens chez nous. La comparaison est insensible à la casse — un
 * `.job` écrit sous Windows porte `Piece_Trou.DXF` là où le fichier déposé
 * peut s'appeler `piece_trou.dxf`, et refuser pour cette raison serait un
 * refus pour rien.
 */

import { isSheetCamJob, jobDrawings, jobSheet, parseSheetCamJob, sameSheetCamSource } from '~~/shared/sheetcamJob.js'
import {
    DEFAULT_KERF_SAFETY_MM, spacingFromKerf,
} from '~~/shared/sheetcamReserve.js'

/** Nom comparable : casse et espaces ignorés (voir l'en-tête). */
const key = (name) => String(name || '').trim().toLowerCase()

/**
 * Sépare une dépose en « le `.job` » et « les dessins ».
 *
 * Rend `null` si aucun `.job` n'est déposé — le chemin d'import ordinaire
 * continue alors sans rien payer. Reconnaissance PAR SIGNATURE (piège #31),
 * jamais par l'extension : un `.job` renommé `.dxf` est reconnu, et un `.dxf`
 * renommé `.job` ne l'est pas.
 */
export async function splitSheetCamDrop(files, signal) {
    const list = Array.from(files || [])
    if (!list.length) return null
    const bytesOf = new Map()
    const jobFiles = []
    for (const file of list) {
        signal?.throwIfAborted()
        const bytes = new Uint8Array(await file.arrayBuffer())
        bytesOf.set(file, bytes)
        // Lot J8-c : TOUS les `.job` de la dépose sont des jobs de découpe —
        // on ne les FUSIONNE pas, mais on ne les IGNORE plus non plus
        // (défaut mesuré : le second `.job` disparaissait en silence).
        // L'ordre du dépôt fait foi pour les réglages pré-remplis.
        if (isSheetCamJob(bytes)) jobFiles.push(file)
    }
    if (!jobFiles.length) return null
    // Compat lot J4 : le PREMIER `.job` reste `jobFile`/`jobBytes`.
    return {
        jobFile: jobFiles[0],
        jobBytes: bytesOf.get(jobFiles[0]),
        drawings: list.filter((f) => !jobFiles.includes(f)),
        extraJobs: jobFiles.length - 1,
        // Lot J8-c — chaque `.job` du dépôt, AVEC ses octets : l'appelant
        // traite chacun (fiches, quantités, réglages) sans rien relire.
        jobs: jobFiles.map((f) => ({ jobFile: f, jobBytes: bytesOf.get(f) })),
    }
}

/** Un DXF homonyme ne désigne plus une géométrie unique dans un dépôt groupé. */
export function ambiguousJobDrawingNames(jobs) {
    const sourcesByName = new Map()
    const ambiguous = new Set()
    for (const { jobBytes } of jobs) {
        let job
        try { job = parseSheetCamJob(jobBytes) } catch { continue }
        for (const part of job.parts) {
            if (part.copyOf >= 0) continue
            const name = key(part.drawingName)
            const previous = sourcesByName.get(name)
            if (!previous) sourcesByName.set(name, jobBytes)
            else if (!sameSheetCamSource(previous, jobBytes)) ambiguous.add(name)
        }
    }
    return ambiguous
}

function existingJobDrawing(drawing, projectFiles, jobBytes) {
    const matches = projectFiles.filter((file) => {
        const index = file.sheetcam?.partIndex
        const sameDrawing = Number.isInteger(index) ? index === drawing.partIndex
            : drawing.label === drawing.name && key(file.sheetcam?.drawingName || file.name) === key(drawing.name)
        return sameDrawing && sameSheetCamSource(file.sheetcamJobBytes, jobBytes)
    })
    return matches.length === 1 ? matches[0] : null
}

/**
 * Apparie les dessins réclamés par le `.job` avec ceux qui ont été déposés.
 *
 * `read` : la sortie de `readSheetCamJob` (lot J4, `localImport.js`).
 * Rend `{ matched: [{ drawing, file }], missing: [drawing] }`.
 */
export function matchDrawings(read, droppedFiles) {
    const byName = new Map()
    for (const file of droppedFiles || []) byName.set(key(file.name), file)
    const matched = []
    const missing = []
    for (const drawing of read.drawings || []) {
        const file = byName.get(key(drawing.name))
        if (file) matched.push({ drawing, file })
        else missing.push(drawing)
    }
    return { matched, missing }
}

/**
 * Lot J6 — d'où vient la GÉOMÉTRIE de chaque dessin d'un `.job` déposé.
 *
 * Trois sources, par ordre de priorité (§9.62 point 3) :
 *
 *  1. le DXF déposé DANS LE LOT : géométrie source exacte, il gagne ;
 *  2. la fiche DU MÊME NOM déjà dans le projet : le DXF y a déjà été
 *     importé — on la réutilise au lieu d'importer deux fois la même pièce
 *     (P4-9 : redéposer un `.job` ne crée jamais de doublon) ;
 *  3. le BLOC BINAIRE du `.job`, décodé par `jobDrawings` — la fiche vient
 *     du `.job` et le DIT (`source: 'job'`).
 *
 * Tout le reste est un REFUS NOMMÉ par dessin : segment de type inconnu,
 * contour ouvert, arc incohérent — jamais un contour deviné ni avalé.
 *
 * LE LIEN BLOC ↔ DESSIN EST LE RANG DES ORIGINAUX (règle 6 de l'étude,
 * mesurée : « le bloc binaire est associé aux sections par leur rang ») :
 * le k-ième nom distinct parmi les sections originales, dans l'ordre du
 * fichier, désigne le k-ième bloc du cache. C'est le lien que SheetCam
 * écrit — et celui de NOTRE rendu (`jobRanksByDrawing`), si bien que le
 * `.job` rendu reste cohérent avec les fiches qui l'ont produit. Le DXF
 * déposé reste le correcteur : sa géométrie gagne toujours quand il est là.
 *
 * `projectFiles` : `[{ name, slug }]` — les fiches DÉJÀ dans le projet
 * (`files.js` les passe depuis `state.projectFiles`).
 *
 * Rend `{ matched, reusable, fromJob, refused }` :
 *  - `matched`   : `[{ drawing, file }]` — importer le DXF, il gagne ;
 *  - `reusable`  : `[{ drawing, slug }]` — attacher les réglages à la fiche
 *                  existante, rien de neuf à importer ;
 *  - `fromJob`   : `[{ drawing, block }]` — `block` est une entrée de
 *                  `jobDrawings`, sans erreur ;
 *  - `refused`   : `[{ drawing, code, params }]` — refus NOMMÉ.
 */
export function resolveJobDrawingSources(read, droppedFiles, projectFiles = [], jobBytes = null, ambiguousNames = new Set()) {
    const { matched, missing } = matchDrawings(read, droppedFiles)
    const projectByName = new Map()
    for (const f of projectFiles || []) {
        if (!f?.name || f.sheetcam || f.sheetcamJobBytes || f.source === 'job' || f.layerPlan) continue
        const name = key(f.name)
        if (ambiguousNames.has(name)) continue
        projectByName.set(name, projectByName.has(name) ? null : f.slug)
    }
    for (const match of matched) {
        const existing = existingJobDrawing(match.drawing, projectFiles, jobBytes)
        if (existing) match.existing = existing
    }

    // Les blocs du cache, DANS L'ORDRE DU FICHIER — et le lien par rang.
    //
    // Lot J9 (§9.76) : le lien est la SECTION ORIGINALE (copyOf < 0), dans
    // l'ordre du fichier — JAMAIS le rang des noms distincts. Les deux
    // coïncidaient tant qu'un dessin n'avait qu'une section originale (vrai
    // des 53 fichiers du verrou J6) ; j9-1 les départage : 4 blocs, 4
    // originaux, 1 seul nom. Chaque entrée `read.drawings` porte désormais
    // `originalRank` (le rang de SON originale parmi les originales).
    const blocks = jobDrawings(read?.job?.binary || null)
    const rankedOriginals = []
    for (const part of read?.job?.parts || []) {
        if (part.copyOf < 0) rankedOriginals.push(part)
    }
    const linkKnown = blocks != null && blocks.length === rankedOriginals.length

    const reusable = []
    const fromJob = []
    const refused = []
    for (const drawing of missing) {
        const name = key(drawing.name)
        const existing = existingJobDrawing(drawing, projectFiles, jobBytes)
        const slug = existing?.slug ?? projectByName.get(name)
        if (slug != null) {
            reusable.push({ drawing, slug })
            if (!existing) projectByName.delete(name)
            continue
        }
        if (!linkKnown) {
            // Flux illisible, ou autant de blocs que d'originales non
            // garanti : AUCUNE géométrie n'est attribuée — on ne devine
            // jamais (le garde a évité le pire sur j9-1 : aucune géométrie
            // à 10³⁸ n'est jamais sortie).
            refused.push({
                drawing,
                code: blocks == null ? 'sheetcamJobDrawing.undecodable' : 'sheetcamJobDrawing.linkUnknown',
                params: {},
            })
            continue
        }
        const rank = Number.isInteger(drawing.originalRank) ? drawing.originalRank : -1
        const block = rank >= 0 && rank < blocks.length ? blocks[rank] : null
        if (!block) {
            refused.push({ drawing, code: 'sheetcamJobDrawing.linkUnknown', params: {} })
            continue
        }
        if (block.error) {
            refused.push({ drawing, code: block.error.code, params: block.error.params })
            continue
        }
        fromJob.push({ drawing, block })
    }
    return {
        matched,
        reusable,
        fromJob,
        refused,
        // Le bloc de chaque dessin par NOM, pour les replis de l'appelant
        // (une fiche « déjà dans le projet » disparue entre-temps retombe
        // sur la géométrie du `.job` au lieu d'échouer). Premier original
        // du nom — les fiches multi-originales passent par `originalRank`.
        blockByName: linkKnown
            ? new Map(rankedOriginals.map((part, k) => [part.drawingName, blocks[k]]))
            : new Map(),
        blockByRank: linkKnown ? blocks : [],
    }
}

/**
 * Les réglages que le `.job` pré-remplit — et RIEN d'autre.
 *
 * `space` n'est jamais écrit directement : il se dérive du kerf par la règle
 * de production `2 × kerf + sécurité` (`spacingFromKerf`), qui est le seul
 * chemin qui garde les trois champs cohérents. Un `.job` sans kerf
 * exploitable ne pré-remplit pas l'espacement : on ne remplit pas un champ
 * avec une valeur inventée.
 */
export function prefillFromJob(read, { safetyMm = DEFAULT_KERF_SAFETY_MM } = {}) {
    const out = {}
    const sheet = read.sheet || jobSheet(read.job)
    if (sheet?.width > 0 && sheet?.height > 0) {
        out.sheet = { width: sheet.width, height: sheet.height, count: 1 }
    }
    // L'ESPACEMENT D'UN `.job` EST `2 x KERF + SECURITE` (§9.40, décision du
    // propriétaire du 13/09). La bande de kerf est centrée sur le chemin
    // d'outil, lui-même à kerf/2 du contour : elle s'étend donc jusqu'à UN
    // KERF ENTIER hors de chaque pièce, et deux pièces à moins de 2 x kerf ont
    // des bandes qui se recouvrent — la seconde coupe traverse de l'air déjà
    // coupé (perte d'arc, bord rongé). La règle 3.10 (`kerf + 2 x 0,25`) est
    // REMPLACÉE ; la sécurité est LE paramètre, 1 mm par défaut.
    //
    // Conséquence assumée sur la recette (kerf 1,5) : 4 mm au lieu de 2, et
    // les quatre éventails ne tiennent plus dans le trou de l'hôte (mesuré dès
    // 3,5 mm au §9.19). C'est un choix de QUALITÉ DE COUPE, pas un réglage de
    // densité — et l'utilisateur reste libre de changer les deux champs.
    const space = spacingFromKerf(read.kerfWidth, Number(safetyMm))
    if (space != null) {
        out.kerf = String(read.kerfWidth)
        out.safety = String(safetyMm)
        out.space = space
    }
    return out
}

/**
 * Les réglages de COUPE d'un dessin, tels que le nesting les consommera.
 *
 * `starts` : les points de départ LUS dans le bloc binaire du `.job`, chacun
 * relatif au centre de la boîte englobante du dessin (`offset`). C'est
 * `buildLocalPayload` qui les ramène en coordonnées du dessin, une fois la
 * géométrie importée — lui seul connaît cette boîte.
 *
 * LE LOT J4-bis-2 A RETIRÉ `startPosition` DE CE CHEMIN. La série complète
 * (§9.42) a montré que ce réglage désigne le coin d'où part la SÉQUENCE de
 * coupe, pas le départ d'un contour : entre « centre », « haut gauche » et
 * « haut droit », les points de départ du G-code sont identiques. La table de
 * coins des lots J3 et J4 n'existait pas, et la réserve aux quatre coins ne
 * couvrait pas le vrai départ d'un trou rectangulaire (milieu d'arête). Le
 * champ reste LU (`drawing.startPosition`) pour l'affichage et l'étude, il ne
 * gouverne plus rien.
 */
export function cutSettingsFor(drawing, {
    jobName = null,
    kerfWidth = null,
    allowOverlappingLeads = false,
} = {}) {
    return {
        drawingName: drawing.name,
        // Lot J9 : le rang de la SECTION ORIGINALE de cette fiche — le lien
        // au bloc du cache binaire ET au rang `[Part N]` du `.job` rendu
        // (une fiche par originale, §9.76 point 3). `label` est le nom de
        // fiche (« nom (2/4) » quand plusieurs originales partagent un nom).
        partIndex: Number.isInteger(drawing.partIndex) ? drawing.partIndex : null,
        originalRank: Number.isInteger(drawing.originalRank) ? drawing.originalRank : null,
        ...(drawing.label && drawing.label !== drawing.name ? { drawingLabel: drawing.label } : {}),
        // Nom du `.job` déposé : il donne son préfixe aux fichiers rendus
        // (`<nom>_tole1.job`), pour que l'utilisateur retrouve son job.
        ...(jobName ? { jobName } : {}),
        leadIn: Number(drawing.leadIn) || 0,
        leadInType: Number(drawing.leadInType) || 0,
        leadOut: Number(drawing.leadOut) || 0,
        leadOutType: Number(drawing.leadOutType) || 0,
        startPosition: drawing.startPosition ?? null,
        // Lot J4-ter — L'ÉCHAPPATOIRE, ET ELLE EST EXPLICITE. Allumée, la
        // réserve d'amorce n'est pas appliquée : les pièces se serrent, et
        // les amorces peuvent se croiser. C'est un choix d'atelier (chutes
        // sans valeur, tôle chère), jamais un défaut par défaut — éteinte, la
        // place de l'amorce est gardée comme le lot J4-bis-2 l'établit.
        allowOverlappingLeads: allowOverlappingLeads === true,
        // §9.51 : le kerf est la SEULE entrée des marges de la réserve — plus
        // de constante de perçage à transporter.
        kerfWidth: Number.isFinite(Number(kerfWidth)) ? Number(kerfWidth) : null,
        // VIDES À CE STADE, ET C'EST VOULU (lot J4-bis-3, §9.45). Le cache
        // binaire ne dit pas à quel dessin appartient chacun de ses blocs ; le
        // lot précédent l'a supposé par le RANG des sections, et cela inverse
        // les dessins dès qu'un `.job` les déclare dans un autre ordre que son
        // cache. L'appariement se fait par la GÉOMÉTRIE, donc après l'import :
        // `assignJobStarts` (`localImport.js`) les remplit, `files.js` les
        // pose sur la fiche. Un `.job` non tranchable les laisse vides, et
        // c'est le comportement « point non lu ».
        starts: (drawing.starts || []),
        origin: drawing.origin ?? null,
    }
}
