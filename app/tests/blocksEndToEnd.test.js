/**
 * Remplissage maximum, les trous remplis par blocs, de bout en bout : le VRAI
 * constructeur (gabarit, hote ferme sur place), le VRAI pool, le VRAI moteur wasm
 * (public/engine) derriere le protocole de son worker, recherche bornee en
 * travail, l'orchestrateur `runMaxFill` (depliage des blocs), le VRAI client
 * geometrie et la VRAIE finalisation (`assembleBrowserArtifacts`, garde de
 * comptes comprise). Espacement 2, sens gauche, mm. Formes de synthese.
 *
 *  - tole 420 x 320, carre a trou (1) et eventail (5) coches : quatre eventails
 *    nichés dans chaque carre ;
 *  - meme job, tole 440 x 340 a distance au bord 10 : blocs deplies sur la vraie
 *    tole, chaque piece a 10 mm au moins des bords ;
 *  - meme job, eventail dont la boite est calee sur l'origine de son fichier et
 *    carre deplace de (500 ; 300) : le gabarit ne depend pas du repere des pieces ;
 *  - hote allonge 400 x 150 a trou, rotations {0, 90}, tole 320 x 420 : il ne
 *    tient qu'a 90 degres ; eventail libre : bloc, aucun refus ; eventail a la
 *    seule rotation 0 : pas de bloc, aucun refus.
 * Ce qui est garanti : les comptes, le nichage, l'espacement ; pas le nombre de
 * lots (le moteur est borne en travail, pas en resultat).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 })

const ROOT = path.resolve(__dirname, '../..')
const BUNDLE_JS = path.join(ROOT, 'public/geometry/nest_geometry.js')
const BUNDLE_WASM = path.join(ROOT, 'public/geometry/nest_geometry_bg.wasm')
const glue = vi.hoisted(() => ({ mod: null }))

/** Recherche bornee en TRAVAIL : le resultat ne depend pas de la vitesse de la machine. */
const BOUNDED = {
    time_budget_sec: 3600, sa_max_iterations: 100, explore_max_conseq_failed_attempts: 2,
    compress_failure_decay: 0.5, live_events: false,
}

/** Le moteur derriere le protocole de public/workers/engine.worker.js. */
function engineSide(worker) {
    const reply = (data) => queueMicrotask(() => worker.onmessage({ data }))
    return {
        onmessage({ data: msg }) {
            if (msg.op === 'merge') {
                reply({ id: msg.id, jobSlug: msg.jobSlug, ok: true, result: engine.merge_alternatives(JSON.stringify(msg.merge)) })
                return
            }
            const cfg = { ...msg.engineConfig, ...BOUNDED }
            delete cfg.plateau_patience_sec
            try {
                const out = JSON.parse(engine.run_nesting(JSON.stringify(msg.instance), JSON.stringify(cfg), BigInt(msg.seed)))
                reply({ ok: true, jobSlug: msg.jobSlug, result: out })
            } catch (e) {
                reply({ ok: false, jobSlug: msg.jobSlug, error: String(e?.message || e) })
            }
        },
    }
}

class FakeWorker {
    constructor(url) {
        if (String(url).includes('engine.worker')) {
            this.inner = engineSide(this)
            return
        }
        const src = readFileSync(path.join(ROOT, 'public/workers/geometry.worker.js'), 'utf8')
        const names = /import init, \{([^}]*)\}/.exec(src)[1].split(',').map((s) => s.trim()).filter(Boolean)
        const body = src.replace(/import init, \{[^}]*\} from '[^']*'/, '')
        const self = { postMessage: (data) => this.onmessage({ data }) }
        new Function('self', 'init', ...names, body)(self, async () => {}, ...names.map((n) => glue.mod[n]))
        this.inner = self
    }

    postMessage(data) { this.inner.onmessage({ data }) }

    terminate() {}
}

let engine
beforeAll(async () => {
    expect(existsSync(BUNDLE_JS) && existsSync(BUNDLE_WASM), 'bundle wasm absent').toBe(true)
    glue.mod = await import(pathToFileURL(BUNDLE_JS).href)
    glue.mod.initSync({ module: new WebAssembly.Module(readFileSync(BUNDLE_WASM)) })
    vi.stubGlobal('Worker', FakeWorker)
    engine = await import(/* @vite-ignore */ pathToFileURL(path.join(ROOT, 'public/engine/nest_wasm.js')).href)
    await engine.default({ module_or_path: readFileSync(path.join(ROOT, 'public/engine/nest_wasm_bg.wasm')) })
    vi.spyOn(console, 'info').mockImplementation(() => {})
})

import { attachRingHulls, buildLocalPayload } from '../composables/localPayloadBuilder'
import { runPool } from '../composables/localPool'
import { runMaxFill } from '../composables/localMaxFill'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'
import { resumeSeedFor, previousPlan } from '../composables/resumeOrder'
import { nestedInForLayout, normalizeLayouts } from '../composables/localBridge'
import { geoCanonicalDxf, geoImportFile, geoImportSheet, geoOffsetRing, geoOpenHoles, geoPinwheelCapacity } from '../composables/geometryClient'
import { readDxfEntities } from '../utils/dxfEntities'
import { shiftDxf } from '../utils/dxfOrigin'
import { positionsCsv } from '../utils/partPositions'
import { makeSheetRecord } from '../utils/sheetShape'
import { centered, circle, fan, fanApexAt, file, holedSquare, moved } from './helpers/blockShapes'

