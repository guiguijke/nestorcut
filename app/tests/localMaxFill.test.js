/**
 * Remplissage maximum, lot 3 : l'orchestrateur « 3i » (localMaxFill.js).
 *
 * Un faux `runPool` rejoue S1, graine 1, depuis la trace de synthèse
 * `fixtures/maxFillS1.json` (sorties du vrai moteur réduites aux issues des
 * sous-calculs, aux comptes et aux poses ; formes A, B, C de l'essai). Le
 * payload vient du VRAI constructeur. Rien n'est lu hors du dépôt.
 *
 * S1 : tôle 1000 x 2000, espacement 2. A rectangle 200 x 100 (proportion 1),
 * B en L 80 x 60 (proportion 2), C carré 150 x 150 fixe, quantité 3. N_ub = 70.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLocalPayload } from '../composables/localPayloadBuilder'
import { applyHoleFill, decorateLiveLayout } from '../composables/localBridge'
import { effectiveWalks } from '../composables/localPool'
import { engineInstanceOf } from '../utils/sheetHull'
import {
    MAX_FILL_BUDGETS,
    assembleDirections,
    buildTopUp,
    isComplete,
    lotsOf,
    mapIdsBack,
    maxFillPlan,
    mergeTopUp,
    perCardCounts,
    placedCounts,
    placedOutlines,
    renumberSubRun,
    runMaxFill,
    searchBudgetSec,
    trialDemands,
    trimToLots,
} from '../composables/localMaxFill'

const FIX = JSON.parse(readFileSync(new URL('./fixtures/maxFillS1.json', import.meta.url), 'utf8'))

vi.setConfig({ testTimeout: 30_000 })

// --- payload de synthèse (vrai constructeur) ---------------------------------
const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
const ell = [[0, 0], [80, 0], [80, 25], [30, 25], [30, 60], [0, 60], [0, 0]]
const file = (slug, count, coordinates, extra = {}) => ({
    slug, name: `${slug}.dxf`, count, rotations: [0, 90, 180, 270], parts: [{ coordinates, holes: [], handles: ['1'] }], ...extra,
})
const A = (extra) => file('a', 1, box(200, 100), { ratio: 1, ...extra })
const B = (extra) => file('b', 2, ell, { ratio: 2, ...extra })
const C = () => file('c', 3, box(150, 150))

async function s1Payload({ exact = false, directions = ['left'], files = null } = {}) {
    const { payload } = await buildLocalPayload({
        files: files || [A(), B(), C()],
        params: { sheets: [{ width: 1000, height: 2000, count: 1 }], space: 2, maxFill: { exact }, directions },
        profile: { timeBudgetSec: 600 },
    }, {})
    return payload
}

// --- faux moteur : rejoue la trace ---------------------------------------------
/** Forme d'un item d'instance, lue sur sa boîte (A 200 x 100, B 80 x 60, C 150 x 150). */
function kindOf(item) {
    const pts = item.shape.data
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    const key = `${Math.round(Math.max(...xs) - Math.min(...xs))}x${Math.round(Math.max(...ys) - Math.min(...ys))}`
    return { '200x100': 'A', '80x60': 'B', '150x150': 'C' }[key] || key
}

/** Alternative moteur depuis des poses [forme, rot, x, y], aux ids de l'instance reçue. */
function altOf(layouts, idOf, { bias = 'left', unplaced = 0, iterations = 10 } = {}) {
    return {
        bias,
        rank: 0,
        seed: 1,
        iterations,
        cost_detail: { unplaced, bin_cost: 1, remnant: 0, falkenauer: 0 },
        solution: {
            layouts: layouts.map((l) => ({
                container_id: l.container_id,
                placed_items: l.placed
                    .filter(([k]) => idOf[k] != null)
                    .map(([k, rotation, x, y]) => ({ item_id: idOf[k], transformation: { rotation, translation: [x, y] } })),
            })),
        },
    }
}

/** Garde les `n` premières poses de chaque forme (dans l'ordre des tôles puis des poses). */
function keepFirst(layouts, limits) {
    const seen = {}
    return layouts.map((l) => ({
        container_id: l.container_id,
        placed: l.placed.filter(([k]) => {
            seen[k] = (seen[k] || 0) + 1
            return seen[k] <= (limits[k] ?? Infinity)
        }),
    }))
}

/** Poses fictives (la géométrie n'est pas jugée par le faux moteur). */
function fakePlaced(counts, container = 0) {
    const placed = []
    let i = 0
    for (const [k, n] of Object.entries(counts)) {
        for (let j = 0; j < n; j++, i++) placed.push([k, 0, 10 + (i % 40) * 20, 10 + Math.floor(i / 40) * 20])
    }
    return [{ container_id: container, placed }]
}

const countKinds = (layouts) => {
    const c = {}
    for (const l of layouts) for (const [k] of l.placed) c[k] = (c[k] || 0) + 1
    return c
}

/**
 * Faux `runPool`. Les sous-calculs se reconnaissent à `payload.maxFillRun`
 * (étape, sens, N) et à la forme des items. Réponses par défaut : la trace S1
 * graine 1, puis un oracle « N <= 60 tient » pour les essais hors trace.
 */
function fakeEngine(over = {}) {
    const calls = []
    const feasibleUpTo = over.feasibleUpTo ?? 60
    const answer = {
        step1: ({ idOf, bias }) => ok(altOf(FIX.runs.step1.layouts, idOf, { bias, unplaced: FIX.runs.step1.unplaced, iterations: 108 })),
        trial: ({ n, idOf, bias }) => {
            const run = FIX.runs[`trial${n}`]
            if (run) return ok(altOf(run.layouts, idOf, { bias, unplaced: run.unplaced, iterations: run.iterations }))
            if (n <= feasibleUpTo) {
                return ok(altOf(keepFirst(FIX.runs.trial60.layouts, { A: n, B: 2 * n }), idOf, { bias }))
            }
            return ok(altOf(FIX.runs.trial61.layouts, idOf, { bias, unplaced: 3 * (n - 60) }))
        },
        topUp: ({ kinds, idOf, bias }) => (kinds.includes('A')
            ? { ok: false, error: `item_unplaceable:${idOf.A}: item ${idOf.A} does not fit in any empty sheet` }
            : ok(altOf(FIX.runs.topUpDrop1.layouts, idOf, { bias, unplaced: 15 }))),
        zero: ({ idOf, payload }) => ok(null, {
            alternatives: (payload.engineConfig.biases || ['left']).map((bias) => altOf(keepFirst(FIX.runs.trial60.layouts, { A: 0, B: 0 }), idOf, { bias })),
        }),
        ...over.answer,
    }
    function ok(alt, result = null) {
        return { ok: true, result: result ? { problem: 'bpp', ...result } : { problem: 'bpp', alternatives: [alt] }, memory: { pagesBefore: 1, pagesAfter: 10 } }
    }
    async function runPool(slug, payload, opts = {}) {
        const items = payload.instance.items
        const kinds = items.map(kindOf)
        const idOf = Object.fromEntries(items.map((it, i) => [kinds[i], it.id]))
        const demand = Object.fromEntries(items.map((it, i) => [kinds[i], it.demand]))
        const run = payload.maxFillRun || {}
        const stage = run.stage
        const bias = payload.engineConfig.biases?.[0]
        const call = { slug, payload, opts, stage, n: run.n ?? null, bias, demand, kinds }
        calls.push(call)
        await Promise.resolve()
        over.onCall?.(call)
        if (over.clock) over.clock.t += (over.advance?.(call) ?? 0)
        const fn = answer[stage]
        return fn ? fn({ ...call, idOf }) : { ok: false, error: `stage inconnu ${stage}` }
    }
    return { runPool, calls }
}

