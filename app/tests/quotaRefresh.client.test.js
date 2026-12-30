import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, reactive, ref } from 'vue'
import { API_ROUTES } from '../composables/apiRoutes'
import { processingType } from '../../constants/files.constants'

const user = (freeRemaining, demoRemaining = 3) => ({ id: 'a', freeRemaining, demoRemaining })
const flush = () => vi.advanceTimersByTimeAsync(0)
const format = { width: 1200, height: 900 }
let plan, cache, store, registry, refresher, auth, post

beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.doMock('~/composables/useUnit', () => ({ getUnitState: () => 'mm' }))
    cache = ref({ ...user(10), name: 'A' })
    auth = {
        getters: reactive({ user: { ...cache.value }, userIsSet: true }),
        actions: {
            setUser: vi.fn(async () => { auth.getters.user = cache.value }),
            applyUser: vi.fn(next => { auth.getters.user = next }),
        },
    }
    plan = vi.fn()
    post = vi.fn(async () => ({ slug: 'j' }))
    vi.stubGlobal('authStore', auth)
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('API_ROUTES', API_ROUTES)
    vi.stubGlobal('globalStore', { actions: { getProjects: vi.fn(async () => {}), setModalNestData: vi.fn() } })
    vi.stubGlobal('tryUseNuxtApp', () => ({ runWithContext: fn => fn() }))
    vi.stubGlobal('useNuxtData', () => ({ data: cache }))
    vi.stubGlobal('useApiFetch', () => plan)
    vi.stubGlobal('$fetch', async (url, opts) => opts?.method === 'POST'
        ? post(url, opts)
        : { name: 'p', slug: 'p', files: [{ slug: 'f', name: 'f.dxf', processingStatus: processingType.done, parts: [{ width: 50, height: 50 }] }] })
    refresher = (await import('../composables/useUserRefresh')).useUserRefresh()
    // Hors du plugin de démarrage, les callbacks n'ont plus de contexte Nuxt.
    vi.stubGlobal('useNuxtData', () => { throw new Error('no context') })
    vi.stubGlobal('useApiFetch', () => { throw new Error('no context') })
    registry = await import('../composables/localSolverRegistry')
    store = (await import('../composables/files')).filesStore
    await store.actions.getProject(API_ROUTES.PROJECT('p'))
})

afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock('~/composables/useUnit')
    vi.doUnmock('../composables/localResultsStore')
    vi.unstubAllGlobals()
})

function expectBalance(n, demo = 3) {
    for (const current of [auth.getters.user, cache.value]) {
        expect(current).toEqual({ ...user(n, demo), name: 'A' })
    }
}

it.each([null, format])('conserve le compte du clic pour le calcul et la liste des projets (%j)', async trial => {
    const id = 'a / é'
    auth.getters.user = { id }
    plan.mockResolvedValue({ ...user(9), id })
    await store.actions.nest('p', trial)
    const headers = { 'X-NestorCut-Expected-Owner': encodeURIComponent(id) }
    expect(post).toHaveBeenCalledWith(API_ROUTES.NEST('p'), expect.objectContaining({
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    }))
    expect(globalStore.actions.getProjects).toHaveBeenCalledWith(expect.objectContaining({ owner: id, request: { headers } }))
})

it.each([null, format])('ignore le succès tardif même après un retour au premier compte (%j)', async trial => {
    const held = Promise.withResolvers()
    post.mockReturnValueOnce(held.promise)
    const submitted = store.actions.nest('p', trial)
    auth.getters.user = { id: 'b' }
    auth.getters.user = user(10)
    held.resolve({ slug: 'j' })
    expect(await submitted).toBeUndefined()
    await flush()
    expect(plan).not.toHaveBeenCalled()
    expect(globalStore.actions.getProjects).not.toHaveBeenCalled()
    expect(globalStore.actions.setModalNestData).not.toHaveBeenCalled()
    expect(store.getters.isNewParams).toBe(true)
    expect(store.getters.nestBusy).toBe(false)
})

it.each([null, format])('invalide aussi la soumission pendant la relecture des projets (%j)', async trial => {
    const held = Promise.withResolvers()
    plan.mockResolvedValue(user(9))
    globalStore.actions.getProjects.mockReturnValueOnce(held.promise)
    const submitted = store.actions.nest('p', trial)
    await flush()
    expect(globalStore.actions.getProjects).toHaveBeenCalledOnce()
    auth.getters.user = { id: 'b' }
    auth.getters.user = user(10)
    held.resolve()
    expect(await submitted).toBeUndefined()
    expect(store.getters.isNewParams).toBe(true)
    expect(store.getters.nestBusy).toBe(false)
})

it('ne lance pas le comparateur si la liste des projets signale un changement de session', async () => {
    plan.mockResolvedValue(user(9))
    globalStore.actions.getProjects.mockResolvedValueOnce(false)
    expect(await store.actions.nest('p', format)).toBeUndefined()
    expect(store.getters.nestBusy).toBe(false)
})

