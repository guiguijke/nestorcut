import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, ref } from 'vue'
import { useLocalLiveControls, useLocalLiveStage } from '../composables/useLocalLiveStage'

const running = (slug, projectSlug = 'p') => ({
    slug, projectSlug, startedAt: 10, phase: 'running', walks: 3, evals: 18,
    frame: { items: [slug], density: 0.8 }, itemMap: [{ slug }],
    holesLive: true, zone: { zone: 2 }, maxFill: { lots: 4 },
})
const done = (slug, projectSlug) => ({
    ...running(slug, projectSlug), phase: 'done',
    result: { liveLayout: { items: [slug], stage: 'final' }, itemMap: [{ slug: 'final' }] },
})

let scope
afterEach(() => { scope.stop(); vi.useRealTimers() })
function mount(job) {
    const jobs = reactive({ p: job })
    const pageSlug = ref('p')
    const user = ref('first')
    const orderChanged = ref(false)
    const liveResult = ref(null)
    const awaitingLocalJob = ref(null)
    const submitted = ref(null)
    const localModeCtl = { elapsed: ref(0), startTimer: vi.fn(), stopTimer: vi.fn() }
    scope = effectScope()
    const stage = scope.run(() => useLocalLiveStage({
        pageSlug, currentOwner: () => user.value, progressFor: slug => jobs[slug] || null,
        localModeCtl, liveResult, orderChanged, awaitingLocalJob, localSubmission: () => submitted.value,
    }))
    return { ...stage, jobs, pageSlug, user, awaitingLocalJob, submitted, orderChanged, liveResult, localModeCtl }
}

it.each(['queued', 'running', 'cancelled', 'error', 'done'])(
    'ne prête ni la dernière image ni le plan terminé de A à B sans image (%s)', async phase => {
        const s = mount(done('a'))
        expect(s.stageLive.value).toMatchObject({ slug: 'a', liveLayout: { stage: 'final' }, itemMap: [{ slug: 'final' }] })
        s.jobs.p = { projectSlug: 'p', slug: 'b', phase, startedAt: 20 }
        await nextTick()
        expect(s.stageLive.value).toBeNull()
        expect(s.localReveal.value).toBeNull()
        expect(s.localLive.value).toBeNull()
        expect(s.localQueued.value).toBe(phase === 'queued')
        expect(s.localComputeRunning.value).toBe(['queued', 'running'].includes(phase))
    },
)

it('conserve le champion pendant un silence du même calcul et fusionne les compteurs sans relancer le chrono', async () => {
    const s = mount(running('a'))
    const image = s.stageLive.value.liveLayout
    const job = s.jobs.p
    s.jobs.p = null
    await nextTick()
    expect(s.stageLive.value.liveLayout).toBe(image)
    Object.assign(job, { frame: null, walks: 4, evals: 30 })
    s.jobs.p = job
    s.localModeCtl.elapsed.value = 12
    await nextTick()
    expect(s.stageLive.value.liveLayout).toBe(image)
    expect(s.stageLive.value).toMatchObject({
        slug: 'a', compute: { vcores: 4 }, itemMap: [{ slug: 'a' }],
        progress: { elapsed_sec: 12, evals: 30, maxFill: { lots: 4 } },
    })
    expect(s.localModeCtl.startTimer).toHaveBeenCalledTimes(1)
    Object.assign(job, { phase: 'finalizing', frame: { ...image, stage: 'finalizing' }, maxFill: null })
    await nextTick()
    expect(s.stageLive.value.progress.stage).toBe('finalizing')
    expect(s.stageLive.value.progress.maxFill).toBeUndefined()
    Object.assign(job, done('a'))
    await nextTick()
    expect(s.localComputeRunning.value).toBe(false)
    expect(s.stageLive.value).toBe(s.localReveal.value)
    expect(s.localModeCtl.stopTimer).toHaveBeenCalled()
})

