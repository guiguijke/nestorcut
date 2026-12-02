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
import { materialDistance, packHole, planBlockTemplates, planHoleFills } from '../composables/localBridge'
import { centered, circle, fan, fanApexAt, fanRing, file, holedSquare, moved, openHoles, rect, S1000, square } from './helpers/blockShapes'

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
        // Un premier appel peut dépenser tout le budget partagé, sans dépassement.
        const shared = { left: small.spent }
        expect(packHole(hole400, cand(1000), 2, null, { greedy: 'always', work: shared })).toHaveLength(small.n)
        expect(shared.left).toBe(0)
        expect(packHole(hole400, cand(1000), 2, null, { greedy: 'always', work: shared })).toHaveLength(1)
    })

    it('pivots : essaie un rayon admissible de la même classe après un rayon trop grand', () => {
        // Le coin haut gauche raboté raccourcit le rayon du pivot en bas à droite.
        // Les deux rayons restent égaux à 10⁻⁶ mm près dans le tri.
        const clip = 1.8e-7
        const coords = [[0, 0], [1, 0], [1, 1], [clip, 1], [0, 1 - clip], [0, 0]]
        const radius = Math.SQRT2 * 1.0005 - 6e-8
        // Deux encoches opposées excluent la pose au centroïde sans déplacer le centre du trou.
        const hole = circle(0, 0, radius).map(([x, y], i) => i === 8 || i === 40 ? [x / 20, y / 20] : [x, y])
        const work = { left: 2 * coords.length * hole.length }
        const [pose] = packHole(hole, [{ id: 1, coords, rotations: [0], remaining: 1, area: 1 }], 0, null, { pivots: true, work })
        expect(pose).toMatchObject({ fillId: 1, rot: 0 })
        expect(pose.lx).toBeCloseTo(-1.0005, 6)
        expect(pose.ly).toBeCloseTo(0.0005, 6)
    })

    it('pivots : débite les quatre rotations vérifiées même avec une seule pièce en stock', () => {
        const work = { left: 1000 }
        const cost = sq20.length * hole400.length * 4
        expect(packHole(hole400, cand(1), 2, null, { pivots: true, work })).toHaveLength(1)
        expect(work.left).toBe(1000 - cost)
        // Sans budget pour le moulinet, le glouton peut encore essayer une pose.
        work.left = cost - 1
        expect(packHole(hole400, cand(1), 2, null, { pivots: true, work })).toHaveLength(1)
        const poseCost = sq20.length * hole400.length
        expect(work.left).toBe(cost - 1 - poseCost)
        work.left = poseCost - 1
        expect(packHole(hole400, cand(1), 2, null, { pivots: true, work })).toHaveLength(0)
        expect(work.left).toBe(poseCost - 1)
    })

    it('glouton : respecte le budget au premier échec de la grille', () => {
        const impossible = [{ id: 8, coords: centered(800, 800), rotations: [0], remaining: 1, area: 640000 }]
        const cost = impossible[0].coords.length * hole400.length
        const work = { left: cost }
        expect(packHole(hole400, impossible, 2, null, { greedy: 'always', work })).toEqual([])
        expect(work.left).toBe(0)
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

    it('espacement nul : quatre carrés dans un trou carré, sans recouvrement', () => {
        const h = host({ holes: [centered(41, 41)] })
        const f = it0(1, square('f', 5, 20), { maxFill: true })
        const [block] = planBlockTemplates([h, f], 0, none())
        expect(block.fills).toHaveLength(4)
        const squares = block.fills.map(({ lx, ly }) => ({ outer: moved(centered(20, 20), lx, ly), holes: [] }))
        for (let i = 0; i < squares.length; i++) {
            for (const other of squares.slice(i + 1)) expect(materialDistance(squares[i], other)).toBeGreaterThan(0)
        }
    })

    it('espacement nul : laisse ouvert un trou concave traversé par les arêtes de la pièce', () => {
        const notch = [[-10, -10], [10, -10], [10, 10], [1, 10], [1, -8], [-1, -8], [-1, 10], [-10, 10], [-10, -10]]
        const h = host({ holes: [notch], rotations: [0] })
        const f = it0(1, file('f', 5, centered(18, 12)), { maxFill: true, rotations: [0] })
        expect(planBlockTemplates([h, f], 0, none())).toHaveLength(0)
    })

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
    it('canaux fermés à 4 mm : construit le moulinet sans ouvrir le contour au solveur', async () => {
        const { payload } = await build(OWNER(), { space: 4, deps: {} })
        expect(payload.hasHoles).toBe(false)
        expect(payload.engineConfig.raw_holes).toBeUndefined()
        expect(payload.instance.items[0].shape.data).toEqual(payload.parts[0].coords)
        expect(payload.maxFill.blocks).toHaveLength(1)
        expect(rotsOf(payload.maxFill.blocks[0])).toEqual([0, 90, 180, 270])
        // Un placement réalisable sur cette tôle fournit 162 lots.
        expect(payload.maxFill.nUb).toBeGreaterThanOrEqual(162)
        expect(await blocksOf(OWNER(), { space: 4, fillHoles: false, deps: {} })).toEqual([])
        // Même un gabarit fermé doit réellement tenir dans le trou.
        expect(await blocksOf(OWNER(), { space: 35, deps: {} })).toEqual([])
    })

    it('un bloc de 4 poses (0, 90, 180, 270) en moulinet au centre du trou ; 2 items, hôte fermé et sans embouchure', async () => {
        const { payload } = await build(OWNER())
        const blocks = payload.maxFill.blocks
        expect(blocks).toHaveLength(1)
        expect(blocks[0]).toMatchObject({ hostItemId: 0, hostPartId: 0 })
        expect(rotsOf(blocks[0])).toEqual([0, 90, 180, 270])
        // Moulinet autour d'un centre de la pièce posé au centre du trou (l'origine, à la simplification
        // du trou près) : les quatre translations sont les quarts de tour de la première autour de lui.
        const fills = blocks[0].fills
        const mx = fills.reduce((n, f) => n + f.lx, 0) / 4
        const my = fills.reduce((n, f) => n + f.ly, 0) / 4
        expect(Math.hypot(mx, my)).toBeLessThan(0.01)
        const f0 = fills.find((f) => f.rot === 0)
        for (const f of fills) {
            expect(f).toMatchObject({ itemId: 1, partId: 1 })
            const a = (f.rot * Math.PI) / 180
            expect(f.lx - mx).toBeCloseTo(Math.cos(a) * (f0.lx - mx) - Math.sin(a) * (f0.ly - my), 6)
            expect(f.ly - my).toBeCloseTo(Math.sin(a) * (f0.lx - mx) + Math.cos(a) * (f0.ly - my), 6)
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
    it('paquets fixes sans canal : deux hôtes utilisent le stock partagé de cinq pièces, rotations compatibles uniquement', async () => {
        const files = [holedSquare('h', 2), file('f', 5, fanApexAt(234, -75))]
        const options = { space: 4, maxFill: null, deps: {} }
        const { payload } = await build(files, options)
        expect(payload.meta.packs.map(p => p.fills.length)).toEqual([4, 1])
        expect(payload.meta.idMap).toEqual([0])
        expect(payload.instance.items[0].demand).toBe(2)
        const limited = await build([files[0], { ...files[1], rotations: [0] }], options)
        expect(limited.payload.meta).toBeNull()
        expect(limited.payload.instance.items.map(it => it.demand)).toEqual([2, 5])
        const disabled = await build(files, { ...options, fillHoles: false })
        expect(disabled.payload.meta).toBeNull()
    })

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

describe('repère des pièces : le gabarit ne dépend pas de la place du dessin dans son fichier', () => {
    // Demi-largeur de la boîte de l'éventail (39,6 x 28) : sommet en (AX ; 0) = boîte calée sur l'origine.
    const AX = 28 * Math.SQRT1_2
    // Carré 100 x 100 calé sur l'origine, trou rond r 35 en son centre (le fichier du banc navigateur),
    // déplacé de (dx ; dy) ; `n` côtés, sens horaire si `cw`.
    const hostAt = (dx, dy, { n = 120, cw = false, count = 1, extra = { ratio: 1 } } = {}) => {
        const hole = moved(circle(50, 50, 35, n), dx, dy)
        return file('h', count, moved(rect(0, 0, 100, 100), dx, dy), extra, [cw ? [...hole].reverse() : hole])
    }
    const fanFile = (ring, count = 5, extra = { ratio: 5 }) => file('f', count, ring, extra)
    const place = (coords, rot, lx, ly) => {
        const a = (rot * Math.PI) / 180
        const c = Math.cos(a)
        const s = Math.sin(a)
        return coords.map(([x, y]) => [c * x - s * y + lx, s * x + c * y + ly])
    }
    const inside = ([x, y], ring) => {
        let r = false
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i]
            const [xj, yj] = ring[j]
            if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) r = !r
        }
        return r
    }
    /** Gabarit du constructeur ; ses pièces posées dans le repère de l'hôte, depuis les pièces du payload
     * (repère d'origine), comme le dépliage : rotation r autour de l'origine de la pièce, puis (lx ; ly). */
    const templateOf = async (files, opts) => {
        const { payload } = await build(files, opts)
        const blocks = payload.maxFill.blocks ?? []
        const parts = new Map(payload.parts.map((p) => [p.id, p]))
        const b = blocks[0]
        return {
            blocks,
            host: b && parts.get(b.hostPartId),
            polys: b ? b.fills.map((f) => place(parts.get(f.partId).coords, f.rot, f.lx, f.ly)) : [],
        }
    }
    /** Chaque pièce dans un trou, à 2 mm au moins du bord du trou et des autres pièces. */
    const expectNested = ({ host, polys }) => {
        const material = { outer: host.coords, holes: host.holes }
        for (const poly of polys) {
            expect(poly.every((p) => host.holes.some((h) => inside(p, h)))).toBe(true)
            expect(materialDistance(material, { outer: poly, holes: [] })).toBeGreaterThanOrEqual(2)
        }
        for (let i = 0; i < polys.length; i++) {
            for (let j = i + 1; j < polys.length; j++) {
                expect(materialDistance({ outer: polys[i], holes: [] }, { outer: polys[j], holes: [] })).toBeGreaterThanOrEqual(2)
            }
        }
    }
    /** Mêmes pièces posées (à `tol` mm), dans n'importe quel ordre. */
    const expectSameShapes = (a, b, tol = 1e-6) => {
        expect(a).toHaveLength(b.length)
        const same = (p, q) => p.length === q.length && p.every((v, k) => Math.abs(v[0] - q[k][0]) < tol && Math.abs(v[1] - q[k][1]) < tol)
        for (const p of a) expect(b.some((q) => same(p, q))).toBe(true)
    }
    const expectFourFans = async (hostFile, fanCoords) => {
        const t = await templateOf([hostFile, fanFile(fanCoords)])
        expect(t.blocks).toHaveLength(1)
        expect(rotsOf(t.blocks[0])).toEqual([0, 90, 180, 270])
        expectNested(t)
        return t
    }

    const FRAMES = [
        ['sommet en (0 ; 2,83), le repère de l\'annexe', 0, 2.8284],
        ['boîte calée sur l\'origine (sommet en (19,8 ; 0))', AX, 0],
        ['sommet sur l\'origine', 0, 0],
        ['boîte centrée sur l\'origine', 0, -14],
        ['sommet en (0 ; 10)', 0, 10],
        ['sommet en (0 ; -5)', 0, -5],
        ['sommet en (100 ; 100)', 100, 100],
        ['sommet en (19,8 ; 2,83)', AX, 2.8284],
    ]
    for (const [label, x, y] of FRAMES) {
        it(`éventail, ${label} : 4 éventails par trou, les mêmes pièces posées que boîte calée sur l'origine`, async () => {
            const t = await expectFourFans(hostAt(0, 0), fanApexAt(x, y))
            const ref = await templateOf([hostAt(0, 0), fanFile(fanApexAt(AX, 0))])
            expectSameShapes(t.polys, ref.polys)
        })
    }

    it('hôte centré sur l\'origine, éventail sommet sur l\'origine : 4 par trou', async () => {
        await expectFourFans(hostAt(-50, -50), fanApexAt(0, 0))
    })

    it('hôte déplacé de (500 ; 300), éventail boîte calée sur l\'origine : 4 par trou, gabarit déplacé d\'autant', async () => {
        const t = await expectFourFans(hostAt(500, 300), fanApexAt(AX, 0))
        const ref = await templateOf([hostAt(0, 0), fanFile(fanApexAt(AX, 0))])
        // Au millième : la simplification du trou de 120 côtés (à 0,05 mm) ne garde pas les mêmes sommets
        // une fois le carré déplacé (arrondis), son centroïde bouge de quelques dix-millièmes.
        expectSameShapes(t.polys, ref.polys.map((p) => moved(p, 500, 300)), 1e-3)
    })

    for (const n of [64, 120]) {
        for (const cw of [false, true]) {
            it(`trou de ${n} côtés${cw ? ', sens horaire' : ''}, éventail boîte calée sur l'origine : 4 par trou`, async () => {
                await expectFourFans(hostAt(0, 0, { n, cw }), fanApexAt(AX, 0))
            })
        }
    }

    it('carré de 20 coché, centré sur l\'origine ou ailleurs : le même gabarit, 4 carrés au moins', async () => {
        const a = await templateOf([hostAt(0, 0), file('s', 5, centered(20, 20), { ratio: 5 })])
        const b = await templateOf([hostAt(0, 0), file('s', 5, moved(centered(20, 20), 310, -45), { ratio: 5 })])
        expect(a.blocks).toHaveLength(1)
        expect(a.polys.length).toBeGreaterThanOrEqual(4)
        expectNested(a)
        expectSameShapes(b.polys, a.polys)
    })

    it('proportion exacte 1 pour 2, éventail boîte calée sur l\'origine : 2 par trou', async () => {
        const t = await templateOf([hostAt(0, 0), fanFile(fanApexAt(AX, 0), 2, { ratio: 2 })], { maxFill: { exact: true } })
        expect(t.blocks).toHaveLength(1)
        expect(t.polys).toHaveLength(2)
        expectNested(t)
    })

    // Quantités fixes (paquets de `planHoleFills`, hors remplissage maximum) : 20 carrés, 100 éventails.
    const packsPerHost = async (fanCoords) => {
        const { payload } = await build([hostAt(0, 0, { count: 20, extra: {} }), fanFile(fanCoords, 100, {})], { maxFill: null })
        const m = payload.meta
        return m?.packs ? m.packs.map((p) => p.fills.length) : (m?.slots ?? [])
    }
    it('quantités fixes, sommet en (0 ; 2,83) : 4 par trou', async () => {
        expect(await packsPerHost(fanApexAt(0, 2.8284))).toEqual(Array(20).fill(4))
    })
    // Le moulinet des paquets tourne toujours la pièce autour de l'origine de son fichier.
    it('témoin des paquets en quantités fixes, boîte calée sur l\'origine : 3 par trou', async () => {
        expect(await packsPerHost(fanApexAt(AX, 0))).toEqual(Array(20).fill(3))
    })
})
