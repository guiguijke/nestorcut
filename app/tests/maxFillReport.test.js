/**
 * Remplissage maximum, lot 4 : les comptes par fiche (report.maxFill), le « demandé »
 * qui vaut le posé, les phrases affichées. Le constructeur et la finalisation sont
 * les vrais ; seul le moteur de géométrie (wasm) est bouché.
 *
 * Cas de l'essai du 28/11 : A coché (proportion 1), B coché (proportion 2), C fixe
 * (3). Une proposition à 60 A, 131 B et 3 C donne 60 lots et + 11 B.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DICTS, pluralSelect, translate } from '../utils/i18n'
import { buildLocalPayload } from '../composables/localPayloadBuilder'

const saved = vi.hoisted(() => new Map())
vi.mock('../composables/localResultsStore', async original => ({
    ...await original(),
    saveLocalResult: async record => { saved.set(record.slug, structuredClone(record)) },
}))

vi.mock('../composables/geometryClient', () => ({
    geoExportSvgSheet: vi.fn(async () => '<svg/>'),
    geoComputeReport: vi.fn(async () => ({
        per_sheet: [], totals: null, verify: { overlapFree: true, insideSheet: true, spacingOk: true },
    })),
    geoExportDxfSheet: vi.fn(async () => null),
    geoOpenHoles: vi.fn(),
    geoPinwheelCapacity: vi.fn(),
    geoOffsetRing: vi.fn(),
}))
vi.mock('../composables/residualClient', () => ({
    fillResidualBands: vi.fn(),
    layoutAabb: vi.fn(() => null),
}))

vi.setConfig({ testTimeout: 30_000 })

const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
const ell = [[0, 0], [80, 0], [80, 25], [30, 25], [30, 60], [0, 60], [0, 0]]
const file = (slug, count, coordinates, extra = {}) => ({
    slug, name: `${slug}.dxf`, count, rotations: [0, 90, 180, 270], parts: [{ coordinates, holes: [], handles: ['1'] }], ...extra,
})
const A = (extra) => file('A', 1, box(200, 100), { ratio: 1, ...extra })
const B = (extra) => file('B', 2, ell, { ratio: 2, ...extra })
const C = () => file('C', 3, box(150, 150))
const SHEET = { width: 1000, height: 2000, count: 1 }

async function payloadOf({ files, exact = false, maxFill = true } = {}) {
    const { payload } = await buildLocalPayload({
        files: files || [A(), B(), C()],
        params: { sheets: [SHEET], space: 2, ...(maxFill ? { maxFill: { exact } } : {}), directions: ['left'] },
        profile: { timeBudgetSec: 600 },
    }, {})
    return payload
}

/** Poses fictives (la géométrie n'est pas jugée : le rapport est bouché). Ids = ids des pièces du payload. */
function layoutsOf(payload, counts) {
    const idOf = Object.fromEntries(payload.parts.map((p) => [p.file_slug, p.id]))
    const placed = []
    let i = 0
    for (const [slug, n] of Object.entries(counts)) {
        for (let j = 0; j < n; j++, i++) {
            placed.push({ item_id: idOf[slug], transformation: { rotation: 0, translation: [10 + (i % 40) * 20, 10 + Math.floor(i / 40) * 20] } })
        }
    }
    return [{ container_id: 0, placed_items: placed }]
}

const fr = (key, params) => translate(key, 'fr', params)
const frTp = (base, n, params = {}) => fr(`${base}.${pluralSelect('fr', n)}`, { n, ...params })
const NB = ' '

