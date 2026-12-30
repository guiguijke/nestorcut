import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildLocalPayload } from '../composables/localPayloadBuilder'
import { runPool, cancelPool } from '../composables/localPool'
import { runMaxFill, MAX_FILL_BUDGETS, placedCounts } from '../composables/localMaxFill'
import { makeSheetRecord, ringArea, ringBbox } from '../utils/sheetShape'
import { diskBoundary, sheetClearance } from '../utils/diskBoundary'

const ring = (radius, x, y) => Array.from({ length: 257 }, (_, i) => {
    const a = i * Math.PI / 128
    return [x + radius * Math.cos(a), y + radius * Math.sin(a)]
})
const radii = [19, 11.5, 13.5]
const disk = r => new TextEncoder().encode(
    `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n5\nA\n8\n0\n10\n7\n20\n3\n40\n${r}\n0\nENDSEC\n0\nEOF\n`)

async function build({ fill = false, space = 1.6, directions = ['left'], mismatch = false, smallOrder = false } = {}) {
    const outer = ring(87, 0, 0)
    const sheet = makeSheetRecord({
        id: 's1', projectSlug: 'p', name: 'Stock', outlineIndex: 0, forbidden: [],
        contours: [{ ring: outer, depth: 1, parent: null, areaMm2: ringArea(outer), bbox: ringBbox(outer) }],
    })
    const counts = smallOrder ? [1, 1] : fill ? [1, 3, 2] : [12, 4, 2]
    const files = radii.slice(0, counts.length).map((r, i) => ({
        slug: 'f' + i, name: i + '.dxf', count: counts[i], rotations: [90],
        ...(fill && i === 0 ? { ratio: 1 } : {}),
        parts: [{ coordinates: ring(r, 7, 3), holes: [], handles: ['A'] }],
    }))
    const sources = Object.fromEntries(files.map(({ slug }, i) => [slug, disk(mismatch && !i ? 18 : radii[i])]))
    const { payload } = await buildLocalPayload({
        files, sources,
        params: {
            sheets: [{ width: 174, height: 174, count: 1, shapeId: 's1' }],
            space, edgeDistance: 0, directions, ...(fill ? { maxFill: { exact: false } } : {}),
        },
    }, {
        getSheetRecord: async () => sheet,
        offsetRing: async (_, d) => ({
            ring: ring(87 + d, 87, 87), pieces: 1, appliedDistanceMm: d, lostAreaMm2: 0, voids: [],
        }),
    })
    return payload
}

function workerReply(response) {
    vi.stubGlobal('Worker', class {
        postMessage({ jobSlug }) {
            const { onmessage } = this
            queueMicrotask(() => onmessage({ data: { jobSlug, ...response } }))
        }
        terminate() {}
    })
}

function ordinary(placed) {
    const layout = { container_id: 0, placed_items: placed.map(([item_id, x, y]) =>
        ({ item_id, transformation: { rotation: 90, translation: [x, y] } })) }
    return { ok: true, result: { problem: 'bpp', alternatives: [{ bias: 'left', solution: { layouts: [layout] } }] } }
}

function verify(payload, alt, small) {
    expect(placedCounts(alt)).toEqual(new Map([[0, 12], [1, small], [2, 2]]))
    expect(alt.solution.layouts).toHaveLength(1)
    const [layout] = alt.solution.layouts
    const sheet = diskBoundary(payload.sheetFrames[layout.container_id])
    const gap = payload.engineConfig.min_item_separation
    const reserve = gap - payload.requestedSpace
    expect(reserve).toBeGreaterThan(0)
    const circles = []
    for (const { item_id, transformation } of layout.placed_items) {
        expect(transformation.rotation).toBe(90)
        const [tx, ty] = transformation.translation
        const x = tx + payload.edgeShift - 3, y = ty + payload.edgeShift + 7, r = radii[item_id]
        expect(sheetClearance(sheet, x, y) - r).toBeGreaterThanOrEqual(reserve)
        for (const p of circles) {
            expect(Math.hypot(x - p.x, y - p.y) - r - p.r).toBeGreaterThanOrEqual(gap)
        }
        circles.push({ x, y, r })
    }
}

describe('disques de plusieurs tailles sur une tôle ronde', () => {
    afterEach(() => vi.unstubAllGlobals())

    it('livre toute la commande fixe sur une tôle, au premier angle autorisé', async () => {
        const payload = await build()
        workerReply(ordinary([[0, 50, 60]]))
        const out = await runPool('fixed-round', payload)
        expect(out.ok).toBe(true)
        verify(payload, out.result.alternatives[0], 4)
    })

    it('préserve une commande déjà complète et le placement directionnel du moteur', async () => {
        const payload = await build({ smallOrder: true })
        expect(payload.fixedCircles).toBeDefined()
        const complete = ordinary([[0, 31, 82], [1, 64, 82]])
        workerReply(complete)
        const out = await runPool('fixed-complete', payload)
        expect(out.result).toEqual(complete.result)
    })

    it('ne remplace ni une erreur moteur ni une solution partielle sans complément possible', async () => {
        const payload = await build()
        workerReply({ ok: false, error: 'memory_cap' })
        expect(await runPool('disk-error', payload)).toMatchObject({ ok: false, error: 'memory_cap' })
        const partial = ordinary([[0, 50, 60]])
        workerReply(partial)
        payload.instance.items[0].demand = 26
        expect((await runPool('disk-too-many', payload)).result).toEqual(partial.result)
    })

    it.each([1.6, 1.64])('remplit au jeu de %s mm après un résultat moteur insuffisant', async space => {
        const payload = await build({ fill: true, space })
        const pool = vi.fn(async () => ordinary([[0, 50, 60]]))
        const out = await runMaxFill('fill-round', payload, { runPool: pool, budgets: { ...MAX_FILL_BUDGETS, step1SingleAttempts: 1 } })
        expect(pool).toHaveBeenCalled()
        expect(out.ok).toBe(true)
        const [alt] = out.result.alternatives
        expect(alt.maxFill.lots).toBe(12)
        verify(payload, alt, 3)
    })

    it('conserve le candidat complet quand le calcul ordinaire épuise le budget', async () => {
        const payload = await build({ fill: true })
        let now = 0
        const out = await runMaxFill('round-timeout', payload, {
            now: () => now,
            runPool: async () => {
                now = 61000
                return ordinary([[0, 50, 60]])
            },
        })
        expect(out.ok).toBe(true)
        verify(payload, out.result.alternatives[0], 3)
    })

    it('respecte un refus explicite du moteur en remplissage maximum', async () => {
        const payload = await build({ fill: true })
        const refusal = { ok: false, error: 'item_geometry:1' }
        expect(await runMaxFill('round-refusal', payload, { runPool: async () => refusal })).toMatchObject(refusal)
    })

    it('écarte les cercles non certifiés et les recherches à plusieurs sens', async () => {
        expect((await build({ mismatch: true })).fixedCircles).toBeUndefined()
        expect((await build({ directions: ['left', 'bottom'] })).fixedCircles).toBeUndefined()
    })

    it('ne livre pas un calcul annulé', async () => {
        workerReply(ordinary([[0, 50, 60]]))
        const pending = runPool('cancel-fixed-round', await build())
        cancelPool('cancel-fixed-round')
        expect(await pending).toEqual({ ok: false, error: 'cancelled' })
    })
})
