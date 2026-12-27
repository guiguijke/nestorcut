/**
 * J-082 : pont sortie moteur local → artefacts. Convertit la sortie BRUTE du
 * moteur WASM (solution jagua : placed_items item_id + transformation) et le
 * payload enrichi (parts : coords/holes/couleur/handles/file_slug, écrit par
 * le worker — mêmes données que la finalisation serveur) en :
 *   - specs du bundle géométrie (SVG coloré / rapport / DXF),
 *   - alternatives à la forme SERVEUR pour l'UI (report vérifié mesuré,
 *     offcut, strategy, density…).
 *
 * Équivalents serveur : parse_result_containers (placement.py) pour le
 * mapping item_id → pièce source, _finalize_alternative (core/main.py) pour
 * la forme du report. Parité : mêmes données d'entrée (input_items) et même
 * bundle que exports_check ⇒ artefacts identiques au chemin serveur.
 *
 * Pièges respectés : jagua 0.7.x exporte les rotations en DEGRÉS (tout
 * l'aval est en radians, cf placement.py) ; les ids moteur sont sérialisés
 * en string pour les maps JS (l'instance les porte en nombre).
 */
import { geoExportSvgSheet, geoComputeReport, geoExportDxfSheet } from './geometryClient'
import { attachDxfMarks } from '../utils/dxfMarkExport.js'
import { withSheetShapeSvg, shortHash } from '~~/app/utils/sheetDraw.js'
import { sortStockFirst, unlimitedLayoutTest } from '~~/app/utils/sheetStock.js'
import { maxFillCounts } from '../utils/maxFillReport.js'
import { netInflatedArea } from '../utils/maxFillBound.js'
import { alignFilledHosts, ringCentroid, rotationAllowed } from './structureClient'

const degToRad = (deg) => (deg * Math.PI) / 180

/** SPP : solution.layout (singulier) ; BPP : solution.layouts. */
export function normalizeLayouts(solution) {
    if (!solution) return []
    if (Array.isArray(solution.layouts)) return solution.layouts
    if (solution.layout) return [solution.layout]
    return []
}

/** Dimensions (mm) de la tôle d'un layout, comme bin_dims côté worker. */
export function sheetDims(payload, containerId) {
    const instance = payload?.instance || {}
    if (Array.isArray(instance.bins) && instance.bins.length) {
        // container_id = index du type de tôle dans instance.bins ; repli sur
        // la première (même garde que parse_result_containers).
        const bin = instance.bins[containerId] || instance.bins[0]
        const outer = bin?.shape?.data?.outer || []
        let w = 0
        let h = 0
        for (const [x, y] of outer) {
            w = Math.max(w, x)
            h = Math.max(h, y)
        }
        return [w, h]
    }
    // SPP : la tôle = la bande (max_strip_width × strip_height).
    return [
        Number(payload?.engineConfig?.max_strip_width) || 0,
        Number(instance.strip_height) || 0,
    ]
}

// ---------------------------------------------------------------------------
// Distance au bord (lot du 26/11/2026) : repère MOTEUR et repère RÉEL.
//
// Le moteur reçoit une tôle décalée de d = e − s (localPayloadBuilder) : une
// pose moteur (x, y) vaut (x + d, y + d) sur la vraie tôle, rotation inchangée.
// `sheetDims` reste le repère MOTEUR (les passes d'après-calcul y tiennent leur
// marge `space` du conteneur moteur, soit la distance au bord de la vraie
// tôle) ; tout ce qui est livré ou montré (containers, SVG, rapport, DXF, CSV,
// .job, record, vue live) lit le repère RÉEL. Le passage d'un repère à l'autre
// se fait en UN point : `layoutsToRealFrame`, après toutes les passes.
// d = 0 (payload sans `edgeShift`) : aucune de ces fonctions ne change rien.
// ---------------------------------------------------------------------------

/** Décalage moteur d (mm) d'un job à distance au bord ; 0 sinon. */
export function edgeShiftOf(payload) {
    const d = Number(payload?.edgeShift)
    return Number.isFinite(d) && d !== 0 ? d : 0
}

/** Repère réel du conteneur moteur `containerId` (payload.sheetFrames), ou null. */
function _sheetFrame(payload, containerId) {
    if (!edgeShiftOf(payload)) return null
    const frames = payload?.sheetFrames
    if (!Array.isArray(frames) || !frames.length) return null
    return frames[containerId] || frames[0] || null
}

/** Dimensions (mm) de la VRAIE tôle d'un layout : celles du repère réel à
 * distance au bord réglée, sinon exactement `sheetDims`. */
export function realSheetDims(payload, containerId) {
    const f = _sheetFrame(payload, containerId)
    if (f && Number.isFinite(Number(f.width)) && Number.isFinite(Number(f.height))) {
        return [Number(f.width), Number(f.height)]
    }
    return sheetDims(payload, containerId)
}

/** Anneaux RÉELS (contour d'origine + zones/défauts) d'un conteneur de tôle
 * importée : le repère réel s'il existe, sinon ceux du conteneur moteur (les
 * mêmes quand d = 0). null si illisible. */
function _realBinRings(payload, containerId, bin) {
    const f = _sheetFrame(payload, containerId)
    const data = f ? f : bin?.shape?.data
    if (!Array.isArray(data?.outer)) return null
    return { outer: data.outer, inner: Array.isArray(data.inner) ? data.inner : [] }
}

/**
 * Passe les layouts du repère MOTEUR au repère RÉEL, EN PLACE : (x, y) →
 * (x + d, y + d) sur chaque pose. Idempotent : un layout déjà passé
 * (`edgeReal`) ou une pose déjà vue (`moved`, partagé entre alternatives) n'est
 * jamais décalé deux fois. d = 0 : rien.
 */
export function layoutsToRealFrame(layouts, d, moved = new WeakSet()) {
    if (!d) return layouts
    for (const layout of layouts || []) {
        if (!layout || layout.edgeReal) continue
        for (const pi of layout.placed_items || []) {
            if (!pi || moved.has(pi)) continue
            moved.add(pi)
            const t = pi.transformation || {}
            const tr = t.translation || [0, 0]
            pi.transformation = { ...t, translation: [(tr[0] ?? 0) + d, (tr[1] ?? 0) + d] }
        }
        layout.edgeReal = true
    }
    return layouts
}

/** Poses live ([id, rot, x, y] ou [id, bin, rot, x, y]) décalées de (d, d). */
export function shiftLiveItems(items, d) {
    if (!d || !Array.isArray(items)) return items
    return items.map((raw) => {
        if (!Array.isArray(raw)) return raw
        const out = raw.slice()
        const ix = raw.length >= 5 ? 3 : 2
        out[ix] = (Number(raw[ix]) || 0) + d
        out[ix + 1] = (Number(raw[ix + 1]) || 0) + d
        return out
    })
}

/** Longueur utilisée RÉELLE d'une bande : la valeur moteur + d (le bord gauche
 * passe de s à e ; la coupe de fin garde l'espacement après la dernière pièce).
 * Même règle pour la hauteur utilisée. null / non fini : rendu tel quel. */
export function realStripExtent(value, d) {
    if (!d || value === null || value === undefined) return value
    const n = Number(value)
    return Number.isFinite(n) ? n + d : value
}

/**
 * Frame live (moteur décorée) → repère RÉEL, pour la vue et le registre :
 * poses décalées de (d, d), largeur et hauteur de bande réelles, tôles réelles
 * (par format quand la frame dit `binFormats`), et `stripMaxWidth` = la plus
 * grande longueur réelle qui tient (moteur max_strip_width + d), que
 * `frameFitsSheet` compare à la place de la largeur de tôle. Une frame déjà
 * réelle (`edgeReal`, frame finale de buildLiveLayout) ne bouge pas ; un
 * évènement sans poses (compteurs `evals`, zones) non plus — les frames du
 * moteur sont `type: 'layout'`. d = 0 : la frame telle quelle.
 */
export function liveFrameToReal(frame, payload) {
    const d = edgeShiftOf(payload)
    if (!d || !frame || (frame.type && frame.type !== 'layout') || !Array.isArray(frame.items)) return frame
    const out = { ...frame }
    if (!frame.edgeReal) {
        out.items = shiftLiveItems(frame.items, d)
        if ('strip_width' in frame) out.strip_width = realStripExtent(frame.strip_width, d)
        if ('used_height' in frame) out.used_height = realStripExtent(frame.used_height, d)
    }
    if (Array.isArray(frame.binFormats)) {
        out.sheets = frame.binFormats.map((f) => realSheetDims(payload, Number.isInteger(f) ? f : 0))
    }
    const isSpp = !Array.isArray(payload?.instance?.bins)
    const mw = Number(payload?.engineConfig?.max_strip_width)
    if (isSpp && Number.isFinite(mw)) out.stripMaxWidth = mw + d
    out.edgeReal = true
    return out
}

/** Transforms d'un layout (forme Placement du bundle : angle en RADIANS). */
export function layoutTransforms(layout, partsById) {
    return (layout.placed_items || []).map((pi) => {
        const part = partsById.get(String(pi.item_id)) || {}
        return {
            item_id: String(pi.item_id),
            file_slug: part.file_slug || '',
            handles: part.handles || [],
            color: part.color || null,
            angle: degToRad(pi.transformation?.rotation ?? 0),
            x: pi.transformation?.translation?.[0] ?? 0,
            y: pi.transformation?.translation?.[1] ?? 0,
        }
    })
}

/**
 * Construit les specs géométrie (SVG + rapport) de toutes les alternatives
 * d'un résultat moteur, puis les appels bundle correspondants.
 * Renvoie [{ sheets: [svg…], report, containers }] dans l'ordre des
 * alternatives ; null si le résultat est inutilisable (jamais de throw).
 */
// ---- J-085 post-pass hole-fill (miroir de workers/nesting/core/holefill.py) ----
const _pin = (p, ring) => {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]; const [xj, yj] = ring[j]
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
}
/** E4-a : transforms ÉTENDUS par pièce pour le SVG coloré — chaque pièce
 * d'un bloc hérite de la pose de son item (pseudo-id `${id}#${k}`,
 * enregistré côté svgItems). Hors blocs : liste inchangée. */
function _blockExpandedTransforms(transforms, partsById) {
    const out = []
    for (const t of transforms || []) {
        const part = partsById.get(String(t.item_id))
        const n = part?.blockParts?.length || 0
        if (!n) {
            out.push(t)
            continue
        }
        for (let k = 0; k < n; k++) out.push({ ...t, item_id: `${t.item_id}#${k}` })
    }
    return out
}

/** E4-a (§8.1.3, piège #19b) : le rapport wasm mesure la géométrie de
 * l'ITEM — pour un bloc, l'enveloppe. La densité livrée doit rester
 * l'AIRE VRAIE des pièces : on réécrit les champs d'aire par tôle et les
 * totaux depuis blockParts. La vérification (espacement, chevauchements)
 * reste au niveau enveloppe — conservative par construction, elle ne peut
 * pas lire les gaps INTERNES d'un dessin rigide comme des violations. */
export function applyTrueAreasToReport(report, containers, partsById) {
    // Le rapport wasm range ses lignes sous `per_sheet` (compute_report) ;
    // `sheets` est l'ancienne forme. Lire seulement `sheets` laissait l'aire
    // de l'ENVELOPPE du bloc dans la carte et la fenêtre (31,7 % au lieu de 3,5 %).
    const rows = Array.isArray(report?.per_sheet) ? report.per_sheet : report?.sheets
    if (!report || report.error || !Array.isArray(rows)) return report
    let trueTotal = 0
    rows.forEach((s, i) => {
        const c = containers[i]
        if (!c || !s) return
        let area = 0
        let physicalCount = 0
        for (const t of c.transforms || []) {
            const part = partsById.get(String(t.item_id))
            if (!part) continue
            physicalCount += part.blockParts?.length || 1
            area += part.blockParts?.length
                ? part.blockParts.reduce((a, bp) => a + _partArea(bp), 0)
                : _partArea(part)
        }
        if (physicalCount !== s.partCount) s.physicalPartCount = physicalCount
        trueTotal += area
        s.partsAreaMm2 = Math.round(area * 10) / 10
        if (Number.isFinite(s.sheetAreaMm2)) {
            s.freeAreaMm2 = Math.round(Math.max(0, s.sheetAreaMm2 - area) * 10) / 10
            s.densityPct = s.sheetAreaMm2 > 0
                ? Math.round((area / s.sheetAreaMm2) * 1000) / 10
                : null
        }
    })
    const totals = report.totals
    if (totals && Number.isFinite(totals.sheetAreaMm2)) {
        totals.partsAreaMm2 = Math.round(trueTotal * 10) / 10
        totals.freeAreaMm2 = Math.round(Math.max(0, totals.sheetAreaMm2 - trueTotal) * 10) / 10
        totals.densityPct = totals.sheetAreaMm2 > 0
            ? Math.round((trueTotal / totals.sheetAreaMm2) * 1000) / 10
            : null
    }
    return report
}

const _placedPoly = (coords, rotDeg, tx, ty) => {
    const r = (rotDeg * Math.PI) / 180; const c = Math.cos(r); const s = Math.sin(r)
    return coords.map(([x, y]) => [c * x - s * y + tx, s * x + c * y + ty])
}
// D11 (audit 2026-09-03) : centroïde d'AIRE (miroir shapely .centroid) —
// la moyenne des sommets diverge près d'un bord de trou.
const _centroid = (ring) => ringCentroid(ring)
const _ptSeg = (p, a, b) => {
    const abx = b[0] - a[0]; const aby = b[1] - a[1]
    const l2 = abx * abx + aby * aby
    let t = l2 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2 : 0
    t = Math.max(0, Math.min(1, t))
    const qx = a[0] + t * abx; const qy = a[1] + t * aby
    return Math.hypot(p[0] - qx, p[1] - qy)
}
const _orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
/** Distance segment↔segment — 0 si les segments se CROISENT.
 *
 * PIÈGE #55, et il a coûté un défaut de production : une distance
 * sommet→segment ne voit pas deux arêtes qui se croisent en leur milieu, et
 * surtout elle rend une valeur GRANDE quand un polygone est DANS l'autre
 * (les sommets du petit sont loin du bord du grand). Le hole-fill
 * navigateur validait avec cette distance : mesuré le 10/09 sur la paire
 * fautive d'un rejet total, elle rendait **4,2477 mm** là où shapely — donc
 * le Python et la vérification aval — mesure **0,0 mm** de recouvrement
 * réel. 27 paires sous l'espacement et 9 poses dupliquées livrées, job
 * remboursé une fois sur douze sur la démo. */
const _segSegDist = (p1, p2, q1, q2) => {
    const o1 = _orient(p1, p2, q1); const o2 = _orient(p1, p2, q2)
    const o3 = _orient(q1, q2, p1); const o4 = _orient(q1, q2, p2)
    if (o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0
        && (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)) return 0
    return Math.min(
        _ptSeg(p1, q1, q2), _ptSeg(p2, q1, q2),
        _ptSeg(q1, p1, p2), _ptSeg(q2, p1, p2),
    )
}
/** Distance ARÊTE↔ARÊTE entre deux anneaux (0 si les frontières se
 * croisent). Ne dit rien du containment — c'est `_polyPolyDist` qui
 * tranche. */
const _ringEdgeDist = (a, b, limit = Infinity) => {
    // `limit` : l'appelant ne veut souvent que le verdict « < seuil ». Le
    // meilleur courant démarre donc au seuil, et l'élagage par bbox
    // d'ARÊTE évite les 45 × 45 = 2 025 tests segment↔segment d'une paire
    // éloignée. La valeur rendue est exacte SOUS le plafond, et vaut le
    // plafond au-dessus (« au moins autant ») — jamais une valeur fausse.
    let best = limit
    const na = a.length; const nb = b.length
    for (let i = 0; i < na; i++) {
        const p1 = a[i]; const p2 = a[(i + 1) % na]
        const ax0 = Math.min(p1[0], p2[0]); const ax1 = Math.max(p1[0], p2[0])
        const ay0 = Math.min(p1[1], p2[1]); const ay1 = Math.max(p1[1], p2[1])
        for (let j = 0; j < nb; j++) {
            const q1 = b[j]; const q2 = b[(j + 1) % nb]
            const dx = Math.max(0, Math.max(Math.min(q1[0], q2[0]) - ax1, ax0 - Math.max(q1[0], q2[0])))
            if (dx >= best) continue
            const dy = Math.max(0, Math.max(Math.min(q1[1], q2[1]) - ay1, ay0 - Math.max(q1[1], q2[1])))
            if (dy >= best) continue
            const d = _segSegDist(p1, p2, q1, q2)
            if (d < best) { best = d; if (best === 0) return 0 }
        }
    }
    return best
}
// distance min poly→anneau, ARÊTE↔ARÊTE (le croisement rend 0).
const _polyRingDist = (poly, ring) => _ringEdgeDist(poly, ring)
/** Distance entre deux polygones posés, MÊME SÉMANTIQUE que
 * `shapely.Polygon.distance` (celle du Python et de la vérification aval) :
 * 0 s'ils se touchent, se croisent, ou si l'un est DANS l'autre.
 *
 * Le containment se tranche sur un SOMMET : frontières disjointes ⇒ la
 * frontière de A est entièrement dedans ou entièrement dehors de B. Pas de
 * centroïde (il sort d'une pièce concave), pas d'échantillonnage. */
const _polyPolyDist = (a, b) => {
    const d = _ringEdgeDist(a, b)
    if (d <= 0) return 0
    if (a.length && _pin(a[0], b)) return 0
    if (b.length && _pin(b[0], a)) return 0
    return d
}
/** §17.3 : tolérance de la validation du post-pass, ALIGNÉE sur celle de
 * la vérification aval (`nest-report::verify_layout` : `spacingOk = écart ≥
 * space − 0,01`). L'ancien repli valait `space − 2 × SIMPLIFY` = 1,90 pour
 * 2,0 demandés : il acceptait ce que le rapport rejette ensuite — le
 * post-pass et la vérification doivent dire la même chose du même layout. */
