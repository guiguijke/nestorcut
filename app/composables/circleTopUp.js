import { diskBoundary, sheetClearance } from '../utils/diskBoundary.js'
import { packCircleGridAndRing } from './roundSheetPacking.js'

// Find empty disks on already opened sheets. At a sampled point the signed
// clearance is 1-Lipschitz. Adding the half-diagonal bounds every centre in
// that cell, even with holes, a concave outline or several disk diameters.
const WORK_LIMIT = 2_000_000
const PRECISION_MM = 0.02
const EXPORT_ALLOWANCE_MM = 0.001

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

// Compete with the ordinary search only for one round, unblemished sheet.
// The inscribed radius comes from the actual segments (not the nominal
// diameter); the last pass checks each exact circle against those same edges.
export async function roundSheetCandidate(payload, plan, shouldStop = () => false) {
    const shapes = payload.maxFill?.circles
    const bins = payload.instance?.bins
    if (!shapes || !plan.ranked || plan.exact || plan.fixed.size !== 1 || plan.fiches.length !== 2
        || plan.fiches.some(f => f.itemIds.length !== 1) || bins?.length !== 1
        || payload.stockPriority || payload.meta || plan.blocks?.length) return null
    const [bin] = bins
    const shift = payload.edgeShift ?? 0
    const gap = payload.requestedSpace ?? payload.engineConfig?.min_item_separation
    const edge = payload.requestedEdge ?? gap
    if (![gap, edge, shift].every(Number.isFinite) || gap < 0 || edge < 0
        || Math.abs(edge - gap - shift) > 1e-8 || shouldStop()) return null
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
    const placed = []
    for (const [i, d] of disks.entries()) {
        const x = cx + d.x, y = cy + d.y
        if (sheetClearance(sheet, x, y) - d.r < edge + EXPORT_ALLOWANCE_MM) return null
        for (let j = 0; j < i; j++) {
            const p = disks[j]
            if (Math.hypot(d.x - p.x, d.y - p.y) - p.r - d.r < gap + EXPORT_ALLOWANCE_MM) return null
        }
        const c = shapes[d.id], [dx, dy] = rotatedCentre(c, c.rotation)
        placed.push({ item_id: c.id, transformation: { rotation: c.rotation, translation: [x - dx - shift, y - dy - shift] } })
    }
    return { container_id: bin.id, placed_items: placed }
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
