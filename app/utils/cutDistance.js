import { hasPolylineArc } from './dxfEntities.js'

// Contours du DXF livré, dans le repère du fichier converti en mm. Toutes
// les arêtes participent, y compris les trous. La distance entre contours
// ne détermine pas à elle seule si deux surfaces se recouvrent.
const TAU = 2 * Math.PI
const RAD = Math.PI / 180
const CARDINALS = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]]
const along = (p, v, t) => [p[0] + t * v[0], p[1] + t * v[1]]
const dot = (v, w) => v[0] * w[0] + v[1] * w[1]
const cross = (v, w) => v[0] * w[1] - v[1] * w[0]
const normal = (v) => [-v[1], v[0]]
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1])
const finite = Number.isFinite
const point = (p) => Array.isArray(p) && finite(p[0]) && finite(p[1])
const limits = (p, q) => [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])]

function covers(arc, direction) {
    if (arc.sweep === TAU) return true
    const delta = Math.atan2(direction[1], direction[0]) - arc.start
    const angle = ((delta % TAU) + TAU) % TAU
    // Marge en radians pour atan2 aux deux extrémités, sans seuil en mm.
    return angle <= arc.sweep + 8 * Number.EPSILON || TAU - angle <= 8 * Number.EPSILON
}

function makeArc(e, scale) {
    const full = e.type === 'CIRCLE'
    if (!point(e.c) || !finite(e.r) || e.r <= 0) return null
    if (!full && (!finite(e.a0) || !finite(e.a1) || e.a0 === e.a1)) return null
    const c = [e.c[0] * scale, e.c[1] * scale]
    const r = e.r * scale
    const degrees = (angle) => (angle % 360 < 0 ? (angle % 360) + 360 : angle % 360)
    const a = full ? 0 : degrees(e.a0)
    const b = full ? 0 : degrees(e.a1)
    const at = (t) => along(c, CARDINALS[t / 90] || [Math.cos(t * RAD), Math.sin(t * RAD)], r)
    const ends = [at(a), at(b)]
    if (!full && a === b && Math.abs(e.a1 - e.a0) !== 360) return null
    const arc = { c, r, start: a * RAD, sweep: (degrees(b - a) || 360) * RAD, ends, bounds: limits(...ends) }
    for (const v of CARDINALS) {
        if (covers(arc, v)) {
            const axis = v[0] === 0 ? 1 : 0
            arc.bounds[axis + (v[axis] > 0 ? 2 : 0)] = c[axis] + r * v[axis]
        }
    }
    return arc
}

// Une hiérarchie de boîtes par pièce, réutilisée pour toutes ses voisines.
function tree(edges) {
    const bounds = edges[0].bounds.slice()
    for (const { bounds: b } of edges) {
        bounds[0] = Math.min(bounds[0], b[0])
        bounds[1] = Math.min(bounds[1], b[1])
        bounds[2] = Math.max(bounds[2], b[2])
        bounds[3] = Math.max(bounds[3], b[3])
    }
    if (edges.length <= 8) return { bounds, edges }
    const axis = bounds[2] - bounds[0] > bounds[3] - bounds[1] ? 0 : 1
    const middle = (e) => e.bounds[axis] + e.bounds[axis + 2]
    edges.sort((a, b) => middle(a) - middle(b))
    const half = edges.length >> 1
    return { bounds, left: tree(edges.slice(0, half)), right: tree(edges.slice(half)) }
}

/** Entités de readDxfEntities. Refuser toute la mesure si une courbe manque. */
export function cutProfile(entities, scale = 1) {
    if (!Array.isArray(entities) || !entities.length || !finite(scale) || scale <= 0) return null
    const edges = []
    const scaled = (p) => [p[0] * scale, p[1] * scale]
    const line = (a, b) => {
        const v = sub(b, a)
        const len2 = dot(v, v)
        if (!finite(len2) || len2 === 0) return false
        edges.push({ ends: [a, b], v, len2, bounds: limits(a, b) })
        return true
    }
    for (const e of entities) {
        if (!e || e.bad) return null
        if (e.type === 'LINE') {
            if (!point(e.pts) || !finite(e.pts[2]) || !finite(e.pts[3])) return null
            if (!line(scaled(e.pts), scaled(e.pts.slice(2)))) return null
        } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
            if (!Array.isArray(e.verts) || e.verts.length < 2 || !e.verts.every(point) || hasPolylineArc(e)) return null
            const pts = e.verts.map(scaled)
            for (let i = 1; i < pts.length; i++) if (!line(pts[i - 1], pts[i])) return null
            if (e.closed && dist(pts.at(-1), pts[0]) > 0 && !line(pts.at(-1), pts[0])) return null
        } else if (e.type === 'ARC' || e.type === 'CIRCLE') {
            const arc = makeArc(e, scale)
            if (!arc || !(arc.r > 0) || !arc.bounds.every(finite)) return null
            edges.push(arc)
        } else return null
    }
    const profile = tree(edges)
    // Deux bornes centre ± rayon peuvent s'arrondir en sens opposés.
    // Cette marge ne sert qu'au rejet des boîtes, jamais au verdict.
    profile.roundoff = 8 * Number.EPSILON * Math.max(...profile.bounds.map(Math.abs))
    return profile
}

function nearest(p, edge) {
    const [a, b] = edge.ends
    if (!edge.c) {
        const v = sub(p, a)
        const t = dot(v, edge.v) / edge.len2
        if (t <= 0 || t >= 1) return t <= 0 ? a : b
        return cross(v, edge.v) === 0 ? p : along(a, edge.v, t)
    }
    const v = sub(p, edge.c)
    const d = Math.hypot(...v)
    if (d && covers(edge, v)) return along(edge.c, v, edge.r / d)
    return dist(p, a) <= dist(p, b) ? a : b
}

