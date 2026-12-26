import { contourPairs } from './contourPairs.js'
import { isAxisRect } from './structureClient.js'
import { ringArea } from '../utils/sheetShape.js'

// Bound the search over distinct profiles and their rotated edges. Identical
// inputs can share this work, but retain their own quantities and DXF origins.
const PROFILE_WORK = 120000

function cellsFor(types, width, height, gap) {
    const groups = new Map()
    for (const p of types) {
        const profile = p.coords.length <= 16 && !isAxisRect(p.coords)
        const key = profile ? JSON.stringify([p.coords, p.rotations]) : [p.width, p.height, p.turn].join(',')
        if (!groups.has(key)) groups.set(key, { p, profile, sources: [], remaining: 0, degree: 0 })
        const group = groups.get(key)
        group.sources.push(p)
        group.remaining += p.count
    }

    const profiles = [...groups.values()].filter(g => g.profile)
    const matches = []
    let budget = PROFILE_WORK
    search: for (let i = 0; i < profiles.length; i++) {
        const a = profiles[i]
        for (let j = i; j < profiles.length; j++) {
            const b = profiles[j]
            if (a === b && a.remaining < 2) continue
            budget -= a.p.coords.length * b.p.coords.length * a.p.rotations.length * b.p.rotations.length
            if (budget < 0) break search
            const pairs = contourPairs([a.p, b.p], gap).filter(p => p.width <= width && p.height <= height)
            if (!pairs.length) continue
            const area = ringArea(a.p.coords) + ringArea(b.p.coords)
            matches.push({ a, b, pairs, loss: Math.min(...pairs.map(p => p.width * p.height)) - area })
            a.degree++
            if (a !== b) b.degree++
        }
    }
    // Reserve scarce partners first, then prefer closely fitting outlines.
    matches.sort((x, y) => x.a.degree + x.b.degree - y.a.degree - y.b.degree || x.loss - y.loss)
    const cells = []
    for (const { a, b, pairs } of matches) {
        const count = a === b ? Math.floor(a.remaining / 2) : Math.min(a.remaining, b.remaining)
        if (!count) continue
        a.remaining -= count
        b.remaining -= count
        cells.push({ count, variants: pairs.map(p => ({
            width: p.width, height: p.height,
            poses: p.items.map(({ x, y, rotation, index }) => ({ x, y, rotation, group: index ? b : a })),
        })) })
    }
    // A leftover piece can fill a row even when no further duo is possible.
    for (const group of groups.values()) {
        if (!group.remaining) continue
        const { width, height, turn } = group.p
        const variants = [{ width, height, poses: [{ x: 0, y: 0, group }] }]
        if (turn && width !== height) variants.push({ width: height, height: width, poses: [{ x: 0, y: 0, group, turned: true }] })
        cells.push({ count: group.remaining, variants })
    }
    return cells
}

// A min-heap of rows keeps the distribution of long and short cells balanced
// in O(n log rows). The least occupied row is always at index zero.
function distribute(blocks, rows, span, gap) {
    const lanes = Array.from({ length: rows }, () => ({ used: 0, cells: [] }))
    const heap = lanes.slice()
    for (const block of blocks) {
        for (let k = 0; k < block.count; k++) {
            const row = heap[0]
            if (row.used + block.length > span) return null
            row.cells.push({ at: row.used, poses: block.poses })
            row.used += block.length + gap
            let i = 0
            while (2 * i + 1 < rows) {
                let j = 2 * i + 1
                if (j + 1 < rows && heap[j + 1].used < heap[j].used) j++
                if (heap[j].used >= row.used) break
                heap[i] = heap[j]
                i = j
            }
            heap[i] = row
        }
    }
    return lanes
}

function minRows(blocks, span, gap) {
    const length = blocks.reduce((sum, b) => sum + b.count * (b.length + gap), 0)
    return Math.max(1, Math.ceil(length / (span + gap) - 1e-9))
}