describe('comptes par fiche (maxFillCounts)', () => {
    it('60 A, 131 B, 3 C : 60 lots, + 11 B, rien de non placé', async () => {
        const { maxFillCounts } = await import('../utils/maxFillReport')
        const payload = await payloadOf()
        const mf = maxFillCounts({ layouts: layoutsOf(payload, { A: 60, B: 131, C: 3 }), parts: payload.parts, maxFill: payload.maxFill })
        expect(mf.lots).toBe(60)
        expect(mf.exact).toBe(false)
        expect(mf.fiches).toEqual([
            { slug: 'A', proportion: 1, posees: 60, enPlus: 0, priority: null },
            { slug: 'B', proportion: 2, posees: 131, enPlus: 11, priority: null },
        ])
        expect(mf.fixes).toEqual([{ slug: 'C', demandees: 3, posees: 3, manquantes: 0 }])
        expect(mf.unplaced).toBe(0)
    })

    it('« demandé » = posé quand toutes les pièces fixes sont posées', async () => {
        const { maxFillRequested } = await import('../utils/maxFillReport')
        const payload = await payloadOf()
        const r = maxFillRequested({ layouts: layoutsOf(payload, { A: 60, B: 131, C: 3 }), parts: payload.parts, maxFill: payload.maxFill })
        expect(r).toEqual({ placed: 194, unplaced: 0, requested: 194 })
        // La somme des quantités du payload (proportions 1 + 2 + 3) n'a rien à voir.
        expect(payload.parts.reduce((n, p) => n + p.count, 0)).toBe(6)
    })

    it('une pièce fixe manquante reste « non placée » (livraison partielle N = 0)', async () => {
        const { maxFillCounts, maxFillRequested } = await import('../utils/maxFillReport')
        const payload = await payloadOf()
        const layouts = layoutsOf(payload, { C: 2 })
        const mf = maxFillCounts({ layouts, parts: payload.parts, maxFill: payload.maxFill, fixedIncomplete: true })
        expect(mf.lots).toBe(0)
        expect(mf.fixedIncomplete).toBe(true)
        expect(mf.unplaced).toBe(1)
        expect(mf.fixes[0]).toMatchObject({ slug: 'C', demandees: 3, posees: 2, manquantes: 1 })
        expect(maxFillRequested({ layouts, parts: payload.parts, maxFill: payload.maxFill })).toEqual({ placed: 2, unplaced: 1, requested: 3 })
    })

    it('sans fiche cochée : rien (null), la somme des quantités reste le demandé', async () => {
        const { maxFillCounts, maxFillRequested } = await import('../utils/maxFillReport')
        const payload = await payloadOf({ files: [file('A', 4, box(200, 100)), C()], maxFill: false })
        expect(payload.maxFill).toBeUndefined()
        expect(maxFillCounts({ layouts: layoutsOf(payload, { A: 4, C: 3 }), parts: payload.parts, maxFill: payload.maxFill })).toBeNull()
        expect(maxFillRequested({ layouts: layoutsOf(payload, { A: 4, C: 3 }), parts: payload.parts, maxFill: payload.maxFill })).toBeNull()
    })

    it('proportion exacte : aucune pièce en plus', async () => {
        const { maxFillCounts } = await import('../utils/maxFillReport')
        const payload = await payloadOf({ exact: true })
        const mf = maxFillCounts({ layouts: layoutsOf(payload, { A: 60, B: 120, C: 3 }), parts: payload.parts, maxFill: payload.maxFill })
        expect(mf.exact).toBe(true)
        expect(mf.fiches.map((f) => f.enPlus)).toEqual([0, 0])
        expect(mf.fiches.every((f) => !Object.hasOwn(f, 'priority'))).toBe(true)
    })
})

