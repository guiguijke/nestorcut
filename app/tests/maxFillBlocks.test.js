/**
 * Remplissage maximum, les trous remplis par blocs, lot 1 : `packHole` (options),
 * `planBlockTemplates` (un gabarit par type de pièce à trou) et le constructeur
 * (l'hôte est fermé sur place, `payload.maxFill.blocks`, plafond en pièces
 * livrées). Formes de synthèse seulement : carré 100 x 100 centré à trou r 35,
 * éventail de 90 degrés de rayon 28.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildLocalPayload } from '../composables/localPayloadBuilder'
import { packHole, planBlockTemplates, planHoleFills } from '../composables/localBridge'
import { centered, circle, fan, fanRing, file, holedSquare, openHoles, rect, S1000, square } from './helpers/blockShapes'

const WITNESS = JSON.parse(readFileSync(new URL('./fixtures/maxFillBlocksWitness.json', import.meta.url), 'utf8'))

const build = (files, { sheets = S1000, maxFill = { exact: false }, deps = { openHoles }, ...params } = {}) =>
    buildLocalPayload(
        { files, params: { sheets, space: 2, ...(maxFill ? { maxFill } : {}), ...params }, profile: { timeBudgetSec: 2 } },
        deps,
    )
const blocksOf = async (files, opts) => (await build(files, opts)).payload.maxFill.blocks ?? []
const rotsOf = (block) => block.fills.map((f) => f.rot).sort((a, b) => a - b)

const OWNER = () => [holedSquare('h', 1, { ratio: 1 }), fan('f', 5, { ratio: 5 })]

describe('packHole : options', () => {
    const sq20 = centered(20, 20)
    const hole400 = rect(-200, -200, 200, 200)
    const cand = (remaining) => [{ id: 7, coords: sq20, rotations: [0, 90, 180, 270], remaining, area: 400 }]

    it('sans opts : sorties d\'aujourd\'hui (le moulinet seul avec un seul type de pièce)', () => {
        expect(packHole(hole400, cand(1000), 2, null)).toHaveLength(1)
        expect(packHole(hole400, cand(1000), 2, null, {})).toEqual(packHole(hole400, cand(1000), 2, null))
        const ring = circle(0, 0, 35)
        const fanCand = [{ id: 1, coords: fanRing(), rotations: [0, 90, 180, 270], remaining: 9, area: 616 }]
        const pins = packHole(ring, fanCand, 2.02, null)
        expect(pins.map((p) => p.rot).sort((a, b) => a - b)).toEqual([0, 90, 180, 270])
    })

    it('greedy always : 65 carrés de 20 dans un trou de 400 x 400', () => {
        const poses = packHole(hole400, cand(1000), 2, null, { greedy: 'always' })
        expect(poses).toHaveLength(65)
    })

    it('maxTries borne le travail, pas l\'horloge : même résultat à chaque appel', () => {
        const a = packHole(hole400, cand(1000), 2, null, { greedy: 'always', maxTries: 40 })
        const b = packHole(hole400, cand(1000), 2, null, { greedy: 'always', maxTries: 40 })
        expect(a).toEqual(b)
        expect(a.length).toBeGreaterThan(0)
        const free = packHole(hole400, cand(1000), 2, null, { greedy: 'always' })
        expect(free).toHaveLength(65)
        expect(a.length).toBeLessThan(free.length)
    })

    it('work : budget partagé, débité par pose (sommets x sommets), déterministe', () => {
        const run = (left) => {
            const work = { left }
            const poses = packHole(hole400, cand(1000), 2, null, { greedy: 'always', work })
            return { n: poses.length, spent: left - work.left }
        }
        const free = run(1e12)
        expect(free.n).toBe(65)
        const small = run(free.spent / 4)
        expect(small.n).toBeGreaterThan(0)
        expect(small.n).toBeLessThan(free.n)
        expect(run(free.spent / 4)).toEqual(small)
        // Le budget épuisé par un premier appel arrête le second : il est partagé.
        const shared = { left: free.spent / 4 }
        packHole(hole400, cand(1000), 2, null, { greedy: 'always', work: shared })
        expect(shared.left).toBeLessThanOrEqual(0)
        expect(packHole(hole400, cand(1000), 2, null, { greedy: 'always', work: shared })).toHaveLength(1)
    })

    it('greedy always sur le cas du propriétaire garde le moulinet (4 poses au centre)', () => {
        const fanCand = [{ id: 1, coords: fanRing(), rotations: [0, 90, 180, 270], remaining: 1000, area: 616 }]
        const poses = packHole(circle(0, 0, 35), fanCand, 2.02, null, { greedy: 'always', maxTries: 20000 })
        expect(poses.map((p) => p.rot).sort((a, b) => a - b)).toEqual([0, 90, 180, 270])
        for (const p of poses) {
            expect(p.lx).toBeCloseTo(0, 6)
            expect(p.ly).toBeCloseTo(0, 6)
        }
    })
})

describe('planBlockTemplates', () => {
    const it0 = (id, f, extra = {}) => ({
        id, file_slug: f.slug, coords: f.parts[0].coordinates, holes: f.parts[0].holes, count: f.count,
        rotations: f.rotations, ...extra,
    })
    const host = (extra) => it0(0, holedSquare('h', 1), { maxFill: true, ...extra })
    const fanIt = (id = 1, extra) => it0(id, fan('f', 5), { maxFill: true, ...extra })
    const none = () => ({ exact: false, packedHostIds: new Set() })

    it('cas du propriétaire : un gabarit de 4 poses', () => {
        const plan = planBlockTemplates([host(), fanIt()], 2.02, none())
        expect(plan).toHaveLength(1)
        expect(plan[0].hostId).toBe(0)
        expect(plan[0].fills).toHaveLength(4)
        expect(plan[0].fills.every((p) => p.fillId === 1 && p.area > 0)).toBe(true)
    })

    it('déterministe : deux appels, même gabarit', () => {
        const items = [host(), fanIt()]
        expect(planBlockTemplates(items, 2.02, none())).toEqual(planBlockTemplates(items, 2.02, none()))
    })

    it('un hôte servi par les paquets (packedHostIds) n\'a pas de gabarit', () => {
        const fixedHost = host({ maxFill: undefined, count: 2 })
        expect(planBlockTemplates([fixedHost, fanIt()], 2.02, { exact: false, packedHostIds: new Set([0]) })).toEqual([])
        expect(planBlockTemplates([fixedHost, fanIt()], 2.02, none())).toHaveLength(1)
    })

    it('une pièce à trou, un bloc E4-a ou une pièce fixe ne sont pas candidats', () => {
        expect(planBlockTemplates([host(), fanIt(1, { maxFill: undefined })], 2.02, none())).toEqual([])
        expect(planBlockTemplates([host(), it0(1, holedSquare('g', 3), { maxFill: true })], 2.02, none())).toEqual([])
        expect(planBlockTemplates([host(), fanIt(1, { block: { parts: 2 } })], 2.02, none())).toEqual([])
    })

    it('rotations hors quart de tour : pas de gabarit', () => {
        expect(planBlockTemplates([host({ rotations: [0, 45] }), fanIt()], 2.02, none())).toEqual([])
        expect(planBlockTemplates([host(), fanIt(1, { rotations: [0, 45] })], 2.02, none())).toEqual([])
    })

    it('exact, hôte coché : stock plancher de p_f / p_h par pièce', () => {
        const h = host({ count: 2 })
        const f = fanIt(1, { count: 5 })
        expect(planBlockTemplates([h, f], 2.02, { exact: true, packedHostIds: new Set() })[0].fills).toHaveLength(2)
        expect(planBlockTemplates([h, f], 2.02, none())[0].fills).toHaveLength(4)
        // 2 pour 1 : plancher à 0, pas de gabarit en exact.
        expect(planBlockTemplates([host({ count: 2 }), fanIt(1, { count: 1 })], 2.02, { exact: true, packedHostIds: new Set() })).toEqual([])
    })

    it("exact, deux types d'hôte cochés, une pièce : la somme p_h x k ne dépasse pas p_f", () => {
        const h1 = host({ count: 1 })
        const h2 = it0(2, holedSquare('h2', 1), { maxFill: true, count: 1 })
        const f = fanIt(1, { count: 2 })
        const plan = planBlockTemplates([h1, h2, f], 2.02, { exact: true, packedHostIds: new Set() })
        const total = plan.reduce((n, p) => n + p.fills.length, 0)
        expect(total).toBeLessThanOrEqual(2)
        expect(plan.map((p) => p.hostId)).toEqual([0])
        // Assez de besoin pour les deux : chacun garde son gabarit.
        const rich = planBlockTemplates([h1, h2, fanIt(1, { count: 8 })], 2.02, { exact: true, packedHostIds: new Set() })
        expect(rich.map((p) => p.fills.length)).toEqual([4, 4])
    })

    it('gros trou rond, trois candidates : le travail est borné (peu de poses essayées)', () => {
        const big = file('hb', 1, centered(900, 900), { ratio: 1 }, [circle(0, 0, 300, 128)])
        const h = it0(0, big, { maxFill: true })
        const small = [fanIt(1), it0(2, file('d', 5, circle(0, 0, 12), { ratio: 5 }), { maxFill: true }), it0(3, square('q', 5, 20, { ratio: 5 }), { maxFill: true })]
        const t0 = Date.now()
        const plan = planBlockTemplates([h, ...small], 2.02, none())
        expect(Date.now() - t0).toBeLessThan(5000)
        expect(planBlockTemplates([h, ...small], 2.02, none())).toEqual(plan)
    })

    it('exact, hôte fixe : gabarit à stock illimité', () => {
        const h = host({ maxFill: undefined, count: 3 })
        const plan = planBlockTemplates([h, fanIt(1, { count: 1 })], 2.02, { exact: true, packedHostIds: new Set() })
        expect(plan[0].fills).toHaveLength(4)
    })

    it('plusieurs anneaux : le stock de la pièce est partagé entre les anneaux', () => {
        const two = file('h2', 1, centered(220, 100), { ratio: 1 }, [circle(-55, 0, 35), circle(55, 0, 35)])
        const h = it0(0, two, { maxFill: true })
        expect(planBlockTemplates([h, fanIt()], 2.02, none())[0].fills).toHaveLength(8)
        // Exact 2 pour 5 : floor(5 / 2) = 2 pièces au total pour l'hôte, partagées entre les deux anneaux.
        const exact = planBlockTemplates([{ ...h, count: 2 }, fanIt(1, { count: 5 })], 2.02, { exact: true, packedHostIds: new Set() })
        expect(exact[0].fills).toHaveLength(2)
    })
})

describe('constructeur : le cas du propriétaire', () => {
    it('un bloc de 4 poses (0, 90, 180, 270) au centre du trou ; 2 items, hôte fermé et sans embouchure', async () => {
        const { payload } = await build(OWNER())
        const blocks = payload.maxFill.blocks
        expect(blocks).toHaveLength(1)
        expect(blocks[0]).toMatchObject({ hostItemId: 0, hostPartId: 0 })
        expect(rotsOf(blocks[0])).toEqual([0, 90, 180, 270])
        for (const f of blocks[0].fills) {
            expect(f).toMatchObject({ itemId: 1, partId: 1 })
            expect(f.lx).toBeCloseTo(0, 6)
            expect(f.ly).toBeCloseTo(0, 6)
        }
        expect(payload.instance.items).toHaveLength(2)
        const hostItem = payload.instance.items[0]
        expect(hostItem.id).toBe(0)
        expect(hostItem.shape.type).toBe('simple_polygon')
        expect(hostItem.shape.data).toHaveLength(5)
        expect(hostItem.allowed_orientations).toEqual([0, 90, 180, 270])
        expect(hostItem.demand).toBe(1)
        expect(payload.instance.items[1].demand).toBe(5)
        expect(payload.engineConfig.raw_holes).toBeUndefined()
        expect(payload.meta ?? null).toBeNull()
        expect(payload.maxFill.fiches.map((f) => f.itemIds)).toEqual([[0], [1]])
        expect(Object.keys(payload.maxFill.closedOuterById).sort()).toEqual(['0', '1'])
    })

    it('témoin : sans fiche cochée, la forme reste ouverte', async () => {
        const { payload } = await build([holedSquare('h', 1)], { maxFill: null })
        expect(payload.maxFill).toBeUndefined()
        expect(payload.engineConfig.raw_holes).toBeTruthy()
    })

    it('hôte {0, 90} et éventail libre : bloc, hôte fermé aux rotations {0, 90}', async () => {
        const { payload } = await build([holedSquare('h', 1, { ratio: 1, rotations: [0, 90] }), fan('f', 5, { ratio: 5 })])
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.instance.items[0].allowed_orientations).toEqual([0, 90])
        expect(payload.instance.items[0].shape.type).toBe('simple_polygon')
        expect(payload.engineConfig.raw_holes).toBeUndefined()
    })

    it('hôte aux 4 rotations et éventail à la seule rotation 0 : pas de bloc, hôte ouvert', async () => {
        const { payload } = await build([holedSquare('h', 1, { ratio: 1 }), fan('f', 5, { ratio: 5, rotations: [0] })])
        expect(payload.maxFill.blocks ?? []).toHaveLength(0)
        expect(payload.engineConfig.raw_holes?.['0']).toBeTruthy()
    })

    it('hôte et pièce à la rotation 0 : bloc d une pièce', async () => {
        // Trou carré de 60, carré de 50 : une pièce, 0,75 du trou. (L'éventail seul à la rotation 0 ne
        // garnit que 0,37 du trou rond, sous le seuil : le cas suivant.)
        const host = file('h', 1, centered(100, 100), { ratio: 1, rotations: [0] }, [centered(60, 60)])
        const blocks = await blocksOf([host, square('s', 5, 50, { ratio: 5, rotations: [0] })])
        expect(blocks).toHaveLength(1)
        expect(blocks[0].fills).toHaveLength(1)
        expect(blocks[0].fills[0].rot).toBe(0)
    })

    it('hôte et éventail à la rotation 0 : trop peu garni (sous le seuil), pas de bloc', async () => {
        expect(await blocksOf([holedSquare('h', 1, { ratio: 1, rotations: [0] }), fan('f', 5, { ratio: 5, rotations: [0] })])).toHaveLength(0)
    })

    it('hôte à deux trous : un bloc de 8 poses', async () => {
        const two = file('h2', 1, centered(220, 100), { ratio: 1 }, [circle(-55, 0, 35), circle(55, 0, 35)])
        const blocks = await blocksOf([two, fan('f', 5, { ratio: 5 })])
        expect(blocks).toHaveLength(1)
        expect(blocks[0].fills).toHaveLength(8)
        expect(new Set(blocks[0].fills.map((f) => Math.sign(f.lx)))).toEqual(new Set([-1, 1]))
    })

    it('deux types de pièces cochées (glouton) : un bloc fait de ces deux fiches seulement', async () => {
        const blocks = await blocksOf([holedSquare('h', 1, { ratio: 1 }), fan('f', 5, { ratio: 5 }), square('s', 9, 20, { ratio: 9 })])
        expect(blocks).toHaveLength(1)
        for (const f of blocks[0].fills) expect([1, 2]).toContain(f.itemId)
        expect(blocks[0].fills.length).toBeGreaterThanOrEqual(4)
    })
})

describe('constructeur : qui est hôte, qui remplit', () => {
    it('hôte fixe + éventail coché : bloc, hôte fermé', async () => {
        const { payload } = await build([holedSquare('h', 3), fan('f', 5, { ratio: 5 })])
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.maxFill.blocks[0].fills).toHaveLength(4)
        expect(payload.instance.items[0].shape.data).toHaveLength(5)
        expect(payload.instance.items[0].demand).toBe(3)
        expect(payload.engineConfig.raw_holes).toBeUndefined()
    })

    it('hôte coché + éventail fixe : pas de bloc, hôte ouvert', async () => {
        const { payload } = await build([holedSquare('h', 1, { ratio: 1 }), fan('f', 4)])
        expect(payload.maxFill.blocks ?? []).toHaveLength(0)
        expect(payload.engineConfig.raw_holes?.['0']).toBeTruthy()
    })

    it('hôte fixe + éventail fixe + petite pièce cochée : paquets d\'aujourd\'hui, pas de bloc', async () => {
        const { payload } = await build([holedSquare('h', 1), fan('f', 4), square('s', 3, 20, { ratio: 3 })])
        expect(payload.maxFill.blocks ?? []).toHaveLength(0)
        expect(payload.meta).toBeTruthy()
    })

    it('ids réindexés par les paquets : le bloc porte les ids de l\'instance résolue et ceux d\'origine', async () => {
        // h1 (0) reçoit g (1) par les paquets ; g est retirée de l'instance : h2 (2) et f (3) deviennent 1 et 2.
        const files = [holedSquare('h1', 1), square('g', 1, 30), holedSquare('h2', 1, { ratio: 1 }), fan('f', 5, { ratio: 5 })]
        const { payload } = await build(files)
        expect(payload.meta.idMap).toEqual([0, 2, 3])
        const [b] = payload.maxFill.blocks
        expect(b).toMatchObject({ hostItemId: 1, hostPartId: 2 })
        expect(b.fills.every((f) => f.itemId === 2 && f.partId === 3)).toBe(true)
        expect(payload.instance.items[1].shape.type).toBe('simple_polygon')
        expect(payload.instance.items[1].shape.data).toHaveLength(5)
        // Les deux hôtes sont fermés : aucune clé dans raw_holes.
        expect(payload.engineConfig.raw_holes).toBeUndefined()
    })
})

describe('constructeur : proportion exacte', () => {
    const exactBlocks = (ph, pf) => blocksOf(
        [holedSquare('h', ph, { ratio: ph }), fan('f', pf, { ratio: pf })], { maxFill: { exact: true } },
    )

    it('1 pour 2 : 2 éventails par trou (gabarit gardé bien que 0,37 < BLOCK_MIN_FILL)', async () => {
        const b = await exactBlocks(1, 2)
        expect(b).toHaveLength(1)
        expect(b[0].fills).toHaveLength(2)
    })
    it('1 pour 5 : 4 par trou', async () => {
        expect((await exactBlocks(1, 5))[0].fills).toHaveLength(4)
    })
    it('2 pour 5 : 2 par trou', async () => {
        expect((await exactBlocks(2, 5))[0].fills).toHaveLength(2)
    })
    it('2 pour 1 : pas de bloc en exact, un bloc de 4 hors exact', async () => {
        expect(await exactBlocks(2, 1)).toHaveLength(0)
        const free = await blocksOf([holedSquare('h', 2, { ratio: 2 }), fan('f', 1, { ratio: 1 })], { maxFill: { exact: false } })
        expect(free).toHaveLength(1)
        expect(free[0].fills).toHaveLength(4)
    })
    it('hôte fixe : gabarit à stock illimité, même en exact', async () => {
        const b = await blocksOf([holedSquare('h', 3), fan('f', 2, { ratio: 2 }), square('s', 1, 20, { ratio: 1 })], { maxFill: { exact: true } })
        expect(b).toHaveLength(1)
        expect(b[0].fills.length).toBeGreaterThanOrEqual(4)
    })
})

describe('constructeur : gabarit trop pauvre', () => {
    const frame = (extra) => file('frame', 1, centered(600, 600), extra, [rect(-200, -200, 200, 200)])
    it('grand trou, petites pièces : sous BLOCK_MIN_FILL, pas de bloc, dans les deux modes', async () => {
        const files = [frame({ ratio: 1 }), square('s', 3, 20, { ratio: 3 })]
        for (const exact of [false, true]) {
            const { payload } = await build(files, { maxFill: { exact } })
            expect(payload.maxFill.blocks ?? []).toHaveLength(0)
            expect(payload.engineConfig.raw_holes?.['0']).toBeTruthy()
        }
    })
})

describe('constructeur : plafond de 10 000 pièces livrées', () => {
    const HUGE = [{ width: 50000, height: 50000, count: 4 }]
    it('1 pour 1, gabarit de 4 : 5 pièces livrées par lot, nUb borné par 10 000 / 5', async () => {
        const { payload } = await build([holedSquare('h', 1, { ratio: 1 }), fan('f', 1, { ratio: 1 })], { sheets: HUGE })
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.maxFill.ceilingHit).toBe(true)
        expect(payload.maxFill.nUb).toBe(2000)
    })
    it('exact : la somme des proportions (1 : 2, là où le surplus hors exact donnerait 1 / 5)', async () => {
        const { payload } = await build([holedSquare('h', 1, { ratio: 1 }), fan('f', 2, { ratio: 2 })], { sheets: HUGE, maxFill: { exact: true } })
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.maxFill.ceilingHit).toBe(true)
        expect(payload.maxFill.nUb).toBe(Math.floor(10000 / 3))
    })
    it("exact, hôte fixe : ses pièces de gabarit ne s'ajoutent pas à la part fixe", async () => {
        const files = [holedSquare('h', 1000), fan('f', 1, { ratio: 1 }), square('s', 1, 20, { ratio: 1 })]
        const { payload } = await build(files, { sheets: HUGE, maxFill: { exact: true } })
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(payload.maxFill.nUb).toBe(Math.floor((10000 - 1000) / 2))
        expect(payload.maxFill.ceilingHit).toBe(true)
    })
    it('hôte fixe : ses pièces de gabarit comptent dans la part fixe', async () => {
        const { payload } = await build([holedSquare('h', 10), fan('f', 1, { ratio: 1 }), square('s', 1, 20, { ratio: 1 })], { sheets: HUGE })
        expect(payload.maxFill.blocks).toHaveLength(1)
        const k = payload.maxFill.blocks[0].fills.length
        expect(payload.maxFill.ceilingHit).toBe(true)
        expect(payload.maxFill.nUb).toBe(Math.floor((10000 - 10 - 10 * k) / 2))
    })
})

describe('témoins : rien ne change sans gabarit (payload identique à l\'octet à celui de ed0ed659)', () => {
    it('sans fiche cochée (1 carré fixe + 4 éventails fixes)', async () => {
        expect(JSON.stringify((await build([holedSquare('h', 1), fan('f', 4)], { maxFill: null })).payload)).toBe(WITNESS.fixedPacks)
    })
    it('sans fiche cochée, paquets sur plusieurs types', async () => {
        const files = [holedSquare('h', 10), fan('f', 30), square('g', 3, 20)]
        expect(JSON.stringify((await build(files, { maxFill: null })).payload)).toBe(WITNESS.fixedPacks3)
    })
    it('« Imbriquer dans les trous » décoché avec une fiche cochée', async () => {
        const { payload } = await build(OWNER(), { fillHoles: false })
        expect(JSON.stringify(payload)).toBe(WITNESS.tickedNoNest)
    })
    it('fiches cochées sans aucune pièce à trou', async () => {
        const files = [square('a', 1, 60, { ratio: 1 }), fan('f', 5, { ratio: 5 }), square('c', 3, 50)]
        expect(JSON.stringify((await build(files, { maxFill: { exact: true } })).payload)).toBe(WITNESS.tickedNoHole)
    })
    it('planHoleFills ne change pas : une fiche cochée n\'est ni hôte ni pièce de remplissage', () => {
        const it0 = (id, f, extra = {}) => ({ id, file_slug: f.slug, coords: f.parts[0].coordinates, holes: f.parts[0].holes, count: f.count, rotations: f.rotations, ...extra })
        expect(planHoleFills([it0(0, holedSquare('h', 1), { maxFill: true }), it0(1, fan('f', 4))], 2.02)).toBeNull()
        expect(planHoleFills([it0(0, holedSquare('h', 1)), it0(1, fan('f', 4))], 2.02)?.[0]?.hostId).toBe(0)
    })
})
