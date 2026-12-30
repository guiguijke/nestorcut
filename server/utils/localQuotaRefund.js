// Mongo standalone : le statut terminal et le compteur sont sur deux documents.
// L'intention survit au premier commit. Le reçu privé vit aussi longtemps que
// le compteur mensuel, y compris si l'acquittement du job se perd.
const TERMINAL = ['cancelled', 'error']
const REFUND_BATCH = 20

function quotaType(charge) {
    if (charge?.refunded || charge?.skippedQuota) return null
    return charge?.type === 'free' || charge?.type === 'demo' ? charge.type : null
}

async function settle(db, job) {
    const type = quotaType(job.charge)
    if (!type) return
    // Les jobs antérieurs au suivi du mois de débit portent déjà createdAt.
    const period = job.charge.period ?? job.createdAt?.toISOString().slice(0, 7)
    const key = String(job._id)
    if (!job._id || !/^[a-zA-Z0-9_-]+$/.test(key) || !/^\d{4}-\d{2}$/.test(period)) {
        throw new Error('Invalid local refund identity')
    }
    const counter = type + 'NestingUsed'
    const receipt = type + 'NestingRefunds.' + key
    // Le filtre de période et la décrémentation sont inséparables. Zéro match
    // signifie reçu déjà présent, quota éteint ou mois déjà renouvelé.
    await db.collection('users').updateOne(
        {
            id: job.ownerId,
            [type + 'NestingPeriod']: period,
            [counter]: { $gt: 0 },
            [receipt]: { $exists: false },
        },
        { $inc: { [counter]: -1 }, $set: { [receipt]: true } },
    )
    await db.collection('nesting_jobs').updateOne(
        {
            _id: job._id, ownerId: job.ownerId, slug: job.slug, status: job.status,
            'charge.refundPending': true, 'charge.refunded': { $ne: true },
        },
        { $set: { 'charge.refunded': true }, $unset: { 'charge.refundPending': '' } },
    )
}

/** Un seul gagnant face à local-quota, cancel, local-fail ou une expiration. */
export async function closeLocalJob(db, job, update, guards = {}) {
    const status = update.$set.status
    if (!TERMINAL.includes(status)) throw new Error('Invalid local refund status')
    const chargeable = quotaType(job.charge)
    const marker = chargeable ? 'charge.refundPending' : 'charge.refunded'
    const res = await db.collection('nesting_jobs').updateOne(
        { ...guards, _id: job._id, ownerId: job.ownerId, slug: job.slug, status: 'awaiting_local' },
        {
            ...update,
            $set: { ...update.$set, [marker]: true },
            $unset: { ...update.$unset, localSessionRef: '' },
        },
    )
    if (res?.matchedCount !== 1) return false
    if (chargeable) await settle(db, { ...job, status })
    return true
}

/** Reprise bornée, exclusivement pour ce compte et les intentions explicites. */
export async function resumeLocalRefunds(db, ownerId, type) {
    const jobs = await db.collection('nesting_jobs').find({
        ownerId,
        status: { $in: TERMINAL },
        'charge.refundPending': true,
        'charge.refunded': { $ne: true },
        'charge.type': type ?? { $in: ['free', 'demo'] },
        'charge.skippedQuota': { $ne: true },
    }).project({ _id: 1, ownerId: 1, slug: 1, createdAt: 1, status: 1, charge: 1 }).limit(REFUND_BATCH).toArray()
    for (const job of jobs) await settle(db, job)
}