/** Comptes par forme d'une alternative rendue (ids du constructeur S1 : 0 A, 1 B, 2 C). */
const byKind = (alt, name = { 0: 'A', 1: 'B', 2: 'C' }) => {
    const c = {}
    for (const l of alt.solution.layouts) for (const pi of l.placed_items) c[name[pi.item_id]] = (c[name[pi.item_id]] || 0) + 1
    return c
}

// ---------------------------------------------------------------------------
describe('S1 graine 1 : la trace du vrai moteur, rejouée', () => {
    it('la trace est en UTF-8 (lue telle quelle par le banc et le portage)', () => {
        const bytes = readFileSync(new URL('./fixtures/maxFillS1.json', import.meta.url))
        expect(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes)).not.toThrow()
        expect(FIX.about).toContain('réduites')
    })

    it('étape 1 à 70 lots ramenée à 54, essais 62 non, 58 oui, 60 oui, 61 non, recharge : A refusée puis 11 B', async () => {
        const payload = await s1Payload()
        expect(payload.maxFill.nUb).toBe(FIX.nUb)
        const engine = fakeEngine()
        const live = []
        const out = await runMaxFill('job-s1', payload, { runPool: engine.runPool, onLive: (e) => live.push(e), now: () => 0 })
        expect(out.ok).toBe(true)
        const stages = engine.calls.map((c) => c.stage)
        expect(stages).toEqual(['step1', 'trial', 'trial', 'trial', 'trial', 'topUp', 'topUp'])
        expect(engine.calls[0].demand).toEqual({ A: 70, B: 140, C: 3 })
        expect(engine.calls.filter((c) => c.stage === 'trial').map((c) => c.n)).toEqual([62, 58, 60, 61])
        // Résultat livré : 60 A, 131 B, 3 C.
        expect(out.result.alternatives).toHaveLength(1)
        expect(byKind(out.result.alternatives[0])).toEqual({ A: 60, B: 131, C: 3 })
        expect(out.result.alternatives[0].maxFill).toMatchObject({ lots: 60, topUp: { status: 'done', added: 11 } })
        expect(out.result.alternatives[0].bias).toBe('left')
        // Chaque sous-calcul : une recherche, sous `${job}-mf<k>`, slugs distincts.
        expect(engine.calls.every((c) => c.opts.walks === 1 && c.opts.concurrency === 1)).toBe(true)
        expect(engine.calls.every((c) => /^job-s1-mf\d+$/.test(c.slug))).toBe(true)
        expect(new Set(engine.calls.map((c) => c.slug)).size).toBe(engine.calls.length)
        // Images finales monotones : 54, 58, 60 lots ; jamais une image d'essai ou de recharge.
        const finals = live.filter((e) => e.stage === 'final')
        expect(finals.map((f) => f.lots)).toEqual([54, 58, 60])
        expect(finals.every((f) => f.feasible === true && f.items.length > 0)).toBe(true)
        // Progression : { type: 'progress', stage: 'maxfill', lots, cible }.
        const prog = live.filter((e) => e.type === 'progress' && e.stage === 'maxfill')
        expect(prog.slice(0, 4).map((p) => [p.lots, p.cible])).toEqual([[54, 62], [54, 58], [58, 60], [60, 61]])
    })

    it('« proportion exacte » : 60 A, 120 B, 3 C, sans recharge', async () => {
        const payload = await s1Payload({ exact: true })
        const engine = fakeEngine()
        const out = await runMaxFill('job-s1x', payload, { runPool: engine.runPool, now: () => 0 })
        expect(byKind(out.result.alternatives[0])).toEqual({ A: 60, B: 120, C: 3 })
        expect(engine.calls.map((c) => c.stage)).not.toContain('topUp')
        expect(out.result.alternatives[0].maxFill.lots).toBe(60)
    })

    it('recharge : tôle de stock 1, 183 contours posés en trous, seules les fiches cochées, demande gonflée', async () => {
        const payload = await s1Payload()
        const engine = fakeEngine()
        await runMaxFill('job-s1t', payload, { runPool: engine.runPool, now: () => 0 })
        const [first, second] = engine.calls.filter((c) => c.stage === 'topUp')
        const bins = first.payload.instance.bins
        expect(bins).toHaveLength(1)
        expect(bins[0].stock).toBe(1)
        expect(bins[0].shape.data.outer).toEqual(payload.instance.bins[0].shape.data.outer)
        expect(bins[0].shape.data.inner).toHaveLength(183)
        expect(first.kinds).toEqual(['A', 'B'])
        expect(first.payload.instance.items.map((i) => i.id)).toEqual([0, 1])
        expect(first.demand).toEqual({ A: 13, B: 26 })
        expect(first.payload.engineConfig.finish_partial_sheet).toBe(false)
        // A retirée après item_unplaceable:0, la relance ne demande que B (id 0).
        expect(second.kinds).toEqual(['B'])
        expect(second.payload.instance.items.map((i) => i.id)).toEqual([0])
    })

    it('comptes par fiche : 60 lots, 60 A, 131 B dont 11 en plus', async () => {
        const payload = await s1Payload()
        const out = await runMaxFill('job-s1c', payload, { runPool: fakeEngine().runPool, now: () => 0 })
        expect(perCardCounts(out.result.alternatives[0], maxFillPlan(payload))).toEqual({
            lots: 60,
            fiches: [
                { slug: 'a', proportion: 1, posees: 60, enPlus: 0 },
                { slug: 'b', proportion: 2, posees: 131, enPlus: 11 },
            ],
        })
    })
})

describe('trois sens', () => {
    it('le deuxième sens perd une C à l\'étape 1 : jamais livré, ses lots viennent de ses propres essais', async () => {
        const payload = await s1Payload({ directions: ['left', 'bottom', 'balanced'] })
        const engine = fakeEngine({
            answer: {
                step1: ({ idOf, bias }) => {
                    let layouts = FIX.runs.step1.layouts
                    if (bias === 'bottom') layouts = keepFirst(layouts, { C: 2 })
                    return { ok: true, result: { problem: 'bpp', alternatives: [altOf(layouts, idOf, { bias, unplaced: 17 })] } }
                },
            },
        })
        const live = []
        const out = await runMaxFill('job-3d', payload, {
            runPool: engine.runPool, now: () => 0, walks: 8, concurrency: 4, onLive: (e) => live.push(e),
        })
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map((a) => a.bias)).toEqual(['left', 'bottom', 'balanced'])
        // Chaque sens livre SA meilleure image à la vue, même quand un autre sens a déjà autant de lots.
        const finals = live.filter((e) => e.stage === 'final' && e.lots != null)
        for (const bias of ['left', 'bottom', 'balanced']) {
            expect(Math.max(...finals.filter((e) => e.bias === bias).map((e) => e.lots))).toBe(60)
        }
        // Un seul essai N = 0, pour tous les sens, à la forme du pool d'aujourd'hui.
        const zero = engine.calls.filter((c) => c.stage === 'zero')
        expect(zero).toHaveLength(1)
        // Le sens « bottom » : dichotomie depuis 0, jamais son étape 1 (deux C seulement).
        const bottomTrials = engine.calls.filter((c) => c.stage === 'trial' && c.bias === 'bottom').map((c) => c.n)
        expect(bottomTrials).toEqual([35, 52, 61, 56, 58, 59, 60])
        for (const alt of out.result.alternatives) {
            expect(byKind(alt).C).toBe(3)
            expect(alt.maxFill.lots).toBe(60)
        }
        // Les deux autres sens gardent leur propre suite.
        for (const bias of ['left', 'balanced']) {
            expect(engine.calls.filter((c) => c.stage === 'trial' && c.bias === bias).map((c) => c.n)).toEqual([62, 58, 60, 61])
        }
        // Graines dérivées par sens et par sous-calcul : toutes distinctes.
        const seeds = engine.calls.filter((c) => c.stage !== 'zero').map((c) => c.payload.engineConfig.prng_seed)
        expect(new Set(seeds).size).toBe(seeds.length)
        expect(seeds.every((s) => typeof s === 'string')).toBe(true)
    })

    it('assemblage dans l\'ordre canonique left, bottom, balanced', () => {
        const alt = (bias) => ({ bias, solution: { layouts: [] } })
        const out = assembleDirections(new Map([['balanced', alt('balanced')], ['left', alt('left')]]))
        expect(out.map((a) => [a.bias, a.rank])).toEqual([['left', 0], ['balanced', 1]])
    })
})

