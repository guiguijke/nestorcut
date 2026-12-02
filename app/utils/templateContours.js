// Each cut is at most this far from its chord. A certified chord is in the
// 0.016 mm neighbourhood of the imported boundary. Include both pieces.
const SAGITTA = 0.01
const CONTOUR_DISTANCE = 0.016
export const TEMPLATE_EXTRA_SPACE_MM = 2 * (SAGITTA + CONTOUR_DISTANCE) + 0.001

const CERTIFIED = 'certified'
const DISTANT = 'distant'
const UNCERTAIN = 'uncertain'
const TAU = 2 * Math.PI

const usable = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])
    && Math.max(Math.abs(p[0]), Math.abs(p[1])) <= 1e8

/** Certify every selected DXF cut against the imported part's outer and inner
 * rings. A POINT carries no cut. A distant witness must be farther away
 * than the full declared allowance, including chord error at the witness.
 * The work limit counts point/segment checks, including bbox rejections. */
export function certifyTemplateContours(part, entities, maxWork = 500_000) {
    if (!part?.handles?.length || !entities || !Number.isSafeInteger(maxWork) || maxWork <= 0) return UNCERTAIN
    let remaining = maxWork
    const edges = []
    for (const ring of [part.coordinates, ...(part.holes || [])]) {
        if (!Array.isArray(ring) || ring.length < 3 || ring.length > remaining) return UNCERTAIN
        remaining -= ring.length
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i], b = ring[(i + 1) % ring.length]
            if (!usable(a) || !usable(b)) return UNCERTAIN
            const dx = b[0] - a[0], dy = b[1] - a[1]
            if (dx || dy) edges.push({ x: a[0], y: a[1], dx, dy, len2: dx * dx + dy * dy,
                minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]),
                minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]) })
        }
    }
    if (!edges.length) return UNCERTAIN

    function inspect(p, chordError) {
        if (!usable(p) || remaining < edges.length) return null
        remaining -= edges.length
        const [x, y] = p
        const far = SAGITTA + CONTOUR_DISTANCE + chordError + 1e-7
        const close = []
        let distant = true
        for (let i = 0; i < edges.length; i++) {
            const e = edges[i]
            if (x + far < e.minX || x - far > e.maxX || y + far < e.minY || y - far > e.maxY) continue
            const t = Math.max(0, Math.min(1, ((x - e.x) * e.dx + (y - e.y) * e.dy) / e.len2))
            const d = Math.hypot((x - e.x) - t * e.dx, (y - e.y) - t * e.dy)
            if (d <= far) distant = false
            if (d <= CONTOUR_DISTANCE - 1e-7) close.push(i)
        }
        return { close, distant }
    }

    function cover(a, b, left, right, chordError, depth = 0) {
        if (left?.distant || right?.distant) return DISTANT
        if (!left || !right) return UNCERTAIN
        // A segment thickened by a disk is convex: two near endpoints prove
        // coverage of the whole intervening chord by that SAME segment.
        let i = 0, j = 0
        while (i < left.close.length && j < right.close.length) {
            if (left.close[i] === right.close[j]) return CERTIFIED
            if (left.close[i] < right.close[j]) i++
            else j++
        }
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        const middle = inspect(mid, chordError)
        if (middle?.distant) return DISTANT
        if (!middle || !left.close.length || !right.close.length || !middle.close.length || depth === 16) return UNCERTAIN
        const first = cover(a, mid, left, middle, chordError, depth + 1)
        if (first === DISTANT) return DISTANT
        const second = cover(mid, b, middle, right, chordError, depth + 1)
        if (second === DISTANT) return DISTANT
        return first === CERTIFIED && second === CERTIFIED ? CERTIFIED : UNCERTAIN
    }

    function line(a, b) {
        return cover(a, b, inspect(a, 0), inspect(b, 0), 0)
    }

    let allCertified = true
    let cuts = 0
    for (const handle of part.handles) {
        if (--remaining < 0) return UNCERTAIN
        const selected = entities.get(String(handle).toUpperCase())
        if (selected?.length !== 1 || selected[0].bad) { allCertified = false; continue }
        const e = selected[0]
        if (e.type === 'POINT') continue
        cuts++
        if (e.type === 'LINE') {
            const status = line(e.pts.slice(0, 2), e.pts.slice(2))
            if (status === DISTANT) return DISTANT
            allCertified &&= status === CERTIFIED
        } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
            const n = e.verts.length
            if (n < 2 || n > remaining) return UNCERTAIN
            remaining -= n
            for (let i = 0; i < (e.closed ? n : n - 1); i++) {
                if (e.verts[i][2] !== 0) { allCertified = false; continue }
                const status = line(e.verts[i], e.verts[(i + 1) % n])
                if (status === DISTANT) return DISTANT
                allCertified &&= status === CERTIFIED
            }
        } else if (e.type === 'ARC' || e.type === 'CIRCLE') {
            const start = e.type === 'ARC' ? e.a0 * Math.PI / 180 : 0
            const span = e.type === 'ARC' ? (e.a1 - e.a0) * Math.PI / 180 : TAU
            if (!usable(e.c) || !(e.r > 0) || !Number.isFinite(e.r) || !Number.isFinite(span)
                || !Number.isFinite(start) || span === 0 || Math.abs(span) > TAU + 1e-10) {
                allCertified = false
                continue
            }
            const sweep = span > 0 ? span : TAU + span
            if (!(sweep > 0)) { allCertified = false; continue }
            const step = Math.min(Math.PI, 4 * Math.asin(Math.sqrt(Math.min(1, SAGITTA / (2 * e.r)))))
            const n = Math.ceil(sweep / step)
            if (!Number.isSafeInteger(n) || n < 1 || n > remaining / edges.length) return UNCERTAIN
            const at = i => [e.c[0] + e.r * Math.cos(start + sweep * i / n),
                e.c[1] + e.r * Math.sin(start + sweep * i / n)]
            let a = at(0), left = inspect(a, 0)
            for (let i = 1; i <= n; i++) {
                const b = at(i), right = inspect(b, 0)
                const status = cover(a, b, left, right, SAGITTA)
                if (status === DISTANT) return DISTANT
                allCertified &&= status === CERTIFIED
                a = b
                left = right
            }
        } else {
            allCertified = false
        }
    }
    return allCertified && cuts > 0 ? CERTIFIED : UNCERTAIN
}
