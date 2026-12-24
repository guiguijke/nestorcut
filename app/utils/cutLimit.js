// Comparer en mm AVANT le formatage. Seul le bruit numérique des projections
// et de la conversion aller-retour en pouces est toléré.
export function meetsCutLimit(value, requested) {
    return Number.isFinite(value) && Number.isFinite(requested) && value >= requested - 1e-9
}
