import { SHEET_PRESETS, displayToMm } from './units.js'
import { csvCell, safeNameCell } from './partPositions.js'

// Money stays in integer cents through ranking, including the loading charge.
// A blank price or stock is unknown. A literal zero is information.
function cents(value) {
    const s = String(value ?? '').trim()
    if (!s) return null
    if (!/^\d{1,9}([.,]\d{1,2})?$/.test(s)) return NaN
    const [whole, fraction = ''] = s.split(/[.,]/)
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

function dimension(value, unit) {
    const s = String(value ?? '').trim()
    if (!/^\d{1,7}([.,]\d{1,6})?$/.test(s)) return NaN
    return displayToMm(Number(s.replace(',', '.')), unit)
}

export function sheetChoices(sheets, unit) {
    const list = []
    const options = [...sheets.filter(s => !s.shapeId), ...SHEET_PRESETS[unit]]
    for (const { width, height } of options) {
        const w = dimension(width, unit)
        const h = dimension(height, unit)
        if (!(w > 0 && h > 0) || list.some(row =>
            dimension(row.width, unit) === w && dimension(row.height, unit) === h)) continue
        list.push({ width: String(width), height: String(height), price: '', stock: '', change: '' })
        if (list.length === 3) break
    }
    return list
}

export function readSheetChoices(rows, unit, loading) {
    const load = cents(loading) ?? 0
    const choices = rows.map(row => {
        const stock = String(row.stock ?? '').trim()
        return {
            width: dimension(row.width, unit),
            height: dimension(row.height, unit),
            price: cents(row.price),
            change: cents(row.change) ?? 0,
            stock: !stock ? null : /^\d{1,9}$/.test(stock) ? Number(stock) : NaN,
        }
    })
    const formats = choices.map(({ width, height }) => ({ width, height }))
    const keys = formats.map(f => JSON.stringify(f))
    const invalid = choices.length < 2 || choices.length > 3
        || choices.some(c => !(c.width > 0 && c.height > 0))
        || new Set(keys).size !== choices.length
    const error = invalid ? 'sheetCompare.invalidSizes'
        : Number.isNaN(load) || choices.some(c => [c.price, c.stock, c.change].some(Number.isNaN))
            ? 'sheetCompare.invalidPrices' : null
    return { error, choices, load, formats }
}

// Never rank a partial layout. For a common basis, if any complete option lacks
// a price, compare purchased sheet area (full sheets consumed, including stock).
export function quoteSheets(input, results) {
    const { choices, load } = input
    if (input.error) return null
    const rows = choices.map((choice, index) => {
        const result = results.find(r => r.index === index)
        const { price, stock, width, height } = choice
        const sheets = result?.sheets
        const complete = result?.complete === true && !result.error
            && Number.isSafeInteger(sheets) && sheets > 0
        const row = { ...choice, index, result, complete }
        if (!complete) return row
        const extra = stock == null ? null : Math.max(0, sheets - stock)
        const handling = load * sheets
        const changes = sheets - 1
        const changeCost = changes * choice.change
        const material = price == null ? null : price * sheets
        const area = width * height * sheets
        const net = result.partsAreaMm2
        // The report rounds net area to the nearest 0.1 mm². Value unused
        // material once over the whole run, before any recovery or resale.
        const wasteArea = Number.isFinite(net) && net > 0 && net <= area + 0.05
            ? Math.max(0, area - net) : null
        const wasteCost = wasteArea == null || material == null
            ? null : Math.round(material * wasteArea / area)
        return {
            ...row, sheets, handling, changes, changeCost, material, extra, area, wasteArea, wasteCost,
            purchase: extra == null || price == null ? null : extra * price,
            total: material == null ? null : material + handling + changeCost,
        }
    })
    const valid = rows.filter(r => r.complete)
    const money = valid.length > 0 && valid.every(r => r.total != null)
    const metric = money ? 'total' : 'area'
    const compareWaste = money && valid.every(r => r.wasteArea != null)
    valid.sort((a, b) => a[metric] - b[metric] || (compareWaste && a.wasteArea - b.wasteArea)
        || a.area - b.area || a.sheets - b.sheets)
    const [best, next] = valid
    // A stopped batch can show individual results, never a global winner.
    const finished = rows.every(row => row.result && row.result.reason !== 'interrupted')
    const differentBudgets = new Set(valid.map(row => row.result.budgetSec)).size > 1
    const ranked = finished && !differentBudgets && valid.length > 1
    const saving = ranked && money ? next.total - best.total : null
    const wasteTieBreak = saving === 0 && compareWaste
        && valid.some(row => row.total === best.total && row.wasteArea > best.wasteArea)
    return {
        load, money, finished, differentBudgets, ranked, saving, wasteTieBreak,
        savingPct: saving != null && next.total > 0 ? 100 * saving / next.total : null,
        rows: [...valid, ...rows.filter(r => !r.complete)].map(row => ({
            ...row, winner: ranked && row.complete && row[metric] === best[metric]
                && (!wasteTieBreak || row.wasteArea === best.wasteArea),
            difference: ranked && money && row.complete ? row.total - best.total : null,
        })),
    }
}

// Report headings and localized text are shared with the printed comparison.
// Quote free text as a single cell, disallow spreadsheet formulas and control chars.
export function sheetQuoteCsv(columns, records) {
    const encode = v => {
        const text = String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim()
        return csvCell(safeNameCell(text))
    }
    const lines = [columns, ...records].map(row => row.map(encode).join(','))
    return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
