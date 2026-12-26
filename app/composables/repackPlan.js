import { enginePlacedById, sheetDims } from './localBridge'
import { bbox, isAxisRect, rotatedBbox } from './structureClient'
import { repackSheets, REPACK_MAX_PARTS } from './sheetRepack'
import { contourPairs } from './contourPairs'

// Keep a small reserve for the conversion to engine floats and DXF coordinates.
const RESERVE_MM = 0.05

// Start from the original outlines. The incumbent's translations have already
// been shifted into the real sheet frame and must never be shifted again.
function candidate(payload, limit, bias) {
    const bin = payload.instance?.bins?.[0]
    if (payload.problem !== 'bpp' || payload.instance?.bins?.length !== 1 ||
        payload.stockPriority || payload.shapedSheets?.length || payload.requestedEdge < 0 ||
        payload.meta || payload.maxFill || payload.touchingCircleLayouts || payload.leadInReserve?.length ||
        payload.polylineArcs || bin.stock < limit || bin.shape?.data?.inner?.length ||
        !isAxisRect(bin.shape.data.outer)) return null

    const parts = []
    for (const p of payload.parts) {
        if (p.block || p.holes?.length || !Number.isInteger(p.count) || p.count < 1 ||
            parts.length + p.count > REPACK_MAX_PARTS) return null
        const angles = p.rotations?.length ? p.rotations : [0]
        const quarter = angles.filter(a => Number.isFinite(a) && a % 90 === 0)
        if (!quarter.length) return null
        const base = quarter[0]
        const other = quarter.find(a => (a - base) % 180 !== 0)
        const bounds = bbox(p.coords)
        const [x0, y0, x1, y1] = rotatedBbox(bounds, base)
        const part = { id: p.id, bounds, base, other, width: x1 - x0, height: y1 - y0, turn: other != null,
            coords: p.coords, rotations: quarter }
        for (let i = 0; i < p.count; i++) parts.push(part)
    }

    const [width, height] = sheetDims(payload, 0)
    const gap = payload.engineConfig.min_item_separation ?? 0
    const margin = gap + RESERVE_MM
    const clearance = gap + 2 * RESERVE_MM
    const pack = pairs => repackSheets(parts, width - 2 * margin, height - 2 * margin, clearance, limit, bias, pairs)
    let sheets = pack()
    if (!sheets) {
        const pairs = contourPairs(parts, clearance)
        if (pairs.length) sheets = pack(pairs)
    }
    if (!sheets) return null
    const layouts = sheets.map(sheet => ({
        container_id: 0,
        placed_items: sheet.map(({ index, x, y, turned, rotation: pairedAngle }) => {
            const p = parts[index]
            const rotation = pairedAngle ?? (turned ? p.other : p.base)
            const [left, bottom] = rotatedBbox(p.bounds, rotation)
            const translation = [x + margin - left, y + margin - bottom]
            return { item_id: p.id, transformation: { rotation, translation } }
        }),
    }))
    return { bias, rank: 0, solution: { layouts, cost: layouts.length * (bin.cost ?? 1) } }
}

// Rebuild the proposed replacement in isolation. A failed geometry check or
// cut export must leave every artifact of the incumbent available.
export async function tryRepack(payload, plan, assemble) {
    const best = plan.alternatives[0]
    if (!best || best.layoutCount < 2 || best.strategy === 'grid' || best.report?.unplaced !== 0 ||
        plan.cutExportError || plan.allAlternativesInvalid || plan.placed > REPACK_MAX_PARTS) return plan
    try {
        const alt = candidate(payload, best.layoutCount - 1, best.strategy)
        if (!alt) return plan
        const next = await assemble({ ...plan.result, alternatives: [alt] })
        const improved = next.alternatives[0]
        const report = improved?.report
        if (next.cutExportError || next.allAlternativesInvalid || next.placed !== plan.placed ||
            !improved || improved.layoutCount >= best.layoutCount || report?.unplaced !== 0 ||
            improved.dxfs?.length !== improved.layoutCount || next.liveLayout?.bins !== improved.layoutCount ||
            next.jobSheets?.[0]?.length !== improved.layoutCount || report.verifyStatus !== 'measured' ||
            report.insideSheet !== true || report.overlapFree !== true || report.spacingOk !== true ||
            report.edgeOk === false || report.duplicatePoses || report.holesOverflow ||
            report.cutClearance?.status !== 'measured') return plan
        const counts = enginePlacedById(next.result.alternatives[0])
        if (payload.parts.some(p => counts.get(String(p.id)) !== p.count)) return plan

        // Keep the other directions, in the same order as their DXFs and jobs.
        return {
            ...plan, liveLayout: next.liveLayout,
            result: { ...plan.result, alternatives: [next.result.alternatives[0], ...plan.result.alternatives.slice(1)] },
            alternatives: [improved, ...plan.alternatives.slice(1)],
            jobSheets: [next.jobSheets[0], ...plan.jobSheets.slice(1)],
        }
    } catch (error) {
        console.warn('[local] sheet repack failed', error)
    }
    return plan
}
