// Input: the browser's canonical piece DXF (model space, mm, WCS).
// The piece importer uses chords for polylines, but samples native ARC
// entities. Split only curved polylines, before computing the footprints.
// Re-canonicalize changed bytes before importing to align the fresh handles
// used by the geometry worker, the saved drawing and the cutting file.
const decode = new TextDecoder('utf-8', { fatal: true })
const encode = new TextEncoder()
const fail = () => { throw new Error('unsupported_polyline_arc') }
const deg = 180 / Math.PI

function number(value) {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value))) fail()
    return Number(value)
}

function one(tags, code, fallback) {
    const found = tags.filter(t => t.code === code)
    if (found.length > 1) fail()
    return found[0]?.value ?? fallback
}

// Offsets refer to the original bytes. Unrelated records, including layer
// names and line endings, pass through without a decode/encode round trip.
function* records(bytes) {
    let pos = 0, current
    function line() {
        const start = pos, at = bytes.indexOf(10, start)
        if (start >= bytes.length) fail()
        pos = at < 0 ? bytes.length : at + 1
        return decode.decode(bytes.subarray(start, at < 0 ? pos : at)).trim()
    }
    while (pos < bytes.length) {
        const start = pos
        const code = number(line()), value = line()
        if (code === 0) {
            if (current) yield { ...current, end: start }
            current = { start, type: value, tags: [] }
        } else {
            if (!current) fail()
            current.tags.push({ code, value, start, end: pos })
        }
    }
    if (current) yield { ...current, end: pos }
}

function planar(tags) {
    for (const t of tags) {
        if ([30, 38, 39, 40, 41, 43, 210, 220].includes(t.code) && number(t.value) !== 0) fail()
        if (t.code === 230 && number(t.value) !== 1) fail()
    }
}

function vertices(record, children) {
    const { type, tags } = record
    planar(tags)
    if (type === 'POLYLINE') {
        return children.map(({ tags: v }) => {
            planar(v)
            if (number(one(v, 70, '0')) !== 0) fail()
            return [number(one(v, 10)), number(one(v, 20)), number(one(v, 42, '0'))]
        })
    }
    const result = []
    for (const { code, value } of tags) {
        if (code === 10) result.push([number(value)])
        if (code !== 20 && code !== 42) continue
        const vertex = result.at(-1)
        if (vertex?.length !== (code === 20 ? 1 : 2)) fail()
        vertex.push(number(value))
    }
    if (number(one(tags, 90)) !== result.length || result.some(v => v.length < 2)) fail()
    return result
}

function arc(a, b, bulge, budget) {
    const dx = b[0] - a[0], dy = b[1] - a[1]
    // The signed apothem places the centre on the correct side even for
    // sweeps above 180°. DXF ARC is CCW, so reverse clockwise endpoints.
    const k = (1 / bulge - bulge) / 4
    const x = a[0] + dx / 2 - dy * k, y = a[1] + dy / 2 + dx * k
    const r = Math.hypot(dx, dy) * (1 / Math.abs(bulge) + Math.abs(bulge)) / 4
    const [p, q] = bulge < 0 ? [b, a] : [a, b]
    const start = Math.atan2(p[1] - y, p[0] - x) * deg
    const span = 4 * Math.atan(Math.abs(bulge)) * deg
    const stop = start + span
    // Reject arcs that the importer would drop, turn into a complete
    // circle or tessellate into an unbounded number of segments.
    // At 0.01 mm flattening tolerance each chord spans at least
    // sqrt(8 * 0.01 / radius) radians. Bound the total, not just one arc.
    budget.segments -= Math.ceil(span / deg * Math.sqrt(r / 0.08))
    if (![x, y, r, start, stop].every(Number.isFinite) || r < 0.01
        || span < 1e-6 || span > 360 - 1e-6 || budget.segments < 0) fail()
    for (const [v, angle] of [[p, start], [q, stop]]) {
        const error = Math.hypot(x + r * Math.cos(angle / deg) - v[0], y + r * Math.sin(angle / deg) - v[1])
        if (!(error <= 1e-6)) fail()
    }
    return [100, 'AcDbCircle', 10, x, 20, y, 40, r, 100, 'AcDbArc', 50, start, 51, stop]
}