const PAIR_SLACK_MM = 0.01
const PINWHEEL = [0, 90, 180, 270]
const CAPACITY = 4
const PACK_GRID = 8
const PACK_BUDGET_MS = 400
// Gabarits des blocs (remplissage maximum) : borne de TRAVAIL du glouton (poses
// essayées), pas d'horloge, pour que le gabarit soit le même sur tout appareil et
// à tout palier. Un trou de 400 x 400 en carrés de 20 en use un peu plus de 4 000.
const BLOCK_MAX_TRIES = 20000
// Budget de travail d'UN type d'hôte (tous ses anneaux, les deux calculs) : sommets de la pièce
// x sommets du trou et des pièces posées, par pose essayée. Le nombre de poses ne dit pas le
// coût (un trou rond de 128 sommets en petits disques coûtait plus de 15 s) : ceci le borne.
export const BLOCK_WORK_BUDGET = 3_000_000
// Stock « illimité » d'une pièce dans un gabarit : la grille de poses du glouton en
// borne déjà le nombre (PACK_GRID^2 + 1).
const BLOCK_STOCK_UNLIMITED = 1000
// Un gabarit dont l'aire GONFLÉE de pièces, à stock illimité, est sous cette part de l'aire
// du trou n'est pas gardé : un trou ouvert, où le moteur reste libre, peut mieux faire.
// Réglé au banc (29/11, scripts/qa-maxfill-wasm.mjs, scénarios BIGHOLE et ROUNDSQ, option --min-fill ;
// moteur et pool réels, graine 1, un sens, gabarit contre trou ouvert, en lots) :
//  - cadre 600 x 600 à trou 400 x 400, carrés de 20 à 150 mm, tôle 2000 x 2000, demande de 3 fois la
//    capacité du gabarit : remplissage 0,20 à 0,40, le gabarit perd 1 à 2 lots sur 9 (7 ou 8 contre 8 ou 9) ;
//    0,51 : 7 contre 8 ; 0,52 : 7 contre 7 ; 0,58 : 6 contre 6 ;
//  - carré à trou rond r = 35, petits carrés de 8 à 22 mm : lots égaux (45) partout, sauf 0,505 : 45 contre 44 ;
//  - cas du propriétaire (éventails, 0,75) : 165 lots contre 144 sans gabarit.
// Sous 0,5 le gabarit ne gagne jamais, au-dessus il égale ou gagne : 0,5 est gardé.
export const BLOCK_MIN_FILL = 0.5
const _SPACE_EPS = 1e-6
// À espacement nul, ces tests de distance ne distinguent pas le contact du recouvrement.
// On exige un jour minime pour un gabarit. En cas de doute, le trou reste ouvert au moteur.
const BLOCK_MIN_GAP_MM = 1e-3

function _itemCoords(item) {
    return item?.coords || item?.coordinates || []
}

// AA3(a) (vérif L1 2026-09-05) : miroir EXACT de _pinwheel_capacity_cached
// (Python) — même clé (anneaux joints, space, rotations), valeur copiée en
// sortie. Paie sur le double appel d'applyHoleFill par alternative (le
// second, après fillResidualBands, retrouve les anneaux du premier) et sur
// les trous multi-membres.
const _pinwheelCache = new Map()
const _ringKey = (ring) => {
    let k = ''
    for (let i = 0; i < ring.length; i++) k += `${ring[i][0]},${ring[i][1]};`
    return k
}

function _jsPinwheelCapacity(holeRing, fillerCoords, space, allowed) {
    const rots = PINWHEEL.filter((r) => !allowed || allowed.includes(r))
    const key = `${_ringKey(holeRing)}|${_ringKey(fillerCoords)}|${space}|${rots.join(',')}`
    const hit = _pinwheelCache.get(key)
    if (hit) return [...hit]
    const c = _centroid(holeRing)
    const valid = []
    const placed = []
    for (const rot of rots) {
        const cand = _placedPoly(fillerCoords, rot, c[0], c[1])
        if (!cand.every((v) => _pin(v, holeRing)) || _polyRingDist(cand, holeRing) < space - _SPACE_EPS) continue
        if (placed.some((q) => _polyPolyDist(cand, q) + _SPACE_EPS < space)) continue
        valid.push(rot)
        placed.push(cand)
    }
    if (_pinwheelCache.size > 4096) _pinwheelCache.clear()
    _pinwheelCache.set(key, valid)
    return [...valid]
}

// Gabarits des blocs : centres de moulinet tirés de la forme de la pièce (`_quarterPivots`).
// Orientations de quadrant essayées : 0 et 45 degrés, plus celles des PIVOT_EDGE_DIRS plus longues
// familles d'arêtes (modulo 90 degrés, regroupées par pas de PIVOT_DIR_STEP degrés).
const PIVOT_EDGE_DIRS = 6
const PIVOT_DIR_STEP = 0.5
// Écart ajouté à l'espacement entre deux quarts de tour du moulinet (arrondis des poses composées).
const PIVOT_SLACK_MM = 1e-3

/** cos et sin exacts aux quarts de tour (degrés). */
function _quarterCosSin(deg) {
    const r = ((deg % 360) + 360) % 360
    if (r === 0) return [1, 0]
    if (r === 90) return [0, 1]
    if (r === 180) return [-1, 0]
    if (r === 270) return [0, -1]
    const a = (deg * Math.PI) / 180
    return [Math.cos(a), Math.sin(a)]
}

/** Centres de moulinet d'une pièce, dans SON repère, du plus serré au plus large.
 *
 * `_jsPinwheelCapacity` tourne la pièce de 0, 90, 180 et 270 degrés autour de l'ORIGINE de ses
 * coordonnées, puis la pose au centre du trou : le moulinet ne marche que si le dessin a été tracé
 * autour du bon point (l'éventail de l'annexe du plan, sommet en (0 ; 2,83)), jamais pour le même
 * dessin calé ailleurs dans son fichier. Ici le centre ne dépend que de la forme : le centroïde
 * d'aire (une pièce au centre du trou), puis, pour chaque orientation d'un quadrant, les quatre coins
 * de la boîte de la pièce dans ce repère tourné, écartés de (marge / 2) sur les deux axes. Autour d'un
 * tel coin la pièce tient dans un quadrant rétréci de marge / 2, donc ses quarts de tour sont à la
 * marge l'un de l'autre au moins (l'éventail autour de son sommet, quatre carrés en 2 x 2).
 *
 * @returns {{c: number[], r: number}[]} centre et distance au sommet le plus loin ; r croissant, à
 *   égalité l'ordre de construction. La même liste, déplacée, pour toute translation de la pièce. */
function _quarterPivots(coords, margin) {
    const n = coords.length
    if (n < 3) return []
    const h = (Math.max(0, margin) + PIVOT_SLACK_MM) / 2
    const buckets = new Map()
    const per = Math.round(90 / PIVOT_DIR_STEP)
    for (let i = 0; i < n; i++) {
        const p = coords[i]
        const q = coords[(i + 1) % n]
        const len = Math.hypot(q[0] - p[0], q[1] - p[1])
        if (!(len > 1e-9)) continue
        let a = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI
        a = ((a % 90) + 90) % 90
        const key = Math.round(a / PIVOT_DIR_STEP) % per
        const b = buckets.get(key)
        if (!b) buckets.set(key, { w: len, a, top: len })
        else {
            b.w += len
            if (len > b.top) {
                b.top = len
                b.a = a
            }
        }
    }
    const edgeDirs = [...buckets.entries()]
        .sort((x, y) => y[1].w - x[1].w || x[0] - y[0])
        .slice(0, PIVOT_EDGE_DIRS)
        .map(([, b]) => b.a)
    const pivots = []
    const push = (c) => {
        let r = 0
        for (const p of coords) r = Math.max(r, Math.hypot(p[0] - c[0], p[1] - c[1]))
        pivots.push({ c, r, k: pivots.length })
    }
    push(_centroid(coords))
    for (const deg of [0, 45, ...edgeDirs]) {
        const a = (deg * Math.PI) / 180
        const cs = Math.cos(a)
        const sn = Math.sin(a)
        let u0 = Infinity
        let u1 = -Infinity
        let v0 = Infinity
        let v1 = -Infinity
        for (const [x, y] of coords) {
            const u = x * cs + y * sn
            const v = -x * sn + y * cs
            if (u < u0) u0 = u
            if (u > u1) u1 = u
            if (v < v0) v0 = v
            if (v > v1) v1 = v
        }
        for (const [u, v] of [[u0 - h, v0 - h], [u1 + h, v0 - h], [u1 + h, v1 + h], [u0 - h, v1 + h]]) {
            push([u * cs - v * sn, u * sn + v * cs])
        }
    }
    const rk = (pv) => Math.round(pv.r * 1e6)
    return pivots.sort((x, y) => rk(x) - rk(y) || x.k - y.k)
}

/** Maximise l'aire de fillers dans un trou. Repli pinwheel si le glouton
 * n'améliore pas ou si `deadlineMs` est dépassé.
 *
 * `opts` (facultatif, sans lui le comportement est celui d'avant au bit près) :
 * - `greedy: 'always'` : le glouton est essayé même avec un seul type de pièce ;
 * - `maxTries` : borne de TRAVAIL (poses essayées), qui arrête le glouton comme
 *   l'échéance d'horloge, mais sans dépendre de la vitesse du poste ;
 * - `work` : `{ left }`, budget de travail PARTAGÉ entre appels. Chaque pose essayée le
 *   débite de sommets de la pièce x (sommets du trou + sommets des pièces déjà posées),
 *   soit le coût estimé des tests de distance. Une pose n'est essayée que si son coût tient.
 * - `pivots: true` : le moulinet tourne chaque pièce autour du meilleur de ses centres tirés
 *   de sa forme (`_quarterPivots` : le plus de quarts de tour, le plus serré à égalité) au lieu
 *   de l'origine de ses coordonnées ; chaque centre essayé débite `work` de sommets de la pièce
 *   x sommets du trou x rotations. Les poses restent dans le repère des coordonnées données. */
export function packHole(holeRing, candidates, space, deadlineMs, opts = {}) {
    const margin = Math.max(0, Number(space) || 0)
    const c = _centroid(holeRing)
    const maxTries = Number.isFinite(opts?.maxTries) ? opts.maxTries : null
    const work = opts?.work && Number.isFinite(opts.work.left) ? opts.work : null
    let tries = 0
    const timedOut = () => (deadlineMs != null && Date.now() > deadlineMs)
        || (maxTries != null && tries >= maxTries)
        || (work != null && work.left <= 0)

    const spend = (cost) => {
        if (!work) return true
        if (cost > work.left) return false
        work.left -= cost
        return true
    }

    const tryPose = (coords, rot, tx, ty, placed) => {
        tries += 1
        const cand = _placedPoly(coords, rot, tx, ty)
        if (!cand.every((v) => _pin(v, holeRing))) return null
        if (margin > 0 && _polyRingDist(cand, holeRing) < margin - _SPACE_EPS) return null
        if (placed.some((q) => _polyPolyDist(cand, q) + _SPACE_EPS < margin)) return null
        return cand
    }

    // Moulinet autour du meilleur centre de la pièce : rotations et centre (repère de la pièce).
    let reach = 0
    if (opts?.pivots) {
        for (const v of holeRing) reach = Math.max(reach, Math.hypot(v[0] - c[0], v[1] - c[1]))
    }
    const pivotPinwheel = (cand) => {
        const rotationCount = PINWHEEL.filter((r) => !cand.rotations || cand.rotations.includes(r)).length
        const want = Math.min(rotationCount, cand.remaining)
        const cost = cand.coords.length * holeRing.length * rotationCount
        let found = { rots: [], c: [0, 0] }
        if (!want || timedOut() || (work && cost > work.left)) return found
        const reachWithMargin = reach - Math.max(0, margin - _SPACE_EPS)
        for (const pv of _quarterPivots(cand.coords, margin)) {
            // Le tri arrondit les rayons pour garder le même ordre après une translation. Dans une
            // même classe, un pivot trop large peut donc précéder un pivot qui tient.
            if (pv.r > reachWithMargin + 1e-9) continue
            // La validation examine toutes les rotations permises, même si le stock est inférieur.
            if (timedOut() || !spend(cost)) break
            const shifted = cand.coords.map(([x, y]) => [x - pv.c[0], y - pv.c[1]])
            const rots = _jsPinwheelCapacity(holeRing, shifted, margin, cand.rotations)
            if (rots.length > found.rots.length) {
                found = { rots, c: pv.c }
                if (rots.length >= want) break
            }
        }
        return found
    }

    let best = []
    let bestArea = 0
    for (const cand of candidates || []) {
        if ((cand.remaining || 0) <= 0) continue
        const pin = opts?.pivots ? pivotPinwheel(cand) : null
        const rots = pin ? pin.rots : _jsPinwheelCapacity(holeRing, cand.coords, margin, cand.rotations)
        const n = Math.min(rots.length, cand.remaining)
        if (n <= 0) continue
        const area = n * cand.area
        if (area > bestArea) {
            bestArea = area
            best = rots.slice(0, n).map((rot) => {
                if (!pin) return { fillId: cand.id, rot, lx: c[0], ly: c[1], area: cand.area }
                // R(rot)(p − centre) + c = R(rot)p + (c − R(rot)·centre).
                const [cs, sn] = _quarterCosSin(rot)
                const [px, py] = pin.c
                return { fillId: cand.id, rot, lx: c[0] - (cs * px - sn * py), ly: c[1] - (sn * px + cs * py), area: cand.area }
            })
        }
    }
    if (timedOut()) return best
    // Un seul type de filler + pinwheel déjà utile : le glouton grille
    // n'améliore pas (cas x4) et coûte trop sur N hôtes.
    const activeTypes = (candidates || []).filter((c) => (c.remaining || 0) > 0)
    if (opts?.greedy !== 'always' && activeTypes.length <= 1 && best.length > 0) return best

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of holeRing) {
        if (p[0] < minX) minX = p[0]
        if (p[1] < minY) minY = p[1]
        if (p[0] > maxX) maxX = p[0]
        if (p[1] > maxY) maxY = p[1]
    }
    const positions = () => {
        const out = [[c[0], c[1]]]
        if (maxX > minX && maxY > minY) {
            for (let i = 0; i < PACK_GRID; i++) {
                for (let j = 0; j < PACK_GRID; j++) {
                    out.push([
                        minX + (i + 0.5) * (maxX - minX) / PACK_GRID,
                        minY + (j + 0.5) * (maxY - minY) / PACK_GRID,
                    ])
                }
            }
        }
        return out
    }

    const stock = Object.fromEntries((candidates || []).map((x) => [x.id, x.remaining || 0]))
    const order = [...(candidates || [])].sort((a, b) => b.area - a.area)
    const greedy = []
    const greedyPolys = []
    let greedyVertices = holeRing.length
    const pts = positions()
    let progressed = true
    while (progressed && !timedOut()) {
        progressed = false
        for (const cand of order) {
            if ((stock[cand.id] || 0) <= 0) continue
            const rots = cand.rotations?.length ? cand.rotations : PINWHEEL
            const cost = cand.coords.length * greedyVertices
            rotations: for (const rot of rots) {
                for (const [tx, ty] of pts) {
                    if ((maxTries != null && tries >= maxTries) || !spend(cost)) break rotations
                    const poly = tryPose(cand.coords, rot, tx, ty, greedyPolys)
                    if (!poly) continue
                    greedy.push({ fillId: cand.id, rot, lx: tx, ly: ty, area: cand.area })
                    greedyPolys.push(poly)
                    greedyVertices += poly.length
                    stock[cand.id] -= 1
                    progressed = true
                    break rotations
                }
                if (timedOut()) break
            }
            if (timedOut()) break
        }
    }
    const greedyArea = greedy.reduce((n, p) => n + p.area, 0)
    return greedyArea > bestArea + 1e-9 ? greedy : best
}

function _fillCandidates(fillItems, stock) {
    const out = []
    for (const it of fillItems) {
        const rem = stock[it.id] || 0
        if (rem <= 0) continue
        const coords = _itemCoords(it)
        out.push({
            id: it.id,
            coords,
            rotations: it.rotations?.length ? it.rotations : PINWHEEL,
            remaining: rem,
            area: _partArea(it),
        })
    }
    return out
}

function _planLegacyFullPinwheel(inputItems, space) {
    // E4-a : un bloc (item `block`) n'est ni hôte ni candidat (§8.1.4).
    const hosts = inputItems.filter((i) => (i.holes || []).length)
    const fills = inputItems.filter((i) => !(i.holes || []).length && !i.block)
    if (hosts.length !== 1 || fills.length !== 1) return null
    const host = hosts[0]
    const fill = fills[0]
    const allowed = relativeFillRotations(host, fill).filter((r) => PINWHEEL.includes(r))
    if (!allowed.length) return null
    const ringRotations = (host.holes || []).map((ring) =>
        _jsPinwheelCapacity(ring, _itemCoords(fill), space, allowed),
    )
    const capacity = ringRotations.reduce((n, rr) => n + rr.length, 0)
    const full = ringRotations.length > 0 && ringRotations.every((rr) => rr.length === allowed.length)
    if (!capacity || !full) return null
    const hostQty = host.count || 1
    const fillQty = fill.count || 0
    const slots = []
    let remaining = fillQty
    for (let h = 0; h < hostQty; h++) {
        const k = Math.min(capacity, remaining)
        slots.push(k)
        remaining -= k
    }
    const area = _partArea(fill)
    const packs = slots.map((k) => {
        const poses = []
        let left = k
        for (let ri = 0; ri < (host.holes || []).length && left > 0; ri++) {
            const [cx, cy] = _centroid(host.holes[ri])
            for (const rot of ringRotations[ri] || []) {
                if (left <= 0) break
                poses.push({ fillId: fill.id, rot, lx: cx, ly: cy, area })
                left -= 1
            }
        }
        return { hostId: host.id, fills: poses }
    })
    return packs.some((p) => p.fills.length) ? packs : null
}