const deps = {
    openHoles: (c, h, s) => geoOpenHoles(c, h, s),
    pinwheelCapacity: (r, c, s, a) => geoPinwheelCapacity(r, c, s, a),
    offsetRing: (r, d, o) => geoOffsetRing(r, d, o),
}

/** Constructeur, orchestrateur sur le vrai pool, finalisation. */
async function runJob(files, sheet, { exact = false, edgeDistance = null } = {}) {
    const built = await buildLocalPayload(
        {
            files,
            params: {
                sheets: [{ ...sheet, count: 1 }], space: 2, directions: ['left'], maxFill: { exact },
                ...(edgeDistance != null ? { edgeDistance } : {}),
            },
            profile: { timeBudgetSec: 2 },
        },
        deps,
    )
    const { payload } = built
    const outcome = await runMaxFill('blocks-e2e', payload, { runPool, walks: 1, concurrency: 1 })
    if (!outcome.ok) return { payload, outcome }
    const out = await assembleBrowserArtifacts({
        result: outcome.result, payload, sources: {}, jobSlug: 'blocks-e2e', withPositions: false,
    })
    return { payload, outcome, out }
}

const partsById = (payload) => new Map(payload.parts.map((p) => [String(p.id), p]))
const countOf = (layouts, id) => layouts.reduce((n, l) => n + l.placed_items.filter((p) => p.item_id === id).length, 0)

/** Pour chaque pose d'hote, le nombre de pieces nichees dans son trou (nichage vrai, par tole). */
function nestedPerHost(payload, layouts, hostId) {
    const byId = partsById(payload)
    const per = []
    for (const l of layouts) {
        const nested = nestedInForLayout(l, byId)
        const counts = new Map()
        nested.forEach((h) => { if (h != null) counts.set(h, (counts.get(h) || 0) + 1) })
        l.placed_items.forEach((p, i) => { if (p.item_id === hostId) per.push(counts.get(i) || 0) })
    }
    return per
}

/** Espacement demande 2 mm : lu dans la verification de la geometrie fusionnee dans le rapport. */
function expectSpacing(report) {
    const v = report.verify ?? report
    expect(v.spacingOk, 'espacement respecte').not.toBe(false)
    expect(typeof v.smallestGapMm, 'ecart mesure').toBe('number')
    expect(v.smallestGapMm).toBeGreaterThanOrEqual(2 - 0.01)
}

const idOfSlug = (payload, slug) => payload.parts.find((p) => p.file_slug === slug).id
const dxf = entities => new TextEncoder().encode([
    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', ...entities, 0, 'ENDSEC', 0, 'EOF', '',
].join('\n'))

it('rejoue le plan réduit sans réemployer ses exports et préserve le calcul libre quand il gagne', async () => {
    const ring = centered(30, 12).slice(0, -1)
    const sources = { rect: await geoCanonicalDxf(dxf([0, 'LWPOLYLINE', 5, '10', 8, 'CUT', 90, 4,
        70, 1, ...ring.flatMap(([x, y]) => [10, x, 20, y])])) }
    const { parts } = await geoImportFile(sources.rect)
    const make = async count => {
        const files = [{ slug: 'rect', name: 'rect.dxf', count, parts, rotations: [0] }]
        const { payload, ringHulls, cutSources } = await buildLocalPayload({ files, sources, params: {
            sheets: [{ width: 120, height: 50, count: 2 }], space: 2, edgeDistance: 3, directions: ['left'],
        } }, deps)
        attachRingHulls(payload, ringHulls)
        return { ...payload, cutSources }
    }
    const result = (...sheets) => ({ problem: 'bpp', alternatives: [{
        bias: 'left', structural: true, selfContained: true,
        solution: { layouts: sheets.map(xs => ({ container_id: 0, edgeReal: true, placed_items: xs.map(x => ({
            item_id: 0, transformation: { rotation: 0, translation: [x, 12] },
        })) })) },
    }] })
    const initial = await make(3)
    const first = await assembleBrowserArtifacts({ result: result([20, 54, 88]), payload: initial, sources, jobSlug: 'first' })
    expect(first.placed).toBe(3)
    const record = {
        slug: 'first', orderSnapshot: { compatibilityKey: 'key', files: [{ slug: 'rect', mode: 'fixed', requested: 3 }] },
        liveLayout: first.liveLayout, alternatives: first.alternatives,
        resumeSeed: resumeSeedFor(initial, first.result, ['rev']),
    }
    const payload = await make(2)
    const resume = previousPlan(record, payload, ['rev'], 'key')
    const next = (plan, prior = resume) => assembleBrowserArtifacts({ result: plan, payload, sources, jobSlug: 'next', resume: prior })
    const kept = await next(result([20], [54]))
    expect(kept.reoptimization).toEqual({ candidate: 'kept', sheets: 1, placed: 2, from: 'first' })
    expect(kept.placed).toBe(2)
    expect(kept.liveLayout.items).toEqual(first.liveLayout.items.slice(0, 2))
    expect(kept.alternatives[0].positions[0].rows).toHaveLength(2)
    expect(kept.jobSheets).toHaveLength(1)
    const dxfs = kept.alternatives[0].dxfs
    expect(dxfs).toHaveLength(1)
    const cut = [...readDxfEntities(dxfs[0].content).values()].flat().filter(e => e.layer !== 'BIN_BOUNDARY')
    expect(cut).toHaveLength(2)
    expect(Math.min(...cut.flatMap(e => e.verts.map(p => p[0])))).toBeCloseTo(5, 5)
    const free = await next(result([19, 52]))
    expect(free.reoptimization.candidate).toBe('outscored')
    expect(free.liveLayout.items[0][3]).toBe(19)
    for (const pose of [[0, 0, 90, 54, 12], [0, 0, 0, 21, 12], [0, 0, 0, 500, 12]]) {
        const invalid = await next(result([20], [54]), { ...resume, items: [resume.items[0], pose] })
        expect(invalid.reoptimization.candidate).toBe('invalid')
        expect(invalid.alternatives[0].dxfs).toHaveLength(2)
    }
    expect(previousPlan(record, initial, ['rev'], 'key')).toBeNull()
    expect(previousPlan(record, payload, ['changed'], 'key')).toBeNull()
    expect(previousPlan(record, payload, ['rev'], 'other')).toBeNull()
    // Stock constant, commande en hausse : 3/4 livrables au lieu de 2/4.
    const larger = await make(4)
    const previous = previousPlan(record, larger, ['rev'], 'key')
    const increase = (plan, prior = previous) => assembleBrowserArtifacts({
        result: plan, payload: larger, sources, jobSlug: 'larger', resume: prior,
    })
    const partial = await increase(result([20], [54]))
    expect(partial.reoptimization).toEqual({ candidate: 'kept', sheets: 1, placed: 3, from: 'first' })
    expect(partial.placed).toBe(3)
    expect(partial.liveLayout.items).toEqual(first.liveLayout.items)
    expect(partial.alternatives[0].report.unplaced).toBe(1)
    expect(partial.alternatives[0].positions[0].rows).toHaveLength(3)
    const [sheet] = partial.alternatives[0].dxfs
    expect([...readDxfEntities(sheet.content).values()].flat().filter(e => e.layer !== 'BIN_BOUNDARY')).toHaveLength(3)
    expect((await increase(result([20, 54, 88], [20]))).placed).toBe(4)
    const corrupted = await increase(result([20], [54]), {
        ...previous, items: [previous.items[0], [0, 0, 90, 54, 12], previous.items[2]],
    })
    expect(corrupted.reoptimization.candidate).toBe('invalid')
    expect(corrupted.placed).toBe(2)
    expect(corrupted.alternatives[0].report.unplaced).toBe(2)
    expect(first.liveLayout.items).toHaveLength(3)
})