function segments(a, b, take) {
    // Deux diagonales quasi colinéaires peuvent donner deux paramètres
    // nuls par annulation numérique, même si leurs boîtes sont disjointes.
    // Tester le franchissement de chaque droite avant toute division.
    // Les projections des extrémités traitent les contacts et les parallèles.
    if (boxGap2(a.bounds, b.bounds) > 0) return
    const u = cross(a.v, sub(b.ends[0], a.ends[0]))
    const v = cross(a.v, sub(b.ends[1], a.ends[0]))
    if (!u || !v || (u > 0) === (v > 0)) return
    const s = cross(b.v, sub(a.ends[0], b.ends[0]))
    const t = cross(b.v, sub(a.ends[1], b.ends[0]))
    if (!s || !t || (s > 0) === (t > 0)) return
    const p = along(a.ends[0], a.v, s / (s - t))
    take(p, p)
}

function segmentArc(line, arc, take) {
    const length = Math.sqrt(line.len2)
    const axis = line.v.map((v) => v / length)
    const offset = sub(arc.c, line.ends[0])
    const h = axis[0] && axis[1] ? cross(line.v, offset) / length : cross(axis, offset)
    const t = dot(line.v, offset) / length
    const foot = along(line.ends[0], axis, t)
    if (Math.abs(h) <= arc.r) {
        const step = Math.sqrt((arc.r - h) * (arc.r + h))
        for (const dt of [-step, step]) {
            if (t + dt < 0 || t + dt > length) continue
            const p = along(foot, axis, dt)
            if (covers(arc, sub(p, arc.c))) return take(p, p)
        }
    }
    if (t < 0 || t > length || !h) return
    const ray = normal(axis).map((x) => -Math.sign(h) * x)
    if (covers(arc, ray)) take(foot, along(arc.c, ray, arc.r), Math.abs(Math.abs(h) - arc.r))
}

function arcs(a, b, take) {
    const d = dist(a.c, b.c)
    if (d === 0) {
        // S'il existe un secteur commun, il contient au moins une extrémité.
        for (const p of [...a.ends, ...b.ends]) {
            const v = sub(p, a.c)
            if (!covers(a, v) || !covers(b, v)) continue
            const length = Math.hypot(...v)
            const axis = v.map((x) => x / length)
            return take(along(a.c, axis, a.r), along(b.c, axis, b.r), Math.abs(a.r - b.r))
        }
        return
    }
    const axis = sub(b.c, a.c).map((x) => x / d)
    const sum = a.r + b.r
    const diff = a.r - b.r
    if (d <= sum && d >= Math.abs(diff)) {
        const k = (d + (diff * sum) / d) / 2
        const foot = along(a.c, axis, k)
        const h = Math.sqrt((sum - d) * (sum + d) * (d - diff) * (d + diff)) / (2 * d)
        for (const step of [-h, h]) {
            const p = along(foot, normal(axis), step)
            if (covers(a, sub(p, a.c)) && covers(b, sub(p, b.c))) return take(p, p)
        }
    }
    const opposite = [-axis[0], -axis[1]]
    for (const u of [a.r, -a.r]) {
        const v = u > d ? b.r : -b.r
        if (!covers(a, u > 0 ? axis : opposite) || !covers(b, v > 0 ? axis : opposite)) continue
        take(along(a.c, axis, u), along(b.c, axis, v), Math.abs(u - v - d))
    }
}

function boxGap2(a, b) {
    const x = Math.max(0, a[0] - b[2], b[0] - a[2])
    const y = Math.max(0, a[1] - b[3], b[1] - a[3])
    return x * x + y * y
}

/** Minimum entre deux profils en mm, avec les deux points dans l'ordre des
 * arguments. null si le minimum dépasse la limite (inclusive). */
export function profileDistance(a, b, limit = Infinity) {
    let best = null
    let bound = limit
    const pad = a.roundoff + b.roundoff
    // Pour une normale commune, calculer directement sur les rayons évite
    // de perdre une égalité au seuil en re-mesurant les points projetés.
    const take = (p, q, mm = dist(p, q)) => {
        if (mm <= bound && (!best || mm < bound)) {
            bound = mm
            best = { mm, a: p, b: q }
        }
    }
    const reversed = (q, p, mm) => take(p, q, mm)
    const far = (u, v) => boxGap2(u.bounds, v.bounds) > (bound + pad) ** 2
    function visit(u, v) {
        if (bound < 0 || best?.mm === 0 || far(u, v)) return
        if (u.left) {
            visit(u.left, v)
            visit(u.right, v)
            return
        }
        if (v.left) {
            visit(u, v.left)
            visit(u, v.right)
            return
        }
        for (const e of u.edges) {
            for (const f of v.edges) {
                if (far(e, f)) continue
                // Minimum intérieur : intersection ou normale commune aux deux
                // courbes. Au bord du domaine, projeter les extrémités dans les
                // deux sens (aussi pour un segment entièrement dans un cercle).
                if (e.c && f.c) arcs(e, f, take)
                else if (f.c) segmentArc(e, f, take)
                else if (e.c) segmentArc(f, e, reversed)
                else segments(e, f, take)
                if (best?.mm === 0) return
                if (e.sweep !== TAU) for (const p of e.ends) take(p, nearest(p, f))
                if (f.sweep !== TAU) for (const q of f.ends) take(nearest(q, e), q)
            }
        }
    }
    visit(a, b)
    return best
}