function balance(cells, span, across, gap, limit, long, cross) {
    let depth = 0
    for (const { variants } of cells) {
        depth = Math.max(depth, Math.min(...variants.filter(p => long(p) <= span).map(cross)))
    }
    const perSheet = Math.floor((across + gap) / (depth + gap))
    if (!perSheet) return null
    const blocks = cells.map(({ count, variants }) => {
        const fit = variants.filter(p => cross(p) <= depth).sort((a, b) => long(a) - long(b))[0]
        return { count, length: long(fit), poses: fit.poses }
    }).sort((a, b) => b.length - a.length)
    const min = minRows(blocks, span, gap)
    const count = blocks.reduce((sum, b) => sum + b.count, 0)
    const full = Math.ceil(min / perSheet) * perSheet
    // Similar widths may leave the same unavoidable waste on every row.
    // The total length alone then underestimates the required row count.
    const perRow = Math.floor((span + gap) / (blocks[0].length + gap))
    const regular = Math.ceil(count / perRow)
    for (const rows of new Set([min, Math.min(full, count), Math.min(full + perSheet, count), regular])) {
        if (rows > perSheet * limit || rows > count) continue
        const lanes = distribute(blocks, rows, span, gap)
        if (!lanes) continue
        const sheets = []
        lanes.forEach((lane, i) => {
            if (i % perSheet === 0) sheets.push([])
            sheets.at(-1).push({ at: (i % perSheet) * (depth + gap), poses: lane.cells })
        })
        return sheets
    }
    return null
}

// A uniform pitch can waste the difference between tall and short parts.
// Form rows by exact depth first, then balance those rows across the stock.
function stackRows(cells, span, across, gap, limit, long, cross) {
    const groups = new Map()
    for (const { count, variants } of cells) {
        const fit = variants.find(p => long(p) <= span && cross(p) <= across)
        if (!fit) return null
        const depth = cross(fit)
        if (!groups.has(depth)) groups.set(depth, [])
        groups.get(depth).push({ count, length: long(fit), poses: fit.poses })
    }
    if (groups.size < 2) return null
    const rows = []
    let occupied = 0
    for (const [depth, blocks] of groups) {
        blocks.sort((a, b) => b.length - a.length)
        const n = minRows(blocks, span, gap)
        occupied += n * (depth + gap)
        if (occupied > limit * (across + gap) + 1e-8) return null
        const lanes = distribute(blocks, n, span, gap) ?? distribute(blocks, n + 1, span, gap)
        if (!lanes) return null
        for (const lane of lanes) rows.push({ count: 1, length: depth, poses: lane.cells })
    }
    rows.sort((a, b) => b.length - a.length)
    const n = minRows(rows, across, gap)
    for (let k = n; k <= Math.min(limit, n + 1, rows.length); k++) {
        const sheets = distribute(rows, k, across, gap)
        if (sheets) return sheets.map(s => s.cells)
    }
    return null
}

function unpack({ sheets, vertical }) {
    const layouts = sheets.map(rows => {
        const sheet = []
        for (const { at: offset, poses: cells } of rows) for (const { at, poses } of cells) {
            for (const { x, y, group, turned, rotation } of poses) {
                const part = group.sources.at(-1)
                group.used = (group.used ?? 0) + 1
                if (group.used === part.count) {
                    group.sources.pop()
                    group.used = 0
                }
                sheet.push({ part, turned, rotation, x: x + (vertical ? offset : at), y: y + (vertical ? at : offset) })
            }
        }
        return sheet
    })
    return [{ copies: 1, sheets: layouts }]
}

export function packMixed(types, width, height, gap, limit, bias) {
    if (!types.length || !Number.isSafeInteger(limit) || limit < 1 ||
        !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
        !Number.isFinite(gap) || gap < 0) return null
    const area = types.reduce((sum, p) => sum + ringArea(p.coords) * p.count, 0)
    if (area > width * height * limit) return null
    const cells = cellsFor(types, width, height, gap)
    let best
    for (const pack of [balance, stackRows]) for (const vertical of [bias === 'left', bias !== 'left']) {
        if (area > width * height * limit) break
        const span = vertical ? height : width
        const across = vertical ? width : height
        const long = p => vertical ? p.height : p.width
        const cross = p => vertical ? p.width : p.height
        const sheets = pack(cells, span, across, gap, limit, long, cross)
        if (!sheets) continue
        best = { sheets, vertical }
        limit = sheets.length - 1
    }
    return best ? unpack(best) : null
}
