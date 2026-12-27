import { describe, expect, it } from 'vitest'
import { applyEdits, applyManualAction, centre, manualLayout, manualSeed, manualSolution, occupiedSlots, turned } from '../utils/manualLayout'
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
    it('suit la clé entre tôles et interdit de déplacer une voisine, même déverrouillée', () => {
        const plan = make(), sheets = structuredClone(plan.sheets)
        const action = { type: 'transfer', key: '0-0', target: 1 }
        sheets[1].items.push({ ...sheets[0].items.pop(), x: 120 })
        expect(occupiedSlots(applyManualAction(plan, sheets, action).sheets)).toEqual([1])
        expect(() => applyManualAction(plan, sheets, { ...action, target: 0 })).toThrow()
        expect(() => applyManualAction(plan, sheets, { ...action, type: 'snap' })).toThrow()
        sheets[1].items[0].x += 1
        expect(() => applyManualAction(plan, sheets, action)).toThrow()
        const transfer = () => applyEdits(plan, sheets, true, { transfer: true })
        expect(transfer().sheets[0].items).toHaveLength(0)
        sheets[1].items[1].angle = Math.PI
        expect(transfer).toThrow()
        sheets[1].items[1].angle = 0
        plan.sheets[0].items[0].locked = true
        sheets[1].items[1] = { ...plan.sheets[0].items[0] }
        expect(transfer).toThrow()
    })
    it('exige une autorisation par ajout, sans perte ni doublon au rechargement', () => {
        const plan = make(), sheets = structuredClone(plan.sheets)
        const action = { type: 'add', key: '0-0', target: 1, newKey: 'extra-0' }
        sheets[1].items.push({ ...sheets[0].items[0], key: action.newKey, x: 120 })
        const copy = applyManualAction(plan, sheets, action)
        const restore = additions => applyEdits(plan, sheets, false, { transfer: true, additions })
        expect(restore(copy.additions)).toEqual(copy)
        expect(() => restore([])).toThrow()
        expect(() => restore([...copy.additions, ...copy.additions])).toThrow()
        expect(() => restore([{ key: 'extra-0', id: '1' }])).toThrow()
        sheets[1].items[0].key = action.newKey
        expect(() => restore(copy.additions)).toThrow()
        sheets[1].items.shift()
        expect(() => restore(copy.additions)).toThrow()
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