describe('un seul budget de workers : sens en parallèle et essai N = 0', () => {
    const PHONE = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile', deviceMemory: 4 }
    const DESKTOP = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', deviceMemory: 8 }

    /**
     * Faux pool qui compte les workers en vol, tous sous-calculs confondus : un
     * sous-calcul en prend min(walks, effectiveWalks(concurrence)), comme `runPool`,
     * et les garde quelques millisecondes (l'essai N = 0 plus longtemps).
     */
    async function peakRun({ nav, concurrency, loses = 'left' }) {
        const payload = await s1Payload({ directions: ['left', 'bottom', 'balanced'] })
        const engine = fakeEngine({
            answer: {
                step1: ({ idOf, bias }) => {
                    const layouts = bias === loses ? keepFirst(FIX.runs.step1.layouts, { C: 2 }) : FIX.runs.step1.layouts
                    return { ok: true, result: { problem: 'bpp', alternatives: [altOf(layouts, idOf, { bias, unplaced: 17 })] } }
                },
            },
        })
        let busy = 0
        let peak = 0
        const runPool = async (slug, p, opts = {}) => {
            const w = Math.min(Number(opts.walks) || 1, effectiveWalks(opts.concurrency ?? 1, nav))
            busy += w
            peak = Math.max(peak, busy)
            try {
                await new Promise((r) => setTimeout(r, p.maxFillRun?.stage === 'zero' ? 8 : 2))
                return await engine.runPool(slug, p, opts)
            } finally {
                busy -= w
            }
        }
        const out = await runMaxFill('job-w', payload, { runPool, now: () => 0, walks: 8, concurrency, nav })
        return { out, peak, engine }
    }

    it('téléphone, palier Illimité (4) : jamais plus de 2 workers, essai N = 0 compris', async () => {
        const { out, peak, engine } = await peakRun({ nav: PHONE, concurrency: 4 })
        expect(peak).toBe(2)
        expect(engine.calls.filter((c) => c.stage === 'zero')).toHaveLength(1)
        expect(out.result.alternatives.map((a) => [a.bias, a.maxFill.lots])).toEqual([['left', 60], ['bottom', 60], ['balanced', 60]])
    })

    it('ordinateur, palier Pro (8) : jamais plus de 8 workers, l\'essai N = 0 attend que les autres sens soient au repos', async () => {
        const { out, peak, engine } = await peakRun({ nav: DESKTOP, concurrency: 8, loses: 'bottom' })
        expect(peak).toBe(8)
        const zero = engine.calls.find((c) => c.stage === 'zero')
        expect(zero.opts).toMatchObject({ walks: 8, concurrency: 8 })
        for (const alt of out.result.alternatives) expect(alt.maxFill.lots).toBe(60)
    })
})

describe('essai N = 0 (fiches fixes seules)', () => {
    it('pièces cochées retirées, ids 0..n-1, forme du pool d\'aujourd\'hui, hors du plafond de 60 s', async () => {
        const payload = await s1Payload()
        const clock = { t: 0 }
        const engine = fakeEngine({
            clock,
            advance: (c) => (c.stage === 'zero' ? 100_000 : 0),
            answer: {
                step1: ({ idOf, bias }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(keepFirst(FIX.runs.step1.layouts, { C: 1 }), idOf, { bias, unplaced: 18 })] } }),
            },
        })
        const out = await runMaxFill('job-z', payload, {
            runPool: engine.runPool, now: () => clock.t, walks: 8, concurrency: 4,
        })
        const zero = engine.calls.find((c) => c.stage === 'zero')
        expect(zero.opts).toMatchObject({ walks: 8, concurrency: 4 })
        expect(zero.payload.instance.items.map((i) => [i.id, i.demand])).toEqual([[0, 3]])
        expect(zero.kinds).toEqual(['C'])
        // Le calcul d'aujourd'hui : budget du palier, sens et graine du payload.
        expect(zero.payload.engineConfig.time_budget_sec).toBe(payload.engineConfig.time_budget_sec)
        expect(zero.payload.engineConfig.biases).toEqual(payload.engineConfig.biases)
        expect(zero.payload.engineConfig.prng_seed).toBe(payload.engineConfig.prng_seed)
        // L'essai N = 0 a duré 100 s : les essais suivants partent quand même.
        expect(engine.calls.filter((c) => c.stage === 'trial').length).toBeGreaterThan(0)
        expect(byKind(out.result.alternatives[0])).toEqual({ A: 60, B: 131, C: 3 })
    })

    it('N = 0 qui ne pose pas toutes les fiches fixes : ce résultat partiel est livré, 0 lot', async () => {
        const payload = await s1Payload()
        const engine = fakeEngine({
            answer: {
                step1: ({ idOf, bias }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(keepFirst(FIX.runs.step1.layouts, { C: 1 }), idOf, { bias, unplaced: 18 })] } }),
                zero: ({ idOf }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(keepFirst(FIX.runs.trial60.layouts, { A: 0, B: 0, C: 2 }), idOf, { unplaced: 1 })] } }),
            },
        })
        const out = await runMaxFill('job-z2', payload, { runPool: engine.runPool, now: () => 0, walks: 8, concurrency: 1 })
        expect(out.ok).toBe(true)
        expect(byKind(out.result.alternatives[0])).toEqual({ C: 2 })
        expect(out.result.alternatives[0].maxFill.lots).toBe(0)
        expect(engine.calls.map((c) => c.stage)).toEqual(['step1', 'zero'])
    })
})

describe('annulation', () => {
    it('pendant un essai : cancelled, aucun sous-calcul ensuite', async () => {
        const payload = await s1Payload()
        const engine = fakeEngine({ answer: { trial: () => ({ ok: false, error: 'cancelled' }) } })
        const out = await runMaxFill('job-c1', payload, { runPool: engine.runPool, now: () => 0 })
        expect(out).toEqual({ ok: false, error: 'cancelled' })
        expect(engine.calls.map((c) => c.stage)).toEqual(['step1', 'trial'])
    })

    it('entre l\'étape 1 et le premier essai : aucun sous-calcul ne démarre, cancelled', async () => {
        const payload = await s1Payload()
        let cancelled = false
        const engine = fakeEngine({ onCall: (c) => { if (c.stage === 'step1') cancelled = true } })
        const out = await runMaxFill('job-c2', payload, { runPool: engine.runPool, now: () => 0, isCancelled: () => cancelled })
        expect(out).toEqual({ ok: false, error: 'cancelled' })
        expect(engine.calls).toHaveLength(1)
    })

    it('annulé avant de commencer : rien ne démarre', async () => {
        const payload = await s1Payload()
        const engine = fakeEngine()
        const out = await runMaxFill('job-c3', payload, { runPool: engine.runPool, isCancelled: () => true })
        expect(out).toEqual({ ok: false, error: 'cancelled' })
        expect(engine.calls).toHaveLength(0)
    })
})

