/**
 * Remplissage maximum par fiche : les règles partagées par le magasin des
 * réglages, l'écran et la requête. Module PUR.
 *
 * Donnée : `file.ratio` (null = fiche non cochée, sinon la proportion de la
 * fiche dans un lot) et `params.maxFillExact` (« proportion exacte »).
 */

export const MAX_RATIO = 999

/** Proportion valable : entier de 1 à 999 (nombre, ou chaîne de chiffres saisie). */
export function isValidRatio(value) {
    if (typeof value === 'boolean' || value == null) return false
    if (typeof value === 'string' && !/^\d{1,4}$/.test(value.trim())) return false
    const n = Number(value)
    return Number.isInteger(n) && n >= 1 && n <= MAX_RATIO
}

/**
 * Pourquoi la case « Insérer le maximum de pièces » est inactive (null = active).
 * Même mécanique que edgeDistanceBlock : l'écran, la page et la requête le lisent.
 *  - 'demo'      : projet de démonstration ;
 *  - 'local_only': projet « Nos serveurs » (le calcul se fait dans le navigateur) ;
 *  - 'unlimited' : une tôle est en quantité illimitée (le remplissage n'aurait pas de fin).
 */
export function maxFillBlockReason({ local, isDemo, unlimited }) {
    if (isDemo) return 'demo'
    if (!local) return 'local_only'
    if (unlimited) return 'unlimited'
    return null
}

/**
 * La carte qui affiche en clair la raison de la case grisée (les autres la gardent hors
 * écran pour leur aria-describedby). `entries` : les entrées rendues par la liste
 * (`{ file, group }`). On retient la première qui rend VRAIMENT une case grisée : fiche
 * prête, éditable, non expirée, hors carte groupée, non cochée. Renvoie son slug ou null.
 */
export function maxFillReasonSlug(entries, { canEdit = true } = {}) {
    if (!canEdit) return null
    const hit = (entries || []).find(
        (e) => e && !e.group && e.file && e.file.processingStatus === 'done' && !e.file.expired && e.file.ratio == null
    )
    return hit ? hit.file.slug : null
}
