import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    mergeTimeoutMs,
    runPool,
    finishPool,
    cancelPool,
    deriveSeed,
    dirBiases,
    effectiveWalks,
    resolvePoolShape,
    championIdleMs,
} from '../composables/localPool'

// ---------------------------------------------------------------------------
// Mock Worker : enregistre les instances, capture postMessage, réponses
// scriptées (jamais de vrai wasm). Les réponses sont émises en microtask —
// comme la boucle de messages réelle — pour ne jamais régler un slot avant
// que le pool ait fini de spawner.
// ---------------------------------------------------------------------------
class MockWorker extends EventTarget {
    constructor(url, opts) {
        super()
        this.url = url
        this.opts = opts
        this.messages = []
        this.terminated = false
        this.onmessage = null
        this.onerror = null
        MockWorker.instances.push(this)
    }

    postMessage(msg) {
        this.messages.push(msg)
        const respond = MockWorker.respond
        if (respond) queueMicrotask(() => respond(this, msg))
    }

    terminate() {
        this.terminated = true
    }

    emit(data) {
        this.onmessage?.({ data })
    }

    crash(message) {
        this.onerror?.({ message })
    }
}
MockWorker.instances = []
MockWorker.respond = null

function makePayload({ walks, browserWalks, seed = '42', biases = ['left', 'bottom', 'balanced'], spp = true } = {}) {
    const instance = spp
        ? { name: 't', strip_height: 1000, items: [{ id: 0, demand: 1 }] }
        : {
              name: 't',
              bins: [{ id: 0, shape: { data: { outer: [[0, 0], [1500, 0], [1500, 1000], [0, 1000], [0, 0]] } } }],
              items: [{ id: 0, demand: 1 }],
          }
    const engineConfig = { time_budget_sec: 13, prng_seed: seed, n_alternatives: 3, min_item_separation: 2 }
    if (spp) engineConfig.max_strip_width = 3000
    if (biases) engineConfig.biases = biases
    if (browserWalks != null) engineConfig.browser_walks = browserWalks
    const payload = { problem: spp ? 'spp' : 'bpp', instance, engineConfig, parts: [] }
    if (walks != null) payload.walks = walks
    return payload
}

/** Sortie moteur d'un walk : l'alternative porte un marqueur `seed` unique
 * par worker pour vérifier l'ordre de concaténation des runs. */
function engineOut(w, { spp = true } = {}) {
    return {
        problem: spp ? 'spp' : 'bpp',
        sol_instance: {},
        alternatives: [{
            rank: 0,
            seed: 1000 + w,
            bias: 'left',
            evaluations: 500 + w,
            strip_width: 900,
            density: 0.5,
            solution: { layout: { placed_items: [] } },
        }],
    }
}

/** Seed exacte du run d'un walk telle que le pool la réécrit (lossless
 * BigInt) : walk w = derive_seed(master, w), run interne mono-walk =
 * derive_seed(seed_w, 0). Les seeds exportées par le moteur (> 2^53) sont
 * manglées par JSON.parse — le pool les remplace par celles-ci. */
const runSeed = (w, master = '42') => deriveSeed(deriveSeed(master, w), 0).toString()

/** Répondeur standard : solve OK pour tous, merge = echo tronqué à
 * n_alternatives (le vrai rang est le fait du moteur, pas du test). */
function respondAllOk({ mergeCalls = [], failWorkers = new Map(), spp = true } = {}) {
    return (worker, msg) => {
        const w = MockWorker.instances.indexOf(worker)
        if (msg.op === 'merge') {
            mergeCalls.push({ worker: w, msg })
            worker.emit({
                id: msg.id,
                jobSlug: msg.jobSlug,
                ok: true,
                result: JSON.stringify({
                    problem: spp ? 'spp' : 'bpp',
                    alternatives: msg.merge.runs.slice(0, msg.merge.n_alternatives ?? msg.merge.runs.length),
                }),
            })
            return
        }
        const failure = failWorkers.get(w)
        if (failure === 'crash') {
            worker.crash('boom')
            return
        }
        if (failure) {
            worker.emit({ ok: false, jobSlug: msg.jobSlug, error: failure })
            return
        }
        worker.emit({ ok: true, jobSlug: msg.jobSlug, result: engineOut(w, { spp }), memory: { pagesBefore: 10, pagesAfter: 20 } })
    }
}

