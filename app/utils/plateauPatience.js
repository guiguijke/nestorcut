/**
 * Patience du plateau adaptative (miroir de adaptive_plateau_patience_sec,
 * J-083). Module PUR, sans dépendance : le constructeur du payload et le
 * remplissage maximum (sous-calculs à budget explicite) le partagent.
 */
export function adaptivePlateauPatienceSec(timeBudgetSec, nParts, nVertices, hasHoles) {
    const base = 2.0
        + nVertices / 1500
        + (hasHoles ? Math.min(3, nParts / 15) : 0)
        + Math.min(6, nParts / 20)
    return Math.max(2, Math.min(base, 30, Number(timeBudgetSec)))
}
