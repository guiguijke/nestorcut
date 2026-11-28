// Aide « Quantité » : vraie quand au moins une pièce est prête et que
// TOUTES les pièces prêtes sont à 1 — le cas où l'artisan a probablement
// oublié de régler ses quantités et obtiendrait une tôle presque vide.
// Une fiche en cours de traitement ou en erreur ne compte pas.
export function allQuantitiesAtOne(files, doneStatus) {
    const ready = (files || []).filter((f) => f && f.processingStatus === doneStatus)
    if (!ready.length) return false
    // Une fiche cochée (remplissage maximum) a son compteur grisé : l'aide ne la
    // compte pas, et se tait quand elles le sont toutes.
    const adjustable = ready.filter((f) => f.ratio == null)
    if (!adjustable.length) return false
    return adjustable.every((f) => Number(f.count) === 1)
}
