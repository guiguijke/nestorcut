import { describe, expect, it } from 'vitest'
import { quoteSheets, readSheetChoices, sheetChoices, sheetQuoteCsv } from '../utils/sheetComparison'

const first = { width: '1000', height: '2000', price: '34', stock: '1' }
const second = { width: '1500', height: '3000', price: '75', stock: '0' }
const results = [2, 1].map((sheets, index) => ({ index, sheets, complete: true, placed: 20 }))
const price = (rows, loading, runs = results) => quoteSheets(readSheetChoices(rows, 'mm', loading), runs)

describe('sheet comparison — quotes in cents', () => {
    // Independently calculated invoices. Columns after the inputs: material used,
    // extra sheets to buy, their cost (already in material), loading, total.
    it.each([
        ['34', '4', '1', 2, 6800, 1, 3400, 800, 7600],
        ['75', '4', '0', 1, 7500, 1, 7500, 400, 7900],
        ['34', '10', '1', 2, 6800, 1, 3400, 2000, 8800],
        ['75', '10', '0', 1, 7500, 1, 7500, 1000, 8500],
        ['0,29', '0.01', '0', 3, 87, 3, 87, 3, 90],
        ['24.99', '1,25', '3', 7, 17493, 4, 9996, 875, 18368],
        ['12,5', '', '10', 5, 6250, 0, 0, 0, 6250],
        ['0', '8.65', '2', 4, 0, 2, 0, 3460, 3460],
        ['128.04', '0.17', '100', 150, 1920600, 50, 640200, 2550, 1923150],
        ['49.99', '10.99', '12', 1000, 4999000, 988, 4939012, 1099000, 6098000],
    ])('%s per sheet + %s loading, stock %s, %i sheets', (unit, load, stock, sheets, material, extra, purchase, handling, total) => {
        const run = price([{ ...first, price: unit, stock }, second], load, [{ ...results[0], sheets }, results[1]])
        expect(run.rows.find(r => r.index === 0)).toMatchObject({ material, extra, purchase, handling, total })
        const other = 7500 + handling / sheets
        expect(run.rows.find(r => r.index === 0).difference).toBe(Math.max(0, total - other))
        expect(run.rows.find(r => r.index === 1).difference).toBe(Math.max(0, other - total))
    })

    it('reverses the recommendation as handling changes and measures savings against second place', () => {
        const low = price([first, second], '4')
        const high = price([first, second], '10')
        expect(low.rows[0]).toMatchObject({ winner: true, index: 0 })
        expect(high.rows[0]).toMatchObject({ winner: true, index: 1 })
        expect(high.saving).toBe(300)
        expect(high.savingPct).toBeCloseTo(3.40909)
    })
    it('charges only transitions after the first sheet, in addition to loading every sheet', () => {
        const report = price([{ ...first, change: '3,01' }, { ...second, change: '40' }], '4')
        expect(report.rows[0]).toMatchObject({ index: 1, total: 7900, changes: 0, changeCost: 0, handling: 400 })
        expect(report.rows[1]).toMatchObject({
            index: 0, changes: 1, changeCost: 301, total: 7901, handling: 800, purchase: 3400,
        })
        expect(report.saving).toBe(1)
        const many = price([{ ...first, change: '0.29', stock: '1000' }, second], '',
            [{ ...results[0], sheets: 1000 }, results[1]])
        expect(many.rows[1]).toMatchObject({ changes: 999, changeCost: 28971, purchase: 0, total: 3428971 })
    })
    it('values waste from measured net area once at the material price, without charging it again', () => {
        const runs = results.map(row => ({ ...row, density: 50, partsAreaMm2: 2001000 }))
        const report = price([{ ...first, change: '0' }, second], '4', runs)
        expect(report.rows[0]).toMatchObject({
            wasteArea: 1999000, wasteCost: 3398, changeCost: 0, material: 6800, total: 7600,
        })
        expect(report.rows[1]).toMatchObject({ wasteArea: 2499000, wasteCost: 4165, total: 7900 })
        const missing = price([{ ...first, price: '' }, second], '4', runs)
        expect(missing.rows[0]).toMatchObject({ wasteArea: 1999000, wasteCost: null, total: null })
    })
    it('uses the smallest measured waste to break an equal minimum cost, even if it takes more sheets', () => {
        const runs = results.map(row => ({ ...row, partsAreaMm2: 3000000 }))
        const report = price([{ ...first, change: '3' }, second], '4', runs)
        expect(report.wasteTieBreak).toBe(true)
        expect(report.rows.map(r => [r.winner, r.total, r.wasteArea])).toEqual([
            [true, 7900, 1000000], [false, 7900, 1500000],
        ])
    })
    it.each([undefined, null, NaN, 0, -1, 5000000])('does not infer cost from rounded density for unknown net area %s', partsAreaMm2 => {
        const report = price([first, second], '0', [{ ...results[0], density: 50, partsAreaMm2 }, results[1]])
        expect(report.rows[0]).toMatchObject({ wasteArea: null, wasteCost: null })
    })
    it('shows equal minima and avoids division by zero', () => {
        const report = price([first, second].map(r => ({ ...r, price: '0' })), '')
        expect(report.rows.every(r => r.winner)).toBe(true)
        expect(report.saving).toBe(0)
        expect(report.savingPct).toBeNull()
    })
    it('uses full sheet area when a price is missing, never invents stock', () => {
        const report = price([{ ...first, price: '', stock: '' }, second], '20')
        expect(report.rows[0]).toMatchObject({ index: 0, area: 4000000, total: null, extra: null, purchase: null })
        expect(report.money).toBe(false)
        expect(report.saving).toBeNull()
        expect(report.rows.every(row => row.difference == null)).toBe(true)
    })
    it('compares each complete quote to the cheapest including ties and the third format', () => {
        const fields = [first, { ...second, price: '68.01' }, { width: 10, height: 20, price: '68' }]
        const report = price(fields, '0', [...results, { index: 2, complete: true, sheets: 1 }])
        expect(report.rows.map(r => [r.index, r.difference, r.winner])).toEqual([[2, 0, true], [0, 0, true], [1, 1, false]])
    })
    it('withholds the recommendation if the last job is interrupted or budgets differ', () => {
        const fields = [first, second, { width: 10, height: 20, price: '1' }]
        const runs = results.map(row => ({ ...row, budgetSec: 13 }))
        for (const third of [
            { reason: 'interrupted' }, { error: 'quota', reason: 'interrupted' },
            { sheets: 1, complete: true, budgetSec: 2 },
        ]) {
            const report = price(fields, '10', [...runs, { ...third, index: 2 }])
            expect(report.ranked).toBe(false)
            expect(report.saving).toBeNull()
            expect(report.rows.every(row => !row.winner && row.difference == null)).toBe(true)
        }
    })
    it('keeps only complete options in the ranking, even when the excluded one has no price', () => {
        const fields = [first, second, { width: 10, height: 20 }]
        const report = price(fields, '10', [...results, { index: 2, sheets: 1, complete: false }])
        expect(report.rows.map(r => r.winner)).toEqual([true, false, false])
        expect(report.money).toBe(true)
        expect(report.rows[2].total).toBeUndefined()
    })
    it('never promotes a single complete result, failed or stopped comparisons', () => {
        for (const failed of [{ error: 'failed' }, { sheets: 0 }, { complete: false }]) {
            const report = price([first, second], '4', [results[0], { ...results[1], ...failed }])
            expect(report.ranked).toBe(false)
            expect(report.rows.some(r => r.winner)).toBe(false)
        }
        const stopped = price([first, second, { width: 10, height: 20 }], '10')
        expect(stopped).toMatchObject({ finished: false, ranked: false, saving: null })
    })
})

