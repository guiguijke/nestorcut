import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildLocalPayload } from '../composables/localPayloadBuilder'

// Le petit rectangle s'insère dans le cadre. Dans le BPP réduit, il
// disparaît de la liste et le cadre passe de l'identifiant 1 à 0.
let geometry
beforeAll(async () => {
    const dir = path.resolve(__dirname, '../../public/geometry')
    geometry = await import(pathToFileURL(path.join(dir, 'nest_geometry.js')).href)
    geometry.initSync({ module: new WebAssembly.Module(readFileSync(path.join(dir, 'nest_geometry_bg.wasm'))) })
})

const openHoles = async (outer, holes, space) =>
    JSON.parse(geometry.open_holes(JSON.stringify({ outer, holes, space_mm: space })))

function rectangle(handle, x, y, w, h) {
    const head = [0, 'LWPOLYLINE', 5, handle, 8, 'CUT', 90, 4, 70, 1]
    return [...head, 10, x, 20, y, 10, x + w, 20, y, 10, x + w, 20, y + h, 10, x, 20, y + h]
}

function drawing(slug, shapes) {
    const dxfBytes = new TextEncoder().encode(
        [0, 'SECTION', 2, 'ENTITIES', ...shapes.flat(), 0, 'ENDSEC', 0, 'EOF'].join('\n'),
    )
    const { parts } = JSON.parse(geometry.import_file(dxfBytes, 0.01))
    return { slug, name: slug + '.dxf', count: 1, rotations: [0, 180], parts, dxfBytes }
}

function job() {
    const files = [
        drawing('insert', [rectangle('A', 0, 0, 25, 14)]),
        drawing('frame', [rectangle('B', 0, 0, 180, 110), rectangle('C', 30, 10, 120, 80)]),
    ]
    return {
        files,
        params: { sheets: [{ width: 200, height: 120, count: 2 }], space: 2, fillHoles: true, directions: ['left'] },
        profile: { timeBudgetSec: 10 },
    }
}

describe('Bande mono-tôle avec les cavités ouvertes', () => {
    it('conserve les contours, les trous bruts, les angles et les identifiants avant la réduction BPP', async () => {
        const { payload, openStrip } = await buildLocalPayload(job(), { openHoles })
        expect(payload.problem).toBe('bpp')
        expect(payload.meta.idMap).toEqual([1])
        expect(payload.instance.items).toHaveLength(1)
        expect(payload.instance.items[0].shape.data).toEqual(payload.parts[1].coords)
        expect(payload.engineConfig.raw_holes?.[1]).toBeUndefined()
        expect(openStrip.instance.bins).toBeUndefined()
        expect(openStrip.instance.strip_height).toBe(120)
        expect(openStrip.maxWidth).toBe(200)
        expect(openStrip.rawHoles).toEqual({ 1: payload.parts[1].holes })
        expect(openStrip.instance.items).toMatchObject([
            { id: 0, demand: 1, allowed_orientations: [0, 180] },
            { id: 1, demand: 1, allowed_orientations: [0, 180] },
        ])
        const { coords, holes } = payload.parts[1]
        const opened = await openHoles(coords, holes, payload.engineConfig.min_item_separation)
        expect(opened.channels_opened).toBe(true)
        expect(openStrip.instance.items[1].shape.data).toEqual(opened.ring)
    })

    it.each([
        ['trous interdits', { fillHoles: false }],
        ['jeu qui ferme le canal', { space: 3 }],
        ['bord indépendant', { edgeDistance: 3 }],
        ['stock unique', { sheets: [{ width: 210, height: 120, count: 1 }] }],
        ['stock illimité', { sheets: [{ width: 200, height: 120, count: 1, unlimited: true }] }],
        [
            'plusieurs formats',
            {
                sheets: [
                    { width: 200, height: 120, count: 2 },
                    { width: 210, height: 130, count: 1 },
                ],
            },
        ],
        ['bande déjà choisie', { sheets: [{ width: 200, height: 180, count: 2 }] }],
    ])('ne prépare aucune tentative supplémentaire si %s', async (_, options) => {
        const input = job()
        Object.assign(input.params, options)
        const result = await buildLocalPayload(input, { openHoles })
        expect(result.openStrip).toBeUndefined()
    })

    it('écarte un lot trop dense pour une tôle même avec les cavités ouvertes', async () => {
        const input = job()
        input.files[1].count = 2
        input.params.sheets[0].count = 3
        const result = await buildLocalPayload(input, { openHoles })
        expect(result.openStrip).toBeUndefined()
    })

    it('écarte les cavités qui représentent moins de 5 % de la tôle', async () => {
        const input = job()
        input.params.sheets[0].width = 210
        input.files[1] = drawing('frame', [rectangle('B', 0, 0, 180, 110), rectangle('C', 30, 10, 30, 20)])
        const result = await buildLocalPayload(input, { openHoles })
        expect(result.payload.problem).toBe('bpp')
        expect(result.openStrip).toBeUndefined()
    })
})

