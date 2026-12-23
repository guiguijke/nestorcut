import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Retour du propriétaire (27/11) : « Imbriquer dans les trous » coché, et
// l'option GRILLE, montrée en premier, posait les petites pièces en rangées
// à côté des hôtes, trous vides. La grille remplit ses rangées d'abord et ne
// se sert des trous que pour le surplus : sur une grande tôle, jamais. Elle
// n'est plus proposée quand elle met dans les trous moins de pièces que le
// plan des trous (vrai rapport wasm, vrai chemin assembleBrowserArtifacts).

const BUNDLE_JS = path.resolve(__dirname, '../../public/geometry/nest_geometry.js')
const BUNDLE_WASM = path.resolve(__dirname, '../../public/geometry/nest_geometry_bg.wasm')
const glue = vi.hoisted(() => ({ mod: null }))

vi.mock('../composables/geometryClient', () => ({
    geoExportSvgSheet: vi.fn(async (spec) => glue.mod.export_svg_sheet(JSON.stringify(spec))),
    geoExportDxfSheet: vi.fn(async () => { throw new Error('pas de source dans ce test') }),
    geoPinwheelCapacity: vi.fn(async () => ({ rotations: [] })),
    geoComputeReport: vi.fn(async (spec) => JSON.parse(glue.mod.compute_report(JSON.stringify(spec)))),
}))

import { assembleBrowserArtifacts, plannedHoleFills } from '../composables/finalizeLocal'
import { fmtReportGap } from '../utils/units'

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
// Hôte : carré de 40 percé d'un trou rond de rayon 15 (centre 20 ; 20) ;
// petite pièce : carré de 8, une par trou.
const parts = [
    { id: 0, file_slug: 'hote', handles: ['H'], coords: square(40), holes: [ringOf(20, 20, 15)], count: 2, color: '#2563EB', rotations: [0] },
    { id: 1, file_slug: 'petite', handles: ['P'], coords: square(8), holes: [], count: 2, color: '#16A34A', rotations: [0] },
]
const place = (id, x, y) => ({ item_id: id, transformation: { rotation: 0, translation: [x, y] } })
const RECT = [[0, 0], [400, 0], [400, 300], [0, 300], [0, 0]]
const payloadOf = (opts = {}) => ({
    problem: 'bpp',
    instance: {
        name: 't',
        bins: [{ id: 0, cost: 1, stock: 1, shape: { type: 'polygon', data: { outer: RECT } } }],
        // Instance RÉDUITE : les petites pièces sont retirées (elles vont aux trous).
        items: [{ id: 0, demand: 2 }],
    },
    engineConfig: { min_item_separation: 2 },
    requestedSpace: 2,
    fillHoles: true,
    hasHoles: true,
    // Plan compressé « moulinet centré » : une petite pièce (rotation 0) au
    // centre du trou de chaque hôte.
    meta: { host: 0, fill: 1, slots: [1, 1], ringRotations: [[0]], idMap: [0] },
    parts,
    ...opts,
})
// Option du moteur : les deux hôtes (ids réduits) ; l'expansion met les petites
// pièces dans les trous. Option GRILLE (autonome, ids d'origine) : hôtes en
// rangée, petites pièces À CÔTÉ, trous vides.
const engineAlt = () => ({ rank: 0, seed: 1, bias: 'left', solution: { layouts: [{ container_id: 0, placed_items: [place(0, 10, 10), place(0, 60, 10)] }] } })
const gridAlt = () => ({
    rank: 0, seed: null, bias: null, structural: true, selfContained: true,
    solution: { layouts: [{ container_id: 0, placed_items: [place(0, 10, 10), place(0, 60, 10), place(1, 120, 10), place(1, 140, 10)] }] },
})

