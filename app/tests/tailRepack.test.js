import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'
import { buildLocalPayload } from '../composables/localPayloadBuilder'
import { tryRepack } from '../composables/repackPlan'

const wasm = vi.hoisted(() => ({ geo: null }))
vi.mock('../composables/geometryClient', async original => ({
    ...await original(),
    geoExportSvgSheet: async spec => wasm.geo.export_svg_sheet(JSON.stringify(spec)),
    geoExportDxfSheet: async (slugs, bytes, spec) => {
        const [counts, content] = JSON.parse(wasm.geo.export_checked_dxf_sheet(
            slugs, bytes, JSON.stringify({ ...spec, with_cut_counts: true }),
        ))
        return { counts, content }
    },
    geoComputeReport: async spec => JSON.parse(wasm.geo.compute_report(JSON.stringify(spec))),
}))
beforeAll(async () => {
    wasm.geo = await import('../../public/geometry/nest_geometry.js')
    wasm.geo.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
})

function drawing(slug, points, rotation, count = 1) {
    const source = new TextEncoder().encode([
        0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 5, 'A', 8, 'CUT', 90, points.length, 70, 1,
        ...points.flatMap(([x, y]) => [10, x, 20, y]), 0, 'ENDSEC', 0, 'EOF', '',
    ].join('\n'))
    const { parts } = JSON.parse(wasm.geo.import_file(source, 0.01))
    return { slug, name: slug + '.dxf', count, rotations: [rotation], dxfBytes: wasm.geo.canonical_dxf(source, 0.01), parts }
}

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]]
const step = [[5, -3], [55, -3], [55, 22], [35, 22], [35, 51], [5, 51]]
const pose = (item_id, x, y, rotation = 0) => ({ item_id, transformation: { rotation, translation: [x, y] } })

async function fixture(tailFiles, tail, edge = 6, fixedSize = 100) {
    // Exactement à la marge : le premier rectangle ne supporte pas la
    // réserve de 0,05 mm d'un nouveau placement. Il faut le garder en place.
    const fixedCount = 1 + tail.flat().filter(p => p.item_id === 0).length
    // Origine distincte sur chaque axe, une inversion Y doit être détectée.
    const fixed = rect(fixedSize, fixedSize).map(([x, y]) => [x + 7, y - 5])
    const files = [drawing('fixed', fixed, 0, fixedCount), ...tailFiles]
    const count = tail.length + 1
    const params = { sheets: [{ width: 100 + 2 * edge, height: 100 + 2 * edge, count }],
        space: 2, edgeDistance: edge, directions: ['left'] }
    const { payload, cutSources } = await buildLocalPayload({ files, params })
    payload.cutSources = cutSources
    const sources = Object.fromEntries(files.map(f => [f.slug, f.dxfBytes]))
    const layouts = [[pose(0, edge - 7, edge + 5)], ...tail].map(placed_items => ({ container_id: 0, placed_items, edgeReal: true }))
    const plan = {
        placed: layouts.reduce((n, l) => n + l.placed_items.length, 0),
        alternatives: [{ strategy: 'left', layoutCount: count, report: { unplaced: 0 } }],
        result: { problem: 'bpp', alternatives: [{ bias: 'left', solution: { layouts } }] },
        jobSheets: [layouts], liveLayout: { bins: count },
    }
    const assemble = vi.fn(result => assembleBrowserArtifacts({ result, payload, sources, jobSlug: 'tail', manual: true }))
    return { payload, plan, layouts, assemble }
}

describe('Réoptimisation des dernières tôles', () => {
    it.each([6, 1])('conserve le préfixe et mesure les DXF avec un bord de %i mm et un jeu de 2 mm', async edge => {
        const { payload, plan, layouts, assemble } = await fixture(
            [drawing('A', step, 0), drawing('B', step, 180)],
            [[pose(1, 10, 15)], [pose(2, 70, 75, 180)]], edge,
        )
        const original = structuredClone(plan)
        const next = await tryRepack(payload, plan, assemble)
        expect(assemble).toHaveBeenCalledOnce()
        expect(plan).toEqual(original)
        const [best] = next.alternatives
        expect(best).toMatchObject({ strategy: 'left', layoutCount: 2, report: {
            unplaced: 0, insideSheet: true, overlapFree: true, spacingOk: true, edgeOk: true,
            cutClearance: { status: 'measured' },
        } })
        expect(best.dxfs).toHaveLength(2)
        const [fixed, merged] = next.result.alternatives[0].solution.layouts
        expect(fixed).toEqual(layouts[0])
        expect(fixed.placed_items[0].transformation.translation).not.toBe(layouts[0].placed_items[0].transformation.translation)
        expect(merged.placed_items.map(p => p.item_id).sort()).toEqual([1, 2])
        expect(merged.edgeReal).toBe(true)
        expect(next.jobSheets[0]).toHaveLength(2)
        expect(next.liveLayout.bins).toBe(2)
    })

    it('recompose cinq tôles dispersées et laisse les panneaux dans leur ordre initial', async () => {
        // Cinq groupes de quatre unités d'une bande de 20 mm, jeu compris.
        // Aucun sous-ensemble de quatre ne tient sur trois (16 > 3 × 5).
        const row = (a, b) => [pose(a, 7, 7), pose(b, 7, 7 + 20 * a)]
        const { payload, plan, layouts, assemble } = await fixture(
            [2, 4, 2, 1].map((count, i) => drawing('strip' + i, rect(98, 18 + 20 * i), 0, count)),
            [row(2, 2), row(2, 2), [pose(0, -1, 11)], row(3, 1), row(3, 1), [pose(4, 7, 7)]],
        )
        const next = await tryRepack(payload, plan, assemble)
        expect(next.liveLayout.bins).toBe(6)
        expect(next.placed).toBe(11)
        expect(next.alternatives[0].dxfs).toHaveLength(6)
        const [alt] = next.result.alternatives
        expect(alt.tailRepacked).toBe(true)
        expect(alt.structural).toBeUndefined()
        expect(alt.solution.layouts.slice(0, 2)).toEqual([layouts[0], layouts[3]])
        expect(alt.solution.layouts.slice(2).map(l => l.placed_items.length).sort()).toEqual([2, 2, 2, 3])
        expect(assemble).toHaveBeenCalledOnce()
    })

    it('préfère le plan global quand il ferme déjà les mêmes tôles', async () => {
        const { payload, plan, assemble } = await fixture(
            [drawing('strip', rect(90, 40), 0, 2)],
            [[pose(1, 10, 15)], [pose(1, 10, 15)]], 6, 98,
        )
        const next = await tryRepack(payload, plan, assemble)
        expect(next.liveLayout.bins).toBe(2)
        expect(next.result.alternatives[0].tailRepacked).toBeUndefined()
        expect(assemble).toHaveBeenCalledOnce()
    })

    it('garde le plan initial intégralement si la réexportation locale échoue', async () => {
        const { payload, plan, assemble } = await fixture(
            [drawing('strip', rect(90, 40), 0, 2)],
            [[pose(1, 10, 15)], [pose(1, 10, 15)]],
        )
        const original = structuredClone(plan)
        const next = await tryRepack(payload, plan, async result => {
            const built = await assemble(result)
            built.result.alternatives[0].solution.layouts[0].placed_items[0].transformation.translation[0] = 123
            built.cutExportError = 'cut_geometry_unverified'
            return built
        })
        expect(assemble).toHaveBeenCalledOnce()
        expect(next).toBe(plan)
        expect(plan).toEqual(original)
    })
})
