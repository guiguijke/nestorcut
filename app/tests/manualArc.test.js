import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { geoCanonicalDxf, geoImportFile } from '../composables/geometryClient'
import { attachRingHulls, buildLocalPayload } from '../composables/localPayloadBuilder'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'
import { realSheetDims } from '../composables/localBridge'
import { manualLayout, manualSolution, verifiedCopy } from '../utils/manualLayout'
import { optimizeManualPlan, validateManualPlan } from '../utils/manualPacking'
import { readDxfEntities } from '../utils/dxfEntities'
import { prepareArcRecord } from '../composables/arcImport'
import { importLocalBytes, scaleLocalFiche, resetLocalFicheScale } from '../composables/localImport'
import { saveLocalFile } from '../composables/localFilesStore'

vi.mock('../composables/localFilesStore', () => ({
    makeLocalFileSlug: name => name,
    saveLocalFile: vi.fn(async record => record),
}))

// Exécuter le worker livré sur les vrais octets, de la lecture du DXF à
// l'export. Le rapport polygonal seul ne voit pas la flèche d'un arc.
beforeAll(async () => {
    const root = path.resolve(__dirname, '../../public')
    const wasm = await import(pathToFileURL(path.join(root, 'geometry/nest_geometry.js')).href)
    wasm.initSync({ module: new WebAssembly.Module(readFileSync(path.join(root, 'geometry/nest_geometry_bg.wasm'))) })
    const src = readFileSync(path.join(root, 'workers/geometry.worker.js'), 'utf8')
    const names = /import init, \{([^}]*)\}/.exec(src)[1].split(',').map(s => s.trim()).filter(Boolean)
    const body = src.replace(/import init, \{[^}]*\} from '[^']*'/, '')
    vi.stubGlobal('Worker', class {
        constructor(url) {
            expect(url).toBe('/workers/geometry.worker.js')
            this.inner = { postMessage: data => this.onmessage({ data }) }
            new Function('self', 'init', ...names, body)(this.inner, async () => {}, ...names.map(n => wasm[n]))
        }
        postMessage(data) { this.inner.onmessage({ data }) }
        terminate() {}
    })
})
afterAll(() => vi.unstubAllGlobals())

const halfDisk = '0\nARC\n5\nAA\n8\nCUT\n10\n12\n20\n0\n40\n12\n50\n0\n51\n180\n0\nLINE\n5\nAB\n8\nCUT\n10\n0\n20\n0\n11\n24\n21\n0'
const disk = '0\nCIRCLE\n5\nAA\n8\nCUT\n10\n20\n20\n20\n40\n20'
const rectangle = w => ['0', 'LWPOLYLINE', 5, 'AA', 8, 'CUT', 90, 4, 70, 1,
    10, 0, 20, 0, 10, w, 20, 0, 10, w, 20, 40, 10, 0, 20, 40].join('\n')

async function trial(body, space, poses, automatic = false, migrate = false) {
    const bytes = new TextEncoder().encode([
        '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES',
        body, '0\nENDSEC\n0\nEOF\n',
    ].join('\n'))
    const slug = 'trial.dxf'
    const { parts } = await geoImportFile(bytes)
    expect(parts).toHaveLength(1)
    const sources = { [slug]: await geoCanonicalDxf(bytes) }
    const fileNames = { [slug]: slug }
    const stored = { slug, name: slug, count: poses.length, rotations: [0, 90], parts, dxfBytes: sources[slug].buffer }
    const files = [migrate ? await prepareArcRecord(stored) : stored]
    if (migrate) {
        expect(files[0].polylineArcs).toBe(true)
        expect(files[0].parts[0].height).toBeCloseTo(50, 1)
        expect(stored.parts[0].height).toBeCloseTo(40, 4)
        sources[slug] = new Uint8Array(files[0].dxfBytes)
    }
    const params = { sheets: [{ width: 180, height: 140, count: 1 }], space, fillHoles: true }
    const built = await buildLocalPayload({ files, params, sources, profile: { timeBudgetSec: 2 } })
    attachRingHulls(built.payload, built.ringHulls)
    const option = [{ format: 0, poses }]
    if (automatic) {
        const placed_items = poses.map(([item_id, rotation, x, y]) =>
            ({ item_id, transformation: { rotation, translation: [x, y] } }))
        return assembleBrowserArtifacts({
            result: { alternatives: [{ bias: 'left', solution: { layouts: [{ container_id: 0, placed_items }] } }] },
            sources, payload: { ...built.payload, cutSources: built.cutSources }, jobSlug: 'auto',
        })
    }
    const plan = manualLayout({ ...built, fileNames, sources }, option, realSheetDims)
    async function exported(candidate) {
        expect(validateManualPlan(candidate)).toEqual({ ok: true, issues: [] })
        const out = await assembleBrowserArtifacts({
            manual: true, result: manualSolution(candidate, option), sources,
            payload: { ...built.payload, cutSources: built.cutSources, meta: null },
            jobSlug: 'trial', withPositions: true,
        })
        const { alt } = verifiedCopy(out, candidate, 0, fileNames)
        return [...readDxfEntities(alt.dxfs[0].content).values()].flat()
    }
    return { plan, exported }
}

