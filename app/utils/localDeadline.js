// Le serveur peut clore un calcul pris depuis 120 min. Réserver les dix
// dernières minutes de calcul au contrôle de coupe, puis cinq à la publication.
export function createLocalDeadline() {
    const wall = Date.now()
    const tick = performance.now()
    // L'horloge monotone protège d'un recul de l'heure système. La date
    // compte aussi le temps de veille si le navigateur a suspendu son horloge.
    const remaining = minutes => Math.max(0, minutes * 60_000
        - Math.max(Date.now() - wall, performance.now() - tick))
    return { searchMs: () => remaining(105), finishMs: () => remaining(115) }
}
