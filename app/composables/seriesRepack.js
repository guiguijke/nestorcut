import { ringArea } from '../utils/sheetShape.js'
import { contourPairs } from './contourPairs.js'
import { packMixed } from './mixedSeries.js'
import { repackSheets, REPACK_MAX_PARTS } from './sheetRepack.js'

const EXTRA_SEARCHES = 16

function pack(parts, width, height, gap, sheets, bias) {
    const boxes = repackSheets(parts, width, height, gap, sheets, bias)
    if (boxes) return boxes
    const pairs = contourPairs(parts, gap)
    return pairs.length ? repackSheets(parts, width, height, gap, sheets, bias, pairs) : null
}

// A mask covers just one batch. Keep the original reference on each pose,
// so every repetition can be expanded into independent engine layouts.
function batch(types, counts, copies, width, height, gap, limit, bias) {
    const parts = types.flatMap((part, i) => Array(counts[i]).fill(part))
    const sheets = pack(parts, width, height, gap, limit, bias)
    if (!sheets) return null
    return { copies, sheets: sheets.map(sheet => sheet.map(p => ({ ...p, part: parts[p.index] }))) }
}

function gcd(a, b) {
    while (b) [a, b] = [b, a % b]
    return a
}

// A common divisor gives an exact repeat. Also consider shorter periods
// with an incomplete last batch, e.g. 51 of A and 50 of B.
function patterns(remaining, limit) {
    const size = remaining.reduce((sum, n) => sum + n, 0)
    if (size <= REPACK_MAX_PARTS) return [{ counts: remaining, copies: 1, rest: 0 }]
    const repeats = new Set([remaining.reduce(gcd), ...remaining])
    for (let n = 1; n <= REPACK_MAX_PARTS; n++) repeats.add(Math.floor(size / n))
    const options = []
    for (const copies of repeats) {
        if (copies < 2 || copies > limit) continue
        const counts = remaining.map(n => Math.floor(n / copies))
        const pieces = counts.reduce((sum, n) => sum + n, 0)
        if (pieces && pieces <= REPACK_MAX_PARTS) {
            options.push({ counts, copies, rest: size - pieces * copies })
        }
        // A missing piece need not break the period. Keep copies - 1
        // complete and remove the surplus from the last copy only.
        const full = remaining.map(n => Math.ceil(n / copies))
        const total = full.reduce((sum, n) => sum + n, 0)
        if (total > REPACK_MAX_PARTS || total * copies === size) continue
        const omit = full.map((n, i) => copies * n - remaining[i])
        if (omit.every((n, i) => n <= full[i])) {
            options.push({ counts: full, copies, rest: total * copies - size, omit })
        }
    }
    return options
}

function searches(remaining, areas, capacity, area, limit) {
    const options = []
    for (const { counts, copies, rest, omit } of patterns(remaining, limit)) {
        const unit = counts.reduce((sum, n, i) => sum + n * areas[i], 0)
        const left = area - copies * unit + (omit?.reduce((sum, n, i) => sum + n * areas[i], 0) ?? 0)
        const reserve = Math.max(0, Math.ceil(left / capacity - 1e-9))
        const min = Math.max(1, Math.ceil(unit / capacity - 1e-9))
        const max = Math.floor((limit - reserve) / copies)
        if (max < min) continue
        // Share stock in proportion to surface across groups. Giving the
        // first group all spare stock could accept loose boxes too early.
        const share = Math.min(max, Math.max(min, Math.ceil(limit * unit / area - 1e-9)))
        for (const sheets of new Set([min, share, max])) {
            options.push({ counts, copies, rest, omit, left, sheets, total: copies * sheets + reserve })
        }
    }
    // Prefer exact repeats, then the least stock. With equal yield a
    // shorter period requires fewer combinations of parts to explore.
    return options.sort((a, b) => a.rest - b.rest || a.total - b.total || b.copies - a.copies)
}

function lastCopy(sheets, group, omit) {
    const excess = new Map(group.map((type, i) => [type, omit[i]]))
    return sheets.map(sheet => sheet.filter(({ part }) => {
        const n = excess.get(part)
        if (!n) return true
        excess.set(part, n - 1)
        return false
    })).filter(sheet => sheet.length)
}

