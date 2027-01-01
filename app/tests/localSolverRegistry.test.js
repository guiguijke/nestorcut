import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { computed, effectScope, reactive, ref } from 'vue'

// Le registre est un singleton module-level : réimport forcé par test pour
// isoler l'état (vi.resetModules + import dynamique).
async function freshRegistry(run, cancel) {
    vi.resetModules()
    const mod = await import('../composables/localSolverRegistry')
    mod.configureSolver({
        run: run || (async () => ({ ok: true })),
        cancel: cancel || (async () => {}),
    })
    return mod
}

const job = (slug, itemMap = []) => ({ slug, itemMap })

// Les registres sont indépendants. Seuls le gestionnaire de verrous du
// navigateur et les enregistrements persistés sont communs aux deux onglets.
function sharedLocks() {
    const held = new Map()
    const waiting = []
    function grant(name) {
        const next = waiting.findIndex(entry => entry.name === name)
        if (held.has(name) || next < 0) return
        const [entry] = waiting.splice(next, 1)
        held.set(name, entry)
        entry.signal.removeEventListener('abort', entry.abort)
        Promise.resolve().then(() => entry.run({ name })).then(entry.resolve, entry.reject)
            .finally(() => { if (held.get(name) === entry) close(name) })
    }
    function close(name) {
        held.delete(name)
        grant(name)
    }
    const request = vi.fn((name, { signal, mode }, run) => new Promise((resolve, reject) => {
        expect(mode).toBe('exclusive')
        const entry = { name, signal, run, resolve, reject }
        entry.abort = () => {
            waiting.splice(waiting.indexOf(entry), 1)
            reject(signal.reason)
        }
        signal.addEventListener('abort', entry.abort, { once: true })
        waiting.push(entry)
        grant(name)
    }))
    return { held, waiting, close, request }
}

