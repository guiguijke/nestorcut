import { bbox, rotateRing } from './structureClient.js'
import { REPACK_MAX_PARTS } from './sheetRepack.js'
import { ringArea } from '../utils/sheetShape.js'

// Each pair has a flat outer edge on either side. Work along X, swapping
// axes for vertical pairs. Never swap the actual part's handedness.
function profiles(parts, vertical) {
    const left = [], right = []
    parts.forEach(({ coords, rotations }, index) => {
        // Keep the vertex × edge search bounded on detailed drawings.
        if (!Array.isArray(coords) || coords.length < 3 || coords.length > 16) return
        if (!Array.isArray(rotations) || coords.some(p => !Array.isArray(p) ||
            !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return
        const seen = new Set()
        for (const rotation of rotations) {
            const angle = ((rotation % 360) + 360) % 360
            if (!Number.isFinite(angle) || angle % 90 !== 0 || seen.has(angle)) continue
            seen.add(angle)
            const ring = rotateRing(coords, rotation)
            const [x0, y0] = bbox(ring)
            const pts = ring.map(([x, y]) => vertical ? [y - y0, x - x0] : [x - x0, y - y0])
            const [, , width, height] = bbox(pts)
            if (!(width > 0 && height > 0)) continue
            const flat = x => pts.some(([a, b], i) => {
                const [c, d] = pts[(i + 1) % pts.length]
                return a === x && c === x && Math.abs(b - d) === height
            })
            const low = flat(0), high = flat(width)
            if (low === high) continue
            const p = { index, rotation, width, height, pts, area: ringArea(pts) }
            if (low) left.push(p)
            else right.push(p)
        }
    })
    return { left, right }
}

// Rightmost point at y=0 of a segment expanded by a disk of radius gap.
// The maximum is either at a vertex (tested once per edge) or on the
// parallel tangent. A horizontal gap alone would undercut a sloped face.
function reach(x, y, dx, dy, gap) {
    let best = Math.abs(y) <= gap ? x + Math.sqrt(gap * gap - y * y) : -Infinity
    if (dy !== 0) {
        const slope = dx / dy
        const scale = Math.hypot(1, slope)
        const py = gap * slope / scale
        const t = (py - y) / dy
        if (t > 0 && t < 1) best = Math.max(best, x + t * dx + gap / scale)
    }
    return best
}

// First contact while sliding B in from the right. For each pair of edges
// their differences form a parallelogram. Its boundary consists of the
// differences of one vertex and the opposite edge, in both directions.
function offset(a, b, gap) {
    let distance = 0
    for (let i = 0; i < a.length; i++) {
        const [ax, ay] = a[i], [anx, any] = a[(i + 1) % a.length]
        for (let j = 0; j < b.length; j++) {
            const [bx, by] = b[j], [bnx, bny] = b[(j + 1) % b.length]
            const x = ax - bx, y = ay - by
            distance = Math.max(distance,
                reach(x, y, anx - ax, any - ay, gap),
                reach(x, y, bx - bnx, by - bny, gap))
        }
    }
    return distance
}

// Positions are the minima of the rotated boxes relative to the pair.
export function contourPairs(parts, gap) {
    if (!Array.isArray(parts) || parts.length > REPACK_MAX_PARTS || !Number.isFinite(gap) || gap < 0) return []
    const pairs = new Map()
    for (const vertical of [false, true]) {
        const { left, right } = profiles(parts, vertical)
        for (const a of left) for (const b of right) {
            if (a.index === b.index || Math.abs(a.height - b.height) > 1e-6) continue
            const x = offset(a.pts, b.pts, gap)
            if (!(x < a.width)) continue
            const span = Math.max(a.height, b.height)
            const length = Math.max(a.width, x + b.width)
            const width = vertical ? span : length, height = vertical ? length : span
            // Screen out poorly matched profiles before the global search.
            // Allow extra clearance for sloped flanks and corners, then at
            // most a tenth of the recovered area as unused interior space.
            const saved = (a.width + b.width + gap - length) * span
            if (width * height - a.area - b.area > 1.5 * gap * span + 0.1 * saved) continue
            const key = [Math.min(a.index, b.index), Math.max(a.index, b.index), width.toFixed(7), height.toFixed(7)].join(':')
            pairs.set(key, { width, height, items: [
                { index: a.index, rotation: a.rotation, x: 0, y: 0 },
                { index: b.index, rotation: b.rotation, x: vertical ? 0 : x, y: vertical ? x : 0 },
            ] })
        }
    }
    return [...pairs.values()]
}
