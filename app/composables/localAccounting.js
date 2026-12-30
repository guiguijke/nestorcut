import { API_ROUTES } from './apiRoutes'
import { discardUnconfirmedResult, getLocalResult } from './localResultsStore'
import { confirmPublishedResult, invalidateLocalRecords } from './localHydrate'

// Le délai couvre aussi la lecture de la réponse. Rendre le verrou même
// si le transport ne réagit pas à l'annulation, sans rejouer un POST.
export async function boundedAccounting(run, ms = 30_000, stopSignal) {
    if (stopSignal?.aborted) throw new Error('cancelled')
    const controller = new AbortController()
    let timer, cancel
    try {
        return await new Promise((resolve, reject) => {
            const stop = message => {
                reject(new Error(message))
                controller.abort()
            }
            cancel = () => stop('cancelled')
            stopSignal?.addEventListener('abort', cancel, { once: true })
            timer = setTimeout(() => stop('local accounting timeout'), ms)
            Promise.resolve(run(controller.signal)).then(resolve, reject)
        })
    } finally {
        clearTimeout(timer)
        stopSignal?.removeEventListener('abort', cancel)
    }
}

// Seuls les codes de refus connus sortent du navigateur. Les messages du
// réseau, du moteur et du lecteur de fichiers peuvent citer un nom ou une URL.
const failureCodes = new Set([
    'crash', 'payload_build', 'memory_cap', 'entity_limit', 'geometry_missing', 'local_storage_failed',
    'sheet_shape_missing', 'sheet_shape_unreadable', 'all_alternatives_invalid', 'capacity_exceeded',
    'item_geometry', 'item_unplaceable', 'cut_geometry_unverified', 'part_too_large', 'spacing_too_large',
    'strip_height', 'max_fill_unlimited', 'max_fill_invalid', 'max_fill_none', 'edge_overhang_too_large',
    'edge_too_large', 'edge_offset_failed', 'pool_failed', 'merge_failed', 'merge_parse', 'local_interrupted',
])
export async function reportLocalFailure(jobSlug, { error, unfit, geom }) {
    const body = { error: failureCodes.has(error) ? error : 'engine_error' }
    if (geom) body.geom = { slug: geom.slug, part: geom.part }
    if (unfit) {
        body.unfit = { reason: ['capacity', 'strip', 'layout'].includes(unfit.reason) ? unfit.reason : 'layout' }
        for (const key of ['ratio', 'sheetsNeeded', 'maxPartsAtSpacing', 'maxSpacingForFitMm', 'bestStripWidthMm']) {
            if (Number.isFinite(unfit[key])) body.unfit[key] = unfit[key]
        }
        if (typeof unfit.maxSpacingZeroFits === 'boolean') body.unfit.maxSpacingZeroFits = unfit.maxSpacingZeroFits
    }
    const receipt = await boundedAccounting(signal => $fetch(`/api/results/${jobSlug}/local-fail`, {
        method: 'POST', retry: 0, signal, body,
    }), 10_000).catch(() => null)
    return receipt?.ok === true
}

// Un flux d'un autre compte ne constitue pas un échec réseau à signaler.
const otherAccount = Symbol('otherAccount')

// La page a pu changer de projet. Lire uniquement l'état initial de
// l'ancien projet, sans l'injecter dans le flux de la page actuelle.
function firstStatus({ projectSlug, slug, ownerId }, signal, scope) {
    return new Promise(resolve => {
        const source = new EventSource(API_ROUTES.RESULTS(encodeURIComponent(projectSlug), scope))
        const close = item => {
            source.onmessage = source.onerror = null
            signal.removeEventListener('abort', failed)
            source.close()
            resolve(item)
        }
        const failed = () => close(null)
        signal.addEventListener('abort', failed, { once: true })
        source.onerror = failed
        source.onmessage = event => {
            try {
                const { type, data, ownerId: streamOwner } = JSON.parse(event.data)
                if (type === 'sessionChanged') return close(otherAccount)
                if (streamOwner !== undefined && streamOwner !== ownerId) return close(otherAccount)
                const rows = type === 'initial' && Array.isArray(data?.items)
                    ? data.items.filter(item => item?.slug === slug) : []
                close(rows.length === 1 ? rows[0] : {})
            } catch { failed() }
        }
    })
}

// Relire l'écriture de cette tentative, jamais une ancienne valeur du cache.
// Un reçu absent, une autre commande ou une suppression ne valent pas accord.
export async function recoverPublication(publication, counts, obsolete, conflict, scope) {
    const { slug, projectSlug, ownerId, createdAt } = publication
    if (!ownerId || !projectSlug || obsolete()) return 'publication_unconfirmed'
    let candidate
    async function read() {
        const record = await boundedAccounting(() => getLocalResult(slug), 3000).catch(() => null)
        const order = record?.orderSnapshot
        if (!record || obsolete() || record.slug !== slug || record.projectSlug !== projectSlug
            || record.ownerId !== ownerId || record.createdAt !== createdAt
            || record.placed !== counts.placed || record.requested !== counts.requested
            || !Array.isArray(record.alternatives) || record.alternatives[0]?.layoutCount !== counts.layoutCount
            || (order && (order.ownerId !== ownerId || order.projectSlug !== projectSlug || order.jobSlug !== slug))) {
            return 'publication_unconfirmed'
        }
        if (record.quotaPending === false) return 'confirmed'
        if (record.quotaPending !== true || record.copies) return 'publication_unconfirmed'
        candidate = { ...publication, orderSnapshot: order }
        return 'pending'
    }
    const first = await read()
    if (first !== 'pending') return first
    const item = await boundedAccounting(signal => firstStatus(publication, signal, scope), 3000).catch(() => null)
    if (item === otherAccount) return 'publication_unconfirmed'
    const current = await read()
    if (current !== 'pending') return current
    if (item && (item.slug !== slug || item.projectSlug !== projectSlug || item.purgedAt
        || (item.ownerId != null && item.ownerId !== ownerId))) return 'publication_unconfirmed'

    const rejected = item?.localOnly === false && item.isInProgress === false
        && ['failed', 'error', 'cancelled'].includes(item.status)
    const awaiting = item?.status === 'awaiting_local' && item.isInProgress === true
        && item.localOnly === false && !item.wasCancelled
    if (rejected || !item || awaiting) {
        // Un conflit seul ne permet ni de rembourser ni de supprimer le plan.
        if (!rejected && (conflict || !await reportLocalFailure(slug, { error: 'crash' }))) {
            return 'publication_unconfirmed'
        }
        // Le flux de cette page ne nettoie plus les projets quittés.
        if (rejected || await read() === 'pending') {
            if (!obsolete() && await boundedAccounting(() => discardUnconfirmedResult(candidate), 3000).catch(() => false)) {
                invalidateLocalRecords()
            }
        }
        if (!rejected) return 'crash'
        return item.wasCancelled ? 'cancelled' : 'publication_unconfirmed'
    }
    if (item.status !== 'done' || item.wasCancelled || item.localOnly !== true || item.isInProgress !== false
        || item.placed !== counts.placed || item.requested !== counts.requested
        || item.isMultiSheet !== (counts.layoutCount > 1)) return 'publication_unconfirmed'
    // La transaction de confirmation vérifie à nouveau les quatre clés.
    // Ne jamais réécrire un résultat effacé pendant cette lecture.
    await boundedAccounting(() => confirmPublishedResult(publication), 3000).catch(() => {})
    return await read() === 'confirmed' ? 'confirmed' : 'publication_unconfirmed'
}
