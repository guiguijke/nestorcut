// Édition sur tôle rectangulaire en mm. Les poses sont des translations de
// R(angle en radians) · contour source, jamais le coin de la boîte englobante.
import { Earcut } from 'three/src/extras/Earcut.js'
import { bbox, ringDistBelow, rotateRing, rotationAllowed } from '../composables/structureClient.js'
import { ringArea } from './sheetShape.js'

const EPS = 1e-9 // mm, arrondis des transformations rigides
const DEG = Math.PI / 180
const finite = Number.isFinite
const gapThreshold = space => space - Math.min(EPS, space * 1e-6)

function openRing(points) {
    if (!Array.isArray(points)) return null
    const ring = []
    for (const p of points) {
        if (!Array.isArray(p) || !finite(p[0]) || !finite(p[1])) return null
        if (p[0] !== ring.at(-1)?.[0] || p[1] !== ring.at(-1)?.[1]) ring.push([p[0], p[1]])
    }
    if (ring.length && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring.pop()
    return ring.length >= 3 ? ring : null
}

// Une seule triangulation par référence, trous déduits. La somme des aires
// protège contre une triangulation incomplète sur un contour défectueux.
function geometry(part, fillHoles) {
    if (!part || !(part.holes == null || Array.isArray(part.holes))) return null
    const angles = part.angles
    if (angles !== null && !(Array.isArray(angles) && angles.length && angles.every(finite))) return null
    const rings = [part.coords, ...(fillHoles ? part.holes ?? [] : [])].map(openRing)
    if (rings.some(r => !r)) return null
    // Un DXF peut avoir son origine à des kilomètres de la pièce. Calculer
    // les aires près du premier sommet évite les soustractions de carrés
    // presque égaux, sans modifier l'origine de rotation du dessin.
    const [ox, oy] = rings[0][0]
    const vertices = []
    const holes = []
    let area = 0
    for (const source of rings) {
        const ring = source.map(([x, y]) => [x - ox, y - oy])
        const size = ringArea(ring)
        if (!(size > 0)) return null
        if (vertices.length) holes.push(vertices.length)
        area += (vertices.length ? -1 : 1) * size
        for (const p of ring) vertices.push(p)
    }
    if (!finite(area) || area <= 0) return null
    const indices = Earcut.triangulate(vertices.flat(), holes)
    let covered = 0
    for (let i = 0; i < indices.length; i += 3) {
        covered += ringArea([vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]])
    }
    if (!(covered > 0 && Math.abs(area - covered) <= area * 1e-8)) return null
    return { rings, indices, angles, area, rotations: new Map() }
}

function rotated(shape, angle) {
    if (shape.rotations.has(angle)) return shape.rotations.get(angle)
    const c = Math.cos(angle), s = Math.sin(angle)
    const quarter = angle / (Math.PI / 2)
    const rings = shape.rings.map(r => Number.isInteger(quarter)
        ? rotateRing(r, quarter * 90)
        : r.map(([x, y]) => [x * c - y * s, x * s + y * c]))
    const vertices = rings.flat()
    const triangles = []
    const indices = shape.indices
    for (let i = 0; i < indices.length; i += 3) {
        const points = [vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]]
        triangles.push({ points, box: bbox(points) })
    }
    const pose = { angle, rings, triangles, box: bbox(rings[0]), holes: rings.slice(1).map(bbox), size: vertices.length }
    shape.rotations.set(angle, pose)
    return pose
}

function place(item, pose, x, y) {
    const [l, b, r, t] = pose.box
    return { item, pose, x, y, l: l + x, b: b + y, r: r + x, t: t + y }
}

// Axes séparateurs des triangles orientés positivement par Earcut. Distingue
// un simple contact de deux surfaces superposées, même exactement confondues.
function separated(a, b, dx, dy) {
    for (let i = 0; i < 3; i++) {
        const p = a[i], q = a[(i + 1) % 3]
        const nx = p[1] - q[1], ny = q[0] - p[0]
        const tol = EPS * (Math.abs(nx) + Math.abs(ny))
        if (b.every(v => nx * (v[0] + dx - p[0]) + ny * (v[1] + dy - p[1]) <= tol)) return true
    }
    return false
}

function overlap(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y
    for (const u of a.pose.triangles) {
        const [l, bot, r, t] = u.box
        for (const v of b.pose.triangles) {
            const box = v.box
            if (box[0] + dx >= r || box[2] + dx <= l || box[1] + dy >= t || box[3] + dy <= bot) continue
            if (!separated(u.points, v.points, dx, dy) && !separated(v.points, u.points, -dx, -dy)) return true
        }
    }
    return false
}