function _planGeneric(inputItems, space, deadlineMs) {
    // E4-a : les blocs ne sont ni hôtes (aucun trou) ni fillers (§8.1.4).
    const hosts = inputItems.filter((i) => (i.holes || []).length)
    const fills = inputItems.filter((i) => !(i.holes || []).length && !i.block)
    if (!hosts.length || !fills.length) return null
    const stock = Object.fromEntries(fills.map((i) => [i.id, i.count || 0]))
    const packs = []
    for (const host of hosts) {
        // Les poses du plan sont dans le repère de l'hôte. Une pièce sans
        // orientation commune reste à placer librement par le moteur.
        const eligible = fills.map((it) => ({ ...it, rotations: relativeFillRotations(host, it) }))
            .filter((it) => it.rotations.length)
        let repeatedFills = null
        for (let n = 0; n < (host.count || 0); n++) {
            // Copies of one host have identical holes. With a single filler,
            // any prefix of its previously verified poses also fits.
            if (repeatedFills) {
                const id = fills[0].id
                const count = Math.min(stock[id], repeatedFills.length)
                stock[id] -= count
                packs.push({ hostId: host.id, fills: repeatedFills.slice(0, count) })
                continue
            }
            const poses = []
            for (const ring of host.holes || []) {
                if (deadlineMs != null && Date.now() > deadlineMs) break
                const cands = _fillCandidates(eligible, stock)
                if (!cands.length) break
                const seen = new Set()
                const uniq = []
                for (const c of cands) {
                    if (seen.has(c.id)) continue
                    seen.add(c.id)
                    uniq.push(c)
                }
                for (const pose of packHole(ring, uniq, space, deadlineMs)) {
                    if ((stock[pose.fillId] || 0) <= 0) continue
                    stock[pose.fillId] -= 1
                    poses.push(pose)
                }
            }
            if (fills.length === 1 && poses.length) repeatedFills = poses
            packs.push({ hostId: host.id, fills: poses })
        }
    }
    return packs.some((p) => p.fills.length) ? packs : null
}

function _packsArea(packs) {
    return (packs || []).reduce((n, p) => n + (p.fills || []).reduce((a, f) => a + (f.area || 0), 0), 0)
}

/** Plan de remplissage (packs) ou null. Repli J-085 si le générique lève /
 * est plus pauvre / dépasse le budget. */
export function planHoleFills(allItems, space, budgetMs = PACK_BUDGET_MS) {
    // Remplissage maximum : une fiche cochée n'est ni hôte ni pièce de remplissage
    // (elle reste une pièce du moteur, posée par l'orchestrateur). Sans fiche
    // cochée, la liste est celle d'avant.
    const inputItems = allItems?.some((i) => i.maxFill) ? allItems.filter((i) => !i.maxFill) : allItems
    if (!inputItems?.length) return null
    const deadline = Date.now() + Math.max(50, budgetMs)
    let generic = null
    try {
        generic = _planGeneric(inputItems, space, deadline)
    } catch {
        generic = null
    }
    let legacy = null
    try {
        legacy = _planLegacyFullPinwheel(inputItems, space)
    } catch {
        legacy = null
    }
    if (_packsArea(legacy) > _packsArea(generic) + 1e-9) return legacy
    return generic || legacy
}

// Gabarit d'un hôte : un `packHole` par anneau, le stock de chaque pièce partagé entre les
// anneaux (comme `_planGeneric`). Glouton toujours essayé, borné en travail (jamais en horloge).
//
// Le repère du fichier de la pièce ne compte pas : chaque pièce est calculée centroïde d'aire à
// l'origine (le glouton pose ce point sur sa grille), son moulinet tourne autour de centres tirés
// de sa forme (`pivots`), puis chaque pose est ramenée au repère d'origine de la pièce, celui de
// `payload.parts` que le dépliage (`expandBlocks`) tourne et déplace : R(r)(p − g) + l = R(r)p + (l − R(r)g).
function _packTemplate(host, cands, space, stockOf, work) {
    const clearance = Math.max(space, BLOCK_MIN_GAP_MM)
    const stock = {}
    for (const c of cands) stock[c.it.id] = stockOf(c.it)
    const frames = new Map()
    for (const c of cands) {
        const coords = _itemCoords(c.it)
        const g = _centroid(coords)
        frames.set(c.it.id, { g, coords: coords.map(([x, y]) => [x - g[0], y - g[1]]) })
    }
    const poses = []
    for (const ring of host.holes || []) {
        if (work.left <= 0) break
        const pool = []
        for (const c of cands) {
            const remaining = stock[c.it.id] || 0
            if (remaining <= 0) continue
            pool.push({ id: c.it.id, coords: frames.get(c.it.id).coords, rotations: c.rots, remaining, area: _partArea(c.it) })
        }
        if (!pool.length) break
        for (const pose of packHole(ring, pool, clearance, null, { greedy: 'always', maxTries: BLOCK_MAX_TRIES, work, pivots: true })) {
            if ((stock[pose.fillId] || 0) <= 0) continue
            stock[pose.fillId] -= 1
            const { g } = frames.get(pose.fillId)
            const [cs, sn] = _quarterCosSin(pose.rot)
            poses.push({ ...pose, lx: pose.lx - (cs * g[0] - sn * g[1]), ly: pose.ly - (sn * g[0] + cs * g[1]) })
        }
    }
    return poses
}

const _normRot = (r) => ((r % 360) + 360) % 360
const _isQuarterTurn = (r) => Number.isFinite(r) && _normRot(r) % 90 === 0
// Rotations de l'instance du moteur : une liste vide vaut [0] (même règle que le constructeur).
const _engineRotations = (it) => (it.rotations?.length ? it.rotations : [0])

// Une rotation absolue autorisée pour la petite pièce devient relative à
// l'hôte. Le solveur peut encore choisir n'importe quel angle de cet hôte.
export function relativeFillRotations(host, fill) {
    const hostRots = _engineRotations(host)
    const angles = fill.rotations == null ? PINWHEEL : _engineRotations(fill)
    const allowed = new Set(angles.map(_normRot))
    const base = hostRots[0]
    return angles.map((r) => _normRot(r - base))
        .filter((r) => hostRots.every((h) => allowed.has(_normRot(h + r))))
}

// Une rotation du gabarit doit rester autorisée pour la pièce quel que soit
// l'angle auquel le solveur placera l'hôte.
function _templateCandidates(host, fills) {
    const hostRots = _engineRotations(host)
    if (!hostRots.every(_isQuarterTurn)) return []
    const candidates = []
    for (const it of fills) {
        const angles = _engineRotations(it)
        if (!angles.every(_isQuarterTurn)) continue
        const allowed = new Set(angles.map(_normRot))
        const rots = PINWHEEL.filter((r) => hostRots.every((h) => allowed.has(_normRot(h + r))))
        if (rots.length) candidates.push({ it, rots })
    }
    return candidates
}

/** Paquets de pièces fixes quand aucun canal n'est praticable. Toutes les
 * copies d'un même hôte partagent le gabarit tant que le stock le permet.
 * Un stock partiel conserve les poses encore servies ; si le budget le permet,
 * le gabarit est recalculé avec les types restants. */
export function planClosedHoleFills(items, space) {
    const fixed = items.filter(it => !it.maxFill && !it.block && it.count > 0)
    const fillers = fixed.filter(it => !it.holes?.length)
    if (!fillers.length) return null
    const stock = new Map(fillers.map(it => [it.id, it.count]))
    const packs = []
    for (const host of fixed.filter(it => it.holes?.length)) {
        const candidates = _templateCandidates(host, fillers.filter(it => stock.get(it.id) > 0))
        if (!candidates.length) continue
        const work = { left: BLOCK_WORK_BUDGET }
        let pattern = []
        let required = new Map()
        for (let n = 0; n < host.count; n++) {
            if (work.left > 0 && (!pattern.length || [...required].some(([id, k]) => stock.get(id) < k))) {
                const next = _packTemplate(host, candidates, space, it => stock.get(it.id), work)
                if (next.length) {
                    pattern = next
                    required = new Map()
                    for (const p of pattern) required.set(p.fillId, (required.get(p.fillId) || 0) + 1)
                }
            }
            const fills = []
            for (const pose of pattern) {
                const left = stock.get(pose.fillId)
                if (!left) continue
                stock.set(pose.fillId, left - 1)
                fills.push(pose)
            }
            if (!fills.length) break
            packs.push({ hostId: host.id, fills })
        }
    }
    return packs.length ? packs : null
}

/** Remplissage maximum, les trous remplis par blocs : UN gabarit par type de pièce à trou.
 *
 * Hôtes : pièces à trou, sans `block`, cochées, ou fixes absentes de `packedHostIds` (types
 * d'hôte déjà servis par les paquets : un seul mécanisme par type). Candidates : pièces cochées
 * sans trou et sans `block`. Les rotations des candidates sont filtrées par hôte : une
 * rotation r (dans le repère de l'hôte) reste si `(h + r) mod 360` est permise pour la pièce
 * pour TOUTE rotation h de l'hôte (l'hôte fermé garde toutes les siennes). Quarts de tour
 * seulement. Une candidate sans rotation restante est écartée.
 *
 * Le gabarit est calculé à stock illimité ; si l'aire gonflée de ses pièces est sous
 * `BLOCK_MIN_FILL` de l'aire du trou, pas de gabarit. En proportion exacte et pour un hôte
 * coché, il est ensuite recalculé avec un stock de ⌊p_f / p_h⌋ par pièce (p = `count`) : jamais
 * plus que le besoin d'un lot ; plancher à 0 partout, pas de gabarit. Déterministe (borne de
 * travail, pas d'horloge).
 *
 * Le repère des fichiers ne compte pas (`_packTemplate`) : le même dessin, déplacé dans son
 * fichier, donne les mêmes pièces posées dans le trou.
 *
 * @returns {{hostId: number, fills: {fillId: number, rot: number, lx: number, ly: number, area: number}[]}[]}
 *   poses dans le repère de l'hôte, ids d'origine (`items`) : la pièce, dans le repère de ses
 *   coordonnées d'origine, tournée de `rot` autour de leur origine puis déplacée de (lx ; ly).
 */
export function planBlockTemplates(items, space, { exact = false, packedHostIds = new Set() } = {}) {
    const list = items || []
    const fills = list.filter((i) => i.maxFill && !(i.holes || []).length && !i.block)
    if (!fills.length) return []
    const out = []
    // Exact : reste du besoin d'un lot (p_f) de chaque pièce, partagé entre les hôtes cochés.
    const budget = new Map()
    const coordsCount = new Map(fills.map((f) => [f.id, f.count || 0]))
    for (const host of list) {
        if (!(host.holes || []).length || host.block) continue
        if (!host.maxFill && packedHostIds?.has(host.id)) continue
        const cands = _templateCandidates(host, fills)
        if (!cands.length) continue
        const work = { left: BLOCK_WORK_BUDGET }
        const unlimited = _packTemplate(host, cands, space, () => BLOCK_STOCK_UNLIMITED, work)
        if (!unlimited.length) continue
        const coordsById = new Map(fills.map((f) => [f.id, _itemCoords(f)]))
        const holeArea = (host.holes || []).reduce((n, ring) => n + _ringArea(ring), 0)
        const filled = unlimited.reduce((n, p) => n + netInflatedArea(coordsById.get(p.fillId), [], space), 0)
        if (!(holeArea > 0) || filled < BLOCK_MIN_FILL * holeArea) continue
        let poses = unlimited
        if (exact && host.maxFill) {
            const ph = Math.max(1, host.count || 1)
            // Le besoin d'un lot (p_f) est PARTAGÉ entre les types d'hôte cochés : chaque type
            // en prend ⌊reste / p_h⌋ par pièce, puis son gabarit retire p_h x k du reste.
            poses = _packTemplate(host, cands, space, (f) => Math.floor((budget.get(f.id) ?? (f.count || 0)) / ph), work)
            if (!poses.length) continue
            const used = new Map()
            for (const p of poses) used.set(p.fillId, (used.get(p.fillId) || 0) + 1)
            for (const [id, k] of used) budget.set(id, (budget.get(id) ?? (coordsCount.get(id) || 0)) - ph * k)
        }
        out.push({ hostId: host.id, fills: poses })
    }
    return out
}

export function reduceForSolve(inputItems, jaguarItems, packs, space = 0) {
    const used = {}
    const closed = new Set()
    for (const pack of packs || []) {
        if (pack.fills?.length) closed.add(pack.hostId)
        for (const f of pack.fills || []) used[f.fillId] = (used[f.fillId] || 0) + 1
    }
    const reduced = []
    const idMap = []
    for (let i = 0; i < inputItems.length; i++) {
        const it = inputItems[i]
        const ji = jaguarItems[i]
        const d = (ji.demand || 0) - (used[it.id] || 0)
        if (d <= 0) continue
        const entry = { ...ji, demand: d, id: reduced.length }
        if (closed.has(it.id)) {
            entry.shape = { type: 'simple_polygon', data: it.coords }
        }
        reduced.push(entry)
        idMap.push(it.id)
    }
    const hostIds = new Set((packs || []).map((p) => p.hostId))
    const fillIds = new Set((packs || []).flatMap((p) => (p.fills || []).map((f) => f.fillId)))
    if (hostIds.size === 1 && fillIds.size === 1) {
        const hid = [...hostIds][0]
        const fid = [...fillIds][0]
        const host = inputItems.find((i) => i.id === hid)
        const fill = inputItems.find((i) => i.id === fid)
        const allowed = relativeFillRotations(host, fill)
        const ringRotations = (host?.holes || []).map((ring) =>
            _jsPinwheelCapacity(ring, _itemCoords(fill), space, allowed),
        )
        const slots = (packs || []).map((p) => (p.fills || []).length)
        // LA FORME COMPRESSÉE NE SE PREND QUE SI ELLE PORTE LE PLAN.
        //
        // `{host, fill, slots, ringRotations}` ne sait représenter QU'UN
        // moulinet CENTRÉ : `expandMeta` repose chaque pièce au CENTROÏDE du
        // trou, une par rotation autorisée, dans la limite de `slots`. Or le
        // planificateur, lui, rend des poses quelconques — et il en rend
        // d'excentrées dès que le trou n'est pas symétrique.
        //
        // Quand les deux divergent, la demande a été RÉDUITE dans l'instance
        // moteur et l'expansion ne rattache rien : la pièce n'est nulle part,
        // SANS ERREUR. Le job se termine « réussi » à N − k. Mesuré au
        // navigateur (étude §9.25) : 1 hôte + 1 pièce ⇒ 1 posée sur 2 ;
        // 1 + 4 ⇒ 4 sur 5 ; 2 + 2 ⇒ 2 sur 4. Le couplage est ANCIEN — il est
        // latent en production pour tout trou non circulaire (un L, un C)
        // avec un seul fichier hôte et un seul fichier de remplissage ; la
        // réserve d'amorce du lot J4 est seulement la première chose qui a
        // fait diverger le planificateur du moulinet centré.
        //
        // Le critère se vérifie tout seul : on rejoue ce qu'`expandMeta`
        // produirait et on le compare aux poses réelles. Il couvre au passage
        // le cas `slots` > somme des rotations disponibles (la liste rejouée
        // est alors plus courte). Sur un trou circulaire — le cas de tous les
        // jobs d'aujourd'hui — les deux coïncident et RIEN NE CHANGE.
        if (_metaCarriesPlan(packs, host, ringRotations, slots)) {
            return {
                meta: { host: hid, fill: fid, slots, ringRotations, idMap },
                reduced,
            }
        }
    }
    return { meta: { packs, idMap }, reduced }
}

/**
 * La forme compressée reproduirait-elle EXACTEMENT le plan ?
 *
 * On rejoue la distribution d'`expandMeta` — centroïde du trou, rotations
 * dans l'ordre de `ringRotations`, budget `slots[h]` — et on la compare aux
 * poses que le planificateur a réellement trouvées, en coordonnées LOCALES à
 * l'hôte (c'est le repère commun : `expandMeta` compose ensuite la pose de
 * l'hôte, `expandPacks` aussi).
 *
 * Comparaison en MULTI-ENSEMBLE : `expandMeta` empile trou par trou puis
 * rotation par rotation, le planificateur peut avoir trouvé ses poses dans un
 * autre ordre, et l'ordre n'a aucune importance — seul compte l'ensemble des
 * poses produites.
 */
function _metaCarriesPlan(packs, host, ringRotations, slots) {
    const rings = host?.holes || []
    if (!rings.length) return false
    const EPS = 1e-6
    const near = (a, b) => Math.abs(a - b) <= EPS
    for (let h = 0; h < (packs || []).length; h++) {
        const fills = packs[h].fills || []
        let budget = slots[h] ?? 0
        if (budget !== fills.length) return false
        const expected = []
        for (let ri = 0; ri < rings.length && budget > 0; ri++) {
            const c = _centroid(rings[ri])
            for (const frot of ringRotations[ri] || []) {
                if (budget <= 0) break
                expected.push({ lx: c[0], ly: c[1], rot: frot })
                budget--
            }
        }
        if (expected.length !== fills.length) return false
        const pool = [...expected]
        for (const f of fills) {
            const k = pool.findIndex((e) => near(e.lx, f.lx) && near(e.ly, f.ly)
                && near(((e.rot % 360) + 360) % 360, ((f.rot % 360) + 360) % 360))
            if (k < 0) return false
            pool.splice(k, 1)
        }
    }
    return true
}

/**
 * Combien de pièces l'expansion DOIT rattacher, compte tenu des hôtes que le
 * moteur a réellement posés.
 *
 * Ce n'est PAS « tout ce que la réduction a retiré » : le moteur peut n'avoir
 * placé qu'une partie des hôtes (solution partielle, stock serré), et les
 * pièces destinées aux trous d'un hôte absent ne sont légitimement pas
 * rattachées. Les compter ferait refuser une alternative saine.
 *
 * On reproduit donc la consommation des deux expansions :
 *   - forme `{packs}` : `expandPacks` apparie chaque pack à UN hôte posé ;
 *     les packs sans hôte posé restent inutilisés ;
 *   - forme compressée : `expandMeta` parcourt les hôtes posés dans l'ordre
 *     et consomme `slots[hi]` pour le hi-ième — les slots au-delà du nombre
 *     d'hôtes posés ne servent pas.
 */
function _plannedExpansion(meta, placedIds) {
    const ids = (placedIds || []).map((v) => String(v))
    if (meta.packs) {
        const pool = [...ids]
        let n = 0
        for (const pack of meta.packs || []) {
            const k = pool.indexOf(String(pack.hostId))
            if (k < 0) continue
            pool.splice(k, 1)
            n += pack.fills?.length || 0
        }
        return n
    }
    const hostsPlaced = ids.filter((v) => v === String(meta.host)).length
    return (meta.slots || [])
        .slice(0, hostsPlaced)
        .reduce((n, s) => n + (Number(s) || 0), 0)
}

