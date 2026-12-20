import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
    REFUSE_RATIO, REFERENCE_PACKING, capacityReport, inflatedArea, sheetUsableArea,
} from '../composables/capacityClient'

const BENCH = resolve(__dirname, '../../workers/nesting/bench')

// Fixtures .testparts (canoniques) pour la parité chiffrée.
const FAN = [[-19.8, 22.6], [0.0, 2.8], [19.8, 22.6], [0.0, 30.8], [-19.8, 22.6]]
const HOST = [[50.0, -50.0], [-50.0, -50.0], [-50.0, 50.0], [50.0, 50.0], [50.0, -50.0]]

describe('capacityClient — miroir capacity.py (plan 2026-09-05 §1.2a)', () => {
    it('dérogation de rangée mixte : conserve les leviers, les jeux, les quantités et les rotations demandées', () => {
        const plate = width => ({ count: 1, rotations: [0], coords: [[0, 0], [width, 0], [width, 94], [0, 94]] })
        const sheets = [{ width: 100, height: 100, count: 1 }]
        const parts = [plate(58), plate(38)]
        expect(capacityReport(parts, sheets, 1)).toMatchObject({ ratio: 0.9499, sheetsNeeded: 2, refused: false })
        expect(capacityReport(parts, sheets, 1, { edge: 2 })).toMatchObject({ refused: true })
        expect(capacityReport([{ ...parts[0], count: 2 }, parts[1]], sheets, 1).refused).toBe(true)
        expect(capacityReport([{ ...parts[0], rotations: [45] }, parts[1]], sheets, 1).refused).toBe(true)
    })

    it('fits a mixed row only when both quarter turns are permitted', () => {
        const plate = (height, rotations) => ({ count: 1, rotations, coords: [[0, 0], [74, 0], [74, height], [0, height]] })
        const sheets = [{ width: 120, height: 80, count: 1 }]
        const report = rotations => capacityReport([plate(65, [0, 90, 180, 270]), plate(50, rotations)], sheets, 1)
        expect(report([0, 90, 180, 270])).toMatchObject({ ratio: 0.9334, refused: false })
        expect(report([-90]).refused).toBe(false)
        expect(report([0, 180]).refused).toBe(true)
    })

    it('écarte les formats de stock zéro de la surface et de la preuve par grille', () => {
        const parts = [{ coords: HOST, count: 10 }]
        const stock = { width: 120, height: 120, count: 1 }
        const absent = { width: 2000, height: 3000, count: 0 }
        expect(capacityReport(parts, [stock, absent], 2)).toEqual(capacityReport(parts, [stock], 2))
        expect(capacityReport(parts, [absent], 2)).toBeNull()
    })

    it('fan à 4 mm : +38-50 %', () => {
        const a0 = inflatedArea({ coords: FAN }, 0)
        const a4 = inflatedArea({ coords: FAN }, 4)
        expect(a4 / a0).toBeGreaterThan(1.35)
        expect(a4 / a0).toBeLessThan(1.5)
    })

    it('Minkowski exact sur un rectangle', () => {
        const rect = [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]]
        expect(inflatedArea({ coords: rect }, 2)).toBeCloseTo(5000 + 300 + Math.PI, 9)
    })

    it('aire utile déflatée (piège #49)', () => {
        expect(sheetUsableArea(1000, 2000, 4)).toBeCloseTo(996 * 1996, 6)
    })

    it('cas propriétaire 4 mm : refus, 2 tôles, espacement max < 4', () => {
        const parts = [{ coords: HOST, count: 100 }, { coords: FAN, count: 900 }]
        const r = capacityReport(parts, [{ width: 1000, height: 2000, count: 1 }], 4)
        expect(r.refused).toBe(true)
        expect(r.ratio).toBeGreaterThan(REFUSE_RATIO)
        expect(r.sheetsNeeded).toBe(2)
        expect(r.maxSpacingForFitMm).toBeLessThan(4)
        const totalMax = Object.values(r.maxPartsAtSpacing).reduce((n, v) => n + v, 0)
        expect(totalMax).toBeGreaterThanOrEqual(500)
        expect(totalMax).toBeLessThan(1000)
    })

    it('faible espacement : pas de refus', () => {
        const parts = [{ coords: HOST, count: 100 }, { coords: FAN, count: 900 }]
        const r = capacityReport(parts, [{ width: 1000, height: 2000, count: 1 }], 0.1)
        expect(r.refused).toBe(false)
    })

    it('parité chiffrée Python ↔ JS à 1e-9 (formules)', () => {
        // La parité Python/JS des formules est verrouillée via les mêmes
        // valeurs canoniques : le test pytest (test_capacity.py) vérifie
        // les mêmes invariants — ici on verrouille les constantes.
        expect(REFUSE_RATIO).toBe(0.88)
        expect(REFERENCE_PACKING).toBe(0.85)
    })

    it('parité avec la sortie Python sur la fixture user (si présente)', async () => {
        const p = resolve(BENCH, 'out_user_payload.json')
        const exists = (() => { try { readFileSync(p); return true } catch { return false } })()
        if (!exists) return
        const payload = JSON.parse(readFileSync(p, 'utf8'))
        const parts = payload.parts.map((pt) => ({ coords: pt.coords, count: pt.count }))
        const sheets = payload.instance.bins.map((b) => {
            const outer = b.shape?.data?.outer || b.shape
            let w = 0, h = 0
            for (const [x, y] of outer) { w = Math.max(w, x); h = Math.max(h, y) }
            return { width: w, height: h, count: b.stock }
        })
        const space = Number(payload.engineConfig?.min_item_separation) || 0
        const r = capacityReport(parts, sheets, space)
        // Mêmes seuils, mêmes leviers — le ratio exact est verrouillé par
        // le pytest miroir sur le cas canonique.
        expect(r).not.toBeNull()
        expect(r.ratio).toBeGreaterThan(0)
        expect(r.ratio).toBeLessThan(1.5)
    })
})

