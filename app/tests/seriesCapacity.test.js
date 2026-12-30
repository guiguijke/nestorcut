import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildLocalPayload } from '../composables/localPayloadBuilder'
import { runLocalJobPrivate } from '../composables/localJobPrivate'

// Exercer le chemin client complet, avec les vrais imports, rapports et DXF.
const io = vi.hoisted(() => ({ files: [], runPool: vi.fn(), geo: null }))
const saved = vi.hoisted(() => new Map())
vi.mock('../composables/localResultsStore', async original => ({
    ...await original(),
    saveLocalResult: async record => { saved.set(record.slug, structuredClone(record)) },
}))
vi.mock('../composables/localFilesStore', () => ({
    getLocalFile: async slug => io.files.find(f => f.slug === slug),
}))
vi.mock('../composables/localPool', async original => ({ ...await original(), runPool: io.runPool }))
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
beforeAll(async () => {
    io.geo = await import('../../public/geometry/nest_geometry.js')
    io.geo.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
})
afterEach(() => {
    saved.clear()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

function order(copies = 16, stock = copies, angle = 180) {
    const points = [[5, -3], [55, -3], [55, 22], [35, 22], [35, 51], [5, 51]]
    const source = new TextEncoder().encode([
        0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 5, 'A', 8, 'CUT', 90, points.length, 70, 1,
        ...points.flatMap(([x, y]) => [10, x, 20, y]), 0, 'ENDSEC', 0, 'EOF', '',
    ].join('\n'))
    const { parts } = JSON.parse(io.geo.import_file(source, 0.01))
    const dxfBytes = io.geo.canonical_dxf(source, 0.01)
    const files = [0, angle].map((rotation, i) => ({
        slug: 'part' + i, name: i + '.dxf', count: copies, rotations: [rotation], dxfBytes, parts,
    }))
    const params = { sheets: [{ width: 87, height: 59, count: stock }], space: 2, directions: ['left'] }
    return { files, params, profile: { timeBudgetSec: 10 } }
}

async function run({ files, params, profile }) {
    io.files = files
    const request = vi.fn(async url => url.endsWith('/local-quota') || url.endsWith('/local-fail')
        ? { ok: true }
        : { mode: 'client-built', files, params, localConfig: profile })
    vi.stubGlobal('$fetch', request)
    const result = await runLocalJobPrivate('series', { projectSlug: 'p' })
    if (result.ok) expect(saved.get('series').alternatives).toEqual(result.alternatives)
    else expect(saved.size).toBe(0)
    expect(io.runPool).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(2)
    const [url, { body }] = request.mock.calls[1]
    return { result, url, body }
}

describe('Série sur stock serré', () => {
    it('ne lève le refus statistique que pour un motif complet aux coupes vérifiées', async () => {
        const job = order()
        await expect(buildLocalPayload(job)).rejects.toMatchObject({ message: 'capacity_exceeded' })
        const { result, url, body } = await run(job)
        expect(result.ok, result.error).toBe(true)
        expect(url).toMatch(/\/local-quota$/)
        expect(body).toMatchObject({ placed: 32, layoutCount: 16 })
        const [best] = result.alternatives
        expect(best.report).toMatchObject({
            unplaced: 0, spacingOk: true, insideSheet: true, overlapFree: true, cutClearance: { status: 'measured' },
        })
        expect(best.dxfs).toHaveLength(16)
        for (const sheet of best.positions) {
            expect(sheet.rows.map(r => r.fileSlug).sort()).toEqual(['part0', 'part1'])
        }
    })

    it('conserve le refus et ses leviers si les rotations empêchent le motif', async () => {
        const job = order(16, 16, 0)
        const original = await buildLocalPayload(job).catch(e => e)
        expect(original.message).toBe('capacity_exceeded')
        const { result, url, body } = await run(job)
        expect(url).toMatch(/\/local-fail$/)
        expect(body).toEqual({ error: 'capacity_exceeded', unfit: original.__unfit })
        expect(result).toEqual({ ok: false, ...body })
    })

    it('ne consomme aucun quota si un DXF du motif ne peut pas être vérifié', async () => {
        const { geoExportDxfSheet } = await import('../composables/geometryClient')
        geoExportDxfSheet.mockResolvedValueOnce(null)
        const { result, url, body } = await run(order())
        expect(geoExportDxfSheet).toHaveBeenCalledOnce()
        expect(url).toMatch(/\/local-fail$/)
        expect(body).toMatchObject({ error: 'capacity_exceeded', unfit: { reason: 'capacity' } })
        expect(result.ok).toBe(false)
    })

    it('ne change ni la graine ni le calcul ordinaire avec du stock en réserve', async () => {
        const job = order(16, 20)
        const ordinary = await buildLocalPayload(job)
        expect(ordinary.pendingCapacity).toBeUndefined()
        expect(await buildLocalPayload(job, { trySeriesOnRefusal: true })).toEqual(ordinary)
    })

    it('maintient le refus immédiat hors grande série ou si le stock est insuffisant', async () => {
        for (const job of [order(15), order(16, 14)]) {
            await expect(buildLocalPayload(job, { trySeriesOnRefusal: true }))
                .rejects.toMatchObject({ message: 'capacity_exceeded' })
        }
    })
})
