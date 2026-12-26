import { describe, expect, it } from 'vitest'
import { packSeries } from '../composables/seriesRepack.js'
import { bbox, ringDist, rotateRing } from '../composables/structureClient.js'

const gap = 2.1
const step = (w, foot = 25) => [[0, 0], [w, 0], [w, foot], [30, foot], [30, 54], [0, 54], [0, 0]]
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
function part(id, coords, count, rotations) {
    const base = rotations[0]
    const other = rotations.find(r => (r - base) % 180 !== 0)
    const [x0, y0, x1, y1] = bbox(rotateRing(coords, base))
    return { id, coords, rotations, base, other, count, width: x1 - x0, height: y1 - y0, turn: other != null }
}

function steps(amounts) {
    return amounts.flatMap((counts, i) => counts.map((n, k) =>
        part(i * counts.length + k, step(48 + 2 * k), n, [180 * i])))
}

function check(parts, width, height, stock, expected, bias = 'left') {
    const original = structuredClone(parts)
    const series = packSeries(parts, width, height, gap, stock, bias)
    expect(parts).toEqual(original)
    expect(series).not.toBeNull()
    const sheets = series.flatMap(({ copies, sheets }) => Array(copies).fill(sheets).flat())
    expect(sheets).toHaveLength(expected)
    const counts = new Map(parts.map(p => [p, 0]))
    for (const sheet of sheets) {
        expect(sheet.length).toBeGreaterThan(0)
        const rings = []
        const valid = sheet.every(({ part: p, x, y, turned, rotation }) => {
            counts.set(p, counts.get(p) + 1)
            const angle = rotation ?? (turned ? p.other : p.base)
            const ring = rotateRing(p.coords, angle)
            const [x0, y0, x1, y1] = bbox(ring)
            rings.push(ring.map(([a, b]) => [x + a - x0, y + b - y0]))
            return p.rotations.includes(angle) && x >= 0 && y >= 0 &&
                x + x1 - x0 <= width + 1e-8 && y + y1 - y0 <= height + 1e-8
        })
        expect(valid).toBe(true)
        const separated = rings.every((a, i) => rings.slice(i + 1).every(b => ringDist(a, b) >= gap - 1e-8))
        expect(separated).toBe(true)
    }
    expect([...counts.values()]).toEqual(parts.map(p => p.count))
    return sheets
}

describe('Séries mixtes sur une même tôle', () => {
    it('replie les petites séries en rangées après épuisement de la recherche par blocs', () => {
        const parts = [part('barre', rect(98, 17), 20, [0])]
        const sheets = check(parts, 99.9, 99.9, 4, 4)
        expect(sheets.every(s => s.length === 5)).toBe(true)
        expect(packSeries(parts, 99.9, 99.9, gap, 3, 'left')).toBeNull()
    })

    it('prévoit assez de rangées selon le pas de la référence la plus large', () => {
        const parts = Array.from({ length: 6 }, (_, i) =>
            part(i, rect(99 + 0.2 * i, 63), [186, 162, 252][i % 3], [0]))
        const sheets = check(parts, 422.9, 339.9, 60, 60)
        expect(sheets.every(s => s.length === 20)).toBe(true)
    })

    it.each([10, 25])('équilibre les largeurs de duos emboîtés avec un stock de %i', stock => {
        const sheets = check(steps([[120, 80, 100], [120, 80, 100]]), 422.9, 339.9, stock, 10)
        expect(sheets.every(s => s.length === 60)).toBe(true)
        expect(sheets.some(s => new Set(s.map(p => p.part.id)).size >= 4)).toBe(true)
    })

    it('sature les profils rares avant les profils compatibles avec plusieurs partenaires', () => {
        check(steps([[140, 80, 80], [40, 130, 130]]), 422.9, 339.9, 10, 10)
    })

    it('préserve les restes et les références dans le désordre', () => {
        const types = steps([[119, 80, 100], [120, 80, 100]])
        check([types[4], types[5], types[2], types[0], types[3], types[1]], 422.9, 339.9, 10, 10)
    })

    it('respecte les rotations imposées, le stock et le jeu', () => {
        const types = steps([[120, 80, 100], [120, 80, 100]])
        expect(packSeries(types, 422.9, 339.9, gap, 9, 'left')).toBeNull()
        expect(packSeries(types, 422.9, 339.9, 5, 10, 'left')).toBeNull()
        const locked = types.map(p => part(p.id, p.coords, p.count, [0]))
        expect(packSeries(locked, 422.9, 339.9, gap, 10, 'left')).toBeNull()
    })

    it('conserve les références de profils identiques et le jeu perpendiculaire aux biseaux', () => {
        const trace = [[0, 0], [6, 0], [12, 20], [0, 20], [0, 0]]
        const partner = [[0, 0], [14, 0], [14, 20], [6, 20], [0, 0]]
        const types = [
            part('a', trace, 23, [0]), part('b', trace, 13, [0]),
            part('c', partner.map(([x, y]) => [x - 81, y + 31]), 36, [0]),
        ]
        check(types, 144, 131, 1, 1)
        expect(packSeries(types, 143.5, 131, gap, 1, 'left')).toBeNull()
    })

    it.each([0, 90])('assemble les rectangles complémentaires à %i°', angle => {
        const types = [66, 61, 55, 32, 37, 43].map((w, i) =>
            part(i, rect(w, 55), [93, 81, 66][i % 3], [angle]))
        const sheets = check(types, angle ? 341.9 : 406.9, angle ? 406.9 : 341.9, 10, 10, 'bottom')
        expect(sheets.every(s => s.length === 48)).toBe(true)
    })

    it.each([0, 90])('empile des rangées de profondeurs différentes à %i°', angle => {
        const types = [41, 69].flatMap(h => [66, 32, 61, 37].map((w, i) =>
            part(h + '-' + i, rect(w, h), i < 2 ? 67 : 53, [angle])))
        const sheets = check(types, angle ? 341.9 : 406.9, angle ? 406.9 : 341.9, 10, 10)
        expect(sheets.every(s => s.length === 48 && new Set(s.map(p => p.part.id.split('-')[0])).size === 2)).toBe(true)
    })

    it('combine trois hauteurs et des quantités complémentaires irrégulières', () => {
        const types = [44, 54, 67].flatMap(h => [66, 32, 61, 37].map((w, i) =>
            part(h + '-' + i, rect(w, h), (i < 2) === (h !== 54) ? 47 : 33, [0])))
        const sheets = check(types, 406.9, 341.9, 10, 10)
        expect(sheets.every(s => s.length === 48 && new Set(s.map(p => p.part.height)).size === 3)).toBe(true)
    })
})