describe('phrases (français)', () => {
    const lines = async (mf, extra = {}) => {
        const { maxFillLines } = await import('../utils/maxFillReport')
        return maxFillLines(mf, { t: fr, tp: frTp, nameOf: (s) => `${s}.dxf`, ...extra })
    }
    const base = {
        exact: false,
        lots: 60,
        fiches: [{ slug: 'A', proportion: 1, posees: 60, enPlus: 0 }, { slug: 'B', proportion: 2, posees: 131, enPlus: 11 }],
        fixes: [{ slug: 'C', demandees: 3, posees: 3, manquantes: 0 }],
        unplaced: 0,
    }

    it('le badge dit « 60 lots : 60 A, 120 B, + 11 B » (espaces du fichier de langue)', async () => {
        const out = await lines(base)
        expect(out[0]).toEqual({ kind: 'lots', text: `60 lots${NB}: 60 A, 120 B, + 11 B` })
    })

    it('les pièces fixes : « Quantités fixes : 3 C, toutes placées »', async () => {
        const out = await lines(base)
        expect(out[1]).toEqual({ kind: 'fixed', text: `Quantités fixes${NB}: 3 C, toutes placées` })
    })

    it('une seule fiche cochée : « Maximum posé : 84 A »', async () => {
        const out = await lines({ ...base, lots: 84, fiches: [{ slug: 'A', proportion: 1, posees: 84, enPlus: 0 }], fixes: [] })
        expect(out).toEqual([{ kind: 'single', text: `Maximum posé${NB}: 84 A` }])
    })

    it('proportion exacte : pas de « + … »', async () => {
        const out = await lines({ ...base, exact: true, fiches: [base.fiches[0], { slug: 'B', proportion: 2, posees: 120, enPlus: 0 }] })
        expect(out[0].text).toBe(`60 lots${NB}: 60 A, 120 B`)
        expect(out[0].text).not.toContain('+')
    })

    it('plafond atteint : « Plafond de 10 000 pièces atteint »', async () => {
        const out = await lines({ ...base, ceilingHit: true })
        expect(out.map((l) => l.kind)).toEqual(['lots', 'fixed', 'ceiling'])
        expect(out[2].text).toBe(fr('report.maxFillCeiling'))
        expect(out[2].text).toMatch(/^Plafond de 10.000 pièces atteint$/)
    })

    it('N = 0 (livraison partielle) : « 0 lot », jamais « toutes placées »', async () => {
        const out = await lines({
            exact: false,
            lots: 0,
            fiches: [{ slug: 'A', proportion: 1, posees: 0, enPlus: 0 }, { slug: 'B', proportion: 2, posees: 0, enPlus: 0 }],
            fixes: [{ slug: 'C', demandees: 3, posees: 2, manquantes: 1 }],
            unplaced: 1,
            fixedIncomplete: true,
        })
        expect(out[0].text).toMatch(/^0 lot/)
        expect(out.some((l) => l.kind === 'fixed')).toBe(false)
    })

    it('le nom est celui de la fiche, sans l\'extension du dessin', async () => {
        const out = await lines(base, { nameOf: (s) => `Pièce ${s}.DXF` })
        expect(out[0].text).toBe(`60 lots${NB}: 60 Pièce A, 120 Pièce B, + 11 Pièce B`)
    })

    it('« + » par pièce en plus, séparées par une virgule', async () => {
        const out = await lines({ ...base, fiches: [{ slug: 'A', proportion: 1, posees: 61, enPlus: 1 }, { slug: 'B', proportion: 2, posees: 122, enPlus: 2 }] })
        expect(out[0].text).toBe(`60 lots${NB}: 60 A, 120 B, + 1 A, + 2 B`)
    })

    it('le PDF suit report.maxFill : demandé par fiche', async () => {
        const { maxFillRequestedBySlug } = await import('../utils/maxFillReport')
        expect(maxFillRequestedBySlug(base)).toEqual({ A: 60, B: 131, C: 3 })
    })
})

