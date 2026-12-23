import { entityIndexOf, hasPolylineArc } from './dxfEntities'

// Coordinates are in the real sheet frame. Persistence keeps only the
// poses and input settings. Source contours are re-read from IndexedDB.
export const degrees = angle => angle * 180 / Math.PI
const radians = angle => angle * Math.PI / 180

export function manualSeed(fetched, payload, result, layoutsOf) {
    if (payload.shapedSheets?.length || payload.maxFill || payload.leadInReserve?.length
        || payload.parts.some(p => p.block || p.blockParts?.length)
        || payload.requestedEdge < 0 || !result.alternatives?.length) return null
    const input = {
        files: fetched.files.map(({ slug, count, rotations }) => ({ slug, count, rotations })),
        params: fetched.params,
        localConfig: fetched.localConfig,
    }
    const options = result.alternatives.map(a => layoutsOf(a.solution).map(l => {
        const d = l.edgeReal ? 0 : payload.edgeShift || 0
        return {
            format: l.container_id ?? 0,
            poses: l.placed_items.map(({ item_id, transformation: t }) =>
                [item_id, t.rotation ?? 0, t.translation[0] + d, t.translation[1] + d]),
        }
    }))
    return { input, options }
}

function cutReserve(entity, tolerance) {
    const flattening = 2 * tolerance + 0.001
    if (!entity || entity.bad || hasPolylineArc(entity)) throw new Error('unsupported')
    if (entity.type === 'CIRCLE' || entity.type === 'ARC') return flattening
    if (entity.type === 'POINT') return 0
    const poly = ['POLYLINE', 'LWPOLYLINE'].includes(entity.type)
    if (entity.type !== 'LINE' && !poly) throw new Error('unsupported')
    // Each imported vertex is rounded to a 0.0001 mm grid. Keep exact
    // straight contacts only if the delivered coordinates are on that grid.
    const rounded = value => Math.round(value * 1e4) / 1e4 !== value
    const changed = poly ? entity.verts.some(v => rounded(v[0]) || rounded(v[1])) : entity.pts.some(rounded)
    return changed ? 0.0002 : 0
}

export function manualLayout({ payload, fileNames, cutSources, sources }, option, sheetDims) {
    const parts = {}
    const entities = entityIndexOf(sources)
    let reserve = 0
    for (const p of payload.parts) {
        const source = cutSources?.[p.file_slug]
        const raw = p.handles?.length && source?.parts.find(q =>
            q.handles.length === p.handles.length && q.handles.every((h, i) => h === p.handles[i]))
        if (sources && p.count > 0) {
            if (!raw?.coordinates || !Number.isFinite(source.tol)) throw new Error('conflict')
            // A curved DXF is cut along the original entity, not its chords.
            // Allow for flattening on both sides, even at zero requested gap.
            const index = entities(p.file_slug)
            for (const handle of p.handles) {
                for (const e of index?.get(handle) || [null]) reserve = Math.max(reserve, cutReserve(e, source.tol))
            }
        }
        parts[p.id] = {
            coords: raw?.coordinates || p.coords, holes: raw?.holes || p.holes,
            name: fileNames[p.file_slug], angles: p.rotations, color: p.color,
        }
    }
    const internal = payload.engineConfig?.min_item_separation ?? 0
    const space = payload.requestedSpace ?? internal
    const sheets = option.map(({ format, poses }, index) => {
        const [width, height] = sheetDims(payload, format)
        const items = poses.map(([id, a, x, y], i) => ({
            id: String(id), key: index + '-' + i, angle: radians(a), x, y, locked: false,
        }))
        return { width, height, items }
    })
    return {
        parts, sheets, fillHoles: payload.fillHoles,
        space: space + reserve, edge: (payload.requestedEdge ?? space) + reserve,
        margin: Math.max(0, internal - space - reserve),
    }
}

// Use the centre of the bounding box in sheet coordinates. The drawing's
// original origin may be arbitrarily far outside its contour.
export function centre(part, item) {
    const c = Math.cos(item.angle), s = Math.sin(item.angle)
    let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity
    for (const [x, y] of part.coords) {
        const u = c * x - s * y, v = s * x + c * y
        left = Math.min(left, u)
        right = Math.max(right, u)
        bottom = Math.min(bottom, v)
        top = Math.max(top, v)
    }
    return { x: item.x + (left + right) / 2, y: item.y + (top + bottom) / 2 }
}

export function turned(part, item, angle) {
    const next = { ...item, angle: radians(angle) }
    const a = centre(part, item), b = centre(part, next)
    return { ...next, x: next.x + (a.x - b.x), y: next.y + (a.y - b.y) }
}

// Never take the optimiser's geometry, identity or permissions on trust.
// Keys remain tied to the same instance and the same sheet.
export function applyEdits(original, sheets, respectLocks = true) {
    if (sheets.length !== original.sheets.length) throw new Error('invalid')
    return { ...original, sheets: original.sheets.map((sheet, i) => {
        const items = sheets[i].items
        const edits = new Map(items.map(p => [p.key, p]))
        if (edits.size !== sheet.items.length || edits.size !== items.length) throw new Error('invalid')
        return { ...sheet, items: sheet.items.map(item => {
            const p = edits.get(item.key)
            if (!p || p.id !== item.id || ![p.x, p.y, p.angle].every(Number.isFinite)
                || typeof p.locked !== 'boolean'
                || (respectLocks && (item.locked !== p.locked || (item.locked
                    && (item.angle !== p.angle || item.x !== p.x || item.y !== p.y))))) throw new Error('invalid')
            return { ...item, x: p.x, y: p.y, angle: p.angle, locked: p.locked }
        }) }
    }) }
}

export function manualSolution(plan, option) {
    const layouts = plan.sheets.map(({ items }, i) => ({
        container_id: option[i].format, edgeReal: true,
        placed_items: items.map(p => ({
            item_id: Number(p.id),
            transformation: { rotation: degrees(p.angle), translation: [p.x, p.y] },
        })),
    }))
    return { alternatives: [{ structural: true, selfContained: true, solution: { layouts } }] }
}

export function verifiedCopy(out, plan, index, fileNames) {
    const alt = out.alternatives?.[0]
    const v = alt?.report
    const n = plan.sheets.length
    const poses = out.liveLayout?.items
    let j = 0
    for (const [i, sheet] of plan.sheets.entries()) {
        for (const item of sheet.items) {
            const pose = poses?.[j++]
            if (!pose || pose[0] !== Number(item.id) || pose[1] !== i || pose[2] !== degrees(item.angle)
                || pose[3] !== item.x || pose[4] !== item.y) throw new Error('invalid')
        }
    }
    if (!j || poses.length !== j || out.placed !== j || out.cutExportError || out.allAlternativesInvalid
        || out.alternatives.length !== 1 || v?.insideSheet !== true || v.overlapFree !== true
        || v.spacingOk !== true || v.edgeOk === false || v.duplicatePoses || v.verifyStatus === 'skipped'
        || alt.layoutCount !== n || alt.dxfs?.length !== n || alt.svgs?.length !== n
        || alt.dxfs.some(d => !d?.content) || alt.svgs.some(s => !s)
        || alt.positions?.length !== n || alt.positions.some((s, i) => s.rows.length !== plan.sheets[i].items.length)) {
        throw new Error('invalid')
    }
    const dxfs = alt.dxfs.map(d => ({ ...d, fileName: d.fileName.replace(/_alt0_part_(\d+\.dxf)$/, '_alt' + index + '_part_$1') }))
    return { sheets: plan.sheets, alt: { ...alt, dxfs, altId: index, fileNames, strategy: null, seed: null } }
}
