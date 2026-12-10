import { describe, expect, it } from 'vitest'
import { addMissingFixedCircle, canRepairFixedCircles } from '../composables/circleTopUp.js'
import { diskBoundary, sheetClearance } from '../utils/diskBoundary.js'

// An off-origin drawing, a rotated source centre and a stock offset exercise
// the same three frames as the DXF export. The reported distances below are
// measured from the returned engine transforms in the original stock frame.
function fixture(r) {
    const ring = Array.from({ length: 64 }, (_, i) => {
        const a = i * 2 * Math.PI / 64
        return [25 + 20 * Math.cos(a), -10 + 20 * Math.sin(a)]
    })
    const expanded = ring.map(([x, y]) => [25.5 + (x - 25) * 20.5 / 20, -9.5 + (y + 10) * 20.5 / 20])
    const bin = { id: 0, stock: 1, shape: { type: 'polygon', data: { outer: expanded } } }
    const payload = {
        instance: { bins: [bin] }, requestedSpace: 0.5, requestedEdge: 0, edgeShift: -0.5,
        sheetFrames: [{ outer: ring, inner: [] }],
        maxFill: { circles: { 0: { id: 0, r: 10, x: 2, y: -3, rotation: 90 },
            1: { id: 1, r, x: -1, y: 2, rotation: 180 } } },
    }
    const plan = { fixed: new Map([[1, 1]]), propById: new Map([[0, 1]]), fiches: [{ itemIds: [0] }] }
    const first = { item_id: 0, transformation: { rotation: 90, translation: [22.5, -11.5] } }
    const alt = { solution: { layouts: [{ container_id: 0, placed_items: [first] }] } }
    return { payload, alt, plan, first, sheet: diskBoundary({ outer: ring }) }
}

describe('complément d’une quantité fixe sur une tôle ronde', () => {
    it.each([[3, false], [4.95, true]])('insère le rayon %s et respecte les poses et jeux physiques', (r, moves) => {
        const { payload, alt, plan, first, sheet } = fixture(r)
        const result = addMissingFixedCircle(payload, alt, plan)
        expect(result.added).toBe(1)
        expect(addMissingFixedCircle(payload, alt, plan)).toEqual(result)
        const [a, b] = result.alt.solution.layouts[0].placed_items
        expect([a.item_id, b.item_id]).toEqual([0, 1])
        expect([a.transformation.rotation, b.transformation.rotation]).toEqual([90, 180])
        const [ax, ay] = a.transformation.translation, [bx, by] = b.transformation.translation
        const p = [ax + 3 - 0.5, ay + 2 - 0.5], q = [bx + 1 - 0.5, by - 2 - 0.5]
        expect(Math.hypot(p[0] - q[0], p[1] - q[1]) - 10 - r).toBeGreaterThanOrEqual(0.5)
        expect(sheetClearance(sheet, ...p) - 10).toBeGreaterThanOrEqual(0)
        expect(sheetClearance(sheet, ...q) - r).toBeGreaterThanOrEqual(0)
        const moved = Math.hypot(p[0] - 25, p[1] + 10)
        expect(moved > 0).toBe(moves)
        expect(moved).toBeLessThanOrEqual(r / 8 + 1e-10)
        expect(first.transformation.translation).toEqual([22.5, -11.5])
        if (!moves) expect(a).toBe(first)
    })

    it('écarte les déficits multiples, le stock troué, les formes inconnues et l’arrêt', () => {
        const { payload, alt, plan } = fixture(3)
        expect(addMissingFixedCircle(payload, alt, { ...plan, fixed: new Map([[1, 2]]) })).toBeNull()
        expect(addMissingFixedCircle(payload, alt, plan, { shouldStop: () => true })).toBeNull()
        expect(canRepairFixedCircles({ ...payload, maxFill: {} }, plan)).toBe(false)
        const frame = payload.sheetFrames[0]
        expect(canRepairFixedCircles({ ...payload, sheetFrames: [{ ...frame, inner: [frame.outer] }] }, plan)).toBe(false)
        const ellipse = frame.outer.map(([x, y]) => [25 + (x - 25) * 1.01, y])
        expect(canRepairFixedCircles({ ...payload, sheetFrames: [{ outer: ellipse, inner: [] }] }, plan)).toBe(false)
    })
})