function expand({ record, children }, bytes, nextHandle, append, budget) {
    const { tags } = record
    const flags = number(one(tags, 70, '0'))
    if (![0, 1, 128, 129].includes(flags)) fail()
    const points = vertices(record, children)
    const n = points.length
    if (n < 2) fail()
    const count = (flags & 1) ? n : n - 1
    if (!points.slice(0, count).some(p => p[2])) return false
    const handle = one(tags, 5)
    if (!handle || !one(tags, 8)) fail()
    const style = tags.filter(t => [8, 6, 48, 60, 62, 370, 420, 430, 440].includes(t.code))
    let pieces = 0
    for (let i = 0; i < count; i++) {
        const a = points[i], b = points[(i + 1) % n], bulge = a[2]
        if (a[0] === b[0] && a[1] === b[1]) {
            if (bulge) fail()
            continue
        }
        const data = bulge ? arc(a, b, bulge, budget) : [100, 'AcDbLine', 10, a[0], 20, a[1], 11, b[0], 21, b[1]]
        const id = pieces++ ? nextHandle() : handle
        append(encode.encode([0, bulge ? 'ARC' : 'LINE', 5, id, 100, 'AcDbEntity', ''].join('\n')))
        for (const t of style) append(bytes.subarray(t.start, t.end))
        append(encode.encode(data.join('\n') + '\n'))
    }
    return true
}

// Avoid materializing the drawing if the canonical tags contain no 42.
// The canonical writer emits unpadded codes, one per line.
function possibleBulge(bytes) {
    for (let i = bytes.indexOf(52); i >= 0; i = bytes.indexOf(52, i + 1)) {
        if (bytes[i + 1] !== 50) continue
        let j = i - 1, k = i + 2
        while (bytes[j] === 32 || bytes[j] === 9) j--
        while (bytes[k] === 32 || bytes[k] === 9) k++
        if (bytes[j] === 10 && (bytes[k] === 10 || bytes[k] === 13)) return true
    }
    return false
}

function normalize(bytes) {
    const unchanged = { bytes, changed: false }
    if (!(bytes instanceof Uint8Array)) fail()
    // 42 is also a valid coordinate, spline knot or handle. Interpret it
    // only in the proper group-code position of a polyline.
    if (!possibleBulge(bytes)) return unchanged
    const handles = new Set(), work = []
    let section, poly, highest = 0, eof = false
    for (const r of records(bytes)) {
        const { type, tags } = r
        for (const { code, value } of tags) {
            if (code !== 5 && code !== 105) continue
            const id = Number.parseInt(value, 16)
            if (!/^[0-9a-f]+$/i.test(value) || !Number.isSafeInteger(id) || handles.has(id)) fail()
            handles.add(id)
            highest = Math.max(highest, id)
        }
        if (type === 'SECTION') section = one(tags, 2)
        if (type === 'ENDSEC') section = null
        if (type === 'EOF') eof = true
        if (section !== 'ENTITIES') continue
        if (poly) {
            if (type === 'VERTEX') poly.children.push(r)
            else if (type === 'SEQEND') {
                poly.end = r.end
                if (poly.children.some(c => c.tags.some(t => t.code === 42))) work.push(poly)
                poly = null
            } else fail()
        } else if (type === 'POLYLINE') poly = { record: r, children: [] }
        else if (type === 'LWPOLYLINE' && tags.some(t => t.code === 42)) work.push({ record: r, end: r.end })
    }
    if (poly || !eof || section) fail()
    if (!work.length) return unchanged

    let size = 0, pos = 0, extra = 0, changed = false
    const chunks = [], budget = { segments: 100000 }
    function append(chunk) {
        size += chunk.length
        if (size > bytes.length + 8 * 1024 * 1024) fail()
        chunks.push(chunk)
    }
    const nextHandle = () => {
        if (++extra > 10000 || !Number.isSafeInteger(++highest)) fail()
        return highest.toString(16).toUpperCase()
    }
    for (const part of work) {
        append(bytes.subarray(pos, part.record.start))
        if (expand(part, bytes, nextHandle, append, budget)) changed = true
        else append(bytes.subarray(part.record.start, part.end))
        pos = part.end
    }
    if (!changed) return unchanged
    append(bytes.subarray(pos))
    const result = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
        result.set(chunk, offset)
        offset += chunk.length
    }
    return { bytes: result, changed: true }
}

export function normalizePolylineArcs(bytes) {
    try { return normalize(bytes) } catch { fail() }
}
