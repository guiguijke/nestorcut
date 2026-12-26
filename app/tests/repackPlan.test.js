import { describe, expect, it, vi } from 'vitest'
import { tryRepack } from '../composables/repackPlan'

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]
const order = () => ({
    problem: 'bpp',
    instance: { bins: [{ stock: 3, cost: 100, shape: { data: { outer: rect(105, 65) } } }] },
    engineConfig: { min_item_separation: 2 },
    edgeShift: 4, requestedEdge: 6,
    parts: [
        { id: 8, count: 2, coords: rect(47, 29), rotations: [180] },
        { id: 5, count: 1, coords: rect(60, 51, -5, 3), rotations: [0, 270] },
    ],
})
const incumbent = () => ({
    placed: 3,
    alternatives: [{ strategy: 'left', layoutCount: 2, report: { unplaced: 0 } }, { strategy: 'bottom' }],
    result: { alternatives: [{ bias: 'left' }, { bias: 'bottom' }] },
    jobSheets: [['one', 'two'], ['other']],
    liveLayout: { bins: 2 },
})
const assembled = result => ({
    result, placed: 3, jobSheets: [['packed']], liveLayout: { bins: 1 },
    alternatives: [{ strategy: 'left', layoutCount: 1, dxfs: [{}], report: {
        unplaced: 0, insideSheet: true, overlapFree: true, spacingOk: true, edgeOk: true,
        verifyStatus: 'measured', cutClearance: { status: 'measured' },
    } }],
})

describe('Répartition finale des tôles', () => {
    it('déplie les deux décrochements avec leurs origines et leurs angles propres', async () => {
        const payload = order()
        payload.instance.bins[0].shape.data.outer = rect(87, 59)
        const coords = [[5, -3], [55, -3], [55, 22], [35, 22], [35, 51], [5, 51], [5, -3]]
        payload.parts = [
            { id: 8, count: 1, coords, rotations: [0] },
            { id: 5, count: 1, coords, rotations: [180] },
        ]
        const before = { ...incumbent(), placed: 2 }
        const after = await tryRepack(payload, before, result => ({ ...assembled(result), placed: 2 }))
        expect(after.liveLayout.bins).toBe(1)
        const items = after.result.alternatives[0].solution.layouts[0].placed_items
        expect(items.map(p => [p.item_id, p.transformation.rotation])).toEqual([[8, 0], [5, 180]])
        const [[x, y], [u, v]] = items.map(p => p.transformation.translation)
        expect(x + 5).toBeCloseTo(2.05)
        expect(y - 3).toBeCloseTo(2.05)
        expect(v - 51).toBeCloseTo(2.05)
        expect((u - 35) - (x + 55)).toBeCloseTo(2.1)
        expect(before.liveLayout.bins).toBe(2)
        payload.parts[1].rotations = [0]
        const assemble = vi.fn()
        expect(await tryRepack(payload, before, assemble)).toBe(before)
        expect(assemble).not.toHaveBeenCalled()
    })

    it('suit les rotations, les origines DXF et la marge moteur, sans toucher à la deuxième option', async () => {
        const after = await tryRepack(order(), incumbent(), assembled)
        const [best, second] = after.result.alternatives
        expect(best.solution.layouts).toHaveLength(1)
        const items = best.solution.layouts[0].placed_items
        expect(items.filter(p => p.item_id === 8).map(p => p.transformation.rotation)).toEqual([180, 180])
        const { rotation, translation: [x, y] } = items.find(p => p.item_id === 5).transformation
        expect(rotation).toBe(270)
        // Rotation de 270° autour de l'origine, avant le décalage de 4 mm vers la tôle réelle.
        expect(x + 3).toBeGreaterThanOrEqual(2)
        expect(x + 54).toBeLessThanOrEqual(103)
        expect(y - 55).toBeCloseTo(2.05)
        expect(second).toEqual({ bias: 'bottom' })
        expect(after.alternatives.map(a => a.strategy)).toEqual(['left', 'bottom'])
        expect(after.jobSheets).toEqual([['packed'], ['other']])
        expect(after.liveLayout.bins).toBe(1)
    })

    it('conserve intégralement le plan validé en cas de perte, de substitution ou de refus de coupe', async () => {
        for (const change of [
            next => { next.placed-- },
            next => { next.result.alternatives[0].solution.layouts[0].placed_items[0].item_id = 42 },
            next => { next.alternatives[0].report.spacingOk = false },
            next => { next.alternatives[0].report.verifyStatus = 'skipped' },
            next => { next.alternatives[0].dxfs = [] },
            next => { next.jobSheets = [] },
            next => { next.liveLayout = null },
            next => { next.alternatives[0].report.cutClearance.status = 'unavailable' },
            next => { next.cutExportError = 'cut_geometry_unverified' },
        ]) {
            const before = incumbent()
            const assemble = vi.fn(result => {
                const next = assembled(result)
                change(next)
                return next
            })
            expect(await tryRepack(order(), before, assemble)).toEqual(incumbent())
            expect(assemble).toHaveBeenCalledOnce()
            expect(before).toEqual(incumbent())
        }
    })

    it('écarte les problèmes incompatibles et ne force aucune orientation', async () => {
        for (const change of [
            p => { p.parts[1].rotations = [0, 180] },
            p => { p.parts[1].holes = [rect(2, 2)] },
            p => { p.instance.bins.push(p.instance.bins[0]) },
            p => { p.shapedSheets = [{ id: 0 }] },
            p => { p.maxFill = {} },
            p => { p.stockPriority = {} },
            p => { p.requestedEdge = -1 },
        ]) {
            const payload = order()
            change(payload)
            const assemble = vi.fn()
            expect(await tryRepack(payload, incumbent(), assemble)).toEqual(incumbent())
            expect(assemble).not.toHaveBeenCalled()
        }
    })
})
