import { createError } from 'h3'

// Mongo standalone. Tant que le débit Free local n'est pas confié à un
// calcul exécutable, une preuve de reprise doit exister sur le compte ou
// sur le job provisoire. Seul le serveur construit le jeton de réservation.
const TTL_MS = 10 * 60_000
const BATCH = 20
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export const concurrentLimitError = (activeJobs) =>
    createError({
        statusCode: 409,
        statusMessage: 'concurrent_limit',
        message: `You already have ${activeJobs} nesting job(s) in progress. Wait for them to finish — parallel nesting on several projects is a Pro feature.`,
    })

// Le même reçu protège l'annulation immédiate, la reprise du compte et le
// nettoyage d'une insertion tardive. Un job repris et déjà verrouillé peut
// porter seul la preuve du débit si le processus a disparu avant activation.
export async function releaseReservation(db, ownerId, charge, { pendingGuard = { $exists: true }, beforeInsert = false } = {}) {
    const { reservation, period } = charge
    if (!uuid.test(reservation) || !period) throw new Error('Invalid quota reservation')
    const pending = 'freeNestingPending.' + reservation
    const receipt = 'freeNestingRefunds.' + reservation
    await db.collection('users').updateOne(
        {
            id: ownerId, freeNestingPeriod: period, freeNestingUsed: { $gt: 0 },
            [receipt]: { $exists: false },
            ...(pendingGuard ? { [pending]: pendingGuard } : {}),
        },
        {
            $inc: { freeNestingUsed: -1 },
            ...(!beforeInsert ? { $set: { [receipt]: true } } : {}),
            $unset: { [pending]: '' },
        },
    )
}

export async function activateReservation(db, ownerId, charge, id, slug) {
    const { reservation, period } = charge
    const pending = 'freeNestingPending.' + reservation
    const claimed = await db.collection('users').updateOne(
        {
            id: ownerId, freeNestingPeriod: period, [pending]: { $exists: true },
            ['freeNestingRefunds.' + reservation]: { $exists: false },
        },
        { $unset: { [pending]: '' } },
    )
    if (claimed.matchedCount !== 1) return false
    // Si l'acquittement se perd, ne jamais rendre la charge ici : soit le
    // calcul est publié, soit le provisoire expirera et portera la reprise.
    const published = await db.collection('nesting_jobs').updateOne(
        {
            _id: id, slug, ownerId, enqueueToken: reservation, status: 'reserving_local',
            'charge.period': period, 'charge.reservation': reservation, 'charge.reclaiming': { $ne: true },
            'charge.refundPending': true, 'charge.refunded': { $ne: true },
        },
        {
            $set: { status: 'awaiting_local' },
            $unset: { 'charge.reservation': '', 'charge.refundPending': '' },
        },
    )
    return published.matchedCount === 1
}

export async function resumeLocalReservations(db, ownerId) {
    const cutoff = new Date(Date.now() - TTL_MS)
    const account = await db.collection('users').findOne(
        { id: ownerId, freeNestingPending: { $exists: true } },
        { projection: { freeNestingPeriod: 1, freeNestingPending: 1 } },
    )
    const expired = Object.entries(account?.freeNestingPending ?? {})
        .filter(([, date]) => date < cutoff).slice(0, BATCH)
    for (const [reservation] of expired) {
        await releaseReservation(db, ownerId, { reservation, period: account.freeNestingPeriod }, { pendingGuard: { $lt: cutoff } })
    }

    const jobs = db.collection('nesting_jobs')
    const stale = {
        ownerId, status: 'reserving_local', createdAt: { $lt: cutoff },
        'charge.type': 'free', 'charge.refundPending': true, 'charge.refunded': { $ne: true },
    }
    const pending = await jobs.find(stale)
        .project({ _id: 1, slug: 1, enqueueToken: 1, charge: 1 }).limit(BATCH).toArray()
    for (const job of pending) {
        if (job.enqueueToken !== job.charge.reservation || !uuid.test(job.enqueueToken)) continue
        const filter = {
            ...stale, _id: job._id, slug: job.slug, enqueueToken: job.enqueueToken,
            'charge.reservation': job.enqueueToken, 'charge.period': job.charge.period,
        }
        // Verrouiller AVANT restitution : l'activation tardive ne peut plus
        // réussir. Une nouvelle passe peut achever la reprise interrompue.
        const locked = await jobs.updateOne(filter, { $set: { 'charge.reclaiming': true } })
        if (locked.matchedCount !== 1) continue
        await releaseReservation(db, ownerId, job.charge, { pendingGuard: null })
        await jobs.deleteOne({ ...filter, 'charge.reclaiming': true })
    }
}
