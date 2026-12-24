import { describe, expect, it } from 'vitest'
import { checkCutClearance } from '../utils/cutClearance.js'

const rect = (x, y, X, Y) => [[x, y], [X, y], [X, Y], [x, Y]]
const poly = (points, layer = 'cut') => ['LWPOLYLINE', 8, layer, 90, points.length, 70, 1,
    ...points.flatMap(([x, y]) => [10, x, 20, y])]
const circle = (x, y, r) => ['CIRCLE', 8, 'cut', 10, x, 20, y, 40, r]
const frame = rect(0, 0, 100, 100)
function sheet(items, boundary = frame, zones = []) {
    const entities = [...items.flat(), poly(boundary, 'BIN_BOUNDARY'), ...zones.map(z => poly(z, 'FORBIDDEN_ZONE'))]
    return {
        dxf: {
            content: [0, 'SECTION', 2, 'ENTITIES',
                ...entities.flatMap(([type, ...body], i) => [0, type, 5, i + 1, ...body]), 0, 'ENDSEC', 0, 'EOF'].join('\n'),
            cutCounts: items.map(p => p.length),
        },
        transforms: items.map(() => ({ file_slug: 'file' })),
    }
}
function check(sheets, requestedSpace = 2, requestedEdge = 2, shapes = null) {
    const report = { smallestGapMm: 1.999, verifyStatus: 'measured', overlapFree: true, insideSheet: true, spacingOk: true }
    const valid = checkCutClearance(report, sheets.map(s => s.dxf), sheets, { requestedSpace, requestedEdge }, shapes)
    return valid ? report : null
}

describe('contrôle des tracés livrés', () => {
    it('sépare le jeu dans un trou, les copies, le bord et les tôles', () => {
        const a = sheet([[circle(10, 10, 8)]])
        const b = sheet([[poly(rect(5, 5, 95, 95), 'BIN_BOUNDARY'), circle(50, 50, 20)], [circle(50, 50, 17)]])
        expect(check([a, a]).cutClearance).toMatchObject({ status: 'measured', gapMm: null, pair: null, edgeMm: 2 })
        expect(check([a, b], 3)).toMatchObject({
            smallestGapMm: 3, edgeGapMm: 2, cutClearance: { pair: { sheet: 2 }, edge: { sheet: 1 } },
        })
        expect(check([a, b], 3.000001)).toBeNull()
        expect(check([a, b], 3, 2.000001)).toBeNull()
    })

    it('sépare la zone interdite de la marge extérieure, même en présence d’une entaille', () => {
        const item = [[poly(rect(20, 40, 37, 60))]]
        const zone = rect(40, 40, 60, 60)
        const closed = sheet(item, frame, [zone])
        expect(check([closed], 2, 10).cutClearance).toMatchObject({ edgeMm: 20, zoneMm: 3 })
        expect(check([closed], 3.000001, -1)).toBeNull()
        const notch = sheet(item, [[0, 0], [100, 0], [100, 100], [60, 100], [60, 40], [40, 40], [40, 100], [0, 100]])
        const shapes = [{ engineShape: { outer: frame, inner: [rect(40, 40, 60, 105)] } }]
        for (const edge of [2, 2.1, 10]) {
            expect(check([notch], 2, edge, shapes).cutClearance).toMatchObject({ edgeMm: 20, zoneMm: 3 })
        }
        expect(check([notch], 3.000001, 0, shapes)).toBeNull()
    })

    it('préserve le signe du dépassement et signale une profondeur inconnue', () => {
        const items = [[poly(rect(-2, 5, 5, 10))]]
        expect(check([sheet(items)], 2, -2).cutClearance.edgeMm).toBe(-2)
        expect(check([sheet(items)], 2, -1.999999)).toBeNull()
        const triangle = sheet(items, [[0, 0], [100, 0], [0, 100]])
        expect(check([triangle], 2, -2).cutClearance.edgeMm).toBeNull()
    })

    it('ne certifie aucune distance partielle et écarte les infractions déjà prouvées', () => {
        const unknown = [['ELLIPSE', 10, 50, 20, 50, 11, 5, 21, 0, 40, 0.5]]
        const cuts = sheet([[circle(10, 10, 5)], [circle(22, 10, 5)], unknown])
        expect(check([cuts]).cutClearance).toMatchObject({ status: 'unavailable', gapMm: null, pair: null, edgeMm: null })
        expect(check([cuts], 2.000001)).toBeNull()
    })
})
