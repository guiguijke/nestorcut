import { validateManualPlan } from './manualPacking.js'

// Verify the final transforms, after grid, hole and residual passes. Use
// the pre-simplification drawing, with 0.01 mm flattening per contour
// plus a reserve for rounding. A block can contain several actual cuts.
export function verifyArcClearance(payload, art) {
    const v = art?.report?.verify
    if (v?.insideSheet !== true || v.overlapFree !== true || v.spacingOk !== true
        || v.edgeOk === false || v.duplicatePoses || v.verifyStatus === 'skipped'
        || !art.containers?.length) return false
    const parts = {}, refs = new Map()
    let count = 0
    for (const p of payload.parts) {
        const raw = payload.cutSources?.[p.file_slug]
        if (!p.count) continue
        if (!raw || !(raw.tol >= 0 && raw.tol <= 0.01)) return false
        const ids = []
        for (const piece of p.blockParts || [p]) {
            if (!piece.handles?.length) return false
            const source = raw.parts.find(q => q.handles.length === piece.handles.length
                && q.handles.every((h, i) => h === piece.handles[i]))
            if (!source?.coordinates?.length) return false
            const id = String(count++)
            ids.push(id)
            parts[id] = { coords: source.coordinates, holes: source.holes, angles: null }
        }
        refs.set(String(p.id), ids)
    }
    const sheets = []
    let drawn = 0
    for (const container of art.containers) {
        const items = []
        for (const t of container.transforms) {
            const ids = refs.get(String(t.item_id))
            if (!ids?.length) return false
            for (const id of ids) {
                items.push({ key: String(drawn++), id, angle: t.angle, x: t.x, y: t.y })
            }
        }
        if (!items.length) return false
        sheets.push({ width: container.bin_width, height: container.bin_height, items })
    }
    const space = payload.requestedSpace ?? 0
    const edge = payload.requestedEdge ?? space
    return validateManualPlan({
        parts, sheets, space: space + 0.021, edge: edge + 0.021, fillHoles: true,
    }).ok
}
