/**
 * PR4 (flag-gated internal QA — invisible pour l'utilisateur) : pilote le
 * bundle géométrie WASM côté navigateur, en lazy-loading. Rien n'est chargé
 * tant que le flag est OFF ou qu'aucun job local ne démarre. Un seul worker
 * par onglet, réutilisé (le WASM reste chargé — réutilisation gratuite).
 *
 * Le chemin client est un substitut EXACT du chemin serveur : mêmes sorties
 * (verrou déterminisme natif↔wasm tol. 0 + exports_check natif vs Python).
 */
import { isLocalComputeEnabled } from './localCompute'

let worker = null
let seq = 0
const pending = new Map()

function getWorker() {
    if (worker) return worker
    worker = new Worker('/workers/geometry.worker.js', { type: 'module' })
    worker.onmessage = (event) => {
        const { id, ...rest } = event.data || {}
        const settle = pending.get(id)
        if (settle) {
            pending.delete(id)
            settle(rest)
        }
    }
    worker.onerror = (event) => {
        // crash worker = reject propre de toutes les requêtes en attente,
        // pas de crash de page (pattern localCompute.js).
        for (const [, settle] of pending) settle({ ok: false, error: event.message || 'geometry worker error' })
        pending.clear()
        worker?.terminate()
        worker = null
    }
    return worker
}

function call(op, args) {
    if (!isLocalComputeEnabled()) {
        return Promise.resolve({ ok: false, error: 'local compute disabled' })
    }
    return new Promise((resolve) => {
        const id = ++seq
        pending.set(id, resolve)
        getWorker().postMessage({ id, op, ...args })
    })
}

const parse = (r) => (r.ok ? JSON.parse(r.result) : r)

/**
 * Bornes d'import du chemin navigateur (lot 2a,
 * `docs/PLAN-IMPORT-2026-09-09.md` §9.2).
 *
 * Le PLAFOND D'ENTITÉS est une propriété du fichier : même valeur partout
 * (Rust `nest-import::budget`, worker Python `MAX_ENTITY_LIMIT`) — ne pas
 * diverger. Le BUDGET DE TEMPS est une propriété de l'implémentation qui
 * lit : **20 s ici** (un onglet attend devant l'utilisateur) contre 60 s
 * côté worker (`IMPORT_TIME_BUDGET_S`, asynchrone). Arbitrage du 12/09,
 * §9.5 du plan d'import.
 */
export const IMPORT_MAX_ENTITIES = 10000
export const IMPORT_TIME_BUDGET_MS = 20000

/**
 * Import borné : rend l'`ImportResult` (parts/source_units/entity_count/
 * warnings) quand le fichier passe, `{ refusal }` quand une borne le refuse
 * (`reason` = entities | time | blockDepth, avec le compte d'entités et le
 * temps écoulé), `{ ok: false, error }` quand le worker ou le wasm échoue.
 *
 * Les bornes sont posées DANS le wasm, avant la décomposition : un refus
 * « trop lourd » ne coûte plus l'import entier (défaut C9 de la synthèse —
 * 4,9 s et 7,2 s payés pour un refus).
 */
export async function geoImportFile(bytes, tol = 0.01, limits = {}) {
    const r = parse(
        await call('import_file_limited', {
            bytes: Array.from(bytes),
            tol,
            maxEntities: limits.maxEntities ?? IMPORT_MAX_ENTITIES,
            timeBudgetMs: limits.timeBudgetMs ?? IMPORT_TIME_BUDGET_MS,
        }),
    )
    if (!r || r.ok === false) return r
    if (r.status === 'refused') return { refusal: r.refusal, message: r.message }
    return r.result
}

/**
 * Tôle importée d'un DXF : rend `{ contours, sourceUnits, entityCount,
 * warnings, openPaths, skippedEntities }` (un contour = anneau extérieur
 * fermé anti-horaire en mm dans le repère du DXF, `depth`, `parent`,
 * `areaMm2`, `bbox`), `{ refusal, message }` quand une borne refuse le
 * fichier (même forme que `geoImportFile`), `{ ok: false, error }` quand le
 * worker ou le wasm échoue. Mêmes bornes que l'import de pièces.
 */
export async function geoImportSheet(bytes, opts = {}) {
    const r = parse(
        await call('import_sheet_limited', {
            bytes: Array.from(bytes),
            tol: opts.tol ?? 0.01,
            maxEntities: opts.maxEntities ?? IMPORT_MAX_ENTITIES,
            timeBudgetMs: opts.timeBudgetMs ?? IMPORT_TIME_BUDGET_MS,
        }),
    )
    if (!r || r.ok === false) return r
    if (r.status === 'refused') return { refusal: r.refusal, message: r.message }
    return r.result
}