describe('échecs et cas particuliers', () => {
    it('recharge en échec (moteur, mémoire) : le résultat à N* est gardé', async () => {
        const payload = await s1Payload()
        const engine = fakeEngine({ answer: { topUp: () => ({ ok: false, error: 'memory_cap' }) } })
        const out = await runMaxFill('job-f', payload, { runPool: engine.runPool, now: () => 0 })
        expect(out.ok).toBe(true)
        expect(byKind(out.result.alternatives[0])).toEqual({ A: 60, B: 120, C: 3 })
        expect(out.result.alternatives[0].maxFill.topUp.status).toBe('failed')
    })

    it('recharge qui lève une exception (contour posé mal formé) : le résultat à N* est gardé', async () => {
        const payload = await s1Payload()
        payload.maxFill.closedOuterById = { ...payload.maxFill.closedOuterById, 0: [1, 2, 3] }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const engine = fakeEngine()
            const out = await runMaxFill('job-fx', payload, { runPool: engine.runPool, now: () => 0 })
            expect(out.ok).toBe(true)
            expect(byKind(out.result.alternatives[0])).toEqual({ A: 60, B: 120, C: 3 })
            expect(out.result.alternatives[0].maxFill).toMatchObject({ lots: 60, topUp: { status: 'failed' } })
        } finally {
            warn.mockRestore()
        }
    })

    it('exception au milieu de la dichotomie : le meilleur résultat complet déjà trouvé est livré', async () => {
        const payload = await s1Payload()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const engine = fakeEngine()
            const onLive = (e) => {
                if (e.type === 'progress' && e.cible === 60) throw new Error('affichage en panne')
            }
            const out = await runMaxFill('job-fy', payload, { runPool: engine.runPool, onLive, now: () => 0 })
            expect(out.ok).toBe(true)
            // 62 non, 58 oui, puis l'exception avant l'essai 60 : 58 lots, sans recharge.
            expect(engine.calls.map((c) => c.stage)).toEqual(['step1', 'trial', 'trial'])
            expect(byKind(out.result.alternatives[0])).toEqual({ A: 58, B: 116, C: 3 })
            expect(out.result.alternatives[0].maxFill).toMatchObject({ lots: 58, nStar: 58, topUp: { status: 'failed' } })
        } finally {
            warn.mockRestore()
        }
    })

    it('essai en échec moteur : compté raté, la dichotomie continue', async () => {
        const payload = await s1Payload({ exact: true })
        const engine = fakeEngine({
            answer: { trial: ({ n, idOf, bias }) => (n === 58 ? { ok: false, error: 'worker error' } : trialOk(n, idOf, bias)) },
        })
        function trialOk(n, idOf, bias) {
            if (n <= 60) return { ok: true, result: { problem: 'bpp', alternatives: [altOf(keepFirst(FIX.runs.trial60.layouts, { A: n, B: 2 * n }), idOf, { bias })] } }
            return { ok: true, result: { problem: 'bpp', alternatives: [altOf(FIX.runs.trial61.layouts, idOf, { bias, unplaced: 3 })] } }
        }
        const out = await runMaxFill('job-f2', payload, { runPool: engine.runPool, now: () => 0 })
        // 62 non, 58 en échec (non), 56 oui, 57 oui : N* = 57.
        expect(engine.calls.filter((c) => c.stage === 'trial').map((c) => c.n)).toEqual([62, 58, 56, 57])
        expect(out.result.alternatives[0].maxFill.lots).toBe(57)
    })

    describe('une seule fiche cochée : l\'étape 1 seule, reprise avec d\'autres graines', () => {
        const AC = { 0: 'A', 1: 'C' }
        /** Étape 1 qui rend, recherche après recherche, les comptes donnés (la dernière ensuite). */
        const step1Seq = (seq) => {
            let i = 0
            return ({ idOf, bias }) => {
                const counts = seq[Math.min(i++, seq.length - 1)]
                return { ok: true, result: { problem: 'bpp', alternatives: [altOf(fakePlaced(counts), idOf, { bias, unplaced: 96 - counts.A - (counts.C || 0) })] } }
            }
        }

        /** Essais : jusqu'à `k` lots, tout est posé (A et les 3 C) ; au-delà, il manque des A. */
        const trialUpTo = (k) => ({ n, idOf, bias }) => ({
            ok: true,
            result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ A: Math.min(n, k), C: 3 }), idOf, { bias, unplaced: Math.max(0, n - k) })] },
        })

        it('reprises dans la fenêtre de 30 s (15 s, puis le reste), le meilleur résultat complet gardé ; essais au-dessus sans gain : l\'étape 1 telle quelle', async () => {
            const payload = await s1Payload({ files: [A(), C()] })
            expect(payload.maxFill.fiches).toHaveLength(1)
            const n1 = payload.maxFill.nUb
            const clock = { t: 0 }
            const engine = fakeEngine({
                clock,
                advance: () => 10_000,
                answer: { step1: step1Seq([{ A: 82, C: 3 }, { A: 84, C: 3 }, { A: 83, C: 3 }]), trial: trialUpTo(84) },
            })
            const live = []
            const out = await runMaxFill('job-one', payload, { runPool: engine.runPool, now: () => clock.t, onLive: (e) => live.push(e) })
            // 0 s : 15 s ; 10 s : 15 s (reste 20) ; 20 s : 10 s (reste 10) ; 30 s : fenêtre écoulée, essais de 6 s.
            const calls = engine.calls.map((c) => [c.stage, c.payload.engineConfig.time_budget_sec])
            expect(calls.slice(0, 3)).toEqual([['step1', 15], ['step1', 15], ['step1', 10]])
            expect(calls.slice(3).every(([stage, b]) => stage === 'trial' && b === 6)).toBe(true)
            const trials = engine.calls.filter((c) => c.stage === 'trial').map((c) => c.n)
            expect(trials[0]).toBe(Math.floor((84 + n1) / 2))
            expect(trials.every((n) => n > 84)).toBe(true)
            const seeds = engine.calls.map((c) => c.payload.engineConfig.prng_seed)
            expect(new Set(seeds).size).toBe(seeds.length)
            expect(byKind(out.result.alternatives[0], AC)).toEqual({ A: 84, C: 3 })
            expect(out.result.alternatives[0].maxFill).toMatchObject({ lots: 84, topUp: { status: 'none' } })
            expect(out.result.alternatives[0].maxFill.search.filter((s) => s.stage === 'step1').map((s) => [s.attempt, s.lots])).toEqual([[0, 82], [1, 84], [2, 83]])
            // Images finales monotones : 82 puis 84, jamais 83.
            expect(live.filter((e) => e.stage === 'final').map((f) => f.lots)).toEqual([82, 84])
        })

        it('une reprise tombée bas (80 lots) : la dichotomie au-dessus trouve 82, puis la recharge', async () => {
            const payload = await s1Payload({ files: [A(), C()] })
            const n1 = payload.maxFill.nUb
            const clock = { t: 0 }
            const engine = fakeEngine({
                clock,
                advance: (c) => (c.stage === 'step1' ? 10_000 : 1000),
                answer: { step1: step1Seq([{ A: 80, C: 3 }, { A: 85, C: 2 }]), trial: trialUpTo(82) },
            })
            const out = await runMaxFill('job-one-low', payload, { runPool: engine.runPool, now: () => clock.t })
            const trials = engine.calls.filter((c) => c.stage === 'trial').map((c) => c.n)
            expect(trials[0]).toBe(Math.floor((80 + n1) / 2))
            expect(trials.slice(-2)).toEqual([81, 82])
            expect(engine.calls.at(-1).stage).toBe('topUp')
            expect(byKind(out.result.alternatives[0], AC)).toEqual({ A: 82, C: 3 })
            expect(out.result.alternatives[0].maxFill.lots).toBe(82)
        })

        it('plafond plus court que la fenêtre : les reprises s\'arrêtent au plafond, le meilleur résultat est livré', async () => {
            const payload = await s1Payload({ files: [A(), C()] })
            const clock = { t: 0 }
            const engine = fakeEngine({ clock, advance: () => 10_000, answer: { step1: step1Seq([{ A: 83, C: 3 }, { A: 85, C: 2 }]) } })
            const out = await runMaxFill('job-one-cap', payload, { runPool: engine.runPool, now: () => clock.t, capSec: 20 })
            expect(engine.calls.map((c) => c.payload.engineConfig.time_budget_sec)).toEqual([15, 10])
            expect(byKind(out.result.alternatives[0], AC)).toEqual({ A: 83, C: 3 })
        })

        it('horloge arrêtée : au plus step1SingleAttempts recherches', async () => {
            const payload = await s1Payload({ files: [A(), C()] })
            const engine = fakeEngine({ answer: { step1: step1Seq([{ A: 84, C: 3 }]), trial: trialUpTo(84) } })
            const out = await runMaxFill('job-one0', payload, { runPool: engine.runPool, now: () => 0 })
            expect(engine.calls.filter((c) => c.stage === 'step1')).toHaveLength(MAX_FILL_BUDGETS.step1SingleAttempts)
            expect(engine.calls.slice(0, MAX_FILL_BUDGETS.step1SingleAttempts).every((c) => c.stage === 'step1')).toBe(true)
            expect(out.result.alternatives[0].maxFill.lots).toBe(84)
        })

        it('l\'étape 1 perd une C : la reprise suivante qui pose les 3 C sert de borne basse, sans essai N = 0', async () => {
            const payload = await s1Payload({ files: [A(), C()] })
            const clock = { t: 0 }
            const engine = fakeEngine({
                clock,
                advance: () => 10_000,
                answer: { step1: step1Seq([{ A: 85, C: 1 }, { A: 83, C: 3 }, { A: 85, C: 2 }]), trial: trialUpTo(83) },
            })
            const out = await runMaxFill('job-one-c', payload, { runPool: engine.runPool, now: () => clock.t, walks: 8, concurrency: 1 })
            const stages = engine.calls.map((c) => c.stage)
            expect(stages.slice(0, 3)).toEqual(['step1', 'step1', 'step1'])
            expect(stages).not.toContain('zero')
            expect(engine.calls.filter((c) => c.stage === 'trial').every((c) => c.n > 83)).toBe(true)
            expect(byKind(out.result.alternatives[0], AC)).toEqual({ A: 83, C: 3 })
            expect(out.result.alternatives[0].maxFill.lots).toBe(83)
        })

        it('toutes les reprises perdent une C : essai N = 0 puis dichotomie, comme avant', async () => {
            const payload = await s1Payload({ files: [A(), C()] })
            const n1 = payload.maxFill.nUb
            const clock = { t: 0 }
            const engine = fakeEngine({
                clock,
                advance: (c) => (c.stage === 'step1' ? 10_000 : 1000),
                answer: {
                    step1: step1Seq([{ A: 85, C: 2 }]),
                    trial: ({ n, idOf, bias }) => ({
                        ok: true,
                        result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ A: Math.min(n, 82), C: 3 }), idOf, { bias, unplaced: Math.max(0, n - 82) })] },
                    }),
                },
            })
            const out = await runMaxFill('job-one-z', payload, { runPool: engine.runPool, now: () => clock.t, walks: 8, concurrency: 1 })
            const stages = engine.calls.map((c) => c.stage)
            expect(stages.slice(0, 4)).toEqual(['step1', 'step1', 'step1', 'zero'])
            const trials = engine.calls.filter((c) => c.stage === 'trial').map((c) => c.n)
            expect(trials[0]).toBe(Math.floor(n1 / 2))
            expect(byKind(out.result.alternatives[0], AC)).toEqual({ A: 82, C: 3 })
            expect(out.result.alternatives[0].maxFill.lots).toBe(82)
        })
    })

    it('étape 1 qui pose tout : essais au-dessus de N_ub par paliers de 25 %, puis recharge', async () => {
        const answer = {
            step1: ({ idOf, bias }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ A: 70, B: 140, C: 3 }), idOf, { bias })] } }),
            trial: ({ n, idOf, bias }) => ({
                ok: true,
                result: { problem: 'bpp', alternatives: [altOf(fakePlaced(n <= 75 ? { A: n, B: 2 * n, C: 3 } : { A: 75, B: 150, C: 3 }), idOf, { bias, unplaced: n <= 75 ? 0 : 3 * (n - 75) })] },
            }),
            topUp: ({ idOf, bias }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ B: 4 }), idOf, { bias })] } }),
        }
        const engine = fakeEngine({ answer })
        const out = await runMaxFill('job-all', await s1Payload(), { runPool: engine.runPool, now: () => 0 })
        expect(engine.calls.filter((c) => c.stage === 'trial').map((c) => c.n)).toEqual([88, 79, 74, 76, 75])
        expect(engine.calls.at(-1).stage).toBe('topUp')
        expect(byKind(out.result.alternatives[0])).toEqual({ A: 75, B: 154, C: 3 })
        // Même chose en proportion exacte : 75 lots, pas de recharge.
        const exact = fakeEngine({ answer })
        const outX = await runMaxFill('job-allx', await s1Payload({ exact: true }), { runPool: exact.runPool, now: () => 0 })
        expect(exact.calls.map((c) => c.stage)).not.toContain('topUp')
        expect(byKind(outX.result.alternatives[0])).toEqual({ A: 75, B: 150, C: 3 })
    })

    it('rien à poser (aucune fiche fixe, aucun lot complet, proportion exacte) : max_fill_none', async () => {
        const payload = await s1Payload({ exact: true, files: [A(), B()] })
        const engine = fakeEngine({
            answer: {
                step1: ({ idOf, bias }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ B: 10 }), idOf, { bias, unplaced: 200 })] } }),
                trial: ({ idOf, bias, n }) => ({ ok: true, result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ B: 2 * n }), idOf, { bias, unplaced: n })] } }),
            },
        })
        const out = await runMaxFill('job-none', payload, { runPool: engine.runPool, now: () => 0 })
        expect(out).toMatchObject({ ok: false, error: 'max_fill_none' })
    })

    it('refus du moteur à l\'étape 1 (pièce qui ne tient nulle part) : le calcul échoue avec ce message', async () => {
        const payload = await s1Payload()
        const engine = fakeEngine({ answer: { step1: () => ({ ok: false, error: 'item_unplaceable:2: item 2 does not fit in any empty sheet' }) } })
        const out = await runMaxFill('job-ref', payload, { runPool: engine.runPool, now: () => 0 })
        expect(out.ok).toBe(false)
        expect(out.error).toMatch(/^item_unplaceable:2:/)
        expect(engine.calls).toHaveLength(1)
    })
})

