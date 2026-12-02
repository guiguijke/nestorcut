import { describe, expect, it } from 'vitest'
import { certifyTemplateContours, TEMPLATE_EXTRA_SPACE_MM } from '../utils/templateContours'

const square = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]
const disk = (x, y, radius, count = 132) => Array.from({ length: count }, (_, i) =>
    [x + radius * Math.cos(i * 2 * Math.PI / count), y + radius * Math.sin(i * 2 * Math.PI / count)])
const line = (a, b) => ({ type: 'LINE', pts: [...a, ...b] })
const poly = { type: 'LWPOLYLINE', closed: true, verts: square.slice(0, -1).map(p => [...p, 0]) }
const circle = { type: 'CIRCLE', c: [50, 50], r: 35 }
const point = { type: 'POINT', c: [500, 300] }

function assess(entities, coordinates = square, holes = [disk(50, 50, 35)], budget) {
    const index = new Map(entities.map((e, i) => [String(i), [e]]))
    return certifyTemplateContours({ handles: [...index.keys()], coordinates, holes }, index, budget)
}

describe('couverture des traits de coupe par les frontières du gabarit', () => {
    it('certifie une polyligne et un cercle canoniques et ignore leur POINT', () => {
        expect(assess([poly, circle, point])).toBe('certified')
        expect(TEMPLATE_EXTRA_SPACE_MM).toBeCloseTo(0.053)
    })

    it('un trait aux deux bouts sur des frontières traverse réellement le trou', () => {
        expect(assess([poly, circle, line([0, 0], [85, 50])])).toBe('distant')
    })

    it('un trait de coupe peut suivre plusieurs segments du même contour', () => {
        const subdivided = [[0, 0], [57, 0], [100, 0], ...square.slice(2)]
        expect(assess([line([0, 0], [100, 0])], subdivided, [])).toBe('certified')
    })

    it('suit un ARC traversant zéro degré dans le sens DXF', () => {
        const arc = { type: 'ARC', c: [50, 50], r: 35, a0: 315, a1: 45 }
        expect(assess([arc])).toBe('certified')
        expect(assess([{ ...arc, r: 34.8 }])).toBe('distant')
    })

    it('distingue la limite de calcul et les courbes non interprétées du trait éloigné', () => {
        expect(assess([poly, circle], square, [disk(50, 50, 35)], 150)).toBe('uncertain')
        expect(assess([{ ...poly, verts: [[0, 0, 0.02], ...poly.verts.slice(1)] }])).toBe('uncertain')
        expect(assess([{ type: 'SPLINE' }, line([0, 0], [85, 50])])).toBe('distant')
        expect(assess([point])).toBe('uncertain')
    })

    it('reste prudent entre la distance de certification et la distance de rejet', () => {
        expect(assess([line([10, 0.02], [90, 0.02])], square, [])).toBe('uncertain')
    })
})