beforeEach(() => {
    MockWorker.instances = []
    MockWorker.respond = null
    vi.stubGlobal('Worker', MockWorker)
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe('runPool — recherches sans réponse', () => {
    beforeEach(() => vi.useFakeTimers())

    it('rejoue une seule fois les mêmes paramètres sans chevauchement ni messages tardifs', async () => {
        let peak = 0
        vi.stubGlobal('Worker', class extends MockWorker {
            constructor(...args) {
                super(...args)
                peak = Math.max(peak, MockWorker.instances.filter(w => !w.terminated).length)
            }
        })
        const onLive = vi.fn()
        const out = runPool('silent-retry', makePayload({ seed: '9007199254740993' }), { onLive })
        const [lost] = MockWorker.instances
        const { onmessage, onerror } = lost
        await vi.advanceTimersByTimeAsync(60_000)
        lost.emit({ evals: { n: 10 } })
        await vi.advanceTimersByTimeAsync(60_000)
        expect(MockWorker.instances).toHaveLength(2)
        const retry = MockWorker.instances[1]
        expect(peak).toBe(1)
        expect(lost.terminated).toBe(true)
        expect(retry.messages).toEqual(lost.messages)
        expect(vi.getTimerCount()).toBe(1)
        onmessage({ data: { evals: { n: 900 } } })
        onmessage({ data: { ok: true, result: engineOut(9) } })
        onerror({ message: 'late' })
        retry.emit({ evals: { n: 11 } })
        expect(onLive).toHaveBeenCalledTimes(2)
        expect(onLive).toHaveBeenLastCalledWith({ type: 'evals', evals: 21, walks: 1 })
        retry.emit({ ok: true, result: engineOut(0) })
        expect(await out).toMatchObject({ ok: true, result: engineOut(0) })
        expect(retry.terminated).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('libère toute la file, avec une seule reprise pour plusieurs recherches muettes', async () => {
        const done = vi.fn()
        const out = runPool('silent-queue', makePayload({ walks: 3 }), { concurrency: 1 }).then(done)
        expect(vi.getTimerCount()).toBe(1)
        await vi.runAllTimersAsync()
        expect(MockWorker.instances.map(w => w.messages[0].worker)).toEqual([0, 0, 1, 2])
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
        expect(done).toHaveBeenCalledTimes(1)
        expect(done).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: 'pool_failed' }))
        expect(cancelPool('silent-queue')).toBe(false)
        await out
    })

    it('borne huit recherches de 600 s et leur unique reprise à 108 minutes en série', async () => {
        const payload = makePayload({ walks: 8 })
        payload.engineConfig.time_budget_sec = 600
        payload.instance.items[0].demand = 1200
        const done = vi.fn()
        runPool('silent-eight', payload, { concurrency: 1 }).then(done)
        await vi.advanceTimersByTimeAsync(108 * 60_000)
        expect(done).toHaveBeenCalledTimes(1)
        expect(done).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: 'pool_failed' }))
        expect(MockWorker.instances.map(w => w.messages[0].worker)).toEqual([0, 0, 1, 2, 3, 4, 5, 6, 7])
        expect(vi.getTimerCount()).toBe(0)
    })

    it('respecte le budget long et conserve les autres recherches pour la fusion', async () => {
        const payload = makePayload({ walks: 3 })
        payload.engineConfig.time_budget_sec = 600
        payload.instance.items[0].demand = 1200
        const out = runPool('silent-long', payload, { concurrency: 2 })
        const [left, lost] = MockWorker.instances
        left.emit({ ok: true, result: engineOut(0) })
        MockWorker.instances[2].emit({ ok: true, result: engineOut(2) })
        await vi.advanceTimersByTimeAsync(660_000)
        expect(lost.terminated).toBe(false)
        expect(MockWorker.instances).toHaveLength(3)
        await vi.advanceTimersToNextTimerAsync()
        expect(MockWorker.instances).toHaveLength(4)
        expect(MockWorker.instances[3].messages[0]).toEqual(lost.messages[0])
        await vi.advanceTimersToNextTimerAsync()
        const merge = left.messages[1]
        expect(merge.merge.runs.map(r => r.seed)).toEqual([runSeed(0), runSeed(2)])
        expect(vi.getTimerCount()).toBe(1)
        respondAllOk()(left, merge)
        expect((await out).result.alternatives).toHaveLength(2)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('annule la reprise et ne démarre plus les recherches en attente', async () => {
        const out = runPool('silent-cancel', makePayload({ walks: 2 }), { concurrency: 1 })
        await vi.advanceTimersToNextTimerAsync()
        expect(MockWorker.instances).toHaveLength(2)
        expect(cancelPool('silent-cancel')).toBe(true)
        expect(cancelPool('silent-cancel')).toBe(false)
        expect(await out).toEqual({ ok: false, error: 'cancelled' })
        expect(vi.getTimerCount()).toBe(0)
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
    })

    it('traite messageerror immédiatement et laisse la place à la recherche suivante', async () => {
        const out = runPool('bad-message', makePayload({ walks: 2 }), { concurrency: 1 })
        const [lost] = MockWorker.instances
        expect('onmessageerror' in lost).toBe(false)
        const [late] = getEventListeners(lost, 'messageerror')
        lost.dispatchEvent(new Event('messageerror'))
        expect(lost.terminated).toBe(true)
        expect(getEventListeners(lost, 'messageerror')).toHaveLength(0)
        late(new Event('messageerror'))
        expect(MockWorker.instances[1].messages[0].worker).toBe(1)
        MockWorker.instances[1].dispatchEvent(new Event('messageerror'))
        expect(await out).toMatchObject({ ok: false, error: 'pool_failed' })
        expect(vi.getTimerCount()).toBe(0)
    })

    it('traite une exception de postMessage au lancement sans bloquer la file', async () => {
        vi.stubGlobal('Worker', class extends MockWorker {
            postMessage(msg) {
                if (msg.worker === 0) throw new Error('cannot clone')
                super.postMessage(msg)
            }
        })
        MockWorker.respond = respondAllOk()
        const out = await runPool('bad-send', makePayload({ walks: 2 }), { concurrency: 1 })
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map(r => r.seed)).toEqual([runSeed(1)])
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each(['messageerror', 'postMessage'])('préserve les deux plans si la fusion rencontre une erreur %s', async mode => {
        vi.stubGlobal('Worker', class extends MockWorker {
            postMessage(msg) {
                if (mode === 'postMessage' && msg.op === 'merge' && this === MockWorker.instances[0]) {
                    throw new Error('cannot clone')
                }
                super.postMessage(msg)
            }
        })
        const out = runPool('merge-error-' + mode, makePayload({ walks: 2 }))
        const [lost, other] = MockWorker.instances
        lost.emit({ ok: true, result: engineOut(0) })
        other.emit({ ok: true, result: engineOut(1) })
        if (mode === 'messageerror') lost.dispatchEvent(new Event('messageerror'))
        expect(lost.terminated).toBe(true)
        expect(vi.getTimerCount()).toBe(1)
        respondAllOk()(other, other.messages[1])
        expect((await out).result.alternatives.map(r => r.seed)).toEqual([runSeed(0), runSeed(1)])
        expect(vi.getTimerCount()).toBe(0)
    })
})

describe('Première vague de la tentative mono-tôle', () => {
    it('rend la main au calcul principal après deux silences sans autre recherche en cours', async () => {
        vi.useFakeTimers()
        const payload = { ...makePayload({ walks: 8 }), openStripTrial: true }
        payload.engineConfig.time_budget_sec = 8
        const verifyStripWave = vi.fn()
        const result = runPool('silent-trial', payload, { concurrency: 1, verifyStripWave })
        await vi.runAllTimersAsync()
        expect(MockWorker.instances.map(w => w.messages[0].worker)).toEqual([0, 0])
        expect(await result).toMatchObject({ ok: false, error: 'pool_failed' })
        expect(verifyStripWave).not.toHaveBeenCalled()
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
        expect(vi.getTimerCount()).toBe(0)

        MockWorker.respond = respondAllOk({ spp: false })
        expect((await runPool('silent-trial', makePayload({ spp: false }))).ok).toBe(true)
    })

    it('laisse avancer les autres graines si la première a signalé de l’activité', async () => {
        vi.useFakeTimers()
        const payload = { ...makePayload({ walks: 2 }), openStripTrial: true }
        const result = runPool('trial-progress', payload, { concurrency: 1 })
        MockWorker.instances[0].emit({ evals: { n: 1 } })
        await vi.advanceTimersToNextTimerAsync()
        await vi.advanceTimersToNextTimerAsync()
        expect(MockWorker.instances.map(w => w.messages[0].worker)).toEqual([0, 0, 1])
        MockWorker.instances[2].emit({ ok: true, result: engineOut(1) })
        expect((await result).ok).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each(['active', 'terminée'])('conserve une autre recherche %s malgré deux silences', async state => {
        vi.useFakeTimers()
        const payload = { ...makePayload({ walks: 4 }), openStripTrial: true }
        const result = runPool('trial-' + state, payload, { concurrency: 2 })
        const other = MockWorker.instances[1]
        // Décaler les minuteries de la seconde file. Au deuxième dépassement
        // du premier slot, le quatrième tourne encore ou un plan est prêt.
        await vi.advanceTimersByTimeAsync(50_000)
        other.emit(state === 'terminée' ? { ok: true, result: engineOut(1) } : { ok: false })
        await vi.advanceTimersToNextTimerAsync() // slot 0 repris
        await vi.advanceTimersToNextTimerAsync() // slot 2 expiré, slot 3 lancé
        const fourth = MockWorker.instances.at(-1)
        if (state === 'terminée') fourth.emit({ ok: false })
        await vi.advanceTimersToNextTimerAsync() // reprise expirée
        if (state === 'active') {
            expect(fourth.terminated).toBe(false)
            fourth.emit({ ok: true, result: engineOut(3) })
        }
        await vi.runAllTimersAsync()
        const out = await result
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map(r => r.seed)).toEqual([runSeed(state === 'active' ? 3 : 1)])
        expect(vi.getTimerCount()).toBe(0)
    })

    function trial(verifyStripWave, concurrency = 2) {
        const payload = { ...makePayload({ biases: ['left', 'bottom', 'balanced'] }), openStripTrial: true }
        MockWorker.respond = (worker, msg) => {
            const result = engineOut(msg.worker)
            result.alternatives[0].bias = msg.engineConfig.biases[0]
            worker.emit({ ok: true, result })
        }
        return runPool('strip-wave', payload, { walks: 8, concurrency, verifyStripWave })
    }

    it('attend un essai par direction avant de supprimer les recherches restantes', async () => {
        const verify = vi.fn(async runs => runs.length === 3)
        const out = await trial(verify)
        expect(verify).toHaveBeenCalledOnce()
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map(a => a.bias)).toEqual(['left', 'bottom', 'balanced'])
        expect(out.result.alternatives.map(a => a.seed)).toEqual([0, 1, 2].map(w => runSeed(w)))
        expect(MockWorker.instances).toHaveLength(3)
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
    })

    it.each([false, 'error'])('reprend avec toutes les graines si le contrôle échoue (%s)', async failure => {
        const verify = vi.fn(async () => {
            if (failure) throw new Error('geometry unavailable')
            return false
        })
        const out = await trial(verify, 4)
        expect(verify).toHaveBeenCalledOnce()
        expect(verify.mock.calls[0][0]).toHaveLength(4)
        expect(out.result.alternatives.map(a => a.seed)).toEqual(Array.from({ length: 8 }, (_, w) => runSeed(w)))
        expect(MockWorker.instances).toHaveLength(8)
    })

    it('ne redémarre rien si le calcul est annulé pendant le contrôle', async () => {
        const out = await trial(async () => {
            cancelPool('strip-wave')
            return false
        })
        expect(out).toEqual({ ok: false, error: 'cancelled' })
        expect(MockWorker.instances).toHaveLength(3)
    })
})

// ---------------------------------------------------------------------------
// derive_seed
// ---------------------------------------------------------------------------

// VECTORS DE VÉRITÉ — confirmés le 2026-08-10 par DEUX dérivations
// indépendantes (scratch rustc de l'agent JS + test derive_seed_vectors de
// l'agent Rust, spp.rs::derive_seed) : toutes les valeurs partagées matchent.
const VECTORS = [
    ['0', 0, '0'],
    ['0', 1, '7070836379803831727'],
    ['0', 7, '3207296026000306913'],
    ['1', 0, '6238072747940578789'],
    ['2', 4, '4896119209696163428'],
    ['7', 3, '7392729709960833538'],
    ['42', 0, '2835554897195333154'],
    ['42', 1, '4456085495900499605'],
    ['42', 2, '2949826092126892291'],
    ['42', 3, '5139283748462763858'],
    ['42', 4, '6349198060258255764'],
    ['42', 7, '4028864712777624925'],
    ['4122680510047324256', 0, '3846230772388269003'],
    ['4122680510047324256', 7, '6885558543060858632'],
    ['9223372036854775807', 0, '6514504133438201533'],
    ['9223372036854775807', 7, '3255033911170563879'],
]

describe('deriveSeed (miroir BigInt de spp.rs::derive_seed)', () => {
    it('matche les vecteurs de vérité Rust', () => {
        for (const [master, worker, expected] of VECTORS) {
            expect(deriveSeed(master, worker).toString(), `master=${master} worker=${worker}`).toBe(expected)
        }
    })

    it('accepte string/number/bigint et reste masqué à 63 bits (Mongo Int64)', () => {
        const max = 9223372036854775807n
        for (let w = 0; w < 16; w++) {
            const s = deriveSeed('9223372036854775807', w)
            expect(s >= 0n && s <= max).toBe(true)
        }
        expect(deriveSeed(42n, 1)).toBe(deriveSeed('42', 1))
        expect(deriveSeed(42, 1)).toBe(deriveSeed('42', 1))
    })
})

// ---------------------------------------------------------------------------
// dirBiases (miroir de EngineConfig::dir_biases)
// ---------------------------------------------------------------------------

describe('dirBiases (ordre canonique left/bottom/balanced)', () => {
    it('réordonne canoniquement et ignore les inconnues', () => {
        expect(dirBiases(['balanced', 'left'])).toEqual(['left', 'balanced'])
        expect(dirBiases(['bottom'])).toEqual(['bottom'])
        expect(dirBiases(['nope'])).toEqual(['left', 'bottom', 'balanced'])
        expect(dirBiases([])).toEqual(['left', 'bottom', 'balanced'])
        expect(dirBiases(undefined)).toEqual(['left', 'bottom', 'balanced'])
    })
})

// ---------------------------------------------------------------------------
// effectiveWalks
// ---------------------------------------------------------------------------

describe('effectiveWalks (plafond mobile / mémoire)', () => {
    const desktop = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126' }

    it('desktop sans contrainte : taille serveur inchangée', () => {
        expect(effectiveWalks(8, desktop)).toBe(8)
        expect(effectiveWalks(1, desktop)).toBe(1)
    })

    it('mobile (userAgentData) : plafonné à 2, jamais sous 1', () => {
        const nav = { userAgentData: { mobile: true }, userAgent: desktop.userAgent }
        expect(effectiveWalks(8, nav)).toBe(2)
        expect(effectiveWalks(4, nav)).toBe(2)
        expect(effectiveWalks(1, nav)).toBe(1)
    })

    it('mobile (fallback regex UA) : plafonné à 2', () => {
        const nav = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1' }
        expect(effectiveWalks(4, nav)).toBe(2)
    })

    it('deviceMemory <= 4 Go : plafonné à 2 ; > 4 : inchangé', () => {
        expect(effectiveWalks(4, { ...desktop, deviceMemory: 4 })).toBe(2)
        expect(effectiveWalks(4, { ...desktop, deviceMemory: 8 })).toBe(4)
    })

    it('valeurs invalides → 1 ; sans navigator → taille serveur', () => {
        expect(effectiveWalks(undefined, desktop)).toBe(1)
        expect(effectiveWalks('x', desktop)).toBe(1)
        expect(effectiveWalks(-3, desktop)).toBe(1)
        expect(effectiveWalks(4, undefined)).toBe(4)
    })
})

// ---------------------------------------------------------------------------
// runPool — mono-walk (chemin historique)
// ---------------------------------------------------------------------------

describe('resolvePoolShape — concurrence ≠ nombre de walks', () => {
    it('ne reprend jamais walks comme concurrence (démo Free = 8 walks / 1 à la fois)', () => {
        expect(resolvePoolShape({ payload: { walks: 8, concurrency: 1 } })).toEqual({
            walks: 8,
            concurrency: 1,
        })
        expect(resolvePoolShape({ payload: { walks: 8, concurrency: 4 } }).concurrency).toBe(4)
        expect(resolvePoolShape({ payload: { walks: 8 } }).concurrency).toBe(8)
        expect(resolvePoolShape({ payload: { walks: 8, concurrency: 1 } }).concurrency).toBe(1)
        expect(resolvePoolShape({ localConfig: { walks: 8, concurrency: 4 } }).concurrency).toBe(4)
    })
})

describe('runPool walks=1 (chemin actuel tel quel)', () => {
    it('1 worker, seed = master telle quelle, résultat direct sans merge', async () => {
        const mergeCalls = []
        MockWorker.respond = respondAllOk({ mergeCalls })
        const payload = makePayload({ walks: 1, seed: '42' })
        const out = await runPool('job-1', payload)

        expect(MockWorker.instances).toHaveLength(1)
        expect(MockWorker.instances[0].url).toBe('/workers/engine.worker.js')
        expect(MockWorker.instances[0].opts).toEqual({ type: 'module' })
        const msg = MockWorker.instances[0].messages[0]
        expect(msg.seed).toBe('42') // master tel quel — pas de dérivation
        expect(msg.engineConfig.n_workers).toBe(1)
        expect(msg.engineConfig.separator_workers).toBe(1)
        expect(msg.live).toBe(false)
        expect(mergeCalls).toHaveLength(0)
        expect(out.ok).toBe(true)
        expect(out.result.problem).toBe('spp')
        expect(out.result.alternatives).toHaveLength(1)
        expect(out.memory).toEqual({ pagesBefore: 10, pagesAfter: 20 })
    })

    it('défaut sans walks nulle part : 1 worker', async () => {
        MockWorker.respond = respondAllOk()
        const payload = makePayload()
        delete payload.walks
        const out = await runPool('job-1b', payload)
        expect(MockWorker.instances).toHaveLength(1)
        expect(out.ok).toBe(true)
    })
})

// ---------------------------------------------------------------------------
// runPool — multi-walks
// ---------------------------------------------------------------------------

describe('runPool walks=4 (pool + merge moteur)', () => {
    it('4 workers, seeds dérivées (vecteurs Rust), biases en singleton, merge ordonné', async () => {
        const mergeCalls = []
        MockWorker.respond = respondAllOk({ mergeCalls })
        const payload = makePayload({ walks: 4, seed: '42' })
        const out = await runPool('job-4', payload)

        expect(MockWorker.instances).toHaveLength(4)
        // Seeds = vecteurs derive_seed(master=42, w) de la table Rust.
        const seeds = MockWorker.instances.map((w) => w.messages[0].seed)
        expect(seeds).toEqual([
            '2835554897195333154',
            '4456085495900499605',
            '2949826092126892291',
            '5139283748462763858',
        ])
        // Mono-walk forcé + classe du walk en singleton (rotation canonique).
        for (let w = 0; w < 4; w++) {
            const cfg = MockWorker.instances[w].messages[0].engineConfig
            expect(cfg.n_workers).toBe(1)
            expect(cfg.separator_workers).toBe(1)
        }
        expect(MockWorker.instances.map((w) => w.messages[0].engineConfig.biases)).toEqual([
            ['left'], ['bottom'], ['balanced'], ['left'],
        ])
        // Index du walk transmis au worker (traçabilité).
        expect(MockWorker.instances.map((w) => w.messages[0].worker)).toEqual([0, 1, 2, 3])

        // Merge : appelé une fois, sur le worker 0, runs concaténés dans
        // l'ordre des workers (seed réécrite lossless = runSeed(w)),
        // n_alternatives et biases d'origine propagés.
        expect(mergeCalls).toHaveLength(1)
        expect(mergeCalls[0].worker).toBe(0)
        const merge = mergeCalls[0].msg.merge
        expect(merge.runs.map((r) => r.seed)).toEqual([0, 1, 2, 3].map((w) => runSeed(w)))
        expect(merge.n_alternatives).toBe(3)
        expect(merge.biases).toEqual(['left', 'bottom', 'balanced'])
        expect(merge.problem).toBe('spp')
        expect(merge.instance).toBe(payload.instance)
        // J-093 : prng_seed string 63 bits → placeholder 0 dans le merge
        // (le parse moteur exige u64 ; la seed ne sert qu'aux walks).
        expect(merge.engineConfig).toEqual({ ...payload.engineConfig, prng_seed: 0 })

        expect(out.ok).toBe(true)
        expect(out.result.problem).toBe('spp')
        expect(out.result.alternatives.map((a) => a.seed)).toEqual([0, 1, 2].map((w) => runSeed(w))) // echo tronqué à 3
        // Workers terminés après règlement.
        expect(MockWorker.instances.every((w) => w.terminated)).toBe(true)
    })

    it('chaque frame live est re-taguée avec l’index du worker physique', async () => {
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                worker.emit({ id: msg.id, ok: true, result: JSON.stringify({ alternatives: [] }) })
                return
            }
            const w = MockWorker.instances.indexOf(worker)
            if (w === 2) {
                // Le moteur interne mono-walk émet toujours worker:0.
                worker.emit({ jobSlug: msg.jobSlug, live: { type: 'layout', worker: 0, feasible: true, items: [] } })
            }
            worker.emit({ ok: true, jobSlug: msg.jobSlug, result: engineOut(w), memory: { pagesBefore: 1, pagesAfter: 2 } })
        }
        const all = []
        const out = await runPool('job-live', makePayload({ walks: 4 }), { onLive: (evt) => all.push(evt) })
        expect(out.ok).toBe(true)
        // Plan « dernière tôle » §8.3.3 : le pool annonce aussi la finition
        // de la dernière tôle avant de poster la fusion — on ne compte ici
        // que les FRAMES.
        expect(all.filter((e) => e.stage === 'bpp-finish')).toHaveLength(1)
        const seen = all.filter((e) => e.type === 'layout')
        expect(seen).toHaveLength(1)
        expect(seen[0].worker).toBe(2)
        expect(seen[0].isSpp).toBe(true)
        expect(seen[0].sheets).toEqual([[3000, 1000]])
        // live:true propagé aux workers quand onLive est fourni.
        expect(MockWorker.instances.every((w) => w.messages[0].live === true)).toBe(true)
    })

    it('BPP sans biases : singletons canoniques synthétisés ; SPP sans biases : clé absente', async () => {
        MockWorker.respond = respondAllOk({ spp: false })
        const out = await runPool('job-bpp', makePayload({ walks: 3, biases: null, spp: false }))
        expect(out.ok).toBe(true)
        expect(MockWorker.instances.map((w) => w.messages[0].engineConfig.biases)).toEqual([
            ['left'], ['bottom'], ['balanced'],
        ])

        MockWorker.instances = []
        MockWorker.respond = respondAllOk()
        const out2 = await runPool('job-spp-nobias', makePayload({ walks: 2, biases: null }))
        expect(out2.ok).toBe(true)
        for (const w of MockWorker.instances) {
            expect('biases' in w.messages[0].engineConfig).toBe(false)
        }
    })

    it('résolution de walks : option > engineConfig.browser_walks > payload.walks', async () => {
        MockWorker.respond = respondAllOk()
        await runPool('job-w1', makePayload({ walks: 4, browserWalks: 3 }), { walks: 2 })
        expect(MockWorker.instances).toHaveLength(2)

        MockWorker.instances = []
        await runPool('job-w2', makePayload({ walks: 4, browserWalks: 3 }))
        expect(MockWorker.instances).toHaveLength(3)

        MockWorker.instances = []
        await runPool('job-w3', makePayload({ walks: 4 }))
        expect(MockWorker.instances).toHaveLength(4)
    })

    it('concurrency=1 joue N walks l’un après l’autre (même recherche, plus lent)', async () => {
        const liveAtFirst = []
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                queueMicrotask(() => worker.emit({
                    id: msg.id,
                    ok: true,
                    result: JSON.stringify({ alternatives: (msg.merge?.runs || []).map((r, i) => ({ ...r, rank: i })) }),
                }))
                return
            }
            liveAtFirst.push(MockWorker.instances.filter((w) => !w.terminated).length)
            queueMicrotask(() => worker.emit({ ok: true, result: engineOut(msg.worker) }))
        }
        const out = await runPool('job-seq', makePayload({ walks: 3 }), { walks: 3, concurrency: 1 })
        expect(out.ok).toBe(true)
        expect(liveAtFirst[0]).toBe(1)
        expect(MockWorker.instances).toHaveLength(3)
    })

    it('releases finished engines while keeping all eight solutions and two merge targets', async () => {
        const mergeCalls = []
        const respond = respondAllOk({ mergeCalls })
        let peak = 0
        let standby = 0
        MockWorker.respond = (worker, msg) => {
            const alive = MockWorker.instances.filter(w => !w.terminated).length
            peak = Math.max(peak, alive)
            if (msg.op === 'merge') standby = alive
            respond(worker, msg)
        }
        const out = await runPool('limited', makePayload({ walks: 8 }), { concurrency: 2 })
        expect(out.ok).toBe(true)
        expect(mergeCalls[0].msg.merge.runs.map(r => r.seed)).toEqual(Array.from({ length: 8 }, (_, w) => runSeed(w)))
        expect(peak).toBeLessThanOrEqual(4)
        expect(standby).toBe(2)
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
    })

    it('releases every completed open-strip engine and returns all walks without merging', async () => {
        const mergeCalls = []
        const respond = respondAllOk({ mergeCalls })
        let peak = 0
        MockWorker.respond = (worker, msg) => {
            peak = Math.max(peak, MockWorker.instances.filter(w => !w.terminated).length)
            respond(worker, msg)
        }
        const payload = { ...makePayload({ walks: 8 }), openStripTrial: true }
        const out = await runPool('strip', payload, { concurrency: 2 })
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map(r => r.seed)).toEqual(Array.from({ length: 8 }, (_, w) => runSeed(w)))
        expect(mergeCalls).toHaveLength(0)
        expect(peak).toBeLessThanOrEqual(2)
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
    })

    it('starts the next queued walk when a worker cannot be constructed', async () => {
        let attempts = 0
        vi.stubGlobal('Worker', class extends MockWorker {
            constructor(...args) {
                if (++attempts === 1) throw new Error('resource unavailable')
                super(...args)
            }
        })
        MockWorker.respond = respondAllOk()
        const result = runPool('limited-spawn', makePayload({ walks: 3 }), { concurrency: 1 })
        expect(attempts).toBe(2)
        expect((await result).ok).toBe(true)
        expect(attempts).toBe(3)
    })
})

