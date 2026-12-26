import { enginePlacedById, realSheetDims, sheetDims } from './localBridge'
import { bbox, isAxisRect, rotatedBbox } from './structureClient'
import { REPACK_MAX_PARTS } from './sheetRepack'
import { packSeries } from './seriesRepack'
import { ringArea } from '../utils/sheetShape'

// Keep a small reserve for the conversion to engine floats and DXF coordinates.
const RESERVE_MM = 0.05

function canRepack(payload, limit) {
    const bin = payload.instance?.bins?.[0]
    if (payload.problem !== 'bpp' || payload.instance?.bins?.length !== 1 ||
        payload.stockPriority || payload.shapedSheets?.length || payload.requestedEdge < 0 ||
        payload.meta || payload.maxFill || payload.touchingCircleLayouts || payload.leadInReserve?.length ||
        payload.polylineArcs || !Number.isSafeInteger(limit) || limit < 1 ||
        !Number.isSafeInteger(bin?.stock) || bin.stock < limit || bin.shape?.data?.inner?.length ||
        !isAxisRect(bin.shape.data.outer)) return false
    return payload.parts.every(p => !p.block && !p.holes?.length && Number.isSafeInteger(p.count) && p.count > 0)
}

// Cheap gate on the UI thread. The worker alone inspects source geometry,
// constructs a plan and verifies the exported cuts. Never drop a direction.
export function canTryDirectSeries(payload) {
    const config = payload?.engineConfig
    const bin = payload?.instance?.bins?.[0]
    if (!Array.isArray(payload?.parts) || payload.parts.length < 2 || payload.hasHoles ||
        !Array.isArray(config?.biases) || config.biases.length !== 1 ||
        !['left', 'bottom', 'balanced'].includes(config.biases[0]) ||
        (config.n_alternatives ?? 1) !== 1 || !Array.isArray(bin?.shape?.data?.outer) ||
        !Number.isSafeInteger(bin.stock) || bin.stock < 2 || !canRepack(payload, bin.stock)) return false
    const ids = new Set()
    let total = 0
    for (const p of payload.parts) {
        if (p.id == null || ids.has(String(p.id)) || !Array.isArray(p.coords) ||
            p.coords.length < 3 || p.coords.length > 16 || !p.rotations?.length ||
            !p.rotations.every(a => Number.isFinite(a) && a % 90 === 0)) return false
        ids.add(String(p.id))
        total += p.count
    }
    return Number.isSafeInteger(total) && total >= 200 && total >= 4 * payload.parts.length
}

// Translate first to avoid subtracting large, nearly equal cross products
// on drawings whose origin is far outside the part.
function localArea(ring) {
    const [x0, y0] = ring[0]
    return ringArea(ring.map(([x, y]) => [x - x0, y - y0]))
}

// For each cut, a disk of radius half the requested gap can be added
// without overlapping the expanded neighbours. Brunn–Minkowski gives
// sqrt(expanded area) >= sqrt(area) + radius * sqrt(pi). The expanded
// sheet is enclosed by a rectangle widened by the gap on both axes.
// Only use original, unsimplified outlines and round conservatively.
function directLimit(payload) {
    const gap = payload.requestedSpace
    if (!Number.isFinite(gap) || gap < 0 || gap !== (payload.engineConfig.min_item_separation ?? 0)) return 0
    const edge = payload.requestedEdge ?? gap
    const [w, h] = realSheetDims(payload, 0)
    const width = w - 2 * edge, height = h - 2 * edge
    if (!Number.isFinite(edge) || !(width > 0 && height > 0)) return 0
    let material = 0, boxes = 0, expanded = 0
    for (const p of payload.parts) {
        const source = payload.cutSources?.[p.file_slug]?.parts
        if (source?.length !== 1 || source[0].holes?.length) return 0
        const ring = source[0].coordinates
        if (!Array.isArray(ring) || ring.length !== p.coords.length) return 0
        const area = localArea(ring)
        if (!(area > 0) || !Number.isFinite(area) || Math.abs(area - localArea(p.coords)) > 1e-8 * area) return 0
        const [x0, y0, x1, y1] = bbox(ring)
        boxes += (x1 - x0) * (y1 - y0) * p.count
        material += area * p.count
        expanded += (Math.sqrt(area) + gap * Math.sqrt(Math.PI) / 2) ** 2 * p.count
    }
    const stock = payload.instance.bins[0].stock
    const coverage = material / (width * height)
    const lower = Math.ceil(expanded / ((width + gap) * (height + gap)) - 1e-8)
    if (lower > stock) return 0
    // Ordinarily require the area bound and at least 85% usable coverage.
    // A dense rectangular grid can still waste a sheet. Only accept 95%
    // without matching the bound if the outlines must interlock: their
    // combined bounding boxes exceed the usable area of the proposed stock.
    const interlocked = Math.ceil(boxes / (width * height) - 1e-8) - 1
    const dense = Math.min(interlocked, Math.floor(coverage / 0.95))
    return Math.min(stock, Math.floor(coverage / 0.85), Math.max(lower, dense))
}