it('redémarre le chrono et retire le champion si un autre calcul démarre entre deux publications', async () => {
    const s = mount(running('a'))
    s.jobs.p = { ...running('b'), frame: null }
    await nextTick()
    expect(s.localModeCtl.startTimer).toHaveBeenCalledTimes(2)
    expect(s.stageLive.value).toBeNull()
    s.jobs.p.frame = { items: ['b'] }
    await nextTick()
    expect(s.stageLive.value).toMatchObject({ slug: 'b', liveLayout: { items: ['b'] } })
})

it('ne réutilise pas une image après le réarmement du même slug en erreur', async () => {
    const s = mount(running('a'))
    s.jobs.p.phase = 'error'
    await nextTick()
    Object.assign(s.jobs.p, { phase: 'queued', startedAt: 30, frame: null })
    await nextTick()
    expect(s.stageLive.value).toBeNull()
})

it('publie immédiatement le projet déjà actif au retour, sans attendre une nouvelle image', async () => {
    const s = mount(running('a'))
    s.pageSlug.value = 'q'
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    expect(s.localComputeRunning.value).toBe(false)
    expect(s.localHolesLive.value).toBe(false)
    expect(s.localZonePhase.value).toBeNull()
    s.pageSlug.value = 'p'
    await nextTick()
    expect(s.stageLive.value?.slug).toBe('a')
    expect(s.localComputeRunning.value).toBe(true)
    expect(s.localZonePhase.value).toMatchObject({ zone: 2 })
    expect(s.localHolesLive.value).toBe(true)
    expect(s.localWalks.value).toBe(3)
})

it('passe directement au plan déjà terminé du projet suivant, même si les slugs de calcul coïncident', async () => {
    const s = mount(running('a'))
    s.jobs.q = done('a', 'q')
    s.pageSlug.value = 'q'
    await nextTick()
    expect(s.stageLive.value?.liveLayout.stage).toBe('final')
    expect(s.localComputeRunning.value).toBe(false)
})

it.each(['running', 'done'])('efface aussi le dessin à la déconnexion (%s) malgré une absence de progression', async phase => {
    const s = mount(phase === 'done' ? done('a') : running('a'))
    expect(s.stageLive.value?.slug).toBe('a')
    s.jobs.p = null
    s.user.value = null
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    expect(s.localLive.value).toBeNull()
    expect(s.localComputeRunning.value).toBe(false)
    s.user.value = 'second'
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    s.jobs.p = running('b')
    await nextTick()
    expect(s.stageLive.value?.slug).toBe('b')
})

it('conserve le plan du même calcul après éviction du registre et respecte la commande et la vue serveur', async () => {
    const s = mount(done('a'))
    s.jobs.p.result = s.jobs.p.frame = null
    await nextTick()
    expect(s.stageLive.value?.slug).toBe('a')
    s.orderChanged.value = true
    expect(s.stageLive.value).toBeNull()
    s.liveResult.value = { slug: 'remote' }
    expect(s.stageLive.value?.slug).toBe('remote')
})

it('attend une progression absente à la reprise puis publie le plan réellement reçu', async () => {
    const s = mount(done('a'))
    s.pageSlug.value = 'q'
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    s.jobs.q = { projectSlug: 'q', slug: 'b', phase: 'done' }
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    s.jobs.q.result = { liveLayout: { items: ['restored'] } }
    await nextTick()
    expect(s.stageLive.value).toMatchObject({ slug: 'b', liveLayout: { items: ['restored'] } })
})

it.each(['second', 'return'])('ignore une entrée encore présente après une bascule de compte (%s)', async mode => {
    const s = mount(running('a'))
    s.user.value = 'second'
    if (mode === 'return') s.user.value = 'first'
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    s.jobs.p.frame = { items: ['late'] }
    await nextTick()
    expect(s.stageLive.value).toBeNull()
    s.jobs.p = running('b')
    await nextTick()
    expect(s.stageLive.value?.slug).toBe('b')
})

it('ne surveille plus le registre après le démontage, même si une publication attend son tour', async () => {
    const s = mount(null)
    s.jobs.p = running('a')
    scope.stop()
    await nextTick()
    s.jobs.p = running('b')
    await nextTick()
    expect(s.localModeCtl.startTimer).not.toHaveBeenCalled()
    expect(s.stageLive.value).toBeNull()
})

