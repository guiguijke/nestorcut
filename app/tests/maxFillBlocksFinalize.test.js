/**
 * Remplissage maximum, les trous remplis par blocs, lot 3 : la finalisation.
 *  - garde de comptes : `alt.maxFill.fiches[].posees` (orchestrateur) doit egaler
 *    `report.maxFill.fiches[].posees` (poses finales), sinon l'alternative est
 *    ecartee (`maxfill_count_mismatch`) ;
 *  - la passe des trous ne deplace aucune piece d'un gabarit deplie ;
 *    `report.verify.holesFilled` = 4 x hotes.
 * Vrai rapport wasm, vrai chemin `assembleBrowserArtifacts`. Formes de synthese.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const BUNDLE_JS = path.resolve(__dirname, '../../public/geometry/nest_geometry.js')
const BUNDLE_WASM = path.resolve(__dirname, '../../public/geometry/nest_geometry_bg.wasm')
const glue = vi.hoisted(() => ({ mod: null }))

vi.mock('../composables/geometryClient', () => ({
    geoExportSvgSheet: vi.fn(async (spec) => glue.mod.export_svg_sheet(JSON.stringify(spec))),
    geoExportDxfSheet: vi.fn(async () => { throw new Error('pas de source dans ce test') }),
    geoPinwheelCapacity: vi.fn(async () => ({ rotations: [] })),
    geoComputeReport: vi.fn(async (spec) => JSON.parse(glue.mod.compute_report(JSON.stringify(spec)))),
}))

import { assembleBrowserArtifacts } from '../composables/finalizeLocal'

beforeAll(async () => {
    expect(existsSync(BUNDLE_JS) && existsSync(BUNDLE_WASM), 'bundle wasm absent').toBe(true)
    glue.mod = await import(pathToFileURL(BUNDLE_JS).href)
    glue.mod.initSync({ module: new WebAssembly.Module(readFileSync(BUNDLE_WASM)) })
})

const ringOf = (cx, cy, r, n = 64) => {
    const pts = Array.from({ length: n }, (_, k) => {
        const a = (2 * Math.PI * k) / n
        return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
    })
    pts.push(pts[0])
    return pts
}
const square = (s) => [[0, 0], [s, 0], [s, s], [0, s], [0, 0]]
const RECT = [[0, 0], [400, 0], [400, 300], [0, 300], [0, 0]]

// Hote : carre de 40 a trou rond de rayon 15 (centre 20 ; 20), cochee, proportion 1.
// Remplissage : carre de 8, cochee, proportion 4 : quatre par trou (le gabarit).
const parts = [
    { id: 0, file_slug: 'hote', handles: ['H'], coords: square(40), holes: [ringOf(20, 20, 15)], count: 2, color: '#2563EB', rotations: [0] },
    { id: 1, file_slug: 'petite', handles: ['P'], coords: square(8), holes: [], count: 8, color: '#16A34A', rotations: [0] },
]
const place = (id, x, y) => ({ item_id: id, transformation: { rotation: 0, translation: [x, y] } })
// Les quatre carres de 8 d'un trou, ecart 2,5, hote en (hx ; hy).
const inHole = (hx, hy) => [10.75, 21.25].flatMap((dx) => [10.75, 21.25].map((dy) => place(1, hx + dx, hy + dy)))

const payloadOf = () => ({
    problem: 'bpp',
    instance: {
        name: 't',
        bins: [{ id: 0, cost: 1, stock: 1, shape: { type: 'polygon', data: { outer: RECT } } }],
        items: [{ id: 0, demand: 2 }, { id: 1, demand: 8 }],
    },
    engineConfig: { min_item_separation: 2 },
    requestedSpace: 2,
    fillHoles: true,
    hasHoles: true,
    parts,
    maxFill: {
        exact: false,
        nUb: 10,
        ceilingHit: false,
        fiches: [
            { slug: 'hote', proportion: 1, itemIds: [0], partIds: [0] },
            { slug: 'petite', proportion: 4, itemIds: [1], partIds: [1] },
        ],
        closedOuterById: { 0: square(40) },
        blocks: [{ hostItemId: 0, hostPartId: 0, fills: [0, 1, 2, 3].map(() => ({ itemId: 1, partId: 1, rot: 0, lx: 0, ly: 0 })) }],
    },
})

/** Alternative de l'orchestrateur : deux hotes, huit pieces dans leurs trous (depliees). */
const altOf = (posees = { hote: 2, petite: 8 }) => ({
    rank: 0,
    seed: 1,
    bias: 'left',
    solution: {
        layouts: [{
            container_id: 0,
            placed_items: [place(0, 10, 10), ...inHole(10, 10), place(0, 100, 10), ...inHole(100, 10)],
        }],
    },
    maxFill: {
        exact: false,
        lots: 2,
        fiches: [
            { slug: 'hote', proportion: 1, posees: posees.hote, enPlus: 0 },
            { slug: 'petite', proportion: 4, posees: posees.petite, enPlus: 0 },
        ],
    },
})

const deliver = (alt) => assembleBrowserArtifacts({
    result: { problem: 'bpp', alternatives: [alt] }, payload: payloadOf(), sources: {}, jobSlug: 'job', withPositions: false,
})

describe('garde de comptes des fiches cochees', () => {
    it('comptes de l\'orchestrateur = comptes des poses finales : l\'alternative a blocs est gardee', async () => {
        const out = await deliver(altOf())
        expect(out.localDiscarded.map((d) => d.reason)).not.toContain('maxfill_count_mismatch')
        expect(out.alternatives).toHaveLength(1)
        expect(out.alternatives[0].report.maxFill.fiches.map((f) => [f.slug, f.posees])).toEqual([['hote', 2], ['petite', 8]])
    })

    it('un ecart fabrique (une piece de trou en moins dans le compte) : alternative ecartee et tracee', async () => {
        await expect(deliver(altOf({ hote: 2, petite: 7 }))).resolves.toMatchObject({
            allAlternativesInvalid: true,
            alternatives: [],
            localDiscarded: [expect.objectContaining({ reason: 'maxfill_count_mismatch', strategy: 'left' })],
        })
    })

    it('un ecart sur la fiche de l\'hote est aussi detecte', async () => {
        const out = await deliver(altOf({ hote: 3, petite: 8 }))
        expect(out.localDiscarded.map((d) => d.reason)).toEqual(['maxfill_count_mismatch'])
    })

    it('alternative sans comptes d\'orchestrateur (grille, moteur seul) : la garde ne juge pas', async () => {
        const alt = altOf()
        delete alt.maxFill
        const out = await deliver(alt)
        expect(out.localDiscarded.map((d) => d.reason)).not.toContain('maxfill_count_mismatch')
        expect(out.alternatives).toHaveLength(1)
    })
})

describe('passe des trous avec des pieces de gabarit depliees', () => {
    it('ne deplace aucune piece cochee ; holesFilled = 4 x hotes', async () => {
        const alt = altOf()
        const before = JSON.stringify(alt.solution.layouts[0].placed_items)
        const out = await deliver(alt)
        expect(out.alternatives).toHaveLength(1)
        expect(out.alternatives[0].report.holesFilled).toBe(8)
        const final = out.result.alternatives[0].solution.layouts[0].placed_items
        expect(JSON.stringify(final)).toBe(before)
    })
})
