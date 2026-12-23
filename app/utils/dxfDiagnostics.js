import { readDiagnosticSource } from './dxfDiagnosticSource'

const EPS = 1e-6 // en mm, pour les erreurs trigonométriques aux jonctions
const TAU = 2 * Math.PI
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const angle = (c, a) => Math.atan2(a[1] - c[1], a[0] - c[0])
const endsAt = (e, p) => !e.full && (dist(e.a, p) < EPS || dist(e.b, p) < EPS)
const cross = ([x, y], [u, v]) => x * v - y * u
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]]
const along = (a, v, t) => [a[0] + v[0] * t, a[1] + v[1] * t]
const normal = ([x, y]) => [-y, x]
const unit = (a, b) => sub(b, a).map(t => t / dist(a, b))

function describe(e) {
    const { a, b, center: c, radius: r, sweep } = e
    e.full = sweep === TAU
    e.length = c ? r * Math.abs(sweep) : dist(a, b)
    e.left = c ? c[0] - r : Math.min(a[0], b[0])
    e.right = c ? c[0] + r : Math.max(a[0], b[0])
    e.low = c ? c[1] - r : Math.min(a[1], b[1])
    e.high = c ? c[1] + r : Math.max(a[1], b[1])
    if (e.full) e.path = 'M' + a + 'a' + r + ',' + r + ' 0 1 1 ' + (-2 * r) + ',0a' + r + ',' + r + ' 0 1 1 ' + (2 * r) + ',0'
    else if (c) e.path = 'M' + a + 'A' + r + ',' + r + ' 0 ' + Number(Math.abs(sweep) > Math.PI) + ' ' + Number(sweep > 0) + ' ' + b
    else e.path = 'M' + a + 'L' + b
}

// Un arc est représenté par son cercle et son angle signé. Les intersections
// sont calculées sur la géométrie, indépendamment du zoom et du rendu SVG.
function covers(e, p) {
    if (e.full || endsAt(e, p)) return true
    if (!e.center) return dist(e.a, p) + dist(e.b, p) <= e.length + EPS
    const delta = Math.sign(e.sweep) * (angle(e.center, p) - angle(e.center, e.a))
    return (delta + TAU) % TAU <= Math.abs(e.sweep)
}

function intersections(e, f) {
    if (e.center && !f.center) return intersections(f, e)
    if (!f.center) {
        const v = unit(e.a, e.b)
        const w = unit(f.a, f.b)
        const delta = sub(f.a, e.a)
        const den = cross(v, w)
        if (Math.abs(den) < 1e-14) {
            if (Math.abs(cross(delta, v)) > EPS) return []
            // Même support, y compris un tronçon répété sur un contour.
            const project = p => cross(sub(p, e.a), normal(v))
            const t0 = project(f.a)
            const t1 = project(f.b)
            const lo = Math.max(0, Math.min(t0, t1))
            const hi = Math.min(e.length, Math.max(t0, t1))
            return hi - lo > EPS ? [along(e.a, v, (lo + hi) / 2)] : []
        }
        const t = cross(delta, w) / den
        const u = cross(delta, v) / den
        return t < -EPS || t > e.length + EPS || u < -EPS || u > f.length + EPS ? [] : [along(e.a, v, t)]
    }

    // Projection du centre sur la droite ou sur l'axe des deux centres.
    let foot, direction, h2
    if (!e.center) {
        direction = unit(e.a, e.b)
        const h = cross(direction, sub(f.center, e.a))
        foot = along(f.center, normal(direction), -h)
        h2 = f.radius ** 2 - h ** 2
    } else {
        const d = dist(e.center, f.center)
        if (d < EPS) {
            if (Math.abs(e.radius - f.radius) > EPS) return []
            return [e.a, e.b, f.a, f.b].filter(p => covers(e, p) && covers(f, p))
        }
        if (d > e.radius + f.radius + EPS || d < Math.abs(e.radius - f.radius) - EPS) return []
        const axis = unit(e.center, f.center)
        const k = (e.radius ** 2 - f.radius ** 2 + d ** 2) / (2 * d)
        foot = along(e.center, axis, k)
        direction = normal(axis)
        h2 = e.radius ** 2 - k ** 2
    }
    if (h2 < -EPS * f.radius) return []
    const h = Math.sqrt(Math.max(0, h2))
    return (h < EPS ? [foot] : [along(foot, direction, h), along(foot, direction, -h)])
        .filter(p => covers(e, p) && covers(f, p))
}