it('conserve les angles propres à chaque fiche, du moteur au DXF', async () => {
    const files = [], sources = {}
    const rotations = [[0], [90], [17, 143], [180]]
    for (const [i, angles] of rotations.entries()) {
        const slug = 'plate-' + i
        const ring = centered(30, 12).slice(0, -1)
        sources[slug] = await geoCanonicalDxf(dxf([0, 'LWPOLYLINE', 5, '10', 8, 'CUT', 90, 4,
            70, 1, ...ring.flatMap(([x, y]) => [10, x, 20, y])]))
        const { parts } = await geoImportFile(sources[slug])
        files.push({ slug, name: slug + '.dxf', count: 1, parts, rotations: angles })
    }
    const { payload } = await buildLocalPayload({ files, sources, params: {
        sheets: [{ width: 200, height: 100, count: 1 }], space: 2, directions: ['left'],
    } }, deps)
    const jobSlug = 'rotations'
    const outcome = await runPool(jobSlug, payload, { walks: 1, concurrency: 1 })
    expect(outcome.ok, outcome.error).toBe(true)
    const out = await assembleBrowserArtifacts({ result: outcome.result, jobSlug, payload, sources })
    expect(out.allAlternativesInvalid, JSON.stringify(out.localDiscarded)).toBe(false)
    const placed = normalizeLayouts(out.result.alternatives[0].solution)[0].placed_items
    expect(placed.map(p => p.item_id).sort()).toEqual([0, 1, 2, 3])
    const expectedWidths = placed.map(({ item_id, transformation }) => {
        const angle = Math.round(transformation.rotation + 360) % 360
        expect(rotations[item_id]).toContain(angle)
        const rad = angle * Math.PI / 180
        return 30 * Math.abs(Math.cos(rad)) + 12 * Math.abs(Math.sin(rad))
    }).sort((a, b) => a - b)
    const entities = [...readDxfEntities(out.alternatives[0].dxfs[0].content).values()].flat()
    const widths = entities.filter(e => e.layer !== 'BIN_BOUNDARY').map(e => {
        const xs = e.verts.map(p => p[0])
        return Math.max(...xs) - Math.min(...xs)
    }).sort((a, b) => a - b)
    expect(widths).toHaveLength(4)
    widths.forEach((value, i) => expect(value).toBeCloseTo(expectedWidths[i], 4))
})

it('déplie en remplissage maximum une pièce bloquée à 0° dans un hôte à 90°', async () => {
    const { payload, outcome, out } = await runJob([
        holedSquare('cadre', 1, { ratio: 1, rotations: [90] }),
        file('insert', 1, centered(46, 42), { ratio: 1, rotations: [0] }),
    ], { width: 220, height: 110 }, { exact: true })
    expect(outcome.ok, outcome.error).toBe(true)
    expect(out.allAlternativesInvalid, JSON.stringify(out.localDiscarded)).toBe(false)
    const layouts = normalizeLayouts(out.result.alternatives[0].solution)
    expect(nestedPerHost(payload, layouts, idOfSlug(payload, 'cadre'))).toEqual([1, 1])
    for (const p of layouts[0].placed_items) {
        expect((p.transformation.rotation + 360) % 360).toBe(payload.parts[p.item_id].rotations[0])
    }
})