describe('localSolverRegistry — arbitrage entre onglets', () => {
    const project = { projectSlug: 'atelier' }
    const cancelled = { slug: 'j', ...project, status: 'failed', wasCancelled: true, isInProgress: false, localOnly: false }
    const saved = { slug: 'j', ...project, ownerId: 'owner', alternatives: [{}], quotaPending: false }
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))
    let locks, read
    beforeEach(() => {
        locks = sharedLocks()
        read = vi.fn(async () => null)
        vi.stubGlobal('window', { navigator: { locks } })
        vi.stubGlobal('authStore', { getters: { user: { id: 'owner' } } })
        vi.stubGlobal('globalStore', { getters: { resultsList: [] } })
        vi.doMock('../composables/localResultsStore', async original => ({ ...await original(), getLocalResult: read }))
    })
    afterEach(() => {
        vi.doUnmock('../composables/localResultsStore')
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    it('suit la phase exacte d’un calcul confirmé, seulement dans son projet et son compte', async () => {
        vi.stubGlobal('window', { navigator: {} })
        const account = reactive({ user: { id: 'owner' } })
        vi.stubGlobal('authStore', { getters: account })
        const receipt = Promise.withResolvers()
        const tab = await freshRegistry(() => receipt.promise)
        const phase = computed(() => tab.localPhaseFor('b', 'p'))
        expect(phase.value).toBeNull()
        tab.ensureJob(job('b'), { projectSlug: 'p' })
        tab.ensureJob(job('c'), { projectSlug: 'p' })
        expect(phase.value).toBe('running')
        expect(tab.localPhaseFor('c', 'p')).toBe('queued')
        expect(tab.localPhaseFor('b', 'q')).toBeNull()
        receipt.resolve({ ok: true })
        await receipt.promise
        expect(phase.value).toBe('done')
        account.user = { id: 'second' }
        expect(phase.value).toBeNull()
    })

    it('retire Annuler dès confirmation quand le flux a précédé la prise locale', async () => {
        vi.stubGlobal('window', { navigator: {} })
        const receipt = Promise.withResolvers()
        const tab = await freshRegistry(() => receipt.promise)
        const { useLocalLiveControls } = await import('../composables/useLocalLiveStage')
        const resultsList = ref([{ slug: 'b', projectSlug: 'p', status: 'awaiting_local' }])
        const scope = effectScope()
        try {
            const { cancellableLiveSlug } = scope.run(() => useLocalLiveControls({
                pageSlug: ref('p'), currentOwner: () => 'owner', localSubmission: () => null,
                resultsList, liveResult: ref(null), localPhaseFor: tab.localPhaseFor,
                resetLastParams: vi.fn(), cancelJob: tab.cancelJob,
            }))
            expect(cancellableLiveSlug.value).toBe('b')
            const current = tab.ensureJob(job('b'), { projectSlug: 'p' })
            expect(cancellableLiveSlug.value).toBe('b')
            receipt.resolve({ ok: true })
            await receipt.promise
            expect(current.phase).toBe('done')
            expect(resultsList.value[0].status).toBe('awaiting_local')
            expect(cancellableLiveSlug.value).toBeNull()
        } finally {
            scope.stop()
        }
    })

    it.each([
        [{ ok: true, status: 'cancelled' }, true], [{ ok: false, status: 'done' }, false],
        [{ ok: true, status: 'cancelling' }, false], [undefined, false],
    ])('ne confirme à la carte que l’annulation acquise (%j)', async (reply, confirmed) => {
        const tab = await freshRegistry(undefined, async () => reply)
        expect(await tab.cancelJob('j')).toBe(confirmed)
    })

    it.each(['POST', 'flux'])('la déconnexion arrête le pool même si l’arrêt est déjà demandé (%s)', async mode => {
        vi.stubGlobal('window', { navigator: {} })
        vi.resetModules()
        const tab = await import('../composables/localSolverRegistry')
        const { isPoolCancelled } = await import('../composables/localPool')
        const slug = 'departure' + mode
        const started = Promise.withResolvers()
        const cancel = Promise.withResolvers()
        const running = Promise.withResolvers()
        const entered = Promise.withResolvers()
        tab.configureSolver({ run: () => {
            entered.resolve()
            return running.promise
        } })
        vi.stubGlobal('$fetch', vi.fn(() => {
            started.resolve()
            return cancel.promise
        }))
        const job = tab.ensureJob({ slug }, { projectSlug: 'p' })
        await entered.promise
        expect(job.phase).toBe('running')
        let pending
        if (mode === 'POST') {
            pending = tab.cancelJob(slug)
            await started.promise
        } else tab.stopCancelledJobs([{ slug, projectSlug: 'p', status: 'failed', wasCancelled: true }])
        expect(job.phase).toBe('cancelled')
        expect(isPoolCancelled(slug)).toBe(false)
        tab.stopLocalJobs()
        await vi.waitFor(() => expect(isPoolCancelled(slug)).toBe(true))
        cancel.resolve({ ok: true, status: 'cancelled' })
        await pending
        running.resolve({ ok: true })
        await running.promise
        expect(job.result).toBeNull()
        expect($fetch).toHaveBeenCalledTimes(mode === 'POST' ? 1 : 0)
    })

    it('annule aussi la commande enregistrée pendant le chargement du module d’arrêt', async () => {
        vi.stubGlobal('window', { navigator: {} })
        vi.resetModules()
        const tab = await import('../composables/localSolverRegistry')
        const post = vi.fn(async () => ({ ok: true, status: 'cancelled' }))
        vi.stubGlobal('$fetch', post)
        const second = Promise.withResolvers()
        const run = vi.fn(() => second.promise)
        tab.configureSolver({ run })
        const pending = tab.cancelJob('incoming')
        const current = tab.ensureJob({ slug: 'incoming' }, { projectSlug: 'p' })
        await pending
        expect(post).toHaveBeenCalledExactlyOnceWith('/api/results/incoming/cancel', { method: 'POST' })
        expect(run.mock.calls[0][1].stopSignal.aborted).toBe(true)
        second.resolve({ ok: true })
        await second.promise
        expect(current).toMatchObject({ phase: 'cancelled', result: null })
    })

    it.each(['import', 'POST', 'registre'])('évite de toucher au compte suivant dans un onglet observateur (%s)', async stage => {
        vi.stubGlobal('window', { navigator: {} })
        vi.resetModules()
        const tab = await import('../composables/localSolverRegistry')
        const { isPoolCancelled } = await import('../composables/localPool')
        const slug = 'observer' + stage
        const post = vi.fn(async () => {
            authStore.getters.user.id = 'other'
            return { ok: true, status: 'cancelled' }
        })
        vi.stubGlobal('$fetch', post)
        const pending = tab.cancelJob(slug)
        if (stage === 'import') authStore.getters.user.id = 'other'
        if (stage === 'registre') tab.stopLocalJobs()
        await pending
        expect(post).toHaveBeenCalledTimes(stage === 'POST' ? 1 : 0)
        expect(isPoolCancelled(slug)).toBe(false)
    })

    it.each(['running', 'finalizing'])('arrête le calcul %s après confirmation, sans second POST', async phase => {
        const gate = Promise.withResolvers()
        const cancel = vi.fn()
        const run = vi.fn(slug => slug === 'j' ? gate.promise : Promise.resolve({ ok: true }))
        const tab = await freshRegistry(run, cancel)
        const pool = await import('../composables/localPool')
        const stop = vi.spyOn(pool, 'cancelPool')
        vi.stubGlobal('$fetch', vi.fn())
        const current = tab.ensureJob(job('j'), project)
        await tick()
        const { onLive, isCancelled } = run.mock.calls[0][1]
        onLive({ type: 'progress', stage: 'can-finish' })
        if (phase === 'finalizing') onLive({ stage: 'finalizing' })
        expect(current.phase).toBe(phase)
        const next = tab.ensureJob(job('next'), { projectSlug: 'next' })
        for (const patch of [{ slug: 'wrong' }, { projectSlug: 'other' }, { projectSlug: null },
            { ownerId: 'other' }, { wasCancelled: false }, { status: 'done' }, { status: 'awaiting_local' },
            { isInProgress: true }, { localOnly: true }]) {
            tab.stopCancelledJobs([{ ...cancelled, ...patch }])
        }
        authStore.getters.user.id = 'other'
        tab.stopCancelledJobs([cancelled])
        authStore.getters.user.id = 'owner'
        tab.stopCancelledJobs([cancelled], 'other')
        expect(isCancelled()).toBe(false)
        expect(stop).not.toHaveBeenCalled()
        tab.stopCancelledJobs([cancelled])
        tab.stopCancelledJobs([cancelled])
        await tab.cancelJob('j')
        expect(isCancelled()).toBe(true)
        expect(current).toMatchObject({ phase: 'cancelled', canFinish: false })
        expect(next.phase).toBe('queued')
        await vi.waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith('j'))
        expect(pool.isPoolCancelled('j-zone1')).toBe(true)
        expect(pool.isPoolCancelled('j-mf2')).toBe(true)
        onLive({ stage: 'final' })
        gate.resolve({ ok: true })
        await tick()
        expect(current).toMatchObject({ phase: 'cancelled', result: null })
        expect(next.phase).toBe('done')
        expect(locks.held.size).toBe(0)
        expect(cancel).not.toHaveBeenCalled()
        expect($fetch).not.toHaveBeenCalled()
    })

    it('ne signale pas une seconde panne si la prise échoue après l’annulation', async () => {
        vi.resetModules()
        const tab = await import('../composables/localSolverRegistry')
        await import('../composables/localJobPrivate')
        const gate = Promise.withResolvers()
        const request = vi.fn(() => gate.promise)
        vi.stubGlobal('$fetch', request)
        const current = tab.ensureJob(job('j'), project)
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
        tab.stopCancelledJobs([cancelled])
        gate.reject(new Error('interrupted'))
        await tick()
        expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/results/j/local-payload'])
        expect(current).toMatchObject({ phase: 'cancelled', result: null })
        expect(locks.held.size).toBe(0)
    })

    it('retire aussi bien une attente de verrou qu’une commande encore dans la file locale', async () => {
        const gate = Promise.withResolvers()
        const first = await freshRegistry(() => gate.promise)
        const run = vi.fn()
        const second = await freshRegistry(run)
        first.ensureJob(job('j'), project)
        const waiting = second.ensureJob(job('j'), project)
        await tick()
        const queued = first.ensureJob(job('queued'), project)
        expect(locks.waiting).toHaveLength(1)
        second.stopCancelledJobs([cancelled])
        first.stopCancelledJobs([{ ...cancelled, slug: 'queued' }])
        expect(locks.waiting).toHaveLength(0)
        gate.resolve({ ok: true })
        await tick()
        expect(run).not.toHaveBeenCalled()
        expect(waiting.phase).toBe('cancelled')
        expect(queued.phase).toBe('cancelled')
        expect(locks.held.size).toBe(0)
    })

    it.each([1, 2])('réessaie une seule fois après une interruption transitoire du verrou (%i)', async count => {
        const run = vi.fn(async () => ({ ok: true }))
        const tab = await freshRegistry(run)
        for (let i = 0; i < count; i++) locks.request.mockRejectedValueOnce(new DOMException('interrupted', 'AbortError'))
        const current = tab.ensureJob(job('j'), project)
        await tick()
        expect(locks.request).toHaveBeenCalledTimes(2)
        expect(run).toHaveBeenCalledTimes(2 - count)
        expect(current.phase).toBe(count === 1 ? 'done' : 'cancelled')
    })

    it('ne contourne pas un refus d’accès aux verrous', async () => {
        const run = vi.fn()
        const tab = await freshRegistry(run)
        locks.request.mockRejectedValueOnce(new DOMException('denied', 'SecurityError'))
        const current = tab.ensureJob(job('j'), project)
        await tick()
        expect(current.phase).toBe('cancelled')
        expect(locks.request).toHaveBeenCalledOnce()
        expect(run).not.toHaveBeenCalled()
    })

    // Exécuter le vrai rappel du flux de la page, y compris le garde AVANT
    // l'entrée dans le registre. Seuls les imports Nuxt sont injectés.
    async function reopen(tab, panel = { status: { value: 'ready' } }) {
        const page = readFileSync(new URL('../components/ProjectEditor.vue', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
        const start = page.indexOf('async (job) => {', page.indexOf('() => pickAwaitingLocal('))
        const callback = page.slice(start, page.indexOf(',\n    { immediate: true }', start))
            .replaceAll('await import(', 'await load(')
        const scope = {
            panel, attemptedLocalJobs: new Set(), trialSlugs: new Set(), activeLocalSlug: {},
            isLocalComputeEnabled: () => true, useNuxtData: () => ({}),
            currentOrderOwner: () => authStore.getters.user.id,
            load: async name => ({
                '~/composables/localResultsStore': { getLocalResult: read },
                '~/composables/localSolverRegistry': tab,
                '~/utils/entitlementUi': { maxParallelLocalNests: () => 1 },
            })[name],
        }
        const onJob = new Function(...Object.keys(scope), 'return ' + callback)(...Object.values(scope))
        const item = { slug: 'j', ...project, status: 'awaiting_local' }
        await onJob(item)
        await onJob(item)
        await tick()
    }

    const pending = { ...saved, quotaPending: true, createdAt: 123 }

    it('rouvre après fermeture entre sauvegarde et quota, une prise sous verrou malgré deux événements', async () => {
        const run = vi.fn(async () => ({ ok: true }))
        const tab = await freshRegistry(run)
        read.mockResolvedValue(pending)
        await reopen(tab)
        expect(run).toHaveBeenCalledOnce()
        expect(read).toHaveBeenCalledTimes(2)
        expect(locks.request).toHaveBeenCalledOnce()
        expect(tab.progressFor('atelier').phase).toBe('done')
    })

    it('reçu perdu et flux en retard, respecte le 409 sans confirmation ni remboursement supplémentaire', async () => {
        vi.resetModules()
        const tab = await import('../composables/localSolverRegistry')
        await import('../composables/localJobPrivate')
        const request = vi.fn().mockRejectedValue({ statusCode: 409 })
        vi.stubGlobal('$fetch', request)
        read.mockResolvedValue(pending)
        await reopen(tab)
        await vi.waitFor(() => expect(tab.progressFor('atelier')?.phase).toBe('cancelled'))
        expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/results/j/local-payload'])
        expect(pending.quotaPending).toBe(true)
    })

    it('ne démarre pas le calcul si le panneau a été fermé pendant la lecture', async () => {
        const run = vi.fn()
        const tab = await freshRegistry(run)
        const panel = { status: { value: 'ready' } }
        read.mockImplementationOnce(async () => {
            panel.status.value = 'closed'
            return pending
        })
        await reopen(tab, panel)
        expect(read).toHaveBeenCalledOnce()
        expect(locks.request).not.toHaveBeenCalled()
        expect(run).not.toHaveBeenCalled()
    })

    it('ne transmet pas une ancienne commande après changement de compte pendant la première lecture', async () => {
        const run = vi.fn()
        const tab = await freshRegistry(run)
        read.mockImplementationOnce(async () => {
            authStore.getters.user.id = 'other'
            return pending
        })
        await reopen(tab)
        expect(locks.request).not.toHaveBeenCalled()
        expect(run).not.toHaveBeenCalled()
    })

    it('ne remplace jamais une publication devenue illisible sous verrou', async () => {
        const run = vi.fn()
        const tab = await freshRegistry(run)
        read.mockResolvedValueOnce(pending).mockRejectedValueOnce(new Error('offline'))
        await reopen(tab)
        expect(tab.progressFor('atelier').phase).toBe('cancelled')
        expect(run).not.toHaveBeenCalled()
    })

    it.each([saved, { ...saved, quotaPending: undefined }, { ...pending, ownerId: 'other' },
        { ...pending, projectSlug: 'other' }, { ...pending, copies: [{}] }, { ...pending, createdAt: undefined }])(
        'ne prend pas une clé déjà livrée ou non attribuable %o', async record => {
            const run = vi.fn()
            const tab = await freshRegistry(run)
            read.mockResolvedValue(record)
            await reopen(tab)
            expect(run).not.toHaveBeenCalled()
            expect(locks.request).not.toHaveBeenCalled()
        })

    it.each([null, { ...pending, createdAt: 124 }, { ...pending, ownerId: 'other' }, { ...pending, quotaPending: false }])(
        'une modification entre les deux lectures empêche la reprise %o', async record => {
            const run = vi.fn()
            const tab = await freshRegistry(run)
            read.mockResolvedValueOnce(pending).mockResolvedValueOnce(record)
            await reopen(tab)
            expect(read).toHaveBeenCalledTimes(2)
            expect(run).not.toHaveBeenCalled()
            expect(tab.progressFor('atelier').phase).toBe(record?.quotaPending === false ? 'done' : 'cancelled')
        })

    it('ne reprend pas une publication en attente sans verrou disponible', async () => {
        vi.stubGlobal('window', { navigator: {} })
        const run = vi.fn()
        const tab = await freshRegistry(run)
        read.mockResolvedValue(pending)
        await reopen(tab)
        expect(run).not.toHaveBeenCalled()
    })

    it('un seul solve et une seule publication pour la page et le comparateur, autre projet libre', async () => {
        let finish
        const run = vi.fn(() => new Promise(resolve => { finish = resolve }))
        const a = await freshRegistry(run)
        const second = vi.fn(async () => ({ ok: true }))
        const b = await freshRegistry(second)
        const first = a.ensureJob(job('j'), project)
        const observer = b.ensureJob(job('j'), { ...project, reuseTerminal: true })
        b.ensureJob(job('j'), project)
        b.ensureJob(job('other'), { projectSlug: 'otherProject' })
        await tick()
        expect(first.phase).toBe('running')
        expect(observer.phase).toBe('queued')
        expect(second.mock.calls.map(([slug]) => slug)).toEqual(['other'])
        expect(locks.waiting).toHaveLength(1)
        expect([...locks.held.keys()].join('')).not.toMatch(/owner|atelier/)
        read.mockResolvedValue(saved)
        finish({ ok: true })
        await tick()
        expect(observer).toMatchObject({ phase: 'done', ok: true, result: null })
        expect(run).toHaveBeenCalledOnce()
        expect(second).toHaveBeenCalledOnce()
        expect(locks.held.size).toBe(0)
    })

    it('une fermeture brutale libère la commande pour une reprise unique sans livrer le plan en attente', async () => {
        const a = await freshRegistry(() => new Promise(() => {}))
        const run = vi.fn(async () => ({ ok: false, error: 'geometry' }))
        const b = await freshRegistry(run)
        a.ensureJob(job('j'), project)
        const observer = b.ensureJob(job('j'), project)
        await tick()
        expect(run).not.toHaveBeenCalled()
        read.mockResolvedValue({ ...saved, quotaPending: true })
        locks.close([...locks.held.keys()][0])
        await tick()
        expect(run).toHaveBeenCalledOnce()
        expect(observer).toMatchObject({ phase: 'error', ok: false, error: 'geometry' })
        expect(locks.held.size).toBe(0)
    })

    it.each(['cancelled', 'failed', 'done'])('aucun redémarrage après le statut serveur %s', async status => {
        const run = vi.fn(async () => ({ ok: true }))
        const tab = await freshRegistry(run)
        read.mockResolvedValue({ ...saved, quotaPending: true })
        globalStore.getters.resultsList = [{ ...project, slug: 'j', status }]
        const observer = tab.ensureJob(job('j'), project)
        await tick()
        expect(run).not.toHaveBeenCalled()
        expect(observer.ok).toBe(false)
        expect(observer.result).toBeNull()
        expect(tab.hasActiveJob('atelier')).toBe(false)
    })

    it.each([{ ownerId: 'foreign' }, { projectSlug: 'else' }, { slug: 'wrong' },
        { orderSnapshot: { ownerId: 'owner', jobSlug: 'other', ...project } }])('aucune reprise sur une clé étrangère %o', async fields => {
        const run = vi.fn(async () => ({ ok: true }))
        const tab = await freshRegistry(run)
        read.mockResolvedValue({ ...saved, ...fields })
        const observer = tab.ensureJob(job('j'), project)
        await tick()
        expect(run).not.toHaveBeenCalled()
        expect(observer.ok).toBe(false)
    })

    it.each(['cancel', 'logout', 'switch'])('abandon sans redémarrage après %s', async action => {
        const a = await freshRegistry(() => new Promise(() => {}))
        const run = vi.fn(async () => ({ ok: true }))
        const cancel = vi.fn()
        const b = await freshRegistry(run, cancel)
        a.ensureJob(job('j'), project)
        const observer = b.ensureJob(job('j'), project)
        await tick()
        if (action === 'cancel') await b.cancelJob('j')
        if (action === 'logout') b.stopLocalJobs(true)
        if (action === 'switch') authStore.getters.user.id = 'foreign'
        if (action !== 'switch') expect(locks.waiting).toHaveLength(0)
        locks.close([...locks.held.keys()][0])
        await tick()
        expect(observer.phase).toBe('cancelled')
        expect(run).not.toHaveBeenCalled()
        expect(cancel).toHaveBeenCalledTimes(action === 'cancel' ? 1 : 0)
    })

    it('un onglet saturé ne retient pas le verrou d’une autre commande', async () => {
        let finish
        const run = vi.fn(() => new Promise(resolve => { finish = resolve }))
        const a = await freshRegistry(run)
        const other = vi.fn(async () => ({ ok: true }))
        const b = await freshRegistry(other)
        a.ensureJob(job('first'), { projectSlug: 'other' })
        const queued = a.ensureJob(job('j'), project)
        const free = b.ensureJob(job('j'), project)
        await tick()
        expect(queued.phase).toBe('queued')
        expect(free.phase).toBe('done')
        read.mockResolvedValue(saved)
        finish({ ok: true })
        await tick()
        expect(queued.phase).toBe('done')
        expect(run).toHaveBeenCalledOnce()
        expect(other).toHaveBeenCalledOnce()
        expect(locks.held.size).toBe(0)
    })

    it('ne reprend pas hors délai au réveil si le minuteur est encore suspendu', async () => {
        const a = await freshRegistry(() => new Promise(() => {}))
        const run = vi.fn(async () => ({ ok: true }))
        const b = await freshRegistry(run)
        a.ensureJob(job('j'), project)
        const observer = b.ensureJob(job('j'), project)
        await tick()
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121 * 60_000)
        locks.close([...locks.held.keys()][0])
        await tick()
        expect(observer.phase).toBe('cancelled')
        expect(run).not.toHaveBeenCalled()
    })

    it('sans Web Locks, le registre reste synchrone et dédoublonne dans la page', async () => {
        vi.stubGlobal('window', { navigator: {} })
        const run = vi.fn(async () => ({ ok: true }))
        const tab = await freshRegistry(run)
        tab.ensureJob(job('j'), project)
        tab.ensureJob(job('j'), project)
        expect(run).toHaveBeenCalledOnce()
        expect(read).not.toHaveBeenCalled()
    })

    it('attente bornée sans prise de force ni boucle en cas de refus du verrou', async () => {
        const a = await freshRegistry(() => new Promise(() => {}))
        const run = vi.fn(async () => ({ ok: true }))
        const b = await freshRegistry(run)
        vi.useFakeTimers()
        a.ensureJob(job('j'), project)
        const observer = b.ensureJob(job('j'), project)
        await vi.advanceTimersByTimeAsync(120 * 60_000)
        expect(observer.phase).toBe('cancelled')
        expect(locks.waiting).toHaveLength(0)
        locks.request.mockRejectedValueOnce(new Error('refused'))
        b.ensureJob(job('other'), project)
        await vi.advanceTimersByTimeAsync(1)
        expect(run).not.toHaveBeenCalled()
        expect(locks.request).toHaveBeenCalledTimes(3)
        expect(b.activeJobs()).toHaveLength(0)
    })
})

