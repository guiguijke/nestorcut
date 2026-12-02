import { describe, expect, it } from 'vitest'
import { addCircleSurplus } from '../composables/circleTopUp'

const square = (x, y, side) => [[x, y], [x + side, y], [x + side, y + side], [x, y + side]]
const inside = (x, y, r, ring, hole = false) => {
    const [u, v] = ring[0], side = ring[1][0] - u
    if (!hole) return x - r >= u && y - r >= v && x + r <= u + side && y + r <= v + side
    const dx = Math.max(u - x, 0, x - u - side), dy = Math.max(v - y, 0, y - v - side)
    return Math.hypot(dx, dy) >= r
}
const candidate = (id, r) => ({ id, r, x: 2, y: -3, rotation: 90 })
const shapes = { 0: candidate(0, 3), 1: candidate(1, 7), 2: candidate(2, 5) }
const ring = square(4, 4, 42), hole = square(23, 18, 8)
const payload = { maxFill: { circles: shapes }, engineConfig: { min_item_separation: 1 },
    instance: { bins: [{ id: 2, shape: { data: { outer: ring, inner: [hole] } } }] } }
const pose = { item_id: 2, transformation: { rotation: 90, translation: [9, 10] } }
const base = { solution: { layouts: [{ container_id: 2, placed_items: [pose] }] } }
const plan = { propById: new Map([[0, 1], [1, 1]]), fixed: new Map([[2, 1]]) }

describe('cercles complémentaires dans les tôles déjà utilisées', () => {
    it('ajoute seulement le rang actif, respecte le bord décalé, le défaut, les rotations et le jeu', () => {
        const result = addCircleSurplus(payload, base, plan, 8, new Set([0]))
        expect(result.added).toBe(8)
        const poses = result.alt.solution.layouts[0].placed_items
        expect(poses[0]).toBe(pose)
        expect(base.solution.layouts[0].placed_items).toEqual([pose])
        const circles = []
        for (const [i, p] of poses.entries()) {
            if (i) expect(p.item_id).toBe(0)
            const r = shapes[p.item_id].r
            const [tx, ty] = p.transformation.translation, x = tx + 3, y = ty + 2
            expect(inside(x, y, r + 1, ring)).toBe(true)
            expect(inside(x, y, r + 1, hole, true)).toBe(true)
            for (const prev of circles) expect(Math.hypot(x - prev.x, y - prev.y) - prev.r - r).toBeGreaterThanOrEqual(1)
            circles.push({ x, y, r })
        }
        expect(addCircleSurplus(payload, base, plan, 8, new Set([0]))).toEqual(result)
    })
    it('protège les lots exacts et les besoins fixes incomplets', () => {
        expect(addCircleSurplus(payload, base, { ...plan, exact: true }, 12)).toBeNull()
        expect(addCircleSurplus(payload, base, { ...plan, fixed: new Map([[2, 9]]) }, 12)).toBeNull()
    })
})