describe('échelle des arcs de polyligne', () => {
    function drawing(cx, units = [], radius = 20) {
        return new TextEncoder().encode([
            0, 'SECTION', 2, 'HEADER', ...units, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
            0, 'LWPOLYLINE', 5, 'AA', 8, 'CUT', 90, 4, 70, 1,
            10, 0, 20, 0, 10, 2000, 20, 0, 10, 2000, 20, 2000, 10, 0, 20, 2000,
            0, 'LWPOLYLINE', 5, 'AB', 8, 'CUT', 90, 2, 70, 1,
            10, cx - radius, 20, 100, 42, 1, 10, cx + radius, 20, 100, 42, 1,
            0, 'ENDSEC', 0, 'EOF', '',
        ].join('\n'))
    }

    it.each([[100, 1, 1], [2100, 2, 0]])('préserve le disque à x=%i ou refuse avant écriture', async (cx, pieces, holes) => {
        const [record] = await importLocalBytes(drawing(cx), 'bloc.dxf', 'atelier')
        const scaled = await scaleLocalFiche(record, { scale: 0.5 })
        const reset = await resetLocalFicheScale(scaled)
        expect(reset.dxfBytes).toEqual(record.dxfBytes)
        for (const copy of [record, scaled, reset]) {
            expect(copy.parts).toHaveLength(pieces)
            expect(copy.parts.flatMap(p => p.holes)).toHaveLength(holes)
            expect(copy.warnings).toContainEqual(expect.stringContaining('$INSUNITS'))
            const codes = copy.findings.map(f => f.code)
            expect(codes).toContain('import.unitAssumed')
            expect(codes).not.toContain('import.bulgesChorded')
            expect(codes).not.toContain('import.entitiesUncut')
        }
        saveLocalFile.mockClear()
        // À 0,008 mm de rayon le noyau ignore les deux demi-cercles.
        await expect(scaleLocalFiche(record, { scale: 0.0004 })).rejects.toThrow('localImport.parseError')
        await expect(scaleLocalFiche(scaled, { scaleTarget: { mode: 'height', mm: 0.8 } })).rejects.toThrow('localImport.parseError')
        expect(saveLocalFile).not.toHaveBeenCalled()
    })

    it('conserve la conversion en mm du dessin source et son unité', async () => {
        const [record] = await importLocalBytes(drawing(100, [9, '$INSUNITS', 70, 1]), 'pouces.dxf', 'atelier')
        expect(record.sourceUnits).toBe(1)
        expect(record.parts[0].width).toBeCloseTo(50800)
        expect(record.findings.map(f => f.code)).toContain('import.unitConverted')
    })

    it('refuse dès le dépôt un trou inférieur à la tolérance après conversion en mm', async () => {
        saveLocalFile.mockClear()
        const bytes = drawing(100, [9, '$INSUNITS', 70, 1], 0.0003)
        await expect(importLocalBytes(bytes, 'pouces.dxf', 'atelier')).rejects.toThrow('localImport.arcUnsafe')
        expect(saveLocalFile).not.toHaveBeenCalled()
    })
})