describe('finition libre des rectangles déjà rangés et entièrement garnis', () => {
    async function surplus(bias, handle = 'H', insertRotations = [0, 180]) {
        const layout = { placed_items: [
            place(1, 52, 4), place(0, 3, 4), place(1, 52, 16),
            place(0, 4, 48), place(1, 52, 28), place(0, 110, 44),
        ] }
        layout.placed_items[5].transformation.rotation = 180
        const alt = { bias, solution: { layout, strip_width: 113, used_height: 91 } }
        const payload = payloadOf({
            problem: 'spp', instance: { strip_height: 120, items: [{ id: 0, demand: 3 }, { id: 1, demand: 3 }] },
            engineConfig: { min_item_separation: 2.116, max_strip_width: 120 },
            meta: { host: 0, fill: 1, slots: [1, 1, 1], ringRotations: [[0]], idMap: [0, 1] },
            parts: parts.map(p => ({ ...p, count: p.id ? 6 : 3, rotations: p.id ? insertRotations : [0, 180] })),
            cutSources: Object.fromEntries(parts.map(p => [p.file_slug, {
                tol: 0.01,
                parts: [{ coordinates: p.coords, holes: p.holes, handles: p.id === 0 ? [handle] : p.handles }],
            }])),
        })
        const out = await assembleBrowserArtifacts({
            result: { problem: 'spp', alternatives: [alt] }, payload, sources: {}, jobSlug: 'job', withPositions: false,
        })
        return { poses: layout.placed_items.map(p => p.transformation), out, alt }
    }

    it('écarte un ancien plan qui entraînerait une pièce verrouillée à 0° dans la rotation de son hôte', async () => {
        const { out } = await surplus('left', 'H', [0])
        expect(out.allAlternativesInvalid).toBe(true)
        expect(out.localDiscarded).toContainEqual({ reason: 'invalid_rotation', strategy: 'left' })
        expect(out.alternatives).toEqual([])
    })

    it.each(['left', 'bottom'])('range le surplus à part en préservant les groupes intercalés (%s)', async bias => {
        const { poses, out } = await surplus(bias)
        const axis = bias === 'left' ? 0 : 1
        const positions = [[0, 0], [0, 1], [1, 0]]
        for (const [k, i] of [1, 3, 5].entries()) {
            const host = poses[i], insert = poses[6 + k]
            expect(host.rotation).toBe(k === 2 ? 180 : 0)
            expect(insert.rotation).toBe(host.rotation)
            for (const a of [0, 1]) {
                const corner = 2.116 + positions[k][a === axis ? 0 : 1] * 42.021
                expect(host.translation[a]).toBeCloseTo(corner + (k === 2 ? 40 : 0), 6)
                expect(insert.translation[a]).toBeCloseTo(corner + 20, 6)
            }
        }
        for (const i of [0, 2, 4]) {
            expect(poses[i].rotation).toBe(0)
            expect(poses[i].translation[1 - axis]).toBeGreaterThan(86)
        }
        expect(out.alternatives[0]).toMatchObject({ strategy: bias, report: { spacingOk: true, holesFilled: 3 } })
    })

    it('conserve le surplus et les hôtes initiaux si les contours ne sont pas vérifiables', async () => {
        const { poses } = await surplus('left', 'other')
        expect(poses[0].translation).toEqual([52, 4])
        expect(poses[3].translation).toEqual([4, 48])
    })

    it.each(['left', 'bottom'])('conserve la bande de 86,596 mm si la finition l’étend à 100,369 mm (%s)', async bias => {
        const orient = (x, y) => bias === 'left' ? [x, y] : [y, x]
        const [width, height] = orient(120, 88)
        const parts = [
            { id: 0, count: 3, file_slug: 'host', handles: ['H'], rotations: [0], coords: square(40),
                holes: [square(22).map(([x, y]) => [x + 9, y + 9])] },
            { id: 1, count: 9, file_slug: 'small', handles: ['S'], rotations: [0], holes: [],
                coords: square(12).map(([x, y]) => [x - 6, y - 6]) },
        ]
        const layout = { placed_items: [
            place(0, 2.12, 2.12), place(0, 2.12, 44.24), place(0, 44.24, 2.12),
            ...[50.24, 64.36, 78.48].flatMap(x => [50.24, 64.36].map(y => place(1, ...orient(x, y)))),
        ] }
        const alt = { bias, solution: { layout } }
        const payload = payloadOf({
            problem: 'spp', instance: { strip_height: height, items: [{ id: 0, demand: 3 }, { id: 1, demand: 6 }] },
            engineConfig: { min_item_separation: 2.116, max_strip_width: width },
            meta: { host: 0, fill: 1, slots: [1, 1, 1], ringRotations: [[0]], idMap: [0, 1] },
            parts, cutSources: Object.fromEntries(parts.map(p => [p.file_slug, {
                tol: 0.01, parts: [{ coordinates: p.coords, holes: p.holes, handles: p.handles }],
            }])),
        })
        const out = await assembleBrowserArtifacts({
            result: { problem: 'spp', alternatives: [alt] }, payload, sources: {}, jobSlug: 'job', withPositions: false,
        })
        expect(layout.placed_items[0].transformation.translation).toEqual([2.12, 2.12])
        expect(layout.placed_items[8].transformation.translation).toEqual(orient(78.48, 64.36))
        expect(out.alternatives[0].report).toMatchObject({ spacingOk: true, holesFilled: 3 })
    })

    async function finish({ handle = 'H', offset = 0.01, insertTol = 0.01, bias = 'left', cells, extra = {} } = {}) {
        const hosts = cells ? cells.map(([col, row]) => place(0, 3 + col * 42.13, 4 + row * 42.13)) : [
            place(0, 3, 4), place(0, 3 + offset, 46.13),
            place(0, 45.13, 4.01), place(0, 85.13, 86.14),
        ]
        // Rotation de 180° autour de l'origine du dessin, pas de son centre.
        hosts[3].transformation.rotation = 180
        if (cells) hosts[3].transformation.translation = hosts[3].transformation.translation.map(x => x + 40)
        const count = hosts.length
        const layout = { placed_items: hosts }
        const alt = { bias, solution: { layout, strip_width: 87.246, used_height: 88.256 } }
        const payload = payloadOf({
            problem: 'spp', instance: { strip_height: 160, items: [{ id: 0, demand: count }] },
            engineConfig: { min_item_separation: 2.116, max_strip_width: 200 },
            meta: { host: 0, fill: 1, slots: Array(count).fill(1), ringRotations: [[0]], idMap: [0] },
            parts: parts.map(p => ({ ...p, count, rotations: [0, 180] })),
            cutSources: Object.fromEntries(parts.map(p => [p.file_slug, {
                tol: p.id === 0 ? 0.01 : insertTol,
                parts: [{ coordinates: p.coords, holes: p.holes, handles: p.id === 0 ? [handle] : p.handles }],
            }])),
            ...extra,
        })
        const out = await assembleBrowserArtifacts({
            result: { problem: 'spp', alternatives: [alt] }, payload, sources: {}, jobSlug: 'job', withPositions: false,
        })
        return { poses: layout.placed_items.map(p => p.transformation), out, alt }
    }

    it('conserve les cases, les rotations et les centres des inserts en réduisant la bande', async () => {
        const { poses, out, alt } = await finish()
        expect(poses.map(p => p.rotation)).toEqual([0, 0, 0, 180, 0, 0, 0, 180])
        const corners = [[3, 4], [3, 46.021], [45.021, 4], [45.021, 46.021]]
        for (const [i, corner] of corners.entries()) {
            for (const axis of [0, 1]) {
                expect(poses[i].translation[axis]).toBeCloseTo(corner[axis] + (i === 3 ? 40 : 0), 6)
                expect(poses[i + 4].translation[axis]).toBeCloseTo(corner[axis] + 20, 6)
            }
        }
        expect(alt.solution.strip_width).toBeCloseTo(87.137, 6)
        expect(alt.solution.used_height).toBeCloseTo(88.137, 6)
        expect(out.alternatives[0]).toMatchObject({ strategy: 'left', report: { spacingOk: true, holesFilled: 4 } })
    })

    it('recalage suivant Y : actualise la hauteur sans changer de stratégie', async () => {
        const { out, alt } = await finish({ bias: 'bottom' })
        expect(alt.solution.used_height).toBeCloseTo(88.137, 6)
        expect(out.alternatives[0].strategy).toBe('bottom')
    })

    it.each(['left', 'bottom'])('comble les cases vides et place les lignes courtes en fin de bande (%s)', async bias => {
        // Une seule pièce dans la première ligne, 3 dans chacune des autres.
        // Les deux dernières pièces de ces lignes doivent combler les vides.
        const cells = [[0, 1], [1, 0], [1, 1], [1, 2], [2, 0], [2, 1], [2, 2]]
        const orient = ([x, y]) => bias === 'left' ? [x, y] : [y, x]
        const { poses, out } = await finish({ cells: cells.map(orient), bias })
        const final = poses.slice(0, cells.length).map(({ translation, rotation }, i) => {
            const corner = translation.map(x => x - (rotation === 180 ? 40 : 0))
            const insert = poses[i + cells.length]
            expect(rotation).toBe(i === 3 ? 180 : 0)
            expect(insert.rotation).toBe(rotation)
            for (const axis of [0, 1]) expect(insert.translation[axis]).toBeCloseTo(corner[axis] + 20, 6)
            return orient(corner.map((x, axis) => Math.round((x - 3 - axis) / 42.021)))
        })
        for (const i of [0, 1, 2, 4, 5]) expect(final[i]).toEqual(cells[i])
        expect([final[3], final[6]].sort()).toEqual([[0, 0], [0, 2]])
        expect(out.alternatives[0]).toMatchObject({ strategy: bias, report: { spacingOk: true, holesFilled: 7 } })
    })

    it('déplace un seul assemblage pour combler un vide intérieur', async () => {
        const cells = [[0, 0], [0, 2], [1, 0], [1, 1], [1, 2]]
        const { poses } = await finish({ cells })
        expect(poses[4].translation[0]).toBeCloseTo(3, 6)
        expect(poses[4].translation[1]).toBeCloseTo(46.021, 6)
        expect(poses[1].translation[1]).toBeCloseTo(88.042, 6)
    })

    it('ne recompose pas deux groupes séparés par une colonne entièrement vide', async () => {
        const { poses } = await finish({ cells: [[0, 0], [0, 1], [2, 0], [2, 1]] })
        expect(poses[2].translation[0]).toBeCloseTo(87.26, 6)
    })

    it.each([{ handle: 'other' }, { offset: 2 }, { insertTol: 0.04 }, { bias: 'balanced' },
        { extra: { leadInReserve: [{}] } }])(
        'conserve le plan initial si le recalage est incertain (%j)', async opts => {
            const { poses, alt } = await finish(opts)
            expect(poses[2].translation).toEqual([45.13, 4.01])
            expect(poses[6].translation[0]).toBeCloseTo(65.13, 6)
            expect(alt.solution.strip_width).toBe(87.246)
        })
})

