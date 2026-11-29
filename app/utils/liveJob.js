/** Phases d'un job du registre local qui n'est pas encore terminé. */
const ACTIVE_LOCAL_PHASES = new Set(['queued', 'running', 'finalizing'])

export function isActiveLocalPhase(phase) {
    return ACTIVE_LOCAL_PHASES.has(phase)
}

/**
 * Bind a results-list item to the project page currently on screen.
 * SSE reconnects on navigation (UserResults lives in the layout) so the
 * list can still hold the PREVIOUS project's jobs for a tick — never pick
 * an item whose projectSlug is missing or belongs to someone else.
 */
export function belongsToProject(item, projectSlug) {
    if (!item || !projectSlug) return false
    if (!item.projectSlug) return false
    return item.projectSlug === projectSlug
}

export function pickAwaitingLocal(list, projectSlug) {
    return (list || []).find(
        (r) => r.status === 'awaiting_local' && belongsToProject(r, projectSlug),
    ) || null
}

export function pickLiveJob(list, projectSlug) {
    return (list || []).find(
        (r) => r.liveLayout && belongsToProject(r, projectSlug),
    ) || null
}

export function pickRunningJob(list, projectSlug) {
    return (list || []).find(
        (r) => r.isInProgress && belongsToProject(r, projectSlug),
    ) || null
}

/**
 * Dernier job du projet vu par le flux serveur (la liste SSE arrive du plus
 * récent au plus ancien) : c'est lui qui parle pour le projet, un échec plus
 * ancien se tait dès qu'un nouveau job part.
 * Phases : `running` sur le worker, `local` calculé dans ce navigateur (le
 * registre local le suit, y compris son échec), `error`, `done` (une annulation
 * n'est pas un échec).
 */
export function serverJobState(list, projectSlug) {
    const job = (list || []).find((r) => belongsToProject(r, projectSlug))
    if (!job) return null
    let phase = 'done'
    if (job.status === 'awaiting_local') phase = 'local'
    else if (job.isInProgress) phase = 'running'
    else if (job.status === 'failed' && !job.wasCancelled) phase = 'error'
    return { slug: job.slug, phase, job }
}

/**
 * Dernier job du projet, calculé sur le SERVEUR et terminé avec un résultat :
 * la vue live se retire à la fin (le worker supprime `liveLayout`), la scène
 * s'appuie sur ce job pour montrer ce qui a été produit au lieu de revenir à
 * « Prêt à imbriquer ». Null tant qu'il tourne, s'il a échoué, s'il a été
 * calculé dans un navigateur (sa géométrie n'est pas sur le serveur), s'il est
 * purgé, ou sans aperçu à montrer.
 */
export function pickFinishedServerJob(list, projectSlug) {
    const job = (list || []).find((r) => belongsToProject(r, projectSlug))
    if (!job || job.isInProgress) return null
    if (job.status !== 'done' && job.status !== 'completed') return null
    if (job.localOnly || job.purgedAt) return null
    if (!Array.isArray(job.svgs) || !job.svgs.length) return null
    return job
}

// ---------------------------------------------------------------------------
// Champion live — UNE définition partagée (registre + LiveNestingView).
// R-6 (audit 2026-08-31 §R-6) : la couche registre filtrait les frames avec
// une égalité stricte sur strip_width, court-circuitant en amont la fenêtre
// de corridor phase 2 et le critère remnant du plateau BPP — la vue ne
// voyait plus que des frames « déjà meilleures » et figeait (« 1 maj et
// c'est tout », régression du fix B.4). Toute évolution du critère se fait
// ICI, les deux consommateurs suivent.
// ---------------------------------------------------------------------------

// sparrow has NO hard sheet bound: a collision-free ("feasible") solution
// can still be wider than the sheet. Only layouts that actually fit count
// as presentable — otherwise the champion locks on over-width garbage.
export function frameFitsSheet(s) {
    if (!s?.feasible) return false
    const w = stripLimitOf(s)
    if (w != null && s.strip_width != null) return s.strip_width <= w + 0.5
    return true
}