it('conserve B confirmé pendant le retard du flux qui compare encore à A, même après éviction', async () => {
    const s = mount(running('b'))
    s.awaitingLocalJob.value = { slug: 'b', projectSlug: 'p' }
    s.submitted.value = { slug: 'b', matches: true }
    s.orderChanged.value = true
    expect(s.stageLive.value?.slug).toBe('b')
    s.jobs.p = done('b')
    await nextTick()
    expect(s.localComputeRunning.value).toBe(false)
    expect(s.stageLive.value).toBe(s.localReveal.value)
    s.jobs.p = null
    await nextTick()
    expect(s.stageLive.value?.liveLayout.stage).toBe('final')

    // 5 pièces puis retour à 3 (A) : aucune de ces commandes n'est B.
    s.submitted.value = { slug: 'b', matches: false }
    expect(s.stageLive.value).toBeNull()
    s.orderChanged.value = false
    expect(s.stageLive.value).toBeNull()
    s.submitted.value = { slug: 'b', matches: true }
    s.orderChanged.value = true
    expect(s.stageLive.value?.slug).toBe('b')

    // Après réception, le dernier résultat redevient la référence habituelle.
    s.awaitingLocalJob.value = null
    s.orderChanged.value = false
    expect(s.stageLive.value?.slug).toBe('b')
    s.orderChanged.value = true
    expect(s.stageLive.value).toBeNull()
})

it('ne prête pas la révélation à une autre tentative, un autre projet ou compte', async () => {
    const s = mount(done('b'))
    s.submitted.value = { slug: 'b', matches: true }
    s.awaitingLocalJob.value = { slug: 'c', projectSlug: 'p' }
    expect(s.stageLive.value).toBeNull()
    s.awaitingLocalJob.value = { slug: 'b', projectSlug: 'q' }
    expect(s.stageLive.value).toBeNull()
    s.awaitingLocalJob.value = { slug: 'b', projectSlug: 'p' }
    expect(s.stageLive.value?.slug).toBe('b')
    s.user.value = 'second'
    await nextTick()
    expect(s.stageLive.value).toBeNull()
})

it.each(['cancelled', 'error'])('ne révèle rien pour B en phase %s en attente du flux', async phase => {
    const s = mount(done('a'))
    s.submitted.value = { slug: 'b', matches: true }
    s.awaitingLocalJob.value = { slug: 'b', projectSlug: 'p' }
    s.jobs.p = { ...done('b'), phase }
    await nextTick()
    expect(s.stageLive.value).toBeNull()
})

it.each(['reprise', 'retour', 'comparaison'])(
    'garde le plan confirmé du même calcul sans marqueur de ce clic (%s)', async mode => {
        const s = mount(done('b'))
        s.awaitingLocalJob.value = { slug: 'b', projectSlug: 'p' }
        if (mode === 'comparaison') s.submitted.value = { slug: 'other-format', matches: true }
        if (mode === 'retour') {
            s.pageSlug.value = 'q'
            await nextTick()
            expect(s.stageLive.value).toBeNull()
            s.pageSlug.value = 'p'
            await nextTick()
        }
        expect(s.stageLive.value?.slug).toBe('b')
        s.orderChanged.value = true
        expect(s.stageLive.value).toBeNull()
        s.orderChanged.value = false
        s.user.value = 'second'
        await nextTick()
        expect(s.stageLive.value).toBeNull()
    },
)

function controls(initial = null) {
    vi.useFakeTimers()
    const pageSlug = ref('p')
    const user = ref('first')
    const sent = ref(initial)
    const resultsList = ref([])
    const phases = reactive({})
    const liveResult = ref(null)
    scope = effectScope()
    const resetLastParams = vi.fn()
    const cancelJob = vi.fn()
    const state = scope.run(() => useLocalLiveControls({
        resetLastParams, cancelJob,
        pageSlug, currentOwner: () => user.value, localSubmission: () => sent.value,
        resultsList, liveResult, localPhaseFor: slug => phases[slug] || null,
    }))
    return { ...state, pageSlug, user, sent, resultsList, phases, liveResult, resetLastParams, cancelJob }
}