describe('« Imbriquer dans les trous » : pas d\'option grille aux trous vides', () => {
    it('plannedHoleFills : forme compressée, packs, option décochée, sans plan', () => {
        expect(plannedHoleFills(payloadOf())).toBe(2)
        expect(plannedHoleFills(payloadOf({ meta: { packs: [{ hostId: 0, fills: [{}, {}] }, { hostId: 0, fills: [{}] }], idMap: [0] } }))).toBe(3)
        expect(plannedHoleFills(payloadOf({ fillHoles: false }))).toBe(0)
        expect(plannedHoleFills(payloadOf({ meta: undefined }))).toBe(0)
    })

    it('la grille qui laisse les petites pièces hors des trous est écartée ; l\'option du moteur reste', async () => {
        const result = { problem: 'bpp', alternatives: [gridAlt(), engineAlt()] }
        const out = await assembleBrowserArtifacts({ result, payload: payloadOf(), sources: {}, jobSlug: 'job', withPositions: false })
        const reasons = out.localDiscarded.map((d) => d.reason)
        expect(reasons).toContain('holes_unused')
        expect(out.localDiscarded.find((d) => d.reason === 'holes_unused')).toMatchObject({ planned: 2, filled: 0 })
        expect(out.allAlternativesInvalid).toBe(false)
        expect(out.alternatives).toHaveLength(1)
        expect(out.alternatives[0].strategy).not.toBe('grid')
        // L'option gardée met bien les deux petites pièces dans les trous.
        expect(out.alternatives[0].report.holesFilled).toBe(2)
    })

    it('option décochée : la grille reste proposée (comportement d\'avant)', async () => {
        const payload = payloadOf({ fillHoles: false, meta: undefined, instance: { name: 't', bins: payloadOf().instance.bins, items: [{ id: 0, demand: 2 }, { id: 1, demand: 2 }] } })
        const result = { problem: 'bpp', alternatives: [gridAlt()] }
        const out = await assembleBrowserArtifacts({ result, payload, sources: {}, jobSlug: 'job', withPositions: false })
        expect(out.localDiscarded.map((d) => d.reason)).not.toContain('holes_unused')
        expect(out.alternatives).toHaveLength(1)
    })

    it('une grille qui met les petites pièces dans les trous reste proposée', async () => {
        // Petite pièce posée au centre du trou : (20 − 4 ; 20 − 4) dans l'hôte.
        const inHoles = () => ({
            ...gridAlt(),
            solution: { layouts: [{ container_id: 0, placed_items: [place(0, 10, 10), place(0, 60, 10), place(1, 26, 26), place(1, 76, 26)] }] },
        })
        const result = { problem: 'bpp', alternatives: [inHoles()] }
        const out = await assembleBrowserArtifacts({ result, payload: payloadOf(), sources: {}, jobSlug: 'job', withPositions: false })
        expect(out.localDiscarded.map((d) => d.reason)).not.toContain('holes_unused')
        expect(out.alternatives).toHaveLength(1)
    })

    it.each([
        [52.021, 'H', {}, true],
        [52.010, 'H', {}, false],
        [52.021, 'other', {}, false],
        [52.021, 'H', { leadInReserve: [{}] }, false],
    ])('rechecks a conservative engine gap on matching source contours (%s, %s, %j)',
    async (x, handle, extra, ok) => {
        const alt = engineAlt()
        alt.solution.layouts[0].placed_items[1] = place(0, x, 10)
        const payload = payloadOf({
            engineConfig: { min_item_separation: 2.116 },
            cutSources: Object.fromEntries(parts.map(p => [p.file_slug, {
                tol: 0.01,
                parts: [{ coordinates: p.coords, holes: p.holes, handles: p.id === 0 ? [handle] : p.handles }],
            }])),
            ...extra,
        })
        const out = await assembleBrowserArtifacts({
            result: { problem: 'bpp', alternatives: [alt] }, payload, sources: {}, jobSlug: 'job', withPositions: false,
        })
        const report = out.alternatives[0].report
        expect(report.spacingOk).toBe(ok)
        expect(report.smallestGapMm).toBeCloseTo(ok ? 2 : x - 50 - 0.116, 3)
    })

    it.each([
        [52.115, 0, 'H', 2.115],
        [52.0496, 0, 'H', 2.050],
        [52.115, 0.1, 'H', 1.999],
        [52.115, 0, 'unknown', 1.999],
        [52.115, 0, 'H', 2.046, 13.362],
        [52.115, 0, 'H', 1.999, 13.362, true],
        [52.115, 0, 'H', 1.485, 12.801],
    ])('jeu des poses finales sur les polylignes de coupe (%j, %j, %j, %j)',
    async (x, bulge, handle, expected, radius = 15, inconsistent = false) => {
        const alt = engineAlt()
        alt.solution.layouts[0].placed_items[1] = place(0, x, 10)
        const host = { ...parts[0], handles: ['H', 'I'] }
        const hole = ringOf(20, 20, radius)
        const payload = payloadOf({
            parts: [host, parts[1]],
            engineConfig: { min_item_separation: x === 52.0496 ? 2.051 : 2.116 },
            cutSources: {
                hote: { tol: 0.01, parts: [{ coordinates: host.coords, holes: [hole], handles: host.handles }] },
                petite: { tol: 0.01, parts: [{ coordinates: parts[1].coords, holes: [], handles: ['P'] }] },
            },
        })
        const poly = (h, ring, b = 0) => [
            0, 'LWPOLYLINE', 5, h, 70, 1, 90, ring.length - 1,
            ...ring.slice(1).reverse().flatMap(([x, y]) => [10, x, 20, y, 42, b]),
        ]
        const dxf = (...entities) => new TextEncoder().encode([0, 'SECTION', 2, 'ENTITIES', ...entities.flat(), 0, 'ENDSEC', 0, 'EOF'].join('\n'))
        const sources = {
            hote: dxf(poly(handle, host.coords), poly('I', inconsistent ? host.holes[0] : hole, bulge)),
            petite: dxf(poly('P', parts[1].coords)),
        }
        const out = await assembleBrowserArtifacts({
            result: { problem: 'bpp', alternatives: [alt] }, payload, sources, jobSlug: 'job', withPositions: false,
        })
        const report = out.alternatives[0].report
        expect(report.smallestGapMm).toBeCloseTo(expected, 3)
        expect(report.spacingOk).toBe(expected >= 1.99)
        if (expected === 1.999) expect(report.smallestGapLowerMm).toBeUndefined()
        else expect(report.smallestGapLowerMm).toBeCloseTo(expected - 0.0005, 6)
        if (x === 52.0496) {
            expect(fmtReportGap(report, 'mm', 'fr')).toBe('2,04')
            expect(fmtReportGap(report, 'inch', 'en')).toBe('0.0806')
        }
    })

    it.each([
        [52.021, 'H', true],
        [52.010, 'H', false],
        [52.021, 'different', false],
    ])('vérifie la grille de pas réduit sur les contours source (x=%s, handle=%s)',
    async (secondX, hostHandle, valid) => {
        const grid = {
            ...gridAlt(), rawClearance: true,
            solution: { layouts: [{ container_id: 0, placed_items: [
                place(0, 10, 10), place(0, secondX, 10),
                place(1, 26, 26), place(1, secondX + 16, 26),
            ] }] },
        }
        const cutSources = Object.fromEntries(parts.map(p => [p.file_slug, {
            tol: 0.01,
            parts: [{ coordinates: p.coords, holes: p.holes, handles: p.id === 0 ? [hostHandle] : p.handles }],
        }]))
        const result = { problem: 'bpp', alternatives: [grid, engineAlt()] }
        const payload = payloadOf({ engineConfig: { min_item_separation: 2.116 }, cutSources })
        const out = await assembleBrowserArtifacts({ result, payload, sources: {}, jobSlug: 'job', withPositions: false })
        const actual = out.alternatives.find(a => a.strategy === 'grid')
        if (valid) expect(actual?.report).toMatchObject({ spacingOk: true, smallestGapMm: 2, holesFilled: 2 })
        else expect(actual).toBeUndefined()
        expect(out.alternatives.some(a => a.strategy === 'left')).toBe(true)
    })
})
