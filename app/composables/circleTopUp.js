import { diskBoundary, sheetClearance } from '../utils/diskBoundary.js'
import { packCircleGridAndRing } from './roundSheetPacking.js'
import { MAX_RELAXATION_DISKS, packDisks } from './diskRelaxation.js'

// Find empty disks on already opened sheets. At a sampled point the signed
// clearance is 1-Lipschitz. Adding the half-diagonal bounds every centre in
// that cell, even with holes, a concave outline or several disk diameters.
const WORK_LIMIT = 2_000_000
const PRECISION_MM = 0.02
const EXPORT_ALLOWANCE_MM = 0.001

// Keep the best tested feasible centre when the deterministic budget expires.
function pocket(sheet, disks, margin, minimum, work, { edge = margin, fit = Infinity, shouldStop } = {}) {
    const h = Math.max(sheet.maxX - sheet.minX, sheet.maxY - sheet.minY) / 2
    let cells = [[(sheet.minX + sheet.maxX) / 2, (sheet.minY + sheet.maxY) / 2]]
    let best = null
    const cost = sheet.cost + disks.length
    const threshold = () => Math.max(minimum, Math.min(fit, (best?.r || 0) + PRECISION_MM))
    for (let half = h; cells.length && half > 0; half /= 2) {
        if (shouldStop?.()) return best
        const children = []
        for (const [x, y] of cells) {
            if (work.left < cost) return best
            work.left -= cost
            let r = sheetClearance(sheet, x, y) - edge
            for (const d of disks) r = Math.min(r, Math.hypot(x - d.x, y - d.y) - d.r - margin)
            if (r >= fit) return { x, y, r }
            if (r >= minimum && (!best || r > best.r)) best = { x, y, r }
            const upper = r + half * Math.SQRT2
            if (half > PRECISION_MM / 2 && upper >= threshold()) {
                children.push([x, y, upper])
            }
        }
        children.sort((a, b) => b[2] - a[2])
        cells = []
        for (const [x, y, upper] of children) {
            if (upper < threshold()) break
            for (const sx of [-1, 1]) for (const sy of [-1, 1]) cells.push([x + sx * half / 2, y + sy * half / 2])
        }
    }
    return best
}

function rotatedCentre(circle, rotation) {
    const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
    return [c * circle.x - s * circle.y, s * circle.x + c * circle.y]
}

// Coordinates and boundary of the sheet as delivered, before the engine offset.
function roundStock(payload) {
    const bins = payload.instance?.bins
    if (bins?.length !== 1 || payload.stockPriority || payload.meta) return null
    const [bin] = bins
    const shift = payload.edgeShift ?? 0
    const gap = payload.requestedSpace ?? payload.engineConfig?.min_item_separation
    const edge = payload.requestedEdge ?? gap
    if (![gap, edge, shift].every(Number.isFinite) || gap < 0 || edge < 0
        || Math.abs(edge - gap - shift) > 1e-8) return null
    const engineStock = bin.shape?.data
    const data = shift ? payload.sheetFrames?.[bin.id] : engineStock
    // Drawn defects can split the delivered shape or clip the offset stock.
    // Keep those jobs on the ordinary solver, even if the offset erased a hole.
    if (engineStock?.inner?.length || (shift && (!Array.isArray(data?.inner) || !diskBoundary(engineStock)))
        || data?.offsetLostAreaMm2 || payload.edgeAppliedMm != null
        || payload.shapedSheets?.some(s => s.id === bin.id && s.shape !== undefined)) return null
    if (bin.stock !== 1 || bin.shape?.type !== 'polygon' || data?.outer?.length < 12
        || data?.inner?.length || bin.zones?.length || bin.quality_zones?.length) return null
    const sheet = diskBoundary(data)
    if (!sheet) return null
    const cx = (sheet.maxX + sheet.minX) / 2, cy = (sheet.maxY + sheet.minY) / 2
    const radius = sheetClearance(sheet, cx, cy)
    if (!(radius > 0) || data.outer.some(([x, y]) => Math.hypot(x - cx, y - cy) > 1.02 * radius)) return null
    return { bin, shift, gap, edge, sheet, cx, cy, radius }
}

