import { readFileSync } from 'node:fs'
import { beforeAll, expect, it, vi } from 'vitest'
import * as geometry from '../../public/geometry/nest_geometry.js'
import { explodeLocalFiche, importLocalFiles, resetLocalFicheScale, scaleLocalFiche } from '../composables/localImport'
import { createLayerReview, markLayerFile } from '../composables/dxfLayerReview'
import { readDxfEntities } from '../utils/dxfEntities'

const saved = vi.hoisted(() => [])
vi.mock('../composables/localFilesStore', () => ({
    makeLocalFileSlug: () => 'local-' + saved.length,
    saveLocalFile: async record => {
        saved.push(structuredClone(record))
        return saved.at(-1)
    },
    replaceLocalFileWithParts: async (_, children) => saved.push(...children),
}))
vi.mock('../composables/geometryClient', () => ({
    geoImportFile: async bytes => JSON.parse(geometry.import_file(bytes, 0.01)),
    geoCanonicalDxf: async bytes => geometry.canonical_dxf(bytes, 0.01),
    geoCanonicalDxfScaled: async (bytes, scale) => geometry.canonical_dxf_scaled(bytes, scale),
    geoExtractDxfParts: async (bytes, parts) => geometry.extract_dxf_parts(bytes, JSON.stringify(parts), 0.01)
        .map(child => ({ bytes: child.bytes, imported: JSON.parse(child.imported) })),
    IMPORT_MAX_ENTITIES: 10000,
}))

beforeAll(() => {
    const wasm = readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url))
    geometry.initSync({ module: new WebAssembly.Module(wasm) })
})

function drawing(mark, extra = [], layer = 'GRAVURE') {
    const lines = [0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4,
        0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
        0, 'LWPOLYLINE', 5, 'AA', 8, 'Profil', 90, 4, 70, 1, 10, 5, 20, 5, 10, 95, 20, 5,
        10, 95, 20, 85, 10, 5, 20, 85,
        0, 'CIRCLE', 5, 'AB', 8, 'Profil', 10, 45, 20, 35, 40, 8,
        0, mark[0], 5, 'AC', 8, layer, ...mark.slice(1), ...extra, 0, 'ENDSEC', 0, 'EOF', '']
    const bytes = new TextEncoder().encode(lines.join('\n'))
    return { name: 'plaque.dxf', size: bytes.length, arrayBuffer: async () => bytes.buffer }
}

const { request: layerReview, review: reviewLayers, apply: applyLayerReview, cancel: cancelLayerReview } = createLayerReview()
const load = file => importLocalFiles(file, 'p', { reviewLayers })
async function review(file, change = {}) {
    const result = load(file)
    await vi.waitFor(() => expect(layerReview.value).toBeTruthy())
    await applyLayerReview(layerReview.value.layers.map(({ name, role }) => ({ name, role: change[name] || role })))
    if (layerReview.value) {
        const error = layerReview.value.error
        cancelLayerReview()
        await result
        throw Error(error)
    }
    return (await result)[0]
}
const entities = data => [...readDxfEntities(data).values()].flat()
const line = ['LINE', 10, 20, 20, 15, 11, 80, 21, 15]

it('garde le marquage fermé distinct du vrai trou, même après deux mises à l’échelle et un retour', async () => {
    const file = drawing(['CIRCLE', 10, 25, 20, 15, 40, 4],
        [0, 'CIRCLE', 5, 'AD', 8, 'Cotes', 10, 150, 20, 50, 40, 40])
    const original = await review(file)
    expect(original.parts).toHaveLength(1)
    expect(original.parts[0].holes).toHaveLength(1)
    expect(entities(original.dxfBytes).map(e => e.layer)).toEqual(['CUT_Profil', 'CUT_Profil'])
    const first = await scaleLocalFiche(original, { scale: 2 })
    const second = await scaleLocalFiche(first, { scale: 1.5 })
    expect(entities(second.layerPlan.marks)[0]).toMatchObject({ c: [75, 45], r: 12, layer: 'MARK_GRAVURE' })
    const restored = await resetLocalFicheScale(second)
    expect(restored.layerPlan).toEqual(original.layerPlan)
})

it('propose les rôles à la demande sur des noms génériques et conserve les traits ouverts', async () => {
    const file = drawing(line, [], 'L2')
    markLayerFile(file)
    const result = await review(file, { L2: 'mark' })
    expect(entities(result.layerPlan.marks)[0]).toMatchObject({ layer: 'MARK_L2', pts: [20, 15, 80, 15] })
})

it.each([
    ['dans un trou', ['POINT', 10, 45, 20, 35]],
    ['traverse un trou', ['LINE', 10, 20, 20, 35, 11, 80, 21, 35]],
    ['sort du profil', ['CIRCLE', 10, 10, 20, 15, 40, 8]],
    ['hors pièce', ['LINE', 10, 102, 20, 35, 11, 112, 21, 35]],
])('n’enregistre rien si la marque est %s', async (_, mark) => {
    const n = saved.length
    await expect(review(drawing(mark))).rejects.toThrow('outside')
    expect(saved).toHaveLength(n)
})

it('rejette un point entre l’arc du perçage et sa corde mais accepte la matière voisine', async () => {
    const point = x => {
        const rows = [0, 'SECTION', 2, 'ENTITIES',
            0, 'CIRCLE', 5, 'AA', 8, 'Profil', 10, 20, 20, 20, 40, 19,
            0, 'CIRCLE', 5, 'AB', 8, 'Profil', 10, 20, 20, 20, 40, 10,
            0, 'POINT', 5, 'AC', 8, 'Gravure', 10, x, 20, 20.4421161209648, 0, 'ENDSEC', 0, 'EOF', '']
        const bytes = new TextEncoder().encode(rows.join('\n'))
        return { name: 'point.dxf', size: bytes.length, arrayBuffer: async () => bytes.buffer }
    }
    await expect(review(point(29.985331159726478))).rejects.toThrow('outside')
    expect((await review(point(30.1))).layerPlan.groups[0].marks).toHaveLength(1)
})