// ---------------------------------------------------------------------------
describe('report.maxFill par la chaîne de finalisation', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => { vi.clearAllMocks() })

    it('à lots égaux la fiche P1 passe avant une direction avec davantage de matière P2', async () => {
        const { assembleBrowserArtifacts } = await import('../composables/finalizeLocal')
        const { assembleDirections, maxFillPlan, perCardCounts } = await import('../composables/localMaxFill')
        const payload = await payloadOf({ files: [A({ maxFillPriority: 2 }), B({ maxFillPriority: 1 }), C()] })
        const plan = maxFillPlan(payload)
        const make = (bias, counts) => {
            const alt = { bias, seed: 1, solution: { layouts: layoutsOf(payload, counts) } }
            return { ...alt, maxFill: perCardCounts(alt, plan) }
        }
        // A fait 20 000 mm², B est une petite équerre. Les deux A supplémentaires
        // du premier placement remplissent davantage la tôle que le B prioritaire.
        const left = make('left', { A: 3, B: 2, C: 3 }), bottom = make('bottom', { A: 1, B: 3, C: 3 })
        expect(assembleDirections(new Map([['left', left], ['bottom', bottom]]), plan).map(a => a.bias)).toEqual(['bottom', 'left'])
        const out = await assembleBrowserArtifacts({ result: { problem: 'bpp', alternatives: [left, bottom] },
            payload, sources: {}, jobSlug: 'priority', withPositions: false })
        expect(out.alternatives.map(a => a.strategy)).toEqual(['bottom', 'left'])
        expect(out.result.alternatives[0].bias).toBe('bottom')
        expect(out.placed).toBe(7)
        expect(out.maxFillStats).toMatchObject({ placed: 7, requested: 7 })
    })

    it('compte une fiche rigide une fois, y compris si un ancien payload déplie ses composants', async () => {
        const { maxFillCounts } = await import('../utils/maxFillReport')
        const copies = (ids, poses) => maxFillCounts({
            layouts: [{ placed_items: poses.map(item_id => ({ item_id })) }],
            parts: ids.map(id => ({ id, file_slug: 'bloc', count: 1, blockParts: [{}, {}] })),
            maxFill: { fiches: [{ slug: 'bloc', priority: 1, proportion: 1, partIds: ids }] },
        }).fiches[0].completeCopies
        expect(copies([0], [0, 0])).toBe(2)
        expect(copies([0, 1], [0, 0, 0, 1, 1])).toBe(2)
    })

    async function finalized(payload, counts, altExtra = {}) {
        const { buildAlternativeArtifacts, toServerShapeAlternatives } = await import('../composables/localBridge')
        const result = {
            problem: 'bpp',
            alternatives: [{ rank: 0, bias: 'left', seed: 1, solution: { layouts: layoutsOf(payload, counts) }, ...altExtra }],
        }
        const arts = await buildAlternativeArtifacts(result, payload)
        return { arts, alts: toServerShapeAlternatives(result, payload, arts) }
    }

    it('60 A, 131 B, 3 C : report.maxFill, report.unplaced vaut 0', async () => {
        const payload = await payloadOf()
        const { alts } = await finalized(payload, { A: 60, B: 131, C: 3 })
        expect(alts).toHaveLength(1)
        const r = alts[0].report
        expect(r.unplaced).toBe(0)
        expect(r.maxFill).toMatchObject({
            exact: false,
            lots: 60,
            fiches: [{ slug: 'A', proportion: 1, posees: 60, enPlus: 0 }, { slug: 'B', proportion: 2, posees: 131, enPlus: 11 }],
            fixes: [{ slug: 'C', demandees: 3, posees: 3, manquantes: 0 }],
        })
    })

    it('enregistre les rangs du calcul dans le résultat et distingue une fiche sans rang', async () => {
        const payload = await payloadOf({ files: [A({ maxFillPriority: 1 }), B(), C()] })
        const { alts } = await finalized(payload, { A: 61, B: 120, C: 3 })
        const savedReport = JSON.parse(JSON.stringify(alts[0].report))
        expect(savedReport.maxFill.fiches.map(({ slug, priority }) => [slug, priority])).toEqual([['A', 1], ['B', null]])
        expect(savedReport.maxFill.fixes[0]).not.toHaveProperty('priority')
    })

    it('mesuré sur les poses FINALES : une pièce cochée de moins après les passes se lit', async () => {
        const payload = await payloadOf()
        const { alts } = await finalized(payload, { A: 60, B: 131, C: 3 }, { maxFill: { lots: 99 } })
        expect(alts[0].report.maxFill.lots).toBe(60)
    })

    it('l\'état du recharge et le plafond viennent du calcul', async () => {
        const payload = await payloadOf()
        payload.maxFill.ceilingHit = true
        const { alts } = await finalized(payload, { A: 60, B: 131, C: 3 }, { maxFill: { lots: 60, topUp: { status: 'done', added: 11 } } })
        expect(alts[0].report.maxFill.ceilingHit).toBe(true)
        expect(alts[0].report.maxFill.topUp).toBe('done')
    })

    it('livraison partielle N = 0 : report.unplaced garde les pièces fixes manquantes', async () => {
        const payload = await payloadOf()
        const { alts } = await finalized(payload, { C: 2 }, { maxFill: { lots: 0, fixedIncomplete: true } })
        expect(alts[0].report.unplaced).toBe(1)
        expect(alts[0].report.maxFill).toMatchObject({ lots: 0, fixedIncomplete: true })
    })

    it('sans fiche cochée : pas de report.maxFill, report.unplaced = demandé − posé comme avant', async () => {
        const payload = await payloadOf({ files: [file('A', 4, box(200, 100)), C()], maxFill: false })
        const { alts } = await finalized(payload, { A: 3, C: 3 })
        expect(alts[0].report.maxFill).toBeUndefined()
        expect('maxFill' in alts[0].report).toBe(false)
        expect(alts[0].report.unplaced).toBe(1)
    })
})

