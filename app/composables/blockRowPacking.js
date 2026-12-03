import { bbox, isAxisRect, ringDistBelow, rotateRing } from './structureClient.js'

// Leave a hundredth beyond the engine's own curve allowance so reconstructing
// a curve or serialising a translation at contact does not consume that margin.
const GUARD_MM = 0.01
const MAX_RING_VERTICES = 256
const MAX_PIECES = 10000

function orientations(ring, rotations) {
    return [...new Set(rotations.map(r => (r % 360 + 360) % 360))]
        .filter(r => r % 90 === 0)
        .map(rotation => {
            const rotated = rotateRing(ring, rotation)
            const [x0, y0, x1, y1] = bbox(rotated)
            return {
                rotation, x0, y0, w: x1 - x0, h: y1 - y0,
                ring: rotated.map(([x, y]) => [x - x0, y - y0]),
            }
        })
}

function pose(shape, x, y) {
    return { rotation: shape.rotation, translation: [x - shape.x0, y - shape.y0] }
}

function lineCount(length, size, pitch) {
    return Math.max(0, 1 + Math.floor((length - size) / pitch))
}

// A row repeats every bbox length + gap. Only the two nearest copies in the
// next row can violate spacing. Two rows away, the transverse pitch alone
// guarantees clearance. Both parities matter when alternate rows are flipped.
// The polygons are congruent, so one cannot lie strictly inside the other.
function rowsClear(a, b, vertical, shift, along, across, gap) {
    for (const [first, second, phase] of [[a, b, shift], [b, a, -shift]]) {
        for (const delta of [phase, phase >= 0 ? phase - along : phase + along]) {
            const dx = vertical ? across : delta
            const dy = vertical ? delta : across
            const other = second.ring.map(([x, y]) => [x + dx, y + dy])
            if (ringDistBelow(first.ring, other, gap)) return false
        }
    }
    return true
}

// Fit staggered or opposed rows into a strip. Evaluate the capacity before
// building placements. Binary search only keeps lane counts whose contour
// distances we actually checked, including for nonconvex pieces.
function stripPattern(zone, vertical, shapes, gap, shouldStop) {
    const [x, y, w, h] = zone
    const length = vertical ? h : w
    const depth = vertical ? w : h
    let best = null
    for (const a of shapes) {
        const size = vertical ? a.h : a.w
        const thickness = vertical ? a.w : a.h
        const along = size + gap
        const acrossBox = thickness + gap
        const straight = lineCount(depth, thickness, acrossBox)
        const perLine = lineCount(length, size, along)
        if (!perLine || !straight) continue
        const opposite = shapes.find(b => b.rotation === (a.rotation + 180) % 360)
        for (const b of opposite ? [a, opposite] : [a]) {
            for (const fraction of [0, 0.5, 1 / 3]) {
                if (shouldStop()) return best
                const shift = along * fraction
                const oddCount = lineCount(length - shift, size, along)
                // Narrower pitches would also need checks two or more rows away.
                let low = straight
                let high = Math.min(MAX_PIECES, lineCount(depth, thickness, acrossBox / 2))
                let across = acrossBox
                while (low < high) {
                    const lanes = Math.ceil((low + high) / 2)
                    const pitch = (depth - thickness) / (lanes - 1)
                    if (rowsClear(a, b, vertical, shift, along, pitch, gap)) {
                        low = lanes
                        across = pitch
                    } else high = lanes - 1
                }
                const count = Math.ceil(low / 2) * perLine + Math.floor(low / 2) * oddCount
                if (count > (best?.count || 0)) {
                    best = { x, y, count, a, b, vertical, shift, along, across, lanes: low, perLine, oddCount }
                }
            }
        }
    }
    return best
}

function appendStrip(out, pattern, limit) {
    if (!pattern) return
    const { a, b, x, y, vertical, shift, along, across, lanes, perLine, oddCount } = pattern
    for (let lane = 0; lane < lanes && out.length < limit; lane++) {
        const odd = lane % 2 !== 0
        const n = odd ? oddCount : perLine
        for (let i = 0; i < n && out.length < limit; i++) {
            const u = (odd ? shift : 0) + i * along
            const v = lane * across
            out.push(pose(odd ? b : a, x + (vertical ? v : u), y + (vertical ? u : v)))
        }
    }
}

// Extent of the prefix that appendStrip will emit: along the strip only the
// first even and first odd row matter; across it only the last occupied row.
function prefixExtent(pattern, n) {
    const { x, y, a, vertical, perLine, oddCount, along, across, shift } = pattern
    const pair = perLine + oddCount
    const last = 2 * Math.floor((n - 1) / pair) + Number((n - 1) % pair >= perLine)
    const evenEnd = (Math.min(n, perLine) - 1) * along
    const odd = Math.min(oddCount, n - perLine)
    const u = Math.max(evenEnd, odd > 0 ? shift + (odd - 1) * along : 0)
    const v = last * across
    return [x + a.w + (vertical ? v : u), y + a.h + (vertical ? u : v)]
}