export function expandPacks(parts, packs, layouts) {
    const unused = [...(packs || [])]
    for (const layout of layouts) {
        const added = []
        for (const pi of layout.placed_items || []) {
            const idx = unused.findIndex((p) => p.hostId === pi.item_id || String(p.hostId) === String(pi.item_id))
            if (idx < 0) continue
            const pack = unused.splice(idx, 1)[0]
            const t = pi.transformation || {}
            const hrot = t.rotation ?? 0
            const hx = t.translation?.[0] ?? 0
            const hy = t.translation?.[1] ?? 0
            const r = (hrot * Math.PI) / 180
            const cosR = Math.cos(r)
            const sinR = Math.sin(r)
            for (const f of pack.fills || []) {
                const wx = cosR * f.lx - sinR * f.ly + hx
                const wy = sinR * f.lx + cosR * f.ly + hy
                added.push({
                    item_id: Number(f.fillId),
                    transformation: { rotation: hrot + f.rot, translation: [wx, wy] },
                })
            }
        }
        layout.placed_items = [...(layout.placed_items || []), ...added]
    }
    return layouts
}

/** Remplissage maximum : ids (`payload.parts`) des pièces cochées, que la passe des
 * trous ne déplace jamais (ni candidates, ni occupantes d'un trou). null sans fiche cochée. */
export function maxFillPinnedIds(payload) {
    const fiches = payload?.maxFill?.fiches
    if (!Array.isArray(fiches) || !fiches.length) return null
    return new Set(fiches.flatMap((f) => (f?.partIds || []).map(String)))
}

/** Recomplète chaque trou en pinwheel après le solve (rien ne le défait).
 * Mutate les transforms des layouts ; déterministe. Miroir de holefill.py.
 * Validation = promesse exacte du moteur (piège #3) : marge `space` à la
 * paroi du trou et entre fillers (l'inflation ±space/2 des deux côtés).
 * `pinned` (Set d'ids en chaîne, ou null) : pièces jamais déplacées (fiches
 * cochées du remplissage maximum) ; elles restent des obstacles pour les contrôles. */
export function applyHoleFill(parts, layouts, space, postPass = null, sheetShapes = null, pinned = null) {
    // D3 (audit 2026-09-03) : garde non-quart-de-tour — rotateRing traite
    // tout angle non multiple de 90 comme 270 : la validation comparerait
    // des anneaux FAUX et accepterait des poses chevauchantes.
    const isQuarter = (deg) => {
        const m = Math.abs(deg) % 90
        return m < 1e-6 || 90 - m < 1e-6
    }
    for (const part of parts || []) {
        for (const r of (part.rotations?.length ? part.rotations : [0, 90, 180, 270])) {
            if (!isQuarter(Number(r) || 0)) return 0
        }
    }
    for (const l of layouts || []) {
        for (const pi of l.placed_items || []) {
            if (!isQuarter(Number(pi.transformation?.rotation) || 0)) return 0
        }
    }
    const margin = Math.max(0, Number(space) || 0)
    const byId = new Map(parts.map((p) => [String(p.id), p]))
    const rollbacks = []
    // BPP : scopé PAR TÔLE (2026-09-01) — les layouts BPP partagent le
    // repère de coordonnées ; pooler trous/libres à travers les tôles
    // laissait nestedHole classer un fan d'une tôle comme occupant du trou
    // coïncidant d'une AUTRE, et le repli pinwheel posait deux jeux de
    // poses canoniques au même point (« jumeaux » à pose identique) en
    // téléportant des fans entre tôles. SPP (un layout) : inchangé.
    // Miroir de holefill._fill_one_sheet_holes.
    const deadline = Date.now() + PACK_BUDGET_MS
    let recovered = 0
    for (const layout of layouts) {
        // §17.3 point 3 — CEINTURE PAR TÔLE. Cliché AVANT la première
        // mutation (piège #58 : un cliché pris après une phase restaure un
        // état déjà abîmé), puis mesure exacte de la tôle après la passe.
        // Une paire sous le seuil ou une pose dupliquée annule la passe SUR
        // CETTE TÔLE : le layout moteur, mesuré conforme, vaut mieux qu'un
        // job remboursé (constat du 10/09 : une fois sur douze, TOUTES les
        // alternatives étaient écartées et l'utilisateur repartait sans
        // résultat).
        const snapshot = (layout.placed_items || []).map((pi) => ({
            pi,
            rotation: pi.transformation?.rotation ?? 0,
            translation: [...(pi.transformation?.translation || [0, 0])],
        }))
        const { recovered: got, moved } = _fillOneSheetHoles(
            layout, byId, margin, deadline, sheetShapes?.[layouts.indexOf(layout)] || null, pinned,
        )
        if (!got) continue
        const entries = []
        for (const pi of layout.placed_items || []) {
            const item = byId.get(String(pi.item_id))
            if (!item) continue
            const t = pi.transformation || {}
            entries.push({
                item,
                pi,
                mat: _placedMaterial(item, t.rotation ?? 0, ...(t.translation || [0, 0])),
            })
        }
        const { under, duplicates } = _sheetViolations(entries, margin, moved)
        if (under || duplicates) {
            for (const snap of snapshot) {
                snap.pi.transformation.rotation = snap.rotation
                snap.pi.transformation.translation = [...snap.translation]
            }
            rollbacks.push({
                sheet: layouts.indexOf(layout),
                moved: got,
                pairsUnderThreshold: under,
                duplicatePoses: duplicates,
            })
            continue
        }
        recovered += got
    }
    if (rollbacks.length && postPass) {
        postPass.holeFillRollback = rollbacks
    }
    return recovered
}

/**
 * NICHAGE D'UNE TÔLE — qui est posé dans le trou de qui (lot J4).
 *
 * Rend un tableau de la LONGUEUR de `layout.placed_items`, aligné index par
 * index : pour chaque pièce posée, l'INDEX (dans les pièces posées de CETTE
 * tôle) de la pièce dont un trou l'héberge, ou `null` si elle est posée à
 * plat sur la tôle. C'est exactement la forme que `nestingDepths` /
 * `cutOrder` (`shared/sheetcamNest.js`) attendent sous le nom `nestedIn` :
 * couper le contour extérieur d'un hôte avant la pièce logée dans son trou
 * libère cette pièce, qui bouge — l'ordre de coupe du `.job` en dépend.
 *
 * Le critère est le MÊME que celui du post-pass (`nestedHole` dans
 * `_fillOneSheetHoles`) : centroïde d'aire de l'anneau posé à l'intérieur
 * de l'anneau du trou posé. Quatre écarts DÉLIBÉRÉS, chacun pour une raison
 * mesurable :
 *
 *  - c'est une lecture de l'état FINAL, pas un sous-produit de la passe.
 *    Le hole-fill n'est pas le seul à nicher : l'expansion J-085
 *    (`expandMeta` / `expandPacks`) niche AVANT lui, l'alternative
 *    structurelle (`selfContained`, piège #41) remplit ses trous elle-même
 *    et saute `applyHoleFill` entièrement, et la ceinture par tôle peut
 *    ANNULER la passe (piège #58) — une info collectée dans la passe
 *    mentirait dans ces trois cas ;
 *  - `_fillOneSheetHoles` ne classe que les pièces SANS trou (elles seules
 *    peuvent être des fillers) ; ici un hôte niché doit pouvoir l'être à
 *    son tour, sinon la profondeur 2 (une pièce dans le trou d'une pièce
 *    elle-même nichée) ne chaînerait pas ;
 *  - le centroïde seul NE SUFFIT PAS, et c'est le point non évident : sur
 *    des pièces concentriques (un hôte 100 × 100 à trou 60 × 60, une pièce
 *    40 × 40 à trou 20 × 20 posée dedans), le centroïde de l'HÔTE tombe dans
 *    le trou de la pièce qu'il héberge — le critère nu rendrait « l'hôte est
 *    niché dans son filler ». On exige donc en plus que le trou soit d'AIRE
 *    STRICTEMENT PLUS GRANDE que l'anneau extérieur du niché : c'est vrai de
 *    tout nichage réel (un anneau contenu dans un autre a une aire moindre),
 *    faux du sens inverse, et cela garantit AU PASSAGE qu'aucune chaîne ne
 *    boucle — les aires décroissent strictement à chaque niveau, ce que
 *    `nestingDepths` (qui JETTE sur un cycle) attend de nous ;
 *  - à candidats multiples — le centroïde d'une pièce de profondeur 2 est
 *    dans le trou de son hôte ET dans celui de l'hôte de son hôte — on
 *    retient le trou d'AIRE LA PLUS PETITE, c'est-à-dire le plus intérieur.
 *    C'est ce qui rend la chaîne exacte au lieu de la court-circuiter.
 *
 * Piège #52 : en BPP les tôles PARTAGENT le repère de coordonnées. Cette
 * fonction ne voit qu'UN layout et ne rend que des index de CE layout —
 * une pièce libre de la tôle 1 posée aux coordonnées d'un trou de la tôle 2
 * n'est jamais déclarée nichée.
 */
export function nestedInForLayout(layout, partsById) {
    const placed = layout?.placed_items || []
    const out = new Array(placed.length).fill(null)
    const polys = new Array(placed.length).fill(null)
    const areas = new Array(placed.length).fill(0)
    const holes = [] // { ring, bb, area, owner }
    for (let i = 0; i < placed.length; i++) {
        const item = partsById?.get(String(placed[i]?.item_id))
        if (!item) continue
        const t = placed[i].transformation || {}
        const rot = t.rotation ?? 0
        const tx = t.translation?.[0] ?? 0
        const ty = t.translation?.[1] ?? 0
        const coords = _itemCoords(item)
        if (coords.length >= 3) {
            polys[i] = _placedPoly(coords, rot, tx, ty)
            areas[i] = _ringArea(polys[i]) // déjà une aire absolue
        }
        for (const h of item.holes || []) {
            if (!h || h.length < 3) continue
            const ring = _placedPoly(h, rot, tx, ty)
            holes.push({ ring, bb: _bbOf(ring), area: _ringArea(ring), owner: i })
        }
    }
    if (!holes.length) return out
    for (let i = 0; i < placed.length; i++) {
        const poly = polys[i]
        if (!poly) continue
        const c = _centroid(poly)
        let host = null
        let hostArea = Infinity
        for (const h of holes) {
            // Une pièce ne se niche pas dans son propre trou — le centroïde
            // d'aire d'un anneau en couronne tombe DANS sa propre découpe.
            // Le critère d'aire ci-dessous l'écarte déjà sur une géométrie
            // saine ; cette ligne tient sur une géométrie qui ne l'est pas
            // (anneau intérieur plus grand que l'extérieur), où elle évite
            // une boucle `i → i` que `nestingDepths` refuserait.
            if (h.owner === i) continue
            // Un trou n'héberge que plus petit que lui (voir l'en-tête : le
            // cas concentrique, et l'absence de cycle qui en découle). Une
            // aire NaN — anneau dégénéré — échoue ici et rend `null`.
            if (!(h.area > areas[i])) continue
            if (c[0] < h.bb[0] || c[0] > h.bb[2] || c[1] < h.bb[1] || c[1] > h.bb[3]) continue
            if (!_pin(c, h.ring)) continue
            if (h.area < hostArea) { hostArea = h.area; host = h.owner }
        }
        out[i] = host
    }
    return out
}

const _bbOf = (poly) => {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
    for (const [x, y] of poly) {
        if (x < x0) x0 = x
        if (y < y0) y0 = y
        if (x > x1) x1 = x
        if (y > y1) y1 = y
    }
    return [x0, y0, x1, y1]
}
/** Écart des AABB (0 si elles se recouvrent) : minorant EXACT de la
 * distance des anneaux, donc pré-filtre sûr — la distance exacte ne se paie
 * que sur les paires réellement proches. */
const _bbGap = (a, b) => {
    const dx = Math.max(0, Math.max(b[0] - a[2], a[0] - b[2]))
    const dy = Math.max(0, Math.max(b[1] - a[3], a[1] - b[3]))
    return dx === 0 && dy === 0 ? 0 : Math.hypot(dx, dy)
}

/** Distance entre les MATIÈRES de deux pièces posées, TROUS SOUSTRAITS —
 * la sémantique de `shapely.Polygon(outer, holes).distance` et du
 * `geometry_check::material_distance` du moteur.
 *
 * PIÈGE #4, et il est central ici : la matière d'un hôte s'arrête au bord
 * de ses trous. Un filler NICHÉ dans le trou de son hôte est légal et sa
 * distance est celle qui le sépare de l'anneau DU TROU — pas 0 parce qu'il
 * est dans l'anneau extérieur de l'hôte. Sans cette règle, élargir la
 * validation à la tôle rejetterait tout remplissage de trou (constaté :
 * deux verrous du dépôt tombés à 0 relocalisation).
 *
 * `a`/`b` : { outer, holes[] } d'anneaux POSÉS. */
const _materialDist = (a, b, limit = Infinity) => {
    const d = _ringEdgeDist(a.outer, b.outer, limit)
    if (d <= 0) return 0
    // Frontières disjointes : reste le containment, qu'une distance de
    // frontière ne voit pas. Un SOMMET suffit à trancher de quel côté.
    if (a.outer.length && _pin(a.outer[0], b.outer)) {
        for (const hole of b.holes || []) {
            if (_pin(a.outer[0], hole)) return _ringEdgeDist(hole, a.outer, limit)
        }
        return 0
    }
    if (b.outer.length && _pin(b.outer[0], a.outer)) {
        for (const hole of a.holes || []) {
            if (_pin(b.outer[0], hole)) return _ringEdgeDist(hole, b.outer, limit)
        }
        return 0
    }
    return d
}
/** Exporté pour les verrous : une distance qui MENT est la cause du défaut
 * du 10/09 (hole-fill navigateur), et elle a menti trois mois. Le test
 * `holefillParity.test.js` la contraint directement. */
export const materialDistance = (a, b) => _materialDist(a, b)

/** Anneaux POSÉS d'une pièce : extérieur + trous. */
const _placedMaterial = (item, rotDeg, tx, ty) => ({
    outer: _placedPoly(_itemCoords(item), rotDeg, tx, ty),
    holes: (item.holes || []).map((h) => _placedPoly(h, rotDeg, tx, ty)),
})

/** Index spatial des occupants d'une tôle — la validation de portée tôle
 * est appelée une fois par pose candidate : la parcourir entièrement coûte
 * O(n) par pose, soit +6 à +11 s sur le harnais 900 pièces (mesuré). Les
 * pièces sont indexées par cellule ; une requête ne touche que les cellules
 * qui coupent la bbox élargie du candidat. Résultat identique, la grille ne
 * fait que sauter des paires que le pré-filtre bbox aurait de toute façon
 * écartées. */
const _GRID_CELL_MM = 120
function _sheetIndex(entries) {
    const cells = new Map()
    const key = (cx, cy) => `${cx}|${cy}`
    const put = (e, i) => {
        const [x0, y0, x1, y1] = e.bb
        for (let cx = Math.floor(x0 / _GRID_CELL_MM); cx <= Math.floor(x1 / _GRID_CELL_MM); cx++) {
            for (let cy = Math.floor(y0 / _GRID_CELL_MM); cy <= Math.floor(y1 / _GRID_CELL_MM); cy++) {
                const k = key(cx, cy)
                const arr = cells.get(k)
                if (arr) arr.push(i)
                else cells.set(k, [i])
            }
        }
    }
    entries.forEach((e, i) => { if (e.bb) put(e, i) })
    return {
        /** Indices des occupants dont la cellule croise `bb` élargie de `pad`. */
        near(bb, pad) {
            const out = new Set()
            for (let cx = Math.floor((bb[0] - pad) / _GRID_CELL_MM); cx <= Math.floor((bb[2] + pad) / _GRID_CELL_MM); cx++) {
                for (let cy = Math.floor((bb[1] - pad) / _GRID_CELL_MM); cy <= Math.floor((bb[3] + pad) / _GRID_CELL_MM); cy++) {
                    const arr = cells.get(key(cx, cy))
                    if (arr) for (const i of arr) out.add(i)
                }
            }
            return out
        },
        /** Une pièce déplacée change de cellule : on la réindexe. */
        update(e, i) { put(e, i) },
    }
}

/** §17.3 point 2 — une pose est-elle en conflit avec la TÔLE ?
 *
 * Portée TÔLE et non trou : la pose est comparée à tous les occupants sauf
 * l'entrée qu'on déplace, dans leur état COURANT (les pièces déjà
 * relocalisées par la même passe comptent — c'est ainsi que deux pièces
 * envoyées au même emplacement se voient). Seuil `space − 0,01`, celui du
 * rapport ; à espacement 0, le contact est permis mais le recouvrement non
 * (`_polyPolyDist` rend 0 dans les deux cas, d'où le test séparé). */
function _conflictsWithSheet(candMat, entries, self, margin, index = null, exclude = null) {
    const lim = Math.max(0, margin - PAIR_SLACK_MM)
    const bb = _bbOf(candMat.outer)
    const pool = index
        ? [...index.near(bb, Math.max(lim, 1))].map((i) => entries[i])
        : entries
    for (const e of pool) {
        if (!e || e === self || !e.mat) continue
        if (exclude && exclude.has(e)) continue
        if (lim > 0 && _bbGap(bb, e.bb) >= lim) continue
        const d = _materialDist(candMat, e.mat, margin > 0 ? lim : 1e-9)
        if (margin > 0 ? d < lim : d <= 0) return true
    }
    return false
}

/** Paires sous le seuil et poses dupliquées d'une tôle — la MESURE qui
 * arme la ceinture du §17.3 point 3. */
/** §17.3 point 3 — paires sous le seuil et poses dupliquées INTRODUITES par
 * la passe.
 *
 * Seules les paires dont au moins un membre a BOUGÉ sont mesurées : une
 * paire de deux pièces immobiles est exactement celle que le moteur a
 * livrée, la passe n'y est pour rien, et la re-juger coûte O(n²) sur une
 * tôle de 900 pièces sans rien apprendre sur la passe. `movedIdx` vide ⇒
 * rien à mesurer. */
