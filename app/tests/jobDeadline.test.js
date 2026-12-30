import { afterEach, expect, it, vi } from 'vitest'
import { runLocalJobPrivate } from '../composables/localJobPrivate'

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

it.each(['local-payload', 'worker'])('un réveil tardif pendant %s ne provoque qu’un seul échec', async stage => {
    vi.useFakeTimers()
    const workers = []
    class Silent extends EventTarget {
        constructor() { super(); workers.push(this) }
        postMessage() {}
        terminate = vi.fn()
    }
    vi.stubGlobal('Worker', Silent)
    const wake = () => vi.setSystemTime(Date.now() + 106 * 60_000)
    const fetch = vi.fn(async url => {
        if (url.endsWith('/local-fail')) return { ok: true }
        if (stage === 'local-payload') wake()
        return {
            problem: 'bpp', walks: 8, concurrency: 1, parts: [],
            instance: { items: [{ id: 0, demand: 4 }], bins: [{ id: 0, shape: { data: { outer: [[0, 0], [1000, 2000]] } } }] },
            engineConfig: { time_budget_sec: 600, biases: ['left'], n_alternatives: 1, prng_seed: '42' },
        }
    })
    vi.stubGlobal('$fetch', fetch)
    const out = runLocalJobPrivate('wake')
    await vi.dynamicImportSettled()
    if (stage === 'worker') {
        expect(workers).toHaveLength(1)
        const late = workers[0].onmessage
        await vi.advanceTimersByTimeAsync(690_199)
        wake()
        await vi.advanceTimersByTimeAsync(1)
        late({ data: { ok: true, result: { alternatives: [] } } })
    }
    await vi.runAllTimersAsync()
    expect(await out).toMatchObject({ ok: false, error: 'pool_failed' })
    expect(workers).toHaveLength(stage === 'worker' ? 1 : 0)
    expect(workers.every(w => w.terminate.mock.calls.length === 1)).toBe(true)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/results/wake/local-payload', '/api/results/wake/local-fail'])
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'POST', body: { error: 'pool_failed' } })
    expect(vi.getTimerCount()).toBe(0)
})
