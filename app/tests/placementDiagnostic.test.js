import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildLocalPayload, diagnoseUnplaced } from '../composables/localPayloadBuilder'
import { itemUnplaceableTarget } from '../composables/localGeomError'
import { makeSheetRecord, ringArea, ringBbox } from '../utils/sheetShape'

const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
const sheet = (width, height, count = 1) => ({ width, height, count })
const target = { slug: 'b', part: 0 }
const part = (width, height) => ({ coordinates: box(width, height), handles: ['A'], holes: [] })

describe('diagnostic local de la pièce signalée par le moteur', () => {
    const map = [{ id: 0, slug: 'a', part: 0 }, { id: 1, ...target }]
    function check({ coords = box(998, 498), rotations = [0, 90, 180, 270], edge, space = 2,
        margin = 0, sheets = [sheet(1000, 500)], hit = target } = {}) {
        return diagnoseUnplaced(hit, map, {
            parts: [{ id: 0, file_slug: 'a', coords: box(10, 10) }, { id: 1, file_slug: 'b', coords, rotations }],
            requestedSpace: space, requestedEdge: edge, engineConfig: { min_item_separation: space + margin },
        }, sheets)
    }

    it('repart de la bonne pièce après réduction, sans confondre bord implicite et zéro', () => {
        const hit = itemUnplaceableTarget('item_unplaceable:0:', map, [1])
        expect(check({ hit })).toMatchObject({
            ...target, kind: 'too_large', minWidth: 1002, minHeight: 502, missingWidth: 2, missingHeight: 2,
        })
        expect(check({ hit, edge: 0 })).toMatchObject({
            ...target, kind: 'search', edge: 0, space: 2, minWidth: 998, minHeight: 498, slackWidth: 2, slackHeight: 2,
        })
        expect(check({ edge: 1 })).toMatchObject({ kind: 'tight', slackWidth: 0, slackHeight: 0 })
        expect(check({ hit: { slug: 'b', part: 1 } })).toBeNull()
    })

    it('sépare réserve de courbes, distance au bord et jeu entre pièces', () => {
        const result = check({ edge: 1, margin: 0.05, space: 3 })
        expect(result.kind).toBe('too_large')
        expect(result.margin).toBeCloseTo(0.05)
        expect(result.missingHeight).toBeCloseTo(0.1)
        expect(result.missingWidth).toBeCloseTo(0.1)
    })

    it('retient la meilleure marge parmi les formats actifs et angles déjà autorisés', () => {
        expect(check({ edge: 1, sheets: [sheet(2000, 2000, 0), sheet(1000, 500), sheet(600, 1100)] }))
            .toMatchObject({ sheet: 2, angle: 90, kind: 'search', alternative: null })
        expect(check({ sheets: [sheet(2000, 2000, 0)] })).toBeNull()
    })

    it('teste la boîte du vrai contour à 45° puis ne suggère plus cette rotation si elle est permise', () => {
        const coords = [[0, 0], [80, 80], [75, 85], [-5, 5], [0, 0]]
        const sheets = [sheet(20, 130)]
        const alt = check({ coords, sheets }).alternative
        expect(alt.angle).toBe(45)
        expect(alt.width).toBeCloseTo(Math.sqrt(50))
        expect(alt.minHeight).toBeCloseTo(Math.sqrt(12800) + 4)
        expect(check({ coords, sheets, rotations: [45, 135] }).alternative).toBeNull()
    })

    it('ne promet rien pour une chute irrégulière, un ajustement limite ou un surplomb', () => {
        const rotations = [0]
        expect(check({ rotations, sheets: [{ ...sheet(550, 1200), shaped: { zones: [{}] } }] }))
            .toMatchObject({ kind: 'shape', alternative: null })
        expect(check({ rotations, sheets: [sheet(502, 1002)] }).alternative).toBeNull()
        expect(check({ rotations, edge: -1, sheets: [sheet(550, 1200)] }).alternative).toBeNull()
    })

    it('écarte une rotation admise par la simplification mais refusée par le contour source', async () => {
        const coordinates = [[0, 0], [45, -0.045], [90, 0], [90, 20], [45, 20.045], [0, 20], [0, 0]]
        const files = [{ slug: 'b', count: 1, rotations: [0], parts: [{ coordinates, holes: [], handles: ['A'] }] }]
        const params = { sheets: [sheet(20.05, 100)], space: 0 }
        const err = await buildLocalPayload({ files, params }).catch(e => e)
        expect(err.__diagnostic).toMatchObject({ kind: 'too_large', alternative: null })
        expect(err.__diagnostic.height).toBeCloseTo(20.09)
        expect(err.__diagnostic.missingWidth).toBeCloseTo(69.95)
        // À 90° une fois l'angle autorisé, même calcul après le refus moteur.
        const payload = {
            parts: [{ id: 1, file_slug: 'b', coords: box(90, 20), rotations: [90], ringHull: coordinates }],
            requestedSpace: 0, engineConfig: { min_item_separation: null },
        }
        const result = diagnoseUnplaced(target, map, payload, params.sheets)
        expect(result.width).toBeCloseTo(20.09)
        expect(result.missingWidth).toBeCloseTo(0.04)
        const edgeErr = await buildLocalPayload({
            files: [{ ...files[0], rotations: [90] }], params: { ...params, edgeDistance: 1 },
        }).catch(e => e)
        expect(edgeErr.message).toBe('edge_too_large')
        expect(edgeErr.__edge.maxEdgeMm).toBeUndefined()
    })

    it('évalue les rotations sur les rectangles du stock mixte sans les certifier sur une chute', async () => {
        const ring = box(30, 30)
        const shapeId = 'sheet-lx2k9f0a-ab12cd'
        const record = makeSheetRecord({
            id: shapeId, projectSlug: 'p', name: 'Stock', sourceFileName: 's.dxf', sourceUnits: 'mm',
            contours: [{ ring, depth: 1, parent: null, areaMm2: ringArea(ring), bbox: ringBbox(ring) }],
            outlineIndex: 0, forbidden: [], addedAt: 1,
        })
        const files = [{ slug: 'b', count: 1, rotations: [0], parts: [part(90, 20)] }]
        const params = { sheets: [sheet(60, 110), { ...sheet(30, 30), shapeId }], space: 1 }
        await expect(buildLocalPayload({ files, params }, { getSheetRecord: async () => record })).rejects.toMatchObject({
            __diagnostic: { sheet: 0, kind: 'too_large', alternative: {
                sheet: 0, angle: 90, slackWidth: expect.closeTo(38), slackHeight: expect.closeTo(18),
            } },
        })
    })

    it('utilise le bloc complet et la quantité réelle de la tôle illimitée', async () => {
        const second = part(10, 10)
        second.coordinates = second.coordinates.map(([x, y]) => [x + 80, y])
        const files = [{ slug: 'b', count: 1, rotations: [0], parts: [part(10, 10), second] }]
        const params = { sheets: [{ width: 70, height: 100, unlimited: true }], space: 1 }
        await expect(buildLocalPayload({ files, params })).rejects.toMatchObject({
            __diagnostic: { ...target, block: true, width: 90, missingWidth: 22, alternative: { angle: 90 } },
        })
        expect(files[0].rotations).toEqual([0])
    })
})