// Start from the original outlines, in engine coordinates.
function seriesCandidate(payload, limit, bias = 'left') {
    const bin = payload.instance.bins[0]
    const parts = []
    for (const p of payload.parts) {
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

// At most eight groups, each a single bounded search. Only the local
// neighbourhood has to fit in one mask, not the entire order.
const TAIL_SHEETS = 5

function tailCandidate(payload, plan, bias, target) {
    const original = plan.result?.alternatives?.[0]?.solution?.layouts
    if (!Array.isArray(original) || original.length < 3 || original.length !== plan.alternatives[0].layoutCount) return null
    const saving = original.length - target
    if (saving >= TAIL_SHEETS) return null
    const areas = new Map(payload.parts.map(p => [String(p.id), ringArea(p.coords)]))
    const sheets = []
    for (const layout of original) {
        if ((layout.container_id ?? 0) !== 0 || !layout.placed_items?.length) return null
        const area = layout.placed_items.reduce((a, pi) => a + areas.get(String(pi.item_id)), 0)
        if (!(area > 0)) return null
        sheets.push({ index: sheets.length, area, layout })
    }
    const [width, height] = sheetDims(payload, 0)
    const sparse = [...sheets].sort((a, b) => a.area - b.area || b.index - a.index)
    const options = []
    for (let n = saving + 1; n <= TAIL_SHEETS && n < sheets.length; n++) {
        for (const group of [sheets.slice(-n), sparse.slice(0, n)]) {
            if (group.reduce((n, s) => n + s.layout.placed_items.length, 0) > REPACK_MAX_PARTS) continue
            const area = group.reduce((a, s) => a + s.area, 0)
            const potential = n - Math.ceil(area / (width * height))
            if (potential >= saving) options.push({ group, potential })
        }
    }
    // Prefer a larger possible saving, then disturb fewer sheets.
    options.sort((a, b) => b.potential - a.potential || a.group.length - b.group.length)
    const seen = new Set()
    for (const { group } of options) {
        const counts = enginePlacedById({ solution: { layouts: group.map(s => s.layout) } })
        const parts = payload.parts.filter(p => counts.has(String(p.id)))
            .map(p => ({ ...p, count: counts.get(String(p.id)) }))
        const key = JSON.stringify(parts.map(p => [p.id, p.count]))
        if (seen.has(key)) continue
        seen.add(key)
        const alt = seriesCandidate({ ...payload, parts }, group.length - saving, bias)
        if (!alt) continue

        // The incumbent has already passed layoutsToRealFrame. Keep its
        // original Y axis and both translations, without adding the edge
        // shift again. Only the new sheets are in the engine frame.
        const keep = sheets.filter(s => !group.includes(s)).map(({ layout }) => ({
            container_id: 0, edgeReal: true,
            placed_items: layout.placed_items.map(({ item_id, transformation }) => ({
                item_id, transformation: { ...transformation, translation: [...transformation.translation] },
            })),
        }))
        const layouts = [...keep, ...alt.solution.layouts]
        return { ...alt, tailRepacked: true,
            solution: { layouts, cost: layouts.length * (payload.instance.bins[0].cost ?? 1) } }
    }
    return null
}

async function checkedPlan(payload, plan, assemble, alt, limit, requested) {
    const next = await assemble({ ...plan.result, alternatives: [alt] })
    const improved = next.alternatives[0]
    const report = improved?.report
    if (next.cutExportError || next.allAlternativesInvalid || next.placed !== requested ||
        !improved || improved.layoutCount > limit || report?.unplaced !== 0 ||
        improved.dxfs?.length !== improved.layoutCount || next.liveLayout?.bins !== improved.layoutCount ||
        next.jobSheets?.[0]?.length !== improved.layoutCount || report.verifyStatus !== 'measured' ||
        report.insideSheet !== true || report.overlapFree !== true || report.spacingOk !== true ||
        report.edgeOk === false || report.duplicatePoses || report.holesOverflow ||
        report.cutClearance?.status !== 'measured') return null
    const counts = enginePlacedById(next.result.alternatives[0])
    return payload.parts.every(p => counts.get(String(p.id)) === p.count) ? next : null
}

// Rebuild the proposed replacement in isolation. A failed geometry check or
// cut export must leave every artifact of the incumbent available.
export async function tryRepack(payload, plan, assemble) {
    const best = plan.alternatives[0]
    const direct = plan.directSeries === true
    const failed = direct || plan.cutExportError || plan.allAlternativesInvalid
    if (!failed && (!best || best.strategy === 'grid' || !Number.isInteger(best.report?.unplaced))) return plan
    try {
        if (payload?.problem !== 'bpp') return plan
        const requested = payload.parts.reduce((n, p) => n + p.count, 0)
        const repair = failed || best.report.unplaced > 0
        if (!Number.isSafeInteger(requested) || (repair && requested <= REPACK_MAX_PARTS) ||
            (!failed && plan.placed + best.report.unplaced !== requested)) return plan
        if (direct && !canTryDirectSeries(payload)) return plan
        const limit = direct ? directLimit(payload) : repair ? payload.instance?.bins?.[0]?.stock : best.layoutCount - 1
        if (!limit || !canRepack(payload, limit)) return plan
        const bias = best?.strategy ?? payload.engineConfig?.biases?.[0]
        const global = seriesCandidate(payload, limit, bias)
        let next = null
        if (!repair) {
            try {
                const target = global ? global.solution.layouts.length - 1 : limit
                const tail = tailCandidate(payload, plan, bias, target)
                if (tail) next = await checkedPlan(payload, plan, assemble, tail, target, requested)
            } catch (error) {
                console.warn('[local] tail repack failed', error)
            }
        }
        if (!next && global) next = await checkedPlan(payload, plan, assemble, global, limit, requested)
        if (!next) return plan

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
            alternatives: [next.alternatives[0], ...plan.alternatives.slice(1)],
            jobSheets: [next.jobSheets[0], ...plan.jobSheets.slice(1)],
        }
    } catch (error) {
        console.warn('[local] sheet repack failed', error)
    }
    return plan
}
