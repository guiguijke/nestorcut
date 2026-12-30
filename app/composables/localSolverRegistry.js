/**
 * Registre GLOBAL des solves locaux (mode THIS DEVICE) — singleton au niveau
 * app, propriétaire de tous les jobs en vol. Pourquoi un singleton et pas la
 * page projet : naviguer entre projets ne doit JAMAIS casser ni relancer un
 * calcul (constat user 2026-08-28 : « changer de projet → bug complet ») —
 * même leçon que le piège #30 (watch hors composant). La page s'abonne, ne
 * possède plus rien :
 *
 * - `ensureJob(job, { projectSlug, maxConcurrent })` : idempotent (refresh /
 *   re-navigation = no-op), file d'attente plafonnée (gratuit 1, Pro
 *   plusieurs — le cap vient du TIER côté serveur, jamais deviné ici).
 *   `projectSlug` is immutable once set — a page B subscribe must not steal
 *   a job that belongs to A (live leak on navigation).
 * - `progressFor(projectSlug)` : progression réactive du projet (frame live,
 *   compteur, phase zones) — continue de vivre même page démontée.
 * - `cancelJob(slug)` : POST /cancel + cancelPool PRÉFIXE (zones comprises).
 *
 * Le runner est injectable pour les tests (défaut : runLocalJobPrivate).
 */
import { reactive, readonly } from 'vue'
import { frameIsBetter, isActiveLocalPhase } from '../utils/liveJob'
import { reportLocalFailure } from './localAccounting'
import { captureQuotaRefresh } from './useUserRefresh'
import { getLocalResult } from './localResultsStore'
import { currentOrderOwner } from './orderComparison'

const state = reactive({
    /** slug -> { slug, projectSlug, phase, frame, evals, zone, walks,
     * startedAt, finishedAt, ok, error } */
    jobs: {},
    queue: [],
    running: 0,
    maxConcurrent: 1,
})

let runner = null
let canceller = null
let leaving = false
const waiting = new Map()
const owners = new WeakMap()
// L'attente du verrou peut être annulée dès le clic. Une publication en
// cours exige une confirmation serveur ou la fin de la session.
const attempts = new WeakMap()

// La session est déjà révoquée. Interrompre les workers sans appeler
// /cancel avec les cookies d’une éventuelle session suivante.
export function stopLocalJobs(onDeparture = false) {
    if (onDeparture) leaving = true
    // Un clic peut déjà avoir masqué le calcul alors que le POST ou
    // l'import du module d'arrêt attend encore. Ses workers tournent toujours.
    const active = Object.values(state.jobs).filter(job => isActiveLocalPhase(job.phase) || attempts.has(job))
    for (const controller of waiting.values()) controller.abort()
    waiting.clear()
    state.queue = []
    for (const job of Object.values(state.jobs)) {
        job.phase = 'cancelled'
        attempts.get(job)?.abort()
        job.frame = job.dirFrames = job.result = job.itemMap = job.zone = null
        job.canFinish = false
    }
    state.jobs = {}
    state.running = 0
    if (active.length) {
        import('./localPool').then(({ cancelPool }) => {
            for (const job of active) cancelPool(job.slug)
        }).catch(() => {})
    }
}

/** Injection pour les tests ; en prod les vrais modules. */
export function configureSolver({ run, cancel } = {}) {
    if (run) runner = run
    if (cancel) canceller = cancel
}

async function realRunner(jobSlug, opts) {
    const { runLocalJobPrivate } = await import('./localJobPrivate')
    if (opts.isCancelled()) return { ok: false, error: 'cancelled' }
    try {
        return await runLocalJobPrivate(jobSlug, opts)
    } catch (e) {
        if (opts.isCancelled()) return { ok: false, error: 'cancelled' }
        // Exception NON gérée du solve (réseau local-payload / local-result,
        // finalisation…) : sans local-fail le job restait awaiting_local à
        // vie, quota consommé et slot de concurrence occupé.
        const reported = await reportLocalFailure(jobSlug, { error: 'crash' })
        if (!reported) return { ok: false, error: 'publication_unconfirmed' }
        throw e
    }
}

