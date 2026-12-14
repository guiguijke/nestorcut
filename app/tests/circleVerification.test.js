import { describe, expect, it, vi } from 'vitest'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'
import { hydrateLocalItem } from '../composables/localHydrate'
import { applyCircleVerification, hasOnlyCertifiedDisks, measureSolidDiskSheet, placedCircularParts, verifyStoredCircles } from '../utils/circleVerification'
import { entityIndexOf } from '../utils/dxfEntities'
import { edgeReportModel } from '../utils/overhangView'

vi.mock('../composables/geometryClient', () => ({
    geoExportSvgSheet: vi.fn(async () => '<svg/>'),
    geoComputeReport: vi.fn(async () => ({
        per_sheet: [], totals: null,
        verify: { overlapFree: true, spacingOk: true, smallestGapMm: 0.02 },
    })),
    geoExportDxfSheet: vi.fn(async () => 'synthetic DXF'),
}))

const circleEntity = (h, x, y, r) => `0\nCIRCLE\n5\n${h}\n8\n0\n10\n${x}\n20\n${y}\n40\n${r}\n`
const drawing = (units, ...entities) => [
    '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n', units,
    '\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n', ...entities, '0\nENDSEC\n0\nEOF\n',
].join('')
const ring = (x, y, r) => Array.from({ length: 41 }, (_, i) => {
    const theta = i * Math.PI / 20
    return [x + r * Math.cos(theta), y + r * Math.sin(theta)]
})
const green = { overlapFree: true, spacingOk: true, smallestGapMm: 0.1, verifyStatus: 'measured' }
const disk = (x, y, r = 10) => ({ x, y, r, holes: [] })