describe('intégrité des contours après développement des arcs', () => {
    it('livre les deux demi-cercles à 1 mm du carré du même bloc malgré un jeu entre poses de 2 mm', async () => {
        const bytes = new TextEncoder().encode([
            0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
            rectangle(40),
            0, 'LWPOLYLINE', 5, 'AB', 8, 'CUT', 90, 2, 70, 1,
            10, 42, 20, 20, 42, 1, 10, 82, 20, 20, 42, 1,
            0, 'ENDSEC', 0, 'EOF', '',
        ].join('\n'))
        const [record] = await importLocalBytes(bytes, 'bloc.dxf', 'atelier')
        const scaled = await prepareArcRecord(await scaleLocalFiche(record, { scale: 0.5 }))
        expect(scaled.polylineArcs).toBe(true)
        const sources = { [scaled.slug]: new Uint8Array(scaled.dxfBytes) }
        const params = { sheets: [{ width: 500, height: 500, count: 1 }], space: 2, fillHoles: true }
        const files = [{ ...scaled, count: 1, rotations: [0] }]
        const built = await buildLocalPayload({ files, params, sources, profile: { timeBudgetSec: 2 } })
        attachRingHulls(built.payload, built.ringHulls)
        expect(built.payload.parts).toHaveLength(1)
        expect(built.payload.parts[0].blockParts).toHaveLength(2)
        const placed_items = [{ item_id: 0, transformation: { rotation: 0, translation: [210, 230] } }]
        const out = await assembleBrowserArtifacts({
            result: { alternatives: [{ bias: 'left', solution: { layouts: [{ container_id: 0, placed_items }] } }] },
            sources, payload: { ...built.payload, cutSources: built.cutSources }, jobSlug: 'bloc',
        })
        expect(out.cutExportError).toBeNull()
        expect(out.alternatives[0].dxfs).toHaveLength(1)
        const entities = [...readDxfEntities(out.alternatives[0].dxfs[0].content).values()].flat()
        const arcs = entities.filter(e => e.type === 'ARC')
        expect(arcs).toHaveLength(2)
        for (const arc of arcs) {
            expect(arc.c).toEqual([241, 240])
            expect(arc.r).toBe(10)
        }
        expect(arcs.map(a => [a.a0, a.a1 % 360])).toEqual(expect.arrayContaining([[180, 0], [0, 180]]))
        const square = entities.find(e => e.type === 'LWPOLYLINE' && e.layer === 'CUT')
        expect(arcs[0].c[0] - arcs[0].r - Math.max(...square.verts.map(v => v[0]))).toBe(1)
    })

    function source(bulge, other) {
        const [x, y, side] = other || []
        const second = other ? [0, 'LWPOLYLINE', 5, 'AB', 8, 'OTHER', 90, 4, 70, 1,
            10, x, 20, y, 10, x + side, 20, y, 10, x + side, 20, y + side, 10, x, 20, y + side] : []
        return new TextEncoder().encode([
            0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
            rectangle(40).replace('10\n40\n20\n40', '10\n40\n20\n40\n42\n' + bulge),
            ...second, 0, 'ENDSEC', 0, 'EOF', '',
        ].join('\n'))
    }

    it.each([
        ['fusion', 0.5, [0, 43, 40], 2, 0],
        ['trou traversé', -0.5, [18, 30, 4], 1, 1],
        ['contact tangent', 0.5, [0, 50, 40], 2, 0],
        ['auto-croisement', -2.1, null, 1, 0],
        ['pièce englobée sans intersection', 0.5, [18, 43, 4], 2, 0],
        ['trou sorti sans intersection', -0.5, [18, 34, 4], 1, 1],
    ])('refuse au dépôt et en reprise le cas %s', async (_label, bulge, other, count, holes) => {
        saveLocalFile.mockClear()
        const bytes = source(bulge, other)
        const { parts } = await geoImportFile(bytes)
        expect(parts).toHaveLength(count)
        expect(parts.flatMap(p => p.holes)).toHaveLength(holes)
        await expect(importLocalBytes(bytes, 'test.dxf', 'atelier')).rejects.toThrow('localImport.arcUnsafe')
        const dxfBytes = (await geoCanonicalDxf(bytes)).buffer
        await expect(prepareArcRecord({ parts, dxfBytes })).rejects.toThrow('unsupported_polyline_arc')
        expect(saveLocalFile).not.toHaveBeenCalled()
    })

    it('accepte les contours séparés même sur des calques différents', async () => {
        const [record] = await importLocalBytes(source(0.5, [0, 50.1, 40]), 'test.dxf', 'atelier')
        expect(record.parts).toHaveLength(2)
    })
})