it.each([
    { sheet: [100, 100], widths: [58, 38], height: 94, turned: false },
    { sheet: [120, 80], widths: [65, 50], height: 74, turned: true },
])('exports both mixed rectangles on one sheet (quarter-turn required: $turned)', async ({ sheet, widths, height, turned }) => {
    const files = [], sources = {}
    for (const width of widths) {
        const slug = 'plate-' + width
        const [w, h] = turned ? [height, width] : [width, height]
        const ring = [[0, 0], [w, 0], [w, h], [0, h]]
        sources[slug] = await geoCanonicalDxf(dxf([0, 'LWPOLYLINE', 5, '10', 8, 'CUT', 90, 4,
            70, 1, ...ring.flatMap(([x, y]) => [10, x, 20, y])]))
        const { parts } = await geoImportFile(sources[slug])
        files.push({ slug, name: slug + '.dxf', count: 1, parts, rotations: turned ? [0, 90, 180, 270] : [0] })
    }
    const { payload } = await buildLocalPayload({ files, sources, params: {
        sheets: [{ width: sheet[0], height: sheet[1], count: 1 }], space: 1, directions: ['left'],
    } }, deps)
    payload.engineConfig.prng_seed = '23'
    const jobSlug = 'mixed-row'
    const outcome = await runPool(jobSlug, payload, { walks: 1, concurrency: 1 })
    expect(outcome.ok, outcome.error).toBe(true)
    const { alternatives: [best] } = await assembleBrowserArtifacts({ result: outcome.result, jobSlug, payload, sources })
    expect(best.dxfs).toHaveLength(1)
    const entities = [...readDxfEntities(best.dxfs[0].content).values()].flat()
    const boxes = entities.filter(e => e.layer !== 'BIN_BOUNDARY').map(e => {
        expect(e.type).toBe('LWPOLYLINE')
        expect(e.closed).toBe(true)
        const xs = e.verts.map(p => p[0]), ys = e.verts.map(p => p[1])
        return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
    }).sort((a, b) => a.minX - b.minX)
    expect(boxes).toHaveLength(2)
    const actualWidths = boxes.map(b => b.maxX - b.minX).sort((a, b) => a - b)
    expect(actualWidths[0]).toBeCloseTo(Math.min(...widths), 4)
    expect(actualWidths[1]).toBeCloseTo(Math.max(...widths), 4)
    for (const box of boxes) {
        expect(box.maxY - box.minY).toBeCloseTo(height, 4)
        expect(Math.min(box.minX, box.minY, sheet[0] - box.maxX, sheet[1] - box.maxY)).toBeGreaterThanOrEqual(1 - 0.0001)
    }
    expect(boxes[1].minX - boxes[0].maxX).toBeGreaterThanOrEqual(1 - 0.0001)
})

it.each(['fixed', 'exact lots'])('exports the requested directions on asymmetric stock (%s)', async mode => {
    const stock = { width: 412, height: 247, count: 1 }
    const polygons = [[[0, 0], [54, 0], [54, 18], [42, 30], [0, 30]], [[0, 0], [20, 0], [0, 12]]]
    const files = [], sources = {}
    for (const [i, ring] of polygons.entries()) {
        if (mode === 'fixed' && i === 1) continue
        const slug = i ? 'marker' : 'plate'
        sources[slug] = await geoCanonicalDxf(dxf([0, 'LWPOLYLINE', 5, '10', 8, 'CUT', 90, ring.length,
            70, 1, ...ring.flatMap(([x, y]) => [10, x, 20, y])]))
        const { parts } = await geoImportFile(sources[slug])
        const count = mode === 'fixed' ? 12 : i ? 1 : 30
        files.push({ slug, name: slug + '.dxf', count, ...(mode === 'fixed' ? {} : { ratio: count }), parts, rotations: [0] })
    }

    const bands = {}
    for (const bias of ['left', 'bottom', 'balanced']) {
        const { payload } = await buildLocalPayload({ files, sources, params: {
            sheets: [stock], directions: [bias], space: 2, ...(mode === 'fixed' ? {} : { maxFill: { exact: true } }),
        } }, deps)
        payload.engineConfig.prng_seed = '23'
        const jobSlug = 'direction-' + bias
        const pool = { walks: 1, concurrency: 1 }
        const outcome = mode === 'fixed' ? await runPool(jobSlug, payload, pool)
            : await runMaxFill(jobSlug, payload, { ...pool, runPool })
        expect(outcome.ok, outcome.error).toBe(true)
        const { alternatives } = await assembleBrowserArtifacts({ result: outcome.result, jobSlug, payload, sources })
        const option = alternatives.find(alt => alt.strategy === bias)
        expect(option.dxfs).toHaveLength(1)
        const entities = [...readDxfEntities(option.dxfs[0].content).values()].flat()
        const pieces = entities.filter(e => e.layer !== 'BIN_BOUNDARY')
        expect(pieces).toHaveLength(mode === 'fixed' ? 12 : 31)
        expect(pieces.every(e => e.closed && e.type === 'LWPOLYLINE')).toBe(true)
        expect(option.report).toMatchObject({ spacingOk: true, insideSheet: true, overlapFree: true })
        const vertices = pieces.flatMap(e => e.verts)
        bands[bias] = { right: stock.width - Math.max(...vertices.map(v => v[0])),
            top: stock.height - Math.max(...vertices.map(v => v[1])) }
    }
    expect(bands.left.right).toBeGreaterThan(bands.bottom.right + 30)
    expect(bands.bottom.top).toBeGreaterThan(bands.left.top + 30)
    if (mode === 'fixed') expect(Math.abs(bands.balanced.right - bands.balanced.top)).toBeLessThan(3)
})