function signature({ layer, edges }) {
    const parts = edges.map(({ a, b, center, sweep }) => {
        if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) return JSON.stringify([b, a, center, -sweep || 0])
        return JSON.stringify([a, b, center, sweep || 0])
    })
    return JSON.stringify([layer, parts.sort()])
}

function scanLayer(edges, report, strict = false) {
    const nodes = new Map()
    const ordered = []
    function node(p) {
        const [x, y] = p.map(u => Math.round(u / EPS))
        for (let i = -1; i <= 1; i++) {
            for (let j = -1; j <= 1; j++) {
                const found = nodes.get([x + i, y + j].join())
                if (found && dist(found.p, p) < EPS) return found
            }
        }
        const current = { p, links: [] }
        nodes.set([x, y].join(), current)
        return current
    }
    for (const e of edges) {
        if (e.full) continue
        const a = node(e.a)
        const b = node(e.b)
        a.links.push({ next: b, e })
        b.links.push({ next: a, e })
        if (strict && (a.links.length > 2 || b.links.length > 2)) throw Error('junction')
    }
    // Une suite de LINE et ARC raccordés compte comme un seul tracé.
    // Aux embranchements, ne pas inventer de paire d'extrémités à relier.
    for (const start of nodes.values()) {
        if (start.links.length !== 1 || start.seen) continue
        const chain = []
        let current = start
        let last
        do {
            current.seen = true
            const link = current.links.find(l => l.e !== last)
            if (!link) break
            chain.push(link.e)
            last = link.e
            current = link.next
        } while (current.links.length === 2 && !current.seen)
        const end = current.links.length === 1 ? current.p : null
        if (end) current.seen = true
        const gap = end ? dist(start.p, end) : null
        const item = chain[0].item
        const edit = gap && gap <= 0.1 && chain.length >= 2 && chain.length === item.edges.length
            && chain.every(e => e.item === item) ? item.close : null
        ordered.push({ kind: 'open', item, chain, at: start.p, end, gap, edit })
    }

    let comparisons = 0
    const crossed = new Set()
    edges.sort((a, b) => a.left - b.left)
    for (let i = 0; i < edges.length; i++) {
        const a = edges[i]
        for (let j = i + 1; j < edges.length && edges[j].left <= a.right + EPS; j++) {
            if (++comparisons > 250000) throw Error('limit')
            const b = edges[j]
            if (a.low > b.high + EPS || a.high + EPS < b.low) continue
            // Equal CCW arcs share both endpoints and their whole sweep.
            // Complementary semicircles instead share *opposite* endpoints.
            if (strict && a.center && b.center && dist(a.center, b.center) < EPS
                && dist(a.a, b.a) < EPS && dist(a.b, b.b) < EPS) throw Error('duplicate')
            for (const at of intersections(a, b)) {
                if (endsAt(a, at) && endsAt(b, at)) continue
                crossed.add(a.item)
                crossed.add(b.item)
                report({ kind: 'cross', at, item: a.item, other: b.item, chain: [a, b] })
            }
        }
    }
    for (const issue of ordered) {
        if (crossed.has(issue.item)) issue.edit = null
        report(issue)
    }
}

