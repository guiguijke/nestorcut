import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { normalizePolylineArcs } from '../utils/polylineArcs'
import { readDxfEntities } from '../utils/dxfEntities'

let wasm
beforeAll(async () => {
    const dir = path.resolve(__dirname, '../../public/geometry')
    wasm = await import(pathToFileURL(path.join(dir, 'nest_geometry.js')).href)
    wasm.initSync({ module: new WebAssembly.Module(readFileSync(path.join(dir, 'nest_geometry_bg.wasm'))) })
})

const text = bytes => new TextDecoder().decode(bytes)
const binary = tags => new TextEncoder().encode([...tags, ''].join('\n'))
const dxf = (body, units = 4) => binary([0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS',
    70, units, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES', ...body, 0, 'ENDSEC', 0, 'EOF'])
const box = [[0, 0], [40, 0], [40, 40, 0.5], [0, 40]]
const vertices = ([x, y, b]) => [10, x, 20, y, ...(b ? [42, b] : [])]
const light = (points = box, closed = 1) => [0, 'LWPOLYLINE', 5, 'AA', 8, 'CUT', 62, 3,
    90, points.length, 70, closed, ...points.flatMap(vertices)]
const classic = (points = box) => [0, 'POLYLINE', 5, 'AC', 8, 'CUT', 62, 3, 66, 1, 70, 1,
    ...points.flatMap(p => [0, 'VERTEX', 8, 'CUT', ...vertices(p)]), 0, 'SEQEND']
const all = bytes => [...readDxfEntities(bytes).values()].flat()
const canonical = bytes => wasm.canonical_dxf(bytes, 0.01)

function deliver(body, units = 4) {
    const original = canonical(dxf(body, units))
    const normalized = normalizePolylineArcs(original)
    expect(normalized.changed).toBe(true)
    const source = canonical(normalized.bytes)
    expect(normalizePolylineArcs(source).bytes).toBe(source)
    const imported = JSON.parse(wasm.import_file(source, 0.01))
    expect(imported.parts).toHaveLength(1)
    const [part] = imported.parts
    const spec = {
        transforms: [{ item_id: '0', file_slug: 'ref', handles: part.handles, x: 30, y: 30, angle: 0, color: null }],
        bin_width: 250, bin_height: 180, output_unit: 'mm', add_out_shape: false, space: 2,
        cut_sources: { ref: { tol: 0.01, parts: imported.parts } },
    }
    const cut = wasm.export_dxf_sheet(['ref'], [source], JSON.stringify(spec))
    const entities = all(cut)
    const boundary = entities.pop()
    expect(boundary.type).toBe('LWPOLYLINE')
    expect(cut).toContain('\n8\nBIN_BOUNDARY\n')
    return { part, cut, entities }
}

describe('polylignes courbes des pièces', () => {
    it.each([['LWPOLYLINE', light], ['POLYLINE', classic]])('mesure et livre le vrai arc de %s', (_, make) => {
        const { part, cut, entities } = deliver(make())
        expect(part.height).toBeGreaterThanOrEqual(49.989)
        expect(part.height).toBeLessThanOrEqual(50)
        expect(entities.map(e => e.type).sort()).toEqual(['ARC', 'LINE', 'LINE', 'LINE'])
        const arc = entities.find(e => e.type === 'ARC')
        expect(arc.c).toEqual([50, 55])
        expect(arc.r).toBe(25)
        expect(arc.a0).toBeCloseTo(36.869897646, 7)
        expect(arc.a1).toBeCloseTo(143.130102354, 7)
        expect(cut.replaceAll('\r', '').match(/\n8\nCUT\n62\n3\n/g)).toHaveLength(4)
    })

    it.each([1, -1])('referme un disque avec les deux demi-cercles signés %s', b => {
        const { part, entities } = deliver(light([[0, 0, b], [40, 0, b]]))
        expect([part.width, part.height]).toEqual([40, 40])
        expect(entities).toHaveLength(2)
        for (const e of entities) {
            expect(e.type).toBe('ARC')
            expect(e.c).toEqual([50, 30])
            expect(e.r).toBe(20)
            expect((e.a1 - e.a0 + 360) % 360).toBeCloseTo(180, 8)
        }
    })

    it.each([2, -2])('conserve les arcs de plus de 180° (%s)', b => {
        const result = normalizePolylineArcs(canonical(dxf(light([[0, 0, b], [40, 0]], 0))))
        const [arc] = all(canonical(result.bytes))
        expect(arc.c).toEqual([20, b > 0 ? -15 : 15])
        expect(arc.r).toBe(25)
        expect((arc.a1 - arc.a0 + 360) % 360).toBeCloseTo(253.73979529, 7)
    })

    it('décompose après mise en mm et conversion du repère objet en repère monde', () => {
        const points = [[0, 0], [1, 0], [1, 1, 0.5], [0, 1]]
        const { entities } = deliver([...light(points), 210, 0, 220, 0, 230, -1], 1)
        const arc = entities.find(e => e.type === 'ARC')
        expect(arc.c[0]).toBeCloseTo(30 - 12.7, 7)
        expect(arc.c[1] + arc.r).toBeCloseTo(30 + 1.25 * 25.4, 7)
        expect(arc.a0).toBeCloseTo(36.869897646, 7)
    })

    it('ne change pas les poignées, octets ni propriétés des autres tracés', () => {
        const mark = [0, 'LINE', 5, 'AB', 8, 'ETCH', 10, 3, 20, 7, 11, 42, 21, 8]
        const input = dxf([...light(), ...mark])
        const saved = input.slice()
        const normalized = normalizePolylineArcs(input)
        expect(input).toEqual(saved)
        expect(text(normalized.bytes)).toContain(text(binary(mark)))
        const handles = all(normalized.bytes).map(e => e.handle)
        expect(handles).toEqual(['AA', 'AC', 'AD', 'AE', 'AB'])
        expect(new Set(handles).size).toBe(5)
    })

    it('réattribue les poignées du perçage avec le contour extérieur après conversion', () => {
        const hole = classic([[10, 20, -1], [30, 20, -1]])
        const { part, entities } = deliver([...light(), ...hole])
        expect(part.holes).toHaveLength(1)
        expect(part.handles).toHaveLength(6)
        expect(entities).toHaveLength(6)
        const circle = entities.filter(e => e.type === 'ARC' && e.r === 10)
        expect(circle.map(e => e.c)).toEqual([[50, 50], [50, 50]])
    })

    it('ne prend pas une coordonnée 42, un zéro ou un sommet final ouvert pour un arc', () => {
        for (const points of [[[0, 0], [1, 42]], [[0, 0], [2, 0, 1]]]) {
            const src = dxf(light(points, 0))
            const result = normalizePolylineArcs(src)
            expect(result.changed).toBe(false)
            expect(result.bytes).toBe(src)
        }
    })

    it.each([
        [...light(), 210, 1],
        [...light(), 38, 1],
        [...light(), 42, 'NaN'],
        light([[0, 0, 1], [0, 0]]),
        light([[0, 0, 1], [0.01, 0]]),
        light([[0, 0, 1], [50000000, 0, 1]]),
        light([[0, 0, 1e-14], [10, 0]]),
        classic().slice(0, -2),
    ])('refuse une polyligne ambiguë ou un arc que le lecteur ne sait pas conserver (%#)', (...body) => {
        expect(() => normalizePolylineArcs(dxf(body))).toThrow('unsupported_polyline_arc')
    })
})
