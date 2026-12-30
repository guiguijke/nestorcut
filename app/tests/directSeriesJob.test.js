import { readFileSync } from 'node:fs'
import { getEventListeners } from 'node:events'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hydrateLocalItems, invalidateLocalRecords, loadLocalRecords } from '../composables/localHydrate'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'
import { buildClientPayload, runLocalJobPrivate } from '../composables/localJobPrivate'
import { geoExportDxfSheet } from '../composables/geometryClient'

const io = vi.hoisted(() => ({
    discard: vi.fn(), read: vi.fn(), confirm: vi.fn(),
    files: [], geo: null, pool: vi.fn(), save: vi.fn(), committed: new Map(), history: vi.fn(), post: vi.fn(),
}))
vi.mock('../composables/localFilesStore', () => ({ getLocalFile: async slug => io.files.find(f => f.slug === slug) }))
vi.mock('../composables/localPool', async original => ({ ...await original(), runPool: io.pool }))
vi.mock('../composables/localResultsStore', async original => ({
    ...await original(), discardUnconfirmedResult: io.discard, getLocalResult: io.read, saveLocalResult: io.save, confirmLocalResult: io.confirm, latestLocalResult: io.history,
    listLocalResults: async () => [...io.committed.values()],
}))
vi.mock('../composables/geometryClient', async original => ({
    ...await original(),
    geoExportSvgSheet: async spec => io.geo.export_svg_sheet(JSON.stringify(spec)),
    geoExportDxfSheet: vi.fn(async (slugs, bytes, spec) => {
        const [counts, content] = JSON.parse(io.geo.export_checked_dxf_sheet(
            slugs, bytes, JSON.stringify({ ...spec, with_cut_counts: true }),
        ))
        return { counts, content }
    }),
    geoComputeReport: async spec => JSON.parse(io.geo.compute_report(JSON.stringify(spec))),
}))

// Même frontière de copie que le worker, assemblage et contrôle DXF réels.
class Finalizer {
    async postMessage(message) {
        const { id, ...args } = structuredClone(message)
        try {
            io.post(args)
            const out = await assembleBrowserArtifacts(args)
            this.onmessage({ data: { id, ok: true, ...structuredClone(out) } })
        } catch (error) {
            this.onmessage({ data: { id, ok: false, error: error.message } })
        }
    }
}

beforeAll(async () => {
    io.geo = await import('../../public/geometry/nest_geometry.js')
    io.geo.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
    const points = [[5, -3], [55, -3], [55, 22], [35, 22], [35, 51], [5, 51]]
    const source = new TextEncoder().encode([
        0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 5, 'A', 8, 'CUT', 90, points.length, 70, 1,
        ...points.flatMap(([x, y]) => [10, x, 20, y]), 0, 'ENDSEC', 0, 'EOF', '',
    ].join('\n'))
    const { parts } = JSON.parse(io.geo.import_file(source, 0.01))
    const dxfBytes = io.geo.canonical_dxf(source, 0.01)
    io.files = [0, 180].map((rotation, i) => ({
        slug: 'part' + i, name: i + '.dxf', count: 300, rotations: [rotation], dxfBytes, parts, storageRevision: 'v1',
    }))
})
beforeEach(() => {
    vi.stubGlobal('Worker', Finalizer)
    vi.stubGlobal('authStore', { getters: { user: { id: 'owner' } } })
    io.committed.clear()
    io.read.mockImplementation(async slug => structuredClone(io.committed.get(slug)))
    io.discard.mockImplementation(async current => {
        const record = io.committed.get(current.slug)
        if (!record?.quotaPending || record.createdAt !== current.createdAt || record.copies) return false
        return io.committed.delete(current.slug)
    })
    io.confirm.mockImplementation(async current => {
        const record = io.committed.get(current.slug)
        if (!record || record.createdAt !== current.createdAt) return null
        record.quotaPending = false
        return []
    })
    io.save.mockImplementation(async record => { io.committed.set(record.slug, structuredClone(record)) })
    io.pool.mockResolvedValue({ ok: false, error: 'cancelled' })
})
afterEach(() => {
    vi.useRealTimers()
    invalidateLocalRecords()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.restoreAllMocks()
})

