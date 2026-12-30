import { convexHullRing } from '../composables/localPayloadBuilder' // relatif : en vitest, `~` = racine du dépôt
import { ringBbox } from './sheetShape'

/**
 * Deux nombres par pièce pour l'estimation de la page : aire et périmètre du
 * contour EXTÉRIEUR (trous non déduits), comme ce que le calcul donne à
 * `inflatedArea`. Mesurés sur l'anneau BRUT : le calcul le simplifie d'abord
 * (écart d'un cheveu), mais cette simplification coûte des secondes sur des
 * centaines de pièces détaillées, et ceci tourne à chaque chargement.
 */

function ringMeasures(ring) {
    let twice = 0
    let perimeter = 0
    for (let i = 0; i < ring.length; i++) {
        const [x1, y1] = ring[i]
        const [x2, y2] = ring[(i + 1) % ring.length]
        twice += x1 * y2 - x2 * y1
        perimeter += Math.hypot(x2 - x1, y2 - y1)
    }
    return { outlineAreaMm2: Math.abs(twice) / 2, outlinePerimeterMm: perimeter }
}

const usable = (ring) => Array.isArray(ring) && ring.length >= 3
    && ring.every((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))

// Ne jamais déduire une ouverture irrégulière sur la seule foi de sa boîte.
// Les petits écarts de discrétisation des cercles restent admissibles ici.
function openingNumbers(ring) {
    if (!usable(ring)) return null
    const [x0, y0, x1, y1] = ringBbox(ring)
    const width = x1 - x0
    const height = y1 - y0
    if (!(width > 0 && height > 0)) return null
    const { outlineAreaMm2: area, outlinePerimeterMm: perimeter } = ringMeasures(ring)
    const box = Math.abs(area / (width * height) - 1) < 1e-6
        && Math.abs(perimeter / (2 * (width + height)) - 1) < 1e-6
    const round = Math.abs(width / height - 1) < 0.01 && 4 * Math.PI * area / (perimeter * perimeter) > 0.995
    return box || round ? { width, height, area, perimeter, round } : null
}

/** Nombres d'une pièce seule, ou null si son anneau est illisible (le repli reste la boîte). */
export function partOutlineNumbers(ring, holes) {
    if (!usable(ring)) return null
    const m = ringMeasures(ring)
    if (!(m.outlineAreaMm2 > 0)) return null
    const openings = Array.isArray(holes) ? holes.map(openingNumbers).filter(Boolean) : []
    if (openings.length) m.openings = openings
    return m
}

/** Nombres d'un bloc : l'enveloppe convexe de tous ses anneaux, à leur place réelle
 * (l'item unique que le calcul pose pour une fiche à plusieurs pièces). */
export function blockOutlineNumbers(rings) {
    const lists = (rings || []).filter(usable)
    if (lists.length < 2) return null
    const hull = convexHullRing(lists.flat())
    if (hull.length < 4) return null
    const m = ringMeasures(hull)
    return m.outlineAreaMm2 > 0 ? m : null
}
