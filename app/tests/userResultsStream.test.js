import { resolve } from 'node:path'
import { nextTick, reactive, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSfc, passthrough } from './helpers/mountSfc'
import * as projectWorkspace from '../utils/projectWorkspace'
import * as resultNav from '../utils/resultNav'
import { API_ROUTES } from '../composables/apiRoutes'

const scope = 'a'.repeat(32) + '.' + 'b'.repeat(32)
const renewedScope = 'c'.repeat(32) + '.' + 'd'.repeat(32)

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
let close
afterEach(() => {
    close?.()
    close = null
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

async function setup(registry = { stopCancelledJobs: vi.fn() }, first = true, resultsScope) {
    const route = reactive({ path: '/project/a', params: { slug: 'a' } })
    const account = reactive({ user: { id: 'alice', resultsScope } })
    const files = reactive({ projectSlug: '/api/project/a', localSubmission: null })
    const sources = []
    const setResults = vi.fn()
    const dialog = ref(false)
    const getters = reactive({ resultsList: [], resultsLoaded: true, resultModalData: {}, needNotification: false })
    const setModalResultData = data => { getters.resultModalData = { ...data } }
    const updateNotification = vi.fn(value => { getters.needNotification = value })
    const hydrate = vi.fn(async rows => rows)
    let finish, fail
    if (first) hydrate.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = resolve
        fail = reject
    }))
    class Stream {
        static CLOSED = 2
        constructor(url) {
            this.url = url
            this.readyState = 0
            this.close = vi.fn(() => { this.readyState = 2 })
            sources.push(this)
        }
        error(state = 2) {
            this.readyState = state
            this.onerror()
        }
        send(slug, needNotification = false) {
            if (this.readyState !== 2) this.readyState = 1
            this.onmessage({ data: JSON.stringify({ type: 'update', data: { items: [{ slug }], needNotification } }) })
        }
    }
    const view = await mountSfc(resolve(__dirname, '../components/UserResults.vue'), {
        globals: {
            useRoute: () => route, useResultDialog: () => dialog,
            useLocale: () => ({ t: key => key }), useCapacityActionRequest: () => ref(null),
            useNuxtData: () => ({ data: ref(null) }), useCheckoutReopenTarget: () => ref(null),
            EventSource: Stream, API_ROUTES,
            globalStore: { getters, actions: { setResults, setModalResultData, updateNotification } },
            filesStore: { getters: files }, authStore: { getters: account },
            hydrateLocalItems: hydrate,
            onBeforeUnmount: fn => { close = fn },
        },
        modules: {
            '~/utils/projectWorkspace': projectWorkspace,
            '~/composables/localSolverRegistry': { hasBackgroundJobs: () => false, ...registry },
            '~/utils/resultNav': resultNav, '~/utils/privacyMode': { projectPrivacyMode: () => null },
            '~/utils/track': {}, '~/utils/entitlementUi': {},
        },
        components: { MainAside: passthrough, ProjectScope: passthrough, ResultModal: passthrough, UiEmptyState: passthrough, UserResultItem: passthrough },
    })
    expect(sources).toHaveLength(1)
    if (first) {
        sources[0].send('first')
        await settle()
        expect(hydrate).toHaveBeenCalledOnce()
    }
    const delivered = () => setResults.mock.calls.flatMap(([rows]) => rows.map(row => row.slug))
    return { route, account, files, sources, hydrate, setResults, updateNotification, delivered, finish, fail, getters, dialog, view }
}

