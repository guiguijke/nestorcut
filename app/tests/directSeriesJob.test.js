import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hydrateLocalItems, invalidateLocalRecords, loadLocalRecords } from '../composables/localHydrate'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'
import { buildClientPayload, runLocalJobPrivate } from '../composables/localJobPrivate'
import { geoExportDxfSheet } from '../composables/geometryClient'

const io = vi.hoisted(() => ({
    files: [], geo: null, pool: vi.fn(), save: vi.fn(), history: vi.fn(), post: vi.fn(),
}))
vi.mock('../composables/localFilesStore', () => ({ getLocalFile: async slug => io.files.find(f => f.slug === slug) }))
vi.mock('../composables/localPool', async original => ({ ...await original(), runPool: io.pool }))
vi.mock('../composables/localResultsStore', async original => ({
    ...await original(), saveLocalResult: io.save, latestLocalResult: io.history,
    listLocalResults: async () => io.save.mock.calls.map(([record]) => record),
}))
vi.mock('../composables/geometryClient', async original => ({
    ...await original(),
    geoExportSvgSheet: async spec => io.geo.export_svg_sheet(JSON.stringify(spec)),
    geoExportDxfSheet: vi.fn(async (slugs, bytes, spec) => {
        const [counts, content] = JSON.parse(io.geo.export_checked_dxf_sheet(
            slugs, bytes, JSON.stringify({ ...spec, with_cut_counts: true }),
        ))
        return { counts, content }
    }),
    geoComputeReport: async spec => JSON.parse(io.geo.compute_report(JSON.stringify(spec))),
}))

// Même frontière de copie que le worker, assemblage et contrôle DXF réels.
class Finalizer {
    async postMessage(message) {
        const { id, ...args } = structuredClone(message)
        try {
            io.post(args)
            const out = await assembleBrowserArtifacts(args)
            this.onmessage({ data: { id, ok: true, ...structuredClone(out) } })
        } catch (error) {
            this.onmessage({ data: { id, ok: false, error: error.message } })
        }
    }
}

beforeAll(async () => {
    io.geo = await import('../../public/geometry/nest_geometry.js')
    io.geo.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
    const points = [[5, -3], [55, -3], [55, 22], [35, 22], [35, 51], [5, 51]]
    const source = new TextEncoder().encode([
        0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 5, 'A', 8, 'CUT', 90, points.length, 70, 1,
        ...points.flatMap(([x, y]) => [10, x, 20, y]), 0, 'ENDSEC', 0, 'EOF', '',
    ].join('\n'))
    const { parts } = JSON.parse(io.geo.import_file(source, 0.01))
    const dxfBytes = io.geo.canonical_dxf(source, 0.01)
    io.files = [0, 180].map((rotation, i) => ({
        slug: 'part' + i, name: i + '.dxf', count: 300, rotations: [rotation], dxfBytes, parts, storageRevision: 'v1',
    }))
})
beforeEach(() => {
    vi.stubGlobal('Worker', Finalizer)
    vi.stubGlobal('authStore', { getters: { user: { id: 'owner' } } })
    io.pool.mockResolvedValue({ ok: false, error: 'cancelled' })
})
afterEach(() => {
    invalidateLocalRecords()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.restoreAllMocks()
})

function job(directions = ['left']) {
    const files = io.files.map(({ slug, count, rotations }) => ({ slug, count, rotations }))
    const params = { sheets: [{ width: 435, height: 352, count: 18 }], space: 2, edgeDistance: 6, directions }
    const input = { mode: 'client-built', files, params, localConfig: { timeBudgetSec: 10 } }
    const request = vi.fn(async () => input)
    const live = vi.fn()
    vi.stubGlobal('$fetch', request)
    const run = isCancelled => runLocalJobPrivate('direct', { projectSlug: 'p', onLive: live, isCancelled })
    return { input, request, live, run }
}