describe('Repli après la tentative mono-tôle', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localFilesStore')
        vi.doUnmock('../composables/geometryClient')
        vi.doUnmock('../composables/localPool')
        vi.resetModules()
    })

    it('ne retient par sens que le meilleur plan complet aux angles et jeux vérifiés sur les DXF', async () => {
        vi.resetModules()
        vi.doMock('../composables/geometryClient', () => ({
            geoComputeReport: async spec => JSON.parse(geometry.compute_report(JSON.stringify(spec))),
        }))
        const { completeStripAlternatives } = await import('../composables/localJobPrivate')
        const { payload, openStrip, cutSources } = await buildLocalPayload(job(), { openHoles })
        const trial = {
            ...payload, instance: openStrip.instance, meta: null, openStripTrial: true,
            engineConfig: { ...payload.engineConfig, max_strip_width: 200, biases: ['left', 'bottom'], n_alternatives: 2 },
        }
        const candidate = (x, y, angle = 0, id = 0) => ({
            bias: 'left', strip_width: 195, used_height: 115,
            solution: { layout: { placed_items: [
                { item_id: 1, transformation: { rotation: 0, translation: [5, 5] } },
                { item_id: id, transformation: { rotation: angle, translation: [x, y] } },
            ] } },
        })
        const best = candidate(50, 20)
        const bottom = { ...best, bias: 'bottom', strip_width: 200.002 }
        const bad = [
            candidate(50, 20, 0, 1), candidate(50, 20, 90), candidate(5, 5),
            candidate(36, 20), candidate(210, 10), { ...best, solution: { layouts: [] } },
        ]
        expect(await completeStripAlternatives(bad, trial, cutSources)).toEqual([])
        const accepted = await completeStripAlternatives([
            { ...best, strip_width: 199 }, bottom, best,
        ], trial, cutSources)
        expect(accepted.map(a => [a.bias, a.strip_width])).toEqual([['left', 195], ['bottom', 200.002]])
        trial.engineConfig.biases = ['balanced']
        const balanced = { ...best, bias: 'balanced' }
        const lessArea = { ...balanced, used_height: 111 }
        const plans = await completeStripAlternatives([lessArea, balanced], trial, cutSources)
        expect(plans.map(a => a.used_height)).toEqual([115])
    })

    async function run(timeBudgetSec, trialError) {
        const { files, params, profile } = job()
        profile.timeBudgetSec = timeBudgetSec
        let elapsed = 0
        vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
        vi.stubGlobal(
            '$fetch',
            vi.fn(async () => ({ mode: 'client-built', files, params, localConfig: profile })),
        )
        vi.doMock('../composables/localFilesStore', () => ({
            getLocalFile: async (slug) => files.find((f) => f.slug === slug),
        }))
        vi.doMock('../composables/geometryClient', () => ({
            geoOpenHoles: openHoles,
            geoPinwheelCapacity: vi.fn(),
            geoOffsetRing: vi.fn(),
        }))
        const runPool = vi.fn(async (_, payload, { onLive }) => {
            const strip = payload.problem === 'spp'
            onLive({ type: 'layout', items: [strip ? [0, 0, 4, 4] : [0, 0, 0, 4, 4]] })
            elapsed += 1250
            return { ok: false, error: strip ? trialError : 'cancelled' }
        })
        vi.doMock('../composables/localPool', () => ({
            runPool,
            isPoolCancelled: () => false,
            resolvePoolShape: () => ({ walks: 1, concurrency: 1 }),
        }))
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        const frames = []
        const res = await runLocalJobPrivate('trial', { projectSlug: 'p', onLive: (frame) => frames.push(frame) })
        expect(res).toEqual({ ok: false, error: 'cancelled' })
        return { calls: runPool.mock.calls.map(([, p]) => p), frames }
    }

    it('rétablit les paramètres et les identifiants BPP en cas d’échec de la bande', async () => {
        const { calls, frames } = await run(10, 'no feasible solution')
        expect(calls).toHaveLength(2)
        const [trial, retry] = calls
        expect(trial).toMatchObject({
            problem: 'spp',
            meta: null,
            engineConfig: { max_strip_width: 200, two_phase: false, time_budget_sec: 5, biases: ['left'] },
        })
        expect(trial.engineConfig.raw_holes[1]).toEqual(trial.parts[1].holes)
        expect(retry).toMatchObject({ problem: 'bpp', meta: { idMap: [1] } })
        expect(retry.engineConfig.max_strip_width).toBeUndefined()
        expect(retry.engineConfig.raw_holes?.[1]).toBeUndefined()
        expect(retry.engineConfig.min_item_separation).toBe(trial.engineConfig.min_item_separation)
        // L'essai de 5 s n'a consommé que 1,25 s. Il reste 8 secondes entières.
        expect(retry.engineConfig.time_budget_sec).toBe(8)
        expect(frames.map((f) => f.items[0][0])).toEqual([0, 1])
    })

    it('plafonne l’essai à 8 s et ne relance rien après une annulation', async () => {
        const { calls } = await run(25, 'cancelled')
        expect(calls).toMatchObject([{ problem: 'spp', engineConfig: { time_budget_sec: 8 } }])
    })

    it('consacre tout le budget au BPP si le temps est trop court', async () => {
        const { calls } = await run(9, 'no feasible solution')
        expect(calls).toMatchObject([{ problem: 'bpp', engineConfig: { time_budget_sec: 9 } }])
    })
})
