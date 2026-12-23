import { describe, expect, it } from 'vitest'
import { applyEdits, centre, manualLayout, manualSeed, manualSolution, turned } from '../utils/manualLayout'
import { manualLabels } from '../utils/manualLabels'
import { LOCALES } from '../utils/i18n'

const payload = {
    requestedSpace: 1, requestedEdge: 3, edgeShift: 2,
    parts: [{ id: 0, coords: [[100, -23], [120, -23], [120, 27], [100, 27]], holes: [], rotations: [0, 90] }],
}
const fetched = { files: [{ slug: 'x', count: 2, name: 'local', geometry: 'ignored' }], params: {}, localConfig: {} }
const layout = { placed_items: [{ item_id: 0, transformation: { rotation: 0, translation: [10, 55] } }] }
const solution = { layouts: [layout, { ...layout, edgeReal: true }] }
const seed = settings => manualSeed(fetched, settings, { alternatives: [{ solution }] }, s => s.layouts)
const option = seed(payload).options[0]
const make = () => manualLayout({ payload, fileNames: {} }, option, () => [500, 300])

describe('copie du plan', () => {
    it('décrit la commande sans stocker les géométries ni décaler deux fois la tôle', () => {
        expect(seed(payload).input.files).toEqual([{ slug: 'x', count: 2 }])
        expect(option.map(s => s.poses[0])).toEqual([[0, 0, 12, 57], [0, 0, 10, 55]])
        const plan = make()
        expect(plan.edge).toBe(3)
        expect(manualSolution(plan, option).alternatives[0].solution.layouts.every(l => l.edgeReal)).toBe(true)
    })
    it('tourne sur place malgré une origine décentrée', () => {
        const part = payload.parts[0], p = make().sheets[0].items[0]
        expect(centre(part, turned(part, p, 90))).toEqual(centre(part, p))
    })
    it('refuse une perte, une duplication ou une autre affectation de tôle', () => {
        const plan = make()
        expect(() => applyEdits(plan, [])).toThrow()
        expect(() => applyEdits(plan, [...plan.sheets].reverse())).toThrow()
        const sheets = structuredClone(plan.sheets)
        sheets[0].items.push(sheets[0].items[0])
        expect(() => applyEdits(plan, sheets)).toThrow()
    })
    it('refuse les déplacements de verrous et ignore toute substitution de la géométrie', () => {
        const plan = make()
        plan.sheets[0].items[0].locked = true
        const sheets = structuredClone(plan.sheets)
        sheets[0].width = 2000
        sheets[1].items[0].x += 10
        expect(applyEdits(plan, sheets).sheets[0].width).toBe(500)
        sheets[0].items[0].x += 0.001
        expect(() => applyEdits(plan, sheets)).toThrow()
        sheets[0].items[0].locked = false
        expect(() => applyEdits(plan, sheets)).toThrow()
    })
    it('écarte les dossiers non gérés', () => {
        for (const extra of [{ shapedSheets: [{}] }, { requestedEdge: -1 }, { maxFill: {} },
            { leadInReserve: [{}] }, { parts: [{ block: true }] }]) expect(seed({ ...payload, ...extra })).toBeNull()
    })
    it('couvre chaque langue du site', () => {
        for (const lang of LOCALES) {
            expect(Object.keys(manualLabels[lang])).toEqual(Object.keys(manualLabels.fr))
            expect(Object.values(manualLabels[lang]).every(s => s.trim())).toBe(true)
        }
    })
})