function job(directions = ['left']) {
    const files = io.files.map(({ slug, count, rotations }) => ({ slug, count, rotations }))
    const params = { sheets: [{ width: 435, height: 352, count: 18 }], space: 2, edgeDistance: 6, directions }
    const input = { mode: 'client-built', files, params, localConfig: { timeBudgetSec: 10 } }
    const request = vi.fn(async url => url.endsWith('/local-payload') ? input : { ok: true })
    const live = vi.fn()
    vi.stubGlobal('$fetch', request)
    const run = isCancelled => runLocalJobPrivate('direct', { projectSlug: 'p', onLive: live, isCancelled })
    return { input, request, live, run }
}

describe('Série directe dans le worker de finalisation', () => {
    it('un 409 à la prise de commande ne déclenche ni calcul ni signalement supplémentaire', async () => {
        const { run, request } = job()
        request.mockRejectedValueOnce({ response: { status: 409 } })
        await expect(run()).resolves.toMatchObject({ ok: false, error: 'cancelled' })
        expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/results/direct/local-payload'])
        expect(io.pool).not.toHaveBeenCalled()
        expect(io.save).not.toHaveBeenCalled()
    })

    it.each(['preparation', 'pool'])('garde le nom et l’URL d’une erreur de %s dans le navigateur', async stage => {
        const { run, request } = job(['left', 'bottom'])
        const message = 'parse lot-exemple.dxf https://example.invalid/lot-exemple.dxf'
        if (stage === 'preparation') vi.spyOn(io.files, 'find').mockImplementationOnce(() => { throw new Error(message) })
        else io.pool.mockResolvedValueOnce({ ok: false, error: message })
        expect((await run()).ok).toBe(false)
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1][0]).toBe('/api/results/direct/local-fail')
        expect(request.mock.calls[1][1].body).toEqual({ error: stage === 'preparation' ? 'payload_build' : 'engine_error' })
    })

    it('ne signale pas une erreur de préparation au compte suivant', async () => {
        const { run, request } = job()
        vi.spyOn(io.files, 'find').mockImplementationOnce(() => {
            authStore.getters.user = { id: 'other' }
            throw new Error('test')
        })
        expect(await run()).toEqual({ ok: false, error: 'cancelled' })
        expect(request).toHaveBeenCalledOnce()
        expect(io.save).not.toHaveBeenCalled()
    })

    it('ne signale pas une erreur moteur après le départ du compte', async () => {
        const { run, request } = job(['left', 'bottom'])
        io.pool.mockImplementationOnce(async () => {
            authStore.getters.user = {}
            return { ok: false, error: 'memory_cap' }
        })
        expect(await run()).toEqual({ ok: false, error: 'cancelled' })
        expect(request).toHaveBeenCalledOnce()
        expect(io.save).not.toHaveBeenCalled()
    })

    it('ne confirme pas un plan dans un autre compte si local-quota répond après déconnexion', async () => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockImplementationOnce(async () => {
            authStore.getters.user = {}
            return { ok: true }
        })
        expect(await run().then(out => out.ok)).toBe(false)
        expect(io.confirm).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledTimes(2)
    })

    it.each([null, undefined, {}, { ok: false }, { ok: 1 }])('refuse le reçu de quota invalide %j malgré le succès HTTP', async receipt => {
        const { run, request, input } = job()
        request.mockResolvedValueOnce(input).mockResolvedValueOnce(receipt)
        expect(await run()).toEqual({ ok: false, error: 'crash' })
        expect(request.mock.calls[2][0]).toBe('/api/results/direct/local-fail')
        expect(io.confirm).not.toHaveBeenCalled()
        expect(io.discard).toHaveBeenCalledOnce()
        expect(io.committed.has('direct')).toBe(false)
    })

    const delivered = {
        slug: 'direct', projectSlug: 'p', status: 'done', localOnly: true, isInProgress: false,
        wasCancelled: false, placed: 600, requested: 600, isMultiSheet: true,
    }
    function stream(item, beforeMessage, ownerId, type = 'initial') {
        const close = vi.fn()
        const open = vi.fn()
        vi.stubGlobal('EventSource', class {
            constructor(url) {
                this.close = close
                open(url)
                if (item) queueMicrotask(() => {
                    beforeMessage?.()
                    this.onmessage({ data: JSON.stringify(type === 'initial'
                        ? { type, ownerId, data: { items: [item] } } : { type }) })
                })
            }
        })
        return { close, open }
    }

    it('conserve le périmètre initial sans le stocker et ne signale rien sur sessionChanged', async () => {
        const { run, input, request } = job()
        const scope = 'a'.repeat(32) + '.' + 'b'.repeat(32)
        authStore.getters.user.resultsScope = scope
        request.mockResolvedValueOnce(input).mockImplementationOnce(async () => {
            authStore.getters.user.resultsScope = 'c'.repeat(32) + '.' + 'd'.repeat(32)
            throw new Error('offline')
        })
        const { close, open } = stream(delivered, undefined, undefined, 'sessionChanged')
        expect(await run()).toMatchObject({ ok: false, error: 'publication_unconfirmed' })
        expect(open).toHaveBeenCalledExactlyOnceWith('/api/project/p/results?scope=' + scope)
        expect(close).toHaveBeenCalledOnce()
        expect(io.confirm).not.toHaveBeenCalled()
        expect(io.discard).not.toHaveBeenCalled()
        expect(io.committed.get('direct').quotaPending).toBe(true)
        expect(JSON.stringify(io.committed.get('direct'))).not.toContain(scope)
        expect(request).toHaveBeenCalledTimes(2)
    })

    it('un seul débit si le flux confirme la publication avant la perte du reçu', async () => {
        const { run, input, request } = job()
        const { open } = stream(delivered)
        request.mockResolvedValueOnce(input).mockImplementationOnce(async () => {
            await hydrateLocalItems([delivered])
            throw new Error('offline')
        })
        expect(await run()).toMatchObject({ ok: true })
        expect(io.committed.get('direct').quotaPending).toBe(false)
        expect(io.confirm).toHaveBeenCalledOnce()
        expect(open).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledTimes(2)
    })

    it.each([
        ['terminé', delivered, 'other'],
        ['sans identité valide', delivered, null],
        ['avec un résultat étranger', { ...delivered, ownerId: 'other' }, 'owner'],
        ['refusé', { ...delivered, status: 'failed', localOnly: false }, 'other'],
        ['en attente', { ...delivered, status: 'awaiting_local', localOnly: false, isInProgress: true }, 'other'],
    ])('ignore un reçu %s hors du compte sans signaler de panne', async (_, item, ownerId) => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        const { close } = stream(item, undefined, ownerId)
        const result = await run()
        expect(result.ok).toBe(false)
        expect(result.error).toBe('publication_unconfirmed')
        expect(close).toHaveBeenCalledOnce()
        expect(io.confirm).not.toHaveBeenCalled()
        expect(io.discard).not.toHaveBeenCalled()
        expect(io.committed.get('direct').quotaPending).toBe(true)
        expect(request).toHaveBeenCalledTimes(2)
    })

    it.each(['owner', undefined])('retrouve le reçu sur le projet d’origine après navigation, compte du flux %s', async ownerId => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        const { close, open } = stream(delivered, undefined, ownerId)
        expect((await run()).ok).toBe(true)
        expect(open).toHaveBeenCalledExactlyOnceWith('/api/project/p/results')
        expect(close).toHaveBeenCalledOnce()
        expect(io.committed.get('direct').quotaPending).toBe(false)
        expect(io.confirm).toHaveBeenCalledOnce()
        expect(request).toHaveBeenCalledTimes(2)
    })

    it.each([{ ownerId: 'other' }, { projectSlug: 'other' }, { slug: 'other' }, { localOnly: false },
        { status: 'failed' }, { placed: 599 }, { requested: 601 }, { isMultiSheet: false }, { wasCancelled: true }])(
        'ne livre rien sur un reçu hors périmètre %j', async patch => {
            const { run, input, request } = job()
            request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
            const { close } = stream({ ...delivered, ...patch })
            expect(await run()).toEqual({ ok: false, error: 'publication_unconfirmed' })
            expect(close).toHaveBeenCalledOnce()
            expect(io.confirm).not.toHaveBeenCalled()
            expect(io.committed.get('direct').quotaPending).toBe(true)
            expect(request).toHaveBeenCalledTimes(2)
        })

    it.each([null, { createdAt: 0 }, { slug: 'other' }, { ownerId: 'other' }, { projectSlug: 'other' },
        { orderSnapshot: { ownerId: 'other' } }, { alternatives: [] }, { alternatives: [{ layoutCount: 1 }] }])(
        'ne recrée ni ne confirme une publication supprimée ou remplacée %j', async replacement => {
            const { run, input, request } = job()
            request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
            stream(delivered, () => {
                if (replacement) Object.assign(io.committed.get('direct'), replacement, { quotaPending: false })
                else io.committed.clear()
            })
            expect(await run()).toEqual({ ok: false, error: 'publication_unconfirmed' })
            expect(io.confirm).not.toHaveBeenCalled()
            expect(io.save).toHaveBeenCalledOnce()
            expect(request).toHaveBeenCalledTimes(2)
        })

    it.each(['account', 'cancel'])('interrompt la relecture du reçu après %s', async reason => {
        const { run, input, request } = job()
        let cancelled = false
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        const { close } = stream(delivered, () => {
            if (reason === 'account') authStore.getters.user.id = 'other'
            else cancelled = true
        })
        expect(await run(() => cancelled)).toEqual({ ok: false, error: 'cancelled' })
        expect(close).toHaveBeenCalledOnce()
        expect(io.confirm).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledTimes(2)
    })

    it.each([true, false])('écarte uniquement le plan provisoire après refus terminal, annulation %s', async wasCancelled => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        stream({ ...delivered, status: 'failed', wasCancelled, localOnly: false, placed: 0 })
        expect(await run()).toEqual({ ok: false, error: wasCancelled ? 'cancelled' : 'publication_unconfirmed' })
        expect(io.discard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            slug: 'direct', ownerId: 'owner', projectSlug: 'p', createdAt: io.save.mock.calls[0][0].createdAt,
            orderSnapshot: expect.objectContaining({ jobSlug: 'direct', ownerId: 'owner', projectSlug: 'p' }),
        }))
        expect(io.committed.has('direct')).toBe(false)
        expect(request).toHaveBeenCalledTimes(2)
    })

    it.each([{ copies: { 0: { version: 1 } } }, { ownerId: 'other' }, { projectSlug: 'other' },
        { createdAt: 0 }, { orderSnapshot: { ownerId: 'owner', projectSlug: 'other', jobSlug: 'direct' } }])(
        'ne supprime pas une donnée modifiée pendant le signalement %j', async patch => {
            const { run, input, request } = job()
            request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(async () => {
                Object.assign(io.committed.get('direct'), patch)
                return { ok: true }
            })
            expect((await run()).ok).toBe(false)
            expect(io.discard).not.toHaveBeenCalled()
            expect(io.committed.get('direct')).toMatchObject(patch)
        })

    it('un signalement lui-même refusé ne prouve pas une restitution', async () => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce({ statusCode: 409 })
        expect(await run()).toEqual({ ok: false, error: 'publication_unconfirmed' })
        expect(io.committed.get('direct').quotaPending).toBe(true)
        expect(io.discard).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledTimes(3)
    })

    it('écarte une lecture suspendue puis sa réponse tardive sans recréer de plan', async () => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        const started = Promise.withResolvers()
        const paused = Promise.withResolvers()
        io.read.mockImplementationOnce(() => {
            started.resolve()
            return paused.promise
        })
        vi.useFakeTimers()
        const result = run()
        await started.promise
        await vi.advanceTimersByTimeAsync(5000)
        expect(await result).toEqual({ ok: false, error: 'publication_unconfirmed' })
        paused.resolve({ ...io.committed.get('direct'), quotaPending: false })
        // Le worker de finalisation reste chaud pendant 30 s.
        await vi.advanceTimersByTimeAsync(30_000)
        expect(io.confirm).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('ne livre rien si une suppression gagne la transaction de confirmation', async () => {
        const { run, input, request } = job()
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        stream(delivered)
        io.confirm.mockImplementationOnce(async () => {
            io.committed.clear()
            return null
        })
        expect(await run()).toEqual({ ok: false, error: 'publication_unconfirmed' })
        expect(io.committed.size).toBe(0)
        expect(request).toHaveBeenCalledTimes(2)
    })

    it('un reçu tardif ne remplace jamais le verdict du flux déjà fermé', async () => {
        const { run, input, request } = job()
        const started = Promise.withResolvers()
        const late = Promise.withResolvers()
        request.mockResolvedValueOnce(input).mockImplementationOnce(() => {
            started.resolve()
            return late.promise
        })
        const { close } = stream(delivered)
        vi.useFakeTimers()
        const result = run()
        await started.promise
        await vi.advanceTimersByTimeAsync(35_000)
        expect((await result).ok).toBe(true)
        late.resolve({ ok: false })
        await vi.advanceTimersByTimeAsync(100)
        expect(io.confirm).toHaveBeenCalledOnce()
        expect(close).toHaveBeenCalledOnce()
        expect(request).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('borne le quota, le flux et le signalement muets sans annoncer de remboursement', async () => {
        const { input, request } = job()
        const { ensureJob } = await import('../composables/localSolverRegistry')
        const { close } = stream(null)
        const started = Promise.withResolvers()
        request.mockResolvedValueOnce(input).mockImplementation(() => {
            started.resolve()
            return new Promise(() => {})
        })
        vi.useFakeTimers()
        const current = ensureJob({ slug: 'direct' }, { projectSlug: 'p' })
        await started.promise
        await vi.advanceTimersByTimeAsync(90_000)
        expect(current).toMatchObject({ phase: 'error', ok: false, error: 'publication_unconfirmed' })
        expect(request.mock.calls.map(([url]) => url)).toEqual([
            '/api/results/direct/local-payload', '/api/results/direct/local-quota', '/api/results/direct/local-fail',
        ])
        for (const [, options] of request.mock.calls.slice(1)) {
            expect(options.retry).toBe(0)
            expect(options.signal.aborted).toBe(true)
        }
        expect(close).toHaveBeenCalledOnce()
        expect(io.committed.get('direct').quotaPending).toBe(true)
        expect(io.confirm).not.toHaveBeenCalled()
    })

    it('conserve le signalement unique si la commande reste en attente côté serveur', async () => {
        const { input, request } = job()
        const { ensureJob } = await import('../composables/localSolverRegistry')
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        const { close } = stream({ slug: 'direct', projectSlug: 'p', status: 'awaiting_local', isInProgress: true, localOnly: false })
        const current = ensureJob({ slug: 'direct' }, { projectSlug: 'p' })
        await vi.waitFor(() => expect(current.finishedAt).not.toBeNull())
        expect(current).toMatchObject({ phase: 'error', ok: false, error: 'crash' })
        expect(request.mock.calls.map(([url]) => url)).toEqual([
            '/api/results/direct/local-payload', '/api/results/direct/local-quota', '/api/results/direct/local-fail',
        ])
        expect(io.confirm).not.toHaveBeenCalled()
        expect(io.discard).toHaveBeenCalledOnce()
        expect(io.committed.has('direct')).toBe(false)
        expect(close).toHaveBeenCalledOnce()
    })

    it('ne confirme la rétention qu’après la réponse de quota et tolère une panne de ménage', async () => {
        const { run, request, input } = job()
        io.confirm.mockRejectedValueOnce(new Error('no space left'))
        request.mockImplementation(async url => {
            if (!url.endsWith('/local-quota')) return input
            expect(io.committed.get('direct')).toMatchObject({ quotaPending: true, ownerId: 'owner' })
            expect(io.confirm).not.toHaveBeenCalled()
            return { ok: true }
        })
        expect((await run()).ok).toBe(true)
        expect(request).toHaveBeenCalledTimes(2)
        expect(io.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            slug: 'direct', ownerId: 'owner', projectSlug: 'p', createdAt: io.committed.get('direct').createdAt,
        }))
    })

    it.each(['offline', '409'])('conserve le plan après %s et le confirme au prochain SSE terminé', async code => {
        const { run, request, input } = job()
        const failure = new Error(code)
        if (code === '409') failure.statusCode = 409
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(failure).mockRejectedValueOnce(new Error('offline'))
        expect(await run()).toEqual({ ok: false, error: 'publication_unconfirmed' })
        expect(request).toHaveBeenCalledTimes(code === '409' ? 2 : 3)
        expect(io.discard).not.toHaveBeenCalled()
        expect(io.confirm).not.toHaveBeenCalled()
        expect(io.committed.get('direct')).toMatchObject({ quotaPending: true })
        const [done] = await hydrateLocalItems([{ slug: 'direct', projectSlug: 'p', localOnly: true, status: 'done' }])
        expect(done.isLocal).toBe(true)
        expect(done.alternatives[0].dxfs).toHaveLength(10)
        expect(io.confirm).toHaveBeenCalledOnce()
    })

    it.each(['QuotaExceededError', 'InvalidStateError'])('refuse la livraison et signale une seule fois %s sans géométrie', async name => {
        const { run, request } = job()
        io.save.mockRejectedValueOnce(new DOMException('secret.dxf', name))
        expect(await run()).toEqual({ ok: false, error: 'local_storage_failed' })
        expect(io.save).toHaveBeenCalledOnce()
        expect(io.committed.size).toBe(0)
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1]).toEqual(['/api/results/direct/local-fail', {
            method: 'POST', retry: 0, signal: expect.any(AbortSignal), body: { error: 'local_storage_failed' },
        }])
    })

    it('attend la validation du stockage avant de signaler la fin au serveur', async () => {
        const { run, request } = job()
        let notify, commit
        const writing = new Promise(resolve => { notify = resolve })
        const pending = new Promise(resolve => { commit = resolve })
        io.save.mockImplementationOnce(async record => {
            notify()
            await pending
            io.committed.set(record.slug, structuredClone(record))
        })
        const result = run()
        await writing
        expect(request).toHaveBeenCalledOnce()
        expect(io.committed.size).toBe(0)
        commit()
        expect((await result).ok).toBe(true)
        expect(io.committed.get('direct').ownerId).toBe('owner')
        expect(io.committed.get('direct').meta.searchBudgetSec).toBe(10)
        expect(request.mock.calls[1][0]).toMatch(/\/local-quota$/)
    })

    it('ne déclenche pas de second remboursement si le signalement échoue', async () => {
        const { run, request, input } = job()
        io.save.mockRejectedValueOnce(new Error('no database'))
        request.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('offline'))
        expect(await run()).toEqual({ ok: false, error: 'publication_unconfirmed' })
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1][0]).toMatch(/\/local-fail$/)
    })

    it('signale une source supprimée comme le constructeur, sans exporter de plan', async () => {
        const { run, request } = job()
        io.save.mockRejectedValueOnce(new Error('local_geometry_missing'))
        expect(await run()).toEqual({ ok: false, error: 'geometry_missing' })
        expect(io.save.mock.calls[0][1].sourceSlugs).toEqual(['part0', 'part1'])
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1]).toEqual(['/api/results/direct/local-fail', {
            method: 'POST', retry: 0, signal: expect.any(AbortSignal), body: { error: 'geometry_missing' },
        }])
    })

    it('ne livre rien au nouveau propriétaire lors d’un changement de compte', async () => {
        const { run, request } = job()
        io.post.mockImplementationOnce(() => { globalThis.authStore.getters.user.id = 'other' })
        expect(await run()).toEqual({ ok: false, error: 'cancelled' })
        expect(io.save).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledOnce()
    })

    it('ne décompte ni ne rembourse une annulation pendant la sauvegarde', async () => {
        const { run, request } = job()
        let cancelled = false
        io.save.mockImplementationOnce(async () => {
            cancelled = true
            throw new DOMException('cancelled', 'AbortError')
        })
        expect(await run(() => cancelled)).toEqual({ ok: false, error: 'cancelled' })
        expect(request).toHaveBeenCalledOnce()
    })

    it('hydrate le résultat local si le SSE terminé précède la réponse de local-quota', async () => {
        const { request, run, input } = job()
        await loadLocalRecords(true)
        let result
        request.mockImplementation(async url => {
            if (url.endsWith('/local-quota')) {
                ;[result] = await hydrateLocalItems([{ slug: 'direct', projectSlug: 'p', localOnly: true, status: 'done' }])
                return { ok: true }
            }
            return input
        })
        await run()
        expect(result?.isLocal).toBe(true)
        expect(result?.alternatives[0].dxfs).toHaveLength(10)
    })

    it('livre 600 pièces sans walk, double export ni double décalage de la frame', async () => {
        const { request, live, run } = job()
        const result = await run()
        expect(io.post).toHaveBeenCalledOnce()
        expect(io.pool).not.toHaveBeenCalled()
        expect(result.ok, result.error).toBe(true)
        expect(geoExportDxfSheet).toHaveBeenCalledTimes(10)
        expect(io.save).toHaveBeenCalledOnce()
        expect(io.history).toHaveBeenCalledOnce()
        const [record] = io.save.mock.calls[0]
        expect(record.alternatives[0].report.cutClearance.status).toBe('measured')
        expect(record.resumeSeed.formats).toHaveLength(10)
        const poses = record.manual.options[0].flatMap((sheet, bin) => sheet.poses.map(([id, ...t]) => [id, bin, ...t]))
        expect(poses).toHaveLength(600)
        expect(live).toHaveBeenCalledOnce()
        const [frame] = live.mock.calls[0]
        expect(frame).toMatchObject({ stage: 'final', edgeReal: true, bins: 10, requested: 600, walks: 1 })
        expect(frame.items).toEqual(poses)
        expect(frame.items).toEqual(record.liveLayout.items)
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1]).toMatchObject(['/api/results/direct/local-quota', { body: { placed: 600, layoutCount: 10 } }])
    })

    it.each(['coupe', 'worker'])('reprend le pool avec le budget et la graine intacts en cas de panne de %s', async fault => {
        const { input, request, live, run } = job()
        const { payload } = await buildClientPayload(input)
        if (fault === 'coupe') geoExportDxfSheet.mockResolvedValueOnce(null)
        else {
            vi.spyOn(console, 'warn').mockImplementation(() => {})
            io.post.mockImplementationOnce(() => { throw new Error('worker unavailable') })
        }
        await run()
        expect(io.post).toHaveBeenCalledOnce()
        expect(io.pool).toHaveBeenCalledOnce()
        expect(io.pool.mock.calls[0][1]).toEqual(payload)
        expect(request).toHaveBeenCalledOnce()
        expect(io.save).not.toHaveBeenCalled()
        expect(live).not.toHaveBeenCalled()
    })

    it('annule pendant le contrôle sans relance, facture ni sauvegarde', async () => {
        const { request, live, run } = job()
        let cancelled = false
        io.post.mockImplementationOnce(() => { cancelled = true })
        expect(await run(() => cancelled)).toEqual({ ok: false, error: 'cancelled' })
        expect(io.pool).not.toHaveBeenCalled()
        expect(io.save).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledOnce()
        expect(live).not.toHaveBeenCalled()
    })

    it('livre et facture uniquement le plan du pool après une tentative refusée', async () => {
        const { request, run } = job()
        geoExportDxfSheet.mockResolvedValueOnce(null)
        const layouts = Array.from({ length: 10 }, () => ({
            container_id: 0,
            placed_items: Array.from({ length: 30 }, (_, i) => {
                const x = 2.05 + Math.floor(i / 6) * 84.2
                const y = 2.05 + (i % 6) * 56.1
                return [
                    { item_id: 0, transformation: { rotation: 0, translation: [x - 5, y + 3] } },
                    { item_id: 1, transformation: { rotation: 180, translation: [x + 87.1, y + 51] } },
                ]
            }).flat(),
        }))
        io.pool.mockResolvedValueOnce({ ok: true, result: {
            problem: 'bpp', alternatives: [{ bias: 'left', solution: { layouts } }],
        } })
        const out = await run()
        expect(out.ok, out.error).toBe(true)
        expect(io.post).toHaveBeenCalledTimes(2)
        expect(io.post.mock.calls[1][0].result.directSeries).toBeUndefined()
        expect(io.pool).toHaveBeenCalledOnce()
        expect(io.history).toHaveBeenCalledOnce()
        expect(io.save).toHaveBeenCalledOnce()
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1]).toMatchObject(['/api/results/direct/local-quota', { body: { placed: 600, layoutCount: 10 } }])
    })

    it('conserve les directions multiples dans la recherche normale', async () => {
        await job(['left', 'bottom']).run()
        expect(io.post).not.toHaveBeenCalled()
        expect(io.pool).toHaveBeenCalledOnce()
        expect(io.pool.mock.calls[0][1].engineConfig.biases).toEqual(['left', 'bottom'])
    })
})

