/**
 * J-090 (import 100 % navigateur) : construction côté client du payload
 * moteur — port EXACT de ce que le worker Python assemble pour un job local
 * (workers/nesting/core/main.py `nesting_process`, branche
 * `computeLocation == "local"` + core/nesting_input_builder.py). Pour un
 * projet « local », RIEN ne transite par le serveur : géométrie lue depuis
 * IndexedDB (localFilesStore), instance assemblée ici, solve wasm dans le
 * navigateur (localJobPrivate/localCompute).
 *
 * Références Python portées (vérité = le Python, verrous =
 * app/tests/localPayloadBuilder.test.js contre fixtures générées par le
 * pipeline Python) :
 *   a) input_items : ids séquentiels 0..n-1 (fichier × pièce), rotations
 *      [0,90,180,270] par défaut, réduction sans perte à contact sans marge,
 *      sinon simplification Douglas-Peucker 0.05 mm
 *      (SIMPLIFY_MM) des anneaux AVANT tout — garde validité : anneau
 *      simplifié auto-intersectant ou < 3 points ⇒ anneau d'origine
 *      conservé (miroir du preserve_topology shapely de _simplify_part).
 *   b) couleurs : part.color sinon fallback déterministe
 *      sha1(`${slug}:${index}`)[0] % 24 sur PART_PALETTE — même palette que
 *      server/utils/colors.js et worker_common/colors.py (sync manuelle :
 *      le module serveur importe node:crypto, inimportable navigateur).
 *   c) feasibility pre-check : bbox du polygone tourné (anti-horaire, y-up,
 *      origine (0,0)) pour chaque rotation permise × chaque tôle ; message
 *      d'erreur au format EXACT de main.py.
 *   d) trous/canaux : hasHoles = fillHoles && channelsUsable(space) &&
 *      au moins un item à trous (piège #2 : au-delà de ~2.4 mm le canal est
 *      scellé par l'inflation — les trous restent fermés, job vivant).
 *      channel_width_for_space / channels_usable : miroirs de
 *      core/holed_polygons.py. L'ouverture elle-même est déléguée au wasm.
 *   e) SPP vs BPP + garde #2b (strip initial déflaté vide).
 *   f) pré-passe meta J-085/J-089 : 1 hôte + 1 filler, capacité pinwheel
 *      VALIDÉE, hôte résolu trous FERMÉS, ids réindexés 0..n-1 (piège #3b),
 *      meta = { host, fill, slots, ringRotations, idMap }.
 *   g) engineConfig : miroir de build_engine_config, profil navigateur
 *      mono-walk (n_workers = separator_workers = 1, piège #14c).
 *   h) seed : sha256 du JSON canonique → 63 bits, en STRING (63 bits > 2^53,
 *      un number JS perdrait des bits — et BSON Int64 côté serveur,
 *      piège #16).
 *   i) parts du payload : coords/holes SIMPLIFIÉS (jamais les anneaux à
 *      canal — miroir de payload_parts).
 *
 * Dépendances injectées (JAMAIS d'import de geometryClient ici — le câblage
 * prod est dans le composable appelant, les tests injectent des stubs) :
 *   - openHoles(coords, holes, spaceMm) → { ring, channels_opened } :
 *     ouverture des trous par canal capillaire (wasm ; la largeur de canal
 *     est calculée côté wasm via channel_width_for_space — on passe
 *     l'ESPACEMENT). Le builder n'utilise que `.ring`.
 *   - pinwheelCapacity(holeRing, fillerCoords, spaceMm, allowedRots|null)
 *     → { rotations: [...] } : rotations du pinwheel validées avec la
 *     sémantique exacte du moteur (trou érodé de `space`, piège #3).
 *
 * Divergences CONNUES et assumées vs le chemin Python (le flux J-090 est
 * construit ET résolu dans le navigateur — la parité cross-impl n'est
 * requise que sur les fixtures de verrouillage) :
 *   - Douglas-Peucker maison sans preserve_topology : la garde validité
 *     (auto-intersection, < 3 points, aire nulle) remplace la garantie
 *     shapely ; identique sur les fixtures, sinon repli sur l'anneau
 *     d'origine (dégradation sûre, jamais d'anneau cassé).
 *   - JSON canonique : JSON.stringify à clés triées récursivement, sans
 *     espaces. JS ne distingue pas int/float — un float intégral Python
 *     (strip_height 1000.0) s'écrit « 1000 » ici : le seed diffère alors du
 *     seed que le worker Python aurait calculé pour la même géométrie, mais
 *     il est DÉTERMINISTE dans le flux navigateur (le seul qui compte ici).
 *     float64 → string est spécifié ECMA (shortest round-trip) : stable
 *     cross-navigateurs. Non-ASCII échappé en \uXXXX (ensure_ascii Python).
 *   - isSpp exige totalArea > 0 (brief) là où Python exige sheetArea > 0 —
 *     ne diffère que sur l'entrée dégénérée « zéro géométrie ».
 *   - messages d'erreur : `:.0f`/`:.1f`/`round()` Python = arrondi
 *     half-even — porté tel quel ; un espacement entier s'imprime « 2.0 »
 *     (Python le lit toujours en float depuis Mongo).
 */

// Import STATIQUE, et il faut dire pourquoi dans un fichier qui n'en a aucun
// autre. La regle de l'en-tete (« JAMAIS d'import de geometryClient ici »)
// vise les dependances LOURDES et injectables — le wasm. `sheetcamReserve`
// est de la geometrie pure, sans aucune dependance, des deux cotes.
//
// ET L'ALIAS `~~/shared/…` EST OBLIGATOIRE, un chemin relatif ne marche pas
// (piege AGENTS #29c). Un module de `app/composables/` atteint par un import
// dynamique devient son propre chunk ; le bundle serveur reecrit alors ses
// imports relatifs depuis l'emplacement du CHUNK et non de la source, si bien
// que `../../shared/sheetcamReserve.js` devient `../../../../../shared/…` et
// ne resout plus. Mesure : le build de l'IMAGE le refuse (« RollupError:
// Could not resolve »), celui du poste ne le voyait pas — c'est exactement
// pourquoi la maison exige des images a HEAD avant tout banc.

import { partWithReserve } from '~~/shared/sheetcamReserve.js'
// Tôle importée d'un DXF : géométrie pure (aucune dépendance), même règle
// d'alias que ci-dessus.
import { engineBinShape, perimeterSplitOf } from '~~/app/utils/sheetShape.js'
import { partMayFitSheet } from '~~/app/utils/partFit.js'
import { certifyTemplateContours, TEMPLATE_EXTRA_SPACE_MM } from '~~/app/utils/templateContours.js'
import { circleCoversRing, entityIndexOf } from '~~/app/utils/dxfEntities.js'
import { EDGE_FIT_SLACK_MM } from '~~/app/utils/partSheetFit.js'
import { diagnosticPoints, placementDiagnostic } from '~~/app/utils/placementDiagnostic.js'
// Distance au bord : règle partagée (lecture, décalage moteur d = e − s).
import { edgeShiftMm } from '~~/app/utils/spacingParams.js'
// Remplissage maximum : proportion valable, borne d'aire (modules purs).
import { isValidRatio } from '~~/app/utils/maxFill.js'
import { maxFillAreaBound, netInflatedArea } from '~~/app/utils/maxFillBound.js'
import { MAX_RELAXATION_DISKS } from './diskRelaxation.js'
import { REPACK_MAX_PARTS } from './sheetRepack.js'
// Patience du plateau : fichier sans dépendance, lu aussi par les sous-calculs
// du remplissage maximum. Réexportée ici (les tests et les appelants d'avant).
import { adaptivePlateauPatienceSec } from '~~/app/utils/plateauPatience.js'
export { adaptivePlateauPatienceSec }
// Tôles à quantité illimitée : quantité effective, stock d'abord (règle partagée).
import { isUnlimitedSheet, stockPriorityBins, unlimitedQuantity } from '~~/app/utils/sheetStock.js'

/**
 * Centre de la boîte englobante du DESSIN COMPLET d'un fichier importé.
 *
 * C'est l'origine des points de départ du `.job` (bloc binaire, lot J4-bis-2)
 * ET celle de la pose (`XPos, YPos`, règle 3) : la même, mesurée une seule
 * fois. Sur la géométrie BRUTE — la simplification Douglas-Peucker ne déplace
 * pas la boîte de plus de 0,05 mm, mais le dessin dont parle SheetCam est le
 * dessin, pas notre version simplifiée.
 */
function fileBoxCentre(file) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const part of file.parts || []) {
        for (const ring of [part.coordinates ?? part.coords ?? [], ...(part.holes || [])]) {
            for (const p of ring || []) {
                const x = Number(p[0])
                const y = Number(p[1])
                if (!Number.isFinite(x) || !Number.isFinite(y)) continue
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
            }
        }
    }
    if (!Number.isFinite(minX)) return [0, 0]
    return [(minX + maxX) / 2, (minY + maxY) / 2]
}

// ---------------------------------------------------------------------------
// Constantes (miroirs Python)
// ---------------------------------------------------------------------------

// SIMPLIFY_MM (core/main.py) : Douglas-Peucker avant envoi au moteur — les
// DXF exportés sont reconstruits depuis les entités D'ORIGINE, la fidélité
// de coupe est intouchée.
export const SIMPLIFY_MM = 0.05
// SPP_MAX_AREA_RATIO (core/main.py) : SPP seulement si l'aire des pièces
// tient plausiblement sur une tôle.
export const SPP_MAX_AREA_RATIO = 0.80
export const N_ALTERNATIVES_DEFAULT = 3
// Profil navigateur (J-083) si l'appelant ne fournit rien.
export const DEFAULT_TIME_BUDGET_SEC = 13
// PINWHEEL (core/holefill.py) : les 4 rotations du remplissage de trous.
export const PINWHEEL = [0, 90, 180, 270]

// Canaux capillaires (core/holed_polygons.py) — formules portées, voir (d).
export const CHANNEL_WIDTH = 0.01
export const CHANNEL_SEPARATION_MARGIN = 0.1
export const CHANNEL_MAX_WIDTH = 2.5

// 24 couleurs — DOIT rester en sync avec server/utils/colors.js et
// workers/common/worker_common/colors.py (le fallback doit donner la MÊME
// couleur pour un (slug, index) donné en Python, Node et navigateur).
export const PART_PALETTE = [
    '#2563EB', '#DC2626', '#059669', '#D97706', '#7C3AED', '#DB2777',
    '#0D9488', '#EA580C', '#4F46E5', '#65A30D', '#0891B2', '#BE185D',
    '#16A34A', '#9333EA', '#0284C7', '#C026D3', '#CA8A04', '#E11D48',
    '#0F766E', '#9F1239', '#3F6212', '#1D4ED8', '#B45309', '#6D28D9',
]

// ---------------------------------------------------------------------------
// Géométrie de base
// ---------------------------------------------------------------------------

const isClosedRing = (ring) =>
    ring.length > 1
    && ring[0][0] === ring[ring.length - 1][0]
    && ring[0][1] === ring[ring.length - 1][1]

/** Aire absolue d'un anneau (shoelace) — égale à l'aire shapely pour des
 * anneaux simples (gère anneau fermé ou non). */
export function ringAreaAbs(ring) {
    let acc = 0
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i]
        const q = ring[(i + 1) % ring.length]
        acc += p[0] * q[1] - q[0] * p[1]
    }
    return Math.abs(acc) / 2
}

/** Aire pièce = |outer| − Σ|trous| (Polygon(coords, holes).area côté Python). */
export function partArea(coords, holes) {
    let area = ringAreaAbs(coords)
    for (const h of holes || []) area -= ringAreaAbs(h)
    return area
}

/** E4-a (§8.1) : enveloppe convexe d'un nuage de points (chaîne monotone
 * d'Andrew). Anneau FERMÉ, anti-horaire, sommets stricts (colinéaires
 * exclus), démarrant au sommet lexico-minimal (x puis y) — la même
 * normalisation que le miroir Python (shapely convex_hull réorienté),
 * parité verrouillée à 1e-6. Moins de 3 points distincts : anneau vide. */
export function convexHullRing(points) {
    const pts = [...points]
    if (pts.length < 3) return []
    pts.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))
    const distinct = [pts[0]]
    for (let i = 1; i < pts.length; i++) {
        const last = distinct[distinct.length - 1]
        if (pts[i][0] !== last[0] || pts[i][1] !== last[1]) distinct.push(pts[i])
    }
    if (distinct.length < 3) return []
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    const lower = []
    for (const p of distinct) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
        lower.push(p)
    }
    const upper = []
    for (let i = distinct.length - 1; i >= 0; i--) {
        const p = distinct[i]
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
        upper.push(p)
    }
    lower.pop()
    upper.pop()
    const ring = lower.concat(upper)
    if (ring.length < 3) return []
    ring.push(ring[0])
    return ring
}

/** Bbox [w, h] d'un anneau. */
function ringBBoxSize(ring) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [x, y] of ring) {
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
    }
    return [maxX - minX, maxY - minY]
}

/** Q-1 (audit 2026-08-31 §Q-1) : faisabilité jagua d'une bbox (w, h) sur
 * une des tôles. jagua inflate l'item de space/2 ET déflate le conteneur de
 * space/2 (io/import.rs) → condition réelle w + 2·space ≤ sw (space = 0 :
 * w ≤ sw). L'ancienne garde `w + space` laissait passer 8×8 / tôle 10 /
 * space 2 → panique SPP « strip-width is running away ». Miroir exact :
 * workers/nesting/core/main.py::part_fits_any_sheet (piège #49). */
export function partFitsAnySheet(w, h, sheets, space) {
    for (const sheet of sheets) {
        if (w + 2 * space <= Number(sheet.width) + 1e-6
            && h + 2 * space <= Number(sheet.height) + 1e-6) {
            return true
        }
    }
    return false
}

/** Pièce (anneau + rotations permises) : tient-elle dans AU MOINS une tôle ?
 * Boîte tournée d'abord (le test historique, inchangé) ; pour une tôle
 * importée (`sheet.shaped.outer`) la pièce doit AUSSI pouvoir tenir dans
 * l'enveloppe de son contour (partMayFitSheet : faux seulement si c'est
 * prouvé impossible). Sans tôle importée : exactement l'ancien test. La page ne
 * l'appelle pas : elle n'a que la boîte des pièces, elle refuserait à tort.
 * @returns {{ fits: boolean, boxFits: boolean }} `boxFits` : la boîte seule
 *   passait déjà (un refus avec boxFits vrai vient donc de la forme). */
export function itemFitsSheets(coords, rotations, sheets, space) {
    const rots = rotations?.length ? rotations : [0]
    const boxes = rots.map((angle) => rotatedBBoxSize(coords, Number(angle) || 0))
    let boxFits = false
    for (const sheet of sheets) {
        if (!boxes.some(([w, h]) => partFitsAnySheet(w, h, [sheet], space))) continue
        boxFits = true
        if (!sheet.shaped || partMayFitSheet(coords, sheet.shaped.outer, space, rots)) {
            return { fits: true, boxFits }
        }
    }
    return { fits: false, boxFits }
}

/** Bbox [w, h] de l'anneau tourné de `angleDeg` (anti-horaire, y-up, autour
 * de (0,0) — miroir de shapely.affinity.rotate). */
