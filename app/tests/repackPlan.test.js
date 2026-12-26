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

function series(counts, stock) {
    const payload = order()
    payload.instance.bins[0] = { stock, cost: 50, shape: { data: { outer: rect(87, 59) } } }
    const coords = [[5, -3], [55, -3], [55, 22], [35, 22], [35, 51], [5, 51], [5, -3]]
    payload.parts = counts.map((count, i) => ({ id: i, count, coords, rotations: [i % 2 ? 180 : 0] }))
    return payload
}

function previous(payload, layouts, missing = 0) {
    const plan = incumbent()
    plan.placed = payload.parts.reduce((n, p) => n + p.count, 0) - missing
    plan.alternatives[0].report.unplaced = missing
    plan.alternatives[0].layoutCount = layouts
    plan.liveLayout.bins = layouts
    return plan
}

function tiled(counts, stock) {
    const payload = series(counts, stock)
    payload.instance.bins[0].shape.data.outer = rect(427, 344)
    payload.edgeShift = 0
    payload.requestedEdge = 2
    return payload
}

function deliver(result) {
    const next = assembled(result)
    const { layouts } = result.alternatives[0].solution
    next.placed = layouts.reduce((n, l) => n + l.placed_items.length, 0)
    next.alternatives[0].layoutCount = next.liveLayout.bins = layouts.length
    next.alternatives[0].dxfs = layouts.map(() => ({}))
    next.jobSheets[0] = layouts.map(() => ({}))
    return next
}