/**
 * Tôle moins les défauts dessinés à la main : `outer` (contour), `holes` (zones
 * interdites) et `defects` sont des anneaux en mm dans le même repère. Rend
 * `{ outer, holes, usableArea, pieces, lostArea, removedArea, changed, repairs,
 * maxShift, lostPieces, hazards }` (aires en mm² ; anneaux fermés anti-horaires),
 * ou `{ ok: false, error }` avec un code nommé : `sheet_no_usable_area`,
 * `sheet_bad_geometry`, `sheet_bad_defect`, `sheet_cut_too_complex`,
 * `sheet_cut_time_budget`, `sheet_cut_failed`, `sheet_cut_bad_input`.
 *
 * Deux descriptions de la même région :
 * - `outer` + `holes` : la tôle COUPÉE (le morceau de plus grande aire nette),
 *   pour le rapport, l'aire, le dessin et le DXF livré. `changed` false = les
 *   anneaux d'entrée, au bit près. `lostPieces` = `[{ outer, holes }]`, les autres
 *   morceaux (leurs aires font `lostArea`) ;
 * - le contour d'ORIGINE + `hazards` : ce que le moteur reçoit (zones, défauts et
 *   morceaux perdus réunis, COUPÉS par le contour). Aire du contour moins aires des
 *   `hazards` = `usableArea` : l'aire que le moteur en tire est juste.
 *
 * Un défaut est rempli en règle NON NULLE (défaut de SVG et de Canvas) : le
 * dessiner sans `fill-rule="evenodd"`, un chemin par défaut. Un cercle doit
 * arriver en polygone CIRCONSCRIT (sommets à r / cos(π/n)), sinon la corde laisse
 * de la tôle permise sur le défaut. Les coordonnées partent en CHAÎNES
 * (`String(x)`) : le lecteur de nombres du wasm peut se tromper d'un ULP.
 */
export async function geoCutSheet(outer, holes = [], defects = [], opts = {}) {
    const list = (a) => (Array.isArray(a) ? a : [])
    const ring = (r) => list(r).map((p) => [String(p?.[0]), String(p?.[1])])
    return parse(await call('cut_sheet', {
        json: JSON.stringify({
            outer: ring(outer),
            holes: list(holes).map(ring),
            defects: list(defects).map(ring),
            time_budget_ms: opts.timeBudgetMs ?? IMPORT_TIME_BUDGET_MS,
        }),
    }))
}
/**
 * Contour d'une tôle décalé de `distanceMm` (distance au bord réglée à part de
 * l'espacement) : positif vers l'EXTÉRIEUR, négatif vers l'intérieur, vraie
 * distance euclidienne (coins arrondis). Le conteneur rendu n'est jamais plus
 * grand que le décalage exact.
 *
 * Rend `{ ring, pieces, lostAreaMm2, maxShiftMm, appliedDistanceMm, voids }` :
 * - `ring` : anneau fermé, anti-horaire, grille 1e-4 mm, repère de l'entrée ;
 * - `pieces` / `lostAreaMm2` : vers l'intérieur, un goulet peut séparer la
 *   région ; le plus grand morceau est rendu, le reste est compté ;
 * - `appliedDistanceMm` : la distance appliquée, celle demandée sauf repli sûr
 *   (au plus 1 mm de moins en valeur absolue) ;
 * - `voids` : vides enfermés dans le conteneur, rendus seulement avec
 *   `opts.keepVoids` (à passer au moteur comme interdits). Sans l'option, un
 *   vide est un refus `offset_enclosed_void`.
 *
 * REJETTE avec une Error dont `message` et `code` sont le code du refus :
 * `offset_bad_input`, `offset_empty`, `offset_enclosed_void`,
 * `offset_too_complex`, `offset_failed`, `sheet_cut_time_budget` (ou le message
 * du worker si le calcul n'a pas pu partir). Les coordonnées partent en CHAÎNES,
 * comme pour `geoCutSheet`.
 */