describe('sheet comparison — form and CSV', () => {
    it('seeds unique sizes without reusing finite stock or outline bounds', () => {
        const rows = sheetChoices([first, first, { ...second, width: 1350, shapeId: 'shape' }], 'mm')
        expect(rows.map(r => r.width)).toEqual(['1000', '1250', '1500'])
        expect(rows.every(r => r.stock === '' && r.price === '')).toBe(true)
        expect(first.stock).toBe('1')
    })
    it('converts only dimensions from inches; the request never carries costs', () => {
        const input = readSheetChoices([{ ...first, width: '48', height: '96,5', change: '3,50' }, second], 'inch', '5')
        expect(Object.keys(input.formats[0])).toEqual(['width', 'height'])
        expect(input.formats[0].width).toBeCloseTo(1219.2)
        expect(input.formats[0].height).toBeCloseTo(2451.1)
    })
    it('rejects invalid numbers, equivalent sizes and fractions of a cent', () => {
        for (const patch of [
            { stock: '1.1' }, { price: '-1' }, { price: '0.005' }, { width: '0' },
            { change: '-1' }, { change: '1.009' }, { change: '1e2' },
            { height: '1e9' }, { width: '1500,0', height: '3000.0' },
        ]) expect(price([{ ...first, ...patch }, second], '0')).toBeNull()
        expect(price([first, second], '1,234')).toBeNull()
    })
    it('protects spreadsheet cells, quoting multiline labels and keeping unknown fields blank', () => {
        const data = sheetQuoteCsv(['Alloy', '€'], [
            [' =1+1', '12.30'], ['\t@SUM(B1)', null], ['Steel, "A"\n4 mm', '0.00'],
        ])
        expect(data).toBe('\uFEFFAlloy,€\r\n\'=1+1,12.30\r\n\'@SUM(B1),\r\n"Steel, ""A"" 4 mm",0.00\r\n')
    })
})