// Compete with the ordinary search only for one round, unblemished sheet.
// The inscribed radius comes from the actual segments (not the nominal
// diameter); the last pass checks each exact circle against those same edges.
export async function roundSheetCandidate(payload, plan, shouldStop = () => false) {
    const shapes = payload.maxFill?.circles
    if (!shapes || !plan.ranked || plan.exact || plan.fixed.size !== 1 || plan.fiches.length !== 2
        || plan.fiches.some(f => f.itemIds.length !== 1) || plan.blocks?.length || shouldStop()) return null
    const stock = roundStock(payload)
    if (!stock) return null
    const { gap, edge, radius } = stock
    const [[coreId, count]] = plan.fixed
    const [rim, filler] = plan.fiches.map(f => shapes[f.itemIds[0]]).sort((a, b) => b?.r - a?.r)
    const core = shapes[coreId]
    if (![core, rim, filler].every(c => c && [c.r, c.x, c.y, c.rotation].every(Number.isFinite) && c.r > 0)
        || core.r <= rim.r || rim.r <= filler.r) return null
    const disks = await packCircleGridAndRing({ radius, gap: gap + 2 * EXPORT_ALLOWANCE_MM,
        edge: edge + 2 * EXPORT_ALLOWANCE_MM, core, count, rim, filler,
        minRim: plan.propById.get(rim.id), minFiller: plan.propById.get(filler.id), shouldStop })
    if (!disks) return null
    for (const [id, ratio] of plan.propById) if (disks.filter(d => d.id === id).length < ratio) return null
    return diskLayout(stock, shapes, disks)
}

function diskLayout(stock, shapes, disks) {
    const { bin, shift, cx, cy } = stock
    const absolute = disks.map(d => ({ id: d.id, x: cx + d.x, y: cy + d.y, r: shapes[d.id].r }))
    if (!validDisks(stock, absolute, EXPORT_ALLOWANCE_MM)) return null
    const placed = absolute.map(d => {
        const c = shapes[d.id], [dx, dy] = rotatedCentre(c, c.rotation)
        return { item_id: c.id, transformation: { rotation: c.rotation, translation: [d.x - dx - shift, d.y - dy - shift] } }
    })
    return { container_id: bin.id, placed_items: placed }
}

// Solve a complete demand in the real sheet frame. A failed search is never a
// proof of infeasibility: the ordinary engine remains available to both modes.
export async function relaxedDiskLayout(payload, demands, shouldStop) {
    const shapes = payload.fixedCircles ?? payload.maxFill?.circles
    if (!shapes || !(payload.requestedSpace > 0) || payload.engineConfig?.biases?.length !== 1) return null
    const stock = roundStock(payload)
    if (!stock || !circularOutline(stock.sheet)) return null
    const copies = []
    for (const [id, count] of demands) {
        if (!Number.isSafeInteger(count) || count < 0 || count > MAX_RELAXATION_DISKS - copies.length) return null
        if (!count) continue
        const c = shapes[id]
        if (!c || c.id !== id || ![c.x, c.y, c.r, c.rotation].every(Number.isFinite) || c.r <= 0) return null
        for (let j = 0; j < count; j++) copies.push(c)
    }
    if (!copies.some(c => c.r !== copies[0].r)) return null
    // The polygon report deducts the curve reserve both between pieces and
    // at the sheet edge. Keep it even though the disks themselves are exact.
    const gap = Math.max(stock.gap, payload.engineConfig.min_item_separation ?? 0)
    const edge = stock.edge + (gap - stock.gap)
    const points = await packDisks({
        radii: copies.map(c => c.r), radius: stock.radius - edge - 2 * EXPORT_ALLOWANCE_MM,
        gap: gap + 2 * EXPORT_ALLOWANCE_MM, shouldStop,
    })
    if (!points || points.length !== copies.length || shouldStop()) return null
    return diskLayout({ ...stock, gap, edge }, shapes, points.map((p, i) => ({ id: copies[i].id, x: p.x, y: p.y })))
}

