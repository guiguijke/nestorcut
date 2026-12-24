import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyArchive } from '../composables/archiveCopy'
import { scaleLocalFiche, resetLocalFicheScale } from '../composables/localImport'
import * as geometry from '../composables/geometryClient'
import { makeSheetRecord } from '../utils/sheetShape'

const state = vi.hoisted(() => ({
    saveLocalFile: vi.fn(), saveSheet: vi.fn(), listProjectSheets: vi.fn(),
    deleteProject: vi.fn(), purgeProjectFiles: vi.fn(), deleteProjectSheets: vi.fn(),
}))
vi.mock('../composables/localFilesStore', () => ({
    ...state, makeLocalFileSlug: name => 'new-' + name,
}))
vi.mock('../composables/localSheetsStore', () => state)
vi.mock('../composables/projects', () => state)

const bytes = (width = 45) => new TextEncoder().encode([
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '5', '5E', '90', '4', '70', '1',
    '10', '0', '20', '0', '10', width, '20', '0',
    '10', width, '20', '30', '10', '0', '20', '30',
    '0', 'ENDSEC', '0', 'EOF', '',
].join('\r\n')).buffer
const ring = [[0, 0], [45, 0], [45, 30], [0, 30], [0, 0]]
const part = { width: 45, height: 30, coordinates: ring, handles: ['5E'], color: '#AABBCC', holes: [] }
const piece = { processingStatus: 'done', parts: [part], explodedFromSlug: 'parent', explodedFrom: 'all.dxf' }
let archive, args, fetch
beforeEach(() => {
    vi.resetAllMocks()
    state.listProjectSheets.mockResolvedValue([])
    archive = {
        slug: 'old', files: [
            { ...piece, slug: 'b', name: 'b.dxf', explodedIndex: 2 },
            { ...piece, slug: 'a', name: 'a.dxf', explodedIndex: 1, importScale: 3, importScaleApplied: true },
        ],
    }
    args = {
        slug: 'old', title: 'project', isCurrent: () => true,
        seedProjectSnapshot: vi.fn(), appVersion: '1',
        settings: {
            params: {
                sheets: [{ width: '48', height: '96', count: '2' }],
                space: '0.2', edgeDistance: '0.12', directions: ['left'], fillHoles: true,
            },
            paramsUnit: 'inch',
            files: [
                { slug: 'a', count: 0, rotation: null, ratio: 3, maxFillPriority: 4 },
                { slug: 'b', count: 5, rotation: '[90,180]' },
            ],
        },
    }
    fetch = vi.fn(async url => {
        if (url === '/api/project/old/archive') return archive
        if (url === '/api/project') return { slug: 'device' }
        if (url === '/api/files/project/dxf/a.orig') return bytes(15)
        if (url === '/api/files/project/dxf/a' || url === '/api/files/project/dxf/b') return bytes()
        throw new Error(url)
    })
    vi.stubGlobal('$fetch', fetch)
})
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('Copie locale explicite', () => {
    it('préserve les DXF, la géométrie, les groupes, le rang, les zéros et les réglages sans donner le dessin au serveur', async () => {
        await expect(copyArchive(args)).resolves.toEqual({ slug: 'device' })
        expect(fetch.mock.calls.filter(([, options]) => options.body)).toEqual([
            ['/api/project', { method: 'POST', body: { local: true, copyFrom: 'old' } }],
        ])
        const [a, b] = state.saveLocalFile.mock.calls.map(([record]) => record)
        expect(a).toMatchObject({
            projectSlug: 'device', name: 'a.dxf', parts: [part], importScaleApplied: true, importScale: 3,
            explodedFrom: 'all.dxf', explodedIndex: 1,
        })
        expect(new Uint8Array(a.dxfBytes)).toEqual(new Uint8Array(bytes()))
        expect(new Uint8Array(a.origDxfBytes)).toEqual(new Uint8Array(bytes(15)))
        expect(a.previewSvg).toContain('data:image/svg+xml')
        expect(a.explodedFromSlug).not.toBe('parent')
        expect(b.explodedFromSlug).toBe(a.explodedFromSlug)
        expect(a.archiveSettings).toMatchObject({ params: args.settings.params, paramsUnit: 'inch' })
        expect(b.archiveSettings).toEqual(a.archiveSettings)
        expect(a.archiveSelection).toEqual({ count: 0, rotation: null, ratio: 3, priority: 4 })
        expect(b.archiveSelection).toMatchObject({ count: 5, rotation: '[90,180]' })
        expect(args.seedProjectSnapshot).toHaveBeenCalledWith('/api/project/device', expect.objectContaining({
            params: args.settings.params, paramsUnit: 'inch',
            countBySlug: { [a.slug]: 0, [b.slug]: 5 },
            ratioBySlug: { [a.slug]: 3 }, priorityBySlug: { [a.slug]: 4 },
            rotationBySlug: { [a.slug]: null, [b.slug]: '[90,180]' },
        }))
    })
    it('copie une fille à échelle héritée puis restaure son DXF après une nouvelle échelle', async () => {
        archive.files[1].inheritedScale = true
        await copyArchive(args)
        const [child] = state.saveLocalFile.mock.calls[0]
        expect(fetch.mock.calls.some(([url]) => url.endsWith('.orig'))).toBe(false)
        expect(child).toMatchObject({ importScale: 3, importScaleApplied: true, parts: [part] })
        expect(child.origDxfBytes).toBeUndefined()
        expect(new Uint8Array(child.dxfBytes)).toEqual(new Uint8Array(bytes()))
        vi.spyOn(geometry, 'geoCanonicalDxfScaled').mockResolvedValue(new Uint8Array(bytes(90)))
        vi.spyOn(geometry, 'geoImportFile').mockResolvedValue({ parts: [part] })
        state.saveLocalFile.mockImplementation(async record => record)
        const scaled = await scaleLocalFiche(child, { scale: 2 })
        expect(scaled.importScale).toBe(6)
        expect(new Uint8Array(scaled.origDxfBytes)).toEqual(new Uint8Array(child.dxfBytes))
        const reset = await resetLocalFicheScale(scaled)
        expect(new Uint8Array(reset.dxfBytes)).toEqual(new Uint8Array(child.dxfBytes))
    })
    it('duplique la forme de tôle et réaffecte la référence', async () => {
        args.settings.params.sheets[0].shapeId = 'shape'
        state.listProjectSheets.mockResolvedValue([makeSheetRecord({
            id: 'shape', projectSlug: 'old', name: 'Stock', outlineIndex: 0, forbidden: [],
            contours: [{ ring, depth: 0, parent: null, areaMm2: 1350, bbox: [0, 0, 45, 30] }],
        })])
        await copyArchive(args)
        const [shape] = state.saveSheet.mock.calls[0]
        expect(shape.slug).not.toBe('shape')
        expect(shape.projectSlug).toBe('device')
        expect(args.seedProjectSnapshot.mock.calls[0][1].params.sheets[0].shapeId).toBe(shape.slug)
    })
    it.each([
        ['démo', () => { archive.isDemo = true }],
        ['purgé', () => { archive.files[0].expired = true }],
        ['absent', () => { archive.files.pop() }],
        ['autre projet', () => { archive.slug = 'other' }],
        ['incomplet', () => { archive.files[0].processingStatus = 'in-progress' }],
        ['poignée introuvable', () => { archive.files[0].parts = [{ ...part, handles: ['BB'] }] }],
        ['forme perdue', () => { args.settings.params.sheets[0].shapeId = 'missing' }],
        ['échelle non restaurable', () => { archive.files[0].importScaleApplied = true }],
        ['fiche ordinaire sans original', () => {
            Object.assign(archive.files[0], { explodedFromSlug: null, importScaleApplied: true, inheritedScale: true })
        }],
        ['navigation', () => { args.isCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false) }],
    ])('refuse sans créer ni écrire (%s)', async (_label, change) => {
        change()
        await expect(copyArchive(args)).rejects.toThrow()
        expect(fetch.mock.calls.some(([, options]) => options.body)).toBe(false)
        expect(state.saveLocalFile).not.toHaveBeenCalled()
        expect(state.deleteProject).not.toHaveBeenCalled()
    })
    it('en cas de quota IndexedDB, ne retire que la nouvelle copie', async () => {
        state.saveLocalFile.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('quota'))
        await expect(copyArchive(args)).rejects.toThrow('quota')
        expect(state.deleteProject.mock.calls).toEqual([[{ slug: 'device', local: true }]])
        expect(state.purgeProjectFiles.mock.calls).toEqual([['device']])
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
    })
})