function contours(p) {
    return p.contours ??= p.pose.rings.map(r => r.map(([x, y]) => [x + p.x, y + p.y]))
}

function conflict(a, b, gap, budget) {
    if (a.l - b.r >= gap || b.l - a.r >= gap || a.b - b.t >= gap || b.b - a.t >= gap) return null
    if (budget && (budget.work -= a.pose.size * b.pose.size) < 0) return 'invalid'
    if (overlap(a, b)) return 'overlap'
    if (gap > 0 && contours(a).some(r => contours(b).some(s => ringDistBelow(r, s, gap)))) return 'spacing'
    return null
}

function fits(p, sheet, edge) {
    return p.l >= edge - EPS && p.r <= sheet.width - edge + EPS
        && p.b >= edge - EPS && p.t <= sheet.height - edge + EPS
}

function inspect(plan) {
    const issues = [], sheets = [], shapes = new Map(), keys = new Set()
    if (!finite(plan?.space) || plan.space < 0 || !finite(plan.edge)
        || !plan.parts || !Array.isArray(plan.sheets) || !plan.sheets.length) {
        return { issues: [{ reason: 'invalid', keys: [] }] }
    }
    const gap = gapThreshold(plan.space)
    for (const sheet of plan.sheets) {
        if (!finite(sheet?.width) || sheet.width <= 0 || !finite(sheet.height)
            || sheet.height <= 0 || !Array.isArray(sheet.items)) {
            issues.push({ reason: 'invalid', keys: [] })
            continue
        }
        const placements = []
        for (const item of sheet.items) {
            const key = item?.key, id = item?.id
            if (!shapes.has(id)) shapes.set(id, geometry(plan.parts[id], plan.fillHoles !== false))
            const shape = shapes.get(id)
            if (!shape || typeof id !== 'string' || typeof key !== 'string' || !key || keys.has(key) || !finite(item.x)
                || !finite(item.y) || !finite(item.angle)) {
                issues.push({ reason: 'invalid', keys: typeof key === 'string' ? [key] : [] })
                continue
            }
            keys.add(key)
            if (shape.angles && !rotationAllowed(shape.angles, item.angle / DEG)) {
                issues.push({ reason: 'rotation', keys: [key] })
            }
            const p = place(item, rotated(shape, item.angle), item.x, item.y)
            if (!fits(p, sheet, plan.edge)) issues.push({ reason: 'edge', keys: [key] })
            placements.push(p)
        }
        const sweep = placements.slice().sort((a, b) => a.l - b.l)
        for (let i = 0; i < sweep.length; i++) {
            const a = sweep[i]
            for (let j = i + 1; j < sweep.length && sweep[j].l - a.r < gap; j++) {
                const b = sweep[j]
                const reason = conflict(a, b, gap)
                if (reason) issues.push({ reason, keys: [a.item.key, b.item.key] })
            }
        }
        sheets.push(placements)
    }
    return { issues, sheets, shapes }
}

export function validateManualPlan(plan) {
    const { issues } = inspect(plan)
    return { ok: !issues.length, issues }
}

// Recherche locale déterministe. Deux balayages du même lot, par lignes
// puis par colonnes, sur les appuis des pièces, des perçages et de la tôle.
function candidateAngles(shape, angle) {
    const allowed = shape.angles ?? [0, 90, 180, 270]
    const out = new Set()
    if (!shape.angles || rotationAllowed(allowed, angle / DEG)) out.add(angle)
    const n = Math.min(8, allowed.length)
    for (let i = 0; i < n; i++) out.add(allowed[Math.floor(i * allowed.length / n)] * DEG)
    return out
}