// This repair is quadratic per projection sweep. Larger layouts keep their
// ordinary search result. Each original centre stays inside a small disk
// around its starting point, even when several neighbours share a contact.
export const MAX_REPAIR_DISKS = 48
const MAX_REPAIR_PAIR_CHECKS = 450_000

// Imported circles may have an odd number of chords and rounded vertices.
// Their bounding-box centre can be asymmetric. Fit three separated points
// and check every vertex to exclude an ellipse or a locally clipped circle.
function circularOutline(sheet) {
    const ring = sheet.edges[0], a = ring[0]
    const b = ring[Math.floor(ring.length / 3)], c = ring[Math.floor(2 * ring.length / 3)]
    const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y
    const det = 2 * (bx * cy - by * cx)
    if (!det) return false
    const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy
    const x = (b2 * cy - c2 * by) / det, y = (bx * c2 - cx * b2) / det
    const r = Math.hypot(x, y)
    return ring.every(p => Math.abs(Math.hypot(p.x - a.x - x, p.y - a.y - y) - r) <= EXPORT_ALLOWANCE_MM)
}

function repairStock(payload, plan) {
    const shapes = payload.maxFill?.circles
    if (!shapes || plan.exact || plan.blocks?.length || plan.fiches?.length !== 1
        || plan.fiches[0].itemIds.length !== 1 || !plan.fixed?.size) return null
    const fixedCount = [...plan.fixed.values()].reduce((sum, n) => sum + n, 0)
    if (fixedCount < 1 || fixedCount > MAX_REPAIR_DISKS) return null
    for (const id of [...plan.fixed.keys(), ...plan.propById.keys()]) {
        const c = shapes[id]
        if (!c || c.id !== id || ![c.x, c.y, c.r, c.rotation].every(Number.isFinite) || c.r <= 0) return null
    }
    const stock = roundStock(payload)
    return stock && circularOutline(stock.sheet) ? stock : null
}

export function canRepairFixedCircles(payload, plan) {
    return Boolean(repairStock(payload, plan))
}

function validDisks(stock, disks, allowance) {
    for (const [i, a] of disks.entries()) {
        if (!(sheetClearance(stock.sheet, a.x, a.y) - a.r >= stock.edge + allowance)) return false
        for (let j = 0; j < i; j++) {
            const b = disks[j]
            if (!(Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r >= stock.gap + allowance)) return false
        }
    }
    return true
}

// Project violated pair distances, the inscribed stock, and the movement
// limits in turn. Use a little more clearance than the final acceptance test
// so that convergence need not reach exact tangency in floating point.
function relaxInsertion(stock, trial, original, maxMove, shouldStop) {
    const n = trial.length
    const steps = Math.min(1200, Math.floor(MAX_REPAIR_PAIR_CHECKS / (n * (n - 1) / 2)))
    const gap = stock.gap + 2 * EXPORT_ALLOWANCE_MM
    const edge = stock.edge + 2 * EXPORT_ALLOWANCE_MM
    for (let step = 0; step < steps; step++) {
        if (step % 16 === 0 && shouldStop?.()) break
        let worst = 0
        for (let i = 0; i < n; i++) {
            const a = trial[i]
            for (let j = 0; j < i; j++) {
                const b = trial[j], dx = a.x - b.x, dy = a.y - b.y
                const required = a.r + b.r + gap
                const squared = dx * dx + dy * dy
                if (squared >= required * required) continue
                const distance = Math.sqrt(squared)
                if (!distance) return false
                const overlap = required - distance, scale = overlap / (2 * distance)
                a.x += dx * scale
                a.y += dy * scale
                b.x -= dx * scale
                b.y -= dy * scale
                worst = Math.max(worst, overlap)
            }
        }
        for (let i = 0; i < n; i++) {
            const a = trial[i], dx = a.x - stock.cx, dy = a.y - stock.cy
            const radius = stock.radius - edge - a.r
            if (radius < 0) return false
            const distance = Math.hypot(dx, dy)
            if (distance > radius) {
                a.x = stock.cx + dx * radius / distance
                a.y = stock.cy + dy * radius / distance
                worst = Math.max(worst, distance - radius)
            }
            if (i === original.length) continue
            const start = original[i], mx = a.x - start.x, my = a.y - start.y
            const moved = Math.hypot(mx, my)
            if (moved > maxMove) {
                a.x = start.x + mx * maxMove / moved
                a.y = start.y + my * maxMove / moved
                worst = Math.max(worst, moved - maxMove)
            }
        }
        if (worst < EXPORT_ALLOWANCE_MM / 4) break
    }
    return validDisks(stock, trial, EXPORT_ALLOWANCE_MM)
}