// Unlike the per-layer diagnostic, verify all actual cutting paths together
// before polygonization can merge crossing outlines or erase a hole.
export function checkExpandedContours(bytes) {
    const { items, skipped } = readDiagnosticSource(bytes)
    if (skipped.some(type => type !== 'POINT')) throw Error('unsupported')
    const edges = []
    for (const item of items) {
        for (const e of item.edges) {
            describe(e)
            e.item = item
            edges.push(e)
        }
    }
    scanLayer(edges, issue => {
        if (issue.kind === 'cross' || issue.chain.some(e => e.center)) throw Error('intersection')
    }, true)
}

export function inspectDxf(bytes) {
    const { items, skipped, assumed } = readDiagnosticSource(bytes)
    const curvedPolyline = items.some(item => ['POLYLINE', 'LWPOLYLINE'].includes(item.type)
        && item.edges.some(edge => edge.sweep))
    const issues = []
    const counts = { duplicate: 0, cross: 0, open: 0 }
    const unique = new Map()
    const layers = new Map()
    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    function report({ kind, at, item, other, chain, gap, end, edit }) {
        counts[kind]++
        if (issues.length >= 200) return
        issues.push({
            kind, at, end, gap, layer: item.layer, type: item.type, id: item.id, other: other?.id,
            length: chain.reduce((n, e) => n + e.length, 0), path: chain.map(e => e.path).join(''),
            edit: !curvedPolyline && !skipped.length && !(assumed && kind === 'open') ? edit : null,
        })
    }
    const paths = []
    for (const item of items) {
        for (const e of item.edges) {
            describe(e)
            e.item = item
        }
        const key = signature(item)
        if (unique.has(key)) {
            const other = unique.get(key)
            report({ kind: 'duplicate', item, other, at: item.edges[0].a, chain: item.edges,
                edit: item.same && other.same === item.same ? item.remove : null })
            other.close = null
            continue
        }
        unique.set(key, item)
        if (!layers.has(item.layer)) layers.set(item.layer, [])
        const edges = layers.get(item.layer)
        for (const e of item.edges) {
            bounds[0] = Math.min(bounds[0], e.left)
            bounds[1] = Math.min(bounds[1], e.low)
            bounds[2] = Math.max(bounds[2], e.right)
            bounds[3] = Math.max(bounds[3], e.high)
            edges.push(e)
            paths.push(e.path)
        }
    }
    for (const edges of layers.values()) scanLayer(edges, report)
    return { issues, counts, bounds, skipped, assumed, curvedPolyline, path: paths.join(''), layers: layers.size, entities: items.length }
}

export function applyDxfEdit(bytes, { start, end, byte }) {
    const out = new Uint8Array(bytes.length - (end - start) + Number(byte !== undefined))
    out.set(bytes.subarray(0, start))
    if (byte !== undefined) out[start] = byte
    out.set(bytes.subarray(end), start + Number(byte !== undefined))
    return out
}

export function dxfPartCounts(imported) {
    if (!Array.isArray(imported?.parts)) return null
    return { parts: imported.parts.length, holes: imported.parts.reduce((n, p) => n + (p.holes?.length || 0), 0) }
}

export function dxfEditAccepted(before, after, issue) {
    if (!before.parts || !after.parts?.parts || after.skipped.length || before.layers !== after.layers) return false
    if (after.parts.holes < before.parts.holes || after.parts.parts < before.parts.parts) return false
    return Object.keys(before.counts).every(k => after.counts[k] <= before.counts[k] - Number(k === issue.kind))
}

export function dxfCopyName(source, files) {
    // Même comparaison que importDxfReplacingJobFiche dans files.js.
    const normalize = s => String(s || '').trim().toLowerCase()
    const used = new Set(files.flatMap(f => [f.name, f.sheetcamDrawingName]).map(normalize))
    const stem = source.trim().replace(/\.dxf$/i, '').slice(0, 150)
    let name = stem + '-01.dxf'
    for (let i = 2; used.has(normalize(name)); i++) name = stem + '-' + String(i).padStart(2, '0') + '.dxf'
    return name
}