// ---------------------------------------------------------------------------
// Échecs
// ---------------------------------------------------------------------------

describe('runPool — politique d’échec (le walk perdu ne vide pas le job)', () => {
    it('1 crash sur 3 : merge sur les survivants, dans l’ordre des workers', async () => {
        const mergeCalls = []
        MockWorker.respond = respondAllOk({ mergeCalls, failWorkers: new Map([[1, 'crash']]) })
        const out = await runPool('job-partial', makePayload({ walks: 3 }))
        expect(out.ok).toBe(true)
        expect(mergeCalls).toHaveLength(1)
        expect(mergeCalls[0].worker).toBe(0) // worker 0 vivant → cible du merge
        expect(mergeCalls[0].msg.merge.runs.map((r) => r.seed)).toEqual([0, 2].map((w) => runSeed(w)))
    })

    it('worker 0 en échec : le merge bascule sur le premier survivant', async () => {
        const mergeCalls = []
        MockWorker.respond = respondAllOk({ mergeCalls, failWorkers: new Map([[0, 'engine boom']]) })
        const out = await runPool('job-partial0', makePayload({ walks: 3 }))
        expect(out.ok).toBe(true)
        expect(mergeCalls[0].worker).toBe(1)
        expect(mergeCalls[0].msg.merge.runs.map((r) => r.seed)).toEqual([1, 2].map((w) => runSeed(w)))
    })

    it('échec total : ok:false avec le premier message d’erreur', async () => {
        MockWorker.respond = respondAllOk({ failWorkers: new Map([[0, 'e0'], [1, 'e1'], [2, 'e2']]) })
        const out = await runPool('job-allfail', makePayload({ walks: 3 }))
        expect(out.ok).toBe(false)
        expect(out.error).toBe('e0')
    })

    it('échec total avec un memory_cap : error memory_cap (refund appelant)', async () => {
        MockWorker.respond = respondAllOk({ failWorkers: new Map([[0, 'e0'], [1, 'memory_cap']]) })
        const out = await runPool('job-cap', makePayload({ walks: 2 }))
        expect(out.ok).toBe(false)
        expect(out.error).toBe('memory_cap')
    })

    it('memory_cap sur UN walk seulement : merge sur les survivants (pas de refund)', async () => {
        const mergeCalls = []
        MockWorker.respond = respondAllOk({ mergeCalls, failWorkers: new Map([[2, 'memory_cap']]) })
        const out = await runPool('job-cap-partial', makePayload({ walks: 3 }))
        expect(out.ok).toBe(true)
        expect(mergeCalls[0].msg.merge.runs.map((r) => r.seed)).toEqual([0, 1].map((w) => runSeed(w)))
    })

    it('merge indisponible (bundle wasm antérieur) : échec propre côté appelant', async () => {
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                worker.emit({ id: msg.id, ok: false, error: 'merge_alternatives_unavailable' })
                return
            }
            const w = MockWorker.instances.indexOf(worker)
            worker.emit({ ok: true, jobSlug: msg.jobSlug, result: engineOut(w) })
        }
        const out = await runPool('job-nomerge', makePayload({ walks: 2 }))
        expect(out.ok).toBe(false)
        expect(out.error).toBe('merge_alternatives_unavailable')
    })

    it('spawn impossible (Worker jette) : tous les slots échouent proprement', async () => {
        class ThrowingWorker {
            constructor() {
                throw new Error('no workers')
            }
        }
        vi.stubGlobal('Worker', ThrowingWorker)
        const out = await runPool('job-nospawn', makePayload({ walks: 2 }))
        expect(out.ok).toBe(false)
        expect(out.error).toBe('no workers')
    })
})

