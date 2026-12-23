/**
 * Réglage « Rotations » : logique PURE du contrôle segmenté (1, 2, 4, 8,
 * « Autre »). Le segment ne peut pas se déduire de la valeur seule : en
 * tapant « 12 » dans le champ « Autre », le « 1 » intermédiaire est un
 * préréglage, le champ disparaissait et « 12 » devenait impossible.
 * « Autre » reste donc choisi tant que l'utilisateur y est (état collant).
 */

export { rotationAngles as buildRotationAngles } from './partSheetFit.js'

export const ROT_PRESETS = [1, 2, 4, 8]
export const ROT_MIN = 1
export const ROT_MAX = 360
export const ROT_DEFAULT = 4
/** Valeur posée quand on passe sur « Autre » depuis un préréglage (champ ouvert sur 3). */
export const ROT_OTHER_START = 3

// 360 angles occupent 1 331 caractères en JSON compact. Accepter aussi les
// espaces de présentation, tout en bornant le travail sur un fichier importé.
const MAX_ANGLE_TEXT = 4096

/** Liste explicite d'une fiche. Une erreur invalide la liste entière. */
export function parsePieceAngles(text) {
    if (typeof text !== 'string' || text.length > MAX_ANGLE_TEXT) return null
    const tokens = text.trim().replace(/\s*°/g, '°').replace(/\s*[,;]\s*/g, ',').split(/,|\s+/)
    if (tokens.some(token => !/^\d{1,3}°?$/.test(token))) return null
    const angles = tokens.map(token => Number.parseInt(token, 10))
    if (angles.some(angle => angle >= ROT_MAX)) return null
    return [...new Set(angles)]
}

/** Format projet et API. Seule l'absence de réglage autorise l'héritage. */
export function readPieceRotation(raw, { legacy = false } = {}) {
    if (typeof raw !== 'string' || raw.length > MAX_ANGLE_TEXT) return null
    let angles
    try { angles = JSON.parse(raw) } catch { return null }
    if (!Array.isArray(angles) || !angles.length || angles.length > ROT_MAX) return null
    if (!angles.every(Number.isSafeInteger)) return null
    // L'ancien format de projet acceptait des angles signés. Conserver
    // exactement les orientations équivalentes, sans ajouter le zéro.
    if (legacy) angles = angles.map(angle => ((angle % ROT_MAX) + ROT_MAX) % ROT_MAX)
    else if (angles.some(angle => angle < 0 || angle >= ROT_MAX)) return null
    return [...new Set(angles)]
}

/**
 * Valeur EFFECTIVE, celle que le serveur et le moteur utilisent (même formule
 * que nest.post.js et files.js : vide, 0 ou illisible → 4, puis 1..360).
 */
export function effectiveRotationCount(raw) {
    return Math.min(ROT_MAX, Math.max(ROT_MIN, Math.floor(Number(raw) || ROT_DEFAULT)))
}

/** « Autre » dès le chargement quand la valeur enregistrée n'est pas un préréglage. */
export function initialOtherMode(raw) {
    return !ROT_PRESETS.includes(effectiveRotationCount(raw))
}

/** Segment à afficher : « other » tant que le mode est collant, sinon d'après la valeur. */
export function rotationSegment(raw, otherMode) {
    if (otherMode) return 'other'
    const n = effectiveRotationCount(raw)
    return ROT_PRESETS.includes(n) ? n : 'other'
}

/**
 * Clic sur un segment : { otherMode, count }. `count` est undefined quand la
 * valeur enregistrée ne change pas. Un préréglage ferme « Autre » ; « Autre »
 * depuis un préréglage ouvre le champ sur 3, depuis « Autre » ne touche à rien.
 */
export function pickRotationSegment(choice, raw, otherMode) {
    if (choice !== 'other') return { otherMode: false, count: choice }
    if (otherMode || !ROT_PRESETS.includes(effectiveRotationCount(raw))) {
        return { otherMode: true, count: undefined }
    }
    return { otherMode: true, count: ROT_OTHER_START }
}