describe('Série directe dans le worker de finalisation', () => {
    it('hydrate le résultat local si le SSE terminé précède la réponse de local-quota', async () => {
        const { request, run, input } = job()
        await loadLocalRecords(true)
        let result
        request.mockImplementation(async url => {
            if (url.endsWith('/local-quota')) {
                ;[result] = await hydrateLocalItems([{ slug: 'direct', localOnly: true, status: 'done' }])
            }
            return input
        })
        await run()
        expect(result?.isLocal).toBe(true)
        expect(result?.alternatives[0].dxfs).toHaveLength(10)
    })

    it('livre 600 pièces sans walk, double export ni double décalage de la frame', async () => {
        const { request, live, run } = job()
        const result = await run()
        expect(io.post).toHaveBeenCalledOnce()
        expect(io.pool).not.toHaveBeenCalled()
        expect(result.ok, result.error).toBe(true)
        expect(geoExportDxfSheet).toHaveBeenCalledTimes(10)
        expect(io.save).toHaveBeenCalledOnce()
        expect(io.history).toHaveBeenCalledOnce()
        const [record] = io.save.mock.calls[0]
        expect(record.alternatives[0].report.cutClearance.status).toBe('measured')
        expect(record.resumeSeed.formats).toHaveLength(10)
        const poses = record.manual.options[0].flatMap((sheet, bin) => sheet.poses.map(([id, ...t]) => [id, bin, ...t]))
        expect(poses).toHaveLength(600)
        expect(live).toHaveBeenCalledOnce()
        const [frame] = live.mock.calls[0]
        expect(frame).toMatchObject({ stage: 'final', edgeReal: true, bins: 10, requested: 600, walks: 1 })
        expect(frame.items).toEqual(poses)
        expect(frame.items).toEqual(record.liveLayout.items)
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1]).toMatchObject(['/api/results/direct/local-quota', { body: { placed: 600, layoutCount: 10 } }])
    })

    it.each(['coupe', 'worker'])('reprend le pool avec le budget et la graine intacts en cas de panne de %s', async fault => {
        const { input, request, live, run } = job()
        const { payload } = await buildClientPayload(input)
        if (fault === 'coupe') geoExportDxfSheet.mockResolvedValueOnce(null)
        else {
            vi.spyOn(console, 'warn').mockImplementation(() => {})
            io.post.mockImplementationOnce(() => { throw new Error('worker unavailable') })
        }
        await run()
        expect(io.post).toHaveBeenCalledOnce()
        expect(io.pool).toHaveBeenCalledOnce()
        expect(io.pool.mock.calls[0][1]).toEqual(payload)
        expect(request).toHaveBeenCalledOnce()
        expect(io.save).not.toHaveBeenCalled()
        expect(live).not.toHaveBeenCalled()
    })

    it('annule pendant le contrôle sans relance, facture ni sauvegarde', async () => {
        const { request, live, run } = job()
        let cancelled = false
        io.post.mockImplementationOnce(() => { cancelled = true })
        expect(await run(() => cancelled)).toEqual({ ok: false, error: 'cancelled' })
        expect(io.pool).not.toHaveBeenCalled()
        expect(io.save).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledOnce()
        expect(live).not.toHaveBeenCalled()
    })

    it('livre et facture uniquement le plan du pool après une tentative refusée', async () => {
        const { request, run } = job()
        geoExportDxfSheet.mockResolvedValueOnce(null)
        const layouts = Array.from({ length: 10 }, () => ({
            container_id: 0,
            placed_items: Array.from({ length: 30 }, (_, i) => {
                const x = 2.05 + Math.floor(i / 6) * 84.2
                const y = 2.05 + (i % 6) * 56.1
                return [
                    { item_id: 0, transformation: { rotation: 0, translation: [x - 5, y + 3] } },
                    { item_id: 1, transformation: { rotation: 180, translation: [x + 87.1, y + 51] } },
                ]
            }).flat(),
        }))
        io.pool.mockResolvedValueOnce({ ok: true, result: {
            problem: 'bpp', alternatives: [{ bias: 'left', solution: { layouts } }],
        } })
        const out = await run()
        expect(out.ok, out.error).toBe(true)
        expect(io.post).toHaveBeenCalledTimes(2)
        expect(io.post.mock.calls[1][0].result.directSeries).toBeUndefined()
        expect(io.pool).toHaveBeenCalledOnce()
        expect(io.history).toHaveBeenCalledOnce()
        expect(io.save).toHaveBeenCalledOnce()
        expect(request).toHaveBeenCalledTimes(2)
        expect(request.mock.calls[1]).toMatchObject(['/api/results/direct/local-quota', { body: { placed: 600, layoutCount: 10 } }])
    })

    it('conserve les directions multiples dans la recherche normale', async () => {
        await job(['left', 'bottom']).run()
        expect(io.post).not.toHaveBeenCalled()
        expect(io.pool).toHaveBeenCalledOnce()
        expect(io.pool.mock.calls[0][1].engineConfig.biases).toEqual(['left', 'bottom'])
    })
})