describe('écart physique d’une tôle de disques pleins', () => {
    const stock = { outer: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]] }
    const conservative = { ...green, insideSheet: true, shapeVerified: true, spacingOk: false, smallestGapMm: 0.006,
        partsOutsideOutline: 0, zoneViolations: 0, zonesChecked: 0, duplicatePoses: 0 }

    it('mesure les cercles et le bord fini pour départager jeu réel et marge polygonale', () => {
        const measure = (a, b) => measureSolidDiskSheet(conservative, [a, b], 2, stock, 0.1)
        expect(measure(disk(20, 20), disk(40.102, 20)))
            .toMatchObject({ spacingOk: true, smallestGapMm: 0.102, minDistToOutlineMm: 10 })
        expect(measure(disk(20, 20), disk(40.075, 20)))
            .toMatchObject({ spacingOk: false, overlapFree: true, smallestGapMm: 0.075 })
        expect(measure(disk(20, 20), disk(40.095, 20)))
            .toMatchObject({ spacingOk: false, smallestGapMm: 0.095 })
        expect(measure(disk(10.075, 20), disk(40.102, 20)))
            .toMatchObject({ spacingOk: false, smallestGapMm: 0.075, minDistToOutlineMm: 0.075 })
        expect(measure(disk(9.95, 20), disk(40.102, 20)))
            .toMatchObject({ spacingOk: false, insideSheet: false, partsOutsideOutline: 1, smallestGapMm: -0.05 })
        expect(measure(disk(20, 20), disk(39.95, 20)))
            .toMatchObject({ spacingOk: false, overlapFree: false, smallestGapMm: 0 })
    })

    it('garde le verdict précédent si les poses, la tôle ou les contrôles ne sont pas tous vérifiés', () => {
        const circles = [disk(20, 30), disk(42, 30)]
        for (const flags of [{ verifyStatus: 'skipped' }, { zoneViolations: 1 }, { duplicatePoses: 1 }, { shapeVerified: false },
            { insideSheet: false }, { overlapFree: false }, { zonesChecked: 1 }, { edgeOk: false }]) {
            const report = { ...conservative, ...flags }
            expect(measureSolidDiskSheet(report, circles, 2, stock, 0.1)).toBe(report)
        }
        expect(measureSolidDiskSheet(conservative, circles, 3, stock, 0.1)).toBe(conservative)
        expect(measureSolidDiskSheet(conservative, circles, 2, { ...stock, inner: [stock.outer] }, 0.1)).toBe(conservative)
        expect(measureSolidDiskSheet(conservative, circles, 2, { ...stock, inner: {} }, 0.1)).toBe(conservative)
        expect(measureSolidDiskSheet(conservative, circles, 2, { outer: [stock.outer[0], null, stock.outer[2]] }, 0.1)).toBe(conservative)
        expect(measureSolidDiskSheet(conservative, [{ ...circles[0], holes: [null] }], 1, stock, 0.1)).toBe(conservative)
    })

    it('un cercle de repère associé à un contour et un certificat périmé ne représentent pas une pièce ronde', () => {
        const index = entityIndexOf({ r: drawing(4, circleEntity('A', 1, 2, 2)) })
        const certificate = { 0: { x: 1, y: 2, r: 2 } }
        const matches = (handles, extra = {}, shapes = certificate, source = index) => hasOnlyCertifiedDisks(
            { transforms: [{ item_id: 0, file_slug: 'r', handles }] }, shapes,
            new Map([['0', { file_slug: 'r', handles, ...extra }]]), source)
        expect(matches(['A'])).toBe(true)
        expect(matches(['A', 'B'])).toBe(false)
        expect(matches(['A'], { holes: [[]] })).toBe(false)
        expect(matches(['A'], { blockParts: [{}] })).toBe(false)
        expect(matches(['A'], {}, { 0: { x: 1, y: 2, r: 20 } })).toBe(false)
        const sharedHandle = entityIndexOf({ r: drawing(4, circleEntity('A', 1, 2, 2), circleEntity('A', 0, 0, 15)) })
        expect(matches(['A'], {}, certificate, sharedHandle)).toBe(false)
    })

    it('juge indépendamment le jeu entre les disques et le bord physique demandé', () => {
        const separate = { ...conservative, edgeGapMm: -0.1, edgeOk: false }
        const measure = (a, b, edge = 0) => measureSolidDiskSheet(separate, [a, b], 2, stock, 0.5, edge)
        expect(measure(disk(10, 20), disk(30.503, 20))).toMatchObject({
            insideSheet: true, spacingOk: true, edgeOk: true, smallestGapMm: 0.503, edgeGapMm: 0,
        })
        expect(measure(disk(10, 20), disk(30.495, 20))).toMatchObject({
            insideSheet: true, spacingOk: false, edgeOk: true, smallestGapMm: 0.495, edgeGapMm: 0,
        })
        expect(measure(disk(9.998, 20), disk(30.6, 20))).toMatchObject({
            insideSheet: false, partsOutsideOutline: 1, spacingOk: true, edgeOk: false,
            smallestGapMm: 0.602, edgeGapMm: -0.002,
        })
        expect(measure(disk(10.2, 20), disk(30.8, 20), 0.25)).toMatchObject({
            insideSheet: true, spacingOk: true, edgeOk: false, smallestGapMm: 0.6, edgeGapMm: 0.2,
        })
        expect(measure(disk(10.2, 20), disk(30.1, 20))).toMatchObject({
            overlapFree: false, spacingOk: false, edgeOk: true, smallestGapMm: 0,
        })
        const single = { ...separate, smallestGapMm: null }
        expect(measureSolidDiskSheet(single, [disk(10, 20)], 1, stock, 0.5, 0)).toMatchObject({
            smallestGapMm: null, spacingOk: true, edgeGapMm: 0, edgeOk: true,
        })
        for (const flags of [{ edgeOk: null }, { edgeGapMm: null }, { verifyStatus: 'skipped' }, { zonesChecked: 1 }]) {
            const report = { ...separate, ...flags }
            expect(measureSolidDiskSheet(report, [disk(20, 20), disk(40.503, 20)], 2, stock, 0.5, 0)).toBe(report)
        }
        expect(measure(disk(10, 20), disk(30.503, 20), -1)).toBe(separate)
    })

    it('finalise les vrais CIRCLE sur leur tôle au jeu demandé de 0,1 mm', async () => {
        const { geoComputeReport } = await import('../composables/geometryClient')
        geoComputeReport.mockResolvedValueOnce({ per_sheet: [], totals: null,
            verify: { ...conservative, spacingOk: true, smallestGapMm: 0.111 } })
        const payload = {
            problem: 'bpp', requestedSpace: 0.1, engineConfig: { min_item_separation: 0.205 },
            instance: { bins: [{ id: 0, stock: 1, shape: { type: 'polygon', data: stock } }], items: [{ id: 0, demand: 2 }] },
            parts: [{ id: 0, file_slug: 'r', handles: ['A'], coords: ring(0, 0, 10), count: 2 }],
            shapedSheets: [{ id: 0, usableAreaMm2: 10000 }],
            maxFill: { circles: { 0: { id: 0, x: 0, y: 0, r: 10, rotation: 0 } } },
        }
        const placed = [20, 40.102].map(x => ({ item_id: 0, transformation: { rotation: 0, translation: [x, 20] } }))
        const artifacts = await assembleBrowserArtifacts({ result: { problem: 'bpp',
            alternatives: [{ solution: { layouts: [{ container_id: 0, placed_items: placed }] } }] },
            payload, sources: { r: drawing(4, circleEntity('A', 0, 0, 10)) }, jobSlug: 'actual-disk-spacing' })
        expect(artifacts.alternatives[0].report).toMatchObject({ spacingOk: true, smallestGapMm: 0.102, minDistToOutlineMm: 10 })
    })

    it.each(['maxFill', 'fixed'])('mesure les positions finales du DXF en mode %s et garde le repli sans contour physique', async mode => {
        const { geoComputeReport } = await import('../composables/geometryClient')
        async function finalize(sheetFrames) {
            geoComputeReport.mockResolvedValueOnce({ per_sheet: [], totals: null,
                verify: { ...conservative, smallestGapMm: 0.503, edgeOk: true, edgeGapMm: 0.002 } })
            const engineOuter = [[0, 0], [101, 0], [101, 101], [0, 101], [0, 0]]
            const circles = { 0: { id: 0, x: 0, y: 0, r: 10, rotation: 0 } }
            const payload = {
                problem: 'bpp', requestedSpace: 0.5, requestedEdge: 0, edgeShift: -0.5, sheetFrames,
                engineConfig: { min_item_separation: 0.605 },
                instance: { bins: [{ id: 0, stock: 1, shape: { type: 'polygon', data: { outer: engineOuter } } }],
                    items: [{ id: 0, demand: 2 }] },
                parts: [{ id: 0, file_slug: 'r', handles: ['A'], coords: ring(0, 0, 10), count: 2 }],
                shapedSheets: [{ id: 0, usableAreaMm2: 10000 }],
                ...(mode === 'maxFill' ? { maxFill: { circles } } : { fixedCircles: circles }),
            }
            const placed = [10.502, 31.005].map(x => ({ item_id: 0, transformation: { rotation: 0, translation: [x, 20.5] } }))
            const artifacts = await assembleBrowserArtifacts({ result: { problem: 'bpp',
                alternatives: [{ solution: { layouts: [{ container_id: 0, placed_items: placed }] } }] },
                payload, sources: { r: drawing(4, circleEntity('A', 0, 0, 10)) }, jobSlug: 'disk-edge-spacing' })
            return artifacts.alternatives[0].report
        }
        const report = await finalize([{ width: 100, height: 100, outer: stock.outer, inner: [] }])
        expect(report).toMatchObject({ smallestGapMm: 0.503, spacingOk: true, edgeGapMm: 0.002, edgeOk: true,
            minDistToOutlineMm: 0.002, insideSheet: true })
        expect(edgeReportModel(report, 0).edge).toMatchObject({ ok: true, valueMm: 0 })
        const incomplete = await finalize([])
        expect(incomplete).toMatchObject({ smallestGapMm: 0.398, spacingOk: false, edgeGapMm: -0.103, edgeOk: false })
    })
})

