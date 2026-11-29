/**
 * Remplissage maximum, lot 2 : le constructeur prépare le calcul (multi-tôles
 * forcé, capacité sur les fiches fixes, borne d'aire N_ub, plan des trous,
 * refus structurés). Formes de synthèse seulement.
 *
 * S1 : tôle 1000 x 2000, espacement 2. A rectangle 200 x 100 (proportion 1),
 * B en L 80 x 60 d'aire 3050 (proportion 2), C carré 150 x 150 fixe, quantité 3.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adaptivePlateauPatienceSec as viaBuilder, buildLocalPayload } from '../composables/localPayloadBuilder'
import { inflatedArea } from '../composables/capacityClient'
import { planHoleFills } from '../composables/localBridge'
import { maxFillAreaBound, netInflatedArea } from '../utils/maxFillBound'
import { adaptivePlateauPatienceSec } from '../utils/plateauPatience'

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
const box = (w, h) => rect(0, 0, w, h)
const ell = [[0, 0], [80, 0], [80, 25], [30, 25], [30, 60], [0, 60], [0, 0]]
const file = (slug, count, coordinates, extra = {}, holes = []) => ({
    slug, name: `${slug}.dxf`, count, rotations: [0, 90, 180, 270], parts: [{ coordinates, holes, handles: ['1'] }], ...extra,
})
const A = (extra) => file('a', 1, box(200, 100), { ratio: 1, ...extra })
const B = (extra) => file('b', 2, ell, { ratio: 2, ...extra })
const C = () => file('c', 3, box(150, 150))
const S1 = [{ width: 1000, height: 2000, count: 1 }]

const build = (files, { sheets = S1, maxFill = { exact: false }, deps = {}, ...params } = {}) =>
    buildLocalPayload(
        { files, params: { sheets, space: 2, ...(maxFill ? { maxFill } : {}), ...params }, profile: { timeBudgetSec: 2 } },
        deps,
    )
const refusal = async (promise) => { try { await promise } catch (e) { return e } return null }

describe('même résultat sur tous les paliers (point 13 du 28/11)', () => {
    const withBudget = (files, timeBudgetSec, maxFill = { exact: false }) => buildLocalPayload(
        { files, params: { sheets: S1, space: 2, ...(maxFill ? { maxFill } : {}) }, profile: { timeBudgetSec } },
        {},
    )

    it('la graine du remplissage maximum ne dépend pas du mur du palier (Free 600 s, Illimité 300 s, Pro 180 s)', async () => {
        const seeds = await Promise.all([600, 300, 180].map(async (b) => (await withBudget([A(), B(), C()], b)).payload.engineConfig.prng_seed))
        expect(new Set(seeds).size).toBe(1)
    })

    it('sans fiche cochée, la graine suit toujours le budget, comme avant', async () => {
        const plain = () => [file('a', 1, box(200, 100)), file('b', 2, ell), C()]
        const [s600, s300] = await Promise.all([600, 300].map(async (b) => (await withBudget(plain(), b, null)).payload.engineConfig.prng_seed))
        expect(s600).not.toBe(s300)
    })
})

describe('S1 : la préparation du calcul de remplissage maximum', () => {
    it('multi-tôles forcé (la règle de la bande l\'aurait choisie), finition de la tôle partielle coupée', async () => {
        // Témoin : sans fiche cochée, la même tôle de stock 1 donne une bande.
        const plain = await build([file('a', 1, box(200, 100)), file('b', 2, ell), C()], { maxFill: null })
        expect(plain.payload.problem).toBe('spp')
        const { payload } = await build([A(), B(), C()])
        expect(payload.problem).toBe('bpp')
        expect(payload.instance.bins).toHaveLength(1)
        expect(payload.instance.strip_height).toBeUndefined()
        expect(payload.engineConfig.finish_partial_sheet).toBe(false)
    })

    it('N_ub = 70 : aires gonflées nettes, trois chiffres du banc', async () => {
        const { payload } = await build([A(), B(), C()])
        expect(payload.maxFill.nUb).toBe(70)
        expect(payload.maxFill.ceilingHit).toBe(false)
        expect(payload.maxFill.exact).toBe(false)
        // Aires du banc (arrondies au mm² supérieur) : A 20604, B 3334, C 23104.
        const inflated = (c) => Math.ceil(netInflatedArea(c, [], 2))
        expect([inflated(box(200, 100)), inflated(ell), inflated(box(150, 150))]).toEqual([20604, 3334, 23104])
        // Calcul à la main avec ces chiffres : (998 x 1998 - 3 x 23104) / (20604 + 2 x 3334) = 70,57.
        expect(Math.floor((998 * 1998 - 3 * 23104) / (20604 + 2 * 3334))).toBe(70)
    })

    it('payload.maxFill : fiches, ids, contours fermés ; demande d\'une fiche cochée = sa proportion', async () => {
        const { payload } = await build([A(), B(), C()], { maxFill: { exact: true } })
        expect(payload.maxFill.exact).toBe(true)
        expect(payload.maxFill.fiches).toEqual([
            { slug: 'a', proportion: 1, itemIds: [0], partIds: [0] },
            { slug: 'b', proportion: 2, itemIds: [1], partIds: [1] },
        ])
        expect(payload.instance.items.map((i) => i.demand)).toEqual([1, 2, 3])
        expect(payload.parts.map((p) => p.count)).toEqual([1, 2, 3])
        expect(Object.keys(payload.maxFill.closedOuterById).sort()).toEqual(['0', '1', '2'])
        expect(payload.maxFill.closedOuterById['0']).toEqual(box(200, 100))
    })

    it('une seule fiche cochée : proportion 1 et « exacte » ignorée', async () => {
        const { payload } = await build([A({ ratio: 7, count: 7 }), file('b', 2, ell), C()], { maxFill: { exact: true } })
        expect(payload.maxFill.exact).toBe(false)
        expect(payload.maxFill.fiches).toEqual([{ slug: 'a', proportion: 1, itemIds: [0], partIds: [0] }])
        expect(payload.parts[0].count).toBe(1)
        expect(payload.instance.items[0].demand).toBe(1)
    })

    it('capacité jugée sur les fiches fixes seulement ; garde de faisabilité pour toutes', async () => {
        // Fixes qui tiennent, cochées dont la proportion dépasserait la tôle : pas de refus.
        await expect(build([file('a', 999, box(200, 100), { ratio: 999 }), file('b', 1, box(100, 100), { ratio: 1 }), C()]))
            .resolves.toBeTruthy()
        // Les fixes seules dépassent le stock : refus de capacité d'aujourd'hui.
        const e = await refusal(build([A(), file('c', 200, box(150, 150))]))
        expect(e?.message).toBe('capacity_exceeded')
        // Une pièce cochée qui ne tient sur aucune tôle : refus habituel (règle du 07/11).
        const tooBig = await refusal(build([file('a', 1, box(3000, 100), { ratio: 1 }), C()]))
        expect(tooBig?.__tooLarge?.slug).toBe('a')
    })

    it('demande totale du moteur plafonnée à 10 000 pièces, drapeau ceilingHit', async () => {
        const tiny = file('a', 1, box(2, 2), { ratio: 1 })
        const { payload } = await build([tiny, C()], { sheets: [{ width: 50000, height: 50000, count: 4 }] })
        expect(payload.maxFill.ceilingHit).toBe(true)
        expect(payload.maxFill.nUb + 3).toBe(10000)
    })
})

describe('sans fiche cochée : rien ne change', () => {
    it('aucune clé nouvelle, même payload sans clé ratio, bande conservée', async () => {
        const files = [file('a', 4, box(200, 100)), file('b', 2, ell), C()]
        const ref = await build(files, { maxFill: null })
        expect(Object.keys(ref.payload)).not.toContain('maxFill')
        const noRatio = await build(files.map((f) => ({ ...f, ratio: undefined })), { maxFill: null })
        expect(JSON.stringify(noRatio.payload)).toBe(JSON.stringify(ref.payload))
        // Les marques du remplissage maximum n\'apparaissent pas (bande conservée).
        expect(ref.payload.problem).toBe('spp')
        expect(ref.payload.engineConfig).not.toHaveProperty('finish_partial_sheet')
    })
})

describe('refus structurés', () => {
    it('tôle illimitée avec une fiche cochée : max_fill_unlimited, marqueur structuré', async () => {
        const e = await refusal(build([A(), C()], { sheets: [{ width: 1000, height: 2000, count: 1, unlimited: true }] }))
        expect(e?.__maxFill).toEqual({ code: 'max_fill_unlimited' })
    })

    it.each([
        ['maxFill sans aucune proportion', [file('a', 2, box(200, 100))], { exact: false }],
        ['proportion sans maxFill', [A()], null],
        ['proportion nulle', [A({ ratio: 0 }), B()], { exact: false }],
        ['proportion hors de 1 à 999', [A({ ratio: 1000 }), B()], { exact: false }],
        ['proportion décimale', [A({ ratio: 1.5 }), B()], { exact: false }],
        ['même fiche cochée deux fois (slug en double)', [A(), A({ ratio: 2 }), B()], { exact: false }],
    ])('%s : max_fill_invalid', async (_l, files, maxFill) => {
        const e = await refusal(build(files, { maxFill }))
        expect(e?.__maxFill).toEqual({ code: 'max_fill_invalid' })
    })
})

describe('plan des trous : une fiche cochée n\'est ni hôte ni pièce de remplissage', () => {
    const plate = (slug, count, extra = {}) => file(slug, count, box(600, 600), extra, [rect(100, 100, 500, 500)])
    const item = (f, id, extra = {}) => ({
        id, file_slug: f.slug, coords: f.parts[0].coordinates, holes: f.parts[0].holes, count: f.count, rotations: [0, 90, 180, 270], ...extra,
    })

    it('un hôte coché, ou une pièce cochée, ne donne aucun plan', () => {
        const fill = file('f', 1, box(20, 20))
        const withPlan = planHoleFills([item(plate('h', 1), 0), item(fill, 1)], 2)
        expect(withPlan?.[0]?.hostId).toBe(0)
        expect(planHoleFills([item(plate('h', 1), 0, { maxFill: true }), item(fill, 1)], 2)).toBeNull()
        expect(planHoleFills([item(plate('h', 1), 0), item(fill, 1, { maxFill: true })], 2)).toBeNull()
    })

    it('repli pinwheel : une fiche cochée reste hors des paquets (meta nul) ; hôte fixe + pièce cochée : hôte fermé et un bloc', async () => {
        const pinwheelCapacity = async () => ({ rotations: [0, 90, 180, 270] })
        const openHoles = async (coords) => ({ ring: coords })
        const fixedFill = (extra) => file('f', 1, box(20, 20), extra)
        // Hôte fixe à un trou + pièce cochée (seule fiche cochée : proportion 1). L'ancienne règle 4 du 28/11
        // donnait « meta nulle, 2 items, hôte ouvert ». La décision du 29/11 la lève : meta nulle (aucun
        // paquet), 2 items, l'hôte fermé sur place, un bloc au gabarit.
        const r1 = await build([file('h', 1, box(100, 100), {}, [rect(20, 20, 80, 80)]), file('w', 1, box(50, 50), { ratio: 3 })], { deps: { pinwheelCapacity, openHoles } })
        expect(r1.payload.meta ?? null).toBeNull()
        expect(r1.payload.instance.items).toHaveLength(2)
        expect(r1.payload.maxFill.fiches[0].itemIds).toHaveLength(1)
        expect(r1.payload.instance.items[0].shape).toEqual({ type: 'simple_polygon', data: box(100, 100) })
        expect(r1.payload.engineConfig.raw_holes).toBeUndefined()
        expect(r1.payload.maxFill.blocks).toHaveLength(1)
        expect(r1.payload.maxFill.blocks[0]).toMatchObject({ hostItemId: 0, hostPartId: 0 })
        expect(r1.payload.maxFill.blocks[0].fills.length).toBeGreaterThan(0)
        // Hôte coché + pièce fixe : pas de plan non plus.
        const r2 = await build([plate('h', 1, { ratio: 2 }), fixedFill()], { deps: { pinwheelCapacity, openHoles } })
        expect(r2.payload.meta ?? null).toBeNull()
        // Témoin : sans fiche cochée, le repli construit bien un plan.
        const r3 = await build([plate('h', 1), fixedFill()], { maxFill: null, deps: { pinwheelCapacity, openHoles } })
        expect(r3.payload.meta).toBeTruthy()
    })

    it('hôte fixe à trou ouvert : N_ub compte son aire nette (borne plus haute qu\'avec l\'aire brute)', async () => {
        const host = plate('h', 1)
        const openHoles = async (coords) => ({ ring: coords })
        const { payload } = await build([A(), host], { deps: { openHoles } })
        const net = netInflatedArea(box(600, 600), [rect(100, 100, 500, 500)], 2)
        const gross = netInflatedArea(box(600, 600), [], 2)
        expect(net).toBeLessThan(gross - 150000)
        const usable = 998 * 1998
        const a = netInflatedArea(box(200, 100), [], 2)
        expect(payload.maxFill.nUb).toBe(Math.floor((usable - net) / a))
        expect(payload.maxFill.nUb).toBeGreaterThan(Math.floor((usable - gross) / a))
    })
})

describe('utilitaires purs', () => {
    it('netInflatedArea suit inflatedArea de capacityClient, trous bruts déduits', () => {
        expect(netInflatedArea(ell, [], 2)).toBeCloseTo(inflatedArea({ coords: ell }, 2), 9)
        expect(netInflatedArea(box(10, 10), [rect(2, 2, 4, 4)], 0)).toBe(96)
    })

    it('maxFillAreaBound : arrondi par défaut, plafond et drapeau', () => {
        expect(maxFillAreaBound({ usable: 1000, fixed: 100, per: 30, fixedDemand: 0, maxTotal: 10000 }))
            .toEqual({ nUb: 30, ceilingHit: false })
        expect(maxFillAreaBound({ usable: 1e9, fixed: 0, per: 1, fixedDemand: 5, maxTotal: 10000 }))
            .toEqual({ nUb: 9995, ceilingHit: true })
        expect(maxFillAreaBound({ usable: 10, fixed: 50, per: 3, fixedDemand: 0, maxTotal: 10000 }).nUb).toBe(0)
    })

    it('adaptivePlateauPatienceSec : même fonction par les deux chemins', () => {
        expect(viaBuilder).toBe(adaptivePlateauPatienceSec)
        expect(adaptivePlateauPatienceSec(600, 40, 3000, true)).toBeCloseTo(2 + 3000 / 1500 + 40 / 15 + 40 / 20, 9)
        expect(adaptivePlateauPatienceSec(1, 40, 3000, true)).toBe(2)
    })
})

describe('runLocalJobPrivate : les refus du remplissage maximum gardent leur code', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.doUnmock('../composables/localFilesStore')
        vi.doUnmock('../composables/geometryClient')
    })

    async function runWith(params, files) {
        const calls = []
        vi.stubGlobal('$fetch', vi.fn(async (url, opts) => {
            calls.push({ url, body: opts?.body })
            if (url.endsWith('/local-payload')) {
                return { mode: 'client-built', files, params, localConfig: { timeBudgetSec: 2, walks: 1 } }
            }
            return { ok: true }
        }))
        vi.doMock('../composables/localFilesStore', () => ({
            getLocalFile: async (slug) => ({
                slug, name: `${slug}.dxf`, dxfBytes: new Uint8Array([1]),
                parts: [{ coordinates: box(200, 100), holes: [], handles: ['A'], color: null }],
            }),
        }))
        vi.doMock('../composables/geometryClient', () => ({
            geoOpenHoles: vi.fn(), geoPinwheelCapacity: vi.fn(), geoOffsetRing: vi.fn(),
        }))
        const { runLocalJobPrivate } = await import('../composables/localJobPrivate')
        const res = await runLocalJobPrivate('job-mf', { projectSlug: 'p' })
        return { res, calls }
    }

    it('la proportion d\'une fiche cochée atteint le constructeur ; aucun refus', async () => {
        const seen = []
        vi.doMock('../composables/localPayloadBuilder', async (orig) => {
            const real = await orig()
            return { ...real, buildLocalPayload: async (input) => { seen.push(input); throw new Error('stop_ici') } }
        })
        const { calls } = await runWith(
            { sheets: [{ width: 500, height: 500, count: 1 }], space: 2, maxFill: { exact: false } },
            [{ slug: 'a', count: 1, ratio: 3, rotations: [0, 90] }],
        )
        vi.doUnmock('../composables/localPayloadBuilder')
        expect(seen).toHaveLength(1)
        expect(seen[0].files[0].ratio).toBe(3)
        expect(seen[0].params.maxFill).toEqual({ exact: false })
        const fail = calls.find((c) => c.url.endsWith('/local-fail'))
        expect(fail?.body?.error ?? '').not.toMatch(/^max_fill_/)
    })

    it.each([
        ['max_fill_unlimited', { sheets: [{ width: 500, height: 500, count: 1, unlimited: true }], space: 2, maxFill: { exact: false } }, [{ slug: 'a', count: 1, ratio: 1, rotations: [0, 90] }]],
        ['max_fill_invalid', { sheets: [{ width: 500, height: 500, count: 1 }], space: 2, maxFill: { exact: false } }, [{ slug: 'a', count: 2, rotations: [0, 90] }]],
    ])('%s : local-fail avec ce code, jamais payload_build', async (code, params, files) => {
        const { res, calls } = await runWith(params, files)
        expect(res).toMatchObject({ ok: false, error: code })
        const fail = calls.find((c) => c.url.endsWith('/local-fail'))
        expect(fail.body.error).toBe(code)
    })
})
