import { hashSessionId } from '~~/server/utils/sessionCore'
import { closeLocalJob } from '~~/server/utils/localQuotaRefund'

// Identifiant de rattachement interne. La collection des calculs ne contient
// ni le cookie ni l'empreinte servant à authentifier une session.
export function localJobSessionRef(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null
    return hashSessionId('nesting-local:v1:' + sessionId)
}

export async function cancelSessionJobs(db, ownerId, localSessionRef, enqueueToken) {
    if (!ownerId || !localSessionRef) return
    const guards = { localSessionRef, ...(enqueueToken ? { enqueueToken } : {}) }
    const jobs = await db.collection('nesting_jobs').find({
        ownerId, ...guards, status: 'awaiting_local',
    }).project({ _id: 1, slug: 1, ownerId: 1, createdAt: 1, charge: 1 }).toArray()

    for (const job of jobs) {
        // Même transition conditionnelle que /cancel. Une confirmation qui
        // a gagné entre la lecture et l'écriture reste définitivement acquise.
        await closeLocalJob(db, job, {
            $set: {
                status: 'cancelled',
                cancelRequested: true,
                information: 'Nesting cancelled by user.',
                finishedAt: new Date(),
                update_ts: new Date(),
            },
            $unset: { progress: '', compute: '', localPayload: '', liveLayout: '' },
        }, guards).catch(() => {
            // Le remboursement non acquitté porte refundPending. Si même la
            // clôture a échoué, le balayage des calculs orphelins reste actif.
            // Dans les deux cas, continuer avec les autres calculs de la session.
        })
    }
}

// La session authentifiée au début du POST a pu disparaître pendant la
// réservation. Vérifier APRÈS publication : si la révocation survient ensuite,
// le balayage de /logout voit nécessairement le calcul activé.
export async function checkLocalJobSession(db, ownerId, sessionId, enqueueToken) {
    let unavailable = false
    try {
        const active = await db.collection('users').findOne({
            id: ownerId, banned: { $ne: true },
            sessions: { $elemMatch: { sessionHash: hashSessionId(sessionId), expiresAt: { $gt: new Date() } } },
        }, { projection: { _id: 1 } })
        if (active) return
    } catch {
        unavailable = true
    }
    // Une lecture indisponible ne prouve pas une déconnexion. Restreindre
    // le nettoyage au seul calcul que cette requête ne peut pas remettre.
    await cancelSessionJobs(db, ownerId, localJobSessionRef(sessionId), enqueueToken).catch(() => {})
    if (unavailable) throw createError({ statusCode: 503, statusMessage: 'Service unavailable' })
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
}