async function realCanceller(jobSlug) {
    // L'entrée peut arriver pendant l'import. Un changement de session,
    // lui, remplace le registre entier, même à propriétaire identique.
    const jobs = state.jobs
    const owner = currentOrderOwner()
    const current = () => !leaving && currentOrderOwner() === owner && state.jobs === jobs
    const { cancelPool } = await import('./localPool')
    if (!current()) return
    const reply = await $fetch(`/api/results/${jobSlug}/cancel`, { method: 'POST' }).catch(() => {})
    if (current()) cancelPool(jobSlug)
    return reply
}

// Le canal ne transporte ni identité ni décision. Son unique message invite
// les autres onglets à vérifier le statut auprès du serveur.
export function openCancelChannel() {
    try { return new window.BroadcastChannel('nestorcut:check-cancellations') }
    catch { return null }
}

export function hasBackgroundJobs(project, owner) {
    if (leaving || !project || !owner) return false
    return Object.values(state.jobs).some(job => job.projectSlug && job.projectSlug !== project
        && isActiveLocalPhase(job.phase) && owners.get(job) === String(owner))
}

function entry(jobSlug, projectSlug, itemMap) {
    if (!state.jobs[jobSlug]) {
        state.jobs[jobSlug] = {
            slug: jobSlug,
            projectSlug: projectSlug || null,
            itemMap: itemMap || null,
            result: null,
            phase: 'queued',
            canFinish: false,
            frame: null,
            maxFill: null,
            // Remplissage maximum : les images en direct montrent déjà les trous remplis (gabarits).
            holesLive: false,
            evals: null,
            zone: null,
            walks: 1,
            startedAt: Date.now(),
            finishedAt: null,
            ok: null,
            error: null,
        }
    }
    return state.jobs[jobSlug]
}

/** Meilleure frame live — définition partagée avec LiveNestingView
 * (utils/liveJob.js, R-6 audit 2026-08-31) : fenêtre de corridor phase 2
 * SPP, remnant/bins en BPP, fraîcheur à égalité parfaite en BPP. L'ancien
 * filtre en égalité stricte court-circuitait la vue et refigeait le live
 * (« 1 maj et c'est tout », régression du fix B.4). */
function liveFrameBetter(a, b) {
    return frameIsBetter(a, b)
}

// Un verrou par identifiant opaque de commande, sans compte, projet ni
// fichier. Attendre hors du quota de workers de cet onglet. Le navigateur
// libère le verrou à la fermeture de l'onglet qui exécutait la commande.
const LOCK_WAIT_MS = 120 * 60_000
async function reserve(job, task) {
    const abandon = () => {
        if (job.phase !== 'queued') return
        job.phase = 'cancelled'
        job.finishedAt = Date.now()
        scheduleEviction(job.slug)
    }
    const remaining = () => LOCK_WAIT_MS - Math.max(0, Date.now() - job.startedAt)
    if (remaining() <= 0) return abandon()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining())
    waiting.set(job, controller)
    try {
        await window.navigator.locks.request(`nestorcut:solve:${job.slug}`, {
            mode: 'exclusive', signal: controller.signal,
        }, () => {
            clearTimeout(timer)
            if (job.phase !== 'queued') return
            if (controller.signal.aborted || remaining() <= 0 || currentOrderOwner() !== task.owner) return abandon()
            // Un autre verrou a pu prendre la dernière place entre-temps.
            // Rendre aussitôt celui-ci et attendre le prochain slot local.
            if (state.running >= state.maxConcurrent) {
                state.queue.push(task)
                return
            }
            // La promesse couvre aussi l'enregistrement et sa confirmation.
            return launch(task)
        })
    } catch (error) {
        // Une seule reprise si le navigateur a interrompu la demande avant
        // la prise du verrou. Même échéance, sans contourner un refus d'accès.
        if (error?.name === 'AbortError' && !controller.signal.aborted && !task.retried
            && job.phase === 'queued' && remaining() > 0 && currentOrderOwner() === task.owner) {
            state.queue.push({ ...task, retried: true })
            pump()
        } else abandon()
    } finally {
        clearTimeout(timer)
        if (waiting.get(job) === controller) waiting.delete(job)
    }
}