export function directionClearance(bias, width, height, rightGap, topGap) {
    if (bias === 'left') return rightGap / width
    if (bias === 'bottom') return topGap / height
    return Math.min(rightGap / width, topGap / height)
}

function freeBands(width, height, host, nx, counts, patterns, gap, bias) {
    let right = Math.min(nx, counts.hosts) * (host.w + gap)
    let top = Math.ceil(counts.hosts / nx) * (host.h + gap)
    let left = counts.fillers
    for (const p of patterns) {
        const n = Math.min(left, p?.count || 0)
        if (!n) continue
        const [x, y] = prefixExtent(p, n)
        right = Math.max(right, x)
        top = Math.max(top, y)
        left -= n
    }
    return {
        remnant: Math.max(gap * height, gap * width, (width - right) * height, (height - top) * width),
        clearance: directionClearance(bias, width, height, width - right, height - top),
    }
}

function stockStrips(w, h, nx, ny, host, gap, fullRight) {
    const x = gap + nx * (host.w + gap)
    const y = gap + ny * (host.h + gap)
    // Reserve a gap at the junction too: poses from different strips need no
    // pairwise tests there, even when both strips reach their last corner.
    const right = [x, gap, w - gap - x, (fullRight ? h : y) - 2 * gap]
    const top = [gap, y, (fullRight ? x : w) - 2 * gap, h - gap - y]
    return { right, top }
}

function countCandidate(hostCapacity, freeCapacity, options) {
    const { maxPieces, hostRatio, fillRatio, fillsPerHost, exact, hostMaterialArea, fillMaterialArea } = options
    const hostCost = 1 + fillsPerHost
    let high = Math.min(Math.floor(hostCapacity / hostRatio), Math.floor(maxPieces / (hostRatio + fillRatio)))
    if (exact) {
        const outside = fillRatio - hostRatio * fillsPerHost
        if (outside < 0) return null
        if (outside) high = Math.min(high, Math.floor(freeCapacity / outside))
        return high > 0 ? { lots: high, hosts: high * hostRatio, fillers: high * outside } : null
    }

    // Spare hosts also deliver their templates. For a target lot count the
    // feasible host counts are the intersection of two integer intervals.
    const minHosts = lots => {
        const missing = Math.max(0, lots * fillRatio - freeCapacity)
        const forHoles = missing ? (fillsPerHost ? Math.ceil(missing / fillsPerHost) : Infinity) : 0
        return Math.max(lots * hostRatio, forHoles)
    }
    const maxHosts = lots => Math.min(hostCapacity, Math.floor(maxPieces / hostCost), maxPieces - lots * fillRatio)
    let low = 0
    while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        if (minHosts(mid) <= maxHosts(mid)) low = mid
        else high = mid - 1
    }
    if (!low) return null
    let hosts = maxHosts(low)
    // Once the piece ceiling displaces free fillers, replacing a filler by a
    // smaller host loses material. The optimum is at one of the two integers
    // around that break in the material-vs-host-count curve.
    if (hostMaterialArea > 0 && hostMaterialArea < fillMaterialArea) {
        const clamp = n => Math.max(minHosts(low), Math.min(hosts, n))
        const k = clamp(Math.floor((maxPieces - freeCapacity) / hostCost))
        const j = clamp(k + 1)
        const area = n => n * hostMaterialArea + Math.min(n * fillsPerHost + freeCapacity, maxPieces - n) * fillMaterialArea
        hosts = area(k) >= area(j) ? k : j
    }
    return { lots: low, hosts, fillers: Math.min(freeCapacity, maxPieces - hosts * hostCost) }
}

function validRing(ring) {
    return Array.isArray(ring) && ring.length >= 3 && ring.length <= MAX_RING_VERTICES
        && ring.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
}

/** Repeated rectangular hosts in stock coordinates. Translations act on each
 * original (possibly off-origin) ring. The caller expands the host template.
 * A null result leaves the general-purpose solver in charge. */