describe('budgets explicites et plafond de 60 s', () => {
    it('jamais profile.timeBudgetSec : étape 1 à 6 s, essais à 6 s, recharge à 15 s, raccourcis au temps restant', async () => {
        const payload = await s1Payload()
        expect(payload.engineConfig.time_budget_sec).toBe(600)
        const clock = { t: 0 }
        const engine = fakeEngine({ clock, advance: () => 9000 })
        await runMaxFill('job-b', payload, { runPool: engine.runPool, now: () => clock.t })
        const budgets = engine.calls.map((c) => [c.stage, c.payload.engineConfig.time_budget_sec])
        // 0 s, 9, 18, 27, 36 : 6 s ; 45 s : 15 s (reste 15) ; 54 s : 6 s (reste 6).
        expect(budgets).toEqual([['step1', 6], ['trial', 6], ['trial', 6], ['trial', 6], ['trial', 6], ['topUp', 15], ['topUp', 6]])
        for (const c of engine.calls) {
            const cfg = c.payload.engineConfig
            expect(cfg.time_budget_sec).not.toBe(600)
            expect(cfg.plateau_patience_sec).toBeLessThanOrEqual(cfg.time_budget_sec)
            expect(cfg).toMatchObject({ n_alternatives: 1, n_workers: 1, separator_workers: 1, browser_walks: 1, browser_concurrency: 1, finish_partial_sheet: false })
            expect(cfg.biases).toEqual(['left'])
        }
    })

    it('plafond atteint : aucun sous-calcul après, le meilleur résultat complet est livré', async () => {
        const payload = await s1Payload()
        const clock = { t: 0 }
        const engine = fakeEngine({ clock, advance: () => 20_000 })
        const out = await runMaxFill('job-cap', payload, { runPool: engine.runPool, now: () => clock.t })
        // 0 s étape 1, 20 s essai 62, 40 s essai 58 ; à 60 s plus rien.
        expect(engine.calls.map((c) => c.stage)).toEqual(['step1', 'trial', 'trial'])
        expect(byKind(out.result.alternatives[0])).toEqual({ A: 58, B: 116, C: 3 })
        expect(out.result.alternatives[0].maxFill.topUp).toMatchObject({ status: 'skipped', reason: 'time' })
    })

    it('règle des gros calculs (banc du lot 3) : 6 s par recherche à toute taille', () => {
        for (const n of [150, 213, 600, 1000, 1050, 5000]) expect(searchBudgetSec(n)).toBe(6)
        expect(MAX_FILL_BUDGETS.bigSec).toBe(MAX_FILL_BUDGETS.trial)
        // La rampe reste réglable (banc : --budgets '{"bigSec":15}').
        expect(searchBudgetSec(1000, { ...MAX_FILL_BUDGETS, bigSec: 15 })).toBe(15)
        expect(searchBudgetSec(600, { ...MAX_FILL_BUDGETS, bigSec: 15 })).toBeGreaterThan(6)
    })
})

