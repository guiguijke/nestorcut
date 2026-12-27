import { geoCanonicalDxf, geoCanonicalDxfScaled } from './geometryClient'
import { readDxfEntities } from '../utils/dxfEntities'
import { normalizePolylineArcs } from '../utils/polylineArcs'
import { assignLayerMarks, checkLayerCounts } from '../utils/dxfLayerPlan'
import { filterCanonicalMarks } from '../utils/dxfLayers'

export async function prepareLayerPlan(parts, cut, split) {
    let marks = null
    if (split.marks) {
        marks = await geoCanonicalDxf(split.marks)
        checkLayerCounts(marks, split.layers, 'mark')
        // Open engravings may contain bulges too. Unlike a cutting path,
        // they do not have to form a face, so never reimport them as parts.
        const { changed, bytes } = normalizePolylineArcs(marks)
        if (changed) marks = await geoCanonicalDxf(bytes)
    }
    return { layers: split.layers, ...assignLayerMarks(parts, cut, marks) }
}

// Scaling can renumber every DXF entity. Never reuse handle groups or
// assume that the importer enumerates the contours in their previous order.
export async function scaledLayerPlan(plan, parts, cut, factor) {
    const original = plan.originalMarks || plan.marks
    const marks = factor && plan.marks ? await geoCanonicalDxfScaled(plan.marks, factor) : original
    const next = assignLayerMarks(parts, cut, marks)
    if (plan.groups.flatMap(g => g.marks).length !== next.groups.flatMap(g => g.marks).length) throw Error('unsupported')
    return { layers: plan.layers, ...next, ...(factor && original ? { originalMarks: original } : {}) }
}

export function splitLayerPlan(plan, children) {
    if (children.length !== plan.groups.length) throw Error('unsupported')
    for (const [i, child] of children.entries()) {
        const marks = filterCanonicalMarks(plan.marks, plan.groups[i].marks)
        const cut = new Uint8Array(child.dxfBytes)
        const counts = new Map()
        for (const bytes of [cut, marks]) if (bytes) {
            for (const [e] of readDxfEntities(bytes).values()) counts.set(e.layer, (counts.get(e.layer) || 0) + 1)
        }
        const layers = plan.layers.filter(l => counts.has(l.output)).map(l => ({ ...l, count: counts.get(l.output) }))
        child.layerPlan = { layers, ...assignLayerMarks(child.parts, cut, marks) }
    }
}