it('attend seulement le premier signal du clic accepté tant que la commande reste identique', async () => {
    const s = controls({ slug: 'a', matches: true })
    expect(s.pendingOrder.value).toBe(false)
    s.sent.value = { slug: 'b', matches: true }
    await nextTick()
    expect(s.pendingOrder.value).toBe(true)
    s.sent.value.matches = false
    expect(s.pendingOrder.value).toBe(false)
    s.sent.value.matches = true
    vi.advanceTimersByTime(1200)
    expect(s.pendingOrder.value).toBe(true)
    s.resultsList.value = [{ slug: 'b', projectSlug: 'p', status: 'failed' }]
    await nextTick()
    expect(s.pendingOrder.value).toBe(false)
    s.resultsList.value = []
    await nextTick()
    expect(s.pendingOrder.value).toBe(false)
})

it('réaffiche le bandeau si le flux manque, sans prolongation par les autres tâches', async () => {
    const s = controls()
    s.sent.value = { slug: 'b', matches: true }
    await nextTick()
    vi.advanceTimersByTime(3500)
    s.sent.value = { slug: 'b', matches: true }
    s.resultsList.value = [{ slug: 'a', projectSlug: 'p' }, { slug: 'b', projectSlug: 'q' }]
    await nextTick()
    expect(s.pendingOrder.value).toBe(true)
    vi.advanceTimersByTime(1500)
    expect(s.pendingOrder.value).toBe(false)
    s.sent.value = { slug: 'c', matches: true }
    await nextTick()
    expect(s.pendingOrder.value).toBe(true)
    scope.stop()
    expect(vi.getTimerCount()).toBe(0)
})

it.each(['compte', 'projet', 'erreur'])('retire définitivement l’attente après changement ou échec (%s)', async mode => {
    const s = controls()
    s.sent.value = { slug: 'a', matches: true }
    await nextTick()
    expect(s.pendingOrder.value).toBe(true)
    if (mode === 'compte') {
        s.user.value = 'second'
        s.user.value = 'first'
    } else if (mode === 'projet') {
        s.pageSlug.value = 'q'
        s.pageSlug.value = 'p'
    } else s.phases.a = 'error'
    await nextTick()
    expect(s.pendingOrder.value).toBe(false)
})

it('conserve Annuler jusque pendant la confirmation, puis écarte le calcul confirmé malgré le flux tardif', () => {
    const s = controls()
    const job = { slug: 'b', projectSlug: 'p', status: 'awaiting_local' }
    s.resultsList.value = [job]
    for (const phase of [null, 'queued', 'running', 'finalizing', 'error']) {
        s.phases.b = phase
        expect(s.cancellableLiveSlug.value).toBe('b')
    }
    s.liveResult.value = job
    s.phases.b = 'done'
    expect(s.cancellableLiveSlug.value).toBeNull()
    s.liveResult.value = { slug: 'other', projectSlug: 'p' }
    expect(s.cancellableLiveSlug.value).toBe('other')
    s.resultsList.value.push({ ...job, slug: 'trial' })
    expect(s.cancellableLiveSlug.value).toBe('trial')
    s.user.value = null
    expect(s.cancellableLiveSlug.value).toBeNull()
})

const waiting = slug => ({ slug, projectSlug: 'p', status: 'awaiting_local' })

it.each([
    ['b', 'succès'], ['b', 'rejet'], ['a', 'succès'], ['a', 'rejet'],
])('isole le second clic vers %s du retour tardif du premier (%s)', async (target, result) => {
    const s = controls()
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    s.cancelJob.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    s.resultsList.value = [waiting('a')]
    await nextTick()
    const old = s.cancelLiveCompute()
    s.resultsList.value = [waiting('b')]
    if (target === 'a') s.resultsList.value = [waiting('a')]
    await nextTick()
    expect(s.liveCancelling.value).toBe(false)
    const current = s.cancelLiveCompute()
    if (result === 'rejet') first.reject(new Error('late'))
    else first.resolve()
    await old
    expect(s.resetLastParams).not.toHaveBeenCalled()
    expect(s.liveCancelling.value).toBe(true)
    await s.cancelLiveCompute()
    expect(s.cancelJob.mock.calls).toEqual([['a'], [target]])
    second.resolve()
    await current
    expect(s.liveCancelling.value).toBe(false)
    expect(s.resetLastParams).toHaveBeenCalledTimes(1)
})

