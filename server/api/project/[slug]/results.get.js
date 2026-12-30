import { getResults } from '~~/server/features/results/resultcontroller'
import logger from '~~/server/utils/logger'
import { endResultsStream, resultsSessionChanged } from '~~/server/utils/resultsScope'

export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId
    if (!userId) {
        setResponseStatus(401)
        return
    }

    if (resultsSessionChanged(event, userId)) return endResultsStream(event)
    const projectSlug = getRouterParam(event, 'slug')

    const eventStream = createEventStream(event)

    // N-11b : drapeau fermé — aucun push ni lecture après la fermeture du
    // flux, aucun rejet non géré dans les callbacks de timers.
    let closed = false
    let interval = null
    let heartbeatInterval = null
    const cleanup = () => {
        closed = true
        clearInterval(interval)
        clearInterval(heartbeatInterval)
    }
    const safePush = async (payload) => {
        if (closed) return
        try {
            await eventStream.push(JSON.stringify(payload))
        } catch (err) {
            logger.warn('[sse project results] push failed', { err })
        }
    }
    eventStream.onClosed(async () => {
        cleanup()
    })

    let result
    try {
        // AH2 (lot 4) : orphelins awaiting_local expirés à L'OUVERTURE du
        // flux — sinon la carte « non pris en charge » n'apparaît qu'au
        // prochain POST nest du propriétaire.
        try {
            const { expireOrphanAwaitingLocalForEvent } = await import('~~/server/utils/expireOrphanAwaitingLocal')
            await expireOrphanAwaitingLocalForEvent(event, userId)
        } catch { /* best-effort : la liste reste servie */ }

        result = await getResults(userId, projectSlug)
    } catch (err) {
        // Lecture initiale en échec : on ne laisse pas un flux orphelin.
        cleanup()
        await eventStream.close().catch(() => {})
        throw err
    }

    // Pas d'await avant send() : tant que send() n'a pas branché la face
    // lisible du TransformStream de h3, le premier write reste en attente,
    // le handler n'atteint jamais send() et le client ne reçoit rien
    // (incident du 02/11). safePush absorbe déjà les rejets.
    safePush({
        type: 'initial',
        ownerId: userId,
        data: {
            items: result.items,
            needNotification: false,
        }
    })

    heartbeatInterval = setInterval(() => {
        safePush({ type: 'heartbeat', ts: Date.now() })
    }, 30000)

    let previousResult = result
    let polling = false
    interval = setInterval(async () => {
        if (closed || polling) return
        polling = true
        try {
            const newResult = await getResults(userId, projectSlug)
            if (closed) return
            if (JSON.stringify(previousResult) !== JSON.stringify(newResult)) {
                await safePush({
                    type: 'update',
                    ownerId: userId,
                    data: {
                        items: newResult.items,
                        needNotification: newResult.items.some(item => {
                            const previousItem = previousResult.items.find(prev => prev.slug === item.slug)
                            return previousItem && previousItem.isInProgress !== item.isInProgress
                        }),
                    }
                })
                previousResult = newResult
            }
        } catch (err) {
            logger.warn('[sse project results] poll failed', { err })
        } finally {
            polling = false
        }
    }, 1000)

    // Fermé pendant la lecture initiale : les timers viennent d'être créés.
    if (closed) cleanup()

    return eventStream.send()
});
