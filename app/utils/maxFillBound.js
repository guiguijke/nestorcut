/**
 * Remplissage maximum : borne d'aire N_ub (nombre de lots au plus). Module PUR,
 * sans dépendance : lu par le constructeur du payload (et plus tard par l'estimation de la page).
 *
 * Un lot = une fois les proportions de toutes les fiches cochées. Aucun
 * placement ne peut dépasser ce que l'aire permet :
 *
 *   N_ub = floor((aire utile du stock - aire nette des fiches fixes)
 *                / aire nette d'un lot)
 *
 * Toutes les aires sont GONFLÉES par l'espacement et NETTES (trous déduits) :
 * un trou d'hôte fixe peut rester ouvert et recevoir une pièce cochée.
 */

function ringArea(coords) {
    let a = 0
    const n = coords.length
    for (let i = 0; i < n; i++) {
        const [x1, y1] = coords[i]
        const [x2, y2] = coords[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    }
    return Math.abs(a) / 2
}

function ringPerimeter(coords) {
    let p = 0
    const n = coords.length
    for (let i = 0; i < n; i++) {
        const [x1, y1] = coords[i]
        const [x2, y2] = coords[(i + 1) % n]
        p += Math.hypot(x2 - x1, y2 - y1)
    }
    return p
}

/**
 * Aire gonflée NETTE d'une pièce : formule de `inflatedArea`
 * (capacityClient) sur le contour extérieur, moins l'aire BRUTE des trous.
 * `holes` : anneaux de trou non gonflés (peut être vide ou absent).
 */
export function netInflatedArea(outer, holes, space) {
    const s = Math.max(0, Number(space) || 0)
    if (!Array.isArray(outer) || outer.length < 3) return 0
    const gross = ringArea(outer) + ringPerimeter(outer) * s / 2 + Math.PI * s * s / 4
    const holeArea = (holes || []).reduce((n, ring) => n + (Array.isArray(ring) && ring.length >= 3 ? ringArea(ring) : 0), 0)
    return Math.max(0, gross - holeArea)
}

/**
 * @param {object} a
 * @param {number} a.usable      aire utile totale du stock (mm²)
 * @param {number} a.fixed       aire gonflée nette des fiches fixes x leur quantité
 * @param {number} a.per         aire gonflée nette d'UN lot (somme fiche cochée x proportion)
 * @param {number} a.fixedDemand pièces fixes demandées au moteur
 * @param {number} a.maxTotal    plafond de la demande totale du moteur
 * @param {number} [a.ratioSum]  somme des proportions (pièces cochées par lot), 1 par défaut
 * @returns {{ nUb: number, ceilingHit: boolean }}
 */
export function maxFillAreaBound({ usable, fixed, per, fixedDemand, maxTotal, ratioSum = 1 }) {
    if (!(per > 0)) return { nUb: 0, ceilingHit: false }
    const byArea = Math.max(0, Math.floor((usable - fixed) / per + 1e-9))
    const byCeiling = Math.max(0, Math.floor((maxTotal - fixedDemand) / Math.max(1, ratioSum)))
    return byArea > byCeiling ? { nUb: byCeiling, ceilingHit: true } : { nUb: byArea, ceilingHit: false }
}