// Le flux peut avoir quelques instants de retard. Relire directement la
// clé sous le verrou. Un reçu manquant ne prouve jamais une livraison.
async function lockedState(job, owner, pending) {
    const { slug, projectSlug } = job
    const record = await getLocalResult(slug).catch(() => null)
    if (!owner || currentOrderOwner() !== owner || job.phase === 'cancelled') return 'cancelled'
    const matches = item => item.slug === slug && item.projectSlug === projectSlug
        && (item.ownerId == null || item.ownerId === owner)
    const server = typeof globalStore !== 'undefined' && globalStore.getters.resultsList?.find(item => item.slug === slug)
    if (server && (!matches(server) || server.wasCancelled || server.purgedAt
        || ['failed', 'error', 'cancelled'].includes(server.status))) return 'cancelled'
    // Un aperçu lu avant la prise ne suffit pas pour recréer un résultat
    // supprimé ou remplacer une autre publication encore en cours.
    if (pending && (!record || record.ownerId !== owner || record.createdAt !== pending.createdAt)) return 'cancelled'
    if (record) {
        const snapshot = record.orderSnapshot
        if (!matches(record) || (snapshot && (snapshot.ownerId !== owner || snapshot.jobSlug !== slug
            || snapshot.projectSlug !== projectSlug))) return 'cancelled'
        if (!record.quotaPending) {
            return (record.ownerId === owner || snapshot?.ownerId === owner)
                && Array.isArray(record.alternatives) && record.alternatives.length
                ? 'done' : 'cancelled'
        }
        if (record.quotaPending !== true || record.ownerId !== owner || record.copies) return 'cancelled'
    }
    // Sans preuve de livraison, seul local-payload peut autoriser la reprise.
    return server && server.status !== 'awaiting_local' ? 'cancelled' : null
}

function pump() {
    while (state.running < Math.max(1, state.maxConcurrent) && state.queue.length) {
        const task = state.queue.shift()
        const job = state.jobs[task.jobSlug]
        if (job?.phase !== 'queued') continue
        if (task.owner) void reserve(job, task)
        else void launch(task)
    }
}