function insert(p, shape, fixed, sheet, plan, gap, byRow, budget) {
    const { edge, space } = plan
    const main = byRow ? 't' : 'r', other = byRow ? 'r' : 't'
    const end = fixed.reduce((max, q) => Math.max(max, q[main]), edge)
    let best, first = Infinity, second = Infinity
    for (const angle of candidateAngles(shape, p.pose.angle)) {
        const pose = rotated(shape, angle)
        // Pendant un balayage, on ajoute seulement des obstacles. Une pose
        // refusée gardera donc le même conflit pour les exemplaires suivants.
        if (!budget.blocked.has(pose)) budget.blocked.set(pose, new Map())
        const blocked = budget.blocked.get(pose)
        const [l, b, r, t] = pose.box
        const w = r - l, h = t - b
        const span = byRow ? h : w, crossSpan = byRow ? w : h
        const xs = new Set([edge, sheet.width - edge - w, p.l])
        const ys = new Set([edge, sheet.height - edge - h, p.b])
        for (const q of fixed) {
            xs.add(q.r + space).add(q.l - space - w)
            ys.add(q.t + space).add(q.b - space - h)
            for (const hole of q.pose.holes) {
                xs.add(q.x + hole[0] + space).add(q.x + hole[2] - space - w)
                ys.add(q.y + hole[1] + space).add(q.y + hole[3] - space - h)
            }
        }
        const starts = (set, end) => [...set].filter(v => v >= edge - EPS && v <= end - edge + EPS)
            .sort((a, b) => a - b)
        const x = starts(xs, sheet.width - w), y = starts(ys, sheet.height - h)
        // Une ligne plus haute peut encore remplir un trou sans augmenter
        // l'étendue du lot. Départager alors sur l'axe perpendiculaire.
        for (const u of byRow ? y : x) {
            const extent = Math.max(end, u + span)
            if (extent > first + EPS) break
            let rejected = blocked.get(u)
            for (const v of byRow ? x : y) {
                if (extent >= first - EPS && v + crossSpan >= second - EPS) break
                if (--budget.work < 0) return null
                if (rejected?.has(v)) continue
                const next = place(p.item, pose, (byRow ? v : u) - l, (byRow ? u : v) - b)
                if (fixed.some(q => --budget.work < 0 || conflict(next, q, gap, budget))) {
                    if (budget.cacheLeft-- > 0) {
                        if (!rejected) blocked.set(u, rejected = new Set())
                        rejected.add(v)
                    }
                    continue
                }
                first = extent
                second = next[other]
                best = next
                break
            }
        }
    }
    return best
}

// On maximise la bande de matière intacte sur toute la largeur ou hauteur.
// En cas d'égalité, on préfère la plus petite boîte englobante du lot.
function score(placements, sheet) {
    let l = Infinity, b = Infinity, r = -Infinity, t = -Infinity
    for (const p of placements) {
        l = Math.min(l, p.l)
        b = Math.min(b, p.b)
        r = Math.max(r, p.r)
        t = Math.max(t, p.t)
    }
    const strip = Math.max(Math.max(l, sheet.width - r) * sheet.height,
        Math.max(b, sheet.height - t) * sheet.width, 0)
    return { strip, area: (r - l) * (t - b) }
}

function improveSheet(plan, sheet, placements, state) {
    const { shapes, issues } = state
    const gap = gapThreshold(plan.space)
    const movable = placements.filter(p => !p.item.locked)
    if (!movable.length) return sheet
    const keys = new Set(placements.map(p => p.item.key))
    const valid = !issues.some(issue => issue.keys.some(k => keys.has(k)))
    movable.sort((a, b) => shapes.get(b.item.id).area - shapes.get(a.item.id).area)
    let result = sheet, best = valid ? score(placements, sheet) : null
    for (const byRow of [true, false]) {
        const fixed = placements.filter(p => p.item.locked)
        // Budget d'opérations par essai et par tôle. Ne borne jamais la
        // validation. Un essai interrompu ne fournit aucune pose partielle.
        const budget = { work: 4_000_000, blocked: new Map(), cacheLeft: 20_000 }
        for (const p of movable) {
            const next = insert(p, shapes.get(p.item.id), fixed, sheet, plan, gap, byRow, budget)
            if (!next) break
            fixed.push(next)
        }
        if (fixed.length !== placements.length) continue
        const value = score(fixed, sheet)
        if (best && !(value.strip > best.strip + EPS
            || (Math.abs(value.strip - best.strip) <= EPS && value.area < best.area - EPS))) continue
        best = value
        const byKey = new Map(fixed.map(p => [p.item.key, p]))
        result = { ...sheet, items: sheet.items.map(item => {
            if (item.locked) return item
            const p = byKey.get(item.key)
            return { ...item, angle: p.pose.angle, x: p.x, y: p.y }
        }) }
    }
    return result
}

export function optimizeManualPlan(plan) {
    const state = inspect(plan)
    if (state.issues.some(i => i.reason === 'invalid')) return plan
    // Même réserve de courbes que le moteur, à la génération des nouvelles
    // poses seulement. Les verrous et le plan de départ restent contrôlés
    // avec les distances demandées par l'utilisateur.
    const margin = plan.margin ?? 0
    if (!finite(margin) || margin < 0) return plan
    const constraints = { edge: plan.edge + margin, space: plan.space + margin }
    const sheets = plan.sheets.map((sheet, i) => improveSheet(constraints, sheet, state.sheets[i], state))
    if (sheets.every((sheet, i) => sheet === plan.sheets[i])) return plan
    const candidate = { ...plan, sheets }
    return validateManualPlan(candidate).ok ? candidate : plan
}