function rotatedBBoxSize(ring, angleDeg) {
    if (!angleDeg) return ringBBoxSize(ring)
    const r = (angleDeg * Math.PI) / 180
    const c = Math.cos(r)
    const s = Math.sin(r)
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [x, y] of ring) {
        const rx = c * x - s * y
        const ry = s * x + c * y
        if (rx < minX) minX = rx
        if (ry < minY) minY = ry
        if (rx > maxX) maxX = rx
        if (ry > maxY) maxY = ry
    }
    return [maxX - minX, maxY - minY]
}

// ---------------------------------------------------------------------------
// Douglas-Peucker + garde validité (miroir de _simplify_part, SIMPLIFY_MM)
// ---------------------------------------------------------------------------

/** Distance point ↔ segment AU CARRÉ (bornée — GEOS DouglasPeuckerSimplifier
 * utilise pointToSegment, pas la distance à la droite porteuse). Comparée en
 * quadratique : + − × ÷ sont IEEE-exacts partout (Math.hypot/sqrt n'ont pas
 * d'arrondi spécifié ECMA) — décisions DP identiques sur tous les
 * navigateurs (esprit piège #14b : le seed doit être reproductible). */
function pointSegmentDistanceSq(p, a, b) {
    const abx = b[0] - a[0]
    const aby = b[1] - a[1]
    const l2 = abx * abx + aby * aby
    const dx = p[0] - a[0]
    const dy = p[1] - a[1]
    if (l2 === 0) return dx * dx + dy * dy
    let t = (dx * abx + dy * aby) / l2
    t = Math.max(0, Math.min(1, t))
    const ex = dx - t * abx
    const ey = dy - t * aby
    return ex * ex + ey * ey
}

/** DP itératif sur anneau OUVERT (sans le point de fermeture dupliqué) :
 * la séquence ancrée est [...open, open[0]] — l'arête de fermeture
 * participe. Renvoie l'anneau ouvert réduit (sous-ensemble, ordre conservé).
 * Distances comparées au carré (d² > tol² ⟺ d > tol). */
function douglasPeuckerRing(open, tol) {
    const seq = [...open, open[0]]
    const tol2 = tol * tol
    const keep = new Uint8Array(seq.length)
    keep[0] = 1
    keep[seq.length - 1] = 1
    const stack = [[0, seq.length - 1]]
    while (stack.length) {
        const [a, b] = stack.pop()
        if (b <= a + 1) continue
        let dmax = 0
        let idx = -1
        for (let i = a + 1; i < b; i++) {
            const d = pointSegmentDistanceSq(seq[i], seq[a], seq[b])
            if (d > dmax) {
                dmax = d
                idx = i
            }
        }
        if (dmax > tol2 && idx >= 0) {
            keep[idx] = 1
            stack.push([a, idx], [idx, b])
        }
    }
    const out = []
    for (let i = 0; i < seq.length - 1; i++) {
        if (keep[i]) out.push(seq[i])
    }
    return out
}

const orient = (a, b, c) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

const onSegment = (a, b, p) =>
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0])
    && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1])

/** Intersection segments (le contact compte — conservateur : le moindre
 * toucher non adjacent invalide l'anneau simplifié ⇒ repli sur l'original). */
function segmentsIntersect(a, b, c, d) {
    // Segments de longueur nulle (points dupliqués) : ne croisent rien.
    if ((a[0] === b[0] && a[1] === b[1]) || (c[0] === d[0] && c[1] === d[1])) return false
    const o1 = orient(a, b, c)
    const o2 = orient(a, b, d)
    const o3 = orient(c, d, a)
    const o4 = orient(c, d, b)
    if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true
    if (o1 === 0 && onSegment(a, b, c)) return true
    if (o2 === 0 && onSegment(a, b, d)) return true
    if (o3 === 0 && onSegment(c, d, a)) return true
    if (o4 === 0 && onSegment(c, d, b)) return true
    return false
}

/** Auto-intersection d'un anneau ouvert (O(n²), segments adjacents exclus —
 * n = anneau APRÈS réduction DP, ~5× plus court que la source). */
export function ringSelfIntersects(open) {
    const n = open.length
    for (let i = 0; i < n; i++) {
        const a = open[i]
        const b = open[(i + 1) % n]
        for (let j = i + 1; j < n; j++) {
            if (j === i + 1) continue // adjacent
            if (i === 0 && j === n - 1) continue // adjacents par la fermeture
            if (segmentsIntersect(a, b, open[j], open[(j + 1) % n])) return true
        }
    }
    return false
}

/**
 * Simplifie UN anneau (DP tolérance SIMPLIFY_MM). Garde-fou (miroir du
 * rôle de preserve_topology côté shapely) : anneau réduit à < 3 points,
 * aire nulle (miroir de `is_empty`) ou auto-intersectant ⇒ anneau
 * D'ORIGINE conservé (dégradation sûre). L'anneau retourné est fermé.
 */
/** Enveloppe convexe d'un anneau (fermée), ou null s'il est illisible. */
function ringHullOf(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return null
    const pts = ring.map((p) => [Number(p?.[0]), Number(p?.[1])])
    if (pts.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return null
    const hull = convexHullRing(pts)
    return hull.length >= 4 ? hull : null
}

export function simplifyRing(ring, tol = SIMPLIFY_MM) {
    const original = ring.map((p) => [...p])
    const open = isClosedRing(ring) ? ring.slice(0, -1) : ring.slice()
    if (open.length <= 3) return original
    const kept = douglasPeuckerRing(open, tol)
    if (kept.length < 3) return original
    if (ringAreaAbs(kept) === 0) return original
    if (ringSelfIntersects(kept)) return original
    return [...kept.map((p) => [...p]), [...kept[0]]]
}

// À contact sans marge, même une pointe sous 0,05 mm peut traverser la pièce
// voisine. Retirer en une passe les seuls sommets sûrement sur le segment.
// Pour une diagonale, deux coordonnées entières bornées par 2^25 donnent
// des produits exacts (au plus 2^52). Dans le doute, conserver le sommet.
function contactRing(ring) {
    const n = isClosedRing(ring) ? ring.length - 1 : ring.length
    if (n <= 3) return ring.map(p => [...p])
    const exact = v => Number.isInteger(v) && Math.abs(v) <= 2 ** 25
    const kept = [[...ring[0]]]
    for (let i = 1; i < n; i++) {
        const a = kept[kept.length - 1], p = ring[i], b = ring[(i + 1) % n]
        if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1])) continue
        if (onSegment(a, b, p) && (a[0] === b[0] || a[1] === b[1]
            || (orient(a, b, p) === 0 && a.every(exact) && b.every(exact) && p.every(exact)))) continue
        kept.push([...p])
    }
    if (kept.length < 3) return ring.map(p => [...p])
    kept.push([...kept[0]])
    return kept
}

/** Miroir de core/main.py `_simplify_part` : allège outer + trous. */
export function simplifyPart(coords, holes, tol = SIMPLIFY_MM) {
    if (tol <= 0) {
        return {
            coords: (coords || []).map((p) => [...p]),
            holes: (holes || []).map((h) => h.map((p) => [...p])),
        }
    }
    return {
        coords: simplifyRing(coords || [], tol),
        holes: (holes || []).map((h) => simplifyRing(h, tol)),
    }
}

// ---------------------------------------------------------------------------
// Marge d'espacement (l'espacement demandé est tenu sur les VRAIES courbes)
// ---------------------------------------------------------------------------

/** Marge maximale ajoutée à l'espacement demandé (mm). */
export const SPACING_MARGIN_CAP_MM = 0.12
/** Réserve d'aplatissement pour un anneau courbe (> 8 sommets), en mm. */
const FLATTEN_RESERVE_MM = 0.02

const pointSegDist = (p, a, b) => {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const l2 = dx * dx + dy * dy
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

/** Plus grande distance entre un sommet de l'anneau d'origine et l'anneau simplifié. */
function ringSimplificationGap(orig, simp) {
    if (orig === simp || orig.length === simp.length) return 0
    let gap = 0
    for (const p of orig) {
        let d = Infinity
        for (let i = 0; i < simp.length - 1; i++) d = Math.min(d, pointSegDist(p, simp[i], simp[i + 1]))
        if (d > gap) gap = d
    }
    return gap
}

// Écart et courbure d'une pièce, mesurés une seule fois (le pré-vol de la page
// et l'API rappellent computeSpacingMargin à chaque réglage).
const _partStats = new WeakMap()
function partSimplificationStats(part) {
    const cached = _partStats.get(part)
    if (cached) return cached
    const coords = part.coordinates ?? part.coords ?? []
    const holes = part.holes ?? []
    const simp = simplifyPart(coords, holes)
    const rings = [[coords, simp.coords], ...holes.map((h, i) => [h, simp.holes[i]])]
    let gapMax = 0
    let curved = false
    for (const [orig, s] of rings) {
        if ((isClosedRing(orig) ? orig.length - 1 : orig.length) > 8) curved = true
        const gap = ringSimplificationGap(orig, s)
        // Un sommet retiré hors de la ligne = courbe aplatie : réserve
        // d'aplatissement, même sous 8 sommets.
        if (gap > 1e-9) curved = true
        gapMax = Math.max(gapMax, gap)
    }
    const st = { gap: gapMax, curved, outer: simp.coords }
    _partStats.set(part, st)
    return st
}

// L'import arrondit les sommets à la grille de 1e-4 mm. Les poignées seules
// ne suffisent pas : une pièce peut porter aussi un trou rond ou un repère.
const CIRCLE_IMPORT_TOL_MM = 0.0001

/** Déficit du contour de collision par rapport au CIRCLE extérieur exporté. */
function outerCircleGap(part, outer, entities) {
    const orig = part.coordinates ?? part.coords ?? []
    if (orig.length < 3) return null
    const candidates = (part.handles || []).flatMap((h) => entities.get(String(h).toUpperCase()) || [])
    for (const e of candidates) {
        if (!circleCoversRing(e, orig, CIRCLE_IMPORT_TOL_MM)) continue

        // Le moteur lit ces coordonnées en f32. Rayon du plus grand disque
        // centré sur le CIRCLE contenu par les cordes simplifiées et arrondies.
        const rounded = outer.map(([x, y]) => [Math.fround(x), Math.fround(y)])
        let innerRadius = 0
        if (pointInRing(e.c, rounded)) {
            innerRadius = Infinity
            for (let i = 0; i < rounded.length; i++) {
                innerRadius = Math.min(innerRadius, pointSegDist(e.c, rounded[i], rounded[(i + 1) % rounded.length]))
            }
        }
        return { gap: Math.max(0, e.r - innerRadius), extent: Math.max(...e.c.map(Math.abs)) + e.r }
    }
    return null
}

function spacingMargins(files, requested, { entityIndex, placementExtent = 0 } = {}) {
    if (!(Number(requested) > 0) && !entityIndex) return { margin: 0, zeroMargin: 0 }
    let maxGap = 0
    let curved = false
    let circleGap = null
    let extent = placementExtent
    for (const file of files || []) {
        const entities = entityIndex?.(file.slug)
        for (const part of file.parts || []) {
            const st = partSimplificationStats(part)
            if (st.curved) curved = true
            maxGap = Math.max(maxGap, st.gap)
            const circle = entities && outerCircleGap(part, st.outer, entities)
            if (circle) {
                circleGap = Math.max(circleGap ?? 0, circle.gap)
                extent = Math.max(extent, circle.extent)
            }
        }
    }
    // Both sides of a converted arc can deviate from their sampled and
    // simplified rings. Retain the full reserve, including at zero kerf.
    const expanded = files.some(f => f.polylineArcs)
    if (expanded) {
        const zeroMargin = (Math.max(2 * maxGap + FLATTEN_RESERVE_MM, 2 * (circleGap ?? 0))
            + 0.003 + 8 * 2 ** -24 * extent) / 0.99
        return { margin: zeroMargin + Math.max(0, requested) * (1 / 0.99 - 1), zeroMargin }
    }
    const ordinary = Math.min(SPACING_MARGIN_CAP_MM, 2 * maxGap + (curved ? FLATTEN_RESERVE_MM : 0))
    if (circleGap === null) return { margin: requested > 0 ? ordinary : 0, zeroMargin: 0 }

    // L'offset f32 jugé bon par jagua tient au moins 99 % de space/2 − 0,001 mm
    // par côté (inflate_verdict). La réserve couvre aussi les arrondis du
    // recentrage et de la pose f32, à l'échelle de la pièce et de sa tôle.
    const numericSlack = 8 * 2 ** -24 * extent
    const requestedSpace = Math.max(0, Number(requested) || 0)
    const zeroMargin = (Math.max(ordinary, 2 * circleGap) + 0.002 + numericSlack) / 0.99
    return { margin: zeroMargin + requestedSpace * (1 / 0.99 - 1), zeroMargin }
}

/** Marge des courbes sur les polygones ; un CIRCLE DXF conserve son rayon exact
 * à l'export, donc son déficit mesuré s'applique aussi au contact (0 mm). */
export function computeSpacingMargin(files, requested, geometry) {
    return spacingMargins(files, requested, geometry).margin
}

function solidSourceCircle(item, file, entityIndex) {
    if (!file || file.sheetcam || file.parts?.length !== 1 || item.block || item.holes.length || item.handles?.length !== 1) return null
    const entities = entityIndex(file.slug)?.get(String(item.handles[0]).toUpperCase())
    const circle = entities?.[0]
    const ring = file.parts[0].coordinates ?? file.parts[0].coords
    return entities?.length === 1 && circleCoversRing(circle, ring, CIRCLE_IMPORT_TOL_MM) ? circle : null
}

/** Poses exactes à contact sur rectangles serrés, en f64 dans le repère DXF. */
function planTouchingCircles(files, inputItems, sheets, entityIndex, margin) {
    const active = inputItems.filter((item) => Number(item.count) > 0)
    const stock = sheets.filter((sheet) => sheet.count > 0)
    if (!active.length || !active.some((item) => !itemFitsSheets(item.coords, item.rotations, stock, margin).fits)) return null

    const fileBySlug = new Map((files || []).map((file) => [file.slug, file]))
    const circles = []
    let radius = null
    let remaining = 0
    for (const item of active) {
        const file = fileBySlug.get(item.file_slug)
        const count = Number(item.count)
        const circle = solidSourceCircle(item, file, entityIndex)
        if (!Number.isSafeInteger(count) || !circle) return null
        radius ??= circle.r
        if (circle.r !== radius) return null
        const rotation = Number(item.rotations?.[0] ?? 0)
        if (!Number.isFinite(rotation)) return null
        const angle = rotation * Math.PI / 180
        const [cx, cy] = circle.c
        const rotatedCentre = [Math.cos(angle) * cx - Math.sin(angle) * cy, Math.sin(angle) * cx + Math.cos(angle) * cy]
        circles.push({ itemId: item.id, count, rotation, rotatedCentre })
        remaining += count
    }
    if (remaining > MAX_FILL_TOTAL_CEILING) return null

    const diameter = 2 * radius
    const slots = (length) => {
        const ratio = length / diameter
        // À la cote exacte, le quotient peut être à un ULP sous l'entier.
        return Math.floor(ratio + 2 * Number.EPSILON * ratio)
    }
    const layouts = []
    let next = 0
    for (const [containerId, sheet] of stock.entries()) {
        const columns = slots(sheet.width)
        const rows = slots(sheet.height)
        const perSheet = columns * rows
        if (!perSheet) continue
        for (let bin = 0; bin < sheet.count && remaining; bin++) {
            const placed = []
            const take = Math.min(remaining, perSheet)
            for (let i = 0; i < take; i++) {
                const c = circles[next]
                const x = radius + (i % columns) * diameter
                const y = radius + Math.floor(i / columns) * diameter
                placed.push({
                    item_id: c.itemId,
                    transformation: { rotation: c.rotation, translation: [x - c.rotatedCentre[0], y - c.rotatedCentre[1]] },
                })
                if (--c.count === 0) next++
            }
            layouts.push({ container_id: containerId, placed_items: placed })
            remaining -= take
        }
    }
    return remaining ? null : layouts
}

/**
 * Espacement maximal qui tient, converti de l'INTERNE vers le DEMANDÉ pour
 * l'utilisateur : (interne − marge), arrondi au centième PAR DÉFAUT (jamais
 * au-dessus de ce qui tient). À 0 mm, la marge peut encore être positive
 * pour un cercle DXF ; le levier exige que le maximum interne la couvre.
 */
export function userMaxSpacing(internalMax, margin, zeroMargin = 0) {
    const internal = Number(internalMax)
    if (!Number.isFinite(internal) || internal <= 0) return { maxSpacingForFitMm: 0 }
    const requested = Math.max(0, Math.floor((internal - (Number(margin) || 0)) * 100 + 1e-9) / 100)
    return { maxSpacingForFitMm: requested, ...(requested === 0 && internal >= zeroMargin ? { maxSpacingZeroFits: true } : {}) }
}

// ---------------------------------------------------------------------------
// Canaux capillaires (miroir de core/holed_polygons.py)
// ---------------------------------------------------------------------------

/** Largeur de canal survivant à l'inflation min_item_separation de jagua
 * (±space/2 de chaque côté ⇒ le canal se referme de `space` : il doit être
 * strictement plus large, plafonné à CHANNEL_MAX_WIDTH). */
export function channelWidthForSpace(space) {
    const s = Number(space) || 0
    return Math.min(Math.max(CHANNEL_WIDTH, s + CHANNEL_SEPARATION_MARGIN), CHANNEL_MAX_WIDTH)
}

/** Les canaux survivent-ils à l'inflation ? Au-delà de ~2.4 mm
 * d'espacement, le plafond de largeur scelle le canal — et l'anneau écrasé
 * casse l'import moteur (piège #2) : les trous DOIVENT rester fermés. */
export function channelsUsable(space) {
    return channelWidthForSpace(space) > (Number(space) || 0)
}

// ---------------------------------------------------------------------------
// Couleurs (fallback déterministe — sync colors.py / server/utils/colors.js)
// ---------------------------------------------------------------------------

async function sha1FirstByte(text) {
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text))
    return new Uint8Array(digest)[0]
}

