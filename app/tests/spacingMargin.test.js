// Espacement tenu sur les vraies courbes : l'espacement INTERNE (envoyé au
// moteur) = espacement DEMANDÉ + marge mesurée ; tout ce qui est dit à
// l'utilisateur se juge contre le DEMANDÉ.
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { buildLocalPayload, simplifyPart, computeSpacingMargin } from '../composables/localPayloadBuilder'
import { readDxfEntities } from '../utils/dxfEntities'
import { makeSheetRecord } from '../utils/sheetShape'

const saved = vi.hoisted(() => new Map())
vi.mock('../composables/localResultsStore', async original => ({
    ...await original(),
    saveLocalResult: async record => { saved.set(record.slug, structuredClone(record)) },
}))

vi.mock('../composables/geometryClient', () => ({
    geoExportSvgSheet: vi.fn(async () => '<svg/>'),
    // Bouchon du rapport wasm : spacingOk = écart minimal >= space - 0,01
    // (même règle que nest-report::verify_layout), écart lu sur les poses.
    geoComputeReport: vi.fn(async (spec) => {
        const xs = spec.containers[0].transforms.map((t) => t.x).sort((a, b) => a - b)
        const gap = xs[1] - xs[0] - 10
        reportSpaces.push(spec.space)
        return {
            per_sheet: [], totals: null,
            verify: { smallestGapMm: Math.round(gap * 1000) / 1000, spacingOk: gap >= spec.space - 0.01 },
        }
    }),
    geoExportDxfSheet: vi.fn(async () => null),
    geoOpenHoles: vi.fn(),
    geoPinwheelCapacity: vi.fn(),
    geoOffsetRing: vi.fn(),
}))

// Espace réellement transmis au rapport wasm, par appel.
const reportSpaces = []
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
const disc = (r, n = 160) => {
    const pts = []
    for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n
        pts.push([r * Math.cos(a), r * Math.sin(a)])
    }
    pts.push([...pts[0]])
    return pts
}
const fileOf = (coordinates) => ({
    slug: 'a.dxf', name: 'a.dxf', count: 2, rotations: [0, 90],
    parts: [{ coordinates, holes: [], handles: ['A'], color: null }],
})
const paramsOf = (space) => ({ sheets: [{ width: 1000, height: 1000, count: 1 }], space, alternativesCount: 1 })
const circleDxf = (cx, cy, r, units = 4) => new TextEncoder().encode([
    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, units, 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', 0, 'CIRCLE', 5, 'A', 8, '0', 10, cx, 20, cy, 40, r,
    0, 'ENDSEC', 0, 'EOF', '',
].join('\n'))

// Écart mesuré indépendamment : plus grande distance sommet d'origine -> anneau simplifié.
const segDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const L = dx * dx + dy * dy
    const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L))
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}
const measuredGap = (orig, simp) => {
    let g = 0
    for (const p of orig) {
        let d = Infinity
        for (let i = 0; i < simp.length - 1; i++) d = Math.min(d, segDist(p, simp[i], simp[i + 1]))
        g = Math.max(g, d)
    }
    return g
}