describe('Grandes séries multi-tôles', () => {
    it.each([600, 900, 1200])('pave les tôles de trente duos pour %i pièces sans dépasser le stock', async n => {
        const target = n / 60
        for (const stock of [target, 2 * target]) {
            const payload = tiled([n / 2, n / 2], stock)
            const after = await tryRepack(payload, previous(payload, stock, stock === target ? 1 : 0), deliver)
            expect(after.liveLayout.bins).toBe(target)
            expect(after.placed).toBe(n)
            const { layouts } = after.result.alternatives[0].solution
            expect(layouts.every(l => l.placed_items.length === 60)).toBe(true)
            const poses = layouts.flatMap(l => l.placed_items)
            expect(poses.every(p => p.transformation.rotation === 180 * p.item_id)).toBe(true)
            expect(new Set(poses.map(p => p.transformation.translation)).size).toBe(n)
            const first = layouts[0].placed_items.filter(p => p.item_id === 0)
            const xs = new Set(first.map(p => p.transformation.translation[0]))
            const ys = new Set(first.map(p => p.transformation.translation[1]))
            expect(xs.size).toBe(5)
            expect(ys.size).toBe(6)
            expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(4 * 84.2)
            expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(5 * 56.1)
        }
    })

    it('pave une série impaire en respectant les orientations autorisées et le dernier exemplaire', async () => {
        const payload = tiled([599], 10)
        const before = previous(payload, 10, 7)
        const assemble = vi.fn(deliver)
        expect(await tryRepack(payload, before, assemble)).toBe(before)
        expect(assemble).not.toHaveBeenCalled()
        payload.parts[0].rotations = [0, 180]
        const after = await tryRepack(payload, before, assemble)
        expect(after.placed).toBe(599)
        const { layouts } = after.result.alternatives[0].solution
        expect(layouts).toHaveLength(10)
        expect(layouts.at(-1).placed_items).toHaveLength(59)
        expect(layouts.flatMap(l => l.placed_items).every(p => p.item_id === 0)).toBe(true)
    })

    it.each([31, 51, 101, 600, 900, 1200])('emboîte %i exemplaires et garde chaque reste', async n => {
        const target = Math.ceil(n / 2)
        const payload = series([target, n - target], target + 1)
        const plan = previous(payload, target + 1)
        const after = await tryRepack(payload, plan, deliver)
        const { layouts, cost } = after.result.alternatives[0].solution
        expect(layouts).toHaveLength(target)
        expect(cost).toBe(target * 50)
        const poses = layouts.flatMap(l => l.placed_items)
        expect(poses).toHaveLength(n)
        expect(poses.filter(p => p.item_id === 0)).toHaveLength(target)
        expect(poses.every(p => p.transformation.rotation === 180 * p.item_id)).toBe(true)
        expect(new Set(poses.map(p => p.transformation.translation)).size).toBe(n)
        expect(after.alternatives[1]).toBe(plan.alternatives[1])
    })

    it('livre la série complète sur le stock exact après un premier résultat partiel', async () => {
        const payload = series([35, 35], 35)
        const plan = previous(payload, 35, 12)
        const after = await tryRepack(payload, plan, deliver)
        expect(after.placed).toBe(70)
        expect(after.alternatives[0].report.unplaced).toBe(0)
        expect(after.liveLayout.bins).toBe(35)
        expect(plan.placed).toBe(58)
    })

    it('rejoue le motif sur la dernière tôle en retirant uniquement la pièce épuisée', async () => {
        const payload = series([49, 50, 50], 100)
        payload.parts[2].coords = rect(78, 50)
        const after = await tryRepack(payload, previous(payload, 100, 9), deliver)
        const { layouts } = after.result.alternatives[0].solution
        expect(layouts).toHaveLength(100)
        const pair = layouts.find(l => l.placed_items.length === 2)
        expect(layouts.slice(-2)).toContainEqual({ container_id: 0, placed_items: pair.placed_items.filter(p => p.item_id === 1) })
        expect(layouts.every(l => l.placed_items.length > 0)).toBe(true)
        expect(after.placed).toBe(149)
    })

    it('écarte une tôle devenue vide dans la dernière copie du motif', async () => {
        const payload = series([50, 50, 49], 100)
        payload.parts[2].coords = rect(78, 50)
        const after = await tryRepack(payload, previous(payload, 100, 9), deliver)
        const { layouts } = after.result.alternatives[0].solution
        expect(layouts).toHaveLength(99)
        expect(layouts.every(l => l.placed_items.length > 0)).toBe(true)
        expect(after.placed).toBe(149)
    })

    it('répare la première direction et garde les autres directions complètes avec leurs exports', async () => {
        const payload = series([35, 35], 35)
        const plan = previous(payload, 35, 12)
        const other = await tryRepack(payload, previous(payload, 35, 7), deliver)
        const bottom = { ...other.alternatives[0], strategy: 'bottom', altId: 2 }
        const raw = { ...other.result.alternatives[0], bias: 'bottom' }
        plan.alternatives[1] = { strategy: 'balanced', report: { unplaced: 2 } }
        plan.alternatives.push(bottom)
        plan.result.alternatives.push(raw)
        plan.jobSheets.push(other.jobSheets[0])
        const after = await tryRepack(payload, plan, deliver)
        expect(after.alternatives.map(a => a.strategy)).toEqual(['left', 'bottom'])
        expect(after.alternatives[1].altId).toBe(1)
        expect(after.alternatives[1].dxfs).toBe(bottom.dxfs)
        expect(after.result.alternatives[1]).toBe(raw)
        expect(after.jobSheets[1]).toBe(other.jobSheets[0])
        expect(plan.alternatives[2].altId).toBe(2)
    })

    it.each([{ allAlternativesInvalid: true }, { cutExportError: 'cut_geometry_unverified' }])(
        'reconstruit une série refusée avec un contrôle neuf (%o)', async error => {
            const payload = series([600, 600], 600)
            payload.engineConfig.biases = ['bottom', 'left']
            const plan = { ...error, result: { alternatives: [] }, alternatives: [], placed: 0 }
            const after = await tryRepack(payload, plan, deliver)
            expect(after.result.alternatives[0].bias).toBe('bottom')
            expect(after.placed).toBe(1200)
            expect(after.cutExportError).toBeFalsy()
            expect(after.allAlternativesInvalid).toBeFalsy()
            expect(after.alternatives).toHaveLength(1)
            const reject = result => ({ ...deliver(result), cutExportError: 'cut_geometry_unverified' })
            expect(await tryRepack(payload, plan, reject)).toBe(plan)
            expect(plan.result.alternatives).toEqual([])
        })

    it('ne force aucune association ni dépassement de stock pour récupérer un plan incomplet', async () => {
        for (const payload of [series([51, 49], 50), series([500, 500], 499)]) {
            const plan = previous(payload, payload.instance.bins[0].stock, 3)
            const assemble = vi.fn(deliver)
            expect(await tryRepack(payload, plan, assemble)).toBe(plan)
            expect(assemble).not.toHaveBeenCalled()
        }
    })

    it('reste sur le premier plan en cas de perte sur la dernière tôle', async () => {
        const payload = series([50, 50], 70)
        const before = previous(payload, 70)
        const assemble = vi.fn(result => {
            const next = deliver(result)
            next.result.alternatives[0].solution.layouts.at(-1).placed_items[0].item_id = 42
            return next
        })
        expect(await tryRepack(payload, before, assemble)).toBe(before)
        expect(assemble).toHaveBeenCalledOnce()
    })

    it.each([32, 36, 600])('traite %i références distinctes triées par rotation', async n => {
        const payload = series(Array(n).fill(1), n / 2 + 1)
        payload.parts.sort((a, b) => a.rotations[0] - b.rotations[0])
        const after = await tryRepack(payload, previous(payload, n / 2 + 1), deliver)
        expect(after.liveLayout.bins).toBe(n / 2)
        expect(after.placed).toBe(n)
        const poses = after.result.alternatives[0].solution.layouts.flatMap(l => l.placed_items)
        expect(poses.every(p => p.transformation.rotation === 180 * (p.item_id % 2))).toBe(true)
    })

    it('privilégie le motif dense même quand le stock permet un motif plus court', async () => {
        const payload = order()
        payload.instance.bins[0] = { stock: 18, shape: { data: { outer: rect(100, 100) } } }
        payload.parts = [{ id: 1, count: 60, coords: rect(22.5, 42.5), rotations: [0] }]
        const after = await tryRepack(payload, previous(payload, 18), deliver)
        expect(after.liveLayout.bins).toBe(10)
        expect(after.placed).toBe(60)
    })
})
