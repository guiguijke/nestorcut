import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

async function tab({ channel = true, storage = true, signedIn = true } = {}) {
    vi.resetModules()
    let current = { id: 'a' }
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const page = Object.assign(new EventTarget(), { location: { replace: vi.fn(), reload: vi.fn() } })
    const doc = Object.assign(new EventTarget(), { documentElement: { hidden: false } })
    const bus = { postMessage: vi.fn(), close: vi.fn() }
    const data = new Map()
    const localStorage = {
        setItem: vi.fn((key, value) => data.set(key, value)),
        getItem: key => data.get(key) ?? null,
        removeItem: key => data.delete(key),
    }
    const fetch = vi.fn()
    const clear = vi.fn()
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', doc)
    vi.stubGlobal('BroadcastChannel', channel ? class { constructor() { return bus } } : undefined)
    vi.stubGlobal('localStorage', storage ? localStorage : undefined)
    vi.stubGlobal('useAsyncData', vi.fn(async () => ({ data: current })))
    vi.stubGlobal('useApiFetch', () => vi.fn())
    vi.stubGlobal('clearNuxtData', clear)
    vi.stubGlobal('$fetch', fetch)
    vi.stubGlobal('defineNuxtPlugin', init => init)
    const { authStore } = await import('../composables/auth')
    const registry = await import('../composables/localSolverRegistry')
    vi.stubGlobal('authStore', authStore)
    if (signedIn) await authStore.actions.setUser()
    const install = (await import('../plugins/sessionLogout.client.js')).default
    install({ runWithContext: fn => fn() })
    now.mockReturnValue(2000)
    const fire = (type, fields) => page.dispatchEvent(Object.assign(new Event(type), fields))
    const stored = value => fire('storage', { key: 'nestorcut.logout.v1', newValue: String(value) })
    return {
        registry, page, doc, bus, data, fetch, clear, fire, stored, now, auth: authStore,
        switchTo: async id => { current = { id }; await authStore.actions.setUser() },
    }
}

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('Déconnexion entre onglets', () => {
    it.each([true, false])('revérifie sans révéler un ancien profil en cours de chargement, canal %s', async channel => {
        const { auth, bus, doc, page, fetch, stored } = await tab({ channel, storage: !channel, signedIn: false })
        let finish, deny
        useAsyncData.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        fetch.mockImplementation(() => new Promise((_, reject) => { deny = reject }))
        const arriving = auth.actions.setUser()
        if (channel) bus.onmessage({ data: 1500 })
        else stored(1500)
        expect(fetch).not.toHaveBeenCalled()
        finish({ data: { id: 'a' } })
        await arriving
        expect(doc.documentElement.hidden).toBe(true)
        expect(fetch).toHaveBeenCalledOnce()
        deny({ response: { status: 401 } })
        await nextTick()
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
        expect(doc.documentElement.hidden).toBe(true)
        expect(auth.getters.userIsSet).toBe(false)
    })

    it('réessaie une vérification hors ligne uniquement au retour du réseau ou du focus', async () => {
        const { auth, fetch, page, fire, stored, bus } = await tab()
        let finish
        fetch.mockRejectedValueOnce(new Error('offline'))
            .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        fire('focus')
        fire('online')
        expect(fetch).not.toHaveBeenCalled()
        stored(-1500)
        bus.onmessage({ data: -1500 })
        await nextTick()
        expect(fetch).toHaveBeenCalledOnce()
        expect(page.location.replace).not.toHaveBeenCalled()
        expect(auth.getters.user.id).toBe('a')
        fire('online')
        fire('focus')
        expect(fetch).toHaveBeenCalledTimes(2)
        finish({ id: 'a' })
        await nextTick()
        fire('focus')
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(auth.getters.user.id).toBe('a')
    })

    it('rattrape la révocation au focus après une panne sur le seul canal disponible', async () => {
        const { auth, fetch, page, fire, bus } = await tab({ storage: false })
        fetch.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce({ response: { status: 401 } })
        bus.onmessage({ data: -1500 })
        await nextTick()
        expect(auth.getters.user.id).toBe('a')
        fire('focus')
        await nextTick()
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('revérifie au focus si le navigateur ne dispose ni du canal ni du stockage', async () => {
        const { fetch, page, fire } = await tab({ storage: false, channel: false })
        fetch.mockRejectedValueOnce({ response: { status: 401 } })
        fire('focus')
        fire('focus')
        await nextTick()
        expect(fetch).toHaveBeenCalledOnce()
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
    })

    it('oublie les plans du compte précédent même lors d’un changement sans signal', async () => {
        const { registry, switchTo, page } = await tab()
        registry.configureSolver({ run: async () => ({ ok: true, alternatives: [{}] }) })
        const old = registry.ensureJob({ slug: 'x' }, { projectSlug: 'demo' })
        await nextTick()
        expect(old.result).not.toBeNull()
        await switchTo('b')
        expect(registry.progressFor('demo')).toBeNull()
        expect(old.result).toBeNull()
        expect(page.location.replace).not.toHaveBeenCalled()
    })

    it('émet une date sans identifiant après confirmation, même après effacement du stockage', async () => {
        const { auth, data, bus, fetch, page } = await tab()
        fetch.mockImplementation(async () => { data.clear(); return {} })
        expect(await auth.actions.logout()).toBe(true)
        expect(bus.postMessage).toHaveBeenCalledExactlyOnceWith(2000)
        expect(data.get('nestorcut.logout.v1')).toBe('2000')
        expect(page.location.replace).not.toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('conserve le profil après réponse perdue et demande seulement une vérification aux autres onglets', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const { auth, bus, data, fetch, page } = await tab()
        fetch.mockRejectedValueOnce(new Error('offline'))
        expect(await auth.actions.logout()).toBe(false)
        expect(auth.getters.user.id).toBe('a')
        expect(page.location.replace).not.toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(data.get('nestorcut.logout.v1')).toBe('-2000')
        expect(bus.postMessage).toHaveBeenCalledExactlyOnceWith(-2000)
    })

    it('ignore une lecture du compte commencée avant la déconnexion locale', async () => {
        const { auth, fetch } = await tab()
        let finish
        useAsyncData.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        const pending = auth.actions.setUser()
        fetch.mockResolvedValueOnce({})
        await auth.actions.logout()
        finish({ data: { id: 'a' } })
        await pending
        expect(auth.getters.userIsSet).toBe(false)
        expect(auth.getters.user.id).toBeUndefined()
    })

    it('isole la file d’un nouveau compte des messages du précédent', async () => {
        const { registry, auth, switchTo, fetch } = await tab()
        const attempts = []
        registry.configureSolver({ run: (_, options) => new Promise(resolve => attempts.push({ options, resolve })) })
        registry.ensureJob({ slug: 'shared' }, { projectSlug: 'demo' })
        fetch.mockResolvedValueOnce({})
        await auth.actions.logout()
        await switchTo('b')
        const fresh = registry.ensureJob({ slug: 'shared' }, { projectSlug: 'demo' })
        expect(attempts).toHaveLength(2)
        attempts[0].options.onLive({ items: [[1, 0, 0, 0]] })
        attempts[0].resolve({ ok: true, alternatives: [{}] })
        await nextTick()
        expect(fresh.frame).toBeNull()
        expect(fresh.phase).toBe('running')
        expect(fresh.result).toBeNull()
        attempts[1].resolve({ ok: true })
    })

    it('masque la page, oublie le plan et bloque les réponses tardives sans appel serveur', async () => {
        const { auth, registry, fetch, bus, doc, page, clear, stored } = await tab()
        let finish, worker, resolveUser
        const run = vi.fn((_, options) => {
            worker = options
            worker.onLive({ items: [[1, 0, 0, 0]] })
            return new Promise(resolve => { finish = resolve })
        })
        const cancel = vi.fn()
        registry.configureSolver({ run, cancel })
        const job = registry.ensureJob({ slug: 'j1' }, { projectSlug: 'project' })
        registry.ensureJob({ slug: 'j2' }, { projectSlug: 'project' })
        expect(job.frame).not.toBeNull()
        useAsyncData.mockImplementationOnce(() => new Promise(resolve => { resolveUser = resolve }))
        const pending = auth.actions.setUser()
        bus.onmessage({ data: 1500 })
        stored(1500)
        expect(doc.documentElement.hidden).toBe(true)
        expect(auth.getters.userIsSet).toBe(false)
        expect(clear).toHaveBeenCalledExactlyOnceWith('user')
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
        expect(worker.isCancelled()).toBe(true)
        expect(job.frame).toBeNull()
        expect(registry.progressFor('project')).toBeNull()
        worker.onLive({ items: [[1, 0, 0, 0]] })
        finish({ ok: true, alternatives: [{}] })
        resolveUser({ data: { id: 'a' } })
        await pending
        expect(auth.getters.user.id).toBeUndefined()
        expect(auth.actions.applyUser({ id: 'a' })).toBe(false)
        expect(job.result).toBeNull()
        registry.ensureJob({ slug: 'j3' }, { projectSlug: 'project' })
        expect(run).toHaveBeenCalledOnce()
        expect(cancel).not.toHaveBeenCalled()
        expect(fetch).not.toHaveBeenCalled()
        expect(bus.postMessage).not.toHaveBeenCalled()
    })

    it('utilise storage sans BroadcastChannel, sans réagir aux effacements ordinaires', async () => {
        const { stored, fire, page, fetch } = await tab({ channel: false })
        fire('storage', { key: null, newValue: null })
        stored('invalid')
        expect(page.location.replace).not.toHaveBeenCalled()
        stored(1500)
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
        expect(fetch).not.toHaveBeenCalled()
    })

    it('invalide sans stockage avec le seul canal et ne repasse pas par la déconnexion', async () => {
        const { bus, page, fetch } = await tab({ storage: false })
        bus.onmessage({ data: 1500 })
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
        expect(fetch).not.toHaveBeenCalled()
    })

    it('ne déconnecte pas un compte ouvert après le départ de la requête', async () => {
        const { auth, switchTo, bus, fetch, page, doc } = await tab()
        await switchTo('b')
        fetch.mockResolvedValue({ id: 'b' })
        bus.onmessage({ data: 1500 })
        await nextTick()
        expect(auth.getters.user.id).toBe('b')
        expect(doc.documentElement.hidden).toBe(false)
        expect(page.location.replace).not.toHaveBeenCalled()
    })

    it('ne déduit rien d’une panne mais réagit à la révocation confirmée après réponse perdue', async () => {
        const { fetch, page, auth, bus, stored } = await tab()
        fetch.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce({ response: { status: 401 } })
        stored(-1400)
        bus.onmessage({ data: -1400 })
        await nextTick()
        expect(fetch).toHaveBeenCalledOnce()
        expect(auth.getters.user.id).toBe('a')
        expect(page.location.replace).not.toHaveBeenCalled()
        stored(-1500)
        await nextTick()
        expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/user/plan', '/api/user/plan'])
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
    })

    it('n’applique pas une relecture tardive au nouveau compte', async () => {
        const { auth, fetch, stored, switchTo, page } = await tab()
        let reject
        fetch.mockImplementation(() => new Promise((_, no) => { reject = no }))
        stored(-1500)
        await switchTo('b')
        reject({ response: { status: 401 } })
        await nextTick()
        expect(auth.getters.user.id).toBe('b')
        expect(page.location.replace).not.toHaveBeenCalled()
    })

    it('ne réaffiche pas le document restauré du cache après une déconnexion manquée', async () => {
        const { data, page, doc, fire } = await tab()
        fire('pagehide', { persisted: true })
        expect(doc.documentElement.hidden).toBe(true)
        data.set('nestorcut.logout.v1', '1500')
        fire('pageshow', { persisted: true })
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
        expect(doc.documentElement.hidden).toBe(true)
    })

    it('réaffiche une page restaurée après validation du même compte, sans copier le profil de la réponse', async () => {
        const { fetch, page, doc, fire, auth } = await tab()
        fetch.mockResolvedValueOnce({ id: 'a', name: 'other' })
        fire('pagehide', { persisted: true })
        fire('pageshow', { persisted: true })
        expect(doc.documentElement.hidden).toBe(true)
        await nextTick()
        await nextTick()
        expect(doc.documentElement.hidden).toBe(false)
        expect(auth.getters.user.name).toBeUndefined()
        expect(page.location.replace).not.toHaveBeenCalled()
    })

    it('ne présente jamais le nouveau compte sur l’ancienne page', async () => {
        const { auth, stored, page, fetch, doc } = await tab()
        fetch.mockResolvedValueOnce({ id: 'b' })
        stored(-1400)
        await nextTick()
        expect(doc.documentElement.hidden).toBe(true)
        expect(auth.getters.user.id).toBeUndefined()
        expect(page.location.replace).toHaveBeenCalledExactlyOnceWith('/')
    })

    it('garde le document restauré masqué si son compte ne peut plus être vérifié', async () => {
        const { fetch, page, doc, fire, auth } = await tab()
        fetch.mockRejectedValueOnce(new Error('offline'))
        fire('pagehide', { persisted: true })
        fire('pageshow', { persisted: true })
        await nextTick()
        await nextTick()
        expect(doc.documentElement.hidden).toBe(true)
        expect(page.location.reload).toHaveBeenCalledOnce()
        expect(page.location.replace).not.toHaveBeenCalled()
        expect(auth.getters.user.id).toBe('a')
    })
})