it('éclate le bloc en laissant son trait à la bonne pièce', async () => {
    const parent = await review(drawing(line, [0, 'CIRCLE', 5, 'AF', 8, 'Profil', 10, 140, 20, 45, 40, 15]))
    const children = await explodeLocalFiche(parent)
    expect(children).toHaveLength(2)
    const marked = children.find(child => child.layerPlan.marks)
    expect(marked.parts[0].holes).toHaveLength(1)
    expect(entities(marked.layerPlan.marks)[0].pts).toEqual([20, 15, 80, 15])
    expect(children.find(child => child !== marked).layerPlan.marks).toBeNull()
})

it('réimporte les deux cadres réduits sans raccord, chacun avec son trou et un seul avec sa gravure', async () => {
    const rows = [0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES']
    let handle = 16
    const add = (type, layer, ...fields) => rows.push(0, type, 5, (handle++).toString(16), 8, layer, ...fields)
    for (const x of [0, 60]) {
        add('LINE', 'Profil', 10, x, 20, 0, 11, x, 21, 40)
        add('LINE', 'Profil', 10, x, 20, 40, 11, x + 40, 21, 40)
        add('LINE', 'Profil', 10, x + 40, 20, 40, 11, x + 40, 21, 0)
        add('CIRCLE', 'Profil', 10, x + 20, 20, 20, 40, 5)
    }
    add('LWPOLYLINE', 'Profil', 90, 3, 70, 0, 10, -10, 20, 0, 10, 50, 20, 0, 10, 110, 20, 0)
    add('LINE', 'GRAVURE', 10, 64, 20, 8, 11, 96, 21, 8)
    rows.push(0, 'ENDSEC', 0, 'EOF', '')
    const bytes = new TextEncoder().encode(rows.join('\n'))
    const parent = await review({ name: 'cadres.dxf', size: bytes.length, arrayBuffer: async () => bytes.buffer })
    const scaled = await scaleLocalFiche(parent, { scale: 0.5 })
    expect(scaled.parts).toHaveLength(2)
    const children = await explodeLocalFiche(scaled)
    expect(children).toHaveLength(2)
    const starts = []
    for (const child of children) {
        const { parts } = JSON.parse(geometry.import_file(new Uint8Array(child.dxfBytes), 0.01))
        expect(parts).toHaveLength(1)
        expect(parts[0].holes).toHaveLength(1)
        const x = Math.min(...parts[0].coordinates.map(([u]) => u))
        starts.push(x)
        const ink = entities(child.dxfBytes)
        expect(ink).toHaveLength(5)
        expect(ink.every(e => e.layer === 'CUT_Profil')).toBe(true)
        expect(ink.find(e => e.type === 'CIRCLE')).toMatchObject({ c: [x + 10, 10], r: 2.5 })
        expect(ink.filter(e => e.type === 'LINE').map(e => e.pts)).toEqual(expect.arrayContaining([
            [x, 0, x, 20], [x, 20, x + 20, 20], [x + 20, 20, x + 20, 0], [x, 0, x + 20, 0],
        ]))
        if (x === 0) expect(child.layerPlan.marks).toBeNull()
        else expect(entities(child.layerPlan.marks)).toMatchObject([{ layer: 'MARK_GRAVURE', pts: [32, 4, 48, 4] }])
    }
    expect(starts.sort((a, b) => a - b)).toEqual([0, 30])
})

it('importe simultanément le même DXF avec un marquage différent par éditeur', async () => {
    const a = createLayerReview(), b = createLayerReview()
    const file = drawing(line)
    const first = importLocalFiles(file, 'a', { reviewLayers: a.review })
    const second = importLocalFiles(file, 'b', { reviewLayers: b.review })
    try {
        await vi.waitFor(() => {
            expect(a.request.value?.name).toBe(file.name)
            expect(b.request.value?.name).toBe(file.name)
        })
        const draft = a.request.value
        await b.apply(b.request.value.layers.map(({ name, role }) => ({ name, role: role === 'mark' ? 'info' : role })))
        expect(b.request.value).toBeNull()
        expect(a.request.value).toBe(draft)
        await a.apply(draft.layers.map(({ name, role }) => ({ name, role })))
        expect(a.request.value).toBeNull()
        const [[marked], [plain]] = await Promise.all([first, second])
        expect(marked.projectSlug).toBe('a')
        expect(plain.projectSlug).toBe('b')
        expect(entities(marked.layerPlan.marks)).toHaveLength(1)
        expect(plain.layerPlan.marks).toBeNull()
    } finally {
        a.cancel(true)
        b.cancel(true)
        await Promise.allSettled([first, second])
    }
})

it('ferme uniquement la demande de calques du dépôt annulé', async () => {
    const abort = new AbortController()
    const first = importLocalFiles({ ...drawing(line), name: 'one.dxf' }, 'p', { reviewLayers, signal: abort.signal })
    await vi.waitFor(() => expect(layerReview.value?.name).toBe('one.dxf'))
    const second = load({ ...drawing(line), name: 'two.dxf' })
    try {
        abort.abort()
        await vi.waitFor(() => expect(layerReview.value?.name).toBe('two.dxf'))
    } finally {
        cancelLayerReview(true)
        await Promise.allSettled([first, second])
    }
})