describe('retouche de courbes conservées au DXF', () => {
    it('distingue deux segments en contact d’un recouvrement masqué par l’arrondi de l’import', async () => {
        const poses = [[0, 0, 5, 5], [0, 0, 45, 5]]
        const exact = await trial(rectangle(40), 0, poses)
        const rounded = await trial(rectangle(40.000049), 0, poses)
        expect(validateManualPlan(rounded.plan).ok).toBe(false)
        rounded.plan.sheets[0].items[1].x = 45.001
        for (const [run, gap] of [[exact, 0], [rounded, 0.000951]]) {
            const parts = (await run.exported(run.plan)).filter(e => e.type === 'LWPOLYLINE').slice(0, 2)
            const [a, b] = parts.map(p => p.verts.map(v => v[0]))
            expect(Math.min(...b) - Math.max(...a)).toBeCloseTo(gap, 8)
        }
    })

    it.each([0, 0.005])('refuse 9 µm de pénétration et accepte la pose sûre (jeu %s mm)', async space => {
        // L'anneau importé monte à 11,9903 mm, le véritable ARC à 12 mm.
        const { plan, exported } = await trial(halfDisk, space, [[0, 0, 5, 5], [0, 0, 5, 16.991]])
        expect(validateManualPlan(plan).ok).toBe(false)
        plan.sheets[0].items[1].y = 18
        const entities = await exported(plan)
        const arcs = entities.filter(e => e.type === 'ARC')
        const lines = entities.filter(e => e.type === 'LINE')
        expect(arcs).toHaveLength(2)
        expect(lines).toHaveLength(2)
        expect(lines[1].pts[1] - (arcs[0].c[1] + arcs[0].r)).toBeCloseTo(1, 6)
    })

    it('refuse un arc sortant de la tôle malgré son polygone intérieur', async () => {
        const { plan } = await trial(halfDisk, 0, [[0, 90, 11.991, 5]])
        expect(validateManualPlan(plan).ok).toBe(false)
    })

    it('écarte les arcs de polyligne importés en cordes mais livrés avec leur flèche', async () => {
        // Flèche de 10 mm sur une corde de 40 mm. Un intervalle apparent de
        // 3 mm entre les deux carrés cacherait 7 mm de recouvrement réel.
        const bulge = rectangle(40).replace('10\n40\n20\n40', '10\n40\n20\n40\n42\n0.5')
        await expect(trial(bulge, 2, [[0, 0, 5, 5], [0, 0, 5, 48]])).rejects.toThrow('unsupported')
        const automatic = await trial(bulge, 2, [[0, 0, 5, 5], [0, 0, 5, 48]], true)
        expect(automatic.placed).toBe(2)
        expect(automatic.cutExportError).toBe('cut_geometry_unverified')
        expect(automatic.alternatives[0].dxfs).toEqual([])
        const straight = await trial(rectangle(40), 2, [[0, 0, 5, 5], [0, 0, 5, 48]], true)
        expect(straight.cutExportError).toBeNull()
        expect(straight.alternatives[0].dxfs).toHaveLength(1)
    })

    it.each([0, 2])('réimporte les anciennes cordes sans mutation et contrôle les arcs avant livraison à %s mm', async space => {
        const bulge = rectangle(40).replace('10\n40\n20\n40', '10\n40\n20\n40\n42\n0.5')
        const invalid = await trial(bulge, space, [[0, 0, 5, 5], [0, 0, 5, 47]], true, true)
        expect(invalid.cutExportError || invalid.allAlternativesInvalid).toBeTruthy()
        const safe = await trial(bulge, space, [[0, 0, 5, 5], [0, 0, 5, 60]], true, true)
        expect(safe.cutExportError).toBeNull()
        const entities = [...readDxfEntities(safe.alternatives[0].dxfs[0].content).values()].flat()
        const arcs = entities.filter(e => e.type === 'ARC')
        expect(arcs).toHaveLength(2)
        expect(arcs[0].c[1] + arcs[0].r).toBeCloseTo(55, 6)
        expect(entities.filter(e => e.type === 'LINE').length).toBeGreaterThanOrEqual(6)
        const { plan, exported } = await trial(bulge, space, [[0, 0, 5, 5], [0, 0, 5, 60]], false, true)
        const edited = await exported(optimizeManualPlan(plan))
        expect(edited.filter(e => e.type === 'ARC')).toHaveLength(2)
    })

    it('réoptimise puis livre les deux cercles au jeu de 2 mm, bord compris', async () => {
        const { plan, exported } = await trial(disk, 2, [[0, 0, 9, 10], [0, 0, 65, 58]])
        const next = optimizeManualPlan(plan)
        expect(next.sheets).not.toEqual(plan.sheets)
        const circles = (await exported(next)).filter(e => e.type === 'CIRCLE')
        expect(circles).toHaveLength(2)
        for (const { c: [x, y], r } of circles) {
            expect(r).toBe(20)
            expect(Math.min(x, y, 180 - x, 140 - y) - r).toBeGreaterThanOrEqual(2 - 1e-8)
        }
        const [a, b] = circles
        expect(Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]) - a.r - b.r).toBeGreaterThanOrEqual(2 - 1e-8)
    })
})