it('ne présente pas le refus de la démo au compte suivant', async () => {
    const held = Promise.withResolvers()
    post.mockReturnValueOnce(held.promise)
    const submitted = store.actions.nest('p')
    auth.getters.user = { id: 'b' }
    held.reject({ response: { status: 402 }, data: { data: { reason: 'demo_quota' } } })
    await submitted
    expect(store.getters.demoQuotaReached).toBe(false)
    expect(store.getters.nestBusy).toBe(false)
})

it('termine les deux formats malgré le remplacement du profil à chaque débit', async () => {
    const formats = [format, { width: 900, height: 900 }]
    vi.doMock('../composables/localResultsStore', () => ({
        getLocalResult: async slug => ({
            slug, projectSlug: 'p', sheets: [[formats[Number(slug)].width, 900]],
            orderSnapshot: { version: 1, jobSlug: slug, projectSlug: 'p', ownerId: 'a',
                files: [{ slug: 'f', requested: 1, mode: 'fixed' }] },
            alternatives: [{ layoutCount: 1, svgSlugs: [['f']], svgPoses: [[0]],
                report: { insideSheet: true, overlapFree: true, spacingOk: true } }],
        }),
    }))
    const { useFormatTrials } = await import('../composables/useFormatTrials')
    plan.mockResolvedValueOnce(user(9)).mockResolvedValueOnce(user(8))
    post.mockResolvedValueOnce({ slug: '0' }).mockResolvedValueOnce({ slug: '1' })
    registry.configureSolver({ run: async () => ({ ok: true }) })
    const scope = effectScope()
    try {
        const trials = scope.run(() => useFormatTrials({
            project: ref('p'), unit: ref('mm'), request: () => store.getters.requestBody,
            geometry: () => store.getters.projectFiles.map(f => f.parts),
            disabled: () => false, submit: store.actions.nest, attempted: new Set(),
            concurrency: () => 1, errorText: code => code || 'unavailable',
        }))
        await trials.start(formats)
        await flush()
        expect(post).toHaveBeenCalledTimes(2)
        expect(trials.results.value.map(row => row.slug)).toEqual(['0', '1'])
        expectBalance(8)
        auth.getters.user = { id: 'b' }
        expect(trials.results.value).toEqual([])
    } finally {
        scope.stop()
    }
})

it('relit les soldes après chaque débit, y compris au comparateur, puis après restitution', async () => {
    const cancel = vi.fn(async () => {})
    registry.configureSolver({ cancel })
    for (const n of [9, 8, 7]) {
        plan.mockResolvedValueOnce({ ...user(n), name: 'other', granted: true, compute: { level: 'privacy' } })
        const submission = store.actions.nest('p', n === 8 ? format : null)
        expect(post).toHaveBeenCalledTimes(10 - n)
        if (n === 8) expect(await submission).toBe('j')
        else await submission
        await flush()
        expectBalance(n)
    }
    plan.mockResolvedValueOnce(user(8))
    await registry.cancelJob('j')
    await flush()
    expectBalance(8)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(plan).toHaveBeenCalledTimes(4)
    for (const [url, opts] of plan.mock.calls) {
        expect(url).toBe('/api/user/plan')
        expect(opts.retry).toBe(0)
    }
    expect(auth.actions.setUser).not.toHaveBeenCalled()
})

it('reprend le solde démo du serveur et respecte un solde nul', async () => {
    plan.mockResolvedValueOnce(user(10, 0))
    await store.actions.nest('demo')
    await flush()
    expectBalance(10, 0)
})

it('préserve les champs propres au profil et au cache, même s’ils diffèrent', async () => {
    cache.value = { ...cache.value, preferredUnit: 'mm', trialEligible: true }
    auth.getters.user = { ...auth.getters.user, preferredUnit: 'in', trialEligible: false }
    plan.mockResolvedValueOnce({ ...user(9), name: 'other', freePlan: true, trialEligible: true })
    await store.actions.nest('p')
    await flush()
    expect(cache.value).toEqual({ ...user(9), name: 'A', preferredUnit: 'mm', trialEligible: true })
    expect(auth.getters.user).toEqual({ ...user(9), name: 'A', preferredUnit: 'in', trialEligible: false })
})

it('garde la démo locale illimitée et son solde nul au sens de l’API', async () => {
    const unlimited = { ...user(10, null), name: 'A', demoUnlimited: true }
    cache.value = { ...unlimited }
    auth.getters.user = { ...unlimited }
    plan.mockResolvedValueOnce(unlimited)
    await store.actions.nest('demo')
    await flush()
    expect(plan).toHaveBeenCalledTimes(1)
    expect(auth.getters.user).toEqual(unlimited)
    expect(cache.value).toEqual(unlimited)
})