function _sheetViolations(entries, margin, movedIdx = null) {
    const lim = Math.max(0, margin - PAIR_SLACK_MM)
    let under = 0
    let duplicates = 0
    const bbs = entries.map((e) => _bbOf(e.mat.outer))
    entries.forEach((e, i) => { e.bb = bbs[i] })
    const index = _sheetIndex(entries)
    const moved = movedIdx || new Set(entries.map((_, i) => i))
    const seen = new Set()
    for (const i of moved) {
        if (!entries[i]) continue
        for (const j of index.near(bbs[i], Math.max(lim, 1))) {
            if (j === i) continue
            const pairKey = i < j ? `${i}|${j}` : `${j}|${i}`
            if (seen.has(pairKey)) continue
            seen.add(pairKey)
            if (lim > 0 && _bbGap(bbs[i], bbs[j]) >= lim) continue
            const d = _materialDist(entries[i].mat, entries[j].mat, margin > 0 ? lim : 1e-9)
            if (margin > 0 ? d < lim : d <= 0) {
                under++
                const a = entries[i].pi.transformation
                const b = entries[j].pi.transformation
                if (entries[i].item.id === entries[j].item.id
                    && Math.abs((a.rotation || 0) - (b.rotation || 0)) < 1e-6
                    && Math.abs(a.translation[0] - b.translation[0]) < 1e-6
                    && Math.abs(a.translation[1] - b.translation[1]) < 1e-6) {
                    duplicates++
                }
            }
        }
    }
    return { under, duplicates }
}

/** Tôle importée : formes (contour + zones interdites) des layouts, ALIGNÉES
 * index par index sur `layouts` (l'identité d'une tôle est son index dans
 * layouts[], pièges #51/#52 ; son FORMAT est `container_id` = index dans
 * `instance.bins`, comme `sheetDims` ; `binIds` = ids moteur des layouts d'une
 * frame live, qui n'en portent pas). `null` pour un job sans tôle importée
 * (le post-pass garde alors exactement son chemin d'avant) ; une entrée
 * `null` pour un layout dont le bin est un rectangle. */
export function sheetShapesForLayouts(payload, layouts, binIds = null) {
    const shaped = payload?.shapedSheets
    if (!Array.isArray(shaped) || !shaped.length) return null
    const ids = new Set(shaped.map((s) => s.id))
    const bins = payload?.instance?.bins
    if (!Array.isArray(bins) || !bins.length) return null
    return (layouts || []).map((l, i) => {
        // Frame live : les layouts n'ont pas de container_id, l'id moteur du
        // bin est dans `binIds` (même ordre que layouts).
        const bin = bins[binIds?.[i] ?? l.container_id ?? 0] || bins[0]
        const data = bin?.shape?.data
        if (!bin || !ids.has(bin.id) || !Array.isArray(data?.outer)) return null
        return { outer: data.outer, inner: Array.isArray(data.inner) ? data.inner : [] }
    })
}

/** Formes de tôle pour le RAPPORT (contrôles sur le vrai contour), alignées
 * index par index sur `layouts`. Rend `null` pour un job sans tôle importée
 * (le rapport garde alors exactement son chemin d'avant), sinon, par layout :
 * `null` (format rectangle), `{ shape: { outer, inner } }` (tôle importée) ou
 * `{ unresolved: true }` quand la forme d'un format importé est introuvable
 * (bins absents, `container_id` hors de la liste, contour illisible) : le
 * rapport dit alors « non vérifié », il ne retombe pas sur la boîte (piège
 * #60). Les anneaux ne servent QU'au calcul navigateur : ils ne sont jamais
 * recopiés dans le rapport ni dans les containers livrés. */
export function reportSheetShapes(payload, layouts) {
    const shaped = payload?.shapedSheets
    if (!Array.isArray(shaped) || !shaped.length) return null
    const ids = new Set(shaped.map((s) => s.id))
    const bins = payload?.instance?.bins
    return (layouts || []).map((l) => {
        if (!Array.isArray(bins) || !bins.length) return { unresolved: true }
        const bin = bins[l.container_id ?? 0]
        if (!bin) return { unresolved: true }
        if (!ids.has(bin.id)) return null
        // Repère RÉEL : les layouts livrés le sont (distance au bord : contour
        // d'origine et zones de `sheetFrames`, jamais le contour moteur décalé ;
        // sans distance au bord, c'est le conteneur moteur lui-même).
        const data = _realBinRings(payload, l.container_id ?? 0, bin)
        if (!Array.isArray(data?.outer) || data.outer.length < 4) return { unresolved: true }
        const engine = { outer: data.outer, inner: data.inner }
        // Défauts dessinés : `bins` porte la forme du MOTEUR (contour original +
        // dangers) ; la forme LIVRÉE (coupée) est celle des aires, de la densité,
        // du DXF et des dessins. Une forme livrée illisible n'est JAMAIS remplacée
        // par celle du moteur (piège #60) : non vérifié.
        const entry = shaped.find((s) => s.id === bin.id)
        if (entry && entry.shape !== undefined) {
            const d = entry.shape
            if (!Array.isArray(d?.outer) || d.outer.length < 4) return { unresolved: true }
            return { shape: { outer: d.outer, inner: Array.isArray(d.inner) ? d.inner : [] }, engineShape: engine }
        }
        return { shape: engine }
    })
}

/** Le pire de deux états de vérification. */
const _worseStatus = (a, b) => (a === 'skipped' || b === 'skipped' ? 'skipped' : (a ?? b ?? 'measured'))
/** Vrai seulement si les deux le sont ; faux l'emporte sur null ; null si l'un manque. */
const _bothTrue = (a, b) => {
    if (a === false || b === false) return false
    if (a === null || a === undefined || b === null || b === undefined) return null
    return true
}

/** Rapport « non vérifié » : la même sortie que `markUnresolvedShapes`. */
function _unverifiedCopy(report) {
    return {
        ...report,
        verify: {
            ...report.verify,
            insideSheet: null, zoneClear: null, shapeVerified: false, verifyStatus: 'skipped',
            // Distance au bord (champ présent seulement quand elle est réglée) :
            // jamais verte sur une forme non vérifiée.
            ...('edgeOk' in (report.verify || {}) ? { edgeOk: null } : {}),
        },
    }
}

/**
 * Tôle avec défauts dessinés : le rapport est calculé DEUX fois, sur la forme
 * livrée (coupée : aires, densité, écart au contour) et sur la forme du moteur
 * (contour original + dangers : ce que le moteur devait éviter, entailles du
 * bord comprises). Seul `verify` est fusionné ; le reste vient du rapport livré.
 * Pure : rend une copie. Un second rapport absent ou en erreur donne « non
 * vérifié », jamais vert.
 */
const zoneClearOf = (a, b) => {
    if (a === false || b === false) return false
    return a === true || b === true ? true : null
}
export function mergeShapeVerify(deliverReport, engineReport) {
    if (!deliverReport || deliverReport.error || !deliverReport.verify) return deliverReport
    if (!engineReport || engineReport.error || !engineReport.verify) return _unverifiedCopy(deliverReport)
    const d = deliverReport.verify
    const e = engineReport.verify
    const num = (a, b, pick) => {
        const xs = [a, b].filter((v) => typeof v === 'number' && Number.isFinite(v))
        return xs.length ? pick(...xs) : null
    }
    return {
        ...deliverReport,
        verify: {
            ...d,
            insideSheet: _bothTrue(d.insideSheet, e.insideSheet),
            // Zones : le PIRE des deux calculs (forme livrée et forme du moteur), jamais seulement le second.
            zoneClear: zoneClearOf(d.zoneClear, e.zoneClear),
            zoneViolations: num(d.zoneViolations, e.zoneViolations, Math.max),
            zonesChecked: num(d.zonesChecked, e.zonesChecked, Math.max),
            zoneOverlapAreaMm2: num(d.zoneOverlapAreaMm2, e.zoneOverlapAreaMm2, Math.max),
            minDistToZoneMm: num(d.minDistToZoneMm, e.minDistToZoneMm, Math.min),
            partsOutsideOutline: num(d.partsOutsideOutline, e.partsOutsideOutline, Math.max) ?? d.partsOutsideOutline,
            smallestGapMm: num(d.smallestGapMm, e.smallestGapMm, Math.min),
            spacingOk: _bothTrue(d.spacingOk, e.spacingOk),
            overlapFree: _bothTrue(d.overlapFree, e.overlapFree),
            shapeVerified: Boolean(d.shapeVerified) && Boolean(e.shapeVerified),
            verifyStatus: _worseStatus(d.verifyStatus, e.verifyStatus),
            // Distance au bord (champs présents seulement quand elle est réglée) :
            // jugée sur le contour ORIGINAL (rapport de la forme du moteur), où les
            // défauts sont des zones tenues à l'espacement ; sur la forme livrée,
            // une entaille de défaut compterait comme bord.
            ...(('edgeGapMm' in e || 'edgeOk' in e)
                ? { edgeGapMm: e.edgeGapMm ?? null, edgeOk: e.edgeOk ?? null }
                : ('edgeGapMm' in d || 'edgeOk' in d)
                    ? { edgeGapMm: d.edgeGapMm ?? null, edgeOk: d.edgeOk ?? null }
                    : {}),
        },
    }
}

/** Une forme introuvable (`reportSheetShapes`) ne laisse JAMAIS un badge vert :
 * « dans la tôle » et « zones libres » passent à null, l'état à « non
 * vérifié ». Le rapport entier manquant (calcul en échec) sur un job à tôle
 * importée devient un rapport « non vérifié » plutôt qu'une absence muette. */
export function markUnresolvedShapes(report, shapes) {
    if (!Array.isArray(shapes)) return report
    const unresolved = shapes.some((s) => s?.unresolved)
    if (!report || report.error) {
        return {
            per_sheet: [],
            totals: null,
            verify: { insideSheet: null, zoneClear: null, shapeVerified: false, verifyStatus: 'skipped' },
        }
    }
    if (!unresolved || !report.verify) return report
    Object.assign(report.verify, {
        insideSheet: null, zoneClear: null, shapeVerified: false, verifyStatus: 'skipped',
        ...('edgeOk' in report.verify ? { edgeOk: null } : {}),
    })
    return report
}

/** Une pose candidate viole-t-elle la forme de SA tôle importée ? Hors du
 * contour, ou à moins de l'espacement d'une zone interdite. Le contact avec
 * une zone est REFUSÉ même à espacement 0 (distance 0 = refus) : plus strict
 * que le contact pièce à pièce du piège #57, voulu, une zone interdite n'est
 * jamais frôlée par un déplacement d'après-calcul. Distance exacte
 * arête↔arête et containment dans les deux sens (piège #55). */
function _violatesSheetShape(candMat, shape, margin) {
    if (!shape) return false
    if (!candMat.outer.every((v) => _pin(v, shape.outer))) return true
    const lim = Math.max(0, margin - PAIR_SLACK_MM)
    const bb = _bbOf(candMat.outer)
    for (const zone of shape.inner) {
        if (lim > 0 && _bbGap(bb, _bbOf(zone)) >= lim) continue
        const d = _materialDist(candMat, { outer: zone, holes: [] }, margin > 0 ? lim : 1e-9)
        if (margin > 0 ? d < lim : d <= 0) return true
    }
    return false
}

function _fillOneSheetHoles(layout, byId, margin, deadline, shape = null, pinned = null) {
    const entries = [] // {item, pi, poly}
    for (const pi of layout.placed_items || []) {
        const item = byId.get(String(pi.item_id))
        if (!item) continue
        const t = pi.transformation || {}
        const poly = _placedPoly(item.coords, t.rotation ?? 0, ...(t.translation || [0, 0]))
        const mat = _placedMaterial(item, t.rotation ?? 0, ...(t.translation || [0, 0]))
        entries.push({ item, pi, poly, mat, bb: _bbOf(poly), idx: entries.length })
    }
    const holes = [] // {holeRing(world), members[], }
    for (const e of entries) {
        if (!(e.item.holes || []).length) continue
        const t = e.pi.transformation || {}
        for (const h of e.item.holes) {
            holes.push({ ring: _placedPoly(h, t.rotation ?? 0, ...(t.translation || [0, 0])), members: [] })
        }
    }
    const nestedHole = (poly) => {
        const c = _centroid(poly)
        return holes.findIndex((h) => _pin(c, h.ring))
    }
    const free = []
    for (const e of entries) {
        // E4-a : un bloc n'est jamais filler (§8.1.4) — il reste en place.
        // Remplissage maximum : une pièce cochée non plus (ni libre, ni membre d'un
        // trou : le repli pinwheel déplace aussi les membres).
        if ((e.item.holes || []).length || e.item.block) continue
        if (pinned?.has(String(e.item.id))) continue
        const hi = nestedHole(e.poly)
        if (hi < 0) free.push(e)
        else holes[hi].members.push(e)
    }
    let recovered = 0
    // §17.3 : index spatial des occupants, construit UNE fois et mis à jour
    // à chaque relocalisation — la validation de portée tôle est appelée une
    // fois par pose candidate.
    const index = _sheetIndex(entries)
    const moved = new Set()
    // Capacité pinwheel VALIDÉE du trou pour ce type de filler, à
    // l'espacement courant (jamais la capacité théorique) — miroir de
    // holefill.hole_capacity.
    const holeCapacity = (ring, fillItem) => {
        const allowed = fillItem.rotations?.length ? fillItem.rotations : PINWHEEL
        return _jsPinwheelCapacity(ring, _itemCoords(fillItem), margin, allowed).length
    }
    // §17.3 : écarte les poses en conflit avec la TÔLE — pas seulement
    // avec les fillers déjà dans le trou visé. `packHole` valide contre un
    // trou VIDE : sans ce filtre il retéléporte sur des poses occupées
    // (double-remplissage, cas trou600), et la version « trou seulement »
    // laissait passer une pose posée sur une pièce de la tôle (constat du
    // 10/09 : 27 paires sous l'espacement, 9 doublons, job remboursé).
    const dropOccupied = (poses) => poses.filter((pose) => {
        const item = byId.get(String(pose.fillId))
        if (!item) return false
        const candMat = _placedMaterial(item, pose.rot, pose.lx, pose.ly)
        return !_conflictsWithSheet(candMat, entries, null, margin, index)
            && !_violatesSheetShape(candMat, shape, margin)
    })
    for (const h of holes) {
        if (!free.length) break
        // Trou déjà à capacité validée (fillers pré-nichés) : no-op —
        // re-packer dupliquerait les occupants (trou600).
        if (h.members.length
            && h.members.length >= Math.max(...h.members.map((m) => holeCapacity(h.ring, m.item)))) {
            continue
        }
        const stock = {}
        for (const e of free) stock[e.item.id] = (stock[e.item.id] || 0) + 1
        const cands = _fillCandidates(free.map((e) => e.item), stock)
        const seen = new Set()
        const uniq = []
        for (const c of cands) {
            if (seen.has(c.id)) continue
            seen.add(c.id)
            uniq.push(c)
        }
        let poses = uniq.length ? packHole(h.ring, uniq, margin, deadline) : []
        if (poses.length) poses = dropOccupied(poses)
        if (poses.length) {
            const freeByItem = new Map()
            for (const e of free) {
                const list = freeByItem.get(e.item.id) || []
                list.push(e)
                freeByItem.set(e.item.id, list)
            }
            let applied = 0
            for (const pose of poses) {
                const pool = freeByItem.get(pose.fillId) || []
                if (!pool.length) continue
                const e = pool[0]
                const cand = _placedPoly(_itemCoords(e.item), pose.rot, pose.lx, pose.ly)
                // §17.3 : re-validée MAINTENANT, contre l'état courant de la
                // tôle. Les poses d'un même trou sont calculées ensemble
                // contre un trou vide : deux d'entre elles peuvent être
                // compatibles avec le trou et incompatibles entre elles dès
                // que la première est posée.
                const poseMat = _placedMaterial(e.item, pose.rot, pose.lx, pose.ly)
                if (_conflictsWithSheet(poseMat, entries, e, margin, index)
                    || _violatesSheetShape(poseMat, shape, margin)) continue
                pool.shift()
                e.pi.transformation.rotation = pose.rot
                e.pi.transformation.translation = [pose.lx, pose.ly]
                e.poly = cand
                e.mat = _placedMaterial(e.item, pose.rot, pose.lx, pose.ly)
                e.bb = _bbOf(cand)
                index.update(e, e.idx)
                moved.add(e.idx)
                const fi = free.indexOf(e)
                if (fi >= 0) {
                    free.splice(fi, 1)
                    h.members.push(e) // occupe le trou (parité _apply_poses)
                    recovered++
                    applied++
                }
            }
            if (applied) continue
        }
        const cur = h.members
        if (cur.length >= CAPACITY || free.length < CAPACITY - cur.length) continue
        const c = _centroid(h.ring)
        const pool = [...cur, ...free.slice(0, CAPACITY - cur.length)]
        const polys = []
        let ok = true
        for (let i = 0; i < pool.length; i++) {
            const rots = pool[i].item.rotations
            if (rots?.length && !rots.includes(PINWHEEL[i])) { ok = false; break }
            const cand = _placedPoly(pool[i].item.coords, PINWHEEL[i], c[0], c[1])
            if (!cand.every((v) => _pin(v, h.ring)) || _polyRingDist(cand, h.ring) < margin) { ok = false; break }
            if (polys.some((q) => _polyPolyDist(cand, q) < margin)) { ok = false; break }
            // §17.3 : et contre la TÔLE — les membres du pool sont exclus,
            // ils sont justement ceux qu'on déplace.
            const wheelMat = _placedMaterial(pool[i].item, PINWHEEL[i], c[0], c[1])
            if (_conflictsWithSheet(wheelMat, entries, null, margin, index, new Set(pool))
                || _violatesSheetShape(wheelMat, shape, margin)) {
                ok = false
                break
            }
            polys.push(cand)
        }
        if (!ok) continue
        pool.forEach((e, i) => {
            e.pi.transformation.rotation = PINWHEEL[i]
            e.pi.transformation.translation = [c[0], c[1]]
            e.poly = polys[i]
            e.mat = _placedMaterial(e.item, PINWHEEL[i], c[0], c[1])
            e.bb = _bbOf(polys[i])
            index.update(e, e.idx)
            moved.add(e.idx)
            const fi = free.indexOf(e)
            if (fi >= 0) { free.splice(fi, 1); recovered++ }
        })
    }
    return { recovered, moved }
}

/** J-085 expansion meta-pièces (miroir de core/holefill.py expand_meta) :
 * rattache les fillers figés (pinwheel validé) aux hôtes posés par le solve
 * réduit. world_f = R(hrot+frot)·x + (R(hrot)·C + ht). Les slots d'un hôte
 * sont distribués anneau par anneau dans l'ordre, en n'utilisant que les
 * rotations validées côté serveur (ringRotations). Déterministe. */