describe('localSolverRegistry — navigation isolée, file tier, idempotence', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => { vi.restoreAllMocks() })

    it('une finalisation tardive ne rouvre pas une commande annulée', async () => {
        let complete
        const mod = await freshRegistry(async (_, { onLive, isCancelled }) => {
            onLive({ stage: 'finalizing' })
            await new Promise(resolve => { complete = resolve })
            expect(isCancelled()).toBe(true)
            onLive({ stage: 'finalizing' })
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await mod.cancelJob('j1')
        complete()
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(mod.progressFor('p1')).toMatchObject({ phase: 'cancelled', result: null })
    })

    it('ensureJob est idempotent : re-navigation/refresh ne relance PAS', async () => {
        let runs = 0
        const mod = await freshRegistry(async () => { runs += 1; await new Promise(r => setTimeout(r, 20)); return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 60))
        expect(runs).toBe(1)
    })

    // Lot E0 : sans cette transmission, un refus de géométrie sur un job
    // PRÉPARÉ PAR LE SERVEUR (compte Free, projet serveur) retomberait sur
    // « le calcul s'est arrêté de façon inattendue » : le runner n'aurait
    // aucun moyen de nommer la pièce.
    it('transmet l’itemMap du document job au runner, et le { slug, part } du refus à la page', async () => {
        const seen = []
        const mod = await freshRegistry(async (slug, opts) => {
            seen.push(opts?.itemMap)
            return { ok: false, error: 'item_geometry', geom: { slug: 'f1', part: 11 } }
        })
        const map = [{ id: 7, slug: 'f1', part: 11 }]
        mod.ensureJob(job('jg', map), { projectSlug: 'pg', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 40))
        expect(seen).toEqual([map])
        const p = mod.progressFor('pg')
        expect(p.phase).toBe('error')
        expect(p.error).toBe('item_geometry')
        expect(p.geom).toEqual({ slug: 'f1', part: 11 })
    })

    it('cap 1 : le 2e projet attend en file, démarre à la fin du 1er', async () => {
        const started = []
        let release
        const gate = new Promise(r => { release = r })
        const mod = await freshRegistry(async (slug) => {
            started.push(slug)
            if (slug === 'j1') await gate
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 10))
        expect(started).toEqual(['j1']) // j2 en file
        expect(mod.progressFor('p2').phase).toBe('queued')
        release()
        await new Promise(r => setTimeout(r, 20))
        expect(started).toEqual(['j1', 'j2']) // démarre après
    })

    it('cap 3 (Pro) : deux projets tournent en parallèle', async () => {
        const started = []
        let release
        const gate = new Promise(r => { release = r })
        const mod = await freshRegistry(async (slug) => { started.push(slug); await gate; return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 3 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 3 })
        await new Promise(r => setTimeout(r, 10))
        expect(started.sort()).toEqual(['j1', 'j2'])
        release()
        await new Promise(r => setTimeout(r, 20))
    })

    it('cancelJob retire le job de la file et marque cancelled', async () => {
        let release
        const gate = new Promise(r => { release = r })
        const cancelled = []
        const mod = await freshRegistry(
            async () => { await gate; return { ok: true } },
            async (slug) => { cancelled.push(slug) },
        )
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 1 })
        await mod.cancelJob('j2')
        expect(cancelled).toEqual(['j2'])
        release()
        await new Promise(r => setTimeout(r, 20))
        expect(mod.progressFor('p2').phase).toBe('cancelled')
    })

    it('la progression vit dans le registre (frame, zone) — survit à la page', async () => {
        const mod = await freshRegistry(async (slug, { onLive }) => {
            onLive({ type: 'evals', evals: 42 })
            onLive({ type: 'zone', zone: 'B', attempt: 2, attempts: 3 })
            onLive({ feasible: true, items: [], walks: 4 })
            return { ok: true, liveLayout: { stage: 'final' }, itemMap: [] }
        })
        mod.ensureJob(job('j1', [{ id: 0 }]), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 20))
        const p = mod.progressFor('p1')
        expect(p.phase).toBe('done')
        expect(p.evals).toBe(42)
        expect(p.zone.zone).toBe('B')
        expect(p.walks).toBe(4)
        expect(p.itemMap).toEqual([{ id: 0 }])
        expect(p.result.liveLayout.stage).toBe('final')
    })

    it('onLive garde la meilleure frame, pas la dernière (pire −X)', async () => {
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive({ feasible: true, strip_width: 700, density: 0.8, items: [1] })
            onLive({ feasible: true, strip_width: 900, density: 0.5, items: [1] })
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        expect(mod.progressFor('pA').frame.strip_width).toBe(700)
    })

    it('re-subscribe depuis un autre projet ne vole pas le projectSlug', async () => {
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async () => { await gate; return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        expect(mod.progressFor('pA').phase).toBe('running')
        expect(mod.hasActiveJob('pA')).toBe(true)
        expect(mod.hasActiveJob('pB')).toBe(false)
        mod.ensureJob(job('j1'), { projectSlug: 'pB', maxConcurrent: 1 })
        expect(mod.progressFor('pA').phase).toBe('running')
        expect(mod.progressFor('pB')).toBe(null)
        expect(mod.hasActiveJob('pA')).toBe(true)
        expect(mod.hasActiveJob('pB')).toBe(false)
        expect(mod.activeJobs().map((j) => j.projectSlug)).toEqual(['pA'])
        release()
        await new Promise((r) => setTimeout(r, 20))
    })

    it('un job annulé en file ne démarre jamais', async () => {
        const started = []
        let release
        const gate = new Promise(r => { release = r })
        const mod = await freshRegistry(async (slug) => { started.push(slug); if (slug === 'j1') await gate; return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 1 })
        await mod.cancelJob('j2')
        release()
        await new Promise(r => setTimeout(r, 20))
        expect(started).toEqual(['j1'])
    })

    it('re-file d\'un job en ERREUR : phase remise à queued, un seul run en plus (verrou R-5)', async () => {
        let runs = 0
        const mod = await freshRegistry(async () => {
            runs += 1
            return runs === 1 ? { ok: false, error: 'payload_timeout' } : { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 20))
        expect(mod.progressFor('p1').phase).toBe('error')
        // Double re-file (re-navigation pendant qu'un autre job tient le
        // slot) : l'entrée doit repasser queued UNE fois — pas deux entrées
        // en file → pas de double run du même slug.
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 30))
        expect(runs).toBe(2)
        expect(mod.progressFor('p1').phase).toBe('done')
    })

    it('champion registre : fenêtre phase 2 SPP (+1 mm, hauteur plus basse) remplace (verrou R-6)', async () => {
        const frames = [
            { feasible: true, isSpp: true, sheets: [[3000, 1000]], strip_width: 700, used_height: 1900, items: [1] },
            { feasible: true, isSpp: true, sheets: [[3000, 1000]], strip_width: 701, used_height: 1500, items: [1] },
        ]
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            frames.forEach((f) => onLive(f))
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        // L'ancien comparateur (égalité stricte sur strip_width) rejetait la
        // frame phase 2 et la vue live restait figée sur le layout phase 1.
        expect(mod.progressFor('pA').frame.used_height).toBe(1500)
    })

    it('champion registre : BPP à l\'égalité parfaite, la frame fraîche remplace (verrou R-6)', async () => {
        const mk = (i) => ({ feasible: true, isSpp: false, bins: 2, remnant: 400, items: [i] })
        const seen = []
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive(mk(1)); onLive(mk(2)); seen.push('sent')
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        expect(mod.progressFor('pA').frame.items).toEqual([2])
    })

    // C31 (lot 3) : la frame stage 'final' (alternative rang 0 post-pass)
    // est LA conclusion — elle remplace le champion même si une frame
    // moteur brute semble mieux classée (bins moindre ici).
    it('P4 : phase finalizing est active (hasActiveJob, pas de re-run)', async () => {
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive({ feasible: true, strip_width: 600, items: [1] })
            onLive({ stage: 'finalizing' })
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 20))
        expect(mod.progressFor('pA').phase).toBe('finalizing')
        expect(mod.hasActiveJob('pA')).toBe(true)
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        release()
        await new Promise((r) => setTimeout(r, 20))
        expect(mod.progressFor('pA').phase).toBe('done')
    })

    it('champion registre : stage final remplace toujours (verrou C31)', async () => {
        const champ = { feasible: true, isSpp: false, bins: 1, remnant: 900, items: [1] }
        const final = { stage: 'final', feasible: true, isSpp: false, bins: 2, remnant: null, items: [1, 2] }
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive(champ)
            onLive(final)
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        expect(mod.progressFor('pA').frame.stage).toBe('final')
        expect(mod.progressFor('pA').frame.items).toEqual([1, 2])
    })
})