export async function geoOffsetRing(ring, distanceMm, opts = {}) {
    const points = (Array.isArray(ring) ? ring : []).map((p) => [String(p?.[0]), String(p?.[1])])
    const spec = {
        ring: points,
        distance_mm: String(distanceMm),
        time_budget_ms: opts.timeBudgetMs ?? IMPORT_TIME_BUDGET_MS,
    }
    if (opts.segmentsPerTurn != null) spec.segments_per_turn = opts.segmentsPerTurn
    if (opts.keepVoids) spec.keep_voids = true
    const reply = await call('offset_ring', { json: JSON.stringify(spec) })
    if (!reply.ok) {
        const code = String(reply.error || 'offset_failed')
        throw Object.assign(new Error(code), { code })
    }
    const out = JSON.parse(reply.result)
    return {
        ring: out.ring,
        pieces: out.pieces,
        lostAreaMm2: out.lost_area_mm2,
        maxShiftMm: out.max_shift_mm,
        appliedDistanceMm: out.applied_distance_mm,
        voids: out.voids,
    }
}
export async function geoOpenHoles(outer, holes, spaceMm) {
    return parse(await call('open_holes', { json: JSON.stringify({ outer, holes, space_mm: spaceMm }) }))
}
export async function geoExportSvgSheet(spec) {
    const r = await call('export_svg_sheet', { json: JSON.stringify(spec) })
    return r.ok ? r.result : r
}
export async function geoComputeReport(spec) {
    return parse(await call('compute_report', { json: JSON.stringify(spec) }))
}
/** J-082 : DXF combiné d'une tôle (multi-sources, jumeau de build_part). */
export async function geoExportDxfSheet(slugs, sourcesBytes, spec) {
    // Older cached workers ignored cut_sources and copied unchecked entities.
    const r = await call('export_checked_dxf_sheet', {
        slugs,
        sources: sourcesBytes.map((b) => Array.from(b)),
        json: JSON.stringify({ ...spec, with_cut_counts: true }),
    })
    if (!r.ok) return r
    const [counts, content] = JSON.parse(r.result)
    if (!Array.isArray(counts) || counts.length !== spec.transforms.length
        || !counts.every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('cut_geometry_unverified')
    return { counts, content }
}

// Le marquage peut être ouvert ou ponctuel. Aucun de ses traits ne doit
// participer à l'extraction des faces de coupe ni au calcul du cadre.
export async function geoExportDxfMarks(bytes, transforms, outputUnit) {
    const r = await call('export_dxf_marks', {
        bytes,
        json: JSON.stringify({ transforms, output_unit: outputUnit }),
    })
    if (!r.ok || !r.result) throw new Error('cut_geometry_unverified')
    return r.result
}

/** J-090 : bytes DXF canoniques mm (import 100 % client — contrat d'export
 * par handle, miroir de la copie validDxf du pipeline serveur). */
export async function geoCanonicalDxf(bytes, tol = 0.01) {
    const r = await call('canonical_dxf', { bytes: Array.from(bytes), tol })
    return r.ok ? new Uint8Array(r.result) : r
}
/**
 * Lot E1 (« import avancé ») : le DXF canonique du dessin COMPLET mis à
 * l'échelle. Le facteur est celui de la dépose ; 1 rend le canonique tel quel
 * (l'option éteinte ne touche rien).
 */
export async function geoCanonicalDxfScaled(bytes, factor) {
    const r = await call('canonical_dxf_scaled', { bytes: Array.from(bytes), factor })
    return r.ok ? new Uint8Array(r.result) : r
}

/** Extract all children in one worker request, retaining the original bytes in IndexedDB. */
export async function geoExtractDxfParts(bytes, parts) {
    const response = await call('extract_dxf_parts', { bytes, parts })
    if (!response.ok) throw new Error('files.explodeGeometryMismatch')
    return response.result
}

/** J-090 : rotations pinwheel validées pour un filler dans un trou
 * (pré-passe meta J-085 côté navigateur). */
export async function geoPinwheelCapacity(holeRing, fillerCoords, spaceMm, allowed = null) {
    return parse(await call('pinwheel_capacity', {
        json: JSON.stringify({
            hole_ring: holeRing,
            filler_coords: fillerCoords,
            space_mm: spaceMm,
            allowed,
        }),
    }))
}

/**
 * QA (PR3) : calcule côté navigateur les artefacts d'un résultat résolu
 * (SVG coloré par tôle + rapport) via le PONT localBridge (J-082), pour
 * comparaison client/serveur. `payload` = le localPayload enrichi (parts,
 * engineConfig…) rapporté par local-payload. Best-effort : renvoie null si
 * les données manquent (jamais une rupture du flux).
 */
export async function computeClientArtifacts(result, payload) {
    try {
        const { buildAlternativeArtifacts, toServerShapeAlternatives } = await import('./localBridge')
        const arts = await buildAlternativeArtifacts(result, payload)
        if (!arts) return null
        const alts = toServerShapeAlternatives(result, payload, arts)
        if (!alts.length) return null
        // Forme historique attendue par local-result : sheets + report par alt.
        return alts.map((alt, i) => ({
            sheets: alt.svgs || [],
            report: alt.report || null,
            containers: arts[i]?.containers || [],
        }))
    } catch {
        return null
    }
}