it.each(['compte', 'projet', 'démontage'])('écarte le retour après changement de contexte (%s)', async mode => {
    const s = controls()
    s.resultsList.value = [waiting('a')]
    await nextTick()
    const request = Promise.withResolvers()
    s.cancelJob.mockReturnValueOnce(request.promise)
    const old = s.cancelLiveCompute()
    if (mode === 'compte') {
        s.user.value = 'second'
        s.user.value = 'first'
    } else if (mode === 'projet') {
        s.pageSlug.value = 'q'
        s.pageSlug.value = 'p'
    } else scope.stop()
    request.resolve()
    await old
    expect(s.resetLastParams).not.toHaveBeenCalled()
    expect(s.liveCancelling.value).toBe(false)
})

it('réarme le même calcul annulé par le flux avant le POST malgré une annulation antérieure', async () => {
    const s = controls({ slug: 'b', matches: true })
    const cancelled = slug => ({ ...waiting(slug), status: 'failed', wasCancelled: true })
    s.resultsList.value = [waiting('b'), cancelled('a')]
    await nextTick()
    expect(s.resetLastParams).not.toHaveBeenCalled()
    const request = Promise.withResolvers()
    s.cancelJob.mockReturnValueOnce(request.promise)
    const pending = s.cancelLiveCompute()
    s.resultsList.value = [cancelled('b'), cancelled('a')]
    await nextTick()
    expect(s.resetLastParams).toHaveBeenCalledTimes(1)
    request.resolve()
    await pending
    expect(s.resetLastParams).toHaveBeenCalledTimes(1)
})

it.each(['ici', 'autre onglet'])('réarme la soumission B derrière C terminé, annulation depuis %s', async mode => {
    const s = controls({ slug: 'b', matches: true })
    const recent = { ...waiting('c'), status: 'done' }
    s.resultsList.value = [recent, waiting('b')]
    await nextTick()
    const request = Promise.withResolvers()
    s.cancelJob.mockReturnValueOnce(request.promise)
    const pending = mode === 'ici' ? s.cancelLiveCompute() : null
    s.resultsList.value = [recent, { ...waiting('b'), status: 'failed', wasCancelled: true }]
    await nextTick()
    expect(s.resetLastParams).toHaveBeenCalledTimes(1)
    request.resolve()
    await pending
    expect(s.resetLastParams).toHaveBeenCalledTimes(1)
    expect(s.cancelJob).toHaveBeenCalledTimes(mode === 'ici' ? 1 : 0)
})

it('ne réarme jamais C pour une ancienne annulation de B, même si C manque encore au flux', async () => {
    const s = controls({ slug: 'c', matches: true })
    const cancelled = { ...waiting('b'), status: 'failed', wasCancelled: true }
    s.resultsList.value = [cancelled]
    await nextTick()
    expect(s.resetLastParams).not.toHaveBeenCalled()
    s.resultsList.value = [waiting('c'), cancelled]
    await nextTick()
    expect(s.resetLastParams).not.toHaveBeenCalled()
})

it('sans soumission locale, seule la dernière commande du projet réarme Nest', async () => {
    const s = controls()
    const cancelled = { ...waiting('b'), status: 'failed', wasCancelled: true }
    s.resultsList.value = [waiting('c'), cancelled]
    await nextTick()
    expect(s.resetLastParams).not.toHaveBeenCalled()
    s.resultsList.value = [{ ...cancelled, slug: 'c' }, cancelled]
    await nextTick()
    expect(s.resetLastParams).toHaveBeenCalledTimes(1)
})