describe('renumérotation (piège 3b) : raw_holes, closedOuterById, poses et thin_items', () => {
    // C fixe à trou (id 0), A cochée (id 1), H cochée à trou (id 2).
    const sq = (x0, y0, s) => [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]
    function handPayload() {
        const item = (id, demand, data) => ({ id, demand, allowed_orientations: [0, 90, 180, 270], shape: { type: 'simple_polygon', data } })
        return {
            problem: 'bpp',
            instance: {
                name: 't',
                items: [item(0, 1, sq(0, 0, 100)), item(1, 1, box(50, 20)), item(2, 1, sq(0, 0, 60))],
                bins: [{ id: 0, cost: 1, stock: 1, shape: { type: 'polygon', data: { outer: box(1000, 1000) } } }],
            },
            meta: null,
            engineConfig: {
                time_budget_sec: 600, prng_seed: '12345', n_alternatives: 1, min_item_separation: 2, biases: ['left'],
                raw_holes: { 0: [sq(30, 30, 40)], 2: [sq(20, 20, 20)] },
            },
            parts: [
                { id: 0, coords: sq(0, 0, 100), holes: [sq(30, 30, 40)], count: 1 },
                { id: 1, coords: box(50, 20), holes: [], count: 1 },
                { id: 2, coords: sq(0, 0, 60), holes: [sq(20, 20, 20)], count: 1 },
            ],
            hasHoles: true,
            maxFill: {
                exact: false,
                nUb: 10,
                ceilingHit: false,
                fiches: [
                    { slug: 'a', proportion: 1, itemIds: [1], partIds: [1] },
                    { slug: 'h', proportion: 1, itemIds: [2], partIds: [2] },
                ],
                closedOuterById: { 0: sq(0, 0, 100), 1: box(50, 20), 2: sq(0, 0, 60) },
            },
        }
    }

    it('renumberSubRun : ids 0..n-1, raw_holes et contours re-clés, items retirés supprimés', () => {
        const payload = handPayload()
        const plan = maxFillPlan(payload)
        const demands = new Map([[1, 4], [2, 4]]) // recharge : fiches cochées seules
        const r = renumberSubRun(payload, demands)
        expect(r.items.map((i) => [i.id, i.demand])).toEqual([[0, 4], [1, 4]])
        expect(r.toResolved).toEqual([1, 2])
        expect(Object.keys(r.rawHoles)).toEqual(['1'])
        expect(r.rawHoles['1']).toEqual(payload.engineConfig.raw_holes[2])
        expect(Object.keys(r.closedOuterById).sort()).toEqual(['0', '1'])
        expect(r.closedOuterById['1']).toEqual(sq(0, 0, 60))
        expect(mapIdsBack([1, 0], r.toResolved)).toEqual([2, 1])
        // Demandes d'un essai : N x proportion, fixes à leur quantité.
        expect([...trialDemands(plan, 7)]).toEqual([[0, 1], [1, 7], [2, 7]])
    })

    it('composée avec meta.idMap du constructeur', () => {
        const payload = handPayload()
        payload.meta = { idMap: [5, 7, 9] }
        const r = renumberSubRun(payload, new Map([[0, 1], [2, 3]]))
        expect(r.toResolved).toEqual([0, 2])
        expect(r.toOriginal).toEqual([5, 9])
    })

    it('recharge dans un vrai parcours : raw_holes re-clés, thin_items ramenés aux ids du constructeur', async () => {
        const payload = handPayload()
        const kinds = (items) => items.map((it) => ({ 100: 'C', 50: 'A', 60: 'H' })[Math.max(...it.shape.data.map((p) => p[0]))])
        const calls = []
        const runPool = async (slug, p) => {
            const ks = kinds(p.instance.items)
            const idOf = Object.fromEntries(p.instance.items.map((it, i) => [ks[i], it.id]))
            const run = p.maxFillRun
            calls.push({ stage: run.stage, n: run.n, payload: p, ks })
            const counts = run.stage === 'step1' ? { C: 1, A: 5, H: 5 }
                : run.stage === 'trial' ? (run.n <= 6 ? { C: 1, A: run.n, H: run.n } : { C: 1, A: 6, H: 6 })
                : { A: 1 }
            const demand = p.instance.items.reduce((n, it) => n + it.demand, 0)
            const alt = altOf(fakePlaced(counts), idOf, { unplaced: Math.max(0, demand - Object.values(counts).reduce((a, b) => a + b, 0)) })
            return { ok: true, result: { problem: 'bpp', alternatives: [alt], ...(run.stage === 'topUp' ? { thin_items: [idOf.H] } : {}) } }
        }
        const out = await runMaxFill('job-h', payload, { runPool, now: () => 0 })
        expect(calls.map((c) => [c.stage, c.n])).toEqual([['step1', 10], ['trial', 7], ['trial', 6], ['topUp', null]])
        const top = calls.at(-1)
        expect(top.ks).toEqual(['A', 'H'])
        expect(top.payload.engineConfig.raw_holes).toEqual({ 1: payload.engineConfig.raw_holes[2] })
        expect(out.result.thin_items).toEqual([2])
        // Poses ramenées aux ids du constructeur : 1 A en plus (id 1).
        const counts = placedCounts(out.result.alternatives[0])
        expect(counts.get(1)).toBe(7)
        expect(counts.get(2)).toBe(6)
    })
})

