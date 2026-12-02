import { describe, expect, it } from 'vitest'
import { addCircleSurplus, roundSheetCandidate } from '../composables/circleTopUp'
import { runMaxFill } from '../composables/localMaxFill'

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

describe('disques de tailles mixtes sur tôle ronde', () => {
    const cx = 180, cy = -45, radius = 76.5
    const outer = Array.from({ length: 192 }, (_, i) => {
        const angle = 2 * Math.PI * i / 192
        return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]
    })
    outer.push(outer[0])
    const bin = { id: 4, stock: 1, shape: { type: 'polygon', data: { outer } } }
    const circles = { 7: candidate(7, 8.5), 3: candidate(3, 17.65), 14: candidate(14, 11.25) }
    const payload = { instance: { bins: [bin] }, maxFill: { circles }, requestedSpace: 0.1 }
    const plan = { ranked: true, fixed: new Map([[3, 9]]), propById: new Map([[7, 1], [14, 1]]),
        fiches: [{ itemIds: [7], priority: 2 }, { itemIds: [14], priority: 1 }] }
    const job = {
        ...payload, engineConfig: { biases: ['left'], min_item_separation: 0.1 },
        instance: { bins: [bin], items: Object.values(circles).map(c => ({ id: c.id, demand: c.id === 3 ? 9 : 1 })) },
        maxFill: { circles, nUb: 12, fiches: plan.fiches.map(f => ({ ...f, slug: String(f.itemIds[0]), proportion: 1 })) },
    }

    it('livre 9 grands, 8 moyens et au moins 10 petits avec le jeu demandé sur chaque cercle réel', () => {
        const layout = roundSheetCandidate(payload, plan)
        const circlesPlaced = []
        for (const pose of layout.placed_items) {
            const circle = circles[pose.item_id]
            const { rotation, translation } = pose.transformation
            expect(rotation).toBe(90)
            // Centre source (2,-3), rotation de 90° et translation du solveur.
            const x = translation[0] + 3, y = translation[1] + 2, r = circle.r
            expect(radius * Math.cos(Math.PI / 192) - Math.hypot(x - cx, y - cy) - r).toBeGreaterThanOrEqual(0.1)
            for (const p of circlesPlaced) expect(Math.hypot(x - p.x, y - p.y) - r - p.r).toBeGreaterThanOrEqual(0.1)
            circlesPlaced.push({ x, y, r })
        }
        const count = r => circlesPlaced.filter(c => c.r === r).length
        expect(count(17.65)).toBe(9)
        expect(count(11.25)).toBeGreaterThanOrEqual(8)
        expect(count(8.5)).toBeGreaterThanOrEqual(10)
        expect(roundSheetCandidate(payload, { ...plan, fiches: [...plan.fiches].reverse() })).toEqual(layout)
    })

    it('demande fixe non carrée et autres diamètres : conserve exactement les six copies imposées', () => {
        const other = { 3: candidate(3, 18), 14: candidate(14, 12), 7: candidate(7, 7.5) }
        const layout = roundSheetCandidate({ ...payload, requestedSpace: 0.15, maxFill: { circles: other } },
            { ...plan, fixed: new Map([[3, 6]]) })
        expect(layout.placed_items.filter(p => p.item_id === 3)).toHaveLength(6)
        expect(new Set(layout.placed_items.map(p => p.item_id))).toEqual(new Set([3, 7, 14]))
    })

    it('laisse au solveur les tôles à défaut, les stocks multiples et les quantités incompatibles', () => {
        for (const modified of [{ ...bin, stock: 2 }, { ...bin, zones: [{}] },
            { ...bin, shape: { type: 'polygon', data: { outer, inner: [square(cx, cy, 2)] } } },
            { ...bin, shape: { type: 'polygon', data: { outer: square(0, 0, 153) } } }]) {
            expect(roundSheetCandidate({ ...payload, instance: { bins: [modified] } }, plan)).toBeNull()
        }
        expect(roundSheetCandidate({ ...payload, edgeShift: 2 }, plan)).toBeNull()
        expect(roundSheetCandidate({ ...payload, maxFill: {} }, plan)).toBeNull()
        expect(roundSheetCandidate(payload, { ...plan, exact: true })).toBeNull()
        expect(roundSheetCandidate(payload, { ...plan, fixed: new Map([[3, 100]]) })).toBeNull()
        expect(roundSheetCandidate(payload, { ...plan, propById: new Map([[7, 1], [14, 99]]) })).toBeNull()
    })

    it('livre le candidat physique quand le solveur générique échoue, et respecte une annulation', async () => {
        const opts = { runPool: async () => ({ ok: false, error: 'item_unplaceable:1' }), topUpSkip: { maxPlacedPieces: 0 } }
        const out = await runMaxFill('round-sheet', job, opts)
        const [alt] = out.result.alternatives
        expect(alt.maxFill.lots).toBe(8)
        expect(alt.maxFill.fiches.map(f => f.posees)).toEqual([10, 8])
        expect(alt.solution.layouts[0].placed_items.filter(p => p.item_id === 3)).toHaveLength(9)
        expect(await runMaxFill('round-sheet-cancel', job, { ...opts, runPool: async () => ({ ok: false, error: 'cancelled' }) }))
            .toMatchObject({ ok: false, error: 'cancelled' })
    })

    it.each([[9, 9], [9, 8], [8, 10]])('conserve le solveur à lots, priorité ou score préférables (%i moyens, %i petits)', async (medium, small) => {
        // Poses synthétiques : ici seul le choix entre les deux résultats est testé.
        // Les ids de chaque sous-calcul sont renumérotés en grand/petit/moyen.
        const runPool = async (_slug, sub) => {
            const placed = sub.instance.items.flatMap(it => Array.from({ length: Math.min(it.demand, [9, small, medium][it.id]) },
                () => ({ item_id: it.id, transformation: { rotation: 90, translation: [0, 0] } })))
            return { ok: true, result: { alternatives: [{ iterations: 73, solution: { layouts: [{ container_id: bin.id, placed_items: placed }] } }] } }
        }
        const out = await runMaxFill('round-sheet-score', job, { runPool, topUpSkip: { maxPlacedPieces: 0 } })
        const [alt] = out.result.alternatives
        expect(alt.iterations).toBe(73)
        expect(alt.maxFill.fiches.map(f => f.posees)).toEqual([small, medium])
    })
})