/**
 * Plus grande longueur de bande qui tient pour une frame : la largeur de la
 * tôle, ou — distance au bord réglée, frame dans le repère réel —
 * `stripMaxWidth` (largeur maximale du moteur + d : avec un bord négatif la
 * coupe de fin peut passer au-delà de la tôle, avec un bord positif elle doit
 * s'arrêter avant). Frame sans ce champ : exactement la règle d'avant.
 */
function stripLimitOf(s) {
    const lim = Number(s?.stripMaxWidth)
    if (s?.stripMaxWidth != null && Number.isFinite(lim)) return lim
    return s?.sheets?.[0]?.[0]
}

/**
 * Frame BPP qui ne tient pas encore, mais dont les pièces posées sont sans
 * collision : le moteur compte les pièces restantes à part (`unplaced`). Jamais
 * vrai en SPP, où « ne tient pas » veut dire collisions ou bande trop large,
 * ni pour une frame d'un ancien worker qui n'envoie pas `unplaced`.
 */
export function isPartialBppFrame(f) {
    return !!f
        && f.isSpp === false
        && f.feasible === false
        && Number.isInteger(f.unplaced)
        && f.unplaced > 0
        && Array.isArray(f.items)
        && f.items.length > 0
        && f.items.every((it) => Array.isArray(it) && it.length === 5)
}

// Secondes de recherche sans aucune frame qui tienne avant de montrer la
// meilleure disposition partielle : un job qui tient a ses premières frames
// partielles aussi, elles ne doivent pas clignoter à l'écran.
export const PARTIAL_DELAY_SEC = 8

/**
 * Pièces posées d'une frame, comptées comme le résultat final (un élément posé
 * = une pièce, un bloc compte pour un) et seulement celles que la vue sait
 * dessiner (géométrie chargée). `cache` : fileSlug -> pièces.
 */
export function partialPlacedCount(frame, itemMap, cache) {
    if (!frame?.items?.length || !Array.isArray(itemMap)) return 0
    const byId = new Map(itemMap.map((m) => [m.id, m]))
    let n = 0
    for (const raw of frame.items) {
        const m = byId.get(raw[0])
        if (!m) continue
        const all = cache?.[m.slug]
        if (!all) continue
        if ((m.parts || 1) > 1 ? all.length > 0 : !!all[m.part]) n += 1
    }
    return n
}

// Fenêtre d'égalité SPP : les frames phase 2 vivent à largeur ≈ champion
// phase 1 + slack moteur (corridor = phase1 + 1 mm) — dans cette fenêtre le
// départage se fait sur la hauteur utilisée (critère secondaire du merge),
// sinon toute la compression de hauteur de la phase 2 est invisible.
export const SPP_TIE_WINDOW_MM = 1.0

