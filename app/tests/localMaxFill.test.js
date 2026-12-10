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
import { netInflatedArea } from '../utils/maxFillBound'
import * as BS from './helpers/blockShapes'
import {
    MAX_FILL_BUDGETS,
    assembleDirections,
    buildTopUp,
    expandBlocks,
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
    topUpLots,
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

describe('rattrapage d’une pièce fixe dans le remplissage de disques', () => {
    const outer = Array.from({ length: 96 }, (_, i) => {
        const angle = 2 * Math.PI * i / 96
        return [20 * Math.cos(angle), 20 * Math.sin(angle)]
    })
    const payload = {
        instance: {
            bins: [{ id: 0, stock: 1, shape: { type: 'polygon', data: { outer } } }],
            items: [0, 1, 2].map(id => ({ id, demand: 1, allowed_orientations: [0, 90, 180, 270] })),
        },
        engineConfig: { biases: ['left'], min_item_separation: 0.1 },
        maxFill: {
            nUb: 3,
            fiches: [{ slug: 'disk', itemIds: [0], proportion: 1 }],
            circles: [9.5, 2, 1.5].map((r, id) => ({ id, r, x: 0, y: 0, rotation: 0 })),
        },
    }
    const result = (positions, unplaced) => ({ ok: true, result: { alternatives: [{
        cost_detail: { unplaced },
        solution: { layouts: [{ container_id: 0, placed_items: positions.map(([item_id, x, y]) => ({
            item_id, transformation: { rotation: 0, translation: [x, y] },
        })) }] },
    }] } })
    const ordinary = result([[0, 0, 0], [1, 0, 12], [2, 0, -12]], 2)
    const partial = result([[0, -10, 0], [0, 10, 0], [1, 0, 12]], 2)
    const opts = { now: () => 0, budgets: { ...MAX_FILL_BUDGETS, step1SingleAttempts: 1 } }

    it.each(['trial', 'fixedRepairProbe'])('améliore le résultat complet à partir de %s', async (source) => {
        const runPool = vi.fn(async (_slug, sub) => sub.maxFillRun.stage === source ? partial : ordinary)
        const out = await runMaxFill('round-repair', payload, { ...opts, runPool })
        const [alt] = out.result.alternatives
        expect(placedCounts(alt)).toEqual(new Map([[0, 2], [1, 1], [2, 1]]))
        expect(alt.cost_detail.unplaced).toBe(0)
        expect(alt.maxFill).toMatchObject({ lots: 2, nStar: 2, topUp: { status: 'none' } })
        expect(alt.maxFill.search.at(-1)).toEqual({ stage: 'fixedRepair', lots: 2, added: 1 })
        const probes = runPool.mock.calls.map(([, sub]) => sub).filter(sub => sub.maxFillRun.stage === 'fixedRepairProbe')
        expect(probes.map(sub => sub.instance.items.map(it => [it.id, it.demand, it.allowed_orientations]))).toEqual(
            source === 'trial' ? [] : [[[0, 3, [0]], [1, 1, [0]]]],
        )
        expect(runPool.mock.calls[0][1].instance.items[0].allowed_orientations).toEqual([0, 90, 180, 270])
    })

    it('livre la base ordinaire si les sondes ne réussissent pas et propage leur annulation', async () => {
        const noImprovement = await runMaxFill('round-no-repair', payload, { ...opts, runPool: async () => ordinary })
        expect(placedCounts(noImprovement.result.alternatives[0])).toEqual(new Map([[0, 1], [1, 1], [2, 1]]))
        expect(noImprovement.result.alternatives[0].maxFill).toMatchObject({ lots: 1, nStar: 1 })

        let cancelled = false
        const runPool = vi.fn(async (_slug, sub) => {
            if (sub.maxFillRun.stage !== 'fixedRepairProbe') return ordinary
            cancelled = true
            return partial
        })
        const aborted = await runMaxFill('round-cancel-repair', payload, { ...opts, runPool, isCancelled: () => cancelled })
        expect(aborted).toEqual({ ok: false, error: 'cancelled' })
        expect(runPool.mock.calls.at(-1)[1].maxFillRun.stage).toBe('fixedRepairProbe')
    })

    it('livre le sens réparé en premier et conserve l’autre proposition', async () => {
        const runPool = async (_slug, sub) => sub.maxFillRun.bias === 'bottom' && sub.maxFillRun.stage === 'trial' ? partial : ordinary
        const mixed = { ...payload, engineConfig: { ...payload.engineConfig, biases: ['left', 'bottom'] } }
        const frames = []
        const out = await runMaxFill('round-order', mixed, { ...opts, runPool, onLive: event => frames.push(event) })
        expect(out.result.alternatives.map(a => [a.bias, a.maxFill.lots, Boolean(a.maxFill.fixedRepair)]))
            .toEqual([['bottom', 2, true], ['left', 1, false]])
        expect(frames.filter(e => e.stage === 'final').at(-1)).toMatchObject({ bias: 'bottom', lots: 2 })
    })

    it('conserve l’implantation ordinaire lorsque sa recharge atteint déjà le même nombre de lots', async () => {
        const withRoom = result([[0, -10, 0], [1, 0, 12], [2, 0, -12]], 2)
        const runPool = async (_slug, sub) => sub.maxFillRun.stage === 'step1' ? withRoom : partial
        const out = await runMaxFill('round-tie', payload, { ...opts, runPool })
        const [alt] = out.result.alternatives
        expect(alt.maxFill).toMatchObject({ lots: 2, nStar: 1, topUp: { status: 'done', added: 1 } })
        expect(alt.maxFill.fixedRepair).toBeUndefined()
    })
})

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

describe('priorité de la recharge', () => {
    it('écarte les surplus de rang inférieur avant le premier essai, puis conserve le meilleur vecteur de rangs', async () => {
        const payload = await s1Payload({ files: [A({ maxFillPriority: 1 }), B(), C()] })
        payload.maxFill.nUb = 2
        let before, tries = 0
        const response = (layouts, idOf, bias, unplaced = 0) => ({
            ok: true, result: { alternatives: [altOf(layouts, idOf, { bias, unplaced })] },
        })
        const engine = fakeEngine({ answer: {
            step1: ({ idOf, bias }) => response(fakePlaced({ A: 1, B: 4, C: 3 }), idOf, bias, 1),
            trial: ({ idOf, bias }) => response(fakePlaced({ A: 1, B: 2, C: 3 }), idOf, bias, 1),
            topUp: ({ kinds, idOf, bias, payload: sub }) => {
                if (!tries++) before = sub.instance.bins[0].shape.data.inner.length
                return response(fakePlaced({ [kinds[0]]: tries === 1 ? 1 : 0 }), idOf, bias)
            },
        } })
        const result = await runMaxFill('rangs', payload, { runPool: engine.runPool, now: () => 0 })
        expect(before).toBe(6) // 1 A, 2 B, 3 fixes ; les deux B en surplus ont libéré la place.
        expect(byKind(result.result.alternatives[0])).toEqual({ A: 2, B: 2, C: 3 })
    })

    it('épuise la première fiche avant la seconde et conserve la quantité fixe', async () => {
        const payload = await s1Payload({ files: [A({ maxFillPriority: 2 }), B({ maxFillPriority: 1 }), C()] })
        const seen = []
        const engine = fakeEngine({ answer: {
            topUp: ({ kinds, idOf, bias }) => {
                expect(kinds).toHaveLength(1)
                const kind = kinds[0]
                const add = !seen.includes(kind)
                seen.push(kind)
                return { ok: true, result: { alternatives: [altOf(fakePlaced({ [kind]: add ? 1 : 0 }), idOf, { bias })] } }
            },
        } })
        const result = await runMaxFill('ordered', payload, { runPool: engine.runPool, now: () => 0 })
        expect(result.ok).toBe(true)
        expect(seen).toEqual(['B', 'B', 'A', 'A'])
        expect(placedCounts(result.result.alternatives[0]).get(2)).toBe(3)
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
    it('ne publie pas une seconde copie orientée Y du seul repli réussi en X', async () => {
        const payload = await s1Payload({ directions: ['left', 'bottom'] })
        const partial = (idOf, bias) => altOf(keepFirst(FIX.runs.trial60.layouts, { A: 0, B: 0, C: 2 }), idOf, { bias, unplaced: 1 })
        const engine = fakeEngine({ answer: {
            step1: ({ idOf, bias }) => ({ ok: true, result: { alternatives: [partial(idOf, bias)] } }),
            zero: ({ idOf }) => ({ ok: true, result: { alternatives: [partial(idOf, 'left')] } }),
        } })
        const out = await runMaxFill('one-zero-direction', payload, { runPool: engine.runPool, now: () => 0 })
        expect(out.ok).toBe(true)
        expect(out.result.alternatives.map(a => a.bias)).toEqual(['left'])
    })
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

// ---------------------------------------------------------------------------
// Les trous remplis par blocs, lot 2 : l'orchestrateur déplie chaque hôte fermé
// en hôte + pièces de son gabarit, juste après chaque sous-calcul. Formes de
// synthèse : carré 100 x 100 centré à trou r 35 (H), éventail de 90 degrés de
// rayon 28 (F, boîte 40 x 28), carré de 50 trop grand pour le trou (Q).
// ---------------------------------------------------------------------------
describe('blocs (lot 2) : l\'orchestrateur déplie les hôtes fermés', () => {
    const { fan, holedSquare, square, openHoles, S1000 } = BS
    const OWNER = (pf = 5) => [holedSquare('h', 1, { ratio: 1 }), fan('f', pf, { ratio: pf })]
    const FIXED_HOST = () => [holedSquare('h', 3), fan('f', 5, { ratio: 5 }), square('q', 1, 50, { ratio: 1 })]
    const HF = { 0: 'H', 1: 'F', 2: 'Q' }

    async function blockPayload(files, { exact = false, nUb = null, stock = 1 } = {}) {
        const { payload } = await buildLocalPayload({
            files,
            params: { sheets: S1000.map((s) => ({ ...s, count: stock })), space: 2, maxFill: { exact }, directions: ['left'] },
            profile: { timeBudgetSec: 600 },
        }, { openHoles })
        if (nUb != null) payload.maxFill.nUb = nUb
        return payload
    }

    const KINDS = { '100x100': 'H', '40x28': 'F', '220x100': 'H2', '50x50': 'Q' }
    function blockKind(item) {
        const pts = item.shape.data
        const xs = pts.map((p) => p[0])
        const ys = pts.map((p) => p[1])
        const key = `${Math.round(Math.max(...xs) - Math.min(...xs))}x${Math.round(Math.max(...ys) - Math.min(...ys))}`
        return KINDS[key] || key
    }

    /** Faux `runPool` des blocs : `answer(call)` rend la réponse ; un appel connaît ses formes et leurs ids. */
    function blockEngine(answer) {
        const calls = []
        async function runPool(slug, payload, opts = {}) {
            const items = payload.instance.items
            const kinds = items.map(blockKind)
            const idOf = Object.fromEntries(items.map((it, i) => [kinds[i], it.id]))
            const demand = Object.fromEntries(items.map((it, i) => [kinds[i], it.demand]))
            const run = payload.maxFillRun || {}
            const call = { slug, payload, opts, stage: run.stage, n: run.n ?? null, demand, kinds, idOf }
            calls.push(call)
            await Promise.resolve()
            return answer(call)
        }
        return { runPool, calls }
    }

    /** Réponse du moteur : poses [forme, rot, x, y] (une tôle) ou tôles { container_id, placed }. */
    const reply = (poses, idOf, { unplaced = 0, bias = 'left' } = {}) => {
        const layouts = poses.length && poses[0].placed ? poses : [{ container_id: 0, placed: poses }]
        return { ok: true, result: { problem: 'bpp', alternatives: [altOf(layouts, idOf, { bias, unplaced })] } }
    }
    /** n poses de la forme `k`, rangées 8 par ligne au pas de 110 mm à partir de `y0`. */
    const grid = (k, n, y0 = 60) => Array.from({ length: n }, (_, i) => [k, 0, 60 + (i % 8) * 110, y0 + Math.floor(i / 8) * 110])
    const P = (id, x, y, rotation = 0) => ({ item_id: id, transformation: { rotation, translation: [x, y] } })
    const space = (payload) => payload.engineConfig.min_item_separation
    const areaOf = (payload, id) => netInflatedArea(payload.maxFill.closedOuterById[String(id)], [], space(payload))
    const usableOf = (payload) => payload.instance.bins.reduce((n, b) => {
        const xs = b.shape.data.outer.map((p) => p[0])
        const ys = b.shape.data.outer.map((p) => p[1])
        return n + (Math.max(...xs) - Math.min(...xs) - space(payload)) * (Math.max(...ys) - Math.min(...ys) - space(payload)) * b.stock
    }, 0)
    const allPlaced = (alt) => alt.solution.layouts.flatMap((l) => l.placed_items)

    describe('maxFillPlan et demandes d\'un essai', () => {
        it('maxFillPlan : blocs lus, plafond en pièces livrées (1 pour 1, gabarit de 4 : 2 000 lots)', async () => {
            const plan = maxFillPlan(await blockPayload(OWNER(1)))
            expect(plan.blocks).toHaveLength(1)
            const b = plan.blockOf.get(0)
            expect(b.hostId).toBe(0)
            expect(b.fills).toHaveLength(4)
            expect(b.fills.every((f) => f.itemId === 1)).toBe(true)
            expect(b.fills.map((f) => f.rot).sort((x, y) => x - y)).toEqual([0, 90, 180, 270])
            expect(plan.maxLots).toBe(2000)
            // Proportion exacte : jamais plus que la demande, la somme des proportions (gabarit d'une pièce).
            const exact = maxFillPlan(await blockPayload(OWNER(1), { exact: true }))
            expect(exact.blockOf.get(0).fills).toHaveLength(1)
            expect(exact.maxLots).toBe(5000)
        })

        it('trialDemands, cas du propriétaire : N = 10, 10 hôtes et 10 éventails dehors, dans les deux modes', async () => {
            for (const exact of [false, true]) {
                const plan = maxFillPlan(await blockPayload(OWNER(), { exact }))
                expect(plan.blockOf.get(0).fills).toHaveLength(4)
                expect([...trialDemands(plan, 10)]).toEqual([[0, 10], [1, 10]])
            }
        })

        it('proportion 1 pour 2 : aucun éventail dehors (gabarit de 4 hors exact, de 2 en exact)', async () => {
            for (const [exact, k] of [[false, 4], [true, 2]]) {
                const plan = maxFillPlan(await blockPayload(OWNER(2), { exact }))
                expect(plan.blockOf.get(0).fills).toHaveLength(k)
                expect([...trialDemands(plan, 10)]).toEqual([[0, 10], [1, 0]])
            }
        })

        it('hôte fixe F = 3, gabarit de 4, éventail coché à 5 : 13 éventails dehors à N = 5, aucun à N = 2', async () => {
            // Q (50 x 50, coché à 1) ne tient pas dans le trou ; deux fiches cochées gardent la proportion 5.
            const plan = maxFillPlan(await blockPayload(FIXED_HOST()))
            expect(plan.blockOf.get(0).fills).toHaveLength(4)
            expect([...trialDemands(plan, 5)]).toEqual([[0, 3], [1, 13], [2, 5]])
            expect([...trialDemands(plan, 2)]).toEqual([[0, 3], [1, 0], [2, 2]])
            // Pièces livrées : 3 hôtes x 4 pièces de trou s'ajoutent à la part fixe.
            expect(plan.maxLots).toBe(Math.floor((10000 - 3 - 12) / 6))
        })

        it('holesLive : vrai quand tous les trous sont remplis par des gabarits, faux sinon', async () => {
            expect(maxFillPlan(await blockPayload(OWNER())).holesLive).toBe(true)
            expect(maxFillPlan(await blockPayload(FIXED_HOST())).holesLive).toBe(true)
            // Sans bloc : l'hôte reste ouvert au moteur.
            expect(maxFillPlan(await blockPayload([holedSquare('h', 1, { ratio: 1 }), fan('f', 4)])).holesLive).toBe(false)
            // Un second type d'hôte servi par les paquets (h1 + g fixes) : ses trous se remplissent à la fin.
            const mixed = await blockPayload([holedSquare('h1', 1), square('g', 1, 30), holedSquare('h2', 1, { ratio: 1 }), fan('f', 5, { ratio: 5 })])
            expect(mixed.maxFill.blocks).toHaveLength(1)
            expect(maxFillPlan(mixed).holesLive).toBe(false)
        })

        it('témoin, sans bloc (hôte coché, éventail fixe) : demandes, plafond et recharge d\'aujourd\'hui', async () => {
            const payload = await blockPayload([holedSquare('h', 1, { ratio: 1 }), fan('f', 4)])
            const plan = maxFillPlan(payload)
            expect(payload.maxFill.blocks).toBeUndefined()
            expect([...trialDemands(plan, 7)]).toEqual([[0, 7], [1, 4]])
            expect(plan.maxLots).toBe(10000 - 4)
            // La recharge compte toute pièce posée, même celle que le moteur a logée dans un trou ouvert.
            const base = { solution: { layouts: [{ container_id: 0, placed_items: [P(0, 500, 500), P(1, 500, 500), P(1, 100, 900)] }] } }
            const expected = Math.max(2, Math.ceil((usableOf(payload) - areaOf(payload, 0) - 2 * areaOf(payload, 1)) / areaOf(payload, 0)) + 2)
            expect(topUpLots(payload, plan, base, plan.fiches)).toBe(expected)
            const tu = buildTopUp(payload, base, plan, plan.fiches)
            expect([...tu.demands]).toEqual([[0, expected]])
        })
    })

    describe('dépliage', () => {
        it('expandBlocks : hôte fermé posé à (90°, (500 ; 300)) : l\'hôte, puis ses 4 éventails à (90 + r) mod 360, R(90°)·(lx, ly) + t', async () => {
            const plan = maxFillPlan(await blockPayload(OWNER()))
            const raw = {
                seed: '7', bias: 'left', cost_detail: { unplaced: 0 },
                solution: { layouts: [{ container_id: 0, placed_items: [P(0, 500, 300, 90)] }] },
            }
            const out = expandBlocks(raw, plan)
            const placed = out.solution.layouts[0].placed_items
            expect(placed.map((p) => p.item_id)).toEqual([0, 1, 1, 1, 1])
            plan.blockOf.get(0).fills.forEach((f, i) => {
                const p = placed[i + 1]
                expect(p.transformation.rotation).toBe((90 + f.rot) % 360)
                expect(p.transformation.translation[0]).toBeCloseTo(500 - f.ly, 9)
                expect(p.transformation.translation[1]).toBeCloseTo(300 + f.lx, 9)
                expect(p._block).toEqual({ host: 0, role: 'fill' })
            })
            expect(new Set(placed.slice(1).map((p) => p.transformation.rotation))).toEqual(new Set([0, 90, 180, 270]))
            expect(out).toMatchObject({ seed: '7', bias: 'left', cost_detail: { unplaced: 0 } })
            // L'alternative brute reste intacte.
            expect(raw.solution.layouts[0].placed_items).toHaveLength(1)
        })

        it('deux trous (lx = ±55), plusieurs tôles : chaque pièce dans la tôle de son hôte, juste après lui', async () => {
            const two = BS.file('h2', 1, BS.centered(220, 100), { ratio: 1 }, [BS.circle(-55, 0, 35), BS.circle(55, 0, 35)])
            const plan = maxFillPlan(await blockPayload([two, fan('f', 8, { ratio: 8 })]))
            const fills = plan.blockOf.get(0).fills
            expect(fills).toHaveLength(8)
            expect(new Set(fills.map((f) => Math.sign(Math.round(f.lx))))).toEqual(new Set([-1, 1]))
            const raw = { solution: { layouts: [
                { container_id: 0, placed_items: [P(1, 900, 900)] },
                { container_id: 0, placed_items: [P(1, 50, 50), P(0, 400, 200, 270)] },
            ] } }
            const out = expandBlocks(raw, plan)
            expect(out.solution.layouts[0].placed_items).toHaveLength(1)
            const second = out.solution.layouts[1].placed_items
            expect(second.map((p) => p.item_id)).toEqual([1, 0, ...fills.map(() => 1)])
            fills.forEach((f, i) => {
                const p = second[i + 2]
                // R(270°) : (x, y) -> (y, -x).
                expect(p.transformation.rotation).toBe((270 + f.rot) % 360)
                expect(p.transformation.translation[0]).toBeCloseTo(400 + f.ly, 9)
                expect(p.transformation.translation[1]).toBeCloseTo(200 - f.lx, 9)
                expect(p._block).toEqual({ host: 1, role: 'fill' })
            })
        })

        it('runSub : un essai est jugé sur les poses brutes (pièces du dehors absentes ou hôte manquant : raté)', async () => {
            const payload = await blockPayload(OWNER(), { nUb: 10, stock: 2 })
            const engine = blockEngine((c) => {
                if (c.stage === 'topUp') return reply([], c.idOf)
                const n = c.n
                // Le faux moteur ne dit rien des pièces manquantes (unplaced 0) : seuls les comptes jugent.
                if (n <= 11) return reply([...grid('H', n), ...grid('F', n, 1200)], c.idOf)
                if (n === 12) return reply([...grid('H', n - 1), ...grid('F', 16, 1200)], c.idOf)
                return reply(grid('H', n), c.idOf)
            })
            const out = await runMaxFill('job-raw', payload, { runPool: engine.runPool, now: () => 0 })
            expect(engine.calls[0].demand).toEqual({ H: 10, F: 10 })
            const trials = out.result.alternatives[0].maxFill.search.filter((s) => s.stage === 'trial').map((s) => [s.n, s.complete])
            // 13 : 13 hôtes et aucun éventail dehors, alors que les 52 éventails dépliés couvriraient la demande.
            expect(trials).toEqual([[13, false], [11, true], [12, false]])
            expect(out.result.alternatives[0].maxFill.lots).toBe(11)
            expect(byKind(out.result.alternatives[0], HF)).toEqual({ H: 11, F: 55 })
        })

        it('image de l\'étape 1 : ids du constructeur et 4 éventails par hôte (1 pour 2, éventail retiré, ids décalés)', async () => {
            const payload = await blockPayload([fan('f', 2, { ratio: 2 }), holedSquare('h', 1, { ratio: 1 })], { nUb: 2, stock: 2 })
            const plan = maxFillPlan(payload)
            expect(plan.blockOf.get(1).fills.every((f) => f.itemId === 0)).toBe(true)
            const engine = blockEngine((c) => {
                if (c.stage === 'step1') {
                    // L'éventail est à 0 : seul l'hôte reste, renuméroté 0.
                    expect(c.kinds).toEqual(['H'])
                    c.opts.onLive({ type: 'layout', bias: 'left', feasible: true, items: [[0, 0, 90, 500, 300], [0, 1, 0, 200, 200]] })
                    return reply([{ container_id: 0, placed: [['H', 90, 500, 300]] }, { container_id: 0, placed: [['H', 0, 200, 200]] }], c.idOf)
                }
                if (c.stage === 'trial') return reply(grid('H', 2), c.idOf, { unplaced: 1 })
                return reply([], c.idOf)
            })
            const live = []
            await runMaxFill('job-live', payload, { runPool: engine.runPool, now: () => 0, onLive: (e) => live.push(e) })
            const frame = live.find((e) => e.type === 'layout' && e.stage !== 'final')
            expect(frame.worker).toBe(0)
            expect(frame.items.filter((it) => it[0] === 1).map((it) => it.slice(1))).toEqual([[0, 90, 500, 300], [1, 0, 200, 200]])
            for (const rank of [0, 1]) {
                const fans = frame.items.filter((it) => it[0] === 0 && it[1] === rank)
                expect(fans).toHaveLength(4)
                const h = rank === 0 ? 90 : 0
                expect(new Set(fans.map((it) => it[2]))).toEqual(new Set(plan.blockOf.get(1).fills.map((f) => (h + f.rot) % 360)))
            }
            // Ordre : chaque hôte suivi de ses pièces de trou.
            expect(frame.items.map((it) => it[0])).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0])
            expect(frame.holesLive).toBe(true)
            // La ligne de progression dit que les images montrent déjà les trous remplis.
            const prog = live.filter((e) => e.type === 'progress' && e.stage === 'maxfill')
            expect(prog.length).toBeGreaterThan(0)
            expect(prog.every((e) => e.holesLive === true)).toBe(true)
        })
    })

    describe('trimToLots avec blocs', () => {
        it('170 hôtes, 168 éventails libres, 169 lots : un hôte retiré avec 3 de ses éventails, le 4e reste', async () => {
            const plan = maxFillPlan(await blockPayload(OWNER()))
            const hosts = (n, y) => Array.from({ length: n }, (_, i) => P(0, 60 + (i % 8) * 110, y + Math.floor(i / 8) * 110))
            const fans = (n) => Array.from({ length: n }, (_, i) => P(1, 30 + (i % 30) * 30, 1900))
            const raw = { cost_detail: { unplaced: 3 }, solution: { layouts: [
                { container_id: 0, placed_items: [...hosts(100, 60), ...fans(100)] },
                { container_id: 0, placed_items: [...hosts(69, 60), P(0, 9000, 9000), ...fans(68)] },
            ] } }
            const alt = expandBlocks(raw, plan)
            expect(lotsOf(placedCounts(alt), plan)).toBe(169)
            const t = trimToLots(alt, 169, plan)
            const c = placedCounts(t)
            expect([c.get(0), c.get(1)]).toEqual([169, 845])
            // Pièces posées dans le carré de l'hôte en (9000 ; 9000) (celles du gabarit en moulinet autour de son centre).
            const near = allPlaced(t).filter((p) => Math.abs(p.transformation.translation[0] - 9000) < 50)
            expect(near.map((p) => p.item_id)).toEqual([1])
            expect(near[0]._block.host).toBeNull()
            // Les autres pièces de trou désignent toujours leur hôte, dans leur tôle.
            for (const l of t.solution.layouts) {
                for (const p of l.placed_items) {
                    if (p._block && p._block.host != null) expect(l.placed_items[p._block.host].item_id).toBe(0)
                }
            }
            expect(t.cost_detail.unplaced).toBe(0)
        })

        it('ordre : hôtes en trop avec leurs pièces en trop, puis pièces libres ; la tôle vidée est retirée', async () => {
            const plan = maxFillPlan(await blockPayload(OWNER()))
            const loose = (n) => Array.from({ length: n }, (_, j) => P(1, 100 + 50 * j, 600))
            const raw = { solution: { layouts: [
                { container_id: 0, placed_items: [P(0, 100, 100), P(0, 210, 100), P(0, 320, 100), ...loose(4)] },
                { container_id: 0, placed_items: [P(0, 100, 100), ...loose(2)] },
            ] } }
            const alt = expandBlocks(raw, plan)
            expect(lotsOf(placedCounts(alt), plan)).toBe(4)
            const t = trimToLots(alt, 2, plan)
            expect(t.layout_count).toBe(1)
            expect(t.solution.layouts).toHaveLength(1)
            const placed = t.solution.layouts[0].placed_items
            expect(placed.map((p) => p.item_id)).toEqual([0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1])
            // Les deux pièces libres gardées sont les premières.
            expect(placed.slice(-2).map((p) => p.transformation.translation[0])).toEqual([100, 150])
            expect(placed.slice(-2).every((p) => !p._block)).toBe(true)
        })

        it('ordre : les pièces libres partent avant les pièces de trou (le trou reste en partie vide)', async () => {
            const plan = maxFillPlan(await blockPayload(OWNER(3)))
            expect(plan.blockOf.get(0).fills).toHaveLength(4)
            const raw = { solution: { layouts: [
                { container_id: 0, placed_items: [P(0, 100, 100), P(1, 500, 500)] },
                { container_id: 0, placed_items: [P(0, 100, 100), P(1, 500, 500)] },
            ] } }
            const alt = expandBlocks(raw, plan)
            expect(lotsOf(placedCounts(alt), plan)).toBe(2)
            const t = trimToLots(alt, 2, plan)
            expect(t.solution.layouts.map((l) => l.placed_items.map((p) => p.item_id))).toEqual([[0, 1, 1, 1, 1], [0, 1, 1]])
            expect(allPlaced(t).every((p) => p.item_id === 0 || p._block)).toBe(true)
            const c = placedCounts(t)
            expect([c.get(0), c.get(1)]).toEqual([2, 6])
        })
    })

    describe('recharge avec blocs', () => {
        it('hôte encore posable, 1 pour 2 : l\'hôte à L lots, les éventails à ⌈aire libre / aire⌉ + 2, trous non déduits', async () => {
            const payload = await blockPayload(OWNER(2))
            const plan = maxFillPlan(payload)
            const raw = { solution: { layouts: [{ container_id: 0, placed_items: [
                ...Array.from({ length: 10 }, (_, i) => P(0, 60 + (i % 8) * 110, 60 + Math.floor(i / 8) * 110)),
                P(1, 100, 1500), P(1, 150, 1500), P(1, 200, 1500),
            ] }] } }
            const base = expandBlocks(raw, plan)
            const free = usableOf(payload) - 10 * areaOf(payload, 0) - 3 * areaOf(payload, 1)
            const L = Math.max(2, Math.ceil(free / (areaOf(payload, 0) + 2 * areaOf(payload, 1))) + 2)
            // Les 40 éventails des trous ne comptent pas dans l'aire posée.
            expect(topUpLots(payload, plan, base, plan.fiches)).toBe(L)
            expect(topUpLots(payload, plan, raw, plan.fiches)).toBe(L)
            const tu = buildTopUp(payload, base, plan, plan.fiches)
            expect(tu.demands.get(0)).toBe(L)
            expect(tu.demands.get(1)).toBe(Math.ceil(free / areaOf(payload, 1)) + 2)
            expect(tu.demands.get(1)).toBeGreaterThan(2 * L)
            // L'hôte part fermé, sans trou pour le moteur ; les poses posées deviennent des trous de la tôle (pas les nichées).
            expect(tu.payload.instance.items[0].shape.data).toHaveLength(5)
            expect(tu.payload.engineConfig.raw_holes).toBeUndefined()
            expect(tu.payload.instance.bins[0].shape.data.inner).toHaveLength(13)
        })

        it('place sous le plafond de 10 000 : un hôte fermé y compte 5 (1 + ses 4 pièces de trou), ses pièces ensuite', async () => {
            const payload = await blockPayload(OWNER(2))
            payload.instance.bins[0].stock = 100
            const plan = maxFillPlan(payload)
            const total = 10000 - 12
            const layouts = Array.from({ length: 10 }, (_, r) => ({
                container_id: 0,
                placed_items: Array.from({ length: Math.ceil(total / 10) - (r < 2 ? 1 : 0) }, (_, i) => P(1, 30 + (i % 30) * 30, 30 + Math.floor(i / 30) * 40)),
            }))
            const base = { solution: { layouts } }
            expect(allPlaced(base)).toHaveLength(total)
            const tu = buildTopUp(payload, base, plan, plan.fiches)
            // 12 places : 2 lots x 5 pièces livrées, puis 2 éventails libres.
            expect([...tu.demands]).toEqual([[0, 2], [1, 2]])
        })

        it('item_unplaceable:<hôte> retire la fiche de l\'hôte ; la relance demande les éventails libres', async () => {
            const payload = await blockPayload(OWNER(2), { nUb: 4, stock: 2 })
            const engine = blockEngine((c) => {
                if (c.stage === 'step1') return reply(grid('H', 4), c.idOf)
                if (c.stage === 'trial') return reply(grid('H', 4), c.idOf, { unplaced: 1 })
                if (c.kinds.includes('H')) return { ok: false, error: `item_unplaceable:${c.idOf.H}: item ${c.idOf.H} does not fit in any empty sheet` }
                return reply([['F', 0, 100, 1500], ['F', 0, 150, 1500]], c.idOf)
            })
            const out = await runMaxFill('job-tu', payload, { runPool: engine.runPool, now: () => 0 })
            const [first, second] = engine.calls.filter((c) => c.stage === 'topUp')
            const freeFans = Math.ceil((usableOf(payload) - 4 * areaOf(payload, 0)) / areaOf(payload, 1)) + 2
            expect(first.kinds).toEqual(['H', 'F'])
            expect(first.demand.F).toBe(freeFans)
            expect(first.demand.H).toBeGreaterThan(0)
            expect(second.kinds).toEqual(['F'])
            expect(second.demand.F).toBe(freeFans)
            const alt = out.result.alternatives[0]
            expect(alt.maxFill.topUp).toEqual({ status: 'done', added: 2, dropped: ['h'] })
            expect(byKind(alt, HF)).toEqual({ H: 4, F: 18 })
        })
    })

    describe('résultat de runMaxFill', () => {
        it('rangées certifiées : lots exacts après translation et inversion des fiches, image avec les trous dépliés', async () => {
            const files = OWNER().reverse()
            for (const f of files) for (const part of f.parts) {
                part.coordinates = BS.moved(part.coordinates, 430, -710)
                part.holes = part.holes.map((h) => BS.moved(h, 430, -710))
            }
            const payload = await blockPayload(files, { exact: true })
            const pool = vi.fn()
            const live = []
            const out = await runMaxFill('rows', payload, { runPool: pool, onLive: (e) => live.push(e) })
            expect(pool).not.toHaveBeenCalled()
            const alt = out.result.alternatives[0]
            expect(alt.maxFill.search).toContainEqual({ stage: 'blockRows', lots: 171, placed: 1026, certified: true })
            expect(byKind(alt, { 0: 'F', 1: 'H' })).toEqual({ H: 171, F: 855 })
            expect(allPlaced(alt).every((p) => !p._block)).toBe(true)
            const frame = live.find((e) => e.stage === 'final')
            expect(frame).toMatchObject({ holesLive: true, lots: 171, feasible: true })
            expect(frame.items).toHaveLength(1026)
        })

        it('rangées avec surplus : un calcul général moins rempli et sa recharge vide gardent les pièces des bandes', async () => {
            const payload = await blockPayload(OWNER())
            const engine = blockEngine((c) => reply([], c.idOf))
            const out = await runMaxFill('rows-extra', payload, { runPool: engine.runPool })
            const alt = out.result.alternatives[0]
            expect(engine.calls.map((c) => c.stage)).toEqual(['step1', 'topUp'])
            expect(alt.maxFill.lots).toBe(171)
            expect(byKind(alt, HF).F).toBeGreaterThanOrEqual(868)
        })

        it('annulation après la première image de rangées : aucun résultat ni sous-calcul', async () => {
            let cancelled = false
            const pool = vi.fn()
            const out = await runMaxFill('rows-cancel', await blockPayload(OWNER()), {
                runPool: pool,
                onLive: (e) => { if (e.stage === 'final') cancelled = true },
                isCancelled: () => cancelled,
            })
            expect(out).toEqual({ ok: false, error: 'cancelled' })
            expect(pool).not.toHaveBeenCalled()
        })

        it('un refus du solveur ne perd les rangées faisables d’aucun sens, même sans borne atteinte', async () => {
            const host = BS.file('h', 1, BS.centered(120, 100), { ratio: 1 }, [BS.circle(0, 0, 35)])
            const payload = await blockPayload([host, fan('f', 5, { ratio: 5 })], { exact: true })
            payload.engineConfig.biases = ['left', 'bottom', 'balanced']
            const pool = vi.fn(async () => ({ ok: false, error: 'item_unplaceable:1' }))
            const out = await runMaxFill('rows-refusal', payload, { runPool: pool, concurrency: 2 })
            expect(pool).toHaveBeenCalledTimes(3)
            expect(out.ok).toBe(true)
            expect(out.result.alternatives).toHaveLength(3)
            for (const alt of out.result.alternatives) {
                expect(alt.maxFill.lots).toBeGreaterThan(0)
                expect(alt.maxFill.search[0]).toMatchObject({ stage: 'blockRows', certified: false })
            }
        })

        it('aucune marque _block ; les comptes et les images finales comptent les éventails des trous', async () => {
            const payload = await blockPayload(OWNER(), { nUb: 6, stock: 2 })
            const engine = blockEngine((c) => {
                if (c.stage === 'step1') return reply([...grid('H', 6), ...grid('F', 6, 1200)], c.idOf)
                if (c.stage === 'trial') {
                    return c.n <= 7
                        ? reply([...grid('H', c.n), ...grid('F', c.n, 1200)], c.idOf)
                        : reply([...grid('H', 7), ...grid('F', c.n, 1200)], c.idOf, { unplaced: 1 })
                }
                return reply([['F', 0, 100, 1800], ['F', 0, 150, 1800], ['F', 0, 200, 1800]], c.idOf)
            })
            const live = []
            const out = await runMaxFill('job-res', payload, { runPool: engine.runPool, now: () => 0, onLive: (e) => live.push(e) })
            expect(engine.calls.map((c) => [c.stage, c.n])).toEqual([['step1', 6], ['trial', 8], ['trial', 7], ['topUp', null]])
            expect(engine.calls[0].demand).toEqual({ H: 6, F: 6 })
            const alt = out.result.alternatives[0]
            expect(allPlaced(alt).some((p) => '_block' in p)).toBe(false)
            expect(byKind(alt, HF)).toEqual({ H: 7, F: 38 })
            expect(alt.maxFill).toMatchObject({
                lots: 7,
                fiches: [
                    { slug: 'h', proportion: 1, posees: 7, enPlus: 0 },
                    { slug: 'f', proportion: 5, posees: 38, enPlus: 3 },
                ],
                topUp: { status: 'done', added: 3 },
            })
            expect(live.filter((e) => e.stage === 'final').map((f) => [f.lots, f.items.length])).toEqual([[6, 36], [7, 42]])
        })

        it('hôte fixe à gabarit, N = 2 : 0 éventail dehors ; en exact, le résultat noté garde 10 éventails sur les 12 des trous', async () => {
            const answer = (c) => {
                if (c.stage === 'step1') return reply([...grid('H', 3), ...grid('Q', c.demand.Q, 1200)], c.idOf)
                if (c.stage === 'trial') return reply(grid('H', 3), c.idOf, { unplaced: 3 })
                return reply([], c.idOf)
            }
            const exact = blockEngine(answer)
            const live = []
            const outX = await runMaxFill('job-fx2', await blockPayload(FIXED_HOST(), { exact: true, nUb: 2 }), {
                runPool: exact.runPool, now: () => 0, onLive: (e) => live.push(e),
            })
            expect(exact.calls[0].kinds).toEqual(['H', 'Q'])
            expect(exact.calls[0].demand).toEqual({ H: 3, Q: 2 })
            expect(exact.calls.map((c) => c.stage)).toEqual(['step1', 'trial'])
            expect(byKind(outX.result.alternatives[0], HF)).toEqual({ H: 3, F: 10, Q: 2 })
            expect(outX.result.alternatives[0].maxFill).toMatchObject({
                lots: 2, fiches: [{ slug: 'f', posees: 10, enPlus: 0 }, { slug: 'q', posees: 2, enPlus: 0 }],
            })
            expect(live.filter((e) => e.stage === 'final').map((f) => [f.lots, f.items.length])).toEqual([[2, 15]])
            // Hors exact : les 12 éventails des trous restent, 2 en plus.
            const free = blockEngine(answer)
            const out = await runMaxFill('job-f2', await blockPayload(FIXED_HOST(), { nUb: 2 }), { runPool: free.runPool, now: () => 0 })
            expect(free.calls.map((c) => c.stage)).toEqual(['step1', 'trial', 'topUp'])
            expect(byKind(out.result.alternatives[0], HF)).toEqual({ H: 3, F: 12, Q: 2 })
            expect(out.result.alternatives[0].maxFill).toMatchObject({ lots: 2, fiches: [{ slug: 'f', posees: 12, enPlus: 2 }, { slug: 'q', posees: 2 }] })
        })

        it('essai N = 0 : l\'hôte fixe à gabarit part fermé ; ses pièces de trou sont en plus (retirées en exact)', async () => {
            const files = FIXED_HOST
            const answer = (c) => {
                // L'étape 1 perd un hôte fixe ; les essais ne posent jamais les Q.
                if (c.stage === 'step1') return reply([...grid('H', 2), ...grid('F', c.demand.F, 600), ...grid('Q', c.demand.Q, 1200)], c.idOf, { unplaced: 1 })
                if (c.stage === 'zero') return reply(grid('H', 3), c.idOf)
                if (c.stage === 'trial') return reply(grid('H', 3), c.idOf, { unplaced: c.n })
                return reply([], c.idOf)
            }
            for (const exact of [false, true]) {
                const payload = await blockPayload(files(), { exact, nUb: 4 })
                expect(payload.maxFill.blocks[0].fills).toHaveLength(4)
                const engine = blockEngine(answer)
                const out = await runMaxFill(`job-z-${exact}`, payload, { runPool: engine.runPool, now: () => 0, walks: 8, concurrency: 1 })
                const zero = engine.calls.find((c) => c.stage === 'zero')
                expect(zero.kinds).toEqual(['H'])
                expect(zero.payload.instance.items.map((i) => [i.id, i.demand, i.shape.data.length])).toEqual([[0, 3, 5]])
                expect(zero.payload.engineConfig.raw_holes).toBeUndefined()
                const alt = out.result.alternatives[0]
                expect(alt.maxFill.lots).toBe(0)
                expect(byKind(alt, HF)).toEqual(exact ? { H: 3 } : { H: 3, F: 12 })
                expect(allPlaced(alt).some((p) => '_block' in p)).toBe(false)
            }
        })

        it('essai N = 0 qui perd un hôte fixe : résultat partiel livré ; en exact, sans ses pièces de trou', async () => {
            const answer = (c) => {
                if (c.stage === 'step1') return reply(grid('H', 2), c.idOf, { unplaced: 5 })
                if (c.stage === 'zero') return reply(grid('H', 2), c.idOf, { unplaced: 1 })
                return reply([], c.idOf)
            }
            for (const exact of [false, true]) {
                const engine = blockEngine(answer)
                const out = await runMaxFill(`job-zp-${exact}`, await blockPayload(FIXED_HOST(), { exact, nUb: 4 }), {
                    runPool: engine.runPool, now: () => 0, walks: 8, concurrency: 1,
                })
                expect(engine.calls.map((c) => c.stage)).toEqual(['step1', 'zero'])
                const alt = out.result.alternatives[0]
                expect(alt.maxFill).toMatchObject({ lots: 0, fixedIncomplete: true })
                expect(byKind(alt, HF)).toEqual(exact ? { H: 2 } : { H: 2, F: 8 })
                expect(alt.cost_detail.unplaced).toBe(1)
            }
        })
    })
})