/** Fallback déterministe : sha1(`${slug}:${index}`), 1er octet % 24. */
export async function colorForPart(slug, index) {
    return PART_PALETTE[(await sha1FirstByte(`${slug}:${index}`)) % PART_PALETTE.length]
}

// ---------------------------------------------------------------------------
// JSON canonique + seed (miroir de deterministic_seed, convention JS)
// ---------------------------------------------------------------------------

/** Échappement chaîne identique à json.dumps(ensure_ascii=True) : non-ASCII
 * en \uXXXX (paires de surrogates pour l'astral), contrôles en courts. */
function jsonString(s) {
    let out = '"'
    for (const ch of String(s)) {
        const cp = ch.codePointAt(0)
        if (ch === '"') out += '\\"'
        else if (ch === '\\') out += '\\\\'
        else if (ch === '\n') out += '\\n'
        else if (ch === '\r') out += '\\r'
        else if (ch === '\t') out += '\\t'
        else if (ch === '\b') out += '\\b'
        else if (ch === '\f') out += '\\f'
        else if (cp < 0x20) out += `\\u${cp.toString(16).padStart(4, '0')}`
        else if (cp < 0x7f) out += ch
        else if (cp <= 0xffff) out += `\\u${cp.toString(16).padStart(4, '0')}`
        else {
            const v = cp - 0x10000
            out += `\\u${(0xd800 + (v >> 10)).toString(16)}\\u${(0xdc00 + (v & 0x3ff)).toString(16)}`
        }
    }
    return `${out}"`
}

/**
 * JSON canonique déterministe : clés triées récursivement, sans espaces —
 * convention JSON.stringify (les float64 → string sont spécifiés ECMA,
 * shortest round-trip : stable cross-navigateurs). undefined dans un objet
 * = clé omise (comme JSON.stringify) ; NaN/Infinity → null.
 */
export function canonicalJson(value) {
    if (value === null || value === undefined) return 'null'
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return 'null'
        return String(value)
    }
    if (typeof value === 'string') return jsonString(value)
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
    return `{${keys.map((k) => `${jsonString(k)}:${canonicalJson(value[k])}`).join(',')}}`
}

/**
 * Seed 63 bits déterministe : sha256 du JSON canonique, premiers 8 octets
 * big-endian & 0x7FFFFFFFFFFFFFFF — miroir de deterministic_seed. Renvoyé
 * en STRING (63 bits > 2^53 : un number JS perdrait des bits ; piège #16).
 */
export async function deterministicSeed(payload) {
    const digest = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(payload))),
    )
    let v = 0n
    for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(digest[i])
    return (v & 0x7fffffffffffffffn).toString()
}

// ---------------------------------------------------------------------------
// Formatage Python exact des messages d'erreur (round half-even)
// ---------------------------------------------------------------------------

/** Arrondi half-even de x·scale à l'entier (miroir du formatage Python :
 * `round()` et `:.Nf` arrondissent au pair sur la valeur binaire). */
function roundHalfEvenScaled(x, scale) {
    const y = x * scale
    const floor = Math.floor(y)
    const diff = y - floor
    if (diff > 0.5) return floor + 1
    if (diff < 0.5) return floor
    return floor % 2 === 0 ? floor : floor + 1
}

const pyFixed0 = (x) => String(roundHalfEvenScaled(x, 1))
const pyFixed1 = (x) => (roundHalfEvenScaled(x, 10) / 10).toFixed(1)
const pyRoundInt = (x) => String(roundHalfEvenScaled(x, 1))

/** str() Python d'un nombre lu en float depuis Mongo : un entier s'imprime
 * « 2.0 » ; 0 vient du `or 0` (int) et s'imprime « 0 ». */
const pyStrSpace = (v) => {
    if (v === 0) return '0'
    return Number.isInteger(v) ? `${v}.0` : String(v)
}

// Plateau adaptatif (miroir de adaptive_plateau_patience_sec, J-083) :
// voir app/utils/plateauPatience.js.

/** Plafond de la demande totale du moteur (MAX_TOTAL_PARTS du serveur). */
const MAX_FILL_TOTAL_CEILING = 10000

/** Refus du remplissage maximum : marqueur structuré (comme `__tooLarge`), pour
 * que localJobPrivate l'envoie à local-fail avec son propre code. */
function maxFillRefusal(code) {
    const err = new Error(code)
    err.__maxFill = { code }
    return err
}

// ---------------------------------------------------------------------------
// Instance jagua (miroir de nesting_input_builder.py)
// ---------------------------------------------------------------------------

function buildItem(id, demand, points, allowedOrientations) {
    return {
        id,
        demand,
        allowed_orientations: allowedOrientations,
        shape: { type: 'simple_polygon', data: points },
    }
}

function buildBin(binId, stock, width, height, shaped = null) {
    // Tôle importée : contour + zones interdites (anneaux fermés, boîte du
    // contour en (0,0)). `inner` n'existe que s'il y a au moins une zone.
    if (shaped) {
        return {
            id: binId,
            cost: 1,
            stock,
            shape: {
                type: 'polygon',
                data: shaped.inner.length
                    ? { outer: shaped.outer, inner: shaped.inner }
                    : { outer: shaped.outer },
            },
        }
    }
    return {
        id: binId,
        cost: 1,
        stock,
        shape: {
            type: 'polygon',
            data: { outer: [[0, 0], [width, 0], [width, height], [0, height], [0, 0]] },
        },
    }
}

/** Miroir de holefill.meta_slots : (slots par position d'hôte, reste). */
function metaSlots(inputItems, hostId, fillId, capacity) {
    const hostQty = inputItems.find((i) => i.id === hostId).count
    const fillQty = inputItems.find((i) => i.id === fillId).count
    const slots = []
    let remaining = fillQty
    for (let h = 0; h < hostQty; h++) {
        const k = Math.min(capacity, remaining)
        slots.push(k)
        remaining -= k
    }
    return { slots, remaining }
}

// ---------------------------------------------------------------------------
// Distance au bord (lot du 26/11/2026) — tôle MOTEUR décalée de d = e − s
// ---------------------------------------------------------------------------
//
// Le moteur ne connaît que l'espacement s, entre pièces ET au bord. Pour tenir
// les pièces à e du bord, on lui donne une tôle décalée de d = e − s (`edgeShiftMm`,
// la marge de courbes s'ajoute aux deux et s'annule dans d) :
//   - rectangle : (W − 2d) × (H − 2d) à l'origine ; bande : hauteur H − 2d,
//     largeur maximale W − 2d. Ces longueurs sont arrondies PAR DÉFAUT au
//     flottant 32 bits (le moteur les lit en f32) : jamais plus de place que la
//     vraie limite ;
//   - tôle importée : contour EXTÉRIEUR décalé de −d (vers l'extérieur si
//     d < 0, vers l'intérieur si d > 0, `deps.offsetRing`), zones et défauts NON
//     décalés (ils gardent l'espacement), puis tous les anneaux translatés de
//     (−d, −d). Vers l'extérieur, les creux que le décalage referme en laissant
//     un vide (cavité à bouche étroite) partent au moteur comme zones
//     interdites : ceux du décalage moteur (−d) et, bord négatif, ceux du
//     décalage du bord demandé |e| (de quoi aucune pièce ne couvre un point à
//     plus de |e| de la matière).
// Une seule translation pour toutes les tôles : une pose moteur (x, y) vaut
// (x + d, y + d) sur la vraie tôle (rotation inchangée : la translation vient
// après la rotation autour de l'origine). d = 0 : rien de ce bloc ne tourne,
// le payload est celui d'avant au bit près.

/** Distance au bord demandée (mm) des params, ou null (vide = comme l'espacement). */
function edgeRequestOf(params) {
    const v = params?.edgeDistance
    if (v === null || v === undefined || v === '') return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
}

/** Refus « distance au bord » : code dans le message, détail chiffré à côté
 * (`__edge`), comme les autres refus actionnables du constructeur. */
function edgeRefusal(code, detail) {
    const err = new Error(code)
    err.__edge = { ...detail }
    return err
}

/** Arrondi PAR DÉFAUT au centième : la valeur annoncée doit passer. */
const floorCenti = (x) => Math.floor(x * 100 + 1e-9) / 100

const F32_BOX = new Float32Array(1)
const F32_BITS = new Int32Array(F32_BOX.buffer)
/** Plus grand flottant 32 bits ≤ x : le moteur lit ses longueurs en f32, et
 * `Math.fround` arrondit au plus proche (W − 2d = 3002,6 deviendrait 3002,6001). */
export function f32AtOrBelow(x) {
    const f = Math.fround(x)
    if (!(f > x)) return f
    F32_BOX[0] = f
    // f > x : f ne peut pas être le plus petit flottant ; un cran vers −∞.
    F32_BITS[0] += f > 0 ? -1 : (f < 0 ? 1 : 0)
    if (f === 0) F32_BITS[0] = -2147483647 // −0 > x : le plus petit négatif dénormal
    return F32_BOX[0]
}

function ringBounds(ring) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of ring) {
        if (p[0] < minX) minX = p[0]
        if (p[1] < minY) minY = p[1]
        if (p[0] > maxX) maxX = p[0]
        if (p[1] > maxY) maxY = p[1]
    }
    return [minX, minY, maxX, maxY]
}

function ringLength(ring) {
    let sum = 0
    for (let i = 1; i < ring.length; i++) {
        sum += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1])
    }
    return sum
}

/** Point dans un anneau (lancer de rayon, anneau fermé ou non). */
function pointInRing(p, ring) {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]
        const [xj, yj] = ring[j]
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
}

/** Une zone ENTIÈREMENT hors du contour moteur (aucun sommet dedans, aucun
 * croisement d'arêtes, contour pas dans la zone) : le moteur n'a rien à y
 * éviter, et une zone hors de son conteneur ne doit pas lui partir. */
function ringEntirelyOutside(zone, outer) {
    const zb = ringBounds(zone)
    const ob = ringBounds(outer)
    if (zb[2] < ob[0] || zb[0] > ob[2] || zb[3] < ob[1] || zb[1] > ob[3]) return true
    if (zone.some((p) => pointInRing(p, outer))) return false
    if (outer.some((p) => pointInRing(p, zone))) return false
    for (let i = 0; i + 1 < zone.length; i++) {
        const a = zone[i]
        const b = zone[i + 1]
        const ex0 = Math.min(a[0], b[0])
        const ex1 = Math.max(a[0], b[0])
        const ey0 = Math.min(a[1], b[1])
        const ey1 = Math.max(a[1], b[1])
        if (ex1 < ob[0] || ex0 > ob[2] || ey1 < ob[1] || ey0 > ob[3]) continue
        for (let j = 0; j + 1 < outer.length; j++) {
            if (segmentsIntersect(a, b, outer[j], outer[j + 1])) return false
        }
    }
    return true
}

/** Anneau rendu par `offsetRing` : fermé, fini, d'aire non nulle — ou null. */
function closedFiniteRing(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return null
    const pts = []
    for (const p of ring) {
        const x = Number(p?.[0])
        const y = Number(p?.[1])
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null
        pts.push([x, y])
    }
    const first = pts[0]
    const last = pts[pts.length - 1]
    if (first[0] !== last[0] || first[1] !== last[1]) pts.push([first[0], first[1]])
    if (pts.length < 4 || !(ringAreaAbs(pts) > 0)) return null
    return pts
}

/** Contour CONVEXE (aucun sommet rentrant, au bruit numérique près) : son
 * décalage vers l'extérieur n'enferme jamais de vide (la somme d'un convexe et
 * d'un disque est convexe). Anneau fermé ou non, sens quelconque ; illisible :
 * faux (le calcul complet tranche). */