// Strict quality order: fits-the-sheet first, then narrowest strip / fewest
// bins, then least used height, then densest. Ties keep the incumbent
// (stability), sauf égalité PARFAITE en BPP où la frame fraîche gagne
// (rotation entre incumbents des walks à ~1 Hz — sans ça la vue fige sur le
// premier layout pendant tout le plateau du recuit).
export function frameIsBetter(a, b) {
    if (!a) return false
    if (!b) return true
    const fa = frameFitsSheet(a), fb = frameFitsSheet(b)
    if (fa !== fb) return fa
    // Deux frames BPP qui ne tiennent pas encore : le moteur classe d'abord
    // les pièces non posées (bpp/sa.rs), la vue fait comme lui. L'ordre des
    // frames qui tiennent n'est pas touché.
    if (!fa && isPartialBppFrame(a) && isPartialBppFrame(b) && a.unplaced !== b.unplaced) {
        return a.unplaced < b.unplaced
    }
    // Remplissage maximum : entre deux images qui portent chacune des LOTS (frames finales
    // de l'orchestrateur), plus de lots d'abord. Le moteur ne classe pas les lots (il
    // compte les pièces non posées), la vue ne peut donc pas les déduire de la bande, du
    // remnant ou de la densité : une image à plus de lots peut avoir une chute moins propre.
    // Une image sans lots (job ordinaire, image finale d'un résultat) : l'ordre d'avant.
    if (fa && Number.isFinite(a.lots) && Number.isFinite(b.lots) && a.lots !== b.lots) {
        return a.lots > b.lots
    }
    const aw = a.strip_width ?? Infinity, bw = b.strip_width ?? Infinity
    if (aw !== bw) {
        const tie = a.isSpp && b.isSpp && Math.abs(aw - bw) <= SPP_TIE_WINDOW_MM
        if (!tie) return aw < bw
        const tha = a.used_height ?? Infinity, thb = b.used_height ?? Infinity
        if (tha !== thb) return tha < thb
        // fenêtre + hauteurs égales : l'incumbent reste (stabilité)
        return false
    }
    const ab = a.bins ?? Infinity, bb = b.bins ?? Infinity
    if (ab !== bb) return ab < bb
    // BPP : à nombre de tôles égal, le « remnant » (marge résiduelle du
    // recuit) est LE critère qui progresse pendant le plateau.
    // D1 (audit 2026-09-03) : le moteur maximise le remnant (Cost.cmp_key
    // le NÉGATIF : plus grand = chute plus propre) — le sens était
    // inversé ici, verrouillé par un test faux : la vue vivait la frame
    // la MOINS compacte. Et une frame sans remnant (reveal/final
    // post-passée, D2) vaut Infinity : elle bat tout champion live à
    // tôles égales — avant, elle perdait TOUJOURS et le panneau vivait
    // une frame moteur brute dentelée pendant que le modal montrait le
    // résultat post-passé.
    const ar = a.remnant ?? Infinity, br = b.remnant ?? Infinity
    if (ar !== br) return ar > br
    const ah = a.used_height ?? Infinity, bh = b.used_height ?? Infinity
    if (ah !== bh) return ah < bh
    if ((a.density || 0) > (b.density || 0) + 1e-9) return true
    if ((b.density || 0) > (a.density || 0) + 1e-9) return false
    // Same packing quality: prefer the hole-filled frame so the live
    // view matches the result modal (fillers in cutouts).
    if ((a.holesFilled || 0) !== (b.holesFilled || 0)) {
        return (a.holesFilled || 0) > (b.holesFilled || 0)
    }
    if ((a.items?.length || 0) !== (b.items?.length || 0)) {
        return (a.items?.length || 0) > (b.items?.length || 0)
    }
    // Égalité parfaite : BPP accepte la frame fraîche ; SPP garde
    // l'incumbent (stabilité du corridor phase 2).
    return a.isSpp === false && b.isSpp === false
}

/**
 * Remplissage maximum : les classes (sens de rangement) qu'une image finale à LOTS peut
 * remplacer. Contrairement à l'image finale d'un résultat (qui remplace tout), une image à
 * lots est le meilleur résultat d'UN sens : une classe ne la prend que si elle bat son
 * champion actuel (plus de lots), et chaque classe garde sinon sa meilleure image.
 * `currentOf(cls)` : le champion (ou l'image en attente) de la classe.
 */
export function lotsFrameClasses(frame, classes, currentOf) {
    if (!frame || !Number.isFinite(frame.lots)) return []
    // Une image à lots est le résultat d'UN sens : sa classe propre et la meilleure globale,
    // jamais les autres sens (sinon les trois cartes montreraient la même disposition).
    return classes.filter((cls) => (cls === 'best' || cls === frame.bias) && frameIsBetter(frame, currentOf(cls)))
}

/**
 * Ligne du remplissage maximum de l'en-tête live, ou null : « {lots} lots tiennent, essai à
 * {target} lots », puis « ajout des pièces qui rentrent encore ». `maxFill` : la dernière
 * progression `{ type: 'progress', stage: 'maxfill', lots, cible, phase }` (le registre la garde).
 */
export function liveMaxFillText(t, maxFill, tp = null) {
    if (!maxFill || typeof maxFill !== 'object') return null
    if (maxFill.phase === 'topup') return t('live.maxFillTopUp')
    const lots = Number(maxFill.lots)
    const target = Number(maxFill.cible)
    if (!Number.isFinite(lots) || !Number.isFinite(target) || maxFill.cible == null) return null
    // Pluriels accordés (« 0 lot tient », « essai à 1 lot ») ; une seule fiche cochée
    // parle en pièces, comme « Maximum posé : 83 A ».
    const plural = typeof tp === 'function' ? tp : (key, n, p) => t(`${key}.${n === 1 ? 'one' : 'other'}`, p)
    const fitKey = maxFill.single ? 'live.maxFillFitPieces' : 'live.maxFillFit'
    const unitKey = maxFill.single ? 'live.maxFillPieces' : 'live.maxFillLots'
    return t('live.maxFillSearch', { fit: plural(fitKey, lots, { n: lots }), target: plural(unitKey, target, { n: target }) })
}