// A two-part cell can repeat within a sheet as well as across sheets.
// Only its two members need indices, regardless of the size of the array.
function tilePairs(types, width, height, gap, limit, bias) {
    if (types.length > 2 || !(width > 0 && height > 0)) return null
    const [a, b] = types
    const parts = [a, b ?? a]
    const counts = b ? [a.count, b.count] : [Math.ceil(a.count / 2), Math.floor(a.count / 2)]
    const cells = Math.max(...counts)
    let best
    for (const pair of contourPairs(parts, gap)) {
        const dx = pair.width + gap, dy = pair.height + gap
        const cols = Math.floor((width + gap) / dx)
        const rows = Math.floor((height + gap) / dy)
        const slots = cols * rows
        if (!(slots > 0) || Math.ceil(cells / slots) > limit || slots <= (best?.slots ?? 0)) continue
        best = { pair, dx, dy, cols, rows, slots }
    }
    if (!best) return null
    const { pair, dx, dy, cols, rows, slots } = best
    const series = []
    // At most one mixed and one single-reference tail. Omit a missing
    // member in place so neither the rotations nor the spacings change.
    while (counts[0] || counts[1]) {
        const use = counts.map(n => Math.min(n, slots))
        const copies = Math.min(...counts.map((n, i) => n ? Math.floor(n / use[i]) : Infinity))
        const sheet = []
        for (let i = 0; i < Math.max(...use); i++) {
            const x = (bias === 'left' ? Math.floor(i / rows) : i % cols) * dx
            const y = (bias === 'left' ? i % rows : Math.floor(i / cols)) * dy
            for (const pose of pair.items) {
                if (i < use[pose.index]) {
                    sheet.push({ part: parts[pose.index], x: x + pose.x, y: y + pose.y, rotation: pose.rotation })
                }
            }
        }
        series.push({ copies, sheets: [sheet] })
        counts[0] -= copies * use[0]
        counts[1] -= copies * use[1]
    }
    return { series, count: Math.ceil(cells / slots) }
}

function packGroups(types, width, height, gap, limit, bias) {
    const counts = types.map(p => p.count)
    // Reserve room for the rest of the order before spending stock on a
    // pattern. The area bound guides the search, never certifies a layout.
    const areas = types.map(p => ringArea(p.coords))
    const capacity = width * height
    let area = counts.reduce((sum, n, i) => sum + n * areas[i], 0)
    if (!(capacity > 0) || area > capacity * limit) return null
    const result = []
    // Three attempts per group (area bound, share and stock), plus a fixed budget
    // for alternative periods across the whole order.
    let budget = EXTRA_SEARCHES
    for (let pos = 0; pos < types.length; pos += REPACK_MAX_PARTS) {
        budget += 3
        const group = types.slice(pos, pos + REPACK_MAX_PARTS)
        const groupAreas = areas.slice(pos, pos + group.length)
        let remaining = counts.slice(pos, pos + group.length)
        while (remaining.some(n => n > 0)) {
            let found = false
            const options = searches(remaining, groupAreas, capacity, area, limit)
            for (const { counts: use, copies, sheets, left, omit } of options) {
                if (--budget < 0) return null
                const next = batch(group, use, copies, width, height, gap, sheets, bias)
                if (!next) continue
                if (omit) {
                    const last = lastCopy(next.sheets, group, omit)
                    result.push({ ...next, copies: copies - 1 }, { copies: 1, sheets: last })
                    remaining.fill(0)
                    limit -= (copies - 1) * next.sheets.length + last.length
                } else {
                    result.push(next)
                    remaining = remaining.map((n, i) => n - copies * use[i])
                    limit -= copies * next.sheets.length
                }
                area = left
                found = true
                break
            }
            if (!found) return null
        }
    }
    return result
}

export function packSeries(types, width, height, gap, limit, bias) {
    const counts = types.map(p => p.count)
    const size = counts.reduce((sum, n) => sum + n, 0)
    if (size <= REPACK_MAX_PARTS) {
        const one = batch(types, counts, 1, width, height, gap, limit, bias)
        return one ? [one] : packMixed(types, width, height, gap, limit, bias)
    }
    const previous = repeated(types, width, height, gap, limit, bias, size)
    if (types.length < 2) return previous
    const target = previous ? previous.reduce((n, batch) => n + batch.copies * batch.sheets.length, 0) - 1 : limit
    return packMixed(types, width, height, gap, target, bias) ?? previous
}

function repeated(types, width, height, gap, limit, bias, size) {
    const tiles = tilePairs(types, width, height, gap, limit, bias)
    if (tiles) limit = tiles.count - 1
    if (size > REPACK_MAX_PARTS * limit) return tiles?.series ?? null
    const series = packGroups(types, width, height, gap, limit, bias)
    if (series || types.length <= REPACK_MAX_PARTS) return series ?? tiles?.series ?? null
    // Files sorted by orientation may leave complementary profiles in
    // separate batches. Retry once, taking turns between angle families.
    const byAngle = new Map()
    for (const type of types) {
        const key = type.rotations.join(',')
        if (!byAngle.has(key)) byAngle.set(key, [])
        byAngle.get(key).push(type)
    }
    if (byAngle.size === 1) return null
    const mixed = []
    for (let i = 0; byAngle.size; i++) {
        for (const [key, list] of byAngle) {
            mixed.push(list[i])
            if (i + 1 === list.length) byAngle.delete(key)
        }
    }
    if (mixed.every((part, i) => part === types[i])) return null
    return packGroups(mixed, width, height, gap, limit, bias)
}