async function launch({ jobSlug, projectSlug, itemMap, owner, pending }) {
    const job = state.jobs[jobSlug]
    if (!job || job.phase === 'cancelled') return
    const refreshQuota = captureQuotaRefresh()
    const attempt = new AbortController()
    attempts.set(job, attempt)
    job.phase = 'running'
    state.running += 1
    try {
        if (owner) {
            const terminal = await lockedState(job, owner, pending)
            if (job.phase === 'cancelled') return
            if (terminal) {
                job.ok = terminal === 'done'
                job.phase = terminal
                return
            }
        }
        const run = runner || realRunner
        const res = await run(jobSlug, {
            projectSlug,
            stopSignal: attempt.signal,
            // The server cancellation request may still be in flight when
            // the finalization worker answers. The UI decision is immediate.
            isCancelled: () => job.phase === 'cancelled',
            // Lot E0 : la correspondance item → (fichier, pièce) du document
            // job, pour nommer la pièce refusée même sur un job préparé par
            // le serveur (compte Free sur un projet serveur).
            itemMap: job.itemMap || itemMap || null,
            onLive: (evt) => {
                const j = state.jobs[jobSlug]
                if (j !== job || j.phase === 'cancelled') return
                // Dès le premier événement du calcul, et jusqu'à la fin du job.
                if (evt.holesLive === true) j.holesLive = true
                if (evt.type === 'evals') { j.evals = evt.evals; return }
                if (evt.type === 'zone') { j.zone = evt; return }
                // Remplissage maximum : la progression de la recherche (lots acquis, cible,
                // phase) est une ligne de texte, jamais une frame à dessiner.
                if (evt.type === 'progress') {
                    if (evt.stage === 'can-finish' && j.phase === 'running') j.canFinish = true
                    if (evt.stage === 'maxfill') j.maxFill = { lots: evt.lots, cible: evt.cible ?? null, phase: evt.phase ?? 'search', ...(evt.single ? { single: true } : {}) }
                    return
                }
                if (evt.stage === 'finalizing') {
                    j.canFinish = false
                    j.phase = 'finalizing'
                    // plus d'essai en cours : la ligne du remplissage maximum disparaît
                    j.maxFill = null
                    if (j.frame) j.frame = { ...j.frame, stage: 'finalizing' }
                    return
                }
                if (evt.walks) j.walks = evt.walks
                if (evt.itemMap) j.itemMap = evt.itemMap
                // Keep the BEST feasible snapshot, not the last walk's
                // working state (a worse live frame used to replace the
                // compact −X champion and unmount LiveNestingView).
                // C31 : une frame stage 'final' (alternative rang 0 post-
                // pass) est LA conclusion — elle remplace toujours le
                // champion, même si un champion moteur brut semble mieux
                // classé (c'est lui que le modal va afficher en option 1).
                // Remplissage maximum : entre deux images finales qui portent des lots, celle
                // qui en a le plus reste (l'écran ne recule pas, piège 7).
                // Chaque sens garde sa meilleure image : une image à lots passe si elle bat
                // l'image de son propre sens, même sous la meilleure globale (la vue range
                // chaque image dans sa classe).
                const lotsCompared = evt.lots != null && j.frame?.lots != null
                if (evt.lots != null && evt.bias) {
                    j.dirFrames = j.dirFrames || {}
                    const own = j.dirFrames[evt.bias]
                    if (!own || liveFrameBetter(evt, own)) {
                        j.dirFrames[evt.bias] = evt
                        j.frame = evt
                    }
                    return
                }
                if ((evt.stage === 'final' && !lotsCompared) || !j.frame || liveFrameBetter(evt, j.frame)) j.frame = evt
            },
        })
        if (job.phase === 'cancelled') return
        job.result = res || null
        job.ok = !!res?.ok
        job.error = res?.ok ? null : (res?.error || 'crash')
        // Z1 (vérif 2026-09-05) : le payload unfit (leviers du refus
        // capacité / partiel) remonte à la page — scalaires légers, gardés
        // après l'éviction des champs lourds.
        job.unfit = res?.ok ? null : (res?.unfit || null)
        // Lot E0 : { slug, part } de la pièce dont le moteur a refusé la
        // géométrie — scalaires, gardés comme `unfit` après éviction.
        job.geom = res?.ok ? null : (res?.geom || null)
        job.diagnostic = res?.ok ? null : (res?.diagnostic || null)
        // Lot A1 (audit P3-4/P3-6d) : paramètres des refus ACTIONNABLES du
        // builder — { slug, name, width, height } pour une pièce/bloc trop
        // grand pour toute tôle, chiffres de la bande pour un espacement
        // trop grand. Scalaires légers, gardés comme `unfit`.
        job.tooLarge = res?.ok ? null : (res?.tooLarge || null)
        job.spacingTooLarge = res?.ok ? null : (res?.spacingTooLarge || null)
        // Distance au bord : détail chiffré du refus du builder ({ maxOverhangMm,
        // part } / { maxEdgeMm } / { reason }), scalaires gardés comme `unfit`.
        job.edgeDetail = res?.ok ? null : (res?.edgeDetail || null)
        job.phase = res?.ok ? 'done' : (res?.error === 'cancelled' ? 'cancelled' : 'error')
    } catch (e) {
        if (job.phase === 'cancelled') return
        job.ok = false
        job.error = 'crash'
        job.phase = 'error'
    } finally {
        if (attempts.get(job) === attempt) attempts.delete(job)
        job.canFinish = false
        job.finishedAt = Date.now()
        if (state.jobs[jobSlug] === job) {
            state.running -= 1
            if (job.phase === 'error') refreshQuota()
            scheduleEviction(jobSlug)
            pump()
        }
    }
}