// ---------------------------------------------------------------------------
// Merge : cible morte / sans réponse — verrou R-4 (audit 2026-08-31 §R-3).
// postMessage sur un worker terminé est silencieusement droppé : sans
// garde, le pool ne settle JAMAIS et le slot de calcul reste occupé à vie.
// ---------------------------------------------------------------------------

describe('runPool — merge vers un worker mort : jamais d\'impasse (verrou R-4)', () => {
    const mergePosted = (i) => MockWorker.instances[i].messages.some((m) => m.op === 'merge')

    it('la cible du merge crashe APRÈS son solve : repost immédiat sur l\'autre survivant', async () => {
        MockWorker.respond = null
        const promise = runPool('job-merge-dead', makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-merge-dead', result: engineOut(0) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-merge-dead', result: engineOut(1) })
        expect(mergePosted(0)).toBe(true) // survivor[0] reçoit le merge
        // Crash après le solve : outcome reste ok, worker mort — postMessage
        // y serait droppé. Sans garde : re-post au même mort → impasse.
        MockWorker.instances[0].crash('boom after solve')
        expect(MockWorker.instances[0].terminated).toBe(true)
        expect(mergePosted(1)).toBe(true) // repost sur le vivant
        MockWorker.instances[1].emit({
            id: 'merge:job-merge-dead',
            ok: true,
            result: JSON.stringify({ problem: 'spp', alternatives: [{ rank: 0, strip_width: 850 }] }),
        })
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(850)
    })

    it('plus AUCUN survivant vivant pour merger : livraison dégradée du 1er run (job borné)', async () => {
        MockWorker.respond = null
        const promise = runPool('job-merge-alldead', makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-merge-alldead', result: engineOut(0) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-merge-alldead', result: engineOut(1) })
        MockWorker.instances[0].crash('boom')
        MockWorker.instances[1].crash('boom') // même la cible du repost meurt
        const out = await promise
        // Walks incomplets (aucune pièce posée) : jamais livrés en succès,
        // mais le job TERMINE (échec remboursable) au lieu de tourner à vide.
        expect(out.ok).toBe(false)
        expect(out.error).toBe('merge_failed')
    })

    it('merge sans réponse : timeout 30 s → retry sur l\'autre survivant', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const promise = runPool('job-merge-timeout', makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-merge-timeout', result: engineOut(0) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-merge-timeout', result: engineOut(1) })
        expect(mergePosted(0)).toBe(true)
        // §8.3.3 : la fusion FINIT la tôle partielle de chaque alternative
        // retenue (jusqu'à 16 s chacune) — le timeout suit le nombre
        // d'alternatives, sinon il coupe la fusion en plein travail.
        await vi.advanceTimersByTimeAsync(30_000)
        expect(mergePosted(1)).toBe(false)   // pas encore : le budget court
        await vi.advanceTimersByTimeAsync(mergeTimeoutMs(3) - 30_000)
        expect(mergePosted(1)).toBe(true)
        MockWorker.instances[1].emit({
            id: 'merge:job-merge-timeout',
            ok: true,
            result: JSON.stringify({ problem: 'spp', alternatives: [] }),
        })
        const out = await promise
        expect(out.ok).toBe(true)
        vi.useRealTimers()
    })

    it('une réponse merge tardive d\'une cible perdue n\'écrase pas un slot (garde data.id)', async () => {
        MockWorker.respond = null
        const promise = runPool('job-merge-late', makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-merge-late', result: engineOut(0) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-merge-late', result: engineOut(1) })
        MockWorker.instances[0].crash('boom') // cible initiale perdue → repost w1
        expect(mergePosted(1)).toBe(true)
        // Réponse tardive de w0 APRÈS résolution elsewhere : ignorée.
        MockWorker.instances[1].emit({
            id: 'merge:job-merge-late',
            ok: true,
            result: JSON.stringify({ problem: 'spp', alternatives: [{ rank: 0, strip_width: 111 }] }),
        })
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(111)
        // Le même id renvoyé au worker 0 (mergeId vidé) : tombé dans la
        // garde `data.id` — jamais un règlement de solve.
        expect(() => MockWorker.instances[0].emit({ id: 'merge:job-merge-late', ok: true, result: '{}' })).not.toThrow()
    })
})

