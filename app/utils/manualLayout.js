import { entityIndexOf, hasPolylineArc } from './dxfEntities'
import { rotationAllowed } from '../composables/structureClient'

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
            name: fileNames[p.file_slug], slug: p.file_slug, angles: p.rotations, color: p.color,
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
// A key identifies a physical copy, independent of its position in the array.
// The worker cannot authorize extra copies. Only the editor's confirmed list can.
export function applyEdits(original, sheets, respectLocks = true, { transfer = false, additions = [] } = {}) {
    if (sheets.length !== original.sheets.length) throw new Error('invalid')
    const remaining = new Map()
    original.sheets.forEach((sheet, i) => sheet.items.forEach(item => {
        if (remaining.has(item.key)) throw new Error('invalid')
        remaining.set(item.key, { item, i })
    }))
    const existing = new Set([...remaining.values()].map(({ item }) => item.id))
    for (const { key, id } of additions) {
        if (!existing.has(id) || !/^extra-\d+$/.test(key) || remaining.has(key)) throw new Error('invalid')
        remaining.set(key, { item: { key, id, locked: false }, i: -1 })
    }
    const checked = original.sheets.map((sheet, i) => ({
        ...sheet,
        items: sheets[i].items.map(p => {
            const prior = remaining.get(p.key)
            const item = prior?.item
            if (!item || p.id !== item.id || ![p.x, p.y, p.angle].every(Number.isFinite)
                || (original.parts[item.id].angles !== null && !rotationAllowed(original.parts[item.id].angles, degrees(p.angle)))
                || (!transfer && prior.i !== i) || typeof p.locked !== 'boolean'
                || (respectLocks && (item.locked !== p.locked || (item.locked
                    && (prior.i !== i || item.angle !== p.angle || item.x !== p.x || item.y !== p.y))))) throw new Error('invalid')
            remaining.delete(item.key)
            return { ...item, x: p.x, y: p.y, angle: p.angle, locked: p.locked }
        }),
    }))
    if (remaining.size) throw new Error('invalid')
    return { ...original, sheets: checked, additions: [...(original.additions || []), ...additions] }
}

// Keep empty slots while editing so undo, locks and the original format
// indices remain stable. Only occupied slots get files and sheet numbers.
export function occupiedSlots(sheets) {
    return sheets.flatMap((s, i) => s.items.length ? [i] : [])
}

export function locateItem(plan, key) {
    for (const [i, sheet] of plan.sheets.entries()) {
        const index = sheet.items.findIndex(p => p.key === key)
        if (index >= 0) return [i, index]
    }
    return null
}

// An individual move may not quietly repack a neighbour. For an addition
// the reference and the new key come from the confirmation, not the worker.
export function applyManualAction(plan, sheets, action) {
    const source = locateItem(plan, action.key)
    if (!source || !plan.sheets[action.target]) throw new Error('invalid')
    const item = plan.sheets[source[0]].items[source[1]]
    const added = action.type === 'add'
    if ((!added && item.locked) || (action.type === 'snap' && action.target !== source[0])
        || !['add', 'snap', 'transfer'].includes(action.type)) throw new Error('invalid')
    const key = added ? action.newKey : action.key
    const result = applyEdits(plan, sheets, true, {
        transfer: true, additions: added ? [{ id: item.id, key }] : [],
    })
    if (locateItem(result, key)?.[0] !== action.target) throw new Error('invalid')
    for (const [i, sheet] of plan.sheets.entries()) {
        const unchanged = new Map(result.sheets[i].items.map(p => [p.key, p]))
        for (const p of sheet.items) {
            if (p.key === key) continue
            const q = unchanged.get(p.key)
            if (!q || p.x !== q.x || p.y !== q.y || p.angle !== q.angle) throw new Error('invalid')
        }
    }
    return result
}

export function copyPayload(payload, additions = []) {
    if (!additions.length) return payload
    const extra = new Map()
    for (const { id } of additions) extra.set(id, (extra.get(id) || 0) + 1)
    const parts = payload.parts.map(part => {
        const n = extra.get(String(part.id))
        if (!n) return part
        extra.delete(String(part.id))
        return { ...part, count: Number(part.count) + n }
    })
    if (extra.size) throw new Error('invalid')
    return { ...payload, parts }
}

// Rebuild the demand used by the report, never mutate the original order or
// let the new quantity escape into the project's next ordinary calculation.
export function copyRecord(record, copy, index) {
    const alternatives = record.alternatives.map((a, i) => i === index ? copy.alt : a)
    const additions = copy.additions || []
    const extra = new Map()
    for (const { slug } of additions) extra.set(slug, (extra.get(slug) || 0) + 1)
    const files = record.orderSnapshot.files.map(f => ({
        ...f, requested: f.requested + (extra.get(f.slug) || 0),
    }))
    const requested = record.requested + additions.length
    const placed = copy.sheets.reduce((sum, s) => sum + s.items.length, 0)
    return { ...record, alternatives, requested, placed, orderSnapshot: { ...record.orderSnapshot, files } }
}

export function manualSolution(plan, option) {
    const layouts = occupiedSlots(plan.sheets).map(i => ({
        container_id: option[i].format, edgeReal: true,
        placed_items: plan.sheets[i].items.map(p => ({
            item_id: Number(p.id),
            transformation: { rotation: degrees(p.angle), translation: [p.x, p.y] },
        })),
    }))
    return { alternatives: [{ structural: true, selfContained: true, solution: { layouts } }] }
}

export function verifiedCopy(out, plan, index, fileNames) {
    const alt = out.alternatives?.[0]
    const v = alt?.report
    const slots = occupiedSlots(plan.sheets)
    const n = slots.length
    const poses = out.liveLayout?.items
    let j = 0
    for (const [i, slot] of slots.entries()) {
        const sheet = plan.sheets[slot]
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
        || alt.positions?.length !== n || alt.positions.some((s, i) => s.rows.length !== plan.sheets[slots[i]].items.length)) {
        throw new Error('invalid')
    }
    const dxfs = alt.dxfs.map(d => ({ ...d, fileName: d.fileName.replace(/_alt0_part_(\d+\.dxf)$/, '_alt' + index + '_part_$1') }))
    const additions = (plan.additions || []).map(({ key, id }) => ({ key, id, slug: plan.parts[id].slug }))
    return { sheets: plan.sheets, additions, alt: { ...alt, dxfs, altId: index, fileNames, strategy: null, seed: null } }
}