export function expandMeta(parts, hostId, fillId, slots, layouts, ringRotations = null) {
    const host = parts.find((p) => String(p.id) === String(hostId))
    if (!host || !(host.holes || []).length) return layouts
    const rings = host.holes
    const rrots = ringRotations || rings.map(() => [...PINWHEEL])
    let hi = 0
    for (const layout of layouts) {
        const added = []
        for (const pi of layout.placed_items || []) {
            if (String(pi.item_id) !== String(hostId)) continue
            const t = pi.transformation || {}
            const hrot = t.rotation ?? 0
            let budget = slots?.[hi] ?? 0
            hi++
            const r = (hrot * Math.PI) / 180
            const cosR = Math.cos(r)
            const sinR = Math.sin(r)
            for (let ri = 0; ri < rings.length && budget > 0; ri++) {
                const c = _centroid(rings[ri])
                const rx = cosR * c[0] - sinR * c[1] + (t.translation?.[0] ?? 0)
                const ry = sinR * c[0] + cosR * c[1] + (t.translation?.[1] ?? 0)
                for (const frot of rrots[ri] || []) {
                    if (budget <= 0) break
                    added.push({ item_id: Number(fillId), transformation: { rotation: hrot + frot, translation: [rx, ry] } })
                    budget--
                }
            }
        }
        layout.placed_items = [...(layout.placed_items || []), ...added]
    }
    return layouts
}

function _ringArea(ring) {
    if (!ring || ring.length < 3) return 0
    let a = 0
    for (let i = 0; i < ring.length; i++) {
        const [x1, y1] = ring[i]
        const [x2, y2] = ring[(i + 1) % ring.length]
        a += x1 * y2 - x2 * y1
    }
    return Math.abs(a) * 0.5
}

function _partArea(part) {
    const coords = part?.coords || part?.coordinates || []
    const holes = part?.holes || []
    return _ringArea(coords) - holes.reduce((s, h) => s + _ringArea(h), 0)
}

/** Centroïde d'AIRE d'un anneau (shoelace — même formule que
 * nest-report::ring_centroid, la classification « dans le trou » du rapport
 * wasm ; repli sur la moyenne des sommets si l'anneau est dégénéré). */
const _ringAreaCentroid = (ring) => {
    let a = 0; let cx = 0; let cy = 0
    for (let i = 0; i < ring.length - 1; i++) {
        const cr = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
        a += cr
        cx += (ring[i][0] + ring[i + 1][0]) * cr
        cy += (ring[i][1] + ring[i + 1][1]) * cr
    }
    a /= 2
    if (!a) return _centroid(ring)
    return [cx / (6 * a), cy / (6 * a)]
}

/** D7 (audit 2026-09-03) : gate de trou IDENTIQUE au serveur (main.py
 * has_holes). Le payload local porte désormais hasHoles/fillHoles ; les
 * vieux payloads repliquent le calcul client (fillHoles explicite +
 * présence de trous) — le navigateur remplissait les trous d'un payload
 * préparé trous fermés (space > 2,4 : canneaux scellés) alors que le
 * serveur ne le fait pas. */
export function holesGateOpen(payload, parts) {
    // The global strip already nests inside the original openings. Moving
    // inserts on every live frame stalls rendering and changes the checked plan.
    if (payload?.openStripTrial) return false
    if (payload?.hasHoles != null) return payload.hasHoles === true
    if (payload?.fillHoles === false) return false
    return (parts || []).some((p) => (p?.holes || []).length > 0)
}

/** Miroir de metrics.per_class_counts_match (A4, audit 2026-09-03) : la
 * garde anti-perte comparait le TOTAL — un doublon + une perte compensée
 * passaient. Conteneurs wasm {transforms:[{item_id}]} contre les comptes
 * demandés par part (clé String(id), comme partsById). */
export function perClassCountsMatch(containers, requestedById) {
    const placed = new Map()
    for (const c of containers || []) {
        for (const t of c?.transforms || []) {
            const k = String(t.item_id)
            placed.set(k, (placed.get(k) || 0) + 1)
        }
    }
    if (placed.size !== requestedById.size) return false
    for (const [k, want] of requestedById) {
        if (placed.get(k) !== want) return false
    }
    return true
}

/**
 * A2 (lot 4) : comptes par classe de layouts — utilisé PAR
 * buildAlternativeArtifacts juste après l'expansion (la référence de la
 * garde, miroir du moment de capture Python X2) et par le test de la
 * garde (perte injectée après les passes réelles).
 */
export function layoutsCountByClass(layouts) {
    const counts = {}
    for (const l of layouts || []) {
        for (const pi of l.placed_items || []) {
            const k = String(pi.item_id)
            counts[k] = (counts[k] || 0) + 1
        }
    }
    return counts
}

/**
 * AF6 (L3-bis) — miroir JS de `engine_placed_by_id` (main.py, X2) :
 * comptes PAR CLASSE de la solution MOTEUR (avant post-pass). C'est la
 * RÉFÉRENCE de la garde par classe : une solution partielle sur stock
 * serré n'est pas une « perte » — le moteur n'a pas tout posé, l'alternative
 * doit être conservée et livrée avec son compte non placé (report.unplaced
 * Y3 + leviers Z3). Vide → repli sur le demandé (le moteur complet pose
 * tout ; un layouts vide ne doit pas vider la garde).
 */
export function enginePlacedById(alt) {
    const counts = new Map()
    for (const l of (alt?.solution?.layouts) || []) {
        for (const pi of l.placed_items || []) {
            const k = String(pi.item_id)
            counts.set(k, (counts.get(k) || 0) + 1)
        }
    }
    return counts
}

/**
 * Écart annoncé = (écart mesuré − marge), jamais négatif, jugé contre le
 * demandé (tolérance 0,01 comme nest-report). Un écart mesuré NÉGATIF est un
 * dépassement hors tôle, pas un espacement : laissé tel quel (ResultModal).
 */
export function applySpacingMargin(report, margin, requested, requestedEdge = null) {
    const v = report && !report.error ? report.verify : null
    // Distance au bord (réglée seulement) : écart au bord annoncé = mesuré −
    // marge, SANS plancher à 0 (négatif = profondeur du dépassement, permis
    // jusqu'à |e|), jugé contre le bord DEMANDÉ (tolérance 0,01 comme nest-report).
    const edgeReq = requestedEdge === null || requestedEdge === undefined ? null : Number(requestedEdge)
    if (v && edgeReq !== null && Number.isFinite(edgeReq) && typeof v.edgeGapMm === 'number') {
        const m = margin > 0 ? margin : 0
        v.edgeGapMm = Math.round((v.edgeGapMm - m) * 1000) / 1000
        if (v.edgeOk !== null) v.edgeOk = v.edgeGapMm >= edgeReq - 0.01
    }
    if (!v || typeof v.smallestGapMm !== 'number' || !(margin > 0) || v.smallestGapMm < 0) return report
    v.smallestGapMm = Math.max(0, Math.round((v.smallestGapMm - margin) * 1000) / 1000)
    v.spacingOk = v.smallestGapMm >= (Number(requested) || 0) - 0.01
    return report
}

export async function verifySourceClearance(parts, cutSources, containers, space, edge) {
    const items = []
    let flattening = 0
    for (const part of parts.filter(p => p.count > 0)) {
        const source = cutSources?.[part.file_slug]
        const raw = source?.parts?.length === 1 ? source.parts[0] : null
        const handles = part.handles || []
        if (part.block || part.blockParts?.length || !raw || !Number.isFinite(source.tol) || source.tol < 0
            || !handles.length || handles.length !== raw.handles?.length
            || !handles.every((h, i) => h === raw.handles[i])
            || !(raw.coordinates?.length >= 3)
            || (raw.holes?.length || 0) !== (part.holes?.length || 0)) return null
        items.push({ id: String(part.id), coords: raw.coordinates, holes: raw.holes || [] })
        flattening = Math.max(flattening, source.tol)
    }
    if (!items.length) return null
    const margin = 2 * flattening + 0.001
    try {
        const raw = await geoComputeReport({
            items, containers, space: space + margin,
            ...(edge !== null ? { edge: edge + margin } : {}),
        })
        const measured = applySpacingMargin(raw, margin, space, edge)?.verify
        if (measured?.insideSheet === true && measured.overlapFree === true
            && measured.spacingOk === true && !measured.duplicatePoses
            && measured.smallestGapMm >= space && (edge === null || measured.edgeOk === true)) {
            return measured
        }
    } catch { /* The normal engine alternatives remain available. */ }
    return null
}

/** Miroir du plafonnage metrics.verify_layout (d57cbea) : occupants par trou
 * (centroïde d'aire de l'anneau externe posé dans l'anneau du trou, premier
 * hôte retenu) → filled = Σ min(n, CAPACITY) ; l'excédent part dans
 * `overflow` (champ additif holesOverflow, piège #19b — un post-pass buggé a
 * déjà empilé 8 fillers dans un trou prévu pour 4, cas trou600). */
export function holesFillCap(containers, partsById) {
    let filled = 0
    let overflow = 0
    for (const c of containers || []) {
        const polys = []
        const holeRings = [] // { hostIdx, ring } en coords MONDE
        for (const t of c?.transforms || []) {
            const part = partsById.get(String(t.item_id))
            if (!part) continue
            const idx = polys.length
            const deg = ((Number(t.angle) || 0) * 180) / Math.PI
            polys.push(_placedPoly(_itemCoords(part), deg, t.x || 0, t.y || 0))
            for (const h of part.holes || []) {
                holeRings.push({ hostIdx: idx, ring: _placedPoly(h, deg, t.x || 0, t.y || 0) })
            }
        }
        const occupants = new Array(holeRings.length).fill(0)
        polys.forEach((poly, idx) => {
            const c0 = _ringAreaCentroid(poly)
            for (let hi = 0; hi < holeRings.length; hi++) {
                if (holeRings[hi].hostIdx === idx) continue
                if (_pin(c0, holeRings[hi].ring)) { occupants[hi]++; break }
            }
        })
        for (const n of occupants) {
            filled += Math.min(n, CAPACITY)
            overflow += Math.max(0, n - CAPACITY)
        }
    }
    return { filled, overflow }
}

function _cloneLiveLayouts(items) {
    const isBpp = items.some((raw) => Array.isArray(raw) && raw.length >= 5)
    const byBin = new Map()
    for (const raw of items) {
        let id, bin, rot, x, y
        if (raw.length >= 5) [id, bin, rot, x, y] = raw
        else {
            [id, rot, x, y] = raw
            bin = 0
        }
        if (!byBin.has(bin)) byBin.set(bin, { placed_items: [] })
        byBin.get(bin).placed_items.push({
            item_id: id,
            transformation: { rotation: rot, translation: [x, y] },
        })
    }
    const bins = [...byBin.keys()].sort((a, b) => a - b)
    return { isBpp, bins, layouts: bins.map((b) => byBin.get(b)) }
}

function _layoutsToLiveItems(layouts, bins, isBpp) {
    const out = []
    layouts.forEach((layout, i) => {
        const bin = bins[i] ?? i
        for (const pi of layout.placed_items || []) {
            const t = pi.transformation || {}
            const tr = t.translation || [0, 0]
            const rot = t.rotation ?? 0
            if (isBpp) out.push([pi.item_id, bin, rot, tr[0], tr[1]])
            else out.push([pi.item_id, rot, tr[0], tr[1]])
        }
    })
    return out
}

/**
 * J-085 on a live engine snapshot: remap is already applied by the
 * caller. Clones items, expands meta-pieces, relocates free fillers into
 * holes, and measures density so the atelier matches the result modal
 * *during* the search (not only after finalization).
 */
export function decorateLiveLayout(evt, payload) {
    // Distance au bord : la décoration (expansion, hole-fill contre les formes du
    // conteneur moteur) travaille dans le repère MOTEUR. Une frame déjà réelle
    // (frame finale, `edgeReal`) y est ramenée le temps de la décorer, puis rendue
    // dans son repère. Les autres restent moteur : `liveFrameToReal` les passe
    // au repère réel ensuite, une fois.
    const d = edgeShiftOf(payload)
    if (d && evt?.edgeReal && Array.isArray(evt.items) && evt.items.length) {
        const out = _decorateLiveLayout({ ...evt, items: shiftLiveItems(evt.items, -d) }, payload)
        return { ...out, items: shiftLiveItems(out.items, d) }
    }
    return _decorateLiveLayout(evt, payload)
}

function _decorateLiveLayout(evt, payload) {
    if (!evt || !Array.isArray(evt.items) || !evt.items.length) return evt
    const parts = payload?.parts || []
    if (!parts.length) return evt
    try {
        const { isBpp, bins, layouts } = _cloneLiveLayouts(evt.items)
        let holesFilled = 0
        if (payload?.meta) {
            const before = layouts.reduce((n, l) => n + (l.placed_items?.length || 0), 0)
            if (payload.meta.packs) {
                expandPacks(parts, payload.meta.packs, layouts)
            } else {
                expandMeta(
                    parts,
                    payload.meta.host,
                    payload.meta.fill,
                    payload.meta.slots,
                    layouts,
                    payload.meta.ringRotations,
                )
            }
            holesFilled += layouts.reduce((n, l) => n + (l.placed_items?.length || 0), 0) - before
        }
        const space = Number(payload?.engineConfig?.min_item_separation) || 0
        // fillHoles=false (promesse UI « keep cutouts empty ») : pas de
        // post-pass de déplacement des fillers vers les trous — le serveur
        // gate déjà le sien via has_holes (main.py). D7 : gate hasHoles.
        // Tôle importée : dans une frame live, `bin` est le RANG de la tôle
        // (bpp/mod.rs::layout_event énumère les layouts), pas son format — on
        // ne sait donc pas quelle forme porte une tôle dès qu'il y a deux
        // formats. Un seul format : toutes les tôles ont SA forme. Plusieurs
        // formats : pas de hole-fill sur l'aperçu (le résultat final, lui,
        // connaît le format de chaque tôle par container_id).
        const shapedLive = Array.isArray(payload?.shapedSheets) && payload.shapedSheets.length > 0
        const oneFormat = (payload?.instance?.bins?.length || 0) === 1
        if (holesGateOpen(payload, parts) && (!shapedLive || oneFormat)) {
            const liveShapes = shapedLive
                ? sheetShapesForLayouts(payload, layouts, layouts.map(() => 0))
                : null
            holesFilled += applyHoleFill(parts, layouts, space, null, liveShapes, maxFillPinnedIds(payload)) || 0
        }
        const items = _layoutsToLiveItems(layouts, bins, isBpp)
        const byId = new Map(parts.map((p) => [String(p.id), p]))
        let partsArea = 0
        const usedBins = new Set()
        for (const raw of items) {
            const part = byId.get(String(raw[0]))
            // E4-a : densité live sur l'AIRE VRAIE (§8.1.3) — un bloc
            // contribue la somme de ses pièces, pas son enveloppe.
            if (part) {
                partsArea += part.blockParts?.length
                    ? part.blockParts.reduce((a, bp) => a + _partArea(bp), 0)
                    : _partArea(part)
            }
            if (isBpp) usedBins.add(raw[1])
        }
        const sheets = evt.sheets || []
        // Une frame ne dit pas quel format porte chaque tôle utilisée : avec
        // plusieurs formats différents, l'aire des tôles est inconnue — aucun
        // chiffre plutôt qu'un chiffre faux (première tôle × nombre de tôles).
        const dims = sheets.map((s) => [Number(s?.[0]) || 0, Number(s?.[1]) || 0])
        const w = dims[0]?.[0] || 0
        const h = dims[0]?.[1] || 0
        const sameFormat = dims.every(([a, b]) => a === w && b === h)
        const nSheets = isBpp ? Math.max(1, usedBins.size || 1) : 1
        let sheetArea = (!isBpp || sameFormat) ? w * h * nSheets : 0
        // Tôle importée : la densité se mesure sur l'aire UTILE (contour moins
        // zones), pas sur la boîte. Un seul format : toutes les tôles la
        // portent ; plusieurs : l'aire est inconnue, aucun chiffre.
        if (shapedLive) {
            const usable = Number(payload.shapedSheets[0]?.usableAreaMm2) || 0
            sheetArea = oneFormat && usable > 0 ? usable * nSheets : 0
        }
        // Une seule définition partout : aire des pièces / aire des tôles,
        // celle du résultat. Pas de repli sur la densité du moteur (pièces
        // sur bande utilisée, autre échelle) : sans tôle connue, pas de chiffre.
        // La frame finale porte déjà la densité du résultat : ne pas la recalculer
        // ici, ses `sheets` ne citent qu'un format.
        const density = evt.densityMeasured
            ? (evt.density ?? null)
            : (sheetArea > 0 ? partsArea / sheetArea : null)
        return { ...evt, items, holesFilled, density }
    } catch {
        return evt
    }
}