// ---------------------------------------------------------------------------
// Annulation
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Lot A — la fusion échoue (ou son worker meurt) alors que des walks ont
// ABOUTI : on garde le meilleur walk au lieu de régler en échec. Cas réel : 2
// pièces de 40×40 sur 1000×2000 à espacement 2 faisaient paniquer la finition
// de `merge_alternatives` (trap `unreachable`) après deux walks réussis.
// ---------------------------------------------------------------------------

describe('runPool — la fusion échoue après des walks réussis (lot A)', () => {
    const SLUG = 'job-lot-a'

    /** Sortie d'un walk qui POSE toute la demande (1 pièce), de largeur donnée. */
    const completeOut = (w, width, { spp = true, cost = null } = {}) => ({
        problem: spp ? 'spp' : 'bpp',
        sol_instance: {},
        alternatives: [spp
            ? {
                rank: 0, seed: 1000 + w, bias: 'left', evaluations: 10 + w, strip_width: width,
                solution: { strip_width: width, layout: { placed_items: [{ item_id: 0 }] } },
            }
            : {
                rank: 0, seed: 1000 + w, bias: 'left', iterations: 10 + w, cost: cost.bin_cost,
                cost_detail: cost,
                solution: { layouts: [{ placed_items: [{ item_id: 0 }] }] },
            }],
    })

    /** Répond aux solves par `outs[w]`, au merge par `mergeReply(worker, msg)`. */
    function script(outs, mergeReply) {
        MockWorker.respond = (worker, msg) => {
            const w = MockWorker.instances.indexOf(worker)
            if (msg.op === 'merge') {
                mergeReply(worker, msg)
                return
            }
            worker.emit({ ok: true, jobSlug: msg.jobSlug, result: outs[w], memory: { pagesBefore: 1, pagesAfter: 2 } })
        }
    }

    it('merge en erreur (trap unreachable) : le walk le plus étroit est livré, seed en string exacte', async () => {
        script(
            [completeOut(0, 900), completeOut(1, 850), completeOut(2, 870)],
            (worker, msg) => worker.emit({ id: msg.id, jobSlug: msg.jobSlug, ok: false, error: 'unreachable' }),
        )
        const out = await runPool(SLUG, makePayload({ walks: 3 }))
        expect(out.ok).toBe(true)
        expect(out.result.alternatives).toHaveLength(1)
        expect(out.result.alternatives[0].strip_width).toBe(850)
        // Piège 16b : la seed du moteur (> 2^53) a été manglée par le
        // JSON.parse du worker — elle est réécrite en STRING exacte.
        expect(typeof out.result.alternatives[0].seed).toBe('string')
        expect(out.result.alternatives[0].seed).toBe(runSeed(1))
        expect(out.result.alternatives[0].rank).toBe(0)
        expect(out.result.degraded).toEqual({ reason: 'merge_failed', walk: 1 })
        expect(out.result.problem).toBe('spp')
        expect(MockWorker.instances.every((w) => w.terminated)).toBe(true)
    })

    it('trace la raison de l’échec de fusion dans la console (diagnostic)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        script(
            [completeOut(0, 900), completeOut(1, 850), completeOut(2, 870)],
            (worker, msg) => worker.emit({ id: msg.id, jobSlug: msg.jobSlug, ok: false, error: 'unreachable' }),
        )
        const out = await runPool(SLUG, makePayload({ walks: 3 }))
        expect(out.ok).toBe(true)
        const lines = warn.mock.calls.map((c) => c.join(' '))
        expect(lines.some((l) => l.includes('merge_failed') && l.includes('unreachable'))).toBe(true)
        warn.mockRestore()
    })

    it('égalité de largeur : le walk de plus petit index', async () => {
        script(
            [completeOut(0, 900), completeOut(1, 850), completeOut(2, 850)],
            (worker, msg) => worker.emit({ id: msg.id, ok: false, error: 'unreachable' }),
        )
        const out = await runPool(SLUG, makePayload({ walks: 3 }))
        expect(out.ok).toBe(true)
        expect(out.result.degraded.walk).toBe(1)
    })

    it('BPP : le coût de tôles le plus bas gagne, puis la chute', async () => {
        const cd = (bin_cost, remnant) => ({ unplaced: 0, bin_cost, remnant, falkenauer: 0.1 })
        script(
            [
                completeOut(0, 0, { spp: false, cost: cd(3, 0.9) }),
                completeOut(1, 0, { spp: false, cost: cd(2, 0.4) }),
                completeOut(2, 0, { spp: false, cost: cd(2, 0.7) }),
            ],
            (worker, msg) => worker.emit({ id: msg.id, ok: false, error: 'unreachable' }),
        )
        const out = await runPool(SLUG, makePayload({ walks: 3, spp: false }))
        expect(out.ok).toBe(true)
        expect(out.result.degraded.walk).toBe(2)
        expect(out.result.alternatives[0].seed).toBe(runSeed(2))
        expect(out.result.problem).toBe('bpp')
    })

    it('un walk qui ne pose pas toute la demande n’est jamais livré à la place de la fusion', async () => {
        // 0 pièce posée (cas de la pièce à la cote exacte) : la fusion a
        // refusé en nommant la pièce, ce message reste l'échec du job.
        script(
            [engineOut(0), engineOut(1)],
            (worker, msg) => worker.emit({ id: msg.id, ok: false, error: 'item_unplaceable:0: item 0 does not fit in any empty sheet' }),
        )
        const out = await runPool(SLUG, makePayload({ walks: 2 }))
        expect(out.ok).toBe(false)
        expect(out.error).toBe('item_unplaceable:0: item 0 does not fit in any empty sheet')
    })

    it('aucun walk n’a réussi : l’échec reste un échec', async () => {
        MockWorker.respond = (worker, msg) => worker.emit({ ok: false, jobSlug: msg.jobSlug, error: 'engine boom' })
        const out = await runPool(SLUG, makePayload({ walks: 2 }))
        expect(out.ok).toBe(false)
        expect(out.error).toBe('engine boom')
    })

    it('les workers meurent pendant la fusion : le meilleur walk complet est livré (seed exacte)', async () => {
        MockWorker.respond = null
        const promise = runPool(SLUG, makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: SLUG, result: completeOut(0, 900) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: SLUG, result: completeOut(1, 800) })
        MockWorker.instances[0].crash('wasm abort')
        MockWorker.instances[1].crash('wasm abort')
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(800)
        expect(out.result.alternatives[0].seed).toBe(runSeed(1))
        expect(out.result.degraded).toEqual({ reason: 'merge_unavailable', walk: 1 })
    })

    it('les workers meurent pendant la fusion, aucun walk complet : échec tracé, jamais un walk partiel en succès', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        MockWorker.respond = null
        const promise = runPool(SLUG, makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: SLUG, result: engineOut(0) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: SLUG, result: engineOut(1) })
        MockWorker.instances[0].crash('wasm abort')
        MockWorker.instances[1].crash('wasm abort')
        const out = await promise
        expect(out.ok).toBe(false)
        expect(out.error).toBe('merge_failed')
        expect(warn.mock.calls.some((c) => c.join(' ').includes('merge_unavailable'))).toBe(true)
        warn.mockRestore()
    })

    it('la fusion expire deux fois, aucun walk complet : échec, pas de succès partiel', async () => {
        vi.useFakeTimers()
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        MockWorker.respond = null
        const promise = runPool(SLUG, makePayload({ walks: 2 }))
        MockWorker.instances[0].emit({ ok: true, jobSlug: SLUG, result: engineOut(0) })
        MockWorker.instances[1].emit({ ok: true, jobSlug: SLUG, result: engineOut(1) })
        await vi.advanceTimersByTimeAsync(mergeTimeoutMs(3))
        await vi.advanceTimersByTimeAsync(mergeTimeoutMs(3))
        const out = await promise
        expect(out.ok).toBe(false)
        expect(out.error).toBe('merge_failed')
    })

    it('mono-walk : inchangé, jamais de merge ni de marqueur dégradé', async () => {
        MockWorker.respond = (worker, msg) => worker.emit({ ok: true, jobSlug: msg.jobSlug, result: completeOut(0, 900) })
        const out = await runPool(SLUG, makePayload({ walks: 1 }))
        expect(out.ok).toBe(true)
        expect(out.result.degraded).toBeUndefined()
    })

    it('fusion réussie : aucun marqueur dégradé, le résultat de la fusion est livré tel quel', async () => {
        const mergeCalls = []
        MockWorker.respond = respondAllOk({ mergeCalls })
        const out = await runPool(SLUG, makePayload({ walks: 2 }))
        expect(out.ok).toBe(true)
        expect(mergeCalls).toHaveLength(1)
        expect(out.result.degraded).toBeUndefined()
    })
})