export function packBlockRows(options) {
    const { width, height, spacing, minimumBorder = 0, hostRing, fillRing, hostRotations, fillRotations,
        hostRatio, fillRatio, fillsPerHost, maxPieces, hostMaterialArea, fillMaterialArea, bias, shouldStop = () => false } = options
    if (![width, height].every(n => Number.isFinite(n) && n > 0) || !Number.isFinite(spacing) || spacing < 0
        || ![hostRatio, fillRatio, maxPieces].every(n => Number.isSafeInteger(n) && n > 0)
        || maxPieces > MAX_PIECES || !Number.isSafeInteger(fillsPerHost) || fillsPerHost < 0
        || !validRing(hostRing) || !validRing(fillRing) || !isAxisRect(hostRing)
        || !Array.isArray(hostRotations) || !Array.isArray(fillRotations)) return null
    const hosts = orientations(hostRing, hostRotations)
    const shapes = orientations(fillRing, fillRotations)
    if (!hosts.length || !shapes.length || shapes.some(s => s.w <= 0 || s.h <= 0)) return null
    const gap = spacing + GUARD_MM
    const haveAreas = [hostMaterialArea, fillMaterialArea].every(n => Number.isFinite(n) && n > 0)
    let best = null
    const seen = new Set()
    const strips = new Map()
    for (const host of hosts) {
        const key = [host.w, host.h].join(',')
        if (seen.has(key)) continue
        seen.add(key)
        const cols = lineCount(width - 2 * gap, host.w, host.w + gap)
        const rows = lineCount(height - 2 * gap, host.h, host.h + gap)
        for (const [nx, ny] of [[cols, rows], [cols - 1, rows], [cols, rows - 1]]) {
            if (nx < 1 || ny < 1 || Math.floor(nx * ny / hostRatio) < (best?.lots || 1)) continue
            for (const fullRight of bias === 'bottom' ? [false, true] : [true, false]) {
                if (shouldStop()) return null
                const zones = stockStrips(width, height, nx, ny, host, gap, fullRight)
                const patterns = [zones.right, zones.top].map((zone, i) => {
                    const zoneKey = [i, ...zone].join(',')
                    if (!strips.has(zoneKey)) strips.set(zoneKey, stripPattern(zone, i === 0, shapes, gap, shouldStop))
                    return strips.get(zoneKey)
                })
                const capacity = patterns.reduce((n, p) => n + (p?.count || 0), 0)
                const counts = countCandidate(nx * ny, capacity, options)
                if (!counts) continue
                const material = haveAreas
                    ? counts.hosts * hostMaterialArea + (counts.hosts * fillsPerHost + counts.fillers) * fillMaterialArea
                    : counts.hosts * (maxPieces + 1) + counts.fillers
                // Only occupied cells constrain the shape of the block. The two
                // filler strips stay outside the original nx × ny reservation.
                const minCols = Math.ceil(counts.hosts / ny)
                const maxCols = Math.min(nx, counts.hosts)
                const target = Math.sqrt(counts.hosts * (host.h + gap) * width / ((host.w + gap) * height))
                const candidateCols = new Set([minCols, maxCols])
                if (bias === 'balanced') {
                    for (const n of [Math.floor(target), Math.ceil(target)]) {
                        candidateCols.add(Math.max(minCols, Math.min(n, maxCols)))
                    }
                }
                for (const columns of candidateCols) for (const order of [patterns, [patterns[1], patterns[0]]]) {
                    const { remnant, clearance } = freeBands(width, height, host, columns, counts, order, gap, bias)
                    if (!best || counts.lots > best.lots || counts.lots === best.lots && (
                        material > best.material || material === best.material && (
                            clearance > best.clearance || clearance === best.clearance && remnant > best.remnant))) {
                        best = { ...counts, material, remnant, clearance, host, nx: columns, patterns: order }
                    }
                }
            }
        }
    }
    if (!best || shouldStop()) return null
    const hostPoses = []
    const fillers = []
    const { host, nx } = best
    for (let i = 0; i < best.hosts; i++) {
        hostPoses.push(pose(host, gap + (i % nx) * (host.w + gap), gap + Math.floor(i / nx) * (host.h + gap)))
    }
    for (const pattern of best.patterns) appendStrip(fillers, pattern, best.fillers)
    // Each axis-aligned host contains a concentric square of this side. Two
    // centers in the same partition cell (strictly smaller than this square
    // in both axes) would have overlapping outer rectangles. Exact axis edges
    // are required here, since isAxisRect itself accepts micrometre rounding.
    let lotUpperBound
    const border = Math.max(0, Math.min(spacing, minimumBorder))
    const isStrictRect = hostRing.every(([x, y], i) => {
        const [u, v] = hostRing[(i + 1) % hostRing.length]
        return x === u || y === v
    })
    if (isStrictRect && hostRotations.every(r => r % 90 === 0)) {
        const side = Math.min(host.w, host.h)
        const cells = n => {
            const ratio = (n - 2 * border) / side
            // Round outward at an integer boundary in the proof, never downward.
            return Math.max(0, Math.floor(ratio + 8 * Number.EPSILON * Math.max(1, ratio)))
        }
        lotUpperBound = Math.floor(cells(width) * cells(height) / hostRatio)
    }
    return { hosts: hostPoses, fillers, lotUpperBound, remnant: best.remnant, clearance: best.clearance }
}