describe('marge d’espacement', () => {
    it('rectangles : marge 0, le moteur porte exactement 2 comme avant', async () => {
        const { payload } = await buildLocalPayload({ files: [fileOf(rect(40, 20))], params: paramsOf(2) })
        expect(payload.engineConfig.min_item_separation).toBe(2)
        expect(payload.requestedSpace).toBe(2)
        expect(computeSpacingMargin([fileOf(rect(40, 20))], 2)).toBe(0)
    })

    it('disque r=50 aplati à 0,01 puis simplifié à 0,05 : 2 × écart + 0,02, plafonné à 0,12', () => {
        const ring = disc(50)
        const { coords } = simplifyPart(ring, [])
        const gap = measuredGap(ring, coords)
        expect(gap).toBeGreaterThan(0)
        const margin = computeSpacingMargin([fileOf(ring)], 2)
        expect(margin).toBeGreaterThan(0)
        expect(margin).toBeLessThanOrEqual(0.12)
        expect(margin).toBeCloseTo(Math.min(0.12, 2 * gap + 0.02), 9)
    })

    it('espacement demandé 0 : marge 0, min_item_separation null comme avant', async () => {
        expect(computeSpacingMargin([fileOf(disc(50))], 0)).toBe(0)
        const { payload } = await buildLocalPayload({ files: [fileOf(disc(50))], params: paramsOf(0) })
        expect(payload.engineConfig.min_item_separation).toBeNull()
        expect(payload.requestedSpace).toBe(0)
    })

    it('le payload d’un disque porte demandé 2 et interne 2 + marge', async () => {
        const { payload } = await buildLocalPayload({ files: [fileOf(disc(50))], params: paramsOf(2) })
        expect(payload.requestedSpace).toBe(2)
        expect(payload.engineConfig.min_item_separation).toBeCloseTo(2 + computeSpacingMargin([fileOf(disc(50))], 2), 12)
    })

    it('un vrai CIRCLE extérieur couvre ses cordes même à 0 mm et au-delà du plafond historique', async () => {
        const file = fileOf(disc(50, 24))
        const sources = { [file.slug]: circleDxf(0, 0, 50) }
        const { payload } = await buildLocalPayload({ files: [file], params: paramsOf(0), sources })
        expect(payload.requestedSpace).toBe(0)
        const twoSagittas = 100 * (1 - Math.cos(Math.PI / 24))
        expect(payload.engineConfig.min_item_separation).toBeGreaterThan(twoSagittas)
        expect(payload.zeroSpacingMargin).toBe(payload.engineConfig.min_item_separation)
        expect(payload.parts[0].coords).toEqual(file.parts[0].coordinates)
    })

    it('un CIRCLE décoratif passant par les quatre coins du rectangle ne change pas sa marge', async () => {
        const file = fileOf(rect(40, 40))
        const sources = { [file.slug]: circleDxf(20, 20, Math.hypot(20, 20)) }
        const { payload } = await buildLocalPayload({ files: [file], params: paramsOf(0), sources })
        expect(payload.engineConfig.min_item_separation).toBeNull()
        expect(payload).not.toHaveProperty('zeroSpacingMargin')
    })

    const reportFor = async (x2) => {
        const { buildAlternativeArtifacts } = await import('../composables/localBridge')
        const sq = [[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]]
        const payload = {
            problem: 'spp',
            instance: { strip_height: 1000, items: [{ id: 0, demand: 2 }] },
            engineConfig: { max_strip_width: 1000, min_item_separation: 2.12 },
            requestedSpace: 2,
            parts: [{ id: 0, file_slug: 'f0', coords: sq, holes: [], count: 2 }],
        }
        const t = (x) => ({ item_id: 0, transformation: { rotation: 0, translation: [x, 500] } })
        const result = {
            problem: 'spp',
            alternatives: [{ rank: 0, seed: 1, solution: { layout: { container_id: 0, placed_items: [t(500), t(x2)] } } }],
        }
        reportSpaces.length = 0
        const arts = await buildAlternativeArtifacts(result, payload)
        return arts[0].report.verify
    }

    it('le rapport reçoit l’espacement INTERNE ; l’écart annoncé = mesuré − marge, jugé contre le demandé', async () => {
        const v = await reportFor(512.12) // interne 2,12 posé exactement
        expect(reportSpaces).toEqual([2.12])
        expect(v.smallestGapMm).toBeCloseTo(2.0, 9)
        expect(v.spacingOk).toBe(true)
    })

    it('un déficit caché par l’écart interne est vu : paire à 2,05 (interne 2,12) -> 1,93, spacingOk faux', async () => {
        const v = await reportFor(512.05)
        expect(v.smallestGapMm).toBeCloseTo(1.93, 9)
        expect(v.spacingOk).toBe(false)
    })

    it('l’écart annoncé n’est jamais négatif à cause de la marge', async () => {
        const v = await reportFor(510.05)
        expect(v.smallestGapMm).toBe(0)
        expect(v.spacingOk).toBe(false)
    })
})