// ---------------------------------------------------------------------------
// Pièces à traits fins : la fusion ne voit pas l'import (merge.rs rend
// `thin_items` vide, « rempli par l'appelant »). L'appelant, ici, c'est le
// pool : sans reprise des walks, l'avertissement `nest.thinParts` ne sortait
// jamais d'un calcul sur l'appareil à plusieurs walks (constat du 12/11).
// ---------------------------------------------------------------------------
describe('runPool — les pièces à traits fins survivent à la fusion', () => {
    /** Walks qui nomment des items, fusion qui rend `thin_items: []` comme le
     * vrai wasm. */
    function respondThin(thinByWorker) {
        return (worker, msg) => {
            const w = MockWorker.instances.indexOf(worker)
            if (msg.op === 'merge') {
                worker.emit({
                    id: msg.id,
                    jobSlug: msg.jobSlug,
                    ok: true,
                    result: JSON.stringify({ problem: 'spp', alternatives: msg.merge.runs, thin_items: [] }),
                })
                return
            }
            const thin = thinByWorker[w]
            worker.emit({
                ok: true,
                jobSlug: msg.jobSlug,
                result: { ...engineOut(w), ...(thin ? { thin_items: thin } : {}) },
                memory: { pagesBefore: 10, pagesAfter: 20 },
            })
        }
    }

    it('fusion réussie : union triée, sans doublon, des items nommés par les walks', async () => {
        MockWorker.respond = respondThin({ 0: [3, 1], 1: [1, 5] })
        const out = await runPool('job-thin', makePayload({ walks: 2 }))
        expect(out.ok).toBe(true)
        expect(out.result.thin_items).toEqual([1, 3, 5])
    })

    it('un seul walk les nomme (l’autre vient d’un bundle sans le champ) : ils sortent quand même', async () => {
        MockWorker.respond = respondThin({ 1: [7] })
        const out = await runPool('job-thin-1', makePayload({ walks: 2 }))
        expect(out.result.thin_items).toEqual([7])
    })

    it('aucun walk n’en nomme : le résultat de la fusion reste tel quel', async () => {
        MockWorker.respond = respondThin({})
        const out = await runPool('job-thin-0', makePayload({ walks: 2 }))
        expect(out.ok).toBe(true)
        expect(out.result.thin_items).toEqual([])
    })

    it('mono-walk : le champ du walk passe tel quel (chemin sans fusion)', async () => {
        MockWorker.respond = respondThin({ 0: [2] })
        const out = await runPool('job-thin-mono', makePayload({ walks: 1 }))
        expect(out.result.thin_items).toEqual([2])
    })
})

// ---------------------------------------------------------------------------
// Lot « thin parts » : l'événement d'import `thin_items` est relayé par
// engine.worker.js ({ jobSlug, thin: [ids] }) ; le pool le garde et TOUT
// règlement ok:true le porte, y compris quand aucun walk n'a rendu son
// résultat (settle idle du champion).
// ---------------------------------------------------------------------------
describe('runPool — thin_items relayés par les événements d’import', () => {
    it('settle idle du champion : thin_items = ids relayés, triés, sans doublon', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 2, biases: ['left'] })
        payload.instance.items = [{ id: 0, demand: 500 }]
        const promise = runPool('job-champ-thin', payload, { onLive: () => {} })
        MockWorker.instances[0].emit({ jobSlug: 'job-champ-thin', thin: [3, 1] })
        MockWorker.instances[1].emit({ jobSlug: 'job-champ-thin', thin: [1, 5] })
        MockWorker.instances[0].emit({
            live: {
                feasible: true, strip_width: 900, density: 0.7, bias: 'left',
                items: Array.from({ length: 500 }, (_, i) => [i, 0, 0, 0, 0]),
            },
        })
        await vi.advanceTimersByTimeAsync(3100)
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.thin_items).toEqual([1, 3, 5])
        vi.useRealTimers()
    })

    it('mono-walk : un événement relayé que le résultat ne reprend pas sort quand même', async () => {
        MockWorker.respond = (worker, msg) => {
            worker.emit({ jobSlug: msg.jobSlug, thin: [4] })
            worker.emit({ ok: true, jobSlug: msg.jobSlug, result: engineOut(0), memory: { pagesBefore: 1, pagesAfter: 2 } })
        }
        const out = await runPool('job-mono-relay', makePayload({ walks: 1 }))
        expect(out.ok).toBe(true)
        expect(out.result.thin_items).toEqual([4])
    })

    it('fusion réussie : union des événements relayés et des listes des walks', async () => {
        MockWorker.respond = (worker, msg) => {
            const w = MockWorker.instances.indexOf(worker)
            if (msg.op === 'merge') {
                worker.emit({
                    id: msg.id, jobSlug: msg.jobSlug, ok: true,
                    result: JSON.stringify({ problem: 'spp', alternatives: msg.merge.runs, thin_items: [] }),
                })
                return
            }
            worker.emit({ jobSlug: msg.jobSlug, thin: [9] })
            worker.emit({
                ok: true, jobSlug: msg.jobSlug,
                result: { ...engineOut(w), ...(w === 0 ? { thin_items: [2] } : {}) },
                memory: { pagesBefore: 1, pagesAfter: 2 },
            })
        }
        const out = await runPool('job-merge-relay', makePayload({ walks: 2 }))
        expect(out.result.thin_items).toEqual([2, 9])
    })

    it('livraison dégradée (fusion en échec) : les ids relayés suivent', async () => {
        const payload = makePayload({ walks: 2 })
        MockWorker.respond = (worker, msg) => {
            const w = MockWorker.instances.indexOf(worker)
            if (msg.op === 'merge') {
                worker.emit({ id: msg.id, jobSlug: msg.jobSlug, ok: false, error: 'boom' })
                return
            }
            worker.emit({ jobSlug: msg.jobSlug, thin: [6] })
            const out = engineOut(w)
            // livraison complète : une pièce posée pour une demandée
            out.alternatives[0].solution = { layout: { placed_items: [[0, 0, 0, 0, 0]] } }
            worker.emit({ ok: true, jobSlug: msg.jobSlug, result: out, memory: { pagesBefore: 1, pagesAfter: 2 } })
        }
        const out = await runPool('job-degraded-relay', payload)
        expect(out.ok).toBe(true)
        expect(out.result.degraded).toBeTruthy()
        expect(out.result.thin_items).toEqual([6])
    })
})

describe('fin anticipée avec un plan complet', () => {
    const frame = (width = 400, bias = 'left') => ({
        feasible: true, strip_width: width, used_height: 750, bias, items: [[0, 0, 10, 10]],
    })
    const completed = (spp = true) => {
        const out = engineOut(0, { spp })
        const layout = { placed_items: [{ item_id: 0, transformation: { rotation: 0, translation: [5, 6] } }] }
        out.alternatives[0].solution = spp ? { layout } : { layouts: [layout] }
        out.alternatives[0].used_height = 800
        return { ok: true, result: out }
    }

    it('garde le plan disponible pour un arrêt manuel pendant la reprise', async () => {
        vi.useFakeTimers()
        const slug = 'finish-silent'
        const result = runPool(slug, makePayload({ walks: 2 }), { concurrency: 1, onLive: vi.fn() })
        MockWorker.instances[0].emit({ live: frame(350) })
        await vi.advanceTimersToNextTimerAsync()
        expect(MockWorker.instances).toHaveLength(2)
        expect(MockWorker.instances[1].messages[0].worker).toBe(0)
        expect(finishPool(slug)).toBe(true)
        expect(finishPool(slug)).toBe(false)
        expect((await result).result.alternatives).toMatchObject([{ strip_width: 350 }])
        expect(vi.getTimerCount()).toBe(0)
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
    })

    it('conserve le plan complet même si la seule recherche finit sans alternative', async () => {
        const result = runPool('empty-last', makePayload({ walks: 1 }), { onLive: () => {} })
        const [worker] = MockWorker.instances
        worker.emit({ live: frame(350) })
        worker.emit({ ok: true, result: { problem: 'spp', alternatives: [] } })
        expect((await result).result.alternatives).toMatchObject([{ strip_width: 350 }])
    })

    it('livre le meilleur par sens, préserve les quantités et ne lance pas la vague suivante', async () => {
        const events = []
        const slug = 'finish-dirs'
        const result = runPool(slug, makePayload({ walks: 4 }), { concurrency: 2, onLive: e => events.push(e) })
        const [left, bottom] = MockWorker.instances
        expect(finishPool(slug)).toBe(false)
        left.emit({ live: frame(350) })
        left.emit({ live: frame(450) })
        bottom.emit({ live: frame(200, 'bottom') })
        expect(events.filter(e => e.stage === 'can-finish')).toHaveLength(1)
        expect(finishPool(slug)).toBe(true)
        expect(finishPool(slug)).toBe(false)
        expect(MockWorker.instances).toHaveLength(2)
        expect(MockWorker.instances.every(w => w.terminated)).toBe(true)
        const out = await result
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map(a => [a.bias, a.strip_width])).toEqual([['left', 350], ['bottom', 200]])
    })

    it('écarte les doublons, les images incomplètes ou hors tôle et respecte Annuler', async () => {
        const payload = makePayload({ walks: 1 })
        payload.instance.items.push({ id: 1, demand: 1 })
        const slug = 'finish-counts'
        const result = runPool(slug, payload, { onLive: () => {} })
        const w = MockWorker.instances[0]
        const both = [[0, 0, 10, 10], [1, 0, 100, 100]]
        w.emit({ live: frame() })
        w.emit({ live: { ...frame(), items: [both[0], both[0]] } })
        w.emit({ live: { ...frame(3200), items: both } })
        w.emit({ live: { ...frame(), items: both, feasible: false } })
        expect(finishPool(slug)).toBe(false)
        w.emit({ live: { ...frame(), items: both } })
        cancelPool(slug)
        expect(finishPool(slug)).toBe(false)
        expect(await result).toEqual({ ok: false, error: 'cancelled' })
    })

    it('une panne du dernier moteur conserve le plan faisable précédent', async () => {
        const result = runPool('finish-crash', makePayload({ walks: 1 }), { onLive: () => {} })
        MockWorker.instances[0].emit({ live: frame() })
        MockWorker.instances[0].crash('worker exited')
        expect((await result).result.alternatives[0].strip_width).toBe(400)
    })

    it('le registre termine le bon projet par la voie normale, sans annulation', async () => {
        const { ensureJob, configureSolver, progressFor, finishJob } = await import('../composables/localSolverRegistry')
        const cancel = vi.fn()
        configureSolver({ run: (slug, options) => runPool(slug, makePayload({ walks: 2 }), options), cancel })
        const slug = 'finish-registry'
        ensureJob({ slug }, { projectSlug: 'fixed' })
        expect(await finishJob(slug)).toBe(false)
        MockWorker.instances[0].emit({ live: frame() })
        expect(progressFor('fixed').canFinish).toBe(true)
        expect(progressFor('another')).toBeNull()
        expect(await finishJob(slug)).toBe(true)
        expect(await finishJob(slug)).toBe(false)
        expect(progressFor('fixed').phase).toBe('done')
        expect(progressFor('fixed').canFinish).toBe(false)
        expect(cancel).not.toHaveBeenCalled()
    })

    it.each(['maxFill', 'maxFillRun', 'openStripTrial'])('un essai %s ne permet pas de terminer une commande', async key => {
        const slug = 'finish-sub-' + key
        const onLive = vi.fn()
        const result = runPool(slug, { ...makePayload({ walks: 1 }), [key]: true }, { onLive })
        MockWorker.instances[0].emit({ live: frame() })
        expect(finishPool(slug)).toBe(false)
        expect(onLive).not.toHaveBeenCalledWith(expect.objectContaining({ stage: 'can-finish' }))
        cancelPool(slug)
        expect((await result).error).toBe('cancelled')
    })

    it.each(['bpp', 'zero'])('aucun export des images %s avant une réponse exacte', async mode => {
        const slug = 'finish-' + mode
        const payload = makePayload({ walks: 2, spp: mode !== 'bpp' })
        if (mode === 'zero') payload.engineConfig.min_item_separation = 0
        const result = runPool(slug, payload, { onLive: () => {} })
        MockWorker.instances[0].emit({ live: frame() })
        expect(finishPool(slug)).toBe(false)
        MockWorker.instances[0].emit(completed(mode !== 'bpp'))
        expect(finishPool(slug)).toBe(true)
        expect((await result).result.alternatives[0].seed).toBe(runSeed(0))
    })

    it.each(['not json', '{"alternatives":[]}'])('conserve le plan complet après une fusion inutilisable %s', async response => {
        const slug = 'finish-merge-' + response
        const result = runPool(slug, makePayload({ walks: 2 }), { onLive: () => {} })
        MockWorker.instances[0].emit(completed())
        MockWorker.instances[1].crash('worker exited')
        MockWorker.instances[0].emit({ id: 'merge:' + slug, ok: true, result: response })
        expect((await result).result.alternatives[0].strip_width).toBe(900)
    })
})

