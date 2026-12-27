import { readDxfEntities } from './dxfEntities'
import { cutProfile, profileDistance } from './cutDistance'
import { pointInRing } from './sheetShape'

// Work in the same millimetre frame as the production DXF writer. A mark
// must stay on the material of exactly one part, never on a cut or in a hole.
function indexOf(bytes) {
    const index = readDxfEntities(bytes)
    if (!index?.size) throw Error('unsupported')
    for (const [handle, group] of index) {
        if (!handle || group.length !== 1 || group[0].bad) throw Error('unsupported')
    }
    return index
}

export function checkLayerCounts(bytes, layers, role) {
    const counts = new Map()
    for (const layer of layers) if (layer.role === role) counts.set(layer.output, layer.count)
    for (const [e] of indexOf(bytes).values()) {
        if (!counts.get(e.layer)) throw Error('unsupported')
        counts.set(e.layer, counts.get(e.layer) - 1)
    }
    if ([...counts.values()].some(n => n !== 0)) throw Error('unsupported')
}

function markGeometry(e) {
    const angle = (e.a0 || 0) * Math.PI / 180
    switch (e.type) {
        case 'POINT':
            // A tiny guard around a point for the contact test only.
            return [e.c, cutProfile([{ type: 'CIRCLE', c: e.c, r: 1e-6 }])]
        case 'LINE': return [e.pts, cutProfile([e])]
        case 'POLYLINE':
        case 'LWPOLYLINE': return [e.verts[0], cutProfile([e])]
        case 'CIRCLE':
        case 'ARC': return [[e.c[0] + e.r * Math.cos(angle), e.c[1] + e.r * Math.sin(angle)], cutProfile([e])]
        default: throw Error('unsupported')
    }
}

export function assignLayerMarks(parts, cut, marks) {
    const index = indexOf(cut)
    const groups = parts.map(p => ({ handles: [...p.handles], marks: [] }))
    const handles = groups.flatMap(g => g.handles)
    const assigned = new Set(handles)
    if (groups.some(g => !g.handles.length) || assigned.size !== handles.length
        || assigned.size !== index.size || [...index.keys()].some(h => !assigned.has(h))) throw Error('unsupported')
    if (!marks) return { groups, marks: null }

    const margins = []
    const profiles = groups.map(({ handles }) => {
        const entities = handles.map(h => index.get(h)[0])
        // The importer's rings use chords within 0.01 mm, rounded on a
        // 0.0001 mm grid. A ray test alone could accept a point just inside
        // a circular hole. Reject that uncertainty band on the true curves.
        margins.push(entities.some(e => e.type === 'ARC' || e.type === 'CIRCLE') ? 0.0102 : 0.0001)
        return cutProfile(entities)
    })
    if (profiles.some(p => !p)) throw Error('unsupported')
    const markIndex = indexOf(marks)
    if (markIndex.size * groups.length > 2000000) throw Error('limit')
    for (const [handle, [entity]] of markIndex) {
        const [p, trace] = markGeometry(entity)
        if (!trace || !p) throw Error('unsupported')
        let owner = -1
        for (const [i, profile] of profiles.entries()) {
            const [x, y, X, Y] = profile.bounds
            if (p[0] < x || p[0] > X || p[1] < y || p[1] > Y) continue
            const part = parts[i]
            if (!pointInRing(p, part.coordinates) || part.holes?.some(ring => pointInRing(p, ring))) continue
            // A connected curve starting in material cannot leave it without
            // meeting the outside contour or the boundary of a hole.
            if (owner !== -1 || profileDistance(profile, trace, margins[i])) throw Error('outside')
            owner = i
        }
        if (owner < 0) throw Error('outside')
        groups[owner].marks.push(handle)
    }
    return { marks, groups }
}