it('DXF exporté sur tôle Ø153, jeu 0,5 mm et bord nul : préserve les neuf pièces fixes et la qualité par priorité', async () => {
    const disk = diameter => dxf([0, 'CIRCLE', 5, '10', 8, '0', 10, 0, 20, 0, 40, diameter / 2])
    const { contours, sourceUnits } = await geoImportSheet(disk(153))
    const stock = makeSheetRecord({ id: 'disk', contours, sourceUnits, outlineIndex: 0, forbidden: [] })
    const [xmin, ymin, xmax, ymax] = contours[0].bbox
    const files = [], sources = {}
    for (const [slug, diameter, demand] of [
        ['small', 17, { count: 1, ratio: 1, maxFillPriority: 2 }],
        ['medium', 22.5, { count: 1, ratio: 1, maxFillPriority: 1 }],
        ['large', 35.3, { count: 9 }],
    ]) {
        sources[slug] = await geoCanonicalDxf(disk(diameter))
        const { parts } = await geoImportFile(sources[slug])
        files.push({ slug, name: slug + '.dxf', ...demand, parts, rotations: [0, 90, 180, 270] })
    }
    const { payload, ringHulls } = await buildLocalPayload({ files, sources,
        params: { sheets: [{ shapeId: 'disk', width: xmax - xmin, height: ymax - ymin, count: 1 }],
            space: 0.5, edgeDistance: 0, directions: ['left'], maxFill: { exact: false } },
    }, { ...deps, getSheetRecord: async () => stock })
    attachRingHulls(payload, ringHulls)
    const outcome = await runMaxFill('round-dxf', payload, { runPool, walks: 1, concurrency: 1 })
    expect(outcome.ok, outcome.error).toBe(true)
    const { alternatives } = await assembleBrowserArtifacts({ result: outcome.result, jobSlug: 'round-dxf', payload, sources })
    const [best] = alternatives
    expect(best.dxfs).toHaveLength(1)
    const [exported] = best.dxfs
    const centeredDxf = shiftDxf(exported.content, ...exported.center)
    const entities = [...readDxfEntities(centeredDxf).values()].flat()
    const outlines = entities.filter(e => e.layer === 'BIN_BOUNDARY')
    expect(outlines).toHaveLength(1)
    const [{ verts, closed, type }] = outlines
    expect([type, closed]).toEqual(['LWPOLYLINE', true])
    // The original circular stock is centred on (0,0). Its exported physical
    // boundary must match the source, independently of tessellation density.
    const source = stock.contours[0].ring.slice(0, -1)
    expect(source.length).toBeGreaterThanOrEqual(3)
    expect(source).toHaveLength(verts.length)
    for (const [x, y, bulge] of verts) {
        expect(bulge ?? 0).toBe(0)
        expect(Math.abs(Math.hypot(x, y) - 153 / 2)).toBeLessThan(0.0002)
        expect(source.some(([u, v]) => Math.hypot(x - u, y - v) < 0.0002)).toBe(true)
    }
    const circles = entities.filter(e => e.layer !== 'BIN_BOUNDARY')
    expect(circles.every(e => !e.bad && e.type === 'CIRCLE' && [17, 22.5, 35.3].includes(2 * e.r))).toBe(true)
    const count = diameter => circles.filter(e => 2 * e.r === diameter).length
    const medium = count(22.5), small = count(17)
    expect(circles.length).toBeGreaterThanOrEqual(29)
    expect(count(35.3)).toBe(9)
    expect(Math.min(medium, small)).toBeGreaterThanOrEqual(8)
    expect(medium > 8 || small >= 12, `exported ${medium} medium, ${small} small`).toBe(true)
    const csv = positionsCsv({ sheets: best.positions, origin: 'center', unit: 'mm' })
    const rows = csv.split('\r\n').slice(1)
    expect(rows).toHaveLength(circles.length)
    const unmatched = new Set(circles)
    for (const row of rows) {
        const [sheet, slug, x, y, diameter] = row.split(',')
        expect(sheet).toBe('1')
        expect(Number(diameter)).toBe({ small: 17, medium: 22.5, large: 35.3 }[slug])
        // CSV prints four decimals. A unique match is required for every row.
        const matches = [...unmatched].filter(e => 2 * e.r === Number(diameter)
            && Math.hypot(e.c[0] - Number(x), e.c[1] - Number(y)) < 0.00008)
        expect(matches).toHaveLength(1)
        unmatched.delete(matches[0])
    }

    // Signed supporting-line distances to the convex stock detect both
    // exterior centres and cuts protruding through its edge.
    let minPair = Infinity, minEdge = Infinity
    for (const [i, { c: [x, y], r }] of circles.entries()) {
        for (const [j, [ax, ay]] of verts.entries()) {
            const [bx, by] = verts[(j + 1) % verts.length]
            minEdge = Math.min(minEdge, ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay) - r)
        }
        for (let j = 0; j < i; j++) {
            const { c: [u, v], r: other } = circles[j]
            minPair = Math.min(minPair, Math.hypot(x - u, y - v) - r - other)
        }
    }
    expect(minPair).toBeGreaterThanOrEqual(0.5 - 1e-8)
    expect(minEdge).toBeGreaterThanOrEqual(-1e-8)
    expect(best.report).toMatchObject({ spacingOk: true, edgeOk: true, insideSheet: true, overlapFree: true })
    expect(best.report.smallestGapMm).toBeCloseTo(minPair, 3)
    expect(best.report.edgeGapMm).toBeCloseTo(minEdge, 3)
})