describe('vérification des cercles DXF', () => {
    it('détecte 0,005 mm de recouvrement sur un diamètre 17 importé à 0,1 mm', () => {
        const coords = Array.from({ length: 22 }, (_, i) =>
            [8.5 * Math.cos(2 * Math.PI * i / 21), 8.5 * Math.sin(2 * Math.PI * i / 21)])
        const item = { coords, handles: ['A'] }
        const transforms = [0, 16.995].map((x) =>
            ({ item_id: 0, file_slug: 'r', handles: ['A'], angle: 0, x, y: 0 }))
        const placed = placedCircularParts({ transforms }, new Map([['0', item]]),
            entityIndexOf({ r: drawing(4, circleEntity('A', 0, 0, 8.5)) }), new Map())
        expect(placed).toHaveLength(2)
        expect(applyCircleVerification(green, [placed], 0).overlapFree).toBe(false)
    })

    it('écarte le recouvrement exact de 0,07 mm même à espacement nul, sans attribuer un dépassement de tôle', () => {
        expect(applyCircleVerification(green, [[disk(0, 0), disk(19.93, 0)]], 0))
            .toMatchObject({ overlapFree: false, spacingOk: false, smallestGapMm: 0 })
    })

    it('la tangence reste admissible, y compris au bruit flottant près', () => {
        expect(applyCircleVerification(green, [[disk(0, 0), disk(20 - 1e-12, 0)]], 0))
            .toMatchObject({ overlapFree: true, spacingOk: true, smallestGapMm: 0 })
    })

    it('deux disques pleins en tangence interne se recouvrent', () => {
        expect(applyCircleVerification(green, [[disk(0, 0, 20), disk(10, 0)]], 0))
            .toMatchObject({ overlapFree: false, spacingOk: false, smallestGapMm: 0 })
    })

    it('mesure l’écart exact sans redéduire la marge des courbes et le juge contre le demandé', () => {
        const before = { ...green, smallestGapMm: 2.1 }
        expect(applyCircleVerification(before, [[disk(0, 0), disk(21.98, 0)]], 2))
            .toMatchObject({ overlapFree: true, spacingOk: false, smallestGapMm: 1.98 })
    })

    it('deux cercles superposés sur des tôles distinctes ne sont pas comparés', () => {
        expect(applyCircleVerification(green, [[disk(0, 0)], [disk(0, 0)]], 0)).toBe(green)
    })

    it('mesure la paroi d’une couronne sans rejeter l’inclusion autorisée', () => {
        const annulus = { ...disk(0, 0, 40), holes: [disk(5, 0, 20)] }
        expect(applyCircleVerification(green, [[annulus, disk(15, 0)]], 0))
            .toMatchObject({ overlapFree: true, spacingOk: true, smallestGapMm: 0 })
        expect(applyCircleVerification(green, [[annulus, disk(15.05, 0)]], 0).overlapFree).toBe(false)
        const unknownHole = { ...annulus, holes: [null] }
        expect(applyCircleVerification(green, [[unknownHole, disk(15.05, 0)]], 0)).toBe(green)
    })

    it('pose la vraie entité extérieure, ignore les repères et garde le trou exact', () => {
        const source = drawing(4, circleEntity('A', 2, 3, 10), circleEntity('B', 2, 3, 5), circleEntity('C', 0, 0, 2))
        const part = { handles: ['A', 'B', 'C'], coords: ring(2, 3, 10), holes: [ring(2, 3, 5)] }
        const exact = placedCircularParts(
            { transforms: [{ item_id: 0, file_slug: 'r', handles: part.handles, angle: Math.PI / 2, x: 100, y: 200 }] },
            new Map([['0', part]]), entityIndexOf({ r: source }), new Map(),
        )
        expect(exact).toEqual([{ x: 97, y: 202, r: 10, holes: [{ x: 97, y: 202, r: 5 }] }])
    })

    it('un cercle décoratif passant par les quatre coins ne transforme pas le carré', () => {
        const source = drawing(4, circleEntity('A', 0, 0, Math.sqrt(200)))
        const part = { handles: ['A'], coords: [[-10, -10], [10, -10], [10, 10], [-10, 10], [-10, -10]] }
        const exact = placedCircularParts(
            { transforms: [{ item_id: 0, file_slug: 'r', handles: part.handles, angle: 0, x: 0, y: 0 }] },
            new Map([['0', part]]), entityIndexOf({ r: source }), new Map(),
        )
        expect(exact).toEqual([])
    })

    it('les cordes simplifiées d’un petit disque restent associées au CIRCLE exact', () => {
        const source = drawing(4, circleEntity('A', 0, 0, 2))
        const coords = Array.from({ length: 16 }, (_, i) => {
            const theta = 2 * Math.PI * i / 15
            return [2 * Math.cos(theta), 2 * Math.sin(theta)]
        })
        const part = { handles: ['A'], coords, ringHull: ring(0, 0, 2) }
        const exact = placedCircularParts(
            { transforms: [{ item_id: 0, file_slug: 'r', handles: part.handles, angle: 0, x: 0, y: 0 }] },
            new Map([['0', part]]), entityIndexOf({ r: source }), new Map(),
        )
        expect(exact).toEqual([disk(0, 0, 2)])
    })

    it('une réserve externe garde le cercle de coupe, le repli exclut une pièce encochée', () => {
        const source = drawing(4, circleEntity('A', 0, 0, 10))
        const round = ring(0, 0, 10)
        const poses = { transforms: [{ item_id: 0, file_slug: 'r', handles: ['A'], angle: 0, x: 0, y: 0 }] }
        const reserves = new Map([['r', new Map([[0, { applied: true }]])]])
        const withReserve = (replacement) => placedCircularParts(
            poses,
            new Map([['0', { handles: ['A'], coords: [...round.slice(0, 1), replacement, ...round.slice(1)], ringHull: round }]]),
            entityIndexOf({ r: source }), new Map(), reserves,
        )
        expect(withReserve([12, 0.5])).toEqual([disk(0, 0)])
        expect(withReserve([7, 0.5])).toEqual([])
    })

    it('trouve le défaut en fin de colonne, sur l’axe vertical', () => {
        const col = Array.from({ length: 5000 }, (_, i) => disk(0, 30 * i))
        col.push(disk(0, col.at(-1).y + 19.93))
        expect(applyCircleVerification(green, [col], 0).overlapFree).toBe(false)
    })

    it('corrige un ancien rapport en pouces si les positions correspondent aux cercles de la tôle exportée', () => {
        const alt = {
            report: green,
            positions: [{ sheet: 2, rows: [{ x: 0, y: 0, d: 25.4 }, { x: 25.33, y: 0, d: 25.4 }] }],
            dxfs: [{
                fileName: 'ancien_alt0_part_2.dxf',
                content: drawing(1, circleEntity('A', 0, 0, 0.5), circleEntity('B', 25.33 / 25.4, 0, 0.5)),
            }],
        }
        expect(verifyStoredCircles(alt)).toMatchObject({ overlapFree: false, spacingOk: false, smallestGapMm: 0 })
        const hydrated = hydrateLocalItem({ slug: 'ancien' }, { alternatives: [alt] })
        expect(hydrated.alternatives[0].report.overlapFree).toBe(false)
        expect(verifyStoredCircles({ ...alt, positions: [] })).toBe(green)
        expect(verifyStoredCircles({ ...alt, dxfs: [{ ...alt.dxfs[0], fileName: 'ancien_part_1.dxf' }] })).toBe(green)
        expect(alt.report).toBe(green)
    })

    it('deux contours extérieurs historiques identiques se recouvrent même sans les trous d’origine', () => {
        const row = { x: 25, y: 30, d: 20 }
        const alt = {
            report: green,
            positions: [{ sheet: 1, rows: [row, row] }],
            dxfs: [{
                fileName: 'ancien_alt0_part_1.dxf',
                content: drawing(4, circleEntity('A', 25, 30, 10), circleEntity('B', 25, 30, 10)),
            }],
        }
        expect(verifyStoredCircles(alt)).toMatchObject({ overlapFree: false, spacingOk: false, smallestGapMm: 0 })
    })

    it('filtre les alternatives exactes invalides avant leur classement et leurs exports', async () => {
        const source = drawing(4, circleEntity('A', 0, 0, 10))
        const placement = (x) => ({ item_id: 0, transformation: { rotation: 0, translation: [x, 50] } })
        const alt = (x, seed) => ({
            seed,
            solution: { layout: { container_id: 0, placed_items: [placement(50), placement(x)] } },
        })
        const artifacts = await assembleBrowserArtifacts({
            result: { problem: 'spp', alternatives: [alt(69.93, 1), alt(70, 2)] },
            payload: {
                problem: 'spp', requestedSpace: 0,
                instance: { strip_height: 100, items: [{ id: 0, demand: 2 }] },
                engineConfig: { max_strip_width: 100 },
                parts: [{ id: 0, file_slug: 'r', handles: ['A'], coords: ring(0, 0, 10), count: 2 }],
            },
            sources: { r: new TextEncoder().encode(source) }, jobSlug: 'circles',
        })
        expect(artifacts.localDiscarded).toMatchObject([{ reason: 'overlap' }])
        expect(artifacts.result.alternatives.map((a) => a.seed)).toEqual([2])
        expect(artifacts.alternatives).toHaveLength(1)
        expect(artifacts.alternatives[0].dxfs[0].fileName).toBe('circles_alt0_part_1.dxf')
        expect(artifacts.alternatives[0].report).toMatchObject({ overlapFree: true, spacingOk: true, smallestGapMm: 0 })
    })
})