export async function buildAlternativeArtifacts(result, payload, qa = null) {
    try {
        const alternatives = result?.alternatives || []
        const parts = payload?.parts || []
        if (!alternatives.length || !parts.length) return null
        const partsById = new Map(parts.map((p) => [String(p.id), p]))
        // svg::Item {coords, holes, color} par id ; report::Item {id, coords, holes}.
        const svgItems = {}
        const reportItems = []
        for (const p of parts) {
            if (p.blockParts?.length) {
                // E4-a : un bloc s'enregistre PAR PIÈCE sous des pseudo-ids
                // `${id}#${k}` — le SVG coloré dessine le dessin réel, chaque
                // pièce recevant la pose de l'item (rigide). Le DXF, lui,
                // reste UN transform à handles-union par pose (§8.1.2).
                p.blockParts.forEach((bp, k) => {
                    svgItems[`${p.id}#${k}`] = {
                        coords: bp.coords,
                        holes: bp.holes || [],
                        color: bp.color || p.color || null,
                    }
                })
            } else {
                svgItems[String(p.id)] = {
                    coords: p.coords,
                    holes: p.holes || [],
                    color: p.color || null,
                }
            }
            reportItems.push({ id: String(p.id), coords: p.coords, holes: p.holes || [] })
        }
        const space = Number(payload?.engineConfig?.min_item_separation) || 0
        const requestedSpace = Number(payload?.requestedSpace ?? space) || 0
        // Distance au bord : décalage moteur d (0 = job ordinaire, rien ne change),
        // bord demandé, et bord INTERNE donné au rapport (demandé + la marge de
        // courbes de l'espacement, la convention de `space`).
        const edgeD = edgeShiftOf(payload)
        const requestedEdge = edgeD && Number.isFinite(Number(payload?.requestedEdge))
            ? Number(payload.requestedEdge)
            : null
        const reportEdge = requestedEdge !== null ? { edge: requestedEdge + (space - requestedSpace) } : {}
        // Poses déjà passées au repère réel (partagé entre alternatives : une
        // pose n'est jamais décalée deux fois).
        const movedPoses = new WeakSet()

        const out = []
        // §17.2 : la géométrie des pièces, une fois — les deux états
        // (moteur et livré) se mesurent contre les MÊMES anneaux bruts.
        const qaParts = qa?.dumpPrePostPass
            ? parts.map((p) => ({ id: String(p.id), coords: p.coords, holes: p.holes || [] }))
            : null
        // Tôle illimitée (null sinon : chaque ligne qui le lit est sautée) :
        // les tôles du stock passent devant, tôle 1 = stock.
        const isNew = unlimitedLayoutTest(payload)
        for (const alt of alternatives) {
            const layouts = normalizeLayouts(alt.solution)
            if (!layouts.length) {
                out.push(null)
                continue
            }
            // §17.2 : COPIE de l'état moteur AVANT toute mutation. Les
            // passes ci-dessous mutent `layouts` en place (remap idMap,
            // expansion, hole-fill, bandes) : un clone pris plus tard ne
            // mesurerait que l'état final contre lui-même.
            const qaLayoutsPre = qa?.dumpPrePostPass
                ? layouts.map((l) => ({
                    container_id: l.container_id ?? 0,
                    placed_items: (l.placed_items || []).map((pi) => ({
                        item_id: pi.item_id,
                        transformation: {
                            rotation: pi.transformation?.rotation ?? 0,
                            translation: [
                                pi.transformation?.translation?.[0] ?? 0,
                                pi.transformation?.translation?.[1] ?? 0,
                            ],
                        },
                    })),
                }))
                : null
            // Même ordre que l'état livré, pour comparer tôle à tôle.
            if (isNew && qaLayoutsPre) sortStockFirst(qaLayoutsPre, isNew)
            // Alternative structurelle AUTO-SUFFISANTE (constat 2026-08-29) :
            // ids d'origine + trous déjà remplis par le pass grille. Le remap
            // idMap CORROMPRait ses ids (un id d'origine indexé comme id
            // réduit), l'expansion meta doublerait les fillers, et
            // applyHoleFill téléporterait les fans des zones vers les trous
            // restés vides — tout l'aval est sauté pour CETTE alternative.
            const selfContained = Boolean(alt.structural && alt.selfContained)
            // J-085 : si le solve était réduit (meta-pièces), les placements
            // portent les ids RÉINDEXÉS de l'instance réduite — remap vers
            // les ids d'origine (idMap) puis rattache les fillers figés aux
            // hôtes ; puis post-pass de sécurité (no-op si trous déjà
            // pleins) — parité serveur.
            let expandedCount = 0
            let expansionPlanned = 0
            if (payload?.meta && !selfContained) {
                const idMap = payload.meta.idMap
                if (Array.isArray(idMap)) {
                    for (const layout of layouts) {
                        for (const pi of layout.placed_items || []) {
                            const mapped = idMap[pi.item_id]
                            if (mapped != null) pi.item_id = mapped
                        }
                    }
                }
                const nBefore = layouts.reduce(
                    (n, l) => n + (l.placed_items?.length || 0), 0)
                // Les ids posés AVANT expansion : c'est sur eux que se compte
                // ce que l'expansion doit rattacher (voir `_plannedExpansion`).
                const hostsBefore = layouts.flatMap(
                    (l) => (l.placed_items || []).map((pi) => pi.item_id))
                if (payload.meta.packs) {
                    expandPacks(parts, payload.meta.packs, layouts)
                } else {
                    expandMeta(parts, payload.meta.host, payload.meta.fill, payload.meta.slots, layouts, payload.meta.ringRotations)
                }
                // V18 : pièces rattacchées par l'expansion (miroir du
                // compteur main.py).
                expandedCount = layouts.reduce(
                    (n, l) => n + (l.placed_items?.length || 0), 0) - nBefore
                // GARDE ANTI-PERTE (lot J4-bis).
                //
                // La réduction a RETIRÉ ces pièces de l'instance moteur en
                // pariant que l'expansion les rattacherait. Si le pari est
                // faux, elles ne sont NULLE PART et le job se termine
                // « réussi » à N − k — c'est exactement ce qui s'est produit
                // sur la recette (4 posées sur 5, étude §9.25). Le compteur
                // existait déjà ; personne ne le confrontait à rien.
                //
                // On compte ce que la réduction avait promis, et on le dit à
                // l'appelant : `finalizeLocal` écarte l'alternative. Refuser
                // vaut mieux que livrer une tôle amputée en silence (esprit
                // des pièges #45 et #56b).
                //
                // ON NE COMPTE QUE LES HÔTES RÉELLEMENT POSÉS. Le moteur peut
                // n'en avoir placé qu'une partie (solution partielle, stock
                // serré) : les pièces destinées aux trous d'un hôte absent ne
                // sont légitimement pas rattachées, et les compter ferait
                // refuser une alternative parfaitement saine.
                expansionPlanned = _plannedExpansion(payload.meta, hostsBefore)
            }
            // Stock d'abord dès ici : les traces des passes ci-dessous citent les
            // tôles par leur rang livré, et la bande résiduelle sert le stock en
            // premier. La trace « dernière tôle » du moteur (`finish.sheet`) suit.
            if (isNew) {
                const order = sortStockFirst(layouts, isNew)
                const sheet = order.indexOf(alt.finish?.sheet)
                if (sheet >= 0) alt.finish = { ...alt.finish, sheet }
            }
            // A2 (lot 4) : comptes par classe APRÈS expansion, AVANT
            // hole-fill/résiduel — miroir exact du engine_placed_by_id
            // Python (X2) : les fans d'expansion sont l'état MOTEUR
            // restitué, la référence de la garde doit les inclure. Capturé
            // ici : recalculé après le post-pass, il comparerait l'état
            // final à lui-même et ne verrait jamais une pièce perdue PAR
            // le post-pass (résidu contrôle P8 §5).
            const engineCounts = layoutsCountByClass(layouts)
            // A5 (audit 2026-09-03) : traçabilité des post-pass (additif,
            // miroir de engine_alt.postPass côté main.py) — plus de pass
            // muet : expandMeta compté, holeFillRecovered = relocations,
            // residual stats (moved/rounds/rollback/errors).
            let holeFillRecovered = 0
            // §17.3 : `holeFillDiag` recueille les annulations de la
            // ceinture par tôle — l'objet `postPass` n'existe qu'après, on
            // fusionne plus bas plutôt que de déplacer sa construction.
            const holeFillDiag = {}
            let holeFillMs = 0
            if (!selfContained && holesGateOpen(payload, parts)) {
                const t0 = Date.now()
                holeFillRecovered = applyHoleFill(
                    parts, layouts, space, holeFillDiag, sheetShapesForLayouts(payload, layouts),
                    maxFillPinnedIds(payload),
                )
                holeFillMs = Date.now() - t0
            }
            const partsById0 = new Map(parts.map((p2) => [String(p2.id), p2]))
            // P4 : import explicite — Nuxt auto-importe layoutAabb sur le
            // thread principal, pas dans le worker de finalisation.
            const { fillResidualBands, layoutAabb } = await import('./residualClient')
            const pre = []
            for (let li = 0; li < layouts.length; li++) {
                const aabb0 = layoutAabb(layouts[li], partsById0)
                pre.push({
                    sheet: li,
                    count: (layouts[li].placed_items || []).length,
                    frontX: aabb0 ? Math.round(aabb0[2] * 10) / 10 : null,
                })
            }
            const postPass = {
                // V18 : expandMeta = pièces RATTACHÉES par l'expansion meta
                // (comptées dans le bloc d'exptraction ci-dessus) —
                // holeFillRecovered est des RELOCATIONS, pas des ajouts.
                expandMeta: expandedCount,
                holeFillRecovered,
                residualMoved: 0, residualRounds: 0,
                compactRollback: false, errors: [],
                // §17.3 : tôles dont le hole-fill a été ANNULÉ faute de
                // tenir l'espacement (absent = aucune annulation).
                ...(holeFillDiag.holeFillRollback
                    ? { holeFillRollback: holeFillDiag.holeFillRollback }
                    : {}),
                // §17.4 : le temps de la passe est un verrou (≤ référence
                // + 1 s sur le harnais) — il se mesure, il ne s'estime pas.
                holeFillMs,
                // X4/Y4 : état après expansion + hole-fill, AVANT le
                // post-pass résiduel (miroir main.py — le gain mesuré est
                // celui du post-pass, pas de l'expansion).
                pre,
            }
            // D-MOT-19 : bandes résiduelles BPP (miroir core/residual.py) —
            // APRÈS hole-fill (les trous sont de meilleurs emplacements),
            // AVANT SVG/rapport/DXF sinon le livrable ignore le pass.
            // Plan « dernière tôle » §3.2 : si le moteur a FINI la tôle
            // partielle dans la direction demandée (`finish.kept === 'spp'`),
            // la finition remplace fusion et compaction — on ne repasse pas
            // derrière elle (miroir main.py).
            const finishKept = (alt.finish && alt.finish.kept) || null
            if (finishKept === 'spp') postPass.finishKept = 'spp'
            // Tôle importée : les bandes résiduelles (et le hole-fill qui les
            // suit) découpent des rectangles dans la boîte de la tôle comme si
            // elle était pleine — elles déplaceraient des pièces hors du
            // contour ou dans une zone interdite. Sautées pour tout le job.
            const shapedJob = Array.isArray(payload?.shapedSheets) && payload.shapedSheets.length > 0
            // Une bande libre déjà rangée peut cumuler, à chaque colonne, la
            // réserve de simplification calculée pour les courbes des trous.
            // Resserrement sur une copie uniquement, après expansion complète
            // et avant toute sortie. En cas de doute on garde le plan moteur.
            let alignedClearance = null
            const meta = payload.meta
            if (payload.problem === 'spp' && layouts.length === 1 && !alt.structural
                && (alt.bias === 'left' || alt.bias === 'bottom') && !edgeD && !shapedJob
                && !payload.maxFill && !payload.leadInReserve?.length && payload.cutSources
                && meta && !meta.packs && expandedCount > 0 && expandedCount === expansionPlanned
                && !holeFillRecovered && space > requestedSpace) {
                const host = partsById.get(String(meta.host))
                const layout = layouts[0]
                const sheet = sheetDims(payload, layout.container_id)
                const candidate = host && alignFilledHosts(layout.placed_items, host, meta, space, {
                    hostSource: payload.cutSources[host.file_slug], requestedSpace,
                    small: partsById.get(String(meta.fill)), sheet,
                }, alt.bias)
                if (candidate) {
                    const [bin_width, bin_height] = sheet
                    alignedClearance = await verifySourceClearance(parts, payload.cutSources,
                        [{ bin_width, bin_height, transforms: layoutTransforms(candidate, partsById) }],
                        requestedSpace, null)
                    if (alignedClearance) {
                        layout.placed_items = candidate.placed_items
                        // La vue finale peut lire l'une ou l'autre cote,
                        // directement sur l'alternative ou sur la solution.
                        for (const axis of ['strip_width', 'used_height']) {
                            if (alt[axis] != null) alt[axis] = candidate[axis]
                            if (alt.solution[axis] != null) alt.solution[axis] = candidate[axis]
                        }
                    }
                }
            }
            // La redistribution finale conserve les autres tôles, déjà en
            // coordonnées réelles. Ne plus déplacer de poses entre tôles.
            if (!alt.tailRepacked && !selfContained && !alt.structural && finishKept !== 'spp' && !shapedJob
                && ((payload?.problem || 'spp') !== 'spp' || layouts.length >= 2)) {
                fillResidualBands(parts, layouts, space, payload, postPass)
                // A13 (audit 2026-09-03) : le pass résidiel déplace des
                // libres entre tôles — un trou resté vide sur une tôle sans
                // libre peut devenir remplissable. Deuxième hole-fill,
                // scopé tôle (piège #52). Miroir main.py.
                if (holesGateOpen(payload, parts)) {
                    const diag2 = {}
                    postPass.holeFillRecovered += applyHoleFill(parts, layouts, space, diag2, null, maxFillPinnedIds(payload)) || 0
                    if (diag2.holeFillRollback) {
                        postPass.holeFillRollback = [
                            ...(postPass.holeFillRollback || []),
                            ...diag2.holeFillRollback,
                        ]
                    }
                }
            }
            // Après dépliage et finition, contrôler les angles absolus des
            // poses réellement livrées avant le premier aperçu ou export.
            if (layouts.some(layout => layout.placed_items?.some(pi => {
                const angles = partsById.get(String(pi.item_id))?.rotations
                return angles?.length && !rotationAllowed(angles, pi.transformation?.rotation ?? 0)
            }))) {
                out.push({ invalidRotation: true })
                continue
            }
            // L'ordre LIVRÉ, après TOUTES les passes et avant tout ce qui se
            // livre : le stock d'abord, tri stable, en place.
            if (isNew) sortStockFirst(layouts, isNew)
            // Distance au bord : LE point de retour au repère réel, une fois,
            // pour TOUTE alternative (moteur, grille structurelle, grille BPP),
            // après TOUTES les passes (elles travaillent dans le repère moteur)
            // et avant tout ce qui se livre (containers, SVG, rapport, DXF, CSV,
            // .job, frame finale). d = 0 : rien.
            if (edgeD) layoutsToRealFrame(layouts, edgeD, movedPoses)
            const containers = []
            const sheets = []
            // Rapport PDF : identifiant de fichier (`file_slug`) de chaque forme du
            // SVG de la tôle, dans l'ordre des formes. Reste dans le navigateur.
            const svgSlugs = []
            // Indice de pose (dans `transforms`) de chaque forme : les formes d'un bloc
            // partagent la pose de leur item, le rapport compte une pièce par POSE.
            const svgPoses = []
            // Tôle importée : forme (contour + zones) de chaque layout, pour le
            // rapport seulement. null = job rectangulaire, chemin inchangé.
            const reportShapes = reportSheetShapes(payload, layouts)
            for (const layout of layouts) {
                const containerId = layout.container_id ?? 0
                // La VRAIE tôle (identique à sheetDims sans distance au bord).
                const [binWidth, binHeight] = realSheetDims(payload, containerId)
                const transforms = layoutTransforms(layout, partsById)
                containers.push({
                    bin_width: binWidth,
                    bin_height: binHeight,
                    // Tôle importée seulement : le FORMAT de la tôle (index dans
                    // instance.bins), pour que le DXF livré retrouve SON contour
                    // et ses zones (`binShapeForDxf`). Jamais un anneau ici ;
                    // absent d'un format rectangle et d'un job sans tôle importée
                    // (container inchangé).
                    ...(reportShapes?.[sheets.length]?.shape ? { container_id: containerId } : {}),
                    transforms,
                    // J4 : nichage de la tôle, ALIGNÉ index par index sur
                    // `transforms` (donc sur `layout.placed_items`). Champ
                    // ADDITIF (règle #19b) : personne n'est obligé de le lire,
                    // et le rapport wasm ignore les clés qu'il ne connaît pas
                    // (piège #11 — `transforms` lui passe déjà file_slug,
                    // handles et color). Lu APRÈS tous les post-pass : c'est
                    // l'état LIVRÉ qui décide de l'ordre de coupe du `.job`,
                    // pas l'intention d'une passe.
                    nestedIn: nestedInForLayout(layout, partsById),
                })
                // E4-a : le SVG coloré reçoit les transforms ÉTENDUS par
                // pièce (pseudo-ids `${id}#${k}`, même pose) — le dessin
                // réel, pas l'enveloppe. `containers.transforms` (DXF,
                // gardes, nestedIn) reste AU NIVEAU ITEM : handles-union,
                // une pose par bloc (§8.1.2).
                const svgTransforms = _blockExpandedTransforms(transforms, partsById)
                // Un identifiant manquant rend toute la liste de la tôle inutilisable (null).
                svgSlugs.push(svgTransforms.every((tr) => tr.file_slug) ? svgTransforms.map((tr) => String(tr.file_slug)) : null)
                const poseOfShape = []
                transforms.forEach((tr, k) => {
                    const n = partsById.get(String(tr.item_id))?.blockParts?.length || 0
                    for (let j = 0; j < Math.max(1, n); j++) poseOfShape.push(k)
                })
                svgPoses.push(poseOfShape.length === svgTransforms.length ? poseOfShape : null)
                const svg = await geoExportSvgSheet({
                    transforms: svgTransforms,
                    items: svgItems,
                    bin_width: binWidth,
                    bin_height: binHeight,
                })
                // Tôle importée : le contour vrai et les zones interdites
                // remplacent le rectangle (aperçu couleur, gardé avec le
                // résultat dans le navigateur). Forme absente/illisible ou
                // format rectangulaire : le SVG reste celui du bundle, octet
                // pour octet.
                // L'empreinte (ids de hachure uniques d'un résultat à l'autre)
                // n'est calculée que s'il y a une forme à dessiner.
                const sheetShape = reportShapes?.[sheets.length]?.shape || null
                const drawn = typeof svg === 'string'
                    ? withSheetShapeSvg(svg, sheetShape, binWidth, binHeight, sheets.length, sheetShape ? shortHash(svg) : '')
                    : null
                sheets.push(drawn)
            }
            // Le rapport mesure les contours simplifiés posés à l'espacement
            // INTERNE ; on le lui donne tel quel (wasm inchangé), puis on
            // retranche la marge : l'écart annoncé est une borne sur les
            // vraies courbes, jugée contre le DEMANDÉ.
            // La forme voyage dans une COPIE des containers (calcul wasm local) :
            // `containers`, qui part au DXF et au résultat, ne porte jamais un anneau.
            const reportContainers = reportShapes
                ? containers.map((c, i) => {
                    if (reportShapes[i]?.shape) return { ...c, shape: reportShapes[i].shape }
                    // Forme introuvable (piège 60) : un contour VIDE met la tôle sur
                    // le chemin « illisible » du rapport (chute null, dans la tôle
                    // null, non vérifié) au lieu d'une chute rectangle et d'une
                    // densité de boîte présentées comme mesurées.
                    if (reportShapes[i]?.unresolved) return { ...c, shape: { outer: [], inner: [] } }
                    return c
                })
                : containers
            let report0 = await geoComputeReport({
                items: reportItems,
                containers: reportContainers,
                space,
                // Distance au bord réglée seulement (spec d'avant sinon) : le
                // rapport juge le bord à part (edgeGapMm/edgeOk) et tolère le
                // dépassement permis dans « dans la tôle ».
                ...reportEdge,
            })
            // Défauts dessinés : second calcul sur les formes du MOTEUR, fusionné
            // sur `verify` seulement (avant applySpacingMargin, qui ne passe qu'une fois).
            if (reportShapes?.some((s) => s?.engineShape)) {
                let engineReport = null
                try {
                    engineReport = await geoComputeReport({
                        items: reportItems,
                        containers: reportContainers.map((c, i) => (reportShapes[i]?.engineShape
                            ? { ...c, shape: reportShapes[i].engineShape }
                            : c)),
                        space,
                        ...reportEdge,
                    })
                } catch {
                    engineReport = null
                }
                report0 = mergeShapeVerify(report0, engineReport)
            }
            const report = markUnresolvedShapes(report0, reportShapes)
            applySpacingMargin(report, space - requestedSpace, requestedSpace, requestedEdge)
            if (alignedClearance && report?.verify) {
                report.verify.smallestGapMm = alignedClearance.smallestGapMm
                report.verify.spacingOk = true
            }
            const requiresSourceCheck = selfContained && alt.rawClearance
            // A global simplification allowance can understate the actual
            // gap. Recheck the same poses on the imported rings, retaining
            // the flattening allowance. Never override an independent defect.
            const v = report?.verify
            const recheckGap = !alt.structural && payload.cutSources && !shapedJob
                && !payload.leadInReserve?.length && !payload.maxFill && requestedEdge === null
                && space > requestedSpace && requestedSpace > 0 && v?.spacingOk === false
                && v.insideSheet === true && v.overlapFree === true && !v.duplicatePoses
            if (requiresSourceCheck || recheckGap) {
                const raw = await verifySourceClearance(parts, payload.cutSources, reportContainers,
                    requestedSpace, requestedEdge)
                if (requiresSourceCheck && (!raw || !v)) {
                    out.push(null)
                    continue
                }
                if (raw && v) {
                    v.smallestGapMm = raw.smallestGapMm
                    v.spacingOk = true
                }
            }
            applyTrueAreasToReport(report, containers, partsById)
            // Origine de chaque tôle du rapport (champ ADDITIF, seulement avec une
            // tôle illimitée) : prise sur le stock, ou à prévoir.
            if (isNew && Array.isArray(report?.per_sheet)) {
                report.per_sheet.forEach((row, i) => {
                    if (row && layouts[i]) row.supply = isNew(layouts[i]) ? 'new' : 'stock'
                })
            }
            // Plafonnage holesFilled + holesOverflow (miroir verify_layout
            // d57cbea) : le bundle wasm compte sans plafond — un double-
            // remplissage passerait silencieusement (cas trou600).
            if (report && !report.error && report.verify) {
                const { filled, overflow } = holesFillCap(containers, partsById)
                report.verify.holesFilled = filled
                report.verify.holesOverflow = overflow
            }
            // Remplissage maximum : les comptes par fiche, lus sur les poses FINALES (après
            // expansion et passes des trous). Clé absente sans fiche cochée.
            const maxFillReport = payload?.maxFill
                ? maxFillCounts({
                    layouts,
                    parts,
                    maxFill: payload.maxFill,
                    fixedIncomplete: alt.maxFill?.fixedIncomplete === true,
                    topUp: alt.maxFill?.topUp?.status ?? null,
                })
                : null
            out.push({
                sheets,
                svgSlugs,
                svgPoses,
                containers,
                report: report && !report.error ? report : null,
                ...(maxFillReport ? { maxFill: maxFillReport } : {}),
                postPass,
                engineCounts,
                // GARDE ANTI-PERTE (lot J4-bis) : ce que la réduction avait
                // PROMIS de rattacher, et ce que l'expansion a réellement
                // rattaché. `finalizeLocal` écarte l'alternative quand les
                // deux diffèrent — une pièce retirée de l'instance et jamais
                // reposée n'est nulle part, et le job se terminerait
                // « réussi » à N − k.
                expansionPlanned,
                expansionAttached: expandedCount,
                // §17.2 : sous drapeau QA seulement — l'état MOTEUR et
                // l'état LIVRÉ des mêmes layouts, plus la géométrie brute
                // des pièces, pour que la mesure soit faite hors du
                // navigateur (shapely) sur les deux états.
                qaPrePostPass: qa?.dumpPrePostPass
                    ? {
                        parts: qaParts,
                        layoutsPre: qaLayoutsPre,
                        layoutsPost: layouts.map((l) => ({
                            container_id: l.container_id ?? 0,
                            placed_items: (l.placed_items || []).map((pi) => ({
                                item_id: pi.item_id,
                                transformation: {
                                    rotation: pi.transformation?.rotation ?? 0,
                                    translation: [
                                        pi.transformation?.translation?.[0] ?? 0,
                                        pi.transformation?.translation?.[1] ?? 0,
                                    ],
                                },
                            })),
                        })),
                        space,
                    }
                    : null,
            })
        }
        return out
    } catch (e) {
        console.error('[local] buildAlternativeArtifacts failed', e)
        return null
    }
}

