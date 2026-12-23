import { geoCanonicalDxf, geoImportFile } from './geometryClient'
import { normalizePolylineArcs } from '../utils/polylineArcs'
import { readDxfEntities, hasPolylineArc } from '../utils/dxfEntities'
import { checkExpandedContours, dxfPartCounts } from '../utils/dxfDiagnostics'

// Only operate on the millimetre working drawing. In particular do not
// interpret raw object coordinates, or change the sheet importer.
export async function expandPartArcs(source, { previous = null, initial = null } = {}) {
    const { bytes, changed } = normalizePolylineArcs(source)
    // Scaling an already converted drawing changes ARC radii, but no
    // polyline remains to trigger normalization. Recheck it all the same.
    if (!changed && !previous?.polylineArcs) return null
    // Canonicalization assigns new handles. Reimport that exact document:
    // neither the old handles nor those of the intermediate file may be used.
    const canonical = changed ? await geoCanonicalDxf(bytes) : bytes
    if (!(canonical instanceof Uint8Array)) throw new Error('unsupported_polyline_arc')
    const entities = readDxfEntities(canonical)
    if (!entities) throw new Error('unsupported_polyline_arc')
    const arcs = new Set()
    let segments = 0
    for (const [handle, group] of entities) {
        for (const e of group) {
            if (e.type !== 'ARC') continue
            // Same cumulative bound as normalizePolylineArcs, before the
            // worker allocates vertices for a potentially huge enlargement.
            const span = ((e.a1 - e.a0) % 360 + 360) % 360 || 360
            segments += Math.ceil(span * Math.PI / 180 * Math.sqrt(e.r / 0.08))
            if (e.bad || e.r < 0.01 || segments > 100000) throw new Error('unsupported_polyline_arc')
            arcs.add(handle)
        }
    }
    // A straight piece split from a mixed block can inherit the flag.
    if (changed && !arcs.size) throw new Error('unsupported_polyline_arc')
    if (arcs.size) {
        try { checkExpandedContours(canonical) } catch { throw new Error('unsupported_polyline_arc') }
    }
    const imported = await geoImportFile(canonical)
    if (imported?.refusal) return { imported, canonical }
    if (!imported?.parts?.length) throw new Error('unsupported_polyline_arc')
    if (initial) {
        // The chord-only import can miss a whole two-arc disk or opening.
        // Accept such gains, never the loss of an already visible contour.
        const before = dxfPartCounts(initial)
        const after = dxfPartCounts(imported)
        if (!before || after.parts < before.parts || after.holes < before.holes) throw new Error('unsupported_polyline_arc')
    }
    if (previous) {
        // A small opening may collapse without losing the enclosing part.
        // The importer can reorder parts, so compare sorted hole counts.
        const holes = parts => parts.map(p => p.holes?.length ?? 0).sort((a, b) => a - b).join(',')
        if (holes(imported.parts) !== holes(previous.parts)) throw new Error('unsupported_polyline_arc')
    }
    for (const part of imported.parts) {
        for (const h of part.handles) {
            const group = entities.get(h)
            if (group?.length !== 1 || group[0].bad || hasPolylineArc(group[0])) throw new Error('unsupported_polyline_arc')
            arcs.delete(h)
        }
    }
    if (arcs.size) throw new Error('unsupported_polyline_arc')
    return { imported, canonical }
}

// Older tabs and project archives can hold a chord-only preview. Build a
// new set of rings for this calculation without rewriting the stored file.
export async function prepareArcRecord(record) {
    if (!record?.dxfBytes) return record
    const converted = await expandPartArcs(new Uint8Array(record.dxfBytes), { initial: record })
    if (!converted) return record
    const { imported, canonical } = converted
    if (imported.refusal || imported.parts.length !== record.parts.length) throw new Error('unsupported_polyline_arc')
    return {
        ...record, dxfBytes: canonical.slice().buffer, polylineArcs: true,
        parts: imported.parts.map((p, i) => ({ ...p, color: record.parts[i].color })),
    }
}