describe('arc peu cintré aplati en peu de segments', () => {
    const flatArcRect = () => {
        const s = 0.056
        const R = (30 * 30 + s * s) / (2 * s)
        const sag = (x) => Math.sqrt(R * R - (x - 30) ** 2) - (R - s)
        return [[0, 0], [60, 0], [60, 30], [40, 30 + sag(40)], [20, 30 + sag(20)], [0, 30], [0, 0]]
    }

    it('6 sommets mais sommets retirés : la réserve d’aplatissement s’ajoute', () => {
        const ring = flatArcRect()
        const { coords } = simplifyPart(ring, [])
        expect(coords.length).toBeLessThan(ring.length)
        const gap = measuredGap(ring, coords)
        expect(gap).toBeGreaterThan(0.04)
        expect(computeSpacingMargin([fileOf(ring)], 2)).toBeCloseTo(Math.min(0.12, 2 * gap + 0.02), 9)
    })

    it('rectangle avec un sommet colinéaire : marge 0', () => {
        const ring = [[0, 0], [20, 0], [40, 0], [40, 20], [0, 20], [0, 0]]
        expect(computeSpacingMargin([fileOf(ring)], 2)).toBe(0)
    })
})

it('le vrai WASM sépare les cercles DXF importés depuis des pouces', async () => {
    const geometry = await import('../../public/geometry/nest_geometry.js')
    geometry.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
    const engine = await import('../../public/engine/nest_wasm.js')
    await engine.default({ module_or_path: readFileSync(new URL('../../public/engine/nest_wasm_bg.wasm', import.meta.url)) })
    const source = circleDxf(2.5, -1.75, 2, 1)
    const tolerance = 0.01
    const canonical = geometry.canonical_dxf(source, tolerance)
    const { parts } = JSON.parse(geometry.import_file(source, tolerance))
    const file = { slug: 'circle', count: 2, rotations: [0], parts }
    const [entity] = readDxfEntities(canonical).get(parts[0].handles[0])
    expect(entity.r).toBeCloseTo(50.8, 8)

    for (const space of [0, 2]) {
        const params = {
            sheets: [{ width: 106, height: 240, count: 1 }],
            directions: ['left'], space, alternativesCount: 1,
        }
        const { payload } = await buildLocalPayload({ files: [file], params, sources: { [file.slug]: canonical } })
        expect(payload.engineConfig.min_item_separation).toBeGreaterThan(space)
        const engineConfig = {
            ...payload.engineConfig, problem: payload.problem, live_events: false,
            finish_partial_sheet: false, sa_max_iterations: 50, time_budget_sec: 2,
        }
        const result = JSON.parse(engine.run_nesting(JSON.stringify(payload.instance), JSON.stringify(engineConfig), 1n))
        const { layout, layouts } = result.alternatives[0].solution
        const placed = (layouts || [layout]).flatMap((sheet) => sheet.placed_items)
        expect(placed).toHaveLength(2)
        const centres = placed.map(({ transformation: { rotation, translation: [x, y] } }) => {
            const angle = rotation * Math.PI / 180
            const [cx, cy] = entity.c
            return [x + cx * Math.cos(angle) - cy * Math.sin(angle), y + cx * Math.sin(angle) + cy * Math.cos(angle)]
        })
        expect(Math.hypot(centres[0][0] - centres[1][0], centres[0][1] - centres[1][1]) - 2 * entity.r).toBeGreaterThanOrEqual(space)
    }
}, 20_000)