function ringIsConvex(ring) {
    if (!Array.isArray(ring)) return false
    const pts = []
    for (const p of ring) {
        const x = Number(p?.[0])
        const y = Number(p?.[1])
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false
        const last = pts[pts.length - 1]
        if (!last || last[0] !== x || last[1] !== y) pts.push([x, y])
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop()
    const n = pts.length
    if (n < 3) return false
    let area2 = 0
    for (let i = 0; i < n; i++) {
        const a = pts[i]
        const b = pts[(i + 1) % n]
        area2 += a[0] * b[1] - b[0] * a[1]
    }
    const sign = Math.sign(area2)
    if (!sign) return false
    for (let i = 0; i < n; i++) {
        const a = pts[(i + n - 1) % n]
        const b = pts[i]
        const c = pts[(i + 1) % n]
        const ux = b[0] - a[0]
        const uy = b[1] - a[1]
        const vx = c[0] - b[0]
        const vy = c[1] - b[1]
        if ((ux * vy - uy * vx) * sign < -1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) return false
    }
    return true
}

/** Vides rendus par `offsetRing` (`keepVoids`) : anneaux fermés et finis. */
function offsetVoidsOf(res) {
    return (Array.isArray(res?.voids) ? res.voids : []).map(closedFiniteRing).filter(Boolean)
}

/** Plus grande distance au bord DEMANDÉE (mm, non arrondie) que les BOÎTES
 * permettent : chaque pièce tient dans au moins une tôle active (boîte tournée,
 * w + 2e ≤ W et h + 2e ≤ H) et chaque tôle active reste non dégénérée.
 * Convention demandée : marge de courbes ôtée. Exacte pour des rectangles ;
 * pour une tôle importée, la boîte du contour n'en est qu'une borne HAUTE. */
function edgeBoxBound(inputItems, sheets, margin) {
    const active = sheets.filter((s) => (Number(s.count) || 0) > 0)
    const pool = active.length ? active : sheets
    let bound = Infinity
    for (const s of pool) bound = Math.min(bound, Math.min(Number(s.width), Number(s.height)) / 2)
    for (const item of inputItems) {
        if (!((Number(item.count) || 0) > 0)) continue
        const rots = item.rotations?.length ? item.rotations : [0]
        const points = diagnosticPoints(item)
        let best = -Infinity
        for (const angle of rots) {
            const [w, h] = rotatedBBoxSize(points, Number(angle) || 0)
            for (const s of pool) {
                best = Math.max(best, Math.min((Number(s.width) - w) / 2, (Number(s.height) - h) / 2))
            }
        }
        bound = Math.min(bound, best)
    }
    return bound - margin
}

/** Tôles rectangulaires : la plus grande distance au bord DEMANDÉE (mm) qui
 * passe, arrondie PAR DÉFAUT au centième (`edgeBoxBound` y est exacte), un peu
 * SOUS l'ajustement exact que le moteur refuse (EDGE_FIT_SLACK_MM). */
function maxEdgeForFit(inputItems, sheets, margin) {
    // Une borne négative ne permet pas de conseiller zéro. L'anneau simplifié
    // peut passer la garde à zéro alors que le contour de coupe dépasse.
    return floorCenti(edgeBoxBound(inputItems, sheets, margin) - EDGE_FIT_SLACK_MM)
}

/** Le job se construit-il avec la distance au bord DEMANDÉE `e` ? Mêmes tôles
 * moteur (vrai décalage du contour) et même garde « chaque pièce tient » que le
 * constructeur. Ne lève jamais : un refus quelconque vaut « non ». */
async function edgeBuilds(ctx, e) {
    const d = edgeShiftMm(ctx.requestedSpace, e)
    let engine = ctx.sheets
    if (d !== 0) {
        try {
            engine = await edgeEngineSheets({ ...ctx, requestedEdge: e, d, probe: true })
        } catch {
            return false
        }
    }
    return ctx.inputItems.every((item) => itemFitsSheets(item.coords, item.rotations, engine, ctx.space).fits)
}

/** Détail du refus `edge_too_large` : { maxEdgeMm } (valeur qui passe, au
 * centième par défaut), ou {} quand aucune valeur sûre n'est connue (jamais un
 * maximum que l'utilisateur ne pourrait pas retaper). */
async function edgeTooLargeDetail(ctx, requestedEdge) {
    const active = ctx.sheets.filter((s) => (Number(s.count) || 0) > 0)
    // Tôle importée : aucun chiffre. Le contrôle « chaque pièce tient » du
    // constructeur n'est qu'approché sur un contour quelconque : une recherche
    // par dichotomie annonçait 11,8 mm là où un carré de 80 dans un triangle de
    // 200 ne tient qu'à 11,716 (essai navigateur du 27/11), et le moteur refusait
    // la valeur retapée. Le refus part sans maximum (« réduisez-la »).
    if ((active.length ? active : ctx.sheets).some((s) => s.shaped)) return {}
    // Rectangles : la borne des boîtes est exacte ; le contrôle couvre l'arrondi
    // f32 des longueurs moteur (un centième de moins quand il mord).
    const v = maxEdgeForFit(ctx.inputItems, ctx.sheets, ctx.margin)
    for (const c of [v, Math.round((v - 0.01) * 100) / 100]) {
        if (c >= 0 && await edgeBuilds(ctx, c)) return { maxEdgeMm: c }
    }
    return {}
}

/**
 * Surplomb maximal (mm) d'une distance au bord négative, et la pièce qui le
 * limite : la moitié du plus petit côté de la boîte de chaque PIÈCE PHYSIQUE
 * (chaque pièce d'un bloc, pas l'enveloppe du bloc), au plus petit sur ses
 * rotations permises (les deux sens : celui du moteur n'est pas garanti pour
 * une liste libre). Une pièce au-delà serait posable entièrement hors de la
 * tôle ; même en deçà, une pièce creuse (équerre, L) peut n'y avoir presque
 * plus de matière : le rapport la signale (moins de 1 % de sa matière sur la
 * tôle = hors de la tôle).
 */
function overhangCapOf(inputItems) {
    let cap = Infinity
    let limiting = null
    for (const item of inputItems) {
        if (!((Number(item.count) || 0) > 0)) continue
        const rots = item.rotations?.length ? item.rotations : [0]
        const bodies = item.blockParts?.length ? item.blockParts.map((bp) => bp.coords) : [item.coords]
        for (const ring of bodies) {
            if (!Array.isArray(ring) || ring.length < 3) continue
            let side = Infinity
            for (const angle of rots) {
                const a = Number(angle) || 0
                for (const sgn of a === 0 ? [1] : [1, -1]) {
                    const [w, h] = rotatedBBoxSize(ring, sgn * a)
                    side = Math.min(side, w, h)
                }
            }
            if (side / 2 < cap) {
                cap = side / 2
                limiting = item.file_slug
            }
        }
    }
    return { cap, limiting }
}

/**
 * Tôles MOTEUR d'un job à distance au bord (d ≠ 0), alignées index par index
 * sur `sheets` (les vraies tôles). Refuse AVANT tout calcul lourd :
 * surplomb plus grand que permis (`edge_overhang_too_large`, `overhangCapOf`),
 * tôle moteur vide (`edge_too_large`), décalage du contour impossible
 * (`edge_offset_failed` — jamais de repli sur le contour non décalé).
 * `probe` (recherche du bord maximal) : les refus partent sans chiffre.
 * Une tôle importée dont le décalage vers l'extérieur a été raccourci porte
 * `shaped.edgeAppliedMm` : le bord effectivement tenu (mm, demandé).
 */
async function edgeEngineSheets(ctx) {
    const { sheets, inputItems, files, requestedEdge, d, deps, probe = false } = ctx
    const requestedSpace = Number(ctx.requestedSpace) || 0
    const nameOf = (slug) => (files || []).find((f) => f.slug === slug)?.name || slug
    const tooLarge = async () => (probe
        ? new Error('edge_too_large')
        : edgeRefusal('edge_too_large', await edgeTooLargeDetail(ctx, requestedEdge)))
    if (requestedEdge < 0) {
        const { cap, limiting } = overhangCapOf(inputItems)
        if (Number.isFinite(cap) && -requestedEdge > cap + 1e-9) {
            throw edgeRefusal('edge_overhang_too_large', {
                maxOverhangMm: floorCenti(cap),
                part: nameOf(limiting),
            })
        }
    }
    // Tôle moteur dégénérée (bord plus grand que la demi-tôle) : refus chiffré.
    // Les tôles actives (quantité > 0) comptent ; aucune active : toutes.
    const active = sheets.filter((s) => (Number(s.count) || 0) > 0)
    if (d > 0 && (active.length ? active : sheets).some((s) =>
        !(Number(s.width) - 2 * d > 0) || !(Number(s.height) - 2 * d > 0))) {
        throw await tooLarge()
    }
    const offsets = new Map()
    const out = []
    for (const s of sheets) {
        if (!s.shaped) {
            out.push({ width: f32AtOrBelow(s.width - 2 * d), height: f32AtOrBelow(s.height - 2 * d), count: s.count })
            continue
        }
        let engine = offsets.get(s.shaped)
        if (!engine) {
            if (typeof deps.offsetRing !== 'function') {
                throw edgeRefusal('edge_offset_failed', { reason: 'offset_unavailable' })
            }
            const reasonOf = (e) => String(e?.code || e?.message || e || 'offset_failed').slice(0, 120)
            // Vers l'extérieur, les vides enfermés sont DEMANDÉS (zones interdites
            // du moteur), jamais un refus ; vers l'intérieur il n'y en a pas.
            let res
            try {
                res = d < 0
                    ? await deps.offsetRing(s.shaped.outer, -d, { keepVoids: true })
                    : await deps.offsetRing(s.shaped.outer, -d)
            } catch (e) {
                const reason = reasonOf(e)
                // Contour rentré qui disparaît (bord plus grand que la tôle ne le
                // permet) : c'est un bord trop grand, dit comme pour un rectangle.
                if (d > 0 && reason === 'offset_empty') throw await tooLarge()
                throw edgeRefusal('edge_offset_failed', { reason })
            }
            const ring = closedFiniteRing(res?.ring)
            if (!ring) {
                if (d > 0) throw await tooLarge()
                throw edgeRefusal('edge_offset_failed', { reason: 'offset_empty' })
            }
            // Repli du décalage (distance appliquée plus petite que demandée) :
            // vers l'intérieur il rapprocherait les pièces du bord — refus ; vers
            // l'extérieur il ne fait que réduire le dépassement (prudent), et le
            // bord effectivement tenu (espacement − distance appliquée) est dit.
            const applied = Number(res?.appliedDistanceMm ?? res?.applied_distance_mm)
            if (d > 0 && Number.isFinite(applied) && applied > -d + 1e-6) {
                throw edgeRefusal('edge_offset_failed', { reason: 'offset_short' })
            }
            const edgeApplied = d < 0 && Number.isFinite(applied) && applied < -d - 1e-6
                ? requestedSpace - Math.max(0, applied)
                : null
            // Vides du décalage moteur ; bord négatif : aussi ceux du décalage
            // du bord DEMANDÉ |e| (sans marge de courbes : du côté sûr). Un point
            // d'un tel vide est à plus de |e| de la matière et enfermé : sans
            // zone, une pièce pourrait le couvrir sans qu'aucune de ses arêtes
            // n'y entre. Contour convexe : aucun vide possible, pas d'appel.
            const engineVoids = d < 0 ? offsetVoidsOf(res) : []
            let edgeVoids = []
            if (requestedEdge < 0 && !ringIsConvex(s.shaped.outer)) {
                let near
                try {
                    near = await deps.offsetRing(s.shaped.outer, -requestedEdge, { keepVoids: true })
                } catch (e) {
                    throw edgeRefusal('edge_offset_failed', { reason: reasonOf(e) })
                }
                edgeVoids = offsetVoidsOf(near)
            }
            // Un vide du décalage moteur contenu dans un vide du bord demandé
            // n'apporte rien (il est plus petit) : une seule zone.
            const voids = [
                ...edgeVoids,
                ...engineVoids.filter((v) => !edgeVoids.some((ev) => v.every((p) => pointInRing(p, ev)))),
            ].map((r) => r.map(([x, y]) => [x - d, y - d]))
            const outer = ring.map(([x, y]) => [x - d, y - d])
            const innerAll = (s.shaped.inner || []).map((r) => r.map(([x, y]) => [x - d, y - d]))
            const kept = []
            const dropped = []
            for (const r of innerAll) (ringEntirelyOutside(r, outer) ? dropped : kept).push(r)
            const inner = voids.length ? [...kept, ...voids] : kept
            const [x0, y0, x1, y1] = ringBounds(outer)
            // Aire utile moteur : l'aire utile réelle, plus ce que le décalage
            // ajoute (ou retire) au contour, plus les zones abandonnées (déjà
            // ôtées de l'aire réelle, et hors de la bande que le décalage retire),
            // moins les vides devenus zones (hors de la vraie tôle, dans l'anneau).
            const usable = Math.min(
                ringAreaAbs(outer),
                Math.max(0, Number(s.shaped.usableAreaMm2)
                    + ringAreaAbs(outer) - ringAreaAbs(s.shaped.outer)
                    + dropped.reduce((a, r) => a + ringAreaAbs(r), 0)
                    - voids.reduce((a, r) => a + ringAreaAbs(r), 0)),
            )
            engine = {
                outer,
                inner,
                widthMm: x1 - x0,
                heightMm: y1 - y0,
                usableAreaMm2: usable,
                perimeterMm: ringLength(outer) + inner.reduce((a, r) => a + ringLength(r), 0),
                ...(Number(res?.pieces) > 1 ? { lostAreaMm2: Number(res.lostAreaMm2 ?? res.lost_area_mm2) || 0 } : {}),
                ...(edgeApplied !== null ? { edgeAppliedMm: edgeApplied } : {}),
            }
            offsets.set(s.shaped, engine)
        }
        out.push({ width: engine.widthMm, height: engine.heightMm, count: s.count, shaped: engine })
    }
    return out
}

/** Repère RÉEL d'une tôle (payload.sheetFrames) : dimensions, et anneaux réels
 * (contour d'origine + zones/défauts) pour une tôle importée. */
function sheetFrameOf(sheet) {
    return sheet.shaped
        ? { width: sheet.width, height: sheet.height, outer: sheet.shaped.outer, inner: sheet.shaped.inner || [] }
        : { width: sheet.width, height: sheet.height }
}

// ---------------------------------------------------------------------------
// Construction principale
// ---------------------------------------------------------------------------

/**
 * Assemble le payload moteur 100 % navigateur.
 *
 * @param {object} args
 * @param {Array}  args.files   [{ slug, name, count, rotations?, parts: [...] }]
 *                              (géométrie IndexedDB déjà chargée par l'appelant)
 * @param {object} args.params  { sheets: [{width,height,count,unlimited?}],
 *                              space, fillHoles?, addOutShape?, outputUnit?,
 *                              directions?, alternativesCount?, name? }.
 *                              `unlimited: true` : quantité illimitée, le
 *                              `count` de la ligne est alors ignoré
 *                              (`utils/sheetStock.js`).
 * @param {object} args.profile profil navigateur (BROWSER_COMPUTE) :
 *                              { timeBudgetSec?, vcores?, maxDirections?,
 *                              level? } — 13 s / 1 vcore / 1 direction par
 *                              défaut.
 *                              `params.edgeDistance` : distance au bord (mm,
 *                              demandée) ; null / absente = comme l'espacement.
 * @param {object} args.sources DXF canoniques en mm, indexés par slug.
 * @param {object} deps         { openHoles, pinwheelCapacity } — async, voir
 *                              l'en-tête (geoClient en prod, stubs en test).
 *                              `offsetRing(ring, distanceMm, opts?)` → { ring,
 *                              pieces, lostAreaMm2, appliedDistanceMm, voids }
 *                              (distance positive = vers l'extérieur ; `opts`
 *                              { keepVoids: true } vers l'extérieur, à
 *                              transmettre) : seulement pour une tôle importée
 *                              à distance au bord réglée.
 * @returns {Promise<{ payload: { problem, instance, meta, engineConfig,
 *   parts, outputUnit, addOutShape }, seed: string, itemMap: Array }>}
 *   - payload : la forme EXACTE du localPayload Python ;
 *   - seed : graine 63 bits en string (aussi dans engineConfig.prng_seed) ;
 *   - itemMap : [{ id, slug, part }] — part = index de la pièce dans son
 *     fichier (compteur par file_slug, ordre des input_items ; miroir de
 *     main.py part_index_by_id). La vue live mappe ids moteur → fichier/pièce.
 */
export async function buildLocalPayload({ files, params = {}, profile = {}, sources }, deps = {}) {
    // Espacement DEMANDÉ (dit à l'utilisateur, jugé par la vérification) ;
    // `space` ci-dessous est l'espacement INTERNE = demandé + marge, celui
    // que le moteur et tout le pipeline interne reçoivent.
    const requestedSpace = Number(params.space) || 0
    // fillHoles : défaut ON (rétro-compat, miroir de params.get("fillHoles", True))
    const fillHoles = params.fillHoles !== false
    const addOutShape = Boolean(params.addOutShape)
    const outputUnit = params.outputUnit || 'mm'
    const sheets = (params.sheets || []).map((s) => ({
        width: Number(s.width),
        height: Number(s.height),
        count: Math.trunc(Number(s.count)),
    }))
    if (!sheets.length) throw new Error('buildLocalPayload: params.sheets requis (au moins une tôle)')
    // Quantité illimitée : la ligne reçoit sa quantité effective (ce que la borne
    // technique laisse après le stock) ; tout l'aval la lit comme un grand count
    // (une tôle seule n'est donc jamais « de stock 1 » pour le choix bande ou
    // multi-tôles). `unlimited[i]` suit le FORMAT i. Aucune illimitée : rien ne
    // change.
    const unlimited = (params.sheets || []).map(isUnlimitedSheet)
    const hasUnlimited = unlimited.some(Boolean)
    // Remplissage maximum : une fiche cochée porte `ratio` (clé absente sinon) et
    // `params.maxFill` dit « proportion exacte ». L'un sans l'autre, ou une
    // proportion hors de 1 à 999, est refusé avec son propre code (le serveur
    // le refuse déjà avant le calcul : défense seulement).
    const tickedFiles = (files || []).filter((f) => f.ratio != null)
    const maxFillOn = tickedFiles.length > 0 || params.maxFill != null
    if (maxFillOn) {
        if (hasUnlimited) throw maxFillRefusal('max_fill_unlimited')
        if (!tickedFiles.length || params.maxFill == null || tickedFiles.some((f) => !isValidRatio(f.ratio))) {
            throw maxFillRefusal('max_fill_invalid')
        }
        // Une fiche cochée deux fois (même slug) rendrait `maxFill.fiches` ambigu :
        // ses items et ses comptes ne sauraient plus à quelle entrée revenir.
        if (new Set(tickedFiles.map((f) => f.slug)).size !== tickedFiles.length) {
            throw maxFillRefusal('max_fill_invalid')
        }
    }
    // Une seule fiche cochée : sa proportion ne change rien (1) et « exacte » est ignorée.
    const maxFillSingle = tickedFiles.length === 1
    const maxFillExact = maxFillOn && !maxFillSingle && params.maxFill.exact === true
    const maxFillRatioOf = (f) => (maxFillSingle ? 1 : Number(f.ratio))
    if (hasUnlimited) {
        const quantity = unlimitedQuantity(params.sheets)
        sheets.forEach((s, i) => { if (unlimited[i]) s.count = quantity })
    }
    // Tôle importée d'un DXF (shapeId = slug du dossier local) : sa forme est
    // relue du navigateur. Un dossier absent arrête le job AVANT tout calcul
    // (sheet_shape_missing) : nicher dans le rectangle englobant, ce serait
    // poser des pièces sur du vide. Pour un job sans shapeId, RIEN de ce bloc
    // ne s'exécute et `sheets` reste exactement ce qu'il était.
    const shapeIds = (params.sheets || []).map((s) => (typeof s?.shapeId === 'string' && s.shapeId ? s.shapeId : null))
    const hasShaped = shapeIds.some(Boolean)
    if (hasShaped) {
        const loaded = new Map()
        for (const id of new Set(shapeIds.filter(Boolean))) {
            let record = null
            try {
                record = typeof deps.getSheetRecord === 'function' ? await deps.getSheetRecord(id) : null
            } catch {
                // Lecture refusée (IndexedDB fermée, bloquée) : pas « absente ».
                throw new Error('sheet_shape_unreadable')
            }
            if (!record) throw new Error('sheet_shape_missing')
            loaded.set(id, engineBinShape(record))
        }
        shapeIds.forEach((id, i) => {
            if (!id) return
            const shaped = loaded.get(id)
            // La boîte du contour fait foi (largeur/hauteur affichées = arrondis
            // d'unité) : les gardes « la pièce tient dans la tôle » la lisent.
            sheets[i].width = shaped.widthMm
            sheets[i].height = shaped.heightMm
            sheets[i].shaped = shaped
        })
    }
    const requestedEdge = edgeRequestOf(params)
    const edgeShift = edgeShiftMm(requestedSpace, requestedEdge)
    const spacingGeometry = sources ? {
        entityIndex: entityIndexOf(sources),
        placementExtent: Math.max(...sheets.map((s) => Math.max(s.width, s.height))) + 2 * Math.abs(edgeShift),
    } : undefined
    const name = params.name || 'nest2d'

    // Profil navigateur (valeurs de l'appelant ; défauts documentés).
    const timeBudgetSec = Math.trunc(Number(profile.timeBudgetSec ?? DEFAULT_TIME_BUDGET_SEC))
    const explicitDirs = Array.isArray(params.directions) && params.directions.length
    let directions = explicitDirs ? params.directions.slice() : null
    const maxDirections = Math.trunc(Number(profile.maxDirections ?? 0))
    if (directions && maxDirections > 0) directions = directions.slice(0, maxDirections)
    // Production (UI / local-payload) envoie alternativesCount ou directions.
    // Sans les deux : défaut historique 3 (fixtures de parité Python).
    const nAlternatives = Math.max(
        1,
        Math.trunc(Number(
            params.alternativesCount
            ?? (explicitDirs ? directions.length : N_ALTERNATIVES_DEFAULT),
        )),
    )

    // a) input_items : ids séquentiels fichier × pièce, géométrie simplifiée
    //    AVANT tout (miroir de convert_files_to_input_items).
    const activeFiles = (files || []).filter((file) => file.ratio != null || Number(file.count) > 0)
    const { margin, zeroMargin } = spacingMargins(activeFiles, requestedSpace, spacingGeometry)
    const inputItems = []
    // Constats de réserve d'amorce, un par pièce concernée — ADDITIF, et
    // destiné à la fiche (un refus doit se voir, pas se taire).
    const reserveNotes = []
    for (const file of files || []) {
        const fileSlug = file.slug
        const ticked = file.ratio != null
        // Fiche cochée : la demande de la pièce est sa proportion (l'orchestrateur
        // pose les vraies demandes).
        const count = ticked ? maxFillRatioOf(file) : file.count
        const rotations = file.rotations ?? [0, 90, 180, 270]
        const parts = file.parts || []
        // E4-a (§8.1) : chaque pièce est d'abord préparée par le traitement
        // ORDINAIRE inchangé (simplification, réserve d'amorce) ; la fiche
        // à PLUSIEURS pièces non éclatées devient ensuite UN seul item
        // moteur — le bloc rigide. À UNE pièce, le chemin historique est
        // rejoué à l'identique (contrôle négatif bit-identique).
        const processed = []
        for (let partIndex = 0; partIndex < parts.length; partIndex++) {
            const part = parts[partIndex]
            const outer = part.coordinates ?? part.coords ?? []
            const inner = part.holes ?? []
            let { coords, holes } = requestedSpace === 0 && margin === 0 && count > 0
                ? { coords: contactRing(outer), holes: inner.map(contactRing) }
                : simplifyPart(outer, inner)
            // --- réserve d'amorce (lot J4), pour les pièces venues d'un `.job`
            //
            // L'ORDRE N'EST PAS ARBITRAIRE : la réserve s'applique APRÈS la
            // simplification, jamais avant. Le disque de perçage est un
            // 32-gone ; à un rayon de 3 mm sa flèche vaut 0,0144 mm, soit
            // MOINS que la tolérance Douglas-Peucker (SIMPLIFY_MM = 0,05).
            // Simplifier après la réserve aplatirait donc le disque et
            // rognerait la marge qu'on vient de promettre. Mesuré, pas
            // supposé.
            //
            // Un fichier sans `.job` n'a pas de `sheetcam` : rien ne se passe,
            // et le chemin de nesting ordinaire est inchangé.
            //
            // LOT J4-bis-2 : la réserve est posée AU POINT DE DÉPART LU dans le
            // `.job`, plus à un coin prédit.
            //
            // DEUX ORIGINES, ET ELLES NE SONT PAS LA MÊME — mesuré, pas déduit.
            // Les points de départ du bloc binaire sont relatifs à l'origine
            // que SheetCam a mémorisée POUR CE DESSIN (`sc.origin`, le premier
            // enregistrement de son bloc). L'origine de la POSE, elle, est le
            // centre de la boîte de la géométrie de COUPE, celle que nous
            // mesurons. Sur `Pièce L` les deux coïncident (90 ; 100) ; sur
            // `Piece_Fillx4` elles diffèrent de 1,414 mm, parce que le DXF
            // porte une entité POINT à y = 0 que notre import ne retient pas
            // et que le cache binaire, lui, compte.
            //
            // Les deux valeurs sont vérifiées chacune contre un fichier écrit
            // par SheetCam : l'origine de pose par la résolution exacte du
            // fichier de référence posé à la main (c = 16,828 sur les deux
            // axes, t = (50 ; 50) sur les quatre exemplaires), l'origine des
            // points par le fait que les points ATTERRISSENT sur les contours
            // (0 ; 2,8284) est le milieu de l'arête basse de l'éventail).
            // Prendre l'une pour l'autre décalait tous les points de 1,414 mm
            // et les faisait sortir de la tolérance d'appariement.
            const sc = file.sheetcam
            // `allowOverlappingLeads` : l'atelier assume que les amorces se
            // croisent. On ne réserve rien, et le constat le DIT — une réserve
            // absente en silence serait le défaut que ce chantier corrige.
            if (sc?.allowOverlappingLeads === true) {
                reserveNotes.push({
                    file_slug: fileSlug,
                    part: partIndex,
                    applied: false,
                    reason: 'leadsAllowedToOverlap',
                    holesDropped: 0,
                    holes: [],
                })
            } else if (sc && Array.isArray(sc.starts)) {
                const boxCentre = fileBoxCentre(file)
                const c0 = Array.isArray(sc.origin)
                    && Number.isFinite(Number(sc.origin[0]))
                    && Number.isFinite(Number(sc.origin[1]))
                    ? [Number(sc.origin[0]), Number(sc.origin[1])]
                    : boxCentre
                const starts = sc.starts.map((s) => ({
                    ...s,
                    point: [c0[0] + Number(s.offset?.[0]), c0[1] + Number(s.offset?.[1])],
                }))
                const reserved = partWithReserve({ coordinates: coords, holes }, {
                    starts,
                    // §9.51 : toutes les marges dérivent du kerf de l'outil.
                    kerf: Number(sc.kerfWidth) || 0,
                })
                coords = reserved.coordinates
                holes = reserved.holes
                reserveNotes.push({
                    file_slug: fileSlug,
                    part: partIndex,
                    applied: reserved.reserve.applied,
                    reason: reserved.reserve.reason,
                    holesDropped: reserved.reserve.holesDropped,
                    holes: reserved.reserve.holes,
                    starts: reserved.reserve.starts,
                    unmatched: reserved.reserve.unmatched,
                    ignoredPaths: reserved.reserve.ignoredPaths,
                    pierceRadiusMm: reserved.reserve.pierceRadiusMm,
                    pierceFallback: reserved.reserve.pierceFallback,
                    // §9.59 : points de l'utilisateur conservés vs points
                    // automatiques choisis par NestorCut — additif.
                    userPoints: reserved.reserve.userPoints,
                    nestorcutPoints: reserved.reserve.nestorcutPoints,
                    // Écart entre les deux origines, publié parce qu'il est
                    // RÉEL et instructif : il vaut exactement la distance dont
                    // l'entité ignorée par notre import déplace la boîte du
                    // dessin. Ce n'est pas une anomalie, c'est une mesure.
                    originGapMm: Math.hypot(
                        c0[0] - boxCentre[0], c0[1] - boxCentre[1],
                    ),
                })
            }
            processed.push({
                coords,
                holes,
                handles: part.handles,
                // Enveloppe de l'anneau ORIGINAL importé (avant simplification et
                // avant la réserve d'amorce) : c'est elle qui dit au CSV des
                // positions ce qu'est la pièce. ADDITIF.
                ringHull: ringHullOf(part.coordinates ?? part.coords),
                // Couleur d'affichage persistée à l'import ; fallback
                // déterministe sinon (resolve_part_color côté Python).
                color: part.color || (await colorForPart(fileSlug, partIndex)),
            })
        }
        if (processed.length > 1) {
            // E4-a : forme de collision = ENVELOPPE CONVEXE de l'union des
            // contours extérieurs simplifiés, SANS trou (un bloc n'offre
            // aucune zone libre au remplissage). demande = quantité de la
            // fiche, rotations = celles de la fiche, handles = union des
            // handles de toutes ses pièces (l'export entités-par-handle
            // transporte tout le dessin sous la même pose, §8.1.2).
            // blockParts : les géométries VRAIES pour le rapport (aire
            // nette, jamais celle de l'enveloppe, §8.1.3), le SVG et la
            // densité live.
            const hull = convexHullRing(processed.flatMap((p) => p.coords || []))
            if (hull.length < 4) {
                throw new Error(
                    `File '${fileSlug}': degenerate block hull (${processed.length} parts, `
                    + 'all points collinear) — explode the file into parts first.',
                )
            }
            inputItems.push({
                id: inputItems.length,
                file_slug: fileSlug,
                coords: hull,
                holes: [],
                handles: processed.flatMap((p) => p.handles || []),
                count,
                rotations,
                color: processed[0].color,
                ...(ticked ? { maxFill: true } : {}),
                block: { parts: processed.length },
                blockParts: processed.map((p) => ({
                    coords: p.coords,
                    holes: p.holes,
                    color: p.color,
                    // Ses poignées : le CSV des positions mesure ses entités réelles.
                    handles: p.handles,
                    ringHull: p.ringHull,
                })),
            })
            continue
        }
        for (const p of processed) {
            inputItems.push({
                id: inputItems.length,
                file_slug: fileSlug,
                coords: p.coords,
                holes: p.holes,
                handles: p.handles,
                ringHull: p.ringHull,
                count,
                rotations,
                color: p.color,
                ...(ticked ? { maxFill: true } : {}),
            })
        }
    }

    // itemMap : id moteur → (fichier, index de la pièce DANS son fichier) —
    // miroir exact de part_index_by_id/per_file_counter (main.py 560-571).
    // E4-a : un item bloc couvre TOUTES les pièces de sa fiche — l'entrée
    // porte `parts` (nombre) pour que la vue live dessine chacune sous la
    // même pose.
    const itemMap = []
    const perFileCounter = new Map()
    for (const item of inputItems) {
        const part = perFileCounter.get(item.file_slug) ?? 0
        itemMap.push({
            id: item.id,
            slug: item.file_slug,
            part,
            ...(item.block ? { parts: item.block.parts } : {}),
        })
        perFileCounter.set(item.file_slug, part + 1)
    }

    const touchingCircleLayouts = spacingGeometry && requestedSpace === 0 && edgeShift === 0 && margin > 0
        && !hasShaped && !hasUnlimited && !maxFillOn
        ? planTouchingCircles(activeFiles, inputItems, sheets, spacingGeometry.entityIndex, margin)
        : null
    const curveMargin = touchingCircleLayouts ? 0 : margin
    const zeroSpacingMargin = touchingCircleLayouts ? 0 : zeroMargin
    const space = requestedSpace + curveMargin

    // Distance au bord : d = e − s (0 = non réglée ou égale à l'espacement).
    // `engineSheets` = les tôles que le MOTEUR reçoit ; elles sont `sheets`
    // elles-mêmes quand d = 0 (même objet, chemin d'avant au bit près). Toute
    // décision moteur (gardes, capacité, bande ou multi-tôles, coût, conteneurs)
    // lit `engineSheets` ; les messages et le repère réel lisent `sheets`.
    const curveMargin0 = space - requestedSpace
    // Contexte des tôles moteur et des refus chiffrés (le bord maximal d'une tôle
    // importée se cherche avec les mêmes tôles et la même garde).
    const edgeCtx = { sheets, inputItems, files, margin: curveMargin0, deps, requestedSpace, space }
    const engineSheets = edgeShift === 0
        ? sheets
        : await edgeEngineSheets({ ...edgeCtx, requestedEdge, d: edgeShift })
    // Décalage vers l'extérieur raccourci sur une tôle importée utilisée : le
    // bord effectivement tenu (le plus éloigné du demandé), sinon null.
    const edgeAppliedMm = edgeShift < 0
        ? engineSheets.reduce((m, s) => ((Number(s.count) || 0) > 0 && Number.isFinite(s.shaped?.edgeAppliedMm)
            ? Math.max(m ?? -Infinity, s.shaped.edgeAppliedMm)
            : m), null)
        : null

    // c) Feasibility pre-check : une pièce dont la bbox (+ l'espacement,
    //    appliqué par le moteur de chaque côté) ne rentre dans AUCUNE tôle
    //    dans AUCUNE rotation permise ne sera jamais placée — échec immédiat
    //    avec le message EXACT du worker Python.
    const unplaceable = []
    // Le plan analytique complet valide directement les cercles à leur cote exacte.
    for (const item of touchingCircleLayouts ? [] : inputItems) {
        const { fits, boxFits } = itemFitsSheets(item.coords, item.rotations, engineSheets, space)
        if (!fits) {
            const [w, h] = ringBBoxSize(item.coords)
            // `shape` : la boîte passait, c'est le CONTOUR de la tôle importée qui refuse.
            unplaceable.push({ item, name: item.file_slug, width: w, height: h, count: item.count, shape: boxFits })
        }
    }
    // Distance au bord plus grande que l'espacement : une pièce qui tenait sur la
    // vraie tôle à l'espacement et ne tient plus sur la tôle moteur ne tient pas
    // à CETTE distance au bord — le refus le dit, avec la valeur qui passerait.
    // Une pièce trop grande même sans distance au bord garde le refus d'avant
    // (c'est elle qu'il faut changer d'abord).
    if (unplaceable.length) {
        const firstOffender = unplaceable[0]
        const { item } = firstOffender
        const diagnostic = placementDiagnostic(item, itemMap[item.id], sheets, {
            space: requestedSpace, edge: requestedEdge ?? requestedSpace, margin: curveMargin0,
        }, rotatedBBoxSize)
        // Conserver le motif historique du refus de bord à jeu nul. Le contour
        // réduit ne sert qu'à classer un refus déjà acquis. Le diagnostic et
        // le calcul du bord maximal restent fondés sur le contour réel.
        const fitBeforeEdge = ({ item }) => {
            const fits = ring => itemFitsSheets(ring, item.rotations, sheets, space).fits
            return fits(item.coords) || (space === 0 && item.count > 0 && fits(simplifyRing(item.coords)))
        }
        if (edgeShift > 0 && unplaceable.every(fitBeforeEdge)) {
            const err = edgeRefusal('edge_too_large', await edgeTooLargeDetail(edgeCtx, requestedEdge))
            err.__diagnostic = diagnostic
            throw err
        }
        const details = unplaceable
            .slice(0, 5)
            .map((p) => `'${p.name}' (${pyFixed0(p.width)}x${pyFixed0(p.height)}mm, x${p.count})`)
            .join(', ')
        const sheetDesc = sheets.map((s) => `${pyFixed0(s.width)}x${pyFixed0(s.height)}mm`).join(' / ')
        // Marge de courbes dite quand elle est > 0 : la garde décide avec
        // demandé + marge, les chiffres seuls diraient que la pièce tient.
        const curveMargin = space - requestedSpace
        const marginNote = curveMargin > 0 ? ` (plus ${curveMargin.toFixed(2)}mm margin for curves)` : ''
        const tooLargeErr = new Error(
            `Part(s) too large for the sheet: ${details} — sheet(s): ${sheetDesc}, `
            + `spacing: ${pyStrSpace(requestedSpace)}mm${marginNote}. Use a larger sheet, allow more rotations, or reduce spacing.`,
        )
        // Lot A1 (audit P3-4) : marqueur structuré pour un refus ACTIONNABLE
        // à l'écran. Sans lui, le catch de runLocalJobPrivate réduisait ce
        // message au code interne « payload_build », puis la page au
        // générique « arrêté de façon inattendue ». Le nom RÉEL du fichier
        // voyage avec l'erreur (le slug est opaque) : `unplaceable[].name`
        // porte le slug, la correspondance se fait sur l'entrée `files`.
        tooLargeErr.__diagnostic = diagnostic
        tooLargeErr.__tooLarge = {
            slug: firstOffender.name,
            name: (files || []).find((f) => f.slug === firstOffender.name)?.name || firstOffender.name,
            width: pyFixed0(firstOffender.width),
            height: pyFixed0(firstOffender.height),
            ...(curveMargin > 0 ? { space: requestedSpace, margin: curveMargin.toFixed(2) } : {}),
            ...(firstOffender.shape ? { shape: true } : {}),
        }
        throw tooLargeErr
    }

    // d) Trous / canaux : le canal plus large que l'inflation sinon jagua le
    //    scelle (piège #2) ; au-delà, les trous restent fermés (dégradation
    //    sûre). L'ouverture est faite par le wasm (dep openHoles) — on lui
    //    passe l'espacement, la largeur est calculée côté wasm.
    const canFillHoles = fillHoles && inputItems.some((it) => it.holes?.length)
    const hasHoles = canFillHoles && channelsUsable(space)
    // Dans un hôte fermé, seules les pièces du gabarit peuvent occuper le trou.
    // Leurs poses peuvent donc être vérifiées sur les contours fins du DXF exporté.
    // Le solveur garde sa marge de simplification partout ailleurs.
    let templateItems = inputItems
    let templateSpace = space
    const fineSpace = requestedSpace + TEMPLATE_EXTRA_SPACE_MM
    if (canFillHoles && !hasHoles && spacingGeometry
        && inputItems.some(it => !it.block && !it.holes?.length && it.count > 0)) {
        const sourceFiles = new Map(activeFiles.map(f => [f.slug, f]))
        const fineItems = []
        const blocked = new Set()
        let certified = true
        for (const item of inputItems.filter(it => it.count > 0 && !it.block)) {
            const file = sourceFiles.get(item.file_slug)
            // SheetCam réserve les amorces sur les anneaux préparés pour le moteur.
            let part = !file?.sheetcam && file?.parts?.length === 1 && file.parts[0]
            const entities = part && spacingGeometry.entityIndex(item.file_slug)
            let verdict = part && certifyTemplateContours(part, entities)
            if (verdict === 'distant' && deps.importTemplateGeometry) {
                // Un ancien import grossier peut lui aussi éloigner la corde du cercle.
                // Relire le canonique avant d'écarter le gabarit pour cette pièce.
                try {
                    const imported = await deps.importTemplateGeometry(sources[item.file_slug], 0.01)
                    const finer = imported?.parts?.length === 1 && imported.parts[0]
                    const ids = new Set(part.handles.map(h => String(h).toUpperCase()))
                    if (finer?.handles?.length === ids.size && (finer.holes || []).length === item.holes.length
                        && finer.handles.every(h => ids.has(String(h).toUpperCase()))
                        && certifyTemplateContours(finer, entities) === 'certified') {
                        part = finer
                        verdict = 'certified'
                    }
                } catch {
                    // La coupe distante de la première lecture reste exclue.
                }
            }
            if (verdict === 'distant') {
                // Une coupe réelle traverse le vide supposé. Le gabarit grossier
                // exposerait la même pièce à cette coupe.
                blocked.add(item.id)
            } else if (verdict === 'certified') {
                fineItems.push({ ...item, coords: part.coordinates, holes: part.holes || [] })
            } else {
                certified = false
            }
        }
        if (certified && fineSpace < space) {
            templateItems = fineItems
            templateSpace = fineSpace
        } else if (blocked.size) {
            templateItems = inputItems.filter(it => !blocked.has(it.id))
        }
    }

    // e) Items jagua + aire totale (shoelace = aire shapely, anneaux simples).
    const jaguarItems = []
    let totalRequestedCount = 0
    let totalPartArea = 0
    let totalOuterArea = 0
    // §19.3 : anneaux de trou BRUTS des items dont les trous sont ouverts
    // par un canal. Sur le polygone ouvert la paroi n'existe plus sur la
    // largeur du canal : le moteur garde l'embouchure à l'export, et il a
    // besoin des anneaux d'origine pour ça. Miroir de main.py.
    const rawHolesById = new Map()
    for (const item of inputItems) {
        // P-m.1 : liste vide → [0] (miroir main.py — une liste vide passée
        // au moteur a un comportement jagua indéfini).
        const allowedOrientations = item.rotations?.length ? item.rotations : [0]
        let shapeCoords = item.coords
        if (hasHoles && item.holes?.length) {
            if (typeof deps.openHoles !== 'function') {
                throw new Error('buildLocalPayload: dep openHoles requise (instance à trous)')
            }
            const opened = await deps.openHoles(item.coords, item.holes, space)
            shapeCoords = opened.ring
            rawHolesById.set(item.id, item.holes.map((ring) => ring.map(([x, y]) => [x, y])))
        }
        jaguarItems.push(buildItem(item.id, item.count, shapeCoords, allowedOrientations))
        totalRequestedCount += item.count
        // E4-a : un bloc compte son AIRE VRAIE (somme des aires nettes de
        // ses pièces, §8.1.3) — jamais celle de l'enveloppe, qui n'est que
        // la forme de collision.
        totalPartArea += (item.blockParts?.length
            ? item.blockParts.reduce((a, bp) => a + partArea(bp.coords, bp.holes), 0)
            : partArea(item.coords, item.holes)) * item.count
        // Aire ENVELOPPE (trous non déduits) : le test SPP « tout tient
        // sur une tôle » doit mesurer ce que le placement occupe —
        // l'aire nette passait à tort sur les pièces à trous (bug démo
        // 2026-08-29 : 3 tôles écrasées en 1 seule).
        totalOuterArea += ringAreaAbs(item.coords) * item.count
    }

    // SPP (une seule tôle physique = la bande, largeur minimisée) seulement
    // si le stock déclaré est UNE tôle ET que l'aire tient à 80 %. count > 1
    // → BPP : sparrow ne peut pas répartir sur plusieurs tôles, et un job
    // démo 3×3000×1500 en SPP échoue (« no feasible solution in directions
    // mode ») même quand l'aire tient statistiquement sur une tôle.
    const sheetArea = engineSheets[0].width * engineSheets[0].height
    const totalStock = sheets.reduce((n, s) => n + (Number(s.count) || 1), 0)
    // –X (left seul) = strip : on minimise la largeur même si le stock
    // déclaré est > 1 (défaut UI historique 100 tôles → BPP, packing en
    // rangées, pas un –X). Démo count=3 sans left-only reste BPP.
    const leftOnly = Array.isArray(directions)
        && directions.length === 1
        && directions[0] === 'left'
    // Plan 2026-09-05 §1.2a : choix bande/multi-tôles sur l'aire GONFLÉE
    // par l'espacement (Minkowski — miroit main.py) ; l'aire nue
    // faisait partir des jobs infaisables en bande mono-tôle.
    const { capacityReport, inflatedArea, sheetUsableArea } = await import('./capacityClient')
    // Capacité sur les tôles MOTEUR, sans option de bord : à d ≠ 0 la tôle
    // moteur porte déjà la distance au bord (miroir exact du moteur).
    const capacitySheetsOf = (list, withSplit = false) => (hasShaped
        ? list.map((s) => (s.shaped
            ? {
                width: s.width,
                height: s.height,
                count: s.count,
                usableAreaMm2: s.shaped.usableAreaMm2,
                perimeterMm: s.shaped.perimeterMm,
                ...(withSplit ? perimeterSplitOf(s.shaped) : {}),
            }
            : s))
        : list)
    // Remplissage maximum : la capacité se juge sur les fiches FIXES seulement
    // (la quantité d'une fiche cochée n'est pas une demande).
    const capParts = inputItems
        .filter((it) => !it.maxFill)
        .map((it) => ({ coords: it.coords, count: it.count || 0, rotations: it.rotations }))
    const cap = capacityReport(capParts, capacitySheetsOf(engineSheets), space)
    // Plan 2026-09-05 §1.2a (défense navigateur) : refus AVANT le calcul
    // — quelques millisecondes au lieu de 4 min de wasm, aucune pose
    // invalide, les trois leviers partent avec l'erreur (local-fail →
    // bandeau UI). Miroir du 422 serveur.
    let pendingCapacity = null
    if (cap && cap.refused) {
        const totalMax = Object.values(cap.maxPartsAtSpacing || {})
            .reduce((n, v) => n + Number(v || 0), 0)
        // Levier « espacement max » : à distance au bord réglée, il se cherche
        // à BORD FIXE (vraies tôles + option de bord, interne = demandé + marge) ;
        // sur la tôle moteur, il ferait bouger le bord avec l'espacement.
        const lever = edgeShift === 0
            ? cap
            : (capacityReport(capParts, capacitySheetsOf(sheets, true), space, { edge: requestedEdge + curveMargin0 }) || cap)
        const err = new Error('capacity_exceeded')
        err.__unfit = {
            reason: 'capacity',
            ratio: cap.ratio,
            sheetsNeeded: cap.sheetsNeeded,
            maxPartsAtSpacing: totalMax,
            // Sortie : l'espacement max est dit en espacement DEMANDÉ.
            ...userMaxSpacing(
                lever.maxSpacingForFitMm,
                curveMargin,
                zeroSpacingMargin,
            ),
        }
        // Au-delà du seuil statistique, un motif répété peut encore tenir.
        // Seul le calcul local qui fera vérifier ce motif dans le worker de
        // finalisation peut différer le refus. Ne jamais lancer les walks.
        const canTrySeries = deps.trySeriesOnRefusal && cap.ratio <= 1
            && totalRequestedCount > REPACK_MAX_PARTS && sheets.length === 1
            && !hasShaped && !hasUnlimited && !maxFillOn && !touchingCircleLayouts
            && requestedEdge >= 0 && !reserveNotes.length && !activeFiles.some(f => f.polylineArcs)
            && !inputItems.some(it => it.block || it.blockParts?.length || it.holes?.length)
        if (!canTrySeries) throw err
        pendingCapacity = err.__unfit
    }
    const totalInflated = inputItems.reduce(
        (n, it) => n + inflatedArea(it, space) * (it.count || 0), 0)
    // Tôle importée : TOUJOURS le chemin multi-tôles (BPP), même à une seule
    // tôle de stock 1 — la bande SPP est un rectangle, elle ne sait pas
    // éviter une zone interdite ni suivre un contour.
    // Remplissage maximum : multi-tôles forcé (le mode bande doit tout poser et
    // n'a pas de borne dure).
    let isSpp = !touchingCircleLayouts && !hasShaped
        && !maxFillOn
        && sheets.length === 1
        && totalPartArea > 0
        && totalInflated <= sheetArea * SPP_MAX_AREA_RATIO
        && (totalStock === 1 || leftOnly)

    // Garde #2b, lot J7-a (étude §9.69) : une bande initiale DÉGÉNÉRÉE
    // (aire enveloppe / hauteur ≤ espacement) ne REFUSE plus la tâche —
    // elle la bascule en MULTI-TÔLES (BPP) : le constructif place dans des
    // tôles entières, il n'a pas de bande à initialiser puis déflater de
    // space/2. C'est le cas d'une PIÈCE SEULE petite sur une grande tôle
    // (mesuré : 1 000 × 1 250 au kerf 1,5 ⇒ espacement 4, toute pièce de
    // moins de 5 000 mm² était refusée, et le conseil « ajoutez du stock »
    // était sans effet — le mode bande reste bande tant que la direction
    // est gauche seule). Décision de PAYLOAD : moteur, wasm et benchmarks
    // intacts. La bascule se déclenche EXACTEMENT sur la condition qui
    // refusait avant : tout job qui passait garde un payload identique
    // (verrous : la suite SPP/BPP et les goldens de replay ci-dessous).
    const stripTooNarrow = isSpp && space > 0
        && totalOuterArea / engineSheets[0].height <= space
    if (stripTooNarrow) isSpp = false

    let instance
    let containerMapBack = null
    let shapedSheets = null
    let maxStripWidth
    // Distance au bord : repère RÉEL de chaque conteneur moteur (indexé comme
    // instance.bins ; une seule entrée en bande). Rempli seulement à d ≠ 0.
    let sheetFrames = null
    // Ids moteur des conteneurs illimités ; null sans tôle illimitée.
    let unlimitedBins = null
    if (isSpp) {
        instance = { name, items: jaguarItems, strip_height: engineSheets[0].height }
        maxStripWidth = engineSheets[0].width
        if (edgeShift !== 0) sheetFrames = [sheetFrameOf(sheets[0])]
        // La bande est l'unique conteneur (0) de l'unique tôle.
        if (hasUnlimited) unlimitedBins = [0]
    } else {
        // C13 (audit 2026-09-03) : jagua exige des ids CONSECUTIFS —
        // une tôle `count: 0` au milieu cassait l'import. Formats vides
        // filtrés ; containerMapBack (UNIQUEMENT si filtrage, parité exacte
        // du payload sinon) retraduit les container_id moteur vers les ids
        // de formats d'origine (miroir main.py).
        const nonEmpty = engineSheets
            .map((s, i) => ({ ...s, formatId: i }))
            .filter((s) => (Number(s.count) || 0) > 0)
        // V11 (vérif 2026-09-04) : coût ∝ surface (round(aire/aire_min × 100)),
        // miroir main.py — min(cost, loss) à l'ouverture choisit la plus
        // petite tôle qui admet l'item.
        // Tôle importée : l'aire UTILE (contour moins zones interdites) fait le
        // coût, comme width × height pour un rectangle.
        const binArea = (s) => (s.shaped ? s.shaped.usableAreaMm2 : Number(s.width) * Number(s.height))
        // Aire utile d'une tôle importée nulle ou non finie : aucun coût
        // fini n'existe (division par zéro) — arrêt avant tout moteur.
        if (nonEmpty.some((s) => s.shaped && !(Number.isFinite(binArea(s)) && binArea(s) > 0))) {
            throw new Error('sheet_shape_missing')
        }
        const minArea = Math.min(...nonEmpty.map(binArea))
        const byArea = (s) => Math.max(1, Math.round(binArea(s) / minArea * 100))
        // Stock ET tôle illimitée : chaque format du stock passe en deux entrées
        // (première tôle, puis le reste), les illimitées coûtent plus que tout le
        // stock (`stockPriorityBins`). Sinon les conteneurs d'avant. `binSheets`
        // suit les conteneurs moteur : son rang EST l'id moteur, `formatId` le
        // format de réglage.
        const priority = hasUnlimited
            ? stockPriorityBins(nonEmpty.map((s) => ({ ...s, unlimited: unlimited[s.formatId], area: binArea(s) })))
            : null
        const binSheets = priority || nonEmpty.map((s) => ({ ...s, cost: byArea(s) }))
        instance = {
            name,
            items: jaguarItems,
            bins: binSheets.map((s, i) => ({
                ...buildBin(i, s.count, s.width, s.height, s.shaped || null),
                cost: s.cost,
            })),
        }
        if (hasUnlimited) {
            unlimitedBins = binSheets.flatMap((s, i) => (unlimited[s.formatId] ? [i] : []))
        }
        if (hasShaped) {
            // Toujours la VRAIE tôle (aires, densité, forme livrée) : à d ≠ 0 le
            // moteur a la sienne dans `bins`, le repère réel est `sheetFrames`.
            shapedSheets = binSheets
                .map((es, i) => {
                    const s = sheets[es.formatId]
                    return s.shaped
                        ? {
                            id: i,
                            usableAreaMm2: s.shaped.usableAreaMm2,
                            perimeterMm: s.shaped.perimeterMm,
                            // Défauts dessinés seulement : la forme LIVRÉE (coupée), pour le
                            // rapport, le DXF et les dessins ; le moteur garde `bins`.
                            ...(s.shaped.deliver
                                ? { shape: { outer: s.shaped.deliver.outer, inner: s.shaped.deliver.inner } }
                                : {}),
                        }
                        : null
                })
                .filter(Boolean)
        }
        if (edgeShift !== 0) {
            sheetFrames = binSheets.map((es) => ({
                ...sheetFrameOf(sheets[es.formatId]),
                // Contour rentré qui se coupe en morceaux : le plus grand est gardé
                // (prudent), l'aire perdue est dite.
                ...(es.shaped?.lostAreaMm2 > 0 ? { offsetLostAreaMm2: es.shaped.lostAreaMm2 } : {}),
            }))
        }
        // Dès qu'un id moteur diffère de son format (format vide filtré, ou stock
        // mis devant et coupé en deux).
        containerMapBack = binSheets.length !== sheets.length || binSheets.some((s, eid) => s.formatId !== eid)
            ? binSheets.map((s, eid) => [eid, s.formatId])
            : null
        maxStripWidth = undefined
    }

    // D-MOT-16 : trous d'abord (SPP et BPP, pièces mixtes). Packer générique
    // + repli J-085. Ids RÉINDEXÉS 0..n-1 (piège #3b).
    let meta = null
    let solveInstance = instance
    // §19.3 : hôtes dont la réduction ferme les trous (donc sans canal).
    const closedHostIds = new Set()
    // Remplissage maximum, trous remplis par blocs : un gabarit par type de pièce à trou
    // (ids d'origine, repère de l'hôte) et sa forme pour le moteur (ids de l'instance résolue).
    let blockPlans = []
    const blocks = []
    if (canFillHoles) {
        const { planHoleFills, planClosedHoleFills, reduceForSolve, relativeFillRotations } = await import('./localBridge')
        let packs = null
        try {
            packs = hasHoles ? planHoleFills(inputItems, space) : planClosedHoleFills(templateItems, templateSpace)
        } catch {
            packs = null
        }
        // Repli test/prod : si le packer JS n'a rien et qu'une dep pinwheel
        // est fournie, tenter le chemin 1+1 historique (stubs de test).
        if (hasHoles && !packs && typeof deps.pinwheelCapacity === 'function') {
            // Une fiche cochée n'est ni hôte ni pièce de remplissage.
            const hosts = inputItems.filter((it) => it.holes?.length && !it.maxFill)
            // E4-a : un bloc n'est jamais candidat au remplissage (§8.1.4).
            const fills = inputItems.filter((it) => !it.holes?.length && !it.block && !it.maxFill)
            if (hosts.length === 1 && fills.length === 1) {
                const hostItem = hosts[0]
                const fillItem = fills[0]
                const fillRotations = relativeFillRotations(hostItem, fillItem)
                const allowedRots = PINWHEEL.filter((r) => fillRotations.includes(r))
                const ringRotations = []
                for (const ring of hostItem.holes) {
                    if (!allowedRots.length) break
                    const res = await deps.pinwheelCapacity(ring, fillItem.coords, space, allowedRots)
                    ringRotations.push((res?.rotations || []).filter(r => allowedRots.includes(r)))
                }
                const capacity = ringRotations.reduce((n, rr) => n + rr.length, 0)
                const full = ringRotations.length > 0
                    && ringRotations.every((rr) => rr.length === allowedRots.length)
                if (capacity && full) {
                    const { slots } = metaSlots(inputItems, hostItem.id, fillItem.id, capacity)
                    const cxcy = (ring) => {
                        let sx = 0; let sy = 0
                        for (const p of ring) { sx += p[0]; sy += p[1] }
                        return [sx / ring.length, sy / ring.length]
                    }
                    const area = (fillItem.coords || []).reduce((a, p, i, arr) => {
                        const q = arr[(i + 1) % arr.length]
                        return a + p[0] * q[1] - q[0] * p[1]
                    }, 0)
                    const fillArea = Math.abs(area) * 0.5
                    packs = slots.map((k) => {
                        const poses = []
                        let left = k
                        for (let ri = 0; ri < hostItem.holes.length && left > 0; ri++) {
                            const [cx, cy] = cxcy(hostItem.holes[ri])
                            for (const rot of ringRotations[ri] || []) {
                                if (left <= 0) break
                                poses.push({ fillId: fillItem.id, rot, lx: cx, ly: cy, area: fillArea })
                                left -= 1
                            }
                        }
                        return { hostId: hostItem.id, fills: poses }
                    })
                }
            }
        }
        if (packs) {
            // §19.3 : les hôtes pré-remplis sont résolus TROUS FERMÉS
            // (piège #3b) — on retient lesquels pour ne pas leur attacher
            // d'anneaux bruts. Miroir de main.py.
            for (const p of packs) {
                if (p?.fills?.length) closedHostIds.add(p.hostId)
            }
            const reduced = reduceForSolve(inputItems, jaguarItems, packs, space)
            meta = reduced.meta
            if (reduced.reduced.length) {
                solveInstance = isSpp
                    ? { name, items: reduced.reduced, strip_height: engineSheets[0].height }
                    : { name, items: reduced.reduced, bins: instance.bins }
            } else {
                meta = null
            }
        }
    }

    // Les gabarits utilisent les vrais anneaux, même lorsque le jeu scelle les canaux.
    // Les hôtes ci-dessus sont ceux des paquets (types servis : un seul mécanisme par type).
    // Pour les autres hôtes, un gabarit rempli de pièces cochées : l'hôte est FERMÉ sur place
    // (même item, même id, même demande, aucun item de plus) et l'orchestrateur déplie le
    // gabarit après chaque sous-calcul. Sans fiche cochée, rien de ce bloc ne s'exécute.
    if (maxFillOn && canFillHoles) {
        const { planBlockTemplates } = await import('./localBridge')
        try {
            blockPlans = planBlockTemplates(templateItems, templateSpace, {
                exact: maxFillExact,
                packedHostIds: new Set(closedHostIds),
            })
        } catch {
            blockPlans = []
        }
        if (blockPlans.length) {
            const idMap = Array.isArray(meta?.idMap) ? meta.idMap : null
            const resolved = (oldId) => (idMap ? idMap.indexOf(oldId) : oldId)
            const items = solveInstance.items.slice()
            const kept = []
            for (const plan of blockPlans) {
                const hostItemId = resolved(plan.hostId)
                const fills = plan.fills.map((f) => ({
                    itemId: resolved(f.fillId), partId: f.fillId, rot: f.rot, lx: f.lx, ly: f.ly,
                }))
                if (hostItemId < 0 || fills.some((f) => f.itemId < 0)) continue
                const host = inputItems.find((it) => it.id === plan.hostId)
                // Le contour extérieur seul, comme les hôtes fermés de la réduction : l'entrée garde
                // son id, ses rotations (toutes celles de l'hôte) et sa demande.
                items[hostItemId] = { ...items[hostItemId], shape: { type: 'simple_polygon', data: host.coords } }
                closedHostIds.add(plan.hostId)
                blocks.push({ hostItemId, hostPartId: plan.hostId, fills })
                kept.push(plan)
            }
            blockPlans = kept
            if (blocks.length) solveInstance = { ...solveInstance, items }
        }
    }

    // h) Seed déterministe (instance + espacement + budget — la config est
    //    EXCLUE : un A/B à seed égal reste possible, piège #17).
    //    Remplissage maximum : le budget est celui du palier (600, 300, 180 s), que les
    //    sous-calculs n'utilisent pas ; il est remplacé par une marque fixe pour que tous
    //    les paliers aient la même graine, donc le même résultat (point 13 du 28/11).
    const seed = await deterministicSeed({
        instance: solveInstance,
        space,
        budget: maxFillOn ? 'maxFill' : timeBudgetSec,
    })

    // g) engineConfig (miroir de build_engine_config). Profil navigateur
    //    mono-walk (#14c) : wasm n'a AUCUN thread OS — le multi-start y
    //    serait séquentiel, temps mur multiplié sans gain de qualité.
    const placedVertices = inputItems.reduce(
        (n, it) => n + ((it.coords?.length || 0) + (it.holes || []).reduce((a, h) => a + h.length, 0)) * (it.count || 1),
        0,
    )
    const engineConfig = {
        time_budget_sec: timeBudgetSec,
        prng_seed: seed,
        n_alternatives: nAlternatives,
        poly_simpl_tolerance: 0.001,
        min_item_separation: space > 0 ? space : null,
        // null explicite : désactive la fermeture de concavités (elle
        // refermerait les canaux des pièces à trous).
        narrow_concavity_cutoff: hasHoles ? null : [0.01, 0.01],
        live_events: true,
        n_workers: Math.trunc(Number(profile.nWorkers ?? 1)),
        // Q-m.2 : clamp bas — 0 fait paniquer move_items_multi côté Rust.
        separator_workers: Math.max(1, Math.trunc(Number(profile.separatorWorkers ?? 1))),
        plateau_patience_sec: adaptivePlateauPatienceSec(
            timeBudgetSec, totalRequestedCount, placedVertices, hasHoles,
        ),
    }
    if (isSpp) engineConfig.max_strip_width = maxStripWidth
    if (directions) engineConfig.biases = directions
    // Tôle importée : la finition de la tôle partielle (bpp/mod.rs::
    // finish_partial_sheet) refait la dernière tôle en bande dans son
    // RECTANGLE englobant — hors contour, dans les zones interdites. Éteinte
    // ici ; localPool la garde éteinte pour les walks ET pour la fusion.
    // Remplissage maximum : plus de tôle partielle, et la finition ignore les trous.
    if (hasShaped || maxFillOn) engineConfig.finish_partial_sheet = false
    // §19.3 : indexé par l'id de l'instance RÉSOLUE. Si la réduction J-085
    // a réindexé (meta.idMap : nouvel id → id d'origine), les clés suivent
    // — sinon un trou serait gardé sur la mauvaise pièce (piège #3b).
    if (rawHolesById.size) {
        const idMap = Array.isArray(meta?.idMap) ? meta.idMap : null
        const rawHoles = {}
        if (idMap) {
            idMap.forEach((oldId, newId) => {
                if (closedHostIds.has(oldId)) return
                const rings = rawHolesById.get(oldId)
                if (rings?.length) rawHoles[String(newId)] = rings
            })
        } else {
            for (const [id, rings] of rawHolesById) {
                if (closedHostIds.has(id)) continue
                if (rings?.length) rawHoles[String(id)] = rings
            }
        }
        if (Object.keys(rawHoles).length) engineConfig.raw_holes = rawHoles
    }

    // i) parts du payload : coords/holes SIMPLIFIÉS (jamais les anneaux à
    //    canal), couleur d'affichage, handles DXF (exports copient par
    //    handle) — mêmes données que la finalisation serveur.
    //    V10 (vérif 2026-09-04) : ROTATIONS PAR PART — en J-090 (projet
    //    100 % client, le mode de l'utilisateur), partRotations retombait
    //    sur l'instance RÉDUITE (ids réindexés, piège #3b) : le lattice ne
    //    recevait qu'une rotation et posait en grille bbox 2× moins dense
    //    que le serveur (front 628 contre 437 au banc space 0).
    const parts = inputItems.map((it) => ({
        id: it.id,
        file_slug: it.file_slug,
        handles: it.handles || [],
        color: it.color,
        coords: it.coords,
        holes: it.holes || [],
        count: it.count || 0,
        rotations: it.rotations?.length ? it.rotations : [0],
        // E4-a : ADDITIF, uniquement pour les items blocs — la géométrie
        // vraie de chaque pièce (coords/holes/couleur), pour l'aire du
        // rapport, le SVG et la densité live. Un payload sans bloc ne
        // porte pas ces clés : bit-identique à avant.
        ...(it.block ? { block: it.block, blockParts: it.blockParts } : {}),
    }))

    // Both disk searches need the DXF circle, not a radius inferred from the polygon.
    const fixedDiskJob = !maxFillOn && hasShaped && !hasUnlimited && totalStock === 1
        && requestedSpace > 0 && totalRequestedCount <= MAX_RELAXATION_DISKS
        && directions?.length === 1 && nAlternatives === 1 && inputItems.length > 1
    let circles = null
    if ((fixedDiskJob || maxFillOn) && spacingGeometry && !maxFillExact && !meta && !blocks.length) {
        const fileBySlug = new Map(activeFiles.map(f => [f.slug, f]))
        const active = inputItems.filter(it => it.count > 0)
        const entries = active.map(it => {
            const c = solidSourceCircle(it, fileBySlug.get(it.file_slug), spacingGeometry.entityIndex)
            return c && [it.id, { id: it.id, x: c.c[0], y: c.c[1], r: c.r, rotation: it.rotations?.[0] ?? 0 }]
        })
        if (entries.length && entries.every(Boolean)) circles = Object.fromEntries(entries)
    }

    // Remplissage maximum : borne d'aire N_ub et ce dont l'orchestrateur a besoin.
    let maxFill = null
    if (maxFillOn) {
        // Déduire les trous accessibles par canal ou par gabarit. Sinon l'aire
        // des pièces logées dans l'hôte serait comptée deux fois dans la borne.
        const netOf = (it) => netInflatedArea(it.coords, hasHoles || closedHostIds.has(it.id) ? it.holes : [], space)
        // Aire utile du stock : tôles du MOTEUR, comme la capacité.
        const usableOf = (s) => (s.shaped
            ? Math.max(0, Number(s.shaped.usableAreaMm2) - (Number(s.shaped.perimeterMm) || 0) * space / 2)
            : sheetUsableArea(s.width, s.height, space))
        const usable = engineSheets.reduce((n, s) => n + usableOf(s) * (Number(s.count) || 0), 0)
        let fixedArea = 0
        let fixedDemand = 0
        let perLot = 0
        let ratioSum = 0
        for (const it of inputItems) {
            if (it.maxFill) {
                perLot += netOf(it) * it.count
                ratioSum += it.count
            } else {
                fixedArea += netOf(it) * (it.count || 0)
                fixedDemand += it.count || 0
            }
        }
        // Plafond de 10 000 : il compte les pièces LIVRÉES, pas la demande du moteur. Avec des blocs, un
        // lot livre en plus les pièces des gabarits des hôtes cochés au-delà de la proportion de leur fiche
        // (hors exact : en exact, jamais plus que la demande) ; les hôtes fixes livrent F x leur gabarit.
        let deliveredRatio = ratioSum
        let deliveredFixed = fixedDemand
        if (blockPlans.length) {
            const byId = new Map(inputItems.map((it) => [it.id, it]))
            const perFill = new Map()
            for (const plan of blockPlans) {
                const host = byId.get(plan.hostId)
                if (!host.maxFill) {
                    // Exact : ces pièces comptent dans N x p_f de leur fiche (l'excédent est rogné),
                    // elles ne s'ajoutent pas à la part fixe.
                    if (!maxFillExact) deliveredFixed += (host.count || 0) * plan.fills.length
                } else if (!maxFillExact) {
                    for (const f of plan.fills) perFill.set(f.fillId, (perFill.get(f.fillId) || 0) + (host.count || 0))
                }
            }
            for (const [fillId, total] of perFill) deliveredRatio += Math.max(0, total - (byId.get(fillId)?.count || 0))
        }
        const { nUb, ceilingHit } = maxFillAreaBound({
            usable, fixed: fixedArea, per: perLot, fixedDemand: deliveredFixed, maxTotal: MAX_FILL_TOTAL_CEILING, ratioSum: deliveredRatio,
        })
        // Ids de l'instance RÉSOLUE (réduction J-085 : meta.idMap, nouvel id -> id d'origine).
        const idMap = Array.isArray(meta?.idMap) ? meta.idMap : null
        const engineIds = idMap ? idMap.map((oldId, newId) => [newId, oldId]) : inputItems.map((it) => [it.id, it.id])
        const closedOuterById = {}
        for (const [newId, oldId] of engineIds) {
            const it = inputItems.find((x) => x.id === oldId)
            if (it) closedOuterById[String(newId)] = it.coords.map((p) => [p[0], p[1]])
        }
        maxFill = {
            exact: maxFillExact,
            nUb,
            ceilingHit,
            fiches: tickedFiles.map((f) => {
                const own = inputItems.filter((it) => it.maxFill && it.file_slug === f.slug)
                const ownIds = new Set(own.map((it) => it.id))
                return {
                    slug: f.slug,
                    proportion: maxFillRatioOf(f),
                    ...(Number.isSafeInteger(Number(f.maxFillPriority)) && Number(f.maxFillPriority) > 0
                        ? { priority: Number(f.maxFillPriority) } : {}),
                    itemIds: engineIds.filter(([, oldId]) => ownIds.has(oldId)).map(([newId]) => newId),
                    partIds: own.map((it) => it.id),
                }
            }),
            closedOuterById,
            ...(circles ? { circles } : {}),
            // Gabarits des hôtes fermés sur place (absent sans gabarit : payload d'avant à l'octet).
            ...(blocks.length ? { blocks } : {}),
        }
    }

    const payload = {
        problem: isSpp ? 'spp' : 'bpp',
        instance: solveInstance,
        meta,
        engineConfig,
        // Espacement demandé par l'utilisateur, HORS engineConfig (qui porte
        // l'interne) : seuil de la vérification et tout ce qui est affiché.
        requestedSpace,
        ...(activeFiles.some(f => f.polylineArcs) ? { polylineArcs: true } : {}),
        // Réserve encore nécessaire à 0 mm, pour le levier d'un résultat partiel.
        ...(zeroSpacingMargin > 0 ? { zeroSpacingMargin } : {}),
        ...(touchingCircleLayouts ? { touchingCircleLayouts } : {}),
        ...(fixedDiskJob && circles ? { fixedCircles: circles } : {}),
        parts,
        // V15 (vérif 2026-09-04) : containerMapBack à la RACINE du payload
        // (dans `instance` il était hashé dans le seed ET envoyé au wasm).
        ...(containerMapBack ? { containerMapBack } : {}),
        // V10 (vérif 2026-09-04) : hasHoles ÉNUMÉRABLE dans le payload —
        // même contrat que le localPayload serveur (D7). Le hasHoles du
        // build (canaux/canal scellé) est déjà calculé plus haut ; sans
        // lui, holesGateOpen retombait sur fillHoles seul en J-090.
        hasHoles,
        fillHoles: Boolean(fillHoles),
        outputUnit,
        addOutShape,
        // Tôle importée : quels conteneurs (id moteur) ne sont pas des
        // rectangles. ADDITIF — la clé n'existe pas pour un job rectangulaire.
        // Les passes qui posent ou déplacent des pièces en croyant la tôle
        // pleine (grille, bandes résiduelles) la lisent pour s'abstenir.
        ...(shapedSheets?.length ? { shapedSheets } : {}),
        // Remplissage maximum (clé absente sans fiche cochée) : lu par l'orchestrateur
        // et par la passe des trous.
        ...(maxFill ? { maxFill } : {}),
        // Tôle illimitée (clé absente sinon) : ids moteur des conteneurs
        // illimités. Les passes d'après-calcul tiennent le stock devant, le
        // rapport dit l'origine de chaque tôle. Hors du seed et du moteur.
        ...(unlimitedBins ? { stockPriority: { unlimitedBins } } : {}),
        // Lot J4 — constats de réserve d'amorce. ADDITIF et vide pour tout
        // job sans `.job` : le champ n'existe même pas, donc rien ne change
        // pour les jobs ordinaires ni pour les anciens résultats relus.
        ...(reserveNotes.length ? { leadInReserve: reserveNotes } : {}),
        // Distance au bord (d ≠ 0 seulement — aucune clé sinon) : bord DEMANDÉ
        // (mm), décalage moteur d, et le repère RÉEL de chaque conteneur moteur
        // (vraies dimensions ; vrais anneaux d'une tôle importée). Une pose
        // moteur (x, y) vaut (x + d, y + d) sur la vraie tôle. `edgeAppliedMm` :
        // seulement quand le décalage vers l'extérieur d'une tôle importée a été
        // raccourci (bord effectivement tenu, mm), pour le dire à l'écran.
        ...(edgeShift !== 0
            ? { requestedEdge, edgeShift, sheetFrames, ...(edgeAppliedMm !== null ? { edgeAppliedMm } : {}) }
            : {}),
    }
    // Fermer tous les exemplaires d'un cadre après un préremplissage
    // partiel peut condamner assez de place pour ouvrir une deuxième tôle.
    // Garder aussi le problème original, avec ses propres ids et canaux.
    // Limiter l'essai aux lots où les cavités représentent au moins 5 %
    // d'une tôle et où la matière, jeu compris, laisse une marge de recherche.
    let openStrip = null
    if (!isSpp && hasHoles && !maxFillOn && !hasShaped && !edgeShift && !hasUnlimited
        && !reserveNotes.length && sheets.length === 1 && totalStock > 1 && timeBudgetSec >= 10
        && totalPartArea > 0 && totalPartArea <= sheetArea * SPP_MAX_AREA_RATIO
        && totalOuterArea - totalPartArea >= sheetArea * 0.05
        && !inputItems.some(it => it.block || it.blockParts?.length)) {
        const netArea = inputItems.reduce((sum, it) =>
            sum + netInflatedArea(it.coords, it.holes || [], space) * it.count, 0)
        if (netArea <= sheetArea * 0.9) {
            openStrip = {
                instance: { name, items: jaguarItems, strip_height: engineSheets[0].height },
                maxWidth: engineSheets[0].width,
                rawHoles: Object.fromEntries(rawHolesById),
            }
        }
    }
    // Enveloppe de l'anneau ORIGINAL de chaque pièce simple (id -> anneau) : à part
    // du payload (la parité exacte avec le payload du worker Python ne doit pas
    // bouger) ; `attachRingHulls` la pose sur `payload.parts` pour le CSV des positions.
    const ringHulls = {}
    for (const it of inputItems) if (it.ringHull) ringHulls[it.id] = it.ringHull
    return {
        // Reference cuts use the original imported rings, before simplification,
        // hole filling, block hulls or SheetCam lead-in allowances.
        cutSources: Object.fromEntries((files || []).map(file => [file.slug, {
            tol: 0.01,
            parts: (file.parts || []).map(({ coordinates, holes, handles }) => ({
                coordinates, holes: holes || [], handles: handles || [],
            })),
        }])),
        payload,
        ...(pendingCapacity ? { pendingCapacity } : {}),
        ...(openStrip ? { openStrip } : {}),
        seed,
        itemMap,
        ringHulls,
        // Référence locale, hors payload, graine et message au Worker.
        // Quantités illimitées résolues et dimensions des contours relus.
        placementSheets: sheets,
    }
}

/** Après un item_unplaceable, la cible a déjà été remappée vers le fichier
 * d'origine. Ne jamais utiliser un id réduit pour indexer payload.parts. */
export function diagnoseUnplaced(target, itemMap, payload, sheets) {
    const entry = itemMap?.find(e => e.slug === target.slug && e.part === target.part)
    if (!entry || !sheets) return null
    const item = payload.parts?.find(p => p.id === entry.id)
    const space = payload.requestedSpace
    return placementDiagnostic(item, target, sheets, {
        space, edge: payload.requestedEdge ?? space,
        margin: (payload.engineConfig.min_item_separation ?? 0) - space,
    }, rotatedBBoxSize)
}

/** Pose `ringHull` sur les pièces simples d'un payload (additif, projet « Cet
 * appareil » seulement) ; les pièces d'un bloc portent la leur dans `blockParts`. */
export function attachRingHulls(payload, ringHulls) {
    for (const p of payload?.parts || []) {
        const hull = ringHulls?.[p.id]
        if (hull && !p.blockParts?.length) p.ringHull = hull
    }
    return payload
}