describe('localSolverRegistry — exception non gérée du solve', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.doUnmock('../composables/localJobPrivate') })

    it('le runner réel signale le crash sans transmettre le nom du fichier ni l’URL', async () => {
        const calls = []
        vi.stubGlobal('$fetch', vi.fn(async (url, opts) => { calls.push({ url, body: opts?.body }); return { ok: true } }))
        vi.doMock('../composables/localJobPrivate', () => ({
            runLocalJobPrivate: async () => { throw new Error('lot-exemple.dxf https://example.invalid/error') },
        }))
        const mod = await import('../composables/localSolverRegistry')
        mod.ensureJob(job('jx'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 30))
        expect(calls).toEqual([{
            url: '/api/results/jx/local-fail',
            body: { error: 'crash' },
        }])
        expect(mod.progressFor('p1')).toMatchObject({ phase: 'error', error: 'crash' })
    })
})

// Remplissage maximum : la progression n'est jamais une image, et une image finale à
// moins de lots ne remplace pas celle qui en a plus (piège 7 : l'écran ne recule pas).
describe('localSolverRegistry : remplissage maximum', () => {
    const lotsFrame = (lots, bias = 'left') => ({
        type: 'layout', stage: 'final', feasible: true, isSpp: false, bins: 1, lots, bias, sheets: [[1000, 2000]], items: [[0, 0, 0, 1, 1]],
    })

    it('un événement de progression est gardé à part : il n\'est jamais la frame', async () => {
        let emit
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            opts.onLive({ type: 'progress', stage: 'maxfill', lots: 54, cible: 62, phase: 'search' })
            await new Promise((r) => setTimeout(r, 30))
            return { ok: true }
        })
        mod.ensureJob(job('jm'), { projectSlug: 'pm', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        const p = mod.progressFor('pm')
        expect(p.frame).toBeNull()
        expect(p.maxFill).toEqual({ lots: 54, cible: 62, phase: 'search' })
        emit({ type: 'progress', stage: 'maxfill', lots: 58, cible: null, phase: 'topup' })
        expect(mod.progressFor('pm').maxFill).toEqual({ lots: 58, cible: null, phase: 'topup' })
        await new Promise((r) => setTimeout(r, 40))
    })

    it("la ligne du remplissage maximum disparaît à la finalisation", async () => {
        let emit
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('jf'), { projectSlug: 'pf', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        emit({ type: 'progress', stage: 'maxfill', lots: 60, cible: 61, phase: 'search' })
        expect(mod.progressFor('pf').maxFill).toMatchObject({ lots: 60, cible: 61 })
        emit({ type: 'layout', stage: 'finalizing' })
        expect(mod.progressFor('pf').maxFill).toBeNull()
        release()
        await new Promise((r) => setTimeout(r, 20))
    })

    it('trous remplis par gabarits (holesLive) : gardé jusqu\'à la fin du job, absent sinon', async () => {
        let emit
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('jh'), { projectSlug: 'ph', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        expect(mod.progressFor('ph').holesLive).toBe(false)
        emit({ type: 'progress', stage: 'maxfill', lots: 10, cible: 12, phase: 'search' })
        expect(mod.progressFor('ph').holesLive).toBe(false)
        emit({ type: 'layout', stage: 'explore', items: [[0, 0, 0, 0, 0]], holesLive: true })
        expect(mod.progressFor('ph').holesLive).toBe(true)
        emit({ type: 'progress', stage: 'maxfill', lots: 12, cible: 13, phase: 'search' })
        expect(mod.progressFor('ph').maxFill).toEqual({ lots: 12, cible: 13, phase: 'search' })
        emit({ type: 'layout', stage: 'finalizing' })
        expect(mod.progressFor('ph').holesLive).toBe(true)
        release()
        await new Promise((r) => setTimeout(r, 20))
    })

    it('une image finale à moins de lots ne remplace pas la meilleure', async () => {
        let emit
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('jl'), { projectSlug: 'pl', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        emit(lotsFrame(60, 'bottom'))
        // Le sens `left` n'a encore aucune image : la sienne passe, sous la meilleure globale,
        // pour que sa carte la montre.
        emit(lotsFrame(54, 'left'))
        expect(mod.progressFor('pl').frame).toMatchObject({ lots: 54, bias: 'left' })
        // Mais une image qui ne bat pas celle de son propre sens est ignorée.
        emit(lotsFrame(50, 'left'))
        expect(mod.progressFor('pl').frame.lots).toBe(54)
        emit(lotsFrame(61, 'balanced'))
        expect(mod.progressFor('pl').frame.lots).toBe(61)
        // Une image finale sans lots (job ordinaire) remplace toujours : le comportement d'avant.
        emit({ ...lotsFrame(0), lots: undefined, stage: 'final' })
        expect(mod.progressFor('pl').frame.lots).toBeUndefined()
        release()
        await new Promise((r) => setTimeout(r, 20))
    })
})
