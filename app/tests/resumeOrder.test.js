import { describe, expect, it, vi } from 'vitest'
import { competeWithPrevious } from '../composables/resumeOrder'
import { maxFillCounts } from '../utils/maxFillReport.js'

const parts = [
    { id: 0, file_slug: 'a', count: 1 },
    { id: 1, file_slug: 'b', count: 2 },
    { id: 2, file_slug: 'c', count: 2 },
]
const fiches = [
    { slug: 'a', partIds: [0], proportion: 1, priority: 2 },
    { slug: 'b', partIds: [1], proportion: 2, priority: 1 },
]
const poses = counts => counts.flatMap((n, id) => Array.from({ length: n }, (_, i) => [id, 0, 0, i * 10, id * 20]))
const prior = counts => ({ from: 'old', items: poses(counts), strategy: 'left', formats: [0] })
const payload = { parts, instance: { bins: [{ stock: 1 }] }, maxFill: { fiches, exact: false } }

function assembled(counts, overrides = {}) {
    const layouts = [{ placed_items: poses(counts).map(([item_id]) => ({ item_id })) }]
    const maxFill = maxFillCounts({ layouts, parts, maxFill: payload.maxFill })
    return {
        placed: counts.reduce((x, y) => x + y, 0),
        alternatives: [{
            strategy: 'left', layoutCount: 1, dxfs: ['cut'],
            report: { maxFill, unplaced: maxFill.unplaced, sheetAreaMm2: 10000,
                insideSheet: true, spacingOk: true, overlapFree: true, verifyStatus: 'measured', ...overrides },
        }],
        liveLayout: { items: poses(counts) }, jobSheets: [['sheet']], result: { alternatives: [{ solution: { layouts } }] },
    }
}