describe('Verrou pendant une confirmation de quota muette', () => {
    let index = 0
    const confirmed = { ok: true, status: 'cancelled' }

    async function blocked() {
        const slug = 'held' + (++index)
        const terminal = { slug, ownerId: 'owner', projectSlug: 'p', status: 'failed', wasCancelled: true }
        vi.resetModules()
        const tab = await import('../composables/localSolverRegistry')
        const { input, request } = job()
        const started = Promise.withResolvers()
        const reply = Promise.withResolvers()
        const cancel = Promise.withResolvers()
        const held = new Set()
        // Une fois attribué, le verrou reste pris jusqu'au retour du callback.
        const locks = { async request(name, options, run) {
            held.add(name)
            try { return await run() } finally { held.delete(name) }
        } }
        vi.stubGlobal('window', { navigator: { locks } })
        request.mockResolvedValueOnce(input).mockImplementationOnce((url, options) => {
            started.resolve(options.signal)
            return reply.promise // transport insensible à abort()
        })
        const run = vi.fn((id, opts) => id === slug ? runLocalJobPrivate(slug, opts) : { ok: true })
        tab.configureSolver({ run, cancel: () => cancel.promise })
        vi.useFakeTimers()
        const current = tab.ensureJob({ slug }, { projectSlug: 'p' })
        const transport = await started.promise
        const next = tab.ensureJob({ slug: 'next' }, { projectSlug: 'other' })
        expect(next.phase).toBe('queued')
        expect(held.size).toBe(1)
        return { tab, terminal, slug, current, next, transport, held, reply, cancel, request, run }
    }

    it.each(['flux', 'reçu', 'refus puis flux', 'déconnexion'])(
        'rend le verrou et arrête le POST sans attendre son délai après %s', async mode => {
            const { tab, terminal, slug, current, next, transport, held, reply, cancel, request, run } = await blocked()
            if (mode === 'déconnexion') tab.stopLocalJobs(true)
            else if (mode === 'flux') tab.stopCancelledJobs([terminal])
            else {
                const pending = tab.cancelJob(slug)
                await vi.advanceTimersByTimeAsync(1)
                expect(transport.aborted).toBe(false)
                cancel.resolve(mode === 'reçu' ? confirmed : { ok: true, status: 'done' })
                await pending
                if (mode !== 'reçu') {
                    tab.stopCancelledJobs([{ ...terminal, ownerId: 'other' }])
                    await vi.advanceTimersByTimeAsync(1)
                    expect(held.size).toBe(1)
                    expect(transport.aborted).toBe(false)
                    tab.stopCancelledJobs([terminal])
                }
            }
            await vi.advanceTimersByTimeAsync(1)
            expect(held.size).toBe(0)
            expect(transport.aborted).toBe(true)
            expect(next.phase).toBe(mode === 'déconnexion' ? 'cancelled' : 'done')
            expect(current).toMatchObject({ phase: 'cancelled', result: null })
            const signal = run.mock.calls[0][1].stopSignal
            expect(getEventListeners(signal, 'abort')).toHaveLength(0)
            reply.resolve({ ok: true })
            await vi.advanceTimersByTimeAsync(120_000)
            expect(vi.getTimerCount()).toBe(0)
            expect(io.confirm).not.toHaveBeenCalled()
            expect(io.discard).not.toHaveBeenCalled()
            expect(io.committed.get(slug).quotaPending).toBe(true)
            expect(request.mock.calls.map(([url]) => url)).toEqual([
                '/api/results/' + slug + '/local-payload', '/api/results/' + slug + '/local-quota',
            ])
        })

    it('un reçu tardif de l’ancienne session ne coupe pas la tentative suivante', async () => {
        const { tab, slug, cancel, run, reply } = await blocked()
        const pending = tab.cancelJob(slug)
        tab.stopLocalJobs()
        await vi.advanceTimersByTimeAsync(1)
        const second = Promise.withResolvers()
        run.mockImplementationOnce(() => second.promise)
        const current = tab.ensureJob({ slug }, { projectSlug: 'p' })
        await vi.advanceTimersByTimeAsync(1)
        cancel.resolve(confirmed)
        await pending
        expect(run.mock.calls[1][1].stopSignal.aborted).toBe(false)
        expect(current.phase).toBe('running')
        second.resolve({ ok: true })
        reply.reject(new Error('late'))
        await vi.advanceTimersByTimeAsync(1)
        expect(current.phase).toBe('done')
    })

    it('libère son écouteur après succès, erreur et expiration sans lancer de POST après arrêt', async () => {
        const { boundedAccounting } = await import('../composables/localAccounting')
        const controller = new AbortController()
        const { signal } = controller
        vi.useFakeTimers()
        await expect(boundedAccounting(() => true, 10, signal)).resolves.toBe(true)
        expect(getEventListeners(signal, 'abort')).toHaveLength(0)
        await expect(boundedAccounting(() => { throw new Error('test') }, 10, signal)).rejects.toThrow('test')
        expect(getEventListeners(signal, 'abort')).toHaveLength(0)
        const silent = boundedAccounting(() => new Promise(() => {}), 10, signal)
        const timeout = expect(silent).rejects.toThrow('timeout')
        await vi.advanceTimersByTimeAsync(10)
        await timeout
        expect(getEventListeners(signal, 'abort')).toHaveLength(0)
        controller.abort()
        const post = vi.fn()
        await expect(boundedAccounting(post, 10, signal)).rejects.toThrow('cancelled')
        expect(post).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })
})