it.each([false, true])('relit après un échec local, exception %s', async (crash) => {
    plan.mockResolvedValueOnce(user(9))
    await store.actions.nest('p')
    await flush()
    plan.mockResolvedValueOnce(user(10))
    registry.configureSolver({ run: async () => {
        if (crash) throw new Error('worker')
        return { ok: false, error: 'pool_failed' }
    } })
    const job = registry.ensureJob({ slug: 'j' }, { projectSlug: 'p' })
    await flush()
    expect(job.phase).toBe('error')
    expect(plan).toHaveBeenCalledTimes(2)
    expectBalance(10)
})

it('un 503 ne relance aucun POST et laisse les calculs démarrer', async () => {
    plan.mockRejectedValue(new Error('503'))
    await store.actions.nest('p')
    expect(await store.actions.nest('p', format)).toBe('j')
    await flush()
    expect(post).toHaveBeenCalledTimes(2)
    expect(globalStore.actions.setModalNestData).toHaveBeenCalledTimes(1)
    expect(store.getters.nestError).toBe('')
    expect(plan).toHaveBeenCalled()
    expectBalance(10)
})

it('écarte le relevé antérieur aux débits et regroupe les relectures derrière lui', async () => {
    let release
    plan.mockImplementationOnce(() => new Promise(resolve => { release = resolve })).mockResolvedValueOnce(user(8))
    const first = refresher.refresh()
    await store.actions.nest('p')
    await store.actions.nest('p', format)
    expect(plan).toHaveBeenCalledTimes(1)
    release(user(10))
    await first
    await flush()
    expect(plan).toHaveBeenCalledTimes(2)
    expect(auth.actions.applyUser).toHaveBeenCalledTimes(1)
    expectBalance(8)
})

it('attend la fin de l’annulation avant de relire et ignore le débit périmé', async () => {
    let reply, cancelled
    plan.mockImplementationOnce(() => new Promise(resolve => { reply = resolve })).mockResolvedValueOnce(user(10))
    registry.configureSolver({ cancel: () => new Promise(resolve => { cancelled = resolve }) })
    await store.actions.nest('p')
    await flush()
    const cancellation = registry.cancelJob('j')
    await flush()
    expect(plan).toHaveBeenCalledTimes(1)
    cancelled()
    await cancellation
    await flush()
    expect(plan).toHaveBeenCalledTimes(1)
    reply(user(9))
    await flush()
    expect(plan).toHaveBeenCalledTimes(2)
    expect(auth.actions.applyUser).toHaveBeenCalledTimes(1)
    expectBalance(10)
})

it('abandonne un corps de réponse bloqué et relit le solde de l’annulation', async () => {
    let first
    plan.mockImplementationOnce((url, { signal }) => {
        first = signal
        // En-têtes reçus, corps jamais terminé.
        return new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
    }).mockResolvedValueOnce(user(8)).mockResolvedValueOnce(user(7))
    registry.configureSolver({ cancel: async () => {} })
    await store.actions.nest('p')
    await flush()
    await registry.cancelJob('j')
    await vi.advanceTimersByTimeAsync(4999)
    expect(plan).toHaveBeenCalledTimes(1)
    expect(first?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(first.aborted).toBe(true)
    expect(plan).toHaveBeenCalledTimes(2)
    expectBalance(8)
    await store.actions.nest('p')
    await flush()
    expect(plan).toHaveBeenCalledTimes(3)
    expectBalance(7)
    expect(vi.getTimerCount()).toBe(0)
})

it('ne relit pas pour le compte suivant si le POST finit après un changement de compte', async () => {
    let reply
    post.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
    const submitted = store.actions.nest('p')
    auth.getters.user = { id: 'b' }
    cache.value = auth.getters.user
    reply({ slug: 'j' })
    await submitted
    await flush()
    expect(plan).not.toHaveBeenCalled()
    expect(auth.actions.applyUser).not.toHaveBeenCalled()
})

it('un refus avant débit ne déclenche pas de lecture', async () => {
    post.mockRejectedValueOnce({ data: { statusMessage: 'concurrent_limit' } })
    await store.actions.nest('p')
    await flush()
    expect(store.getters.nestError).toBe('nest.error.concurrent')
    expect(plan).not.toHaveBeenCalled()
})

it('ne sonde pas les comptes payants à chaque calcul', async () => {
    auth.getters.user = { ...cache.value, granted: true }
    cache.value = auth.getters.user
    await store.actions.nest('p')
    await flush()
    expect(plan).not.toHaveBeenCalled()
    expect(auth.actions.applyUser).not.toHaveBeenCalled()
})

it.each(['logout', 'switch', 'foreign'])('ignore une réponse tardive ou étrangère (%s)', async (mode) => {
    let release
    plan.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await store.actions.nest('p')
    await flush()
    expect(plan).toHaveBeenCalledTimes(1)
    if (mode !== 'foreign') {
        auth.getters.user = mode === 'switch' ? { id: 'b' } : {}
        cache.value = auth.getters.user
    }
    const before = { ...cache.value }
    release({ ...user(9), id: mode === 'foreign' ? 'b' : 'a' })
    await flush()
    expect(auth.actions.applyUser).not.toHaveBeenCalled()
    expect(auth.getters.user).toEqual(before)
    expect(cache.value).toEqual(before)
})
