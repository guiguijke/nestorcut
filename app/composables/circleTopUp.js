// Find empty disks on already opened sheets. At a sampled point the signed
// clearance is 1-Lipschitz. Adding the half-diagonal bounds every centre in
// that cell, even with holes, a concave outline or several disk diameters.
const WORK_LIMIT = 2_000_000
const PRECISION_MM = 0.02
const EXPORT_ALLOWANCE_MM = 0.001

function boundary(data) {
    const rings = [data?.outer, ...(data?.inner || [])]
    if (rings.some(r => !Array.isArray(r) || r.length < 3) || rings.reduce((n, r) => n + r.length, 0) > 4000) return null
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const edges = []
    for (const [index, ring] of rings.entries()) {
        const group = []
        for (let i = 0; i < ring.length; i++) {
            const [x, y] = ring[i], [u, v] = ring[(i + 1) % ring.length]
            if (![x, y, u, v].every(Number.isFinite)) return null
            if (!index) {
                minX = Math.min(minX, x)
                minY = Math.min(minY, y)
                maxX = Math.max(maxX, x)
                maxY = Math.max(maxY, y)
            }
            const dx = u - x, dy = v - y
            if (dx || dy) group.push({ x, y, dx, dy, endY: v, inv: 1 / (dx * dx + dy * dy) })
        }
        if (group.length < 3) return null
        edges.push(group)
    }
    return { edges, minX, minY, maxX, maxY, cost: edges.reduce((n, g) => n + g.length, 0) }
}

function sheetClearance(sheet, x, y) {
    let allowed = true, nearestSquared = Infinity
    for (const [index, ring] of sheet.edges.entries()) {
        let inside = false
        for (const e of ring) {
            const u = x - e.x, v = y - e.y
            const t = Math.max(0, Math.min(1, (u * e.dx + v * e.dy) * e.inv))
            const a = u - t * e.dx, b = v - t * e.dy
            nearestSquared = Math.min(nearestSquared, a * a + b * b)
            if ((e.y > y) !== (e.endY > y) && u < v * e.dx / e.dy) inside = !inside
        }
        if (index ? inside : !inside) allowed = false
    }
    return (allowed ? 1 : -1) * Math.sqrt(nearestSquared)
}

// Keep the best tested feasible centre when the deterministic budget expires.
function pocket(sheet, disks, margin, minimum, work) {
    const h = Math.max(sheet.maxX - sheet.minX, sheet.maxY - sheet.minY) / 2
    let cells = [[(sheet.minX + sheet.maxX) / 2, (sheet.minY + sheet.maxY) / 2]]
    let best = null
    const cost = sheet.cost + disks.length
    for (let half = h; cells.length && half > 0; half /= 2) {
        const children = []
        for (const [x, y] of cells) {
            if (work.left < cost) return best
            work.left -= cost
            let r = sheetClearance(sheet, x, y) - margin
            for (const d of disks) r = Math.min(r, Math.hypot(x - d.x, y - d.y) - d.r - margin)
            if (r >= minimum && (!best || r > best.r)) best = { x, y, r }
            const upper = r + half * Math.SQRT2
            if (half > PRECISION_MM / 2 && upper >= Math.max(minimum, (best?.r || 0) + PRECISION_MM)) {
                children.push([x, y, upper])
            }
        }
        children.sort((a, b) => b[2] - a[2])
        cells = []
        for (const [x, y, upper] of children) {
            if (upper < Math.max(minimum, (best?.r || 0) + PRECISION_MM)) break
            for (const sx of [-1, 1]) for (const sy of [-1, 1]) cells.push([x + sx * half / 2, y + sy * half / 2])
        }
    }
    return best
}

function rotatedCentre(circle, rotation) {
    const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
    return [c * circle.x - s * circle.y, s * circle.x + c * circle.y]
}

/** Only surplus fiches can gain copies. The original transforms and fixed
 * counts stay intact. Coordinates are in the engine's frame, including an
 * already offset sheet edge and the original forbidden zones. */
export function addCircleSurplus(payload, alt, plan, room, eligible = plan.propById) {
    const shapes = payload.maxFill?.circles
    const original = alt?.solution?.layouts
    if (!shapes || !original?.length || plan.exact || room <= 0) return null
    const margin = Number(payload.engineConfig?.min_item_separation) + EXPORT_ALLOWANCE_MM
    if (!Number.isFinite(margin) || margin < 0) return null
    const candidates = Object.values(shapes).filter(c => eligible.has(c.id) && plan.propById.has(c.id))
    if (!candidates.length) return null
    const minimum = Math.min(...candidates.map(c => c.r))
    const counts = new Map()
    const disksByLayout = []
    for (const l of original) {
        const disks = []
        for (const p of l.placed_items || []) {
            const c = shapes[p.item_id], t = p.transformation
            if (!c || !Number.isFinite(t?.rotation) || t.translation?.length !== 2 || !t.translation.every(Number.isFinite)) return null
            const [dx, dy] = rotatedCentre(c, t.rotation)
            disks.push({ x: t.translation[0] + dx, y: t.translation[1] + dy, r: c.r })
            counts.set(c.id, (counts.get(c.id) || 0) + 1)
        }
        disksByLayout.push(disks)
    }
    for (const [id, demand] of plan.fixed) if ((counts.get(id) || 0) !== demand) return null
    const work = { left: WORK_LIMIT }
    let added = 0
    const layouts = original.map((layout, rank) => {
        const bin = payload.instance?.bins?.find(b => b.id === layout.container_id)
        if (!bin || !work.left || added >= room) return layout
        const sheet = boundary(bin.shape?.data)
        if (!sheet) return layout
        const placements = []
        const disks = disksByLayout[rank]
        while (added < room && work.left >= sheet.cost + disks.length) {
            const site = pocket(sheet, disks, margin, minimum, work)
            if (!site) break
            // Among the sizes that fit, serve the least supplied proportion first.
            const fitting = candidates.filter(c => c.r <= site.r).sort((a, b) =>
                (counts.get(a.id) || 0) / plan.propById.get(a.id) - (counts.get(b.id) || 0) / plan.propById.get(b.id)
                || b.r - a.r || a.id - b.id)
            const c = fitting[0]
            const [dx, dy] = rotatedCentre(c, c.rotation)
            placements.push({ item_id: c.id, transformation: { rotation: c.rotation, translation: [site.x - dx, site.y - dy] } })
            disks.push({ x: site.x, y: site.y, r: c.r })
            counts.set(c.id, (counts.get(c.id) || 0) + 1)
            added++
        }
        return placements.length ? { ...layout, placed_items: [...layout.placed_items, ...placements] } : layout
    })
    return added ? { alt: { ...alt, solution: { ...alt.solution, layouts } }, added } : null
}