describe('trous remplis par blocs, avec le vrai moteur', () => {
    it('vérifie les quatre secteurs sur les arcs du DXF tout en gardant la marge moteur entre blocs', async () => {
        const line = (h, x, y, u, v) => [0, 'LINE', 5, h, 8, '0', 10, x, 20, y, 11, u, 21, v]
        const t = 28 / Math.SQRT2
        const host = (extra = []) => geoCanonicalDxf(dxf([
                ...line('11', 0, 0, 100, 0), ...line('12', 100, 0, 100, 100),
                ...line('13', 100, 100, 0, 100), ...line('14', 0, 100, 0, 0),
                0, 'CIRCLE', 5, '15', 8, '0', 10, 50, 20, 50, 40, 35, ...extra]))
        const sources = {
            host: await host(),
            fan: await geoCanonicalDxf(dxf([...line('21', 0, 12, t, 12 + t), ...line('22', -t, 12 + t, 0, 12),
                0, 'ARC', 5, '23', 8, '0', 10, 0, 20, 12, 40, 28, 50, 45, 51, 135])),
        }
        const files = await Promise.all(Object.entries(sources).map(async ([slug, bytes]) => ({
            slug, count: 1, ratio: slug === 'host' ? 1 : 5, rotations: [0, 90, 180, 270],
            parts: (await geoImportFile(bytes)).parts,
        })))
        const input = { files, sources, params: { sheets: [{ width: 1000, height: 2000, count: 1 }],
            space: 4, edgeDistance: 4, maxFill: { exact: true } } }
        const fine = await buildLocalPayload(input, deps)
        expect(fine.payload.engineConfig.min_item_separation).toBeGreaterThan(4.05)
        expect(fine.payload.maxFill.blocks?.[0]?.fills).toHaveLength(4)
        const refused = await buildLocalPayload({ ...input, sources: {} }, deps)
        expect(refused.payload.engineConfig.min_item_separation).toBe(fine.payload.engineConfig.min_item_separation)
        expect(refused.payload.maxFill.blocks?.[0]?.fills.length || 0).toBeLessThan(4)
        const crossedHost = await host(line('16', 0, 0, 85, 50))
        const crossed = await buildLocalPayload({ ...input, sources: { ...sources, host: crossedHost },
            files: [{ ...files[0], parts: (await geoImportFile(crossedHost)).parts }, files[1]] },
        { ...deps, importTemplateGeometry: geoImportFile })
        expect(crossed.payload.maxFill.blocks || []).toHaveLength(0)
        // Le même carré avec une légère courbure DXF sur la première arête.
        // Son import en cordes ne suffit plus à certifier le jeu des pièces.
        const bulgedHost = await geoCanonicalDxf(dxf([0, 'LWPOLYLINE', 5, '11', 8, '0', 90, 4, 70, 1,
            10, 0, 20, 0, 42, 0.0012, 10, 100, 20, 0, 10, 100, 20, 100, 10, 0, 20, 100,
            0, 'CIRCLE', 5, '15', 8, '0', 10, 50, 20, 50, 40, 35]))
        const bulged = await buildLocalPayload({ ...input, sources: { ...sources, host: bulgedHost },
            files: [{ ...files[0], parts: (await geoImportFile(bulgedHost)).parts }, files[1]] },
        deps)
        expect(bulged.payload.maxFill.blocks?.[0]?.fills.length || 0).toBeLessThan(4)
    })

    it('jeu de 4 mm en quantités fixes : quatre éventails dans le trou, le cinquième sur la tôle', async () => {
        const { payload } = await buildLocalPayload({
            files: [holedSquare('cadre', 1), file('secteur', 5, fanApexAt(234, -75))],
            params: { sheets: [{ width: 160, height: 150, count: 1 }], space: 4, directions: ['left'] },
            profile: { timeBudgetSec: 2 },
        }, deps)
        expect(payload.hasHoles).toBe(false)
        expect(payload.engineConfig.raw_holes).toBeUndefined()
        const result = await runPool('fixe-jeu', payload, { walks: 1, concurrency: 1 })
        expect(result.ok, String(result.error)).toBe(true)
        const out = await assembleBrowserArtifacts({ result: result.result, payload, sources: {}, jobSlug: 'fixe-jeu', withPositions: false })
        expect(out.alternatives.length).toBeGreaterThan(0)
        for (const [k, alt] of out.alternatives.entries()) {
            const layouts = normalizeLayouts(out.result.alternatives[k].solution)
            expect(nestedPerHost(payload, layouts, idOfSlug(payload, 'cadre'))).toEqual([4])
            expect(countOf(layouts, idOfSlug(payload, 'secteur'))).toBe(5)
            expect(alt.report.overlapFree).toBe(true)
            expect(alt.report.insideSheet).toBe(true)
            expect((alt.report.verify ?? alt.report).smallestGapMm).toBeGreaterThanOrEqual(3.999)
        }
    })

    it('tole 420 x 320 : quatre eventails nichés dans chaque carre, comptes du rapport = comptes de l\'orchestrateur', async () => {
        const { payload, outcome, out } = await runJob(
            [holedSquare('carre', 1, { ratio: 1 }), fan('eventail', 5, { ratio: 5 })], { width: 420, height: 320 })
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.maxFill.blocks[0].fills).toHaveLength(4)
        expect(outcome.ok, String(outcome.error)).toBe(true)
        expect(out.allAlternativesInvalid).toBe(false)
        expect(out.localDiscarded.map((d) => d.reason)).not.toContain('maxfill_count_mismatch')
        expect(out.alternatives.length).toBeGreaterThan(0)

        const squareId = idOfSlug(payload, 'carre')
        const fanId = idOfSlug(payload, 'eventail')
        out.alternatives.forEach((alt, k) => {
            const layouts = out.result.alternatives[k].solution.layouts
            const squares = countOf(layouts, squareId)
            const fans = countOf(layouts, fanId)
            expect(squares).toBeGreaterThan(0)
            // Chaque carre porte ses quatre eventails dans son trou.
            expect(nestedPerHost(payload, layouts, squareId)).toEqual(Array(squares).fill(4))
            // Eventails = 5 x lots + pieces en plus.
            const mf = alt.report.maxFill
            expect(mf.lots).toBeGreaterThan(0)
            expect(fans).toBe(5 * mf.lots + mf.fiches.find((f) => f.slug === 'eventail').enPlus)
            expect(fans).toBeGreaterThanOrEqual(5 * mf.lots)
            expect(alt.report.overlapFree).toBe(true)
            expect(alt.report.insideSheet).toBe(true)
            expectSpacing(alt.report)
            expect(alt.report.holesFilled).toBe(4 * squares)
            // Comptes du rapport = comptes de l'orchestrateur (la garde de la finalisation).
            const orch = out.result.alternatives[k].maxFill
            expect(orch, 'l\'alternative garde les comptes de l\'orchestrateur').toBeTruthy()
            expect(mf.fiches.map((f) => [f.slug, f.posees])).toEqual(orch.fiches.map((f) => [f.slug, f.posees]))
            expect(mf.lots).toBe(orch.lots)
        })
    })

    it('proportion exacte : eventails = 5 x lots, quatre nichés par carre', async () => {
        const { payload, outcome, out } = await runJob(
            [holedSquare('carre', 1, { ratio: 1 }), fan('eventail', 5, { ratio: 5 })], { width: 420, height: 320 }, { exact: true })
        expect(outcome.ok, String(outcome.error)).toBe(true)
        expect(out.allAlternativesInvalid).toBe(false)
        const squareId = idOfSlug(payload, 'carre')
        for (const [k, alt] of out.alternatives.entries()) {
            const layouts = out.result.alternatives[k].solution.layouts
            const [h, f] = alt.report.maxFill.fiches
            expect(f.posees).toBe(5 * alt.report.maxFill.lots)
            expect(h.posees).toBe(alt.report.maxFill.lots)
            const squares = countOf(layouts, squareId)
            expect(nestedPerHost(payload, layouts, squareId)).toEqual(Array(squares).fill(4))
            expect(alt.report.overlapFree).toBe(true)
            expectSpacing(alt.report)
        }
    })

    it('proportion exacte, eventail 2 pour 1 : au plus floor(2 / 1) = 2 par trou', async () => {
        const { payload, outcome, out } = await runJob(
            [holedSquare('carre', 1, { ratio: 1 }), fan('eventail', 2, { ratio: 2 })], { width: 420, height: 320 }, { exact: true })
        expect(outcome.ok, String(outcome.error)).toBe(true)
        expect(out.allAlternativesInvalid).toBe(false)
        expect(payload.maxFill.blocks[0].fills.length).toBeLessThanOrEqual(2)
        const squareId = idOfSlug(payload, 'carre')
        for (const [k, alt] of out.alternatives.entries()) {
            const layouts = out.result.alternatives[k].solution.layouts
            const per = nestedPerHost(payload, layouts, squareId)
            expect(per.length).toBeGreaterThan(0)
            per.forEach((n) => expect(n).toBeLessThanOrEqual(2))
            expect(alt.report.maxFill.fiches[1].posees).toBe(2 * alt.report.maxFill.lots)
            expect(alt.report.overlapFree).toBe(true)
            expectSpacing(alt.report)
        }
    })

    it('distance au bord 10 (tole 440 x 340) : blocs deplies sur la vraie tole, chaque piece a 10 mm au moins des quatre bords', async () => {
        const W = 440
        const H = 340
        const { payload, outcome, out } = await runJob(
            [holedSquare('carre', 1, { ratio: 1 }), fan('eventail', 5, { ratio: 5 })], { width: W, height: H }, { edgeDistance: 10 })
        // Le moteur travaille sur la tole reduite (d = 10 - 2) ; la finalisation rend le repere reel.
        expect(payload.edgeShift).toBe(8)
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(outcome.ok, String(outcome.error)).toBe(true)
        expect(out.allAlternativesInvalid).toBe(false)
        expect(out.alternatives.length).toBeGreaterThan(0)
        const byId = partsById(payload)
        const squareId = idOfSlug(payload, 'carre')
        out.alternatives.forEach((alt, k) => {
            const layouts = out.result.alternatives[k].solution.layouts
            const squares = countOf(layouts, squareId)
            expect(squares).toBeGreaterThan(0)
            expect(nestedPerHost(payload, layouts, squareId)).toEqual(Array(squares).fill(4))
            // Boite de chaque piece posee (repere reel) : a 10 mm au moins des quatre bords de la vraie tole.
            let gap = Infinity
            for (const l of layouts) {
                expect(l.edgeReal).toBe(true)
                for (const pi of l.placed_items) {
                    const t = pi.transformation
                    const a = (t.rotation * Math.PI) / 180
                    const pts = byId.get(String(pi.item_id)).coords.map(([x, y]) => [
                        x * Math.cos(a) - y * Math.sin(a) + t.translation[0], x * Math.sin(a) + y * Math.cos(a) + t.translation[1]])
                    const xs = pts.map((p) => p[0])
                    const ys = pts.map((p) => p[1])
                    gap = Math.min(gap, Math.min(...xs), Math.min(...ys), W - Math.max(...xs), H - Math.max(...ys))
                }
            }
            expect(gap).toBeGreaterThanOrEqual(10 - 0.01)
            expect(alt.report.insideSheet).toBe(true)
            expect(alt.report.overlapFree).toBe(true)
            expect(alt.report.edgeOk).toBe(true)
            expect(alt.report.edgeGapMm).toBeGreaterThanOrEqual(10 - 0.05)
            expectSpacing(alt.report)
        })
    })

    it('eventail a boite calee sur l\'origine, carre deplace de (500 ; 300) : quatre eventails nichés dans chaque carre', async () => {
        // Meme dessins, autres reperes : l'eventail a son sommet en (19,8 ; 0), le carre est loin de l'origine.
        const host = file('carre', 1, moved(centered(100, 100), 500, 300), { ratio: 1 }, [moved(circle(0, 0, 35), 500, 300)])
        const fanBox = file('eventail', 5, fanApexAt(28 * Math.SQRT1_2, 0), { ratio: 5 })
        const { payload, outcome, out } = await runJob([host, fanBox], { width: 420, height: 320 })
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.maxFill.blocks[0].fills).toHaveLength(4)
        expect(outcome.ok, String(outcome.error)).toBe(true)
        expect(out.allAlternativesInvalid).toBe(false)
        expect(out.localDiscarded.map((d) => d.reason)).not.toContain('maxfill_count_mismatch')
        expect(out.alternatives.length).toBeGreaterThan(0)
        const squareId = idOfSlug(payload, 'carre')
        const fanId = idOfSlug(payload, 'eventail')
        out.alternatives.forEach((alt, k) => {
            const layouts = out.result.alternatives[k].solution.layouts
            const squares = countOf(layouts, squareId)
            expect(squares).toBeGreaterThan(0)
            expect(nestedPerHost(payload, layouts, squareId)).toEqual(Array(squares).fill(4))
            const mf = alt.report.maxFill
            expect(mf.lots).toBeGreaterThan(0)
            expect(countOf(layouts, fanId)).toBe(5 * mf.lots + mf.fiches.find((f) => f.slug === 'eventail').enPlus)
            expect(alt.report.overlapFree).toBe(true)
            expect(alt.report.insideSheet).toBe(true)
            expectSpacing(alt.report)
            expect(alt.report.holesFilled).toBe(4 * squares)
        })
    })

    describe('hote allonge qui ne tient qu\'a 90 degres (400 x 150, tole 320 x 420)', () => {
        const elongated = () => file('long', 1, centered(400, 150), { ratio: 1, rotations: [0, 90] }, [circle(0, 0, 35)])

        it('eventail libre : un bloc, aucun refus, quatre par trou', async () => {
            const { payload, outcome, out } = await runJob(
                [elongated(), fan('eventail', 5, { ratio: 5 })], { width: 320, height: 420 })
            expect(payload.maxFill.blocks).toHaveLength(1)
            expect(payload.maxFill.blocks[0].fills).toHaveLength(4)
            expect(outcome.ok, String(outcome.error)).toBe(true)
            expect(out.allAlternativesInvalid).toBe(false)
            const hostId = idOfSlug(payload, 'long')
            for (const [k, alt] of out.alternatives.entries()) {
                const layouts = out.result.alternatives[k].solution.layouts
                const hosts = countOf(layouts, hostId)
                expect(hosts).toBeGreaterThan(0)
                expect(nestedPerHost(payload, layouts, hostId)).toEqual(Array(hosts).fill(4))
                // Tous a 90 degres : a 0 l'hote (400 de large) ne tient pas dans 320.
                for (const l of layouts) {
                    for (const p of l.placed_items.filter((q) => q.item_id === hostId)) {
                        expect(Math.round(p.transformation.rotation) % 180).toBe(90)
                    }
                }
                expect(alt.report.overlapFree).toBe(true)
                expect(alt.report.insideSheet).toBe(true)
                expectSpacing(alt.report)
            }
        })

        it('eventail a la seule rotation 0 : pas de bloc, aucun refus', async () => {
            const { payload, outcome, out } = await runJob(
                [elongated(), fan('eventail', 5, { ratio: 5, rotations: [0] })], { width: 320, height: 420 })
            expect(payload.maxFill.blocks).toBeUndefined()
            expect(outcome.ok, String(outcome.error)).toBe(true)
            expect(out.allAlternativesInvalid, JSON.stringify(out.localDiscarded)).toBe(false)
            expect(out.alternatives.length).toBeGreaterThan(0)
            for (const alt of out.result.alternatives) {
                for (const p of normalizeLayouts(alt.solution).flatMap(l => l.placed_items)) {
                    expect(p.transformation.rotation).toBe(p.item_id === idOfSlug(payload, 'long') ? 90 : 0)
                }
            }
        })
    })
})
