import { enginePlacedById, sheetDims } from './localBridge'
import { bbox, isAxisRect, rotatedBbox } from './structureClient'
import { REPACK_MAX_PARTS } from './sheetRepack'
import { packSeries } from './seriesRepack'

// Keep a small reserve for the conversion to engine floats and DXF coordinates.
const RESERVE_MM = 0.05

// Start from the original outlines. The incumbent's translations have already
// been shifted into the real sheet frame and must never be shifted again.
function seriesCandidate(payload, limit, bias = 'left') {
    const bin = payload.instance?.bins?.[0]
    if (payload.problem !== 'bpp' || payload.instance?.bins?.length !== 1 ||
        payload.stockPriority || payload.shapedSheets?.length || payload.requestedEdge < 0 ||
        payload.meta || payload.maxFill || payload.touchingCircleLayouts || payload.leadInReserve?.length ||
        payload.polylineArcs || !Number.isSafeInteger(limit) || limit < 1 ||
        !Number.isSafeInteger(bin?.stock) || bin.stock < limit || bin.shape?.data?.inner?.length ||
        !isAxisRect(bin.shape.data.outer)) return null

    const parts = []
    for (const p of payload.parts) {
        if (p.block || p.holes?.length || !Number.isSafeInteger(p.count) || p.count < 1) return null
        const angles = p.rotations?.length ? p.rotations : [0]
        const quarter = angles.filter(a => Number.isFinite(a) && a % 90 === 0)
        if (!quarter.length) return null
        const base = quarter[0]
        const other = quarter.find(a => (a - base) % 180 !== 0)
        const bounds = bbox(p.coords)
        const [x0, y0, x1, y1] = rotatedBbox(bounds, base)
        parts.push({ id: p.id, count: p.count, bounds, base, other, width: x1 - x0, height: y1 - y0,
            turn: other != null, coords: p.coords, rotations: quarter })
    }

    const [width, height] = sheetDims(payload, 0)
    const gap = payload.engineConfig.min_item_separation ?? 0
    const margin = gap + RESERVE_MM
    const clearance = gap + 2 * RESERVE_MM
    const series = packSeries(parts, width - 2 * margin, height - 2 * margin, clearance, limit, bias)
    if (!series) return null
    const layout = sheet => ({
        container_id: 0,
        placed_items: sheet.map(({ part: p, x, y, turned, rotation: pairedAngle }) => {
            const rotation = pairedAngle ?? (turned ? p.other : p.base)
            const [left, bottom] = rotatedBbox(p.bounds, rotation)
            const translation = [x + margin - left, y + margin - bottom]
            return { item_id: p.id, transformation: { rotation, translation } }
        }),
    })
    const layouts = []
    for (const { copies, sheets } of series) {
        for (let i = 0; i < copies; i++) {
            for (const sheet of sheets) layouts.push(layout(sheet))
        }
    }
    return { bias, rank: 0, solution: { layouts, cost: layouts.length * (bin.cost ?? 1) } }
}

// Rebuild the proposed replacement in isolation. A failed geometry check or
// cut export must leave every artifact of the incumbent available.
export async function tryRepack(payload, plan, assemble) {
    const best = plan.alternatives[0]
    const failed = plan.cutExportError || plan.allAlternativesInvalid
    if (!failed && (!best || best.strategy === 'grid' || !Number.isInteger(best.report?.unplaced))) return plan
    try {
        if (payload?.problem !== 'bpp') return plan
        const requested = payload.parts.reduce((n, p) => n + p.count, 0)
        const repair = failed || best.report.unplaced > 0
        if (!Number.isSafeInteger(requested) || (repair && requested <= REPACK_MAX_PARTS) ||
            (!failed && plan.placed + best.report.unplaced !== requested)) return plan
        const limit = repair ? payload.instance?.bins?.[0]?.stock : best.layoutCount - 1
        const alt = seriesCandidate(payload, limit, best?.strategy ?? payload.engineConfig?.biases?.[0])
        if (!alt) return plan
        const next = await assemble({ ...plan.result, alternatives: [alt] })
        const improved = next.alternatives[0]
        const report = improved?.report
        if (next.cutExportError || next.allAlternativesInvalid || next.placed !== requested ||
            !improved || improved.layoutCount > limit || report?.unplaced !== 0 ||
            improved.dxfs?.length !== improved.layoutCount || next.liveLayout?.bins !== improved.layoutCount ||
            next.jobSheets?.[0]?.length !== improved.layoutCount || report.verifyStatus !== 'measured' ||
            report.insideSheet !== true || report.overlapFree !== true || report.spacingOk !== true ||
            report.edgeOk === false || report.duplicatePoses || report.holesOverflow ||
            report.cutClearance?.status !== 'measured') return plan
        const counts = enginePlacedById(next.result.alternatives[0])
        if (payload.parts.some(p => counts.get(String(p.id)) !== p.count)) return plan

        if (failed) return next
        if (repair) {
            // A partial first direction can coexist with complete ones.
            // Keep the latter and their exports at matching ranks.
            for (let i = 1; i < plan.alternatives.length; i++) {
                const other = plan.alternatives[i]
                if (other.report?.unplaced !== 0 || !other.layoutCount ||
                    other.dxfs?.length !== other.layoutCount || plan.jobSheets[i]?.length !== other.layoutCount ||
                    !plan.result.alternatives[i]) continue
                next.alternatives.push({ ...other, altId: next.alternatives.length })
                next.result.alternatives.push(plan.result.alternatives[i])
                next.jobSheets.push(plan.jobSheets[i])
            }
            return next
        }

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