describe('recharge : trous, tôles et contours', () => {
    const sq = (x0, y0, s) => [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]
    const pose = (id, x, y, rotation = 0) => ({ item_id: id, transformation: { rotation, translation: [x, y] } })
    function payloadWith(bins, extra = {}) {
        return {
            problem: 'bpp',
            instance: {
                items: [
                    { id: 0, demand: 1, allowed_orientations: [0], shape: { type: 'simple_polygon', data: sq(0, 0, 200) } },
                    { id: 1, demand: 1, allowed_orientations: [0], shape: { type: 'simple_polygon', data: sq(0, 0, 20) } },
                ],
                bins,
            },
            engineConfig: { min_item_separation: 2, biases: ['left'] },
            parts: [
                { id: 0, coords: sq(0, 0, 200), holes: [sq(50, 50, 100)], count: 1 },
                { id: 1, coords: sq(0, 0, 20), holes: [], count: 1 },
            ],
            maxFill: {
                exact: false, nUb: 5, fiches: [{ slug: 's', proportion: 1, itemIds: [1], partIds: [1] }],
                closedOuterById: { 0: sq(0, 0, 200), 1: sq(0, 0, 20) },
            },
            ...extra,
        }
    }

    it('une pièce posée dans le trou d\'une autre ne devient pas un trou', () => {
        const payload = payloadWith([{ id: 0, cost: 1, stock: 1, shape: { type: 'polygon', data: { outer: box(1000, 1000) } } }])
        const layout = { container_id: 0, placed_items: [pose(0, 100, 100), pose(1, 190, 190), pose(1, 600, 600)] }
        const rings = placedOutlines(payload, layout)
        expect(rings).toHaveLength(2)
        expect(rings[0][0]).toEqual([100, 100])
        expect(rings[1][0]).toEqual([600, 600])
        // Rotation 90° autour de l'origine de la forme, puis translation.
        const turned = placedOutlines(payload, { container_id: 0, placed_items: [pose(1, 500, 500, 90)] })[0]
        expect(turned.slice(0, 3).map((p) => p.map((v) => Math.round(v)))).toEqual([[500, 500], [500, 520], [480, 520]])
    })

    it('tôle importée : trous = zones de la tôle + contours posés ; entrées shapedSheets aux nouveaux ids ; tôles vides sans trou', () => {
        const zone = sq(800, 800, 50)
        const concave = [[0, 0], [1000, 0], [1000, 1000], [600, 1000], [600, 500], [400, 500], [400, 1000], [0, 1000], [0, 0]]
        const bins = [
            { id: 0, cost: 100, stock: 1, shape: { type: 'polygon', data: { outer: box(500, 500) } } },
            { id: 1, cost: 300, stock: 3, shape: { type: 'polygon', data: { outer: concave, inner: [zone] } } },
        ]
        const shapedSheets = [{ id: 1, usableAreaMm2: 897500, perimeterMm: 5200 }]
        const payload = payloadWith(bins, { shapedSheets })
        const plan = maxFillPlan(payload)
        // Tôles utilisées : rang 0 sur le format 1, rang 1 sur le format 0, rang 2 sur le format 1.
        const base = {
            bias: 'left',
            solution: {
                layouts: [
                    { container_id: 1, placed_items: [pose(1, 100, 100), pose(1, 200, 100)] },
                    { container_id: 0, placed_items: [pose(0, 10, 10)] },
                    { container_id: 1, placed_items: [pose(1, 700, 100)] },
                ],
            },
        }
        const tu = buildTopUp(payload, base, plan, plan.fiches)
        const nb = tu.payload.instance.bins
        expect(nb.map((b) => [b.id, b.stock])).toEqual([[0, 1], [1, 1], [2, 1], [3, 1]])
        expect(tu.binMap).toEqual([{ rank: 0, bin: 1 }, { rank: 1, bin: 0 }, { rank: 2, bin: 1 }, { rank: null, bin: 1 }])
        expect(nb[0].shape.data.inner).toHaveLength(3)
        expect(nb[0].shape.data.inner[0]).toEqual(zone)
        expect(nb[1].shape.data.inner).toHaveLength(1)
        expect(nb[3].shape.data.inner).toEqual([zone])
        expect(tu.payload.shapedSheets.map((s) => s.id)).toEqual([0, 2, 3])
        expect(tu.payload.shapedSheets[0]).toMatchObject({ usableAreaMm2: 897500, perimeterMm: 5200 })
        expect(tu.payload.engineConfig.finish_partial_sheet).toBe(false)
        // Envoi au moteur : la tôle concave passe en enveloppe + poches, en gardant zone et contours.
        const sent = engineInstanceOf(tu.payload)
        expect(sent.bins[0].shape.data.inner.length).toBeGreaterThan(3)
        expect(sent.bins[0].shape.data.inner.slice(0, 3)).toEqual(nb[0].shape.data.inner)
        // Fusion : les poses de la recharge vont sur leur rang de tôle, une tôle vide devient une tôle de plus.
        const top = {
            solution: {
                layouts: [
                    { container_id: 2, placed_items: [pose(1, 900, 100)] },
                    { container_id: 3, placed_items: [pose(1, 50, 50)] },
                    { container_id: 3, placed_items: [pose(1, 60, 60)] },
                ],
            },
        }
        const merged = mergeTopUp(base, top, tu.binMap)
        expect(merged.solution.layouts.map((l) => [l.container_id, l.placed_items.length])).toEqual([[1, 2], [0, 1], [1, 2], [1, 1], [1, 1]])
    })

    it('ramené aux lots complets : retire les pièces cochées en trop, garde les fixes, vide les tôles devenues vides', () => {
        const payload = payloadWith([{ id: 0, cost: 1, stock: 2, shape: { type: 'polygon', data: { outer: box(1000, 1000) } } }])
        const plan = maxFillPlan(payload)
        const alt = { solution: { layouts: [
            { container_id: 0, placed_items: [pose(0, 0, 0), pose(1, 300, 0), pose(1, 330, 0)] },
            { container_id: 0, placed_items: [pose(1, 0, 0)] },
        ] } }
        expect(lotsOf(placedCounts(alt), plan)).toBe(3)
        const t = trimToLots(alt, 1, plan)
        expect(t.solution.layouts).toHaveLength(1)
        expect(t.solution.layouts[0].placed_items.map((p) => p.item_id)).toEqual([0, 1])
        expect(isComplete(t, new Map([[0, 1], [1, 1]]))).toBe(true)
        expect(isComplete(alt, new Map([[0, 2], [1, 3]]))).toBe(false)
    })
})