// R-8 (audit 2026-08-31 §R-7) : le résultat complet vit dans IndexedDB
// (localResultsStore) — le registre ne retenait par ailleurs JAMAIS rien :
// chaque job done gardait alternatives (SVG + DXF texte, plusieurs Mo) et
// frame en RAM pour toute la session. Après un délai de grâce (le modal lit
// result/liveLayout juste après done), on ne conserve que les scalaires
// (statut de liste, badge projet, message d'erreur).
const HEAVY_RETAIN_MS = 120_000
function scheduleEviction(jobSlug) {
    setTimeout(() => {
        const j = state.jobs[jobSlug]
        if (!j) return
        if (j.phase === 'done' || j.phase === 'error' || j.phase === 'cancelled') {
            j.result = null
            j.frame = null
            j.itemMap = null
            j.zone = null
        }
    }, HEAVY_RETAIN_MS)
}

/**
 * Déclare/qu'un job doit être résolu localement. Idempotent : un job déjà
 * running/queued/done n'est PAS relancé (refresh, re-navigation). Le cap de
 * parallélisme (tier) vient de l'appelant qui lit le profil serveur.
 */
export function ensureJob(job, { projectSlug = null, maxConcurrent = 1, reuseTerminal = false, pending } = {}) {
    if (leaving) return null
    state.maxConcurrent = Math.max(1, Math.trunc(Number(maxConcurrent)) || 1)
    const jobSlug = job?.slug
    if (!jobSlug) return null
    const existing = state.jobs[jobSlug]
    if (existing && (reuseTerminal || ['queued', 'running', 'finalizing', 'done', 'cancelled'].includes(existing.phase))) {
        return readonly(existing)
    }
    // Re-file d'un job terminé en ERREUR (R-5, audit 2026-08-31 §R-5) : sans
    // reset de phase, l'entrée restait hors du garde ci-dessus → chaque
    // ensureJob la re-pushait → DOUBLE run du même slug (2× local-payload,
    // pool écrasé par pools.set). Un job 'cancelled' reste terminal : le
    // serveur l'a déjà finalisé + refundé, on ne le relance jamais.
    if (existing) {
        existing.phase = 'queued'
        existing.canFinish = false
        existing.result = null
        existing.frame = null
        existing.maxFill = null
        existing.holesLive = false
        existing.dirFrames = null
        existing.evals = null
        existing.zone = null
        existing.error = null
        existing.unfit = null
        existing.diagnostic = null
        existing.ok = null
        existing.finishedAt = null
        existing.startedAt = Date.now()
        existing.itemMap = job?.itemMap || existing.itemMap
    }
    const current = entry(jobSlug, projectSlug, job?.itemMap)
    const task = { jobSlug, projectSlug: current.projectSlug, itemMap: job?.itemMap, pending }
    const owner = currentOrderOwner()
    owners.set(current, owner)
    const locks = typeof window !== 'undefined' && window.navigator?.locks
    if (locks?.request || pending) {
        if (!locks?.request || !owner || !projectSlug || current.projectSlug !== projectSlug
            || (pending && (pending.ownerId !== owner || !Number.isFinite(pending.createdAt)))
            || (job.ownerId != null && job.ownerId !== owner)
            || (job.projectSlug != null && job.projectSlug !== projectSlug)) {
            current.phase = 'cancelled'
            return readonly(current)
        }
        task.owner = owner
    }
    state.queue.push(task)
    pump()
    return readonly(state.jobs[jobSlug])
}

/** Finish an existing local solve through normal result validation and accounting. */
export async function finishJob(jobSlug) {
    const job = state.jobs[jobSlug]
    if (!job?.canFinish || job.phase !== 'running') return false
    job.canFinish = false
    const { finishPool } = await import('./localPool')
    return job.phase === 'running' && finishPool(jobSlug)
}

function stopLocalJob(jobSlug) {
    const job = state.jobs[jobSlug]
    if (job && job.phase !== 'done' && job.phase !== 'cancelled') {
        job.phase = 'cancelled'
        job.canFinish = false
    }
    state.queue = state.queue.filter((q) => q.jobSlug !== jobSlug)
    waiting.get(job)?.abort()
    waiting.delete(job)
}

function confirmCancellation(job) {
    const queued = job.phase === 'queued'
    job.cancelConfirmed = true
    stopLocalJob(job.slug)
    attempts.get(job)?.abort()
    if (queued) {
        job.finishedAt = Date.now()
        scheduleEviction(job.slug)
    }
}