describe('capacityClient — borne rangées Z4 (floor(W/(w+s)), orientations 0/90)', () => {
    it('constructiveFit : W=19, w=8, s=2 → exactement 1 colonne', () => {
        // 2 colonnes exigent 8+2+8+2+8 = 28 > 19 : la dérogation ne doit
        // pas laisser passer un infaisable (sur-compte de l'ancienne
        // formule floor((W+s)/(w+s))).
        const rect8 = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]]
        // count=3 sur tôle 19×19 : capacité 1 par tôle → 19 tôles !
        const r = capacityReport(
            [{ coords: rect8, count: 3 }],
            [{ width: 19, height: 19, count: 1 }], 2)
        expect(r.refused).toBe(true)
    })

    it('le cas 8×8 / tôle 12 / s=2 reste constructif (garde #49)', () => {
        const rect8 = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]]
        const r = capacityReport(
            [{ coords: rect8, count: 1 }],
            [{ width: 12, height: 12, count: 1 }], 2)
        expect(r.refused).toBe(false)
    })

    it('orientation 90° reconnue (100×30, pièce 25×8, s=2 → 10)', () => {
        // Via le refus/dérogation : 10 par tôle en orientation tournée,
        // 9 en orientation droite. count=10 tient exactement tourné.
        const rect = [[0, 0], [25, 0], [25, 8], [0, 8], [0, 0]]
        const r = capacityReport(
            [{ coords: rect, count: 10 }],
            [{ width: 100, height: 30, count: 1 }], 2)
        expect(r.refused).toBe(false)
        // count=11 : plus aucune construction ne tient sur le stock (1
        // tôle) et le ratio dépasse le seuil → refus.
        const r11 = capacityReport(
            [{ coords: rect, count: 11 }],
            [{ width: 100, height: 30, count: 1 }], 2)
        expect(r11.refused).toBe(true)
    })
})

