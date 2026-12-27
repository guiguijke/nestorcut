import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildSheetDxf } from '../composables/localBridge'
import { geoCanonicalDxf, geoImportFile } from '../composables/geometryClient'
import { prepareLayerPlan } from '../composables/localLayerPlan'
import { analyzeLayers, splitLayers } from '../utils/dxfLayers'
import { checkCutClearance } from '../utils/cutClearance'
import { readDxfEntities } from '../utils/dxfEntities'
import { previewSheetMarks } from '../utils/dxfMarkPreview'
import { shiftDxf } from '../utils/dxfOrigin'

// Exécuter le vrai worker et le bundle de production, y compris l'import
// des symboles et l'adaptateur de marquage ouvert.
beforeAll(async () => {
    const dir = path.resolve(__dirname, '../../public')
    const wasm = await import(pathToFileURL(path.join(dir, 'geometry/nest_geometry.js')).href)
    wasm.initSync({ module: new WebAssembly.Module(readFileSync(path.join(dir, 'geometry/nest_geometry_bg.wasm'))) })
    vi.stubGlobal('Worker', class {
        constructor(url) {
            const src = readFileSync(path.join(dir, url), 'utf8')
            const names = /import init, \{([^}]*)\}/.exec(src)[1].split(',').map(s => s.trim()).filter(Boolean)
            for (const n of names) expect(typeof wasm[n], n).toBe('function')
            const body = src.replace(/import init, \{[^}]*\} from '[^']*'/, '')
            this.self = { postMessage: data => this.onmessage({ data }) }
            new Function('self', 'init', ...names, body)(this.self, async () => {}, ...names.map(n => wasm[n]))
        }
        postMessage(data) { this.self.onmessage({ data: structuredClone(data) }) }
    })
})
afterAll(() => vi.unstubAllGlobals())