/** Une annulation reçue du flux courant est déjà comptabilisée côté serveur.
 * Arrêter les calculs locaux concernés sans renvoyer de POST ni toucher au plan. */
export function stopCancelledJobs(items, projectSlug) {
    const owner = currentOrderOwner()
    if (leaving || !owner) return
    let stopped = false
    for (const item of items) {
        if (item?.wasCancelled !== true || !['failed', 'cancelled'].includes(item.status)
            || item.isInProgress || item.localOnly || item.purgedAt || !item.slug || !item.projectSlug
            || (projectSlug && item.projectSlug !== projectSlug)
            || (item.ownerId != null && item.ownerId !== owner)) continue
        const job = state.jobs[item.slug]
        if (!job || job.cancelConfirmed || job.projectSlug !== item.projectSlug || owners.get(job) !== owner) continue
        // Le clic a pu précéder le verdict du flux, même sans reçu du POST.
        if (!isActiveLocalPhase(job.phase) && !(job.phase === 'cancelled' && attempts.has(job))) continue
        const queued = job.phase === 'queued'
        confirmCancellation(job)
        if (!queued) {
            import('./localPool').then(({ cancelPool }) => {
                if (state.jobs[item.slug] === job && currentOrderOwner() === owner) cancelPool(item.slug)
            }).catch(() => {})
        }
        stopped = true
    }
    if (stopped) captureQuotaRefresh()()
}

/** Annule un job (serveur + pools préfixe zones) et le retire de la file. */
export async function cancelJob(jobSlug) {
    const jobs = state.jobs
    const job = jobs[jobSlug]
    if (leaving || job?.cancelConfirmed) return false
    const attempt = attempts.get(job)
    const owner = currentOrderOwner()
    stopLocalJob(jobSlug)
    const cancel = canceller || realCanceller
    const refreshQuota = captureQuotaRefresh()
    const reply = await cancel(jobSlug)
    if (leaving || state.jobs !== jobs || currentOrderOwner() !== owner) return false
    const current = jobs[jobSlug]
    const alreadyConfirmed = current?.cancelConfirmed
    const confirmed = !!owner && reply?.ok === true && reply.status === 'cancelled'
    if (confirmed) {
        if (current && !alreadyConfirmed && owners.get(current) === owner
            && (!job || (current === job && attempts.get(job) === attempt))) confirmCancellation(current)
        const channel = openCancelChannel()
        try { channel?.postMessage(1) } catch { /* le flux principal reste actif */ }
        finally { channel?.close() }
    }
    if (!alreadyConfirmed) refreshQuota()
    // Un clic ou une demande en attente ne sont pas un reçu d'annulation.
    return confirmed && !alreadyConfirmed
}

// Plusieurs essais du comparateur peuvent avancer dans le même projet.
// Ne lire que la phase de la tentative demandée, même après éviction du plan.
export function localPhaseFor(slug, projectSlug) {
    const owner = currentOrderOwner()
    const job = state.jobs[slug]
    // Un observateur synchrone peut voir l'entrée avant owners.set.
    // Lire la phase dès l'insertion pour suivre sa prochaine transition.
    const phase = job?.phase
    return owner && projectSlug && job?.projectSlug === projectSlug && owners.get(job) === owner
        ? phase : null
}

/** Progression réactive du projet courant (dernier job par date). */
export function progressFor(projectSlug) {
    const jobs = Object.values(state.jobs).filter(
        (j) => j.projectSlug === projectSlug)
    if (!jobs.length) return null
    jobs.sort((a, b) => b.startedAt - a.startedAt)
    return readonly(jobs[0])
}

/** True while this project has a local solve queued or running. */
export function hasActiveJob(projectSlug) {
    if (!projectSlug) return false
    return Object.values(state.jobs).some(
        (j) => j.projectSlug === projectSlug && isActiveLocalPhase(j.phase),
    )
}

/** Active local solves (for the project-list badge). */
export function activeJobs() {
    return Object.values(state.jobs)
        .filter((j) => isActiveLocalPhase(j.phase))
        .map((j) => readonly(j))
}