describe('championIdleMs (fenêtre d’arrêt ~ f(n))', () => {
    it('plancher 2 s sur un petit job ; +20 ms/pièce ; plafond = patience', () => {
        expect(championIdleMs(0)).toBe(2000)
        expect(championIdleMs(1)).toBe(2020)
        expect(championIdleMs(20)).toBe(2400)
        expect(championIdleMs(100)).toBe(4000)
        expect(championIdleMs(500)).toBe(12_000)
        expect(championIdleMs(500, 8000)).toBe(8000)
        expect(championIdleMs(2000, 30_000)).toBe(30_000)
    })

    it('l’écart live observé relève le plancher (fréquence réelle)', () => {
        expect(championIdleMs(20, 30_000, 8000)).toBe(16_000)
        expect(championIdleMs(500, 10_000, 8000)).toBe(10_000)
        expect(championIdleMs(20, 30_000, 100)).toBe(2400)
    })

    it('valeurs invalides → 2 s', () => {
        expect(championIdleMs(undefined)).toBe(2000)
        expect(championIdleMs(-4)).toBe(2000)
        expect(championIdleMs('x', 'nope')).toBe(2000)
    })
})

describe('runPool — arrêt champion après idle qui suit n', () => {
    it('un layout faisable complet à n=1 s’arrête ~2 s après la dernière amélioration', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 1 })
        payload.instance.items = [{ id: 0, demand: 1 }]
        const promise = runPool('job-idle-small', payload, { onLive: () => {} })
        MockWorker.instances[0].emit({
            live: {
                feasible: true,
                strip_width: 400,
                density: 0.5,
                bias: 'left',
                items: [[0, 0, 0, 10, 10]],
            },
        })
        let settled = false
        promise.then(() => { settled = true })
        await vi.advanceTimersByTimeAsync(1990)
        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(50)
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(400)
        vi.useRealTimers()
    })

    it('à n=500, 2 s ne suffisent pas : la fenêtre suit le nombre de pièces', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 1 })
        payload.instance.items = [{ id: 0, demand: 500 }]
        payload.engineConfig.plateau_patience_sec = 20
        const promise = runPool('job-idle-big', payload, { onLive: () => {} })
        MockWorker.instances[0].emit({
            live: {
                feasible: true,
                strip_width: 900,
                density: 0.7,
                bias: 'left',
                items: Array.from({ length: 500 }, (_, i) => [i, 0, 0, 0, 0]),
            },
        })
        let settled = false
        promise.then(() => { settled = true })
        await vi.advanceTimersByTimeAsync(2000)
        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(9990)
        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(20)
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(900)
        vi.useRealTimers()
    })
})

describe('runPool — settle idle champion = mono-classe seulement', () => {
    it('2 classes (left+bottom) : pas de settle idle, 2 alternatives via le merge', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null // les walks « tournent » tant qu'on ne les règle pas
        const payload = makePayload({ walks: 2, biases: ['left', 'bottom'] })
        payload.instance.items = [{ id: 0, demand: 500 }]
        const promise = runPool('job-multibias', payload, { onLive: () => {} })
        expect(MockWorker.instances).toHaveLength(2)
        // Classes bien distribuées : walk 0 = left, walk 1 = bottom.
        expect(MockWorker.instances.map((w) => w.messages[0].engineConfig.biases)).toEqual([
            ['left'], ['bottom'],
        ])
        // Une frame live faisable par classe. La frame 'bottom' porte une
        // HAUTEUR (solve transposé) > largeur 'left' : liveBetter ne la
        // retient pas — avant le fix, le chrono armé par la frame 'left'
        // tuait le pool pendant que le walk 'bottom' tournait.
        const items = Array.from({ length: 500 }, (_, i) => [i, 0, 0, 0, 0])
        MockWorker.instances[0].emit({
            live: { feasible: true, strip_width: 900, density: 0.7, bias: 'left', items },
        })
        MockWorker.instances[1].emit({
            live: { feasible: true, strip_width: 1500, density: 0.7, bias: 'bottom', items },
        })
        let settled = false
        promise.then(() => { settled = true })
        // Très au-delà du chrono idle (3 s pour n=500, patience 3 s).
        await vi.advanceTimersByTimeAsync(60_000)
        expect(settled).toBe(false)

        // Complétion naturelle des deux walks, puis merge qui groupe par
        // classe : une alternative 'left' + une 'bottom'.
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                worker.emit({
                    id: msg.id,
                    ok: true,
                    result: JSON.stringify({ problem: 'spp', alternatives: msg.merge.runs }),
                })
            }
        }
        const alt = (w, bias) => ({
            rank: 0,
            seed: 1000 + w,
            bias,
            evaluations: 500,
            strip_width: 800 - w * 100, // rang 0 du merge bat le champion live
            density: 0.6,
            solution: { layout: { placed_items: [] } },
        })
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-multibias', result: { alternatives: [alt(0, 'left')] } })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-multibias', result: { alternatives: [alt(1, 'bottom')] } })
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map((a) => a.bias)).toEqual(['left', 'bottom'])
        vi.useRealTimers()
    })

    it('1 classe sur 2 walks (non-régression) : settle idle inchangé', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 2, biases: ['left'] })
        payload.instance.items = [{ id: 0, demand: 500 }]
        const promise = runPool('job-monobias', payload, { onLive: () => {} })
        expect(MockWorker.instances).toHaveLength(2)
        MockWorker.instances[0].emit({
            live: {
                feasible: true,
                strip_width: 900,
                density: 0.7,
                bias: 'left',
                items: Array.from({ length: 500 }, (_, i) => [i, 0, 0, 0, 0]),
            },
        })
        let settled = false
        promise.then(() => { settled = true })
        // n=500, patience 3 s → fenêtre plafonnée à 3 s : pas encore settle.
        await vi.advanceTimersByTimeAsync(2900)
        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(200)
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives).toHaveLength(1)
        expect(out.result.alternatives[0].strip_width).toBe(900)
        expect(MockWorker.instances.every((w) => w.terminated)).toBe(true)
        vi.useRealTimers()
    })
})