describe('refus privés du constructeur et du moteur', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localFilesStore')
        vi.doUnmock('../composables/geometryClient')
        vi.doUnmock('../composables/localPool')
        vi.resetModules()
    })

    async function run(params) {
        const files = ['a', 'b'].map(slug => ({ slug, count: 1, rotations: [0] }))
        const fail = []
        vi.stubGlobal('$fetch', async (url, opts) => {
            if (url.endsWith('/local-payload')) return {
                mode: 'client-built', files, params, localConfig: { timeBudgetSec: 2, walks: 1 },
            }
            fail.push([url, opts.body])
            return { ok: true }
        })
        vi.doMock('../composables/localFilesStore', () => ({
            getLocalFile: async slug => ({
                slug, name: 'private.dxf', dxfBytes: new Uint8Array([1]),
                parts: [slug === 'a' ? part(10, 10) : part(90, 20)],
            }),
        }))
        vi.doMock('../composables/geometryClient', () => ({
            geoOpenHoles: vi.fn(), geoPinwheelCapacity: vi.fn(), geoOffsetRing: vi.fn(),
        }))
        vi.doMock('../composables/localPool', () => ({
            resolvePoolShape: () => ({ walks: 1, concurrency: 1 }),
            runPool: async () => ({ ok: false, error: 'item_unplaceable:1: private engine message' }),
        }))
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        const res = await runLocalJobPrivate('job', { projectSlug: 'p' })
        return { res, fail }
    }

    it.each([
        ['part_too_large', { sheets: [sheet(60, 110)], space: 1 }, 32, 90],
        ['edge_too_large', { sheets: [sheet(100, 110)], edgeDistance: 6, space: 1 }, 2, 45],
    ])('chiffre le déficit du second fichier et propose la rotation au meilleur jeu (%s)', async (error, params, deficit, angle) => {
        const { res, fail } = await run(params)
        expect(res).toMatchObject({ ok: false, error, diagnostic: {
            ...target, kind: 'too_large', missingWidth: deficit, missingHeight: 0, alternative: { angle },
        } })
        expect(fail).toEqual([['/api/results/job/local-fail', { error }]])
    })

    it('conserve le diagnostic du solve en mémoire, sans le transmettre au remboursement', async () => {
        const { res, fail } = await run({ sheets: [sheet(92, 110)], space: 1 })
        expect(res).toMatchObject({ error: 'item_unplaceable', diagnostic: { kind: 'tight', ...target } })
        expect(fail).toEqual([['/api/results/job/local-fail', { error: 'item_unplaceable', geom: target }]])
        const registry = await import('../composables/localSolverRegistry')
        registry.configureSolver({ run: async () => res, cancel: async () => {} })
        const enqueue = () => registry.ensureJob({ slug: 'job' }, { projectSlug: 'p' })
        enqueue()
        await vi.waitFor(() => expect(registry.progressFor('p').phase).toBe('error'))
        expect(registry.progressFor('p').diagnostic).toEqual(res.diagnostic)
        expect(enqueue().diagnostic).toBeNull()
    })
})