// ---------------------------------------------------------------------------
describe('runLocalJobPrivate : local-quota envoie requested = placed', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localFilesStore')
        vi.doUnmock('../composables/localPool')
    })

    const kindOf = (item) => {
        const pts = item.shape.data
        const xs = pts.map((p) => p[0])
        const ys = pts.map((p) => p[1])
        const key = `${Math.round(Math.max(...xs) - Math.min(...xs))}x${Math.round(Math.max(...ys) - Math.min(...ys))}`
        return { '200x100': 'A', '80x60': 'B', '150x150': 'C' }[key]
    }

    async function runWith({ poolCounts, exact = true, files, noTick = false, missingSource }) {
        saved.clear()
        const calls = []
        const params = { sheets: [SHEET], space: 2, ...(noTick ? {} : { maxFill: { exact } }), directions: ['left'] }
        vi.stubGlobal('$fetch', vi.fn(async (url, opts) => {
            calls.push({ url, body: opts?.body })
            if (url.endsWith('/local-payload')) {
                return { mode: 'client-built', files, params, localConfig: { timeBudgetSec: 600, walks: 8, concurrency: 1 } }
            }
            return { ok: true }
        }))
        const geometry = await import('../../public/geometry/nest_geometry.js')
        geometry.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
        const gc = await import('../composables/geometryClient')
        gc.geoExportDxfSheet.mockImplementation((slugs, bytes, spec) =>
            geometry.export_checked_dxf_sheet(slugs, bytes, JSON.stringify(spec)))
        vi.doMock('../composables/localFilesStore', () => ({
            getLocalFile: async slug => {
                const ring = (slug === 'A' ? box(200, 100) : slug === 'B' ? ell : box(150, 150)).slice(0, -1)
                const raw = new TextEncoder().encode([
                    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
                    0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 5, 'A', 8, 'CUT', 90, ring.length, 70, 1,
                    ...ring.flatMap(([x,y]) => [10,x,20,y]), 0, 'ENDSEC', 0, 'EOF', '',
                ].join('\n'))
                const dxfBytes = geometry.canonical_dxf(raw, 0.01)
                const { parts } = JSON.parse(geometry.import_file(raw, 0.01))
                return { slug, name: slug + '.dxf', dxfBytes: slug === missingSource ? new Uint8Array() : dxfBytes, parts }
            },
        }))
        vi.doMock('../composables/localPool', async (orig) => {
            const real = await orig()
            return {
                ...real,
                // Le faux moteur pose toujours « poolCounts », quelle que soit la demande.
                runPool: async (_slug, payload) => {
                    const idOf = Object.fromEntries(payload.instance.items.map((it) => [kindOf(it), it.id]))
                    const placed = []
                    let i = 0
                    for (const [k, n] of Object.entries(poolCounts)) {
                        for (let j = 0; j < n; j++, i++) {
                            placed.push({ item_id: idOf[k], transformation: { rotation: 0, translation: [10 + (i % 40) * 20, 10 + Math.floor(i / 40) * 20] } })
                        }
                    }
                    return {
                        ok: true,
                        result: {
                            problem: 'bpp',
                            alternatives: [{ bias: 'left', rank: 0, seed: 1, cost_detail: { unplaced: 0 }, solution: { layouts: [{ container_id: 0, placed_items: placed }] } }],
                        },
                    }
                },
            }
        })
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        const res = await runLocalJobPrivate('job-mfq', { projectSlug: 'p' })
        if (res.ok) expect(saved.get('job-mfq').alternatives).toEqual(res.alternatives)
        else expect(saved.size).toBe(0)
        return { res, calls }
    }

    const files = [{ slug: 'A', count: 1, ratio: 1, rotations: [0, 90] }, { slug: 'B', count: 2, ratio: 2, rotations: [0, 90] }, { slug: 'C', count: 3, rotations: [0, 90] }]

    it('reports the failed cut export without charging a successful solve', async () => {
        const { res, calls } = await runWith({
            poolCounts: { C: 1 }, files: [{ slug: 'C', count: 1, rotations: [0] }], noTick: true, missingSource: 'C',
        })
        expect(res).toEqual({ ok: false, error: 'cut_geometry_unverified' })
        expect(calls.filter(c => c.url.endsWith('/local-fail')).map(c => c.body)).toEqual([{ error: 'cut_geometry_unverified' }])
        expect(calls.some(c => c.url.endsWith('/local-quota'))).toBe(false)
    })

    it('proportion exacte, 60 A, 120 B, 3 C posés : placed 183, requested 183, pas de leviers', async () => {
        const { res, calls } = await runWith({ poolCounts: { A: 60, B: 120, C: 3 }, files })
        expect(res.ok).toBe(true)
        const quota = calls.find((c) => c.url.endsWith('/local-quota'))
        expect(quota.body.placed).toBe(183)
        expect(quota.body.requested).toBe(183)
        expect(quota.body.unfit).toBeUndefined()
        expect(res.alternatives[0].report.maxFill.lots).toBe(60)
        expect(res.alternatives[0].report.unplaced).toBe(0)
    })

    it('sans fiche cochée : « demandé » = somme des quantités, comme avant (4 A + 3 C, 3 A + 3 C posées)', async () => {
        const plain = [{ slug: 'A', count: 4, rotations: [0, 90] }, { slug: 'C', count: 3, rotations: [0, 90] }]
        const { res, calls } = await runWith({ poolCounts: { A: 3, C: 3 }, files: plain, noTick: true })
        expect(res.ok).toBe(true)
        const quota = calls.find((c) => c.url.endsWith('/local-quota'))
        expect(quota.body.placed).toBe(6)
        expect(quota.body.requested).toBe(7)
        expect(res.alternatives[0].report.unplaced).toBe(1)
        expect('maxFill' in res.alternatives[0].report).toBe(false)
    })

    it("livraison partielle N = 0 : les pièces fixes manquantes restent « demandées », leviers d'aujourd'hui, 0 lot", async () => {
        // Le faux moteur ne pose jamais que 2 C sur 3 : aucun lot, les pièces fixes n'ont pas toutes de place.
        const { res, calls } = await runWith({ poolCounts: { C: 2 }, files })
        expect(res.ok).toBe(true)
        const quota = calls.find((c) => c.url.endsWith('/local-quota'))
        expect(quota.body.placed).toBe(2)
        expect(quota.body.requested).toBe(3)
        expect(quota.body.unfit).toMatchObject({ reason: 'partial', unplaced: 1 })
        const alt = res.alternatives[0]
        expect(alt.report.unplaced).toBe(1)
        expect(alt.report.maxFill).toMatchObject({ lots: 0, fixedIncomplete: true })
    })
})

describe('maxFillSlugs : noms des fiches du rapport des lots', () => {
    it('cochées (même à 0 posée), fixes et plan du builder, sans doublon ni vide', async () => {
        const { maxFillSlugs } = await import('../utils/maxFillReport')
        const report = { fiches: [{ slug: 'a', posees: 0 }, { slug: 'b', posees: 0 }], fixes: [{ slug: 'c' }, {}] }
        expect(new Set(maxFillSlugs(report, { fiches: [{ slug: 'a' }] }))).toEqual(new Set(['a', 'b', 'c']))
        expect(maxFillSlugs(undefined, null)).toEqual([])
    })
})