describe('espacement maximal dit à l’utilisateur (panneau de capacité)', () => {
    it('arrondi au centième par défaut, plus de 0.04093972273017499', async () => {
        const { userMaxSpacing } = await import('../composables/localPayloadBuilder')
        expect(userMaxSpacing(0.04093972273017499, 0)).toEqual({ maxSpacingForFitMm: 0.04 })
        expect(userMaxSpacing(2.1396, 0.0996)).toEqual({ maxSpacingForFitMm: 2.04 })
        expect(userMaxSpacing(2.1, 0.1)).toEqual({ maxSpacingForFitMm: 2 })
    })

    it('0 < maximum interne <= marge : 0 mm est un vrai levier (0 passe, marge nulle)', async () => {
        const { userMaxSpacing } = await import('../composables/localPayloadBuilder')
        expect(userMaxSpacing(0.1, 0.12)).toEqual({ maxSpacingForFitMm: 0, maxSpacingZeroFits: true })
        expect(userMaxSpacing(0.12, 0.12)).toEqual({ maxSpacingForFitMm: 0, maxSpacingZeroFits: true })
    })

    it('maximum interne 0 : rien ne tient même sans espacement, pas de levier', async () => {
        const { userMaxSpacing } = await import('../composables/localPayloadBuilder')
        expect(userMaxSpacing(0, 0.12)).toEqual({ maxSpacingForFitMm: 0 })
        expect(userMaxSpacing(0, 0)).toEqual({ maxSpacingForFitMm: 0 })
    })

    it('même à 0 mm, la réserve du cercle doit tenir dans la capacité interne', async () => {
        const { userMaxSpacing } = await import('../composables/localPayloadBuilder')
        expect(userMaxSpacing(0.08, 0.12, 0.1)).toEqual({ maxSpacingForFitMm: 0 })
        expect(userMaxSpacing(0.11, 0.12, 0.1)).toEqual({ maxSpacingForFitMm: 0, maxSpacingZeroFits: true })
    })

    it('le refus de capacité d’un disque annonce un maximum arrondi au centième', async () => {
        const files = [{ ...fileOf(disc(50)), count: 400 }]
        let err = null
        try {
            await buildLocalPayload({ files, params: { sheets: [{ width: 1000, height: 1000, count: 1 }], space: 2, alternativesCount: 1 } })
        } catch (e) { err = e }
        expect(err?.message).toBe('capacity_exceeded')
        const v = err.__unfit.maxSpacingForFitMm
        expect(Math.round(v * 100) / 100).toBe(v)
    })
})

describe('pré-contrôles : la capacité est jugée à l’espacement interne comme dans le worker', () => {
    it('computeSpacingMargin sur les mêmes polygonParts : résultat stable (mesure mise en cache)', () => {
        const file = { parts: [{ coordinates: disc(50), holes: [], handles: ['A'] }] }
        const first = computeSpacingMargin([file], 2)
        expect(first).toBeGreaterThan(0)
        expect(computeSpacingMargin([file], 2)).toBe(first)
        expect(computeSpacingMargin([file], 0)).toBe(0)
    })

    it('l’API et le pré-vol de la page ajoutent la marge avant capacityReport', async () => {
        const { readFileSync } = await import('node:fs')
        const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')
        const api = read('../../server/api/project/[slug]/nest.post.js')
        expect(api).toContain('computeSpacingMargin(')
        // Tôles moteur (= les vraies sans distance au bord) à l'espacement interne.
        expect(api).toContain('capacityReport(parts, engineSheets, space + curveMargin)')
        expect(api).toContain('...userMaxSpacing(lever.maxSpacingForFitMm, curveMargin)')
        const page = read('../components/ProjectEditor.vue')
        expect(page).toContain('computeSpacingMargin(')
        expect(page).toContain('capacityReport(parts, model.sheets, spaceMm + curveMargin)')
    })
})

