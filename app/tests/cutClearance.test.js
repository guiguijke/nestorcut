import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { checkCutClearance } from '../utils/cutClearance.js'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'

// Le pont worker seul est remplacé. Le rapport et le DXF viennent du WASM livré.
vi.mock('../composables/geometryClient', async () => {
    const geo = await import('../../public/geometry/nest_geometry.js')
    geo.initSync({ module: new WebAssembly.Module(readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url))) })
    return {
        geoExportSvgSheet: async spec => geo.export_svg_sheet(JSON.stringify(spec)),
        geoComputeReport: async spec => JSON.parse(geo.compute_report(JSON.stringify(spec))),
        geoExportDxfSheet: async (slugs, sources, spec) => {
            const [counts, content] = JSON.parse(geo.export_checked_dxf_sheet(slugs,
                sources.map(s => new Uint8Array(s)), JSON.stringify({ ...spec, with_cut_counts: true })))
            return { counts, content }
        },
    }
})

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
    it('détecte une traversée dans un trou après des contacts sur deux paires de poses', () => {
        const cuts = sheet([
            [poly(rect(2, 2, 5, 5))], [poly(rect(5, 2, 8, 5))],
            [poly(rect(20, 20, 40, 40)), poly(rect(24, 24, 36, 36))],
            [poly([[24, 28], [30, 25], [36.02, 30], [30, 35]])],
        ])
        const report = { smallestGapMm: 0 }
        expect(checkCutClearance(report, [cuts.dxf], [cuts], { requestedSpace: 0 })).toBe(false)
        expect(report.cutClearance).toMatchObject({
            status: 'rejected', reason: 'segment_crossing', gapMm: 0, edgeMm: 2,
            pair: { sheet: 1, first: 3, second: 4, a: [36, expect.any(Number)] },
        })
    })

    it.each(['mm', 'inch'])('distingue un sommet sur une diagonale et une pénétration en %s', outputUnit => {
        const valid = y => {
            const cuts = sheet([
                [poly([[1, 2], [10, 11], [1, 11]])],
                [poly([[1.2, y], [9, 1], [9, 2]])],
            ])
            return checkCutClearance({}, [cuts.dxf], [cuts], { requestedSpace: 0, outputUnit })
        }
        expect(valid(2.2)).toBe(true)
        expect(valid(2.200000000000001)).toBe(false)
    })

    it('continue dans les autres branches après le contact d’un contour tessellé', () => {
        const ring = Array.from({ length: 48 }, (_, i) => {
            const angle = i * Math.PI / 24
            return [50 + 10 * Math.cos(angle), 50 + 10 * Math.sin(angle)]
        })
        const test = right => check([sheet([
            [poly(rect(30, 30, 70, 70)), poly(ring)], [poly([[40, 50], [50, 45], [right, 50.1], [50, 55]])],
        ])], 0)
        expect(test(59).cutClearance.gapMm).toBe(0)
        expect(test(60)).toBeNull()
    })

    it('accepte les bords partagés, les contacts de sommets, les traits ouverts et les tangences', () => {
        const cuts = sheet([
            [poly(rect(5, 5, 35, 35)), poly(rect(10, 10, 30, 30))],
            [poly([[10, 20], [20, 10], [30, 20], [20, 30]])],
            [poly(rect(35, 5, 45, 35))],
            [circle(50, 20, 5)],
            [['LINE', 10, 40, 20, 10, 11, 48, 21, 10]],
        ])
        expect(check([cuts], 0).cutClearance).toMatchObject({ status: 'measured', gapMm: 0 })
    })

    function runPair(points, x, y, host = [points]) {
        const close = ring => [...ring, ring[0]]
        const sources = {}
        const parts = [host, [points]].map(([outer, ...holes], id) => {
            const file_slug = 'part' + id
            const rings = [outer, ...holes]
            const handles = rings.map((_, i) => 'A' + i)
            const source = [0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
                ...rings.flatMap((ring, i) => [0, 'LWPOLYLINE', 5, handles[i], ...poly(ring).slice(1)]), 0, 'ENDSEC', 0, 'EOF', '']
            sources[file_slug] = new TextEncoder().encode(source.join('\n'))
            return { id, file_slug, handles, coords: close(outer), holes: holes.map(close), count: 1, color: '#ffffff' }
        })
        const payload = {
            problem: 'bpp', requestedSpace: 0, engineConfig: { min_item_separation: 0 },
            instance: { name: 'cut', bins: [{ id: 0, cost: 1, stock: 1,
                shape: { type: 'polygon', data: { outer: close(frame) } } }], items: parts.map(({ id }) => ({ id, demand: 1 })) },
            parts,
        }
        return assembleBrowserArtifacts({
            result: { problem: 'bpp', alternatives: [{ seed: 1, solution: { layouts: [{
                container_id: 0, placed_items: [[2, 2], [x, y]].map((translation, item_id) =>
                    ({ item_id, transformation: { rotation: 0, translation } })),
            }] } }] },
            payload, sources, jobSlug: 'test', manual: true,
        })
    }

    it('ne livre pas un DXF dont les segments se traversent sous le seuil de surface', async () => {
        const tri = [[0, 0], [10, 0], [0, 10]]
        expect((await runPair(tri, 12, 2.02)).alternatives[0].dxfs).toHaveLength(1)
        // Triangle commun de 0,03 × 0,03 / 2 mm².
        expect(await runPair(tri, 11.95, 2.02)).toMatchObject({ alternatives: [], cutExportError: 'cut_geometry_unverified' })
    })

    it('écarte un insert qui mord sur la paroi tout en touchant les deux autres bords du trou', async () => {
        const host = [rect(0, 0, 20, 20), rect(5, 5, 15, 15)]
        const run = x => runPair(rect(0, 0, 7, 10), x, 7, host)
        for (const x of [7, 7.0001]) expect((await run(x)).alternatives[0].dxfs).toHaveLength(1)
        expect(await run(6.9999)).toMatchObject({ alternatives: [], cutExportError: 'cut_geometry_unverified' })
    })

    it('écarte 0,001 mm² de recouvrement entre carrés alignés sans refuser leur contact', async () => {
        const square = rect(0, 0, 10, 10)
        expect((await runPair(square, 12, 2)).alternatives[0].dxfs).toHaveLength(1)
        expect(await runPair(square, 11.9999, 2)).toMatchObject({ alternatives: [], cutExportError: 'cut_geometry_unverified' })
        const cuts = sheet([[poly(rect(2, 2, 12, 12))], [poly(rect(11.9999, 2, 21.9999, 12))]])
        const report = {}
        expect(checkCutClearance(report, [cuts.dxf], [cuts], { requestedSpace: 0 })).toBe(false)
        expect(report.cutClearance).toMatchObject({
            status: 'rejected', reason: 'segment_overlap', gapMm: 0, pair: { sheet: 1, first: 1, second: 2 },
        })
    })

    it('distingue la matière du vide quel que soit le sens du trou et de la pièce', () => {
        for (const hole of [rect(10, 10, 20, 20), rect(10, 10, 20, 20).reverse()]) {
            for (const reverse of [true, false]) {
                const test = points => check([sheet([
                    [poly(rect(5, 5, 25, 25)), poly(hole)],
                    [poly(reverse ? points.reverse() : points)],
                ])], 0)
                expect(test(rect(10, 10, 20, 20)).cutClearance.gapMm).toBe(0)
                expect(test(rect(10, 12, 15, 17)).cutClearance.gapMm).toBe(0)
                expect(test(rect(9.9999, 12, 10, 17))).toBeNull()
                expect(test(rect(10.0001, 10, 17.0001, 20)).cutClearance.gapMm).toBe(0)
                expect(test(rect(9.9999, 10, 16.9999, 20))).toBeNull()
            }
        }
    })

    it('distingue un bord oblique partagé et un recouvrement de même côté', () => {
        const a = poly([[10, 10], [20, 20], [10, 20]])
        const test = point => check([sheet([[a], [poly([[18, 18], [12, 12], point])]])], 0)
        expect(test([18, 12]).cutClearance.gapMm).toBe(0)
        expect(test([12, 18])).toBeNull()
    })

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