describe('passe des trous : une pièce cochée n\'est jamais déplacée', () => {
    // Hôte 100 x 100 à trou Ø70, secteurs r = 28 : capacité 4 à l'espacement 2.
    const circle = (cx, cy, r, n = 64) => {
        const pts = Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)])
        pts.push([...pts[0]])
        return pts
    }
    const sector = (() => {
        const pts = [[2.83, 2.83]]
        for (let i = 0; i <= 8; i++) {
            const a = (5 * Math.PI) / 180 + ((80 * Math.PI) / 180) * (i / 8)
            pts.push([28 * Math.cos(a), 28 * Math.sin(a)])
        }
        pts.push([2.83, 2.83])
        return pts
    })()
    const host = { id: 0, coords: [[-50, -50], [-50, 50], [50, 50], [50, -50], [-50, -50]], holes: [circle(0, 0, 35)], count: 1 }
    const fixedFill = { id: 1, coords: sector, holes: [], count: 4, rotations: [0, 90, 180, 270] }
    const tickedFill = { id: 2, coords: sector, holes: [], count: 4, rotations: [0, 90, 180, 270] }
    const t = (id, rot, x, y) => ({ item_id: id, transformation: { rotation: rot, translation: [x, y] } })
    const layoutOf = (ids) => [{ placed_items: [t(0, 0, 0, 0), ...ids.map((id, i) => t(id, 0, 200 + i * 60, 800))] }]

    it('sans marque, une pièce libre va dans le trou (témoin)', () => {
        const layouts = layoutOf([2, 2, 2, 2])
        expect(applyHoleFill([host, fixedFill, tickedFill], layouts, 2)).toBeGreaterThan(0)
    })

    it('pièces cochées marquées : aucune ne bouge ; une pièce fixe peut toujours y aller', () => {
        const ticked = layoutOf([2, 2, 2, 2])
        const before = JSON.stringify(ticked)
        expect(applyHoleFill([host, fixedFill, tickedFill], ticked, 2, null, null, new Set(['2']))).toBe(0)
        expect(JSON.stringify(ticked)).toBe(before)
        const mixed = layoutOf([2, 1, 2, 1, 1, 1])
        const moved = applyHoleFill([host, fixedFill, tickedFill], mixed, 2, null, null, new Set(['2']))
        expect(moved).toBeGreaterThan(0)
        for (const pi of mixed[0].placed_items.filter((p) => p.item_id === 2)) {
            expect(pi.transformation.translation[1]).toBe(800)
        }
    })

    it('vue en direct (decorateLiveLayout) : le payload sous remplissage maximum garde les pièces cochées en place', () => {
        const payload = {
            parts: [host, fixedFill, tickedFill], hasHoles: true, fillHoles: true,
            engineConfig: { min_item_separation: 2 },
            maxFill: { fiches: [{ slug: 's', proportion: 1, itemIds: [2], partIds: [2] }] },
        }
        const items = [[0, 0, 0, 0, 0], ...[0, 1, 2, 3].map((i) => [2, 0, 0, 200 + i * 60, 800])]
        const out = decorateLiveLayout({ type: 'layout', items, sheets: [[1000, 1000]], isSpp: false }, payload)
        expect(out.items.filter((it) => it[0] === 2).every((it) => it[4] === 800)).toBe(true)
    })
})

// ---------------------------------------------------------------------------
describe('runLocalJobPrivate : aiguillage vers l\'orchestrateur', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localFilesStore')
        vi.doUnmock('../composables/geometryClient')
        vi.doUnmock('../composables/localPool')
    })

    async function runWith(params, files, poolAnswer) {
        const calls = []
        const poolCalls = []
        vi.stubGlobal('$fetch', vi.fn(async (url, opts) => {
            calls.push({ url, body: opts?.body })
            if (url.endsWith('/local-payload')) {
                return { mode: 'client-built', files, params, localConfig: { timeBudgetSec: 600, walks: 8, concurrency: 1 } }
            }
            return { ok: true }
        }))
        vi.doMock('../composables/localFilesStore', () => ({
            getLocalFile: async (slug) => ({
                slug, name: `${slug}.dxf`, dxfBytes: new Uint8Array([1]),
                parts: [{ coordinates: slug === 'a' ? box(200, 100) : ell, holes: [], handles: ['A'], color: null }],
            }),
        }))
        vi.doMock('../composables/geometryClient', () => ({
            geoOpenHoles: vi.fn(), geoPinwheelCapacity: vi.fn(), geoOffsetRing: vi.fn(),
        }))
        vi.doMock('../composables/localPool', async (orig) => {
            const real = await orig()
            return {
                ...real,
                runPool: async (slug, payload, opts) => {
                    poolCalls.push({ slug, payload, opts })
                    return poolAnswer(payload)
                },
            }
        })
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        const res = await runLocalJobPrivate('job-mfj', { projectSlug: 'p' })
        return { res, calls, poolCalls }
    }

    const params = { sheets: [{ width: 1000, height: 2000, count: 1 }], space: 2, maxFill: { exact: true }, directions: ['left'] }
    const files = [{ slug: 'a', count: 1, ratio: 1, rotations: [0, 90] }, { slug: 'b', count: 2, ratio: 2, rotations: [0, 90] }]

    it('payload.maxFill : sous-calculs à une recherche ; rien à poser : local-fail max_fill_none', async () => {
        const answer = (payload) => {
            const items = payload.instance.items
            const idOf = Object.fromEntries(items.map((it) => [kindOf(it), it.id]))
            return { ok: true, result: { problem: 'bpp', alternatives: [altOf(fakePlaced({ B: 4 }), idOf, { unplaced: 100 })] } }
        }
        const { res, calls, poolCalls } = await runWith(params, files, answer)
        expect(res).toMatchObject({ ok: false, error: 'max_fill_none' })
        expect(poolCalls.length).toBeGreaterThan(1)
        expect(poolCalls.every((c) => c.slug.startsWith('job-mfj-mf') && c.opts.walks === 1)).toBe(true)
        const fail = calls.find((c) => c.url.endsWith('/local-fail'))
        expect(fail.body.error).toBe('max_fill_none')
    })

    it('annulation : jamais de local-fail', async () => {
        const { res, calls } = await runWith(params, files, () => ({ ok: false, error: 'cancelled' }))
        expect(res).toEqual({ ok: false, error: 'cancelled' })
        expect(calls.some((c) => c.url.endsWith('/local-fail'))).toBe(false)
    })
})

describe('marque d\'annulation du pool', () => {
    afterEach(() => { vi.unstubAllGlobals() })

    it('cancelPool sans pool en vol garde une marque ; runPool refuse de démarrer sous ce job, rend cancelled tout de suite', async () => {
        vi.resetModules()
        const spawned = []
        vi.stubGlobal('Worker', class { constructor(url) { spawned.push(url) } postMessage() {} terminate() {} })
        const { cancelPool, isPoolCancelled, runPool } = await import('../composables/localPool')
        expect(cancelPool('job-mark')).toBe(false)
        expect(isPoolCancelled('job-mark')).toBe(true)
        expect(isPoolCancelled('job-mark-mf3')).toBe(true)
        expect(isPoolCancelled('job-mark-zone2')).toBe(true)
        expect(isPoolCancelled('job-other')).toBe(false)
        const payload = { problem: 'bpp', instance: { items: [{ id: 0, demand: 1 }], bins: [] }, engineConfig: { prng_seed: '1' } }
        await expect(runPool('job-mark-mf3', payload, { walks: 1, concurrency: 1 })).resolves.toEqual({ ok: false, error: 'cancelled' })
        await expect(runPool('job-mark', payload, { walks: 1, concurrency: 1 })).resolves.toEqual({ ok: false, error: 'cancelled' })
        expect(spawned).toHaveLength(0)
    })
})
