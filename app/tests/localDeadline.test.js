import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createLocalDeadline } from '../utils/localDeadline'
import { cancelPool, isPoolCancelled, runPool } from '../composables/localPool'
import { runMaxFill } from '../composables/localMaxFill'
import { assembleBrowserArtifactsOffThread as finalize } from '../composables/finalizeClient'

const tick = ms => vi.advanceTimersByTimeAsync(ms)
const minute = 60_000
const workers = []
class WorkerStub extends EventTarget {
    constructor() { super(); workers.push(this) }
    terminate = vi.fn()
    postMessage(data) {
        this.data = structuredClone(data)
        const reply = this.onmessage
        this.respond = answer => reply({ data: { id: data.id, ...answer } })
    }
}

function payload(n = 1, seconds = 600) {
    return {
        problem: 'bpp',
        instance: { items: [{ id: 0, demand: n }], bins: [{ id: 0, shape: { data: { outer: [[0, 0], [1000, 2000]] } } }] },
        engineConfig: { time_budget_sec: seconds, prng_seed: '123', n_alternatives: 1, biases: ['left'] },
    }
}
const alt = { bias: 'left', solution: { layouts: [{ placed_items: [{ item_id: 0 }] }] } }
const complete = { ok: true, result: { problem: 'bpp', alternatives: [alt] } }
const args = { result: complete.result, payload: payload() }
const checked = { ok: true, placed: 1, alternatives: [{ dxfs: ['checked'] }] }

beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('Worker', WorkerStub)
    workers.length = 0
})
afterEach(async () => {
    await tick(130 * minute)
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

it('borne les deux groupes de 126 min même après un premier signal de vie', async () => {
    const deadline = createLocalDeadline()
    const start = Date.now()
    const opts = { deadline, walks: 8, concurrency: 1, onLive: vi.fn() }
    const trial = { ...payload(1200, 8), problem: 'spp', openStripTrial: true,
        instance: { strip_height: 2880, items: [{ id: 0, demand: 600 }, { id: 1, demand: 600 }] } }
    const first = runPool('both', trial, { ...opts, verifyStripWave: async () => false })
    workers[0].respond({ evals: { n: 1 } })
    await vi.runAllTimersAsync()
    expect(await first).toMatchObject({ ok: false, error: 'pool_failed' })
    expect(Date.now() - start).toBe(9 * 128_000)
    expect(workers.map(w => w.data.worker)).toEqual([0, 0, 1, 2, 3, 4, 5, 6, 7])
    const main = runPool('both', payload(600, 592), opts)
    await vi.runAllTimersAsync()
    expect(await main).toMatchObject({ ok: false, error: 'pool_failed' })
    expect(Date.now() - start).toBe(105 * minute)
    expect(workers.every(w => w.terminate.mock.calls.length === 1)).toBe(true)
    expect(isPoolCancelled('both')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
})

it('conserve le plan complet avant la fusion bloquée et ignore la réponse tardive', async () => {
    const deadline = createLocalDeadline()
    await tick(105 * minute - 500)
    const out = runPool('merge', payload(), { deadline, walks: 2, concurrency: 2, onLive: vi.fn() })
    workers[0].respond(complete)
    workers[1].respond(complete)
    expect(workers[0].data.op).toBe('merge')
    await tick(500)
    expect(workers.every(w => w.terminate.mock.calls.length === 1)).toBe(true)
    workers[0].respond({ ok: true, result: JSON.stringify({ alternatives: [] }) })
    expect(await out).toMatchObject({ ok: true, result: { alternatives: [alt] } })
    expect(vi.getTimerCount()).toBe(0)
})

it('au réveil refuse les nouveaux groupes et les réponses périmées, indépendamment du prochain job', async () => {
    const deadline = createLocalDeadline()
    const out = runPool('sleep', payload(), { deadline, walks: 8, concurrency: 1 })
    vi.setSystemTime(Date.now() + 106 * minute)
    workers[0].respond(complete)
    expect(workers).toHaveLength(1)
    expect(await out).toMatchObject({ ok: false, error: 'pool_failed' })
    for (const suffix of ['zone1', 'mf1']) {
        expect(await runPool('sleep-' + suffix, payload(), { deadline })).toMatchObject({ ok: false, error: 'pool_failed' })
    }
    const fresh = runPool('fresh', payload(), { deadline: createLocalDeadline() })
    expect(workers).toHaveLength(2)
    workers[1].respond(complete)
    expect(await fresh).toMatchObject(complete)
    expect(vi.getTimerCount()).toBe(0)
})

it('distingue l’annulation par préfixe et ne reprend pas une recherche expirée', async () => {
    const deadline = createLocalDeadline()
    await tick(105 * minute - 1000)
    const first = runPool('cancel-deadline-zone1', payload(), { deadline })
    const second = runPool('other-mf1', payload(), { deadline })
    cancelPool('cancel-deadline')
    await tick(1000)
    expect(await first).toMatchObject({ ok: false, error: 'cancelled' })
    expect(workers).toHaveLength(2)
    expect(workers[1].terminate).toHaveBeenCalledOnce()
    expect(await second).toMatchObject({ ok: false, error: 'pool_failed' })
    expect(vi.getTimerCount()).toBe(0)
})

it('borne la reprise de finition au temps restant et écarte les réponses tardives', async () => {
    const deadline = createLocalDeadline()
    await tick(115 * minute - 50_000)
    const out = finalize(args, { deadline, requested: 1 }).catch(e => e)
    await tick(46_100)
    expect(workers).toHaveLength(2)
    workers[0].respond(checked)
    await tick(3900)
    expect(workers[1].terminate).toHaveBeenCalledOnce()
    workers[1].respond(checked)
    expect(await out).toMatchObject({ message: 'finalize worker timeout' })
    expect(vi.getTimerCount()).toBe(0)
})

it('garde le premier résultat déjà vérifié si le contrôle du repli expire', async () => {
    const deadline = createLocalDeadline()
    await tick(115 * minute - 500)
    const out = finalize(args, { deadline, requested: 2, fallbacks: [alt, alt] })
    workers[0].respond(checked)
    await tick(0)
    expect(workers[0].data.result.alternatives[0].rank).toBe(0)
    vi.setSystemTime(Date.now() + 1000)
    workers[0].respond({ ...checked, placed: 2 })
    expect(await out).toMatchObject(checked)
    expect(workers[0].terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
})

it.each([
    ['plan partiel', checked],
    ['refus de coupe', { ok: true, cutExportError: 'cut_geometry_unverified', alternatives: [] }],
    ['alternatives invalides', { ok: true, allAlternativesInvalid: true, alternatives: [] }],
    ['annulation', checked],
])('préserve le premier verdict après deux silences du repli (%s)', async (mode, first) => {
    const deadline = createLocalDeadline()
    let cancelled = false
    const out = finalize(args, { deadline, requested: 2, fallbacks: [alt], isCancelled: () => cancelled })
        .catch(error => error)
    workers[0].respond(first)
    await tick(0)
    expect(workers[0].data.result.alternatives[0].rank).toBe(0)
    await tick(46_100)
    expect(workers).toHaveLength(2)
    expect(workers[0].terminate).toHaveBeenCalledOnce()
    await tick(46_099)
    cancelled = mode === 'annulation'
    await tick(1)
    expect(deadline.finishMs()).toBeGreaterThan(0)
    expect(workers[1].terminate).toHaveBeenCalledOnce()
    workers[1].respond({ ...checked, placed: 2 })
    expect(await out).toEqual(cancelled ? { cancelled: true } : first)
    expect(vi.getTimerCount()).toBe(0)
})

it('applique le délai global au calcul des pièces fixes même si MaxFill suspend ses 60 s', async () => {
    const deadline = createLocalDeadline()
    const p = payload()
    p.instance.items.push({ id: 1, demand: 1 }, { id: 2, demand: 1 })
    p.maxFill = { nUb: 4, exact: true, fiches: [1, 2].map(id => ({
        slug: 'extra-' + id, itemIds: [id], proportion: 1,
    })) }
    const solve = vi.fn(async (_slug, part) => {
        if (part.maxFillRun.stage === 'zero') {
            vi.setSystemTime(Date.now() + 106 * minute)
            return complete
        }
        return { ok: true, result: { alternatives: [{ bias: 'left', solution: { layouts: [] } }] } }
    })
    await runMaxFill('maximum', p, { deadline, runPool: solve, walks: 8, concurrency: 1 })
    const stages = solve.mock.calls.map(([, part]) => part.maxFillRun.stage)
    expect(deadline.searchMs()).toBe(0)
    expect(stages.indexOf('zero')).toBeGreaterThan(0)
    expect(stages.indexOf('zero')).toBe(stages.length - 1)
    expect(solve.mock.calls.every(([, , options]) => options.deadline === deadline)).toBe(true)
})