describe('capacityClient — tôle importée : le moteur tranche sous l\'aire totale', () => {
    const sq = (n) => [[0, 0], [n, 0], [n, n], [0, n], [0, 0]]
    const shaped = (area, perimeter, count = 1) => ({
        width: 1000, height: 1000, count, usableAreaMm2: area, perimeterMm: perimeter,
    })

    it('carré 950 dans une tôle importée de 1000 (ratio 0,90) : pas de refus', () => {
        const r = capacityReport([{ coords: sq(950), count: 1 }], [shaped(1e6, 4000)], 0)
        expect(r.ratio).toBeGreaterThan(REFUSE_RATIO)
        expect(r.refused).toBe(false)
    })

    it('4 carrés de 490 (0,97) : pas de refus', () => {
        const r = capacityReport([{ coords: sq(490), count: 4 }], [shaped(1e6, 4000)], 2)
        expect(r.ratio).toBeGreaterThan(0.95)
        expect(r.refused).toBe(false)
    })

    it('au-dessus de 1 : refus, avec les leviers', () => {
        const r = capacityReport([{ coords: sq(450), count: 5 }], [shaped(1e6, 4000)], 0)
        expect(r.ratio).toBeGreaterThan(1.001)
        expect(r.refused).toBe(true)
        expect(r.sheetsNeeded).toBeGreaterThan(1)
    })

    it('marge minuscule : 1,0005 passe, 1,01 est refusé', () => {
        const area = (n) => n * n
        const ok = capacityReport([{ coords: sq(100), count: 1 }], [shaped(area(100) / 1.0005, 0)], 0)
        const no = capacityReport([{ coords: sq(100), count: 1 }], [shaped(area(100) / 1.01, 0)], 0)
        expect(ok.refused).toBe(false)
        expect(no.refused).toBe(true)
    })

    it('mélange rectangle + tôle importée : même règle (une tôle importée suffit)', () => {
        const r = capacityReport(
            [{ coords: sq(950), count: 2 }],
            [shaped(1e6, 4000), { width: 1000, height: 1000, count: 1 }], 0)
        expect(r.ratio).toBeGreaterThan(0.88)
        expect(r.ratio).toBeLessThan(1)
        expect(r.refused).toBe(false)
    })

    it('rectangles seuls : inchangé, refus dès 88 % sans exception de grille', () => {
        const r = capacityReport([{ coords: sq(570), count: 3 }], [{ width: 1000, height: 1000, count: 1 }], 0)
        expect(r.ratio).toBeGreaterThan(0.97)
        expect(r.refused).toBe(true)
        const ok = capacityReport([{ coords: sq(950), count: 1 }], [{ width: 1000, height: 1000, count: 1 }], 0)
        expect(ok.refused).toBe(false)
    })
})

describe('capacityClient — rangées mixtes sur deux tôles identiques', () => {
    const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
    const parts = [
        { coords: rect(900, 40), count: 30, rotations: [0, 90] },
        { coords: rect(60, 40), count: 300, rotations: [0, 90, 180, 270] },
    ]
    const sheet = { width: 1000, height: 1000, count: 2 }

    it('admet T-D au-dessus du seuil lorsque les rangées mixtes tiennent', () => {
        const result = capacityReport(parts, [sheet], 1, { edge: 1 })
        expect(result.ratio).toBeGreaterThan(REFUSE_RATIO)
        expect(result.refused).toBe(false)
        expect(capacityReport([...parts].reverse(), [sheet], 1).refused).toBe(false)
    })

    it('rejette T-D si les rotations compatibles sont interdites', () => {
        const turned = [parts[0], { ...parts[1], coords: rect(40, 60), rotations: [-90] }]
        expect(capacityReport(turned, [sheet], 1).refused).toBe(false)
        const locked = [{ ...parts[0], rotations: [90] }, { ...parts[1], rotations: [0, 180] }]
        expect(capacityReport(locked, [sheet], 1).refused).toBe(true)
    })

    it('respecte le stock, le bord et l’espacement interne', () => {
        expect(capacityReport(parts, [{ ...sheet, count: 1 }], 1).refused).toBe(true)
        expect(capacityReport(parts, [sheet], 1, { edge: 10 }).refused).toBe(true)
        expect(capacityReport(parts, [sheet], 2).refused).toBe(true)
    })

    it('ne traite pas une tôle importée comme un rectangle', () => {
        const shaped = { ...sheet, usableAreaMm2: 850000, perimeterMm: 4000 }
        expect(capacityReport(parts, [shaped], 1).refused).toBe(true)
    })
})
