import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { BENCHMARKS } from '../../data/benchmarks'
import { DICTS, LOCALES } from '../utils/i18n'

const { cases, meta, robustness, honesty } = BENCHMARKS

// Le tableau indique soit une quantité par format, soit plusieurs formats additionnés.
function stock(sheets) {
    return sheets.split('+').map((entry) => {
        const dimensions = entry.split('×').map(Number)
        expect([2, 3]).toContain(dimensions.length)
        expect(dimensions.every(n => Number.isInteger(n) && n > 0)).toBe(true)
        const [height, width, count = 1] = dimensions.reverse()
        return { count, area: width * height * count }
    })
}

describe('/benchmarks', () => {
    it('identifie le moteur testé et la date de mesure', () => {
        const digest = path => createHash('sha256').update(readFileSync(new URL(path, import.meta.url))).digest('hex')
        expect(meta.engineSha256).toBe(digest('../../public/engine/nest_wasm_bg.wasm'))
        expect(meta.geometrySha256).toBe(digest('../../public/geometry/nest_geometry_bg.wasm'))
        expect(meta.version).toBe(meta.engineSha256.slice(0, 12))
        expect(meta.browser).toMatch(/^Chromium \d+/)
        expect(meta.cpu).toMatch(/\S/)
        expect(meta.runDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(new Date(meta.runDate).toISOString().slice(0, 10)).toBe(meta.runDate)
    })

    it('publie chaque cas annoncé une seule fois', () => {
        expect(cases.map(c => c.id).sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K'])
    })

    it.each(cases)('T-$id présente un bilan physique cohérent', (c) => {
        const available = stock(c.sheets).reduce((sum, sheet) => sum + sheet.count, 0)
        expect(Number.isInteger(c.requested)).toBe(true)
        expect(c.requested).toBeGreaterThan(0)
        expect(Number.isFinite(c.spaceMm)).toBe(true)
        expect(c.spaceMm).toBeGreaterThanOrEqual(0)
        expect(c.seconds).toBeGreaterThan(0)
        expect(Number.isFinite(c.seconds)).toBe(true)
        if (c.id === 'J') {
            // Un refus avant calcul ne produit aucune mesure de placement.
            expect(c.seconds).toBeLessThan(1)
            expect(c).toMatchObject({
                verdict: 'refused', requested: 1000, placed: 0, spaceMm: 4,
                layouts: null, densityPct: null, smallestGapMm: null,
            })
            return
        }
        expect(Number.isInteger(c.placed)).toBe(true)
        expect(c.placed).toBeGreaterThan(0)
        expect(c.placed).toBeLessThanOrEqual(c.requested)
        expect(c.verdict).toBe(c.placed === c.requested ? 'ok' : 'partial')
        expect(Number.isInteger(c.layouts)).toBe(true)
        expect(c.layouts).toBeGreaterThan(0)
        expect(c.layouts).toBeLessThanOrEqual(available)
        expect(c.layouts).toBeLessThanOrEqual(c.placed)
        expect(c.densityPct).toBeGreaterThan(0)
        expect(c.densityPct).toBeLessThanOrEqual(100)
        expect(Number.isFinite(c.smallestGapMm)).toBe(true)
        expect(c.smallestGapMm).toBeGreaterThanOrEqual(c.spaceMm)
    })

    // Pour ces rectangles, la densité se déduit des cotes et du stock utilisés.
    it.each([
        ['D', 330, 30 * 900 * 40 + 300 * 60 * 40],
        ['F', 90, 90 * 200 * 150],
    ])('T-%s place tous les rectangles sur deux tôles avec 1 mm de jeu', (id, count, partsArea) => {
        const c = cases.find(row => row.id === id)
        expect(c).toMatchObject({ verdict: 'ok', requested: count, placed: count, layouts: 2, spaceMm: 1 })
        expect(c.smallestGapMm).toBeGreaterThanOrEqual(1)
        const sheetsArea = stock(c.sheets).reduce((sum, sheet) => sum + sheet.area, 0)
        expect(c.densityPct).toBeCloseTo(100 * partsArea / sheetsArea, 1)
    })

    it.each(LOCALES)('décrit les mesures et les verdicts en %s sans repli de langue', (locale) => {
        for (const field of [meta.elapsedLabel, meta.machine, meta.method, robustness, honesty, ...cases.map(c => c.geometry)]) {
            expect(field[locale]).toMatch(/\S/)
        }
        const dict = DICTS[locale]
        for (const key of ['dockerImages', 'deployedImage', 'verified', 'refusedBeforeCompute', 'honestRefusal', 'note']) {
            expect(dict[`bench.${key}`]).toMatch(/\S/)
        }
        expect(dict['bench.dockerImages']).not.toBe(dict['bench.deployedImage'])
        expect(dict['bench.partial.one']).toContain('{n}')
        expect(dict['bench.partial.other']).toContain('{n}')
    })
})