it('un résultat partiel ne propose 0 mm que si sa capacité couvre la réserve du cercle', async () => {
    const geometry = await import('../../public/geometry/nest_geometry.js')
    geometry.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
    const raw = circleDxf(0, 0, 50)
    const source = geometry.canonical_dxf(raw, 0.01)
    const { parts } = JSON.parse(geometry.import_file(raw, 0.01))
    const file = { ...fileOf(parts[0].coordinates), parts }
    const gc = await import('../composables/geometryClient')
    const previousDxf = gc.geoExportDxfSheet.getMockImplementation()
    gc.geoExportDxfSheet.mockImplementation((slugs, bytes, spec) =>
        geometry.export_checked_dxf_sheet(slugs, bytes, JSON.stringify(spec)))
    const params = {
        sheets: [{ width: 104, height: 177.5, count: 1 }],
        directions: ['left'], space: 0.2, alternativesCount: 1,
    }
    vi.doMock('../composables/localFilesStore', () => ({ getLocalFile: async () => ({ ...file, dxfBytes: source }) }))
    const fetch = vi.fn(async (url) => url.endsWith('/local-payload')
        ? { mode: 'client-built', files: [file], params, localConfig: { walks: 1 } }
        : { ok: true })
    vi.stubGlobal('$fetch', fetch)
    vi.doMock('../composables/localPool', async (orig) => ({
        ...await orig(),
        runPool: async () => ({
            ok: true,
            result: { problem: 'bpp', alternatives: [{ bias: 'left', seed: 1, solution: { layouts: [{ container_id: 0, placed_items: [
                { item_id: 0, transformation: { rotation: 0, translation: [52, 52] } },
            ] }] } }] },
        }),
    }))
    try {
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        const result = await runLocalJobPrivate('job-circles', { projectSlug: 'p' })
        expect(result.ok, result.error).toBe(true)
        expect(saved.get('job-circles').alternatives).toEqual(result.alternatives)
        const [, quota] = fetch.mock.calls.find(([url]) => url.endsWith('/local-quota'))
        expect(quota.body.unfit).toMatchObject({ reason: 'partial', unplaced: 1, maxSpacingForFitMm: 0 })
        expect(quota.body.unfit).not.toHaveProperty('maxSpacingZeroFits')
    } finally {
        gc.geoExportDxfSheet.mockImplementation(previousDxf)
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localPool')
        vi.doUnmock('../composables/localFilesStore')
    }
})