/** Fill exactly one missing fixed copy without sacrificing a max-fill copy.
 * The incumbent and the returned alternative both use the engine frame. */
export function addMissingFixedCircle(payload, alt, plan, { shouldStop } = {}) {
    const layouts = alt?.solution?.layouts
    if (layouts?.length !== 1 || shouldStop?.()) return null
    const stock = repairStock(payload, plan)
    const [layout] = layouts
    const poses = layout.placed_items
    if (!stock || stock.bin.id !== layout.container_id || !poses?.length || poses.length >= MAX_REPAIR_DISKS) return null
    const shapes = payload.maxFill.circles, counts = new Map(), original = []
    for (const { item_id, transformation: t } of poses) {
        const c = shapes[item_id]
        if (!c || !(plan.fixed.has(item_id) || plan.propById.has(item_id))
            || !Number.isFinite(t?.rotation) || !Array.isArray(t.translation)
            || t.translation.length !== 2 || !t.translation.every(Number.isFinite)) return null
        const [dx, dy] = rotatedCentre(c, t.rotation)
        original.push({ x: t.translation[0] + dx + stock.shift, y: t.translation[1] + dy + stock.shift, r: c.r })
        counts.set(item_id, (counts.get(item_id) || 0) + 1)
    }
    let missing
    for (const [id, demand] of plan.fixed) {
        const deficit = demand - (counts.get(id) || 0)
        if (deficit === 0) continue
        if (deficit !== 1 || missing) return null
        missing = shapes[id]
    }
    if (!missing || !validDisks(stock, original, 0)) return null
    const maxMove = Math.min(missing.r, ...original.map(d => d.r)) / 8
    const site = pocket(stock.sheet, original, stock.gap + EXPORT_ALLOWANCE_MM,
        Math.max(0, missing.r - maxMove), { left: WORK_LIMIT },
        { edge: stock.edge + EXPORT_ALLOWANCE_MM, fit: missing.r, shouldStop })
    if (!site) return null
    const trial = [...original.map(d => ({ ...d })), { x: site.x, y: site.y, r: missing.r }]
    // The existing poses already pass the requested gap. An insertion with
    // its own export allowance needs no movement, even if an old pair touches.
    if (site.r < missing.r && (shouldStop?.() || !relaxInsertion(stock, trial, original, maxMove, shouldStop))) return null
    const placed = poses.map((p, i) => {
        const dx = trial[i].x - original[i].x, dy = trial[i].y - original[i].y
        if (dx === 0 && dy === 0) return p
        const t = p.transformation
        return { ...p, transformation: { ...t, translation: [t.translation[0] + dx, t.translation[1] + dy] } }
    })
    const last = trial[poses.length], [dx, dy] = rotatedCentre(missing, missing.rotation)
    placed.push({ item_id: missing.id, transformation: { rotation: missing.rotation,
        translation: [last.x - dx - stock.shift, last.y - dy - stock.shift] } })
    return { alt: { ...alt, solution: { ...alt.solution, layouts: [{ ...layout, placed_items: placed }] } }, added: 1 }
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
        const sheet = diskBoundary(bin.shape?.data)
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