describe('remise en concurrence des poses précédentes', () => {
    it('préfère la chute réutilisable de 120 × 120 à la bande de 40 × 500 et laisse les égalités à la recherche libre', async () => {
        const counts = [1, 2, 2]
        const withCut = (width, height, reusable) => {
            const areaMm2 = width * height
            const plan = assembled(counts, { sheetAreaMm2: 250000, sheets: [{ offcut: { areaMm2, reusable } }] })
            plan.alternatives[0].offcut = { area: areaMm2 }
            return plan
        }
        const strip = withCut(40, 500, false)
        const square = withCut(120, 120, true)
        for (const [free, candidate, status] of [
            [strip, square, 'kept'], [square, strip, 'outscored'],
            [square, withCut(120, 120, true), 'outscored'],
            [assembled(counts), strip, 'outscored'],
        ]) {
            const out = await competeWithPrevious(free, prior(counts), payload, async () => candidate)
            expect(out.reoptimization.candidate).toBe(status)
            expect(out.alternatives[0]).toBe((status === 'kept' ? candidate : free).alternatives[0])
        }
    })

    it('écarte une ancienne commande insuffisante et ne surimpose jamais son plan', async () => {
        const free = assembled([1, 2, 2])
        const assemble = vi.fn()
        const out = await competeWithPrevious(free, prior([5, 6, 1]), payload, assemble)
        expect(assemble).not.toHaveBeenCalled()
        expect(out.reoptimization.candidate).toBe('insufficient')
        expect(out.alternatives).toBe(free.alternatives)
    })

    it('écarte les reprises partielles qui sacrifient une référence ou ne battent pas toutes les variantes', async () => {
        const fixed = { ...payload, maxFill: null }
        const free = assembled([0, 0, 2], { unplaced: 3 })
        const assemble = vi.fn()
        const check = async (counts, fixedIncrease = true) => {
            const out = await competeWithPrevious(free, { ...prior(counts), fixedIncrease }, fixed, assemble)
            expect(out.reoptimization.candidate).toBe('insufficient')
            expect(out.alternatives).toBe(free.alternatives)
        }
        await check([1, 2, 1])
        await check([1, 1, 2], false)
        free.alternatives.push(assembled([1, 1, 2], { unplaced: 1 }).alternatives[0])
        await check([1, 1, 2])
        expect(assemble).not.toHaveBeenCalled()
    })

    it('retient 91/91 face à 89/91 à stratégie différente sans dédoubler les onglets ni mélanger les exports', async () => {
        const fixed = { parts: [{ id: 0, count: 91 }], instance: payload.instance }
        const free = assembled([89], { unplaced: 2 })
        free.alternatives[0].dxfs = [{ fileName: 'job_alt0_part_1.dxf', content: 'left' }]
        const resume = { ...prior([92]), strategy: 'grid' }
        const run = () => competeWithPrevious(free, resume, fixed, async () => assembled([91], { unplaced: 0 }))
        expect((await run()).placed).toBe(91)
        free.alternatives.push({ ...assembled([88], { unplaced: 3 }).alternatives[0], strategy: 'grid', altId: 1 })
        free.result.alternatives.push({ strategy: 'grid' })
        free.jobSheets.push(['grid'])
        const out = await run()
        expect(out.placed).toBe(91)
        expect(out.alternatives.map(a => a.strategy)).toEqual(['grid', 'left'])
        expect(out.alternatives[1].altId).toBe(1)
        expect(out.alternatives[1].dxfs).toEqual([{ fileName: 'job_alt1_part_1.dxf', content: 'left' }])
        expect(out.result.alternatives[1]).toBe(free.result.alternatives[0])
        expect(out.jobSheets[1]).toBe(free.jobSheets[0])
        expect(free.alternatives[0].dxfs[0].fileName).toBe('job_alt0_part_1.dxf')
    })

    it('retient 91/101 face à 89/101 à stratégie différente et rejette un bilan incohérent', async () => {
        const fixed = { parts: [{ id: 0, count: 101 }], instance: payload.instance }
        const free = assembled([89], { unplaced: 12 })
        const resume = { ...prior([91]), strategy: 'grid', fixedIncrease: true }
        const run = unplaced => competeWithPrevious(free, resume, fixed, async () => assembled([91], { unplaced }))
        const out = await run(10)
        expect(out.placed).toBe(91)
        expect(out.alternatives[0].strategy).toBe('grid')
        expect(out.alternatives[0].report.unplaced).toBe(10)
        expect((await run(0)).reoptimization.candidate).toBe('invalid')
    })

    it('élague chaque classe selon le nouveau nombre de lots en proportions exactes', async () => {
        const exact = { ...payload, maxFill: { fiches, exact: true } }
        const out = await competeWithPrevious(assembled([1, 2, 2]), prior([4, 5, 3]), exact, async result => {
            const ids = result.alternatives[0].solution.layouts[0].placed_items.map(p => p.item_id)
            expect(ids).toEqual([0, 0, 1, 1, 1, 1, 2, 2])
            return assembled([2, 4, 2])
        })
        expect(out.reoptimization.candidate).toBe('kept')
        expect(out.placed).toBe(8)
    })

    it('donne la priorité aux copies complètes de la première fiche classée avant le surplus total', async () => {
        const free = assembled([2, 5, 2])
        const out = await competeWithPrevious(free, prior([7, 4, 2]), payload, async () => assembled([7, 4, 2]))
        expect(out.reoptimization.candidate).toBe('outscored')
        expect(out.alternatives).toBe(free.alternatives)
    })

    it('n’essaie jamais une tôle absente du stock ni un décalage non fini', async () => {
        const free = assembled([1, 2, 2])
        const assemble = vi.fn()
        for (const data of [{ formats: [0, 0] }, { formats: [7] }, { items: [[0, 0, 0, NaN, 0]] }]) {
            const out = await competeWithPrevious(free, { ...prior([4, 5, 3]), ...data }, payload, assemble)
            expect(out.reoptimization.candidate).toBe('invalid')
            expect(out.alternatives).toBe(free.alternatives)
        }
        expect(assemble).not.toHaveBeenCalled()
    })

    it('préserve la solution libre en cas de problème de vérification ou de DXF du candidat', async () => {
        const free = assembled([1, 2, 2])
        for (const assemble of [
            async () => assembled([4, 6, 2], { spacingOk: false }),
            async () => assembled([4, 6, 2], { verifyStatus: 'skipped' }),
            async () => assembled([4, 6, 2], { edgeOk: false }),
            async () => ({ ...assembled([4, 6, 2]), cutExportError: 'cut_geometry_unverified' }),
            async () => { throw new Error('DXF') },
        ]) {
            const out = await competeWithPrevious(free, prior([4, 6, 2]), payload, assemble)
            expect(out.alternatives).toBe(free.alternatives)
            expect(out.reoptimization.candidate).toBe('invalid')
        }
    })
})