it('les DXF des tôles rectangulaires serrées tiennent exactement les tangences', async () => {
    const geometry = await import('../../public/geometry/nest_geometry.js')
    geometry.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
    const makeCircle = (radius) => {
        const source = circleDxf(73.000049, -29, radius)
        const dxfBytes = geometry.canonical_dxf(source, 0.01)
        const { parts } = JSON.parse(geometry.import_file(source, 0.01))
        return { slug: 'circle', name: 'Cercle décalé', rotations: [90], parts, dxfBytes }
    }
    let file = makeCircle(25)
    const ignored = { ...fileOf(rect(400, 400)), dxfBytes: new Uint8Array() }
    const runPool = vi.fn(async () => ({ ok: false, error: 'unexpected_pool' }))
    const gc = await import('../composables/geometryClient')
    const previousDxf = gc.geoExportDxfSheet.getMockImplementation()
    const previousReport = gc.geoComputeReport.getMockImplementation()
    gc.geoExportDxfSheet.mockImplementation(async (slugs, bytes, spec) => geometry.export_dxf_sheet(slugs, bytes, JSON.stringify(spec)))
    gc.geoComputeReport.mockImplementation(async (spec) => JSON.parse(geometry.compute_report(JSON.stringify(spec))))
    vi.doMock('../composables/localFilesStore', () => ({ getLocalFile: async (slug) => slug === file.slug ? file : ignored }))
    vi.doMock('../composables/localPool', async (orig) => ({ ...await orig(), runPool }))
    const cases = [
        { width: 50, height: 50, stock: 1, count: 1, expected: [[[25, 25]]] },
        { width: 50, height: 50, stock: 2, count: 2, expected: [[[25, 25]], [[25, 25]]] },
        { width: 102, height: 50, stock: 1, count: 2, expected: [[[25, 25], [75, 25]]] },
        { width: 50, height: 120, stock: 1, count: 2, expected: [[[25, 25], [25, 75]]] },
        { width: 3.3, height: 1.1, stock: 1, count: 3, radius: 0.55, expected: [[[0.55, 0.55], [1.65, 0.55], [2.75, 0.55]]] },
    ]
    try {
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        for (const { width, height, stock, count, radius = 25, expected } of cases) {
            if (radius !== 25) file = makeCircle(radius)
            const params = { sheets: [{ width, height, count: stock }], directions: ['left'], space: 0 }
            vi.stubGlobal('$fetch', vi.fn(async (url) => url.endsWith('/local-payload')
                ? { mode: 'client-built', files: [{ ...file, count }, { ...ignored, count: 0 }], params, localConfig: { walks: 1 } }
                : { ok: true }))
            saved.clear()
            const result = await runLocalJobPrivate('job-tangence', { projectSlug: 'p' })
            expect(result.ok, result.error).toBe(true)
            expect(saved.get('job-tangence').alternatives).toEqual(result.alternatives)
            expect(result.alternatives).toHaveLength(1)
            const [alt] = result.alternatives
            expect(alt.report).toMatchObject({ overlapFree: true, insideSheet: true, smallestGapMm: 0, unplaced: 0 })
            expect(alt.dxfs).toHaveLength(expected.length)
            for (const [i, dxf] of alt.dxfs.entries()) {
                const circles = [...readDxfEntities(dxf.content).values()].flat().filter((e) => e.type === 'CIRCLE')
                expect(circles).toHaveLength(expected[i].length)
                for (const [j, circle] of circles.entries()) {
                    expect(circle.r).toBe(radius)
                    expect(circle.c[0]).toBeCloseTo(expected[i][j][0], 10)
                    expect(circle.c[1]).toBeCloseTo(expected[i][j][1], 10)
                }
            }
        }
        await expect(buildLocalPayload({
            files: [{ ...file, count: 3 }], sources: { [file.slug]: file.dxfBytes },
            params: { sheets: [{ width: 3.2999, height: 1.1, count: 1 }], space: 0 },
        })).rejects.toMatchObject({ __tooLarge: expect.objectContaining({ slug: file.slug }) })
        expect(runPool).not.toHaveBeenCalled()
    } finally {
        gc.geoExportDxfSheet.mockImplementation(previousDxf)
        gc.geoComputeReport.mockImplementation(previousReport)
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localPool')
        vi.doUnmock('../composables/localFilesStore')
    }
})

it('la réserve reste active hors des rectangles serrés à quantité fixe', async () => {
    const file = { ...fileOf(disc(25, 112)), count: 1 }
    const sources = { [file.slug]: circleDxf(0, 0, 25) }
    const { payload } = await buildLocalPayload({ files: [file], params: paramsOf(0), sources })
    expect(payload.engineConfig.min_item_separation).toBeGreaterThan(0)
    expect(payload).not.toHaveProperty('touchingCircleLayouts')

    const params = { sheets: [{ width: 50, height: 50, count: 1 }], space: 0 }
    const doesNotFit = { __tooLarge: expect.objectContaining({ slug: file.slug }) }
    await expect(buildLocalPayload({
        files: [{ ...file, ratio: 1, count: 0 }], params: { ...params, maxFill: { exact: false } }, sources,
    })).rejects.toMatchObject(doesNotFit)

    const shapeId = 'imported'
    const record = makeSheetRecord({
        id: shapeId, outlineIndex: 0, forbidden: [1],
        contours: [{ ring: rect(50, 50), depth: 1 }, { ring: rect(5, 5).map(([x, y]) => [x + 20, y + 20]), depth: 2, parent: 0 }],
    })
    await expect(buildLocalPayload({
        files: [file], params: { ...params, sheets: [{ ...params.sheets[0], shapeId }] }, sources,
    }, { getSheetRecord: async () => record })).rejects.toMatchObject(doesNotFit)

    const first = file.parts[0]
    const second = { ...first, coordinates: first.coordinates.map(([x, y]) => [x + 50, y]), handles: ['B'] }
    await expect(buildLocalPayload({
        files: [{ ...file, parts: [first, second] }], params: { ...params, sheets: [{ width: 100, height: 50, count: 1 }] }, sources,
    })).rejects.toMatchObject(doesNotFit)
})