function source(...body) {
    return new TextEncoder().encode([0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES', ...body.flat(), 0, 'ENDSEC', 0, 'EOF', ''].join('\n'))
}
const rect = (h, x, layer = 'CUT_panel') => [0, 'LWPOLYLINE', 5, h, 8, layer, 90, 4, 70, 1,
    10, x, 20, 0, 10, x + 30, 20, 0, 10, x + 30, 20, 20, 10, x, 20, 20]
const mark = [0, 'LINE', 5, 'F', 8, 'MARK_label', 10, 4, 20, 3, 11, 12, 21, 3]
const point = [0, 'POINT', 5, 'E', 8, 'MARK_drill', 10, 8, 20, 7]
const plan = { marks: source(mark, point), groups: [{ handles: ['A'], marks: ['F', 'E'] }] }
const pose = (x, y, angle = 0, file_slug = 'part', handles = ['A']) => ({
    file_slug, item_id: '0', handles, angle, x, y,
})
const sheet = transforms => ({ bin_width: 150, bin_height: 100, transforms })
const payload = { layerPlans: { part: plan }, requestedSpace: 2, addOutShape: true }
const sources = { part: source(rect('A', 0)) }
const write = (layout, config = payload, docs = sources) => buildSheetDxf('job', 2, layout, config, docs)
const entities = text => [...readDxfEntities(text).values()].flat()

describe('export DXF des opérations', () => {
    it('livre la découpe et le marquage reclassés à l’import, sans la cotation extérieure', async () => {
        const input = source(rect('A', 0, 'Contour'),
            mark.map(x => x === 'MARK_label' ? 'Gravure' : x),
            [0, 'CIRCLE', 5, 'D', 8, 'NOTE', 10, 52, 20, 36, 40, 4])
        const roles = analyzeLayers(input).layers.map(l => ({
            name: l.name, role: { Contour: 'cut', Gravure: 'mark', NOTE: 'info' }[l.name],
        }))
        const split = splitLayers(input, roles)
        const cut = await geoCanonicalDxf(split.cut)
        const { parts } = await geoImportFile(split.cut)
        expect(parts).toHaveLength(1)
        const layerPlan = await prepareLayerPlan(parts, cut, split)
        const container = sheet([pose(5, 5, 0, 'part', parts[0].handles)])
        const file = await write(container, {
            layerPlans: { part: layerPlan }, cutSources: { part: { tol: 0.01, parts } },
        }, { part: cut })
        expect(entities(file.content).map(e => e.layer)).toEqual([
            split.layers.find(l => l.role === 'cut').output,
            'BIN_BOUNDARY',
            split.layers.find(l => l.role === 'mark').output,
        ])
        expect(file.content).not.toContain('NOTE')
        expect(entities(file.content).at(-1).pts).toEqual([9, 8, 17, 8])
    })
    it.each(['mm', 'inch'])('transporte les traits et points de chaque exemplaire, en %s', async outputUnit => {
        const container = sheet([pose(5, 5), pose(60, 10, Math.PI / 2)])
        const options = { ...payload, outputUnit }
        const file = await write(container, options)
        expect(file?.fileName).toBe('job_part_2.dxf')
        expect(file.cutCounts).toEqual([1, 1])
        expect(file.markCount).toBe(4)
        const all = entities(file.content)
        expect(all.map(e => e.layer)).toEqual(['CUT_panel', 'CUT_panel', 'BIN_BOUNDARY', 'OUT_SHAPE',
            'MARK_label', 'MARK_drill', 'MARK_label', 'MARK_drill'])
        const mm = outputUnit === 'inch' ? 25.4 : 1
        const svg = previewSheetMarks('<svg></svg>', { ...file, box: [150, 100] }, outputUnit)
        expect(svg).toContain(`translate(0 100) scale(${mm} ${-mm})`)
        expect(svg).toContain('M' + all[4].pts.join(' '))
        expect(svg).toContain('M' + all[6].pts.join(' '))
        expect(svg).not.toContain('MARK_')
        const coords = a => a.map(n => Math.round(n * mm * 1e6) / 1e6)
        expect(coords(all[4].pts)).toEqual([9, 8, 17, 8])
        expect(coords(all[5].c)).toEqual([13, 12])
        expect(coords(all[6].pts)).toEqual([57, 14, 57, 22])
        expect(coords(all[7].c)).toEqual([53, 18])
        expect(coords(entities(shiftDxf(file.content, 75 / mm, 50 / mm))[7].c)).toEqual([-22, -32])
        const report = {}
        expect(checkCutClearance(report, [file], [container], options)).toBe(true)
        expect(report.cutClearance.status).toBe('measured')
        expect(report.cutClearance.edgeMm).toBeCloseTo(5, 10)
        expect(report.cutClearance.gapMm).toBeCloseTo(5, 10)
        expect(checkCutClearance({}, [file], [container], { ...options, requestedSpace: 6 })).toBe(false)
        const lines = file.content.split('\n')
        const handles = [], layers = [], refs = []
        for (let i = 0; i + 1 < lines.length; i += 2) {
            if (lines[i] === '5') handles.push(lines[i + 1])
            if (lines[i] === '330') refs.push(lines[i + 1])
            if (lines[i] === '0' && lines[i + 1] === 'LAYER') layers.push(lines[i + 11])
        }
        expect(new Set(handles).size).toBe(handles.length)
        expect(layers).toEqual([...new Set(all.map(e => e.layer))])
        expect(refs).toEqual(['0', ...layers.map(() => handles[0])])
    })
    it('partage la table de calques entre deux dessins et conserve les zones interdites', async () => {
        const arc = [0, 'ARC', 5, 'F', 8, 'MARK_label', 10, 10, 20, 10, 40, 4, 50, 0, 51, 90]
        const ring = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
        const selection = { tol: 0.01, parts: [{ coordinates: ring(30, 20), holes: [], handles: ['A'] }] }
        const container = { ...sheet([pose(5, 5), pose(70, 5, Math.PI / 2, 'two')]), container_id: 0 }
        const options = {
            ...payload,
            layerPlans: { part: plan, two: { marks: source(arc), groups: [{ handles: ['A'], marks: ['F'] }] } },
            cutSources: { part: selection, two: selection },
            instance: { bins: [{ id: 0 }] },
            shapedSheets: [{ id: 0, shape: {
                outer: ring(150, 100), inner: [ring(10, 10).map(([x, y]) => [x + 80, y + 5])],
            } }],
        }
        const file = await write(container, options, { ...sources, two: sources.part })
        const all = entities(file.content)
        expect(all.map(e => e.layer)).toEqual(['CUT_panel', 'CUT_panel', 'BIN_BOUNDARY', 'FORBIDDEN_ZONE',
            'MARK_label', 'MARK_drill', 'MARK_label'])
        expect(all.at(-1)).toMatchObject({ type: 'ARC', c: [60, 15], r: 4, a0: 90, a1: 180 })
        const report = {}
        expect(checkCutClearance(report, [file], [container], options)).toBe(true)
        expect(report.cutClearance).toMatchObject({ status: 'measured', zoneMm: 10 })
    })
    it('suit les pièces des blocs et ne réutilise pas les traits sur une autre tôle', async () => {
        const docs = { part: source(rect('A', 0), rect('B', 40)) }
        const options = { ...payload, layerPlans: { part: { ...plan, groups: [
            ...plan.groups, { handles: ['B'], marks: [] },
        ] } } }
        const both = await write(sheet([pose(5, 5, 0, 'part', ['A', 'B'])]), options, docs)
        expect(both?.markCount).toBe(2)
        expect(both.cutCounts).toEqual([2])
        const single = await write(sheet([pose(5, 5, 0, 'part', ['B'])]), options, docs)
        expect(entities(single.content).map(e => e.layer)).toEqual(['CUT_panel', 'BIN_BOUNDARY', 'OUT_SHAPE'])
    })
    it('réserve le préfixe de marquage dans un lot mixte, jamais dans un ancien dossier seul', async () => {
        const docs = { ...sources, legacy: source(rect('A', 0, 'MARK_label')) }
        const old = pose(60, 5, 0, 'legacy')
        const file = await write(sheet([pose(5, 5), old]), payload, docs)
        expect(entities(file.content).map(e => e.layer)).toEqual([
            'CUT_panel', 'CUT_MARK_label', 'BIN_BOUNDARY', 'OUT_SHAPE', 'MARK_label', 'MARK_drill',
        ])
        const legacy = await write(sheet([old]), {}, docs)
        expect(entities(legacy.content)[0].layer).toBe('MARK_label')
        const noMarks = { marks: null, groups: [{ handles: ['A'], marks: [] }] }
        const plain = sheet([pose(5, 5)])
        const noInk = await write(plain, { layerPlans: { part: noMarks } })
        expect(noInk).toEqual(await write(plain, {}))
    })
    it('refuse une marque sans propriétaire, dupliquée, absente ou portée par un calque de coupe', async () => {
        for (const bad of [
            { ...plan, groups: [] },
            { ...plan, groups: [{ handles: ['A'], marks: ['F'] }] },
            { ...plan, groups: [{ handles: ['A'], marks: ['F', 'F', 'E'] }] },
            { ...plan, marks: source(mark) },
            { ...plan, marks: source(mark.map(t => t === 'MARK_label' ? 'CUT_label' : t), point) },
        ]) {
            expect(await write(sheet([pose(5, 5)]), { layerPlans: { part: bad } })).toBeNull()
        }
    })
})