/**
 * « {placed} sur {total} pièces posées » de la disposition partielle, ou null. Jamais sous
 * remplissage maximum : une fiche cochée n'a pas de quantité demandée, la ligne des lots
 * (`liveMaxFillText`) la remplace.
 */
export function livePartialText(t, { total, placed, maxFill = null }) {
    if (maxFill) return null
    const n = Number(total)
    if (!Number.isFinite(n) || n <= 0) return null
    return Number(placed) > 0 ? t('live.partial', { placed, total: n }) : null
}

/**
 * Stage shown in the live header. P4's `finalizing` frame is the same
 * geometry as the champion (the post-pass has not produced a new layout
 * yet), so offerChampion keeps the engine's last `final` — without this
 * override the user never sees « Finalisation… ».
 */
export function resolveLiveStage(result, championStage) {
    const incoming = result?.progress?.stage || result?.liveLayout?.stage
    if (incoming === 'finalizing') return 'finalizing'
    return championStage || incoming || null
}

// ---- badge de l'en-tête live ---------------------------------------------------
/** Étape finale : le calcul est terminé, la frame est le résultat. */
export function isFinalStage(stage) {
    return stage === 'final' || stage === 'reveal'
}

/**
 * Ce que dit le badge de l'en-tête live :
 *  - 'done'      : SEULEMENT quand la page signale que le job entier est fini
 *                  (`jobDone`). Aucune frame ni aucune étape ne suffit : la
 *                  frame championne passe à `final` dès qu'une direction ou
 *                  une recherche se termine, alors que d'autres tournent ;
 *  - 'fits'      : la meilleure disposition tient sur la tôle (ce n'est PAS
 *                  « terminé » : le calcul peut continuer) ;
 *  - 'searching' : rien de présentable pour l'instant ;
 *  - null        : pas de frame, pas de badge.
 */
export function liveBadgeKind(frame, jobDone = false) {
    if (!frame) return null
    if (!frameFitsSheet(frame)) return 'searching'
    return jobDone === true ? 'done' : 'fits'
}

/**
 * Le job ENTIER est fini, vu de la page : sur l'appareil, plus aucun calcul
 * en cours ET la scène affiche le résultat reçu (pas une frame de recherche).
 * Sur le serveur, la vue se retire à la fin : ce signal reste faux.
 */
export function liveJobDone({ computeRunning, jobPending = false, stage, reveal }) {
    return !computeRunning && !jobPending && !!reveal && stage === reveal
}

/**
 * Longueur de tôle utilisée (mm canoniques) d'une frame SPP en cours de
 * recherche, ou null. Elle diminue quand le moteur progresse. Une valeur
 * absente, non finie, nulle, ou plus grande que la tôle (frame qui ne tient
 * pas) n'est pas affichée. Hors SPP ou à l'étape finale : null.
 */
export function liveUsedLength(frame, stage) {
    if (!frame || !frame.isSpp || isFinalStage(stage)) return null
    if (!frameFitsSheet(frame)) return null
    const n = Number(frame.strip_width)
    if (frame.strip_width == null || !Number.isFinite(n) || n <= 0) return null
    const w = Number(stripLimitOf(frame))
    if (Number.isFinite(w) && w > 0 && n > w + 0.5) return null
    return n
}

/**
 * Densité affichable d'une frame live, ou null.
 * Une frame d'un job serveur (le document porte un `status`) n'est affichée
 * que si le worker l'a marquée `densityMeasured` : pièces / tôles, le chiffre
 * du résultat. Un ancien worker envoie la densité brute du moteur (pièces /
 * bande) : mieux vaut aucun chiffre qu'un chiffre qui ne sera pas celui de
 * la carte. Les frames du calcul sur l'appareil n'ont pas de `status` et
 * mesurent déjà pièces / tôles.
 */
export function liveDensity(frame, result) {
    if (!frame || frame.density == null) return null
    const fromServerJob = typeof result?.status === 'string'
    if (fromServerJob && frame.densityMeasured !== true) return null
    return frame.density
}