describe('runPool — phase 2 visible du champion (panne −X seul 2026-08-28)', () => {
    // Corridor phase 2 = largeur phase 1 + slack moteur (1 mm) : ses frames
    // vivent à largeur ≈ champion + ε et ne le dépassent qu'en HAUTEUR. La
    // fenêtre d'égalité (phase2_slack_mm) + le départage used_height font
    // ce progrès re-arms le settle au lieu de laisser l'idle tuer le pool
    // en pleine phase 2 et livrer le layout phase 1 figé.
    it('frame phase 2 (champion + 1 mm, hauteur plus basse) devient champion et réarme le settle', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 1 })
        payload.instance.items = [{ id: 0, demand: 1 }]
        const promise = runPool('job-phase2-live', payload, { onLive: () => {} })
        MockWorker.instances[0].emit({
            live: {
                feasible: true,
                strip_width: 900,
                density: 0.7,
                bias: 'left',
                items: [[0, 0, 0, 10, 10]],
            },
        })
        // Frame phase 2 remappée : largeur corridor (900 + 1), hauteur
        // utilisée BEAUCOUP plus basse (pièces nichées dans les trous).
        MockWorker.instances[0].emit({
            live: {
                feasible: true,
                strip_width: 901,
                used_height: 1500,
                density: 0.75,
                bias: 'left',
                items: [[0, 0, 0, 10, 10]],
            },
        })
        let settled = false
        promise.then(() => { settled = true })
        // n=1 → fenêtre ~2020 ms armée par la frame phase 1 : sans le
        // réarmement par la frame phase 2, le settle aurait déjà frappé.
        await vi.advanceTimersByTimeAsync(2010)
        expect(settled).toBe(false)
        await vi.advanceTimersByTimeAsync(2100)
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(901)
        expect(out.result.alternatives[0].used_height).toBe(1500)
        vi.useRealTimers()
    })

    it('frame hors fenêtre (champion + 50 mm, même plus basse) ne détrône pas', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 1 })
        payload.instance.items = [{ id: 0, demand: 1 }]
        const promise = runPool('job-phase2-far', payload, { onLive: () => {} })
        MockWorker.instances[0].emit({
            live: { feasible: true, strip_width: 900, density: 0.7, bias: 'left', items: [[0, 0, 0, 10, 10]] },
        })
        MockWorker.instances[0].emit({
            live: { feasible: true, strip_width: 950, used_height: 800, density: 0.8, bias: 'left', items: [[0, 0, 0, 10, 10]] },
        })
        let settled = false
        promise.then(() => { settled = true })
        await vi.advanceTimersByTimeAsync(2200)
        expect(settled).toBe(true)
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(900)
        vi.useRealTimers()
    })

    it('préférence du champion : uniquement contre le rang 0 de SA classe (garde #7b)', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 2, biases: ['left', 'bottom'] })
        payload.instance.items = [{ id: 0, demand: 500 }]
        const promise = runPool('job-class-guard', payload, { onLive: () => {} })
        const items = Array.from({ length: 500 }, (_, i) => [i, 0, 0, 0, 0])
        // Un seul champion live : 'bottom', PLUS ÉTROIT que le left du merge.
        // Avant la garde, il préfixait le résultat (comparaison d'unités
        // non comparables) ; maintenant il est hors course.
        MockWorker.instances[1].emit({
            live: { feasible: true, strip_width: 700, used_height: 1200, density: 0.8, bias: 'bottom', items },
        })
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                worker.emit({
                    id: msg.id,
                    jobSlug: msg.jobSlug,
                    ok: true,
                    result: JSON.stringify({ problem: 'spp', alternatives: msg.merge.runs }),
                })
            }
        }
        const alt = (w, bias, width) => ({
            rank: 0, seed: 1000 + w, bias, evaluations: 500,
            strip_width: width, density: 0.6, solution: { layout: { placed_items: [] } },
        })
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-class-guard', result: { alternatives: [alt(0, 'left', 850)] } })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-class-guard', result: { alternatives: [alt(1, 'bottom', 950)] } })
        let out = await promise
        expect(out.ok).toBe(true)
        // Pas de préfixe : le champion 'bottom' (700) ne se compare pas au
        // rang 0 'left' (850).
        expect(out.result.alternatives[0].bias).toBe('left')
        expect(out.result.alternatives[0].strip_width).toBe(850)
        vi.useRealTimers()
    })

    it('préférence du champion : un champion DE la classe du rang 0 préfixe bien', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payload = makePayload({ walks: 2, biases: ['left', 'bottom'] })
        payload.instance.items = [{ id: 0, demand: 500 }]
        const promise = runPool('job-class-prefix', payload, { onLive: () => {} })
        const items = Array.from({ length: 500 }, (_, i) => [i, 0, 0, 0, 0])
        MockWorker.instances[0].emit({
            live: { feasible: true, strip_width: 800, used_height: 1900, density: 0.8, bias: 'left', items },
        })
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                worker.emit({
                    id: msg.id,
                    jobSlug: msg.jobSlug,
                    ok: true,
                    result: JSON.stringify({ problem: 'spp', alternatives: msg.merge.runs }),
                })
            }
        }
        const alt = (w, bias, width) => ({
            rank: 0, seed: 1000 + w, bias, evaluations: 500,
            strip_width: width, density: 0.6, solution: { layout: { placed_items: [] } },
        })
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-class-prefix', result: { alternatives: [alt(0, 'left', 850)] } })
        MockWorker.instances[1].emit({ ok: true, jobSlug: 'job-class-prefix', result: { alternatives: [alt(1, 'bottom', 950)] } })
        const out = await promise
        expect(out.ok).toBe(true)
        expect(out.result.alternatives[0].strip_width).toBe(800)
        expect(out.result.alternatives[0].bias).toBe('left')
        vi.useRealTimers()
    })
})

describe('SPP live frames and zero clearance', () => {
    it.each([undefined, null, 0])('never delivers or merges rounded live poses at gap %s', async (gap) => {
        vi.useFakeTimers()
        const payload = makePayload({ walks: 2, biases: ['left'] })
        payload.engineConfig.min_item_separation = gap
        payload.instance.items[0].allowed_orientations = [22.222]
        let merge
        MockWorker.respond = (worker, msg) => {
            if (msg.op === 'merge') {
                merge = msg.merge
                worker.emit({ id: msg.id, ok: true, result: JSON.stringify({
                    problem: 'spp', alternatives: [msg.merge.runs[0]],
                }) })
            }
        }
        const promise = runPool('zero-rounded-' + String(gap), payload, { onLive: () => {} })
        let settled = false
        promise.then(() => { settled = true })
        MockWorker.instances[0].emit({ live: {
            feasible: true, strip_width: 400, density: 0.5, bias: 'left', items: [[0, 0, 22.22, 10.123, 10.456]],
        } })
        await vi.advanceTimersByTimeAsync(2100)
        expect(settled).toBe(false)
        expect(merge).toBeUndefined()
        const exact = { rank: 0, strip_width: 900, density: 0.5,
            solution: { layout: { placed_items: [{ item_id: 0, transformation: { rotation: 22.222, translation: [10.1234, 10.4567] } }] } } }
        for (const worker of MockWorker.instances) {
            worker.emit({ ok: true, result: { problem: 'spp', alternatives: [exact] } })
        }
        const out = await promise
        expect(merge.runs).toHaveLength(2)
        expect(merge.runs.every(r => r.solution.layout.placed_items[0].transformation.rotation === 22.222)).toBe(true)
        expect(out.result.alternatives[0].solution.layout.placed_items[0].transformation.rotation).toBe(22.222)
    })

    it('preserves the idle champion with positive clearance', async () => {
        vi.useFakeTimers()
        const payload = makePayload({ walks: 1, biases: ['left'] })
        payload.engineConfig.min_item_separation = 2
        MockWorker.respond = null
        const promise = runPool('positive-rounded', payload, { onLive: () => {} })
        MockWorker.instances[0].emit({ live: {
            feasible: true, strip_width: 400, density: 0.5, bias: 'left', items: [[0, 0, 22.22, 10.123, 10.456]],
        } })
        await vi.advanceTimersByTimeAsync(2100)
        const out = await promise
        expect(out.result.alternatives[0].strip_width).toBe(400)
        expect(MockWorker.instances[0].messages.some(m => m.op === 'merge')).toBe(false)
    })
})

describe('cancelPool', () => {
    it('termine tous les workers et settle cancelled (sans refund local)', async () => {
        MockWorker.respond = null // aucun worker ne répond : job en vol
        const promise = runPool('job-cancel', makePayload({ walks: 4 }))
        expect(MockWorker.instances).toHaveLength(4)

        expect(cancelPool('job-cancel')).toBe(true)
        const out = await promise
        expect(out).toEqual({ ok: false, error: 'cancelled' })
        expect(MockWorker.instances.every((w) => w.terminated)).toBe(true)
        // Deuxième appel : plus de pool en vol.
        expect(cancelPool('job-cancel')).toBe(false)
    })

    it('les messages tardifs après annulation sont ignorés', async () => {
        MockWorker.respond = null
        const promise = runPool('job-cancel-late', makePayload({ walks: 2 }))
        cancelPool('job-cancel-late')
        // Un message déjà en vol ne doit pas re-settle ni lever d’erreur.
        MockWorker.instances[0].emit({ ok: true, jobSlug: 'job-cancel-late', result: engineOut(0) })
        MockWorker.instances[1].emit({ jobSlug: 'job-cancel-late', live: { type: 'layout', items: [] } })
        const out = await promise
        expect(out).toEqual({ ok: false, error: 'cancelled' })
    })

    it('slug inconnu : no-op, false', () => {
        expect(cancelPool('nope')).toBe(false)
    })
})

describe('cancelPool — matching PAR PRÉFIXE (pools de zones du pass structurel)', () => {
    it('termine le pool du job ET ses pools -zoneN, pas les autres jobs', async () => {
        vi.useFakeTimers()
        MockWorker.respond = null
        const payloadA = makePayload({ walks: 1 })
        const payloadOther = makePayload({ walks: 1 })
        const promiseA = runPool('job-a', payloadA, { onLive: () => {} })
        const promiseOther = runPool('job-other', payloadOther, { onLive: () => {} })
        // pools de zones du job-a (préfixe dérivé)
        const promiseZone = runPool('job-a-zone1', payloadA, { onLive: () => {} })
        expect(cancelPool('job-a')).toBe(true)
        const outA = await promiseA
        const outZone = await promiseZone
        expect(outA.error).toBe('cancelled')
        expect(outZone.error).toBe('cancelled')
        // l'autre job survit : son worker (3e instance) répond APRÈS le
        // cancel — le respond de postMessage a déjà été capturé à null.
        const otherWorker = MockWorker.instances.find(
            (w) => !w.terminated && w.messages[0]?.jobSlug === 'job-other')
        otherWorker.emit({ ok: true, jobSlug: 'job-other', result: engineOut(0) })
        const outOther = await promiseOther
        expect(outOther.ok).toBe(true)
        vi.useRealTimers()
    })
})