describe('reprise bornée du flux de résultats', () => {
    const advance = ms => vi.advanceTimersByTimeAsync(ms)
    async function start(resultsScope) {
        vi.useFakeTimers()
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const request = vi.fn()
        vi.stubGlobal('$fetch', request)
        const registry = { stopCancelledJobs: vi.fn() }
        const page = setup(registry, false, resultsScope)
        await advance(20)
        return { ...await page, ...registry, request }
    }

    // Une seule surveillance du silence après succès, aucune après démontage.
    function expectLiveTimer() {
        expect(vi.getTimerCount()).toBe(1)
        close()
        close = null
        expect(vi.getTimerCount()).toBe(0)
    }

    it('porte seulement le périmètre sur les flux du projet et de l’accueil, y compris les reprises', async () => {
        const p = await start(scope)
        p.sources[0].error()
        await advance(1000)
        const project = '/api/project/a/results?scope=' + scope
        expect(p.sources.map(s => s.url)).toEqual([project, project])
        p.route.params = {}
        p.route.path = '/home'
        await nextTick()
        expect(p.sources.at(-1).url).toBe('/api/results?scope=' + scope)
        expect(API_ROUTES.RESULTS('a', 'other@invalid.example')).toBe('/api/project/a/results?scope=')
        expect(API_ROUTES.RESULTS(null, '0'.repeat(64))).toBe('/api/results?scope=')
        expect(API_ROUTES.RESULTS(null, '0'.repeat(32))).toBe('/api/results?scope=')
        expect(API_ROUTES.RESULTS(null, null)).toBe('/api/results?scope=')
        expect(API_ROUTES.RESULTS(null, scope.replace('.', '-'))).toBe('/api/results?scope=')
    })

    it('ferme sur sessionChanged sans effet ni reprise, même après une première liste', async () => {
        const p = await start(scope)
        const stream = p.sources[0]
        const old = Promise.withResolvers()
        p.hydrate.mockImplementationOnce(() => old.promise)
        stream.send('first')
        await advance(0)
        p.stopCancelledJobs.mockClear()
        stream.onmessage({ data: '{"type":"sessionChanged"}' })
        stream.error()
        stream.send('foreign', true)
        old.resolve([{ slug: 'obsolete' }])
        await advance(120_000)
        expect(stream.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(1)
        expect(p.delivered()).toEqual([])
        expect(p.stopCancelledJobs).not.toHaveBeenCalled()
        expect(p.updateNotification).not.toHaveBeenCalled()
        expect(p.hydrate).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('un nouveau périmètre du même compte invalide la reprise déjà armée', async () => {
        const p = await start(scope)
        p.sources[0].error()
        p.account.user = { id: 'alice', resultsScope: renewedScope }
        await nextTick()
        await advance(2000)
        expect(p.sources).toHaveLength(2)
        expect(p.sources[1].url).toBe('/api/project/a/results?scope=' + renewedScope)
    })

    const heartbeat = source => source.onmessage({ data: JSON.stringify({ type: 'heartbeat', ts: Date.now() }) })
    const status = (source, slug) => source.onmessage({ data: JSON.stringify({
        type: 'update', ownerId: 'alice', data: { items: [{ slug, projectSlug: 'a', status: 'awaiting_local' }] },
    }) })

    it.each(['projet', 'accueil'])('réouvre un flux %s devenu muet, sans tenir compte de trames invalides', async mode => {
        const p = await start()
        if (mode === 'accueil') {
            p.route.params = {}
            p.route.path = '/home'
            await nextTick()
        }
        const source = p.sources.at(-1)
        source.send('confirmed')
        await advance(60_000)
        for (const data of ['bad', '{"type":"heartbeat"}', '{"type":"heartbeat","ts":"invalid"}',
            '{"type":"update","data":{"items":null}}', '{"type":"update","data":{"items":[null]}}']) {
            source.onmessage({ data })
        }
        await advance(14_999)
        expect(source.close).not.toHaveBeenCalled()
        await advance(1)
        expect(source.close).toHaveBeenCalledOnce()
        source.send('late', true)
        expect(p.delivered()).toEqual(['confirmed'])
        await advance(1000)
        expect(p.sources.at(-1)).not.toBe(source)
        expect(p.sources.at(-1).url).toBe(source.url)
        p.sources.at(-1).send('resumed')
        await advance(0)
        expect(p.delivered()).toEqual(['confirmed', 'resumed'])
        expect(p.request).not.toHaveBeenCalled()
        expect(p.updateNotification).not.toHaveBeenCalled()
    })

    it('les battements et listes valides repoussent une échéance unique, sans hydratation sur battement', async () => {
        const p = await start()
        const source = p.sources[0]
        source.send('done')
        for (let i = 0; i < 6; i++) {
            await advance(i === 3 ? 65_000 : 30_000)
            heartbeat(source)
        }
        expect(p.hydrate).toHaveBeenCalledOnce()
        await advance(70_000)
        source.send('new')
        await advance(70_000)
        expect(p.sources).toHaveLength(1)
        expect(source.close).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(1)
        await advance(5000)
        expect(source.close).toHaveBeenCalledOnce()
    })

    it.each([true, false])('après suspension, laisse passer les trames en attente puis décide une fois (%s)', async alive => {
        const p = await start()
        const source = p.sources[0]
        source.send('done')
        vi.setSystemTime(Date.now() + 300_000)
        await advance(76_000)
        expect(source.close).not.toHaveBeenCalled()
        if (alive) heartbeat(source)
        await advance(2000)
        expect(p.sources).toHaveLength(alive ? 1 : 2)
        expect(source.close).toHaveBeenCalledTimes(alive ? 0 : 1)
    })

    it('les silences répétés consomment les trois mêmes reprises, puis attendent le bouton', async () => {
        const p = await start()
        for (const delay of [1000, 2000, 4000, 0]) {
            const source = p.sources.at(-1)
            source.send('done')
            await advance(75_000 + delay)
            expect(source.close).toHaveBeenCalledOnce()
        }
        await advance(300_000)
        expect(p.sources).toHaveLength(4)
        expect(p.view.byTestId('results-retry')).not.toBeNull()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('après acceptation locale, attend le statut de cette commande même si le flux bat', async () => {
        const p = await start()
        const source = p.sources[0]
        source.send('confirmed')
        await advance(5000)
        p.files.localSubmission = { slug: 'next' }
        await advance(7000)
        heartbeat(source)
        status(source, 'other')
        await advance(999)
        expect(source.close).not.toHaveBeenCalled()
        await advance(1)
        expect(source.close).toHaveBeenCalledOnce()
        await advance(1000)
        status(p.sources[1], 'next')
        await advance(10_000)
        expect(p.delivered()).toEqual(['confirmed', 'other', 'next'])
        expect(p.request).not.toHaveBeenCalled()
    })

    it.each(['avant', 'après', 'autre projet'])('aucune reprise courte si le statut est reçu %s', async mode => {
        const p = await start()
        const source = p.sources[0]
        const gate = Promise.withResolvers()
        p.hydrate.mockImplementationOnce(() => gate.promise)
        source.send('confirmed')
        if (mode === 'autre projet') p.files.projectSlug = '/api/project/b'
        if (mode === 'avant') status(source, 'next')
        p.files.localSubmission = { slug: 'next' }
        if (mode === 'après') {
            await advance(7000)
            status(source, 'next')
        }
        await advance(15_000)
        expect(source.close).not.toHaveBeenCalled()
        expect(p.sources).toHaveLength(1)
        gate.resolve([])
    })

    it('une déconnexion désarme le contrôle du dernier envoi et du flux vivant', async () => {
        const p = await start()
        const source = p.sources[0]
        source.send('done')
        p.files.localSubmission = { slug: 'next' }
        p.account.user = {}
        p.files.localSubmission = { slug: 'late' }
        heartbeat(source)
        await advance(100_000)
        expect(p.sources).toHaveLength(1)
        expect(p.request).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('après un 503, rouvre le flux seul et ignore les événements tardifs', async () => {
        const p = await start()
        const first = p.sources[0]
        first.error()
        first.error()
        await advance(900)
        expect(p.sources).toHaveLength(1)
        await advance(100)
        expect(first.close).toHaveBeenCalledOnce()
        expect(p.sources.map(s => s.url)).toEqual(['/api/project/a/results', '/api/project/a/results'])
        first.send('stale', true)
        first.error()
        p.sources[1].onmessage({ data: JSON.stringify({
            type: 'initial', ownerId: 'alice', data: { items: [{ slug: 'awaiting' }] },
        }) })
        await advance(60_000)
        expect(p.delivered()).toEqual(['awaiting'])
        expect(p.stopCancelledJobs).toHaveBeenCalledOnce()
        expect(p.updateNotification).not.toHaveBeenCalled()
        expect(p.request).not.toHaveBeenCalled()
        expect(p.sources).toHaveLength(2)
        expectLiveTimer()
    })

    it.each([['initial', 'bob'], ['update', null]])('ferme sur propriétaire inattendu avant tout effet (%s)', async (type, ownerId) => {
        const p = await start()
        const first = p.sources[0]
        first.onmessage({ data: JSON.stringify({ type, ownerId, data: { items: [{ slug: 'foreign' }], needNotification: true } }) })
        first.send('late', true)
        first.error()
        await advance(60_000)
        expect(first.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(1)
        expect(p.stopCancelledJobs).not.toHaveBeenCalled()
        expect(p.updateNotification).not.toHaveBeenCalled()
        expect(p.hydrate).not.toHaveBeenCalled()
        expect(p.view.byTestId('results-retry')).toBeNull()
    })

    it.each(['sans réponse', 'ouvert', 'trames sans liste'])('ne reste pas bloqué si le flux est %s', async mode => {
        const p = await start()
        const first = p.sources[0]
        if (mode !== 'sans réponse') first.readyState = 1
        if (mode === 'trames sans liste') {
            first.onmessage({ data: '{"type":"heartbeat"}' })
            first.onmessage({ data: '{"type":"initial","data":{"items":null}}' })
            first.onmessage({ data: 'invalid' })
        }
        await advance(7800)
        expect(p.sources).toHaveLength(1)
        await advance(1400)
        expect(first.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(2)
        p.sources[1].onmessage({ data: '{"type":"initial","data":{"items":[]}}' })
        await advance(60_000)
        expect(p.setResults).toHaveBeenLastCalledWith([])
        expect(p.sources).toHaveLength(2)
        expectLiveTimer()
    })

    it('laisse CONNECTING reprendre sans doublon et invalide la lecture de la connexion précédente', async () => {
        const p = await start()
        const first = p.sources[0]
        const old = Promise.withResolvers()
        p.hydrate.mockImplementationOnce(() => old.promise)
        first.send('obsolete')
        await advance(0)
        first.error(0)
        await advance(5000)
        expect(first.close).not.toHaveBeenCalled()
        first.send('ok')
        await advance(0)
        expect(p.delivered()).toEqual(['ok'])
        old.resolve([{ slug: 'obsolete' }])
        await advance(60_000)
        expect(p.delivered()).toEqual(['ok'])
        expect(p.sources).toHaveLength(1)
        expectLiveTimer()
    })

    it('borne la reconnexion native si elle reste muette malgré des erreurs répétées', async () => {
        const p = await start()
        const first = p.sources[0]
        first.send('ok')
        await advance(10_000)
        first.error(0)
        await advance(6000)
        first.error(0)
        await advance(2000)
        expect(first.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(1)
        await advance(2000) // La reprise native a consommé le premier essai.
        expect(p.sources).toHaveLength(2)
        expect(p.delivered()).toEqual(['ok'])
    })

    it.each(['compte', 'projet', 'démontage'])('abandonne une reprise planifiée au changement de %s', async reason => {
        const p = await start()
        const first = p.sources[0]
        first.error()
        await advance(200)
        if (reason === 'compte') p.account.user = { id: 'bob' }
        if (reason === 'projet') {
            p.route.params = { slug: 'b' }
            p.route.path = '/project/b'
        }
        if (reason === 'démontage') { close(); close = null }
        await nextTick()
        if (reason !== 'démontage') p.sources[1].send('new')
        first.send('late', true)
        await advance(60_000)
        expect(p.sources).toHaveLength(reason === 'démontage' ? 1 : 2)
        expect(p.delivered()).toEqual(reason === 'démontage' ? [] : ['new'])
        expect(p.getters.needNotification).toBe(false)
        if (reason === 'démontage') expect(vi.getTimerCount()).toBe(0)
        else expectLiveTimer()
    })

    it('décompte également les reprises natives si le serveur coupe après chaque liste', async () => {
        const p = await start()
        const first = p.sources[0]
        for (let i = 0; i < 4; i++) {
            first.send('confirmed')
            await advance(0)
            expect(first.close).not.toHaveBeenCalled()
            first.error(0)
            first.error(0)
            await advance(3000)
        }
        expect(first.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(1)
        expect(p.view.byTestId('results-retry')).not.toBeNull()
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each(['muet', 'fermé', 'liste puis fermeture'])('limite les relances du flux %s, une reprise manuelle ne fait aucun POST', async mode => {
        const p = await start()
        for (const delay of [1000, 2000, 4000, 0]) {
            const source = p.sources.at(-1)
            if (mode === 'liste puis fermeture') {
                source.send('confirmed')
                await advance(0)
            }
            if (mode === 'muet') await advance(8000)
            else source.error()
            await advance(delay)
        }
        await advance(90_000)
        expect(p.sources).toHaveLength(4)
        expect(p.sources.every(s => s.close.mock.calls.length === 1)).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
        const retry = p.view.byTestId('results-retry')
        expect(p.view.textOf(retry)).toContain('result.tryAgain')
        retry.props.onClick()
        retry.props.onClick()
        expect(p.sources).toHaveLength(5)
        p.sources.at(-1).send('resumed')
        await advance(60_000)
        expect(p.view.byTestId('results-retry')).toBeNull()
        expect(p.delivered().at(-1)).toBe('resumed')
        expect(p.setResults.mock.calls.filter(([, loaded]) => loaded === false)).toHaveLength(1)
        expect(p.request).not.toHaveBeenCalled()
        expectLiveTimer()
    })
})

describe('annulation après navigation dans un autre projet', () => {
    afterEach(() => vi.resetModules())
    const item = { slug: 'private-job', projectSlug: 'a', status: 'failed', wasCancelled: true, isInProgress: false, localOnly: false }
    const deliver = (stream, row = item) => stream.onmessage({ data: JSON.stringify({
        type: 'initial', data: { items: [row], needNotification: true },
    }) })
    async function move(resultsScope) {
        const messages = []
        const channels = new Set()
        class Channel {
            constructor(name) { this.name = name; channels.add(this) }
            close() { channels.delete(this) }
            postMessage(data) {
                messages.push(data)
                for (const other of channels) if (other !== this && this.name === other.name) other.onmessage?.({ data })
            }
        }
        vi.stubGlobal('window', { BroadcastChannel: Channel })
        vi.stubGlobal('authStore', { getters: { user: { id: 'alice' } } })
        vi.resetModules()
        const sender = await import('../composables/localSolverRegistry')
        vi.resetModules()
        const refresh = vi.fn()
        vi.spyOn(await import('../composables/useUserRefresh'), 'captureQuotaRefresh').mockReturnValue(refresh)
        const receiver = await import('../composables/localSolverRegistry')
        const gate = Promise.withResolvers()
        const run = vi.fn(() => gate.promise)
        const cancel = vi.fn()
        receiver.configureSolver({ run, cancel })
        const page = await setup(receiver, true, resultsScope)
        vi.stubGlobal('authStore', { getters: page.account })
        const job = receiver.ensureJob(item, { projectSlug: 'a' })
        await nextTick()
        expect(channels.size).toBe(0)
        page.route.params = { slug: 'b' }
        page.route.path = '/project/b'
        await nextTick()
        const suffix = resultsScope ? '?scope=' + resultsScope : ''
        expect(page.sources.map(s => s.url)).toEqual(['/api/project/a/results' + suffix, '/api/project/b/results' + suffix])
        const post = vi.fn(async () => ({ ok: true, status: 'cancelled' }))
        vi.stubGlobal('$fetch', post)
        return { ...page, post, refresh, run, cancel, job, receiver, gate, messages, channels,
            signal: () => sender.cancelJob(item.slug) }
    }

    it('la lecture de fond porte le périmètre et ignore sessionChanged même si une seconde alerte attend', async () => {
        const p = await move(scope)
        vi.useFakeTimers()
        await p.signal()
        await vi.advanceTimersByTimeAsync(500)
        const [channel] = p.channels
        channel.onmessage({ data: 1 })
        const read = p.sources[2]
        expect(read.url).toBe('/api/results?scope=' + scope)
        read.onmessage({ data: '{"type":"sessionChanged"}' })
        deliver(read)
        await vi.advanceTimersByTimeAsync(6000)
        expect(read.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(3)
        expect(p.job.phase).toBe('running')
        expect(p.refresh).not.toHaveBeenCalled()
        p.gate.resolve({ ok: true })
    })

    it('un autre propriétaire ne peut annuler en arrière-plan, même avec une seconde alerte en attente', async () => {
        const p = await move()
        vi.useFakeTimers()
        await p.signal()
        await vi.advanceTimersByTimeAsync(500)
        const [channel] = p.channels
        channel.onmessage({ data: 1 })
        const read = p.sources[2]
        read.onmessage({ data: JSON.stringify({ type: 'initial', ownerId: 'bob', data: { items: [item] } }) })
        deliver(read)
        await vi.advanceTimersByTimeAsync(1000)
        expect(read.close).toHaveBeenCalledOnce()
        expect(p.sources).toHaveLength(3)
        expect(p.job.phase).toBe('running')
        expect(p.refresh).not.toHaveBeenCalled()
        expect(p.updateNotification).not.toHaveBeenCalled()
        p.gate.resolve({ ok: true })
    })

    it('déduplique les signaux, seul le serveur arrête le calcul et fait relire le solde', async () => {
        const p = await move()
        const pool = await import('../composables/localPool')
        const stop = vi.spyOn(pool, 'cancelPool')
        await p.signal()
        expect(p.messages).toEqual([1])
        const [channel] = p.channels
        channel.onmessage({ data: 1 })
        await vi.waitFor(() => expect(p.sources).toHaveLength(3))
        expect(p.sources[2].url).toBe('/api/results')
        expect(p.job.phase).toBe('running')
        expect(p.refresh).not.toHaveBeenCalled()
        deliver(p.sources[2])
        await nextTick()
        expect(p.sources[2].close).toHaveBeenCalledOnce()
        expect(p.channels.size).toBe(0)
        await vi.waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith(item.slug))
        expect(p.run.mock.calls[0][1].isCancelled()).toBe(true)
        expect(p.cancel).not.toHaveBeenCalled()
        expect(p.post).toHaveBeenCalledOnce()
        expect(p.refresh).toHaveBeenCalledOnce()
        expect(p.hydrate).toHaveBeenCalledOnce()
        expect(p.updateNotification).not.toHaveBeenCalled()
        expect(p.delivered()).toEqual([])
        p.gate.resolve({ ok: true })
        await settle()
        expect(p.job).toMatchObject({ phase: 'cancelled', result: null })
    })

    it('aucun signal en cas de refus, réponse absente ou changement de compte, aucun arrêt sur message seul', async () => {
        const p = await move()
        const [channel] = p.channels
        expect(channel).toBeDefined()
        channel.onmessage({ data: item })
        p.post.mockResolvedValueOnce({ ok: false, status: 'cancelled' })
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce({ ok: true, status: 'processing' })
            .mockImplementationOnce(async () => {
                p.account.user.id = 'bob'
                return { ok: true, status: 'cancelled' }
            })
        for (let i = 0; i < 4; i++) await p.signal()
        expect(p.messages).toEqual([])
        expect(p.sources.some(s => s.url === '/api/results')).toBe(false)
        expect(p.job.phase).toBe('running')
        expect(p.channels.size).toBe(0)
        p.gate.resolve({ ok: true })
    })

    it('regroupe les alertes pendant une lecture sans perdre la seconde annulation', async () => {
        const p = await move()
        const other = p.receiver.ensureJob({ slug: 'other' }, { projectSlug: 'c', maxConcurrent: 2 })
        vi.useFakeTimers()
        await p.signal()
        await vi.advanceTimersByTimeAsync(500)
        const [channel] = p.channels
        expect(channel).toBeDefined()
        channel.onmessage({ data: 1 })
        channel.onmessage({ data: 1 })
        expect(p.sources).toHaveLength(3)
        deliver(p.sources[2])
        expect(p.job.phase).toBe('cancelled')
        expect(other.phase).toBe('running')
        await vi.advanceTimersByTimeAsync(500)
        expect(p.sources).toHaveLength(4)
        deliver(p.sources[3], { ...item, slug: 'other', projectSlug: 'c', information: 'awaiting_local_expired' })
        expect(other.phase).toBe('cancelled')
        await nextTick()
        expect(p.channels.size).toBe(0)
        expect(p.sources.slice(2).every(s => s.close.mock.calls.length === 1)).toBe(true)
        expect(p.refresh).toHaveBeenCalledTimes(2)
        p.gate.resolve({ ok: true })
    })

    it.each(['account', 'unmount', 'return', 'home', 'finish'])('ferme une lecture en cours et ignore un événement tardif (%s)', async action => {
        const p = await move()
        await p.signal()
        await vi.waitFor(() => expect(p.sources).toHaveLength(3))
        const read = p.sources[2]
        if (action === 'account') p.account.user = { id: 'bob' }
        if (action === 'unmount') { close(); close = null }
        if (action === 'return') { p.route.path = '/project/a'; p.route.params = { slug: 'a' } }
        if (action === 'home') { p.route.path = '/home'; p.route.params = {} }
        if (action === 'finish') p.gate.resolve({ ok: true })
        await settle()
        expect(read.close).toHaveBeenCalledOnce()
        expect(p.channels.size).toBe(0)
        deliver(read)
        expect(p.job.phase).not.toBe('cancelled')
        expect(p.refresh).not.toHaveBeenCalled()
        p.gate.resolve({ ok: true })
    })

    it('ferme une lecture muette ou en erreur et ne déduit rien d’un autre projet ou d’un échec ordinaire', async () => {
        const p = await move()
        vi.useFakeTimers()
        for (const action of ['silent', 'error', 'project', 'interrupted']) {
            await p.signal()
            await vi.advanceTimersByTimeAsync(500)
            const read = p.sources.at(-1)
            expect(read.url).toBe('/api/results')
            if (action === 'error') read.onerror()
            if (action === 'project') deliver(read, { ...item, projectSlug: 'b' })
            if (action === 'interrupted') deliver(read, { ...item, wasCancelled: false, errorCode: 'local_interrupted' })
            await vi.advanceTimersByTimeAsync(6000)
            expect(read.close).toHaveBeenCalledOnce()
            expect(p.job.phase).toBe('running')
        }
        expect(p.sources).toHaveLength(6)
        expect(p.refresh).not.toHaveBeenCalled()
        p.gate.resolve({ ok: true })
    })
})

describe('file des résultats SSE', () => {
    it('arrête le calcul annulé ailleurs avant même la fin d’une lecture du stockage', async () => {
        vi.stubGlobal('authStore', { getters: { user: { id: 'alice' } } })
        const registry = await import('../composables/localSolverRegistry')
        const gate = Promise.withResolvers()
        const cancel = vi.fn()
        const run = vi.fn(() => gate.promise)
        registry.configureSolver({ run, cancel })
        const { sources, hydrate, finish } = await setup(registry)
        const job = registry.ensureJob({ slug: 'j' }, { projectSlug: 'a' })
        const item = { slug: 'j', projectSlug: 'a', status: 'failed', wasCancelled: true, isInProgress: false, localOnly: false }
        const signal = source => source.onmessage({ data: JSON.stringify({ type: 'update', data: { items: [item] } }) })
        try {
            expect(job.phase).toBe('running')
            signal(sources[0])
            expect(job.phase).toBe('cancelled')
            expect(run.mock.calls[0][1].isCancelled()).toBe(true)
            expect(hydrate).toHaveBeenCalledOnce()
            expect(cancel).not.toHaveBeenCalled()
        } finally {
            gate.resolve({ ok: true })
            finish([])
            await settle()
        }
        expect(job.result).toBeNull()
    })

    it('écarte les tâches en attente, les événements et les notifications du compte précédent', async () => {
        const registry = { stopCancelledJobs: vi.fn() }
        const { account, sources, hydrate, delivered, finish, updateNotification } = await setup(registry)
        sources[0].send('stale')
        account.user = { id: 'bob' }
        await nextTick()
        expect(sources[0].close).toHaveBeenCalledOnce()
        registry.stopCancelledJobs.mockClear()
        sources[0].send('late', true)
        expect(registry.stopCancelledJobs).not.toHaveBeenCalled()
        sources[1].send('new', true)
        await settle()
        expect(delivered()).toEqual(['new'])
        finish([{ slug: 'previous' }])
        await settle()
        expect(delivered()).toEqual(['new'])
        expect(hydrate).toHaveBeenCalledTimes(2)
        expect(updateNotification.mock.calls).toEqual([[false], [true]])
    })

    it.each(['direct', 'reconnexion'])('ferme le plan et efface la notification avant le nouveau flux (%s)', async mode => {
        const { account, sources, getters, dialog, finish, delivered } = await setup()
        sources[0].send('queued', true)
        getters.resultModalData = { slug: 'private', localRecord: { alternatives: [{}] } }
        dialog.value = true
        expect(getters.needNotification).toBe(true)
        account.user = mode === 'direct' ? { id: 'bob' } : {}
        expect(dialog.value).toBe(false)
        expect(getters.resultModalData).toEqual({})
        expect(getters.needNotification).toBe(false)
        if (mode === 'reconnexion') {
            expect(sources).toHaveLength(1)
            account.user = { id: 'alice' }
        }
        expect(sources).toHaveLength(2)
        sources[0].send('late', true)
        sources[1].send('new')
        finish([{ slug: 'old' }])
        await settle()
        expect(delivered()).toEqual(['new'])
        expect(getters.needNotification).toBe(false)
        expect(dialog.value).toBe(false)
        expect(getters.resultModalData).toEqual({})
    })

    it.each(['resolve', 'reject'])('ignore une lecture tardive après changement de projet (%s)', async mode => {
        const { route, sources, delivered, finish, fail } = await setup()
        route.params = { slug: 'b' }
        route.path = '/project/b'
        await nextTick()
        expect(sources[1].url).toBe('/api/project/b/results')
        sources[1].send('other-project')
        if (mode === 'resolve') finish([{ slug: 'previous-project' }])
        else fail(new Error('read aborted'))
        await settle()
        expect(delivered()).toEqual(['other-project'])
    })

    it.each(['logout', 'unmount'])('empêche un repli asynchrone après fermeture (%s)', async reason => {
        const { account, sources, delivered, fail } = await setup()
        if (reason === 'logout') account.user = {}
        else { close(); close = null }
        await nextTick()
        fail(new Error('read failed'))
        await settle()
        expect(sources).toHaveLength(1)
        expect(sources[0].close).toHaveBeenCalledOnce()
        expect(delivered()).toEqual([])
    })

    it('préserve l’ordre du flux actif et le repli sans géométrie', async () => {
        const { sources, delivered, fail, hydrate } = await setup()
        sources[0].send('next')
        await nextTick()
        expect(hydrate).toHaveBeenCalledOnce()
        fail(new Error('unavailable'))
        await settle()
        expect(delivered()).toEqual(['first', 'next'])
    })
})
