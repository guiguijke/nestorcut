import { connectDB } from '~~/server/db/mongo'
import { closeLocalJob, resumeLocalRefunds } from './localQuotaRefund'
import { resumeLocalReservations } from './localQuotaReservation'

const REFUND_FIELDS = { _id: 1, ownerId: 1, slug: 1, createdAt: 1, charge: 1 }

function orphanGuards(ttlMin, now) {
    return {
        takenAt: { $exists: false },
        createdAt: { $lt: new Date(now - ttlMin * 60_000) },
        'charge.refunded': { $ne: true },
    }
}

function staleGuards(staleMin, now) {
    return { takenAt: { $lt: new Date(now - staleMin * 60_000) } }
}

/**
 * A3/AH2/AH3 (lot 4, AF5) — expire les jobs `awaiting_local` ORPHELINS :
 * l'appareil qui devait les résoudre a fermé avant de prendre le payload
 * (`takenAt` absent, posé par le GET local-payload). Appelé au POST nest
 * ET à l'ouverture du flux SSE des résultats — sinon la carte « non pris
 * en charge » n'apparaît qu'au prochain lancement.
 *
 * AH3 : la transition du job est ATOMIQUE et conditionnée (statut +
 * absence de takenAt + non déjà remboursé) — le remboursement n'a lieu
 * que si CETTE transition a matché exactement 1 document : deux appels
 * concurrents (double clic, deux onglets) ne remboursent jamais deux
 * fois. Le TTL par défaut (10 min) vient de
 * runtimeConfig.awaitingLocalTtlMin (AH5).
 */
export async function expireOrphanAwaitingLocal(db, userId, { ttlMin = 10, now = Date.now() } = {}) {
    const guards = orphanGuards(ttlMin, now)
    const jobs = await db.collection('nesting_jobs').find({
        ownerId: userId, status: 'awaiting_local', ...guards,
    }).project(REFUND_FIELDS).toArray()

    const expired = []
    for (const job of jobs) {
        const closed = await closeLocalJob(db, job, {
            $set: {
                status: 'cancelled',
                placed: 0,
                information: 'awaiting_local_expired',
                finishedAt: new Date(now),
                update_ts: new Date(now),
            },
            $unset: { progress: '', compute: '', localPayload: '' },
        }, guards)
        if (closed) expired.push(job.slug)
    }
    return expired
}

/**
 * Jobs `awaiting_local` PRIS (`takenAt` posé) mais jamais livrés : le
 * navigateur a fermé / planté / perdu le réseau entre le GET local-payload
 * et le POST local-result|local-fail. Sans cette passe ils restaient
 * `awaiting_local` à vie (constat prod 2026-10-23 : 4 jobs vieux de 2 à 7
 * semaines) et occupaient le slot de concurrence de leur propriétaire
 * (409 concurrent_limit permanent en Free).
 *
 * Le délai (défaut 120 min) dépasse largement le budget navigateur (10 min)
 * + finalisation : un calcul légitime n'est jamais coupé. Transition
 * atomique conditionnée au statut (même verrou que ci-dessus) ; le job
 * passe en `error` avec une raison STABLE (`local_interrupted`) et est
 * remboursé une seule fois.
 */
export async function expireStaleTakenAwaitingLocal(db, userId, { staleMin = 120, now = Date.now() } = {}) {
    const guards = staleGuards(staleMin, now)
    const jobs = await db.collection('nesting_jobs').find({
        ownerId: userId, status: 'awaiting_local', ...guards,
    }).project(REFUND_FIELDS).toArray()

    const expired = []
    for (const job of jobs) {
        const closed = await closeLocalJob(db, job, {
            $set: {
                status: 'error',
                placed: 0,
                error: 'local_interrupted',
                errorCode: 'local_interrupted',
                information: 'local_interrupted',
                finishedAt: new Date(now),
                update_ts: new Date(now),
            },
            $unset: { progress: '', compute: '', localPayload: '', liveLayout: '' },
        }, guards)
        if (closed) expired.push(job.slug)
    }
    return expired
}

function limits(cfg) {
    return {
        ttlMin: Number(cfg?.awaitingLocalTtlMin) || 10,
        staleMin: Number(cfg?.awaitingLocalStaleMin) || 120,
        now: Date.now(),
    }
}

async function sweep(db, userId, options) {
    await resumeLocalReservations(db, userId)
    const orphans = await expireOrphanAwaitingLocal(db, userId, options)
    const stale = await expireStaleTakenAwaitingLocal(db, userId, options)
    // Une autre requête peut avoir remporté la transition sans avoir encore
    // rendu le crédit. Reprendre son intention avant de relire le solde.
    await resumeLocalRefunds(db, userId)
    return [...orphans, ...stale]
}

/** Avant lecture du solde ou débit local, une seule sonde sans géométrie
 * dans le cas courant. La sonde n'autorise jamais elle-même un remboursement. */
export async function refreshLocalQuota(db, user, cfg) {
    const options = limits(cfg)
    if (!Object.keys(user.freeNestingPending ?? {}).length) {
        const { ttlMin, staleMin, now } = options
        const pending = await db.collection('nesting_jobs').find({
            ownerId: user.id,
            $or: [
                { status: 'awaiting_local', ...orphanGuards(ttlMin, now) },
                { status: 'awaiting_local', ...staleGuards(staleMin, now) },
                { status: { $in: ['reserving_local', 'cancelled', 'error'] }, 'charge.refundPending': true },
            ],
        }).project({ _id: 1 }).limit(1).toArray()
        if (!pending.length) return
    }
    await sweep(db, user.id, options)
}

// Une panne de maintenance ne doit pas masquer le profil. Le solde vient
// toujours du compte en base, avec reprise à la prochaine lecture. Le POST
// de calcul appelle directement refreshLocalQuota et reste strict.
export async function refreshLocalQuotaForPlan(db, user, cfg) {
    if (!(user?.freeNestingUsed > 0)) return
    try {
        await refreshLocalQuota(db, user, cfg)
    } catch { /* comme à l'ouverture du flux, poursuivre la lecture */ }
}

export async function expireOrphanAwaitingLocalForEvent(event, userId) {
    const options = limits(useRuntimeConfig(event))
    return sweep(await connectDB(), userId, options)
}
