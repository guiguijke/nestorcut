/**
 * Mise en page du rapport de résultat (logique pure, testée en node).
 */

import { fmtLengthValue, unitLabel } from './units.js'

const NBSP = '\u00a0'

/** La mesure du rapport prime. Les anciennes options n'indiquaient pas
 * si leur chute était réutilisable, on ne le déduit pas de l'arrondi. */
export function offcutFor(alt) {
    const measured = alt?.report?.offcut
    if (measured) return measured.areaMm2 > 1 ? measured : null
    const old = alt?.offcut
    return old?.area > 1 ? { widthMm: old.width, heightMm: old.height, areaMm2: old.area } : null
}

/** Sans locale, deux cellules numériques au point décimal pour le CSV. */
export function offcutLengths(off, unit, locale) {
    if (!off) return ['', '']
    const digits = unit === 'inch' ? 5 : 3
    return [off.widthMm, off.heightMm].map((mm) => fmtLengthValue(mm, unit, digits, locale))
}

export function fmtOffcut(off, unit, locale) {
    const [w, h] = offcutLengths(off, unit, locale)
    return `≈${NBSP}${nbspDims(w, h, unitLabel(unit))}`
}

/**
 * « 1000 × 2000 mm » dont aucun espace ne se coupe : sur un écran étroit la
 * dimension reste d'un seul tenant au lieu de se casser après le « × ».
 * @param {string} w — largeur déjà formatée (sans unité)
 * @param {string} h — hauteur déjà formatée (sans unité)
 * @param {string} unit — « mm » ou « " »
 */
export function nbspDims(w, h, unit) {
    const u = unit === '"' ? '"' : `${NBSP}${unit}`
    return `${w}${NBSP}×${NBSP}${h}${u}`
}

/**
 * La chute figure déjà dans le bloc de tête. La colonne « Chute » du tableau
 * ne sert que si elle apporte autre chose : plusieurs tôles (une chute chacune),
 * ou un rapport dont le bloc de tête n'a pas de chute à montrer.
 * @param {Array} sheets — tôles du rapport
 * @param {object|null} headOffcut — la chute montrée dans le bloc de tête
 */
export function showSheetOffcutColumn(sheets, headOffcut) {
    const list = Array.isArray(sheets) ? sheets : []
    // Tôle importée : pas de chute rectangle (choix propriétaire) — une colonne
    // où aucune tôle n'en a une ne dit rien.
    if (list.length && list.every((s) => s?.shaped)) return false
    if (list.length > 1) return true
    return !headOffcut && list.some((s) => s?.offcut)
}

/**
 * Pastille « zones interdites » d'une tôle importée : verte quand aucune pièce
 * n'y touche, rouge avec le compte des pièces fautives sinon. `null` quand le
 * rapport n'a pas de verdict de zone (job sans tôle importée, tôle sans zone,
 * forme non vérifiée) : aucune pastille plutôt qu'un vert à vide.
 * @param {object|null} report — le rapport de l'alternative (verify étalé)
 * @param {(k: string) => string} t — traduction simple
 * @param {(k: string, n: number) => string} tp — traduction avec pluriel
 */
export function zoneBadge(report, t, tp) {
    if (report?.zoneClear == null) return null
    return {
        ok: report.zoneClear,
        label: report.zoneClear ? t('report.zoneClear') : tp('report.zoneHit', report.zoneViolations || 1),
    }
}