/**
 * Alternatives à la forme SERVEUR (celle que ResultModal/SSE consomment) :
 * report = verify étalé + champs additifs (miroir de _finalize_alternative).
 * `iterations`/`vcores` : le navigateur est mono-walk (1 vcore).
 */
/**
 * usedSheetShare local — miroir exact de metrics.compute_used_sheet_share :
 * bbox couvrant toutes les pièces placées / aire tôle (plus petit = mieux).
 * Sans lui, le modal retombe sur `density` dont l'échelle varie selon la
 * convention (pièces/bande moteur vs pièces/tôle) et l'alternative grille
 * (density null) affichait 0 % (constat user 2026-08-28 : « stats cassées »).
 */
function usedSheetShareOf(art, partsById) {
    if (!art?.containers?.length) return null
    let bboxArea = 0
    let sheetArea = 0
    for (const c of art.containers) {
        sheetArea += (c.bin_width || 0) * (c.bin_height || 0)
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (const t of c.transforms || []) {
            const coords = partsById.get(String(t.item_id))?.coords
            if (!coords?.length) continue
            const a = t.angle || 0
            const cos = Math.cos(a)
            const sin = Math.sin(a)
            for (const [px, py] of coords) {
                const rx = px * cos - py * sin + (t.x || 0)
                const ry = px * sin + py * cos + (t.y || 0)
                if (rx < minX) minX = rx
                if (ry < minY) minY = ry
                if (rx > maxX) maxX = rx
                if (ry > maxY) maxY = ry
            }
        }
        if (minX !== Infinity) bboxArea += (maxX - minX) * (maxY - minY)
    }
    return sheetArea > 0 ? Math.min(1, bboxArea / sheetArea) : null
}

/**
 * Trace « dernière tôle » du moteur (`alt.finish`) dans le repère RÉEL : le
 * moteur mesure ses fronts depuis le coin de SON conteneur, décalé de d à
 * distance au bord. Rend une COPIE (un second passage ne décale jamais deux
 * fois) ; d = 0 ou pas de trace : l'objet tel quel. Exact pour les rectangles,
 * seul cas où la finition tourne à d ≠ 0 (coupée pour une tôle importée).
 */
export function finishToReal(fin, d) {
    if (!d || !fin || typeof fin !== 'object') return fin ?? null
    const shift = (e) => {
        if (!e || typeof e !== 'object') return e
        const out = { ...e }
        for (const k of ['xMin', 'yMin', 'xMax', 'yMax']) {
            if (Number.isFinite(Number(e[k]))) out[k] = Number(e[k]) + d
        }
        return out
    }
    return { ...fin, before: shift(fin.before), after: shift(fin.after) }
}

/**
 * `sourceIndex` (facultatif, tableau rempli ici) : pour chaque alternative
 * rendue, son index dans `result.alternatives` (une alternative sans layout ou
 * sans artefact est sautée : les deux listes ne sont pas alignées d'office).
 */
export function toServerShapeAlternatives(result, payload, artifacts, sourceIndex = null) {
    const alternatives = result?.alternatives || []
    const parts = payload?.parts || []
    const partsById = new Map(parts.map((p) => [String(p.id), p]))
    const edgeD = edgeShiftOf(payload)
    const out = []
    for (let i = 0; i < alternatives.length; i++) {
        const alt = alternatives[i]
        const art = artifacts?.[i]
        const layouts = normalizeLayouts(alt.solution)
        if (!layouts.length || !art || art.invalidRotation) continue
        if (Array.isArray(sourceIndex)) sourceIndex.push(i)
        const reportBundle = art.report || {}
        const perSheet = reportBundle.per_sheet || []
        const totals = reportBundle.totals || null
        const verify = reportBundle.verify || {}
        // Offcut global = le meilleur rectangle libre des tôles (le serveur
        // calcule sur tous les containers ; par tôle ici, sémantique
        // « au moins » identique — jamais surestimé).
        let bestOffcut = null
        for (const s of perSheet) {
            if (s.offcut && (!bestOffcut || (s.offcut.areaMm2 ?? 0) > (bestOffcut.areaMm2 ?? 0))) {
                bestOffcut = s.offcut
            }
        }
        out.push({
            seed: alt.seed ?? null,
            // Alternative structurelle (grille canonique) : sa propre classe
            // d'affichage — miroir de _strategy_for côté serveur.
            strategy: alt.structural ? 'grid' : (alt.bias || 'balanced'),
            // AA1 (vérif L1 2026-09-05) : densité mesurée matière / Σ tôles
            // (totals), même définition que la grille — repli sur la valeur
            // moteur si le rapport n'a pas de totals.
            density: totals?.densityPct != null
                ? totals.densityPct / 100
                : (alt.solution?.density ?? alt.density ?? null),
            usedSheetShare: usedSheetShareOf(art, partsById),
            offcut: bestOffcut
                ? { width: bestOffcut.widthMm, height: bestOffcut.heightMm, area: bestOffcut.areaMm2 }
                : null,
            cost: alt.cost ?? alt.solution?.cost ?? null,
            layoutCount: layouts.length,
            // Plan « dernière tôle » : trace de la finition de la tôle
            // partielle (champ ADDITIF, miroir main.py) ; fronts dans le repère
            // RÉEL à distance au bord (copie), l'objet du moteur sinon.
            finish: edgeD ? finishToReal(alt.finish, edgeD) : (alt.finish ?? null),
            // §17.2 : présent UNIQUEMENT sous le drapeau QA du harnais.
            qaPrePostPass: art.qaPrePostPass ?? null,
            svgs: art.sheets || [],
            // Rapport PDF : `file_slug` de chaque forme de chaque aperçu (même ordre
            // que les formes). Champ ADDITIF, retiré hors job construit dans le
            // navigateur (`dropPositionsUnlessBrowserBuilt`).
            ...(Array.isArray(art.svgSlugs) ? { svgSlugs: art.svgSlugs } : {}),
            ...(Array.isArray(art.svgPoses) ? { svgPoses: art.svgPoses } : {}),
            report: {
                ...verify,
                // Y3 (vérif tour 5) : unplaced explicite en solution
                // partielle (miroir main.py) — demandé moins posé moteur.
                unplaced: (() => {
                    // Remplissage maximum : seules les pièces fixes peuvent manquer (une
                    // fiche cochée se pose autant qu'elle tient, jamais « demandée »).
                    if (art.maxFill) return art.maxFill.unplaced
                    const requested = parts.reduce(
                        (n, p2) => n + (Number(p2.count) || 0), 0)
                    const placedEngine = layouts.reduce(
                        (n, l) => n + (l.placed_items?.length || 0), 0)
                    return Math.max(0, requested - placedEngine)
                })(),
                // Remplissage maximum : lots, pièces en plus, pièces fixes (additif, absent
                // d'un job sans fiche cochée).
                ...(art.maxFill ? { maxFill: art.maxFill } : {}),
                // A5 : observabilité des post-pass (additif — miroir du
                // champ report.postPass serveur).
                postPass: art.postPass ?? null,
                partsAreaMm2: totals?.partsAreaMm2 ?? null,
                sheetAreaMm2: totals?.sheetAreaMm2 ?? null,
                // E4-a : compteur blocs/pièces pour la ligne
                // « N blocs (M pièces) » — ADDITIF, absent des jobs sans
                // bloc (payload d'avant E4-a inchangé).
                ...(() => {
                    if (!parts.some((p) => p.block)) return {}
                    let placedBlocks = 0
                    let pieces = 0
                    for (const l of layouts) {
                        for (const pi of l.placed_items || []) {
                            const p = partsById.get(String(pi.item_id))
                            if (!p?.block) continue
                            placedBlocks += 1
                            pieces += p.blockParts?.length || p.block.parts || 0
                        }
                    }
                    return { blocks: { placed: placedBlocks, pieces } }
                })(),
                iterations: alt.evaluations ?? alt.iterations ?? null,
                vcores: 1,
                sheets: perSheet,
                totals,
                offcut: bestOffcut,
            },
        })
    }
    return out
}

/** Forme (contour + zones interdites, mm) à tracer dans le DXF d'une tôle :
 * celle du FORMAT `container.container_id`, seulement si ce format est une
 * tôle importée (`shapedSheets`). `null` sinon (format rectangle, container
 * sans format, forme illisible) : le DXF garde alors son rectangle d'avant. */
export function binShapeForDxf(payload, container) {
    const id = container?.container_id
    if (!Number.isInteger(id)) return null
    const shaped = payload?.shapedSheets
    const bins = payload?.instance?.bins
    if (!Array.isArray(shaped) || !shaped.length || !Array.isArray(bins)) return null
    const bin = bins[id]
    if (!bin || !shaped.some((s) => s.id === bin.id)) return null
    // Défauts dessinés : le DXF livré porte la forme COUPÉE. Illisible, on ne
    // retombe NI sur le rectangle NI sur la forme du moteur (une tôle non coupée
    // livrée en silence) : on lève, `buildSheetDxf` renvoie alors « pas de DXF »
    // (le rapport et l'aperçu survivent, le manque se voit).
    const entry = shaped.find((s) => s.id === bin.id)
    if (entry && entry.shape !== undefined) {
        const d = entry.shape
        const finite = (r) => Array.isArray(r) && r.length >= 4
            && r.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        if (!finite(d?.outer) || !Array.isArray(d.inner) || !d.inner.every(finite)) {
            throw new Error('sheet_shape_missing')
        }
        return { outer: d.outer, inner: d.inner }
    }
    // Repère réel (distance au bord : contour d'origine, jamais le décalé).
    const data = _realBinRings(payload, id, bin)
    if (!Array.isArray(data?.outer) || data.outer.length < 4) return null
    return { outer: data.outer, inner: data.inner }
}

/** Clé `bin_shape` du spec wasm (ou rien). Les anneaux partent en CHAÎNES
 * (`String(x)` = représentation la plus courte) : le lecteur de nombres JSON du
 * wasm peut se tromper d'un ULP, la lecture d'une chaîne est exacte — le DXF
 * porte les anneaux du payload, au bit près (ceux du moteur aussi, sauf tôle
 * concave ou à défauts : sheetHull.js, `deliver`). */
function binShapeSpec(shape) {
    if (!shape) return {}
    // Une coordonnée non finie ferait jeter le lecteur du wasm, et le fichier
    // de la tôle disparaîtrait sans un mot : pas de forme, le rectangle reste.
    const finite = (r) => Array.isArray(r)
        && r.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    if (!finite(shape.outer) || !shape.inner.every(finite)) return {}
    const ring = (r) => r.map((p) => [String(p[0]), String(p[1])])
    return { bin_shape: { outer: ring(shape.outer), inner: shape.inner.map(ring) } }
}

/**
 * DXF COMBINÉ d'une tôle — jumeau de build_part (core/main.py) : UN fichier
 * par tôle (container), toutes sources confondues, entités copiées PAR
 * HANDLE depuis chaque source. `sources` : { file_slug: Uint8Array } (bytes
 * validDxf, toujours mm — piège #31). Renvoie { fileName, content } ou null
 * si aucune source disponible (l'aperçu/rapport survivent à un DXF manqué).
 *
 * Nommage serveur : `{slug}_part_{container_id}.dxf`, container_id = index
 * 1-based du layout (parse_result_containers).
 */
export async function buildSheetDxf(jobSlug, layoutIndex, container, payload, sources) {
    // Cadre du DXF livré : espacement DEMANDÉ.
    const space = Number(payload?.requestedSpace
        ?? payload?.engineConfig?.min_item_separation) || 0
    const outputUnit = payload?.outputUnit || 'mm'
    const addOutShape = Boolean(payload?.addOutShape)

    const transforms = container?.transforms || []
    if (!transforms.length || transforms.some(t => !t.file_slug || !t.handles?.length)) return null
    const slugs = [...new Set(transforms.map(t => t.file_slug))]
    if (slugs.some(slug => !sources?.[slug]?.byteLength)) return null
    const selected = payload?.cutSources
    if (selected && slugs.some(slug => !Object.hasOwn(selected, slug))) return null

    try {
        const exported = await geoExportDxfSheet(slugs, slugs.map((s) => sources[s]), {
            transforms,
            ...(selected ? { cut_sources: Object.fromEntries(slugs.map(slug => [slug, selected[slug]])) } : {}),
            space,
            add_out_shape: addOutShape,
            bin_width: container.bin_width,
            bin_height: container.bin_height,
            output_unit: outputUnit,
            // Tôle importée (décision du propriétaire, 20/11) : le vrai contour
            // remplace TOUJOURS le rectangle, les zones interdites ont leur
            // calque, option cochée ou non ; le cadre autour des pièces n'est
            // alors jamais tracé (le wasm le saute). Le DXF d'un job sans tôle
            // importée ne reçoit AUCUNE clé de plus.
            ...binShapeSpec(binShapeForDxf(payload, container)),
        })
        const dxf = typeof exported === 'string' ? exported : exported?.content
        if (typeof dxf !== 'string' || !dxf.length) return null
        const drawing = payload?.layerPlans
            ? await attachDxfMarks(dxf, transforms, payload.layerPlans, outputUnit)
            : { content: dxf }
        return {
            fileName: `${jobSlug}_part_${layoutIndex}.dxf`,
            ...drawing,
            ...(exported.counts ? { cutCounts: exported.counts } : {}),
        }
    } catch {
        return null
    }
}
