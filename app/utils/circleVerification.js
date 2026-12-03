import { dxfUnitScale } from './dxfOrigin.js'
import { circleCoversRing, readDxfEntities } from './dxfEntities.js'
import { diskBoundary, sheetClearance } from './diskBoundary.js'

// Coïncidence avec un anneau issu de l'import, dont les coordonnées peuvent
// être arrondies. Seuls les centres et rayons de l'entité DXF sont mesurés.
const RING_MATCH_MM = 0.0002
// Le contour importé à 0,1 mm peut ensuite perdre 0,05 mm à la simplification.
const SIMPLIFIED_CIRCLE_SAGITTA = 0.15
const RESERVE_CORE_TOLERANCE = 0.065
const circleEps = (...values) => Math.max(1e-9, ...values.map((v) => Math.abs(v) * Number.EPSILON * 16))

function containsCircleCore(ring, [x, y], r) {
    if (!Array.isArray(ring) || ring.length < 4) return false
    return ring.every(([px, py], i) => {
        const [qx, qy] = ring[(i + 1) % ring.length]
        const dx = qx - px, dy = qy - py
        const along = ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1)
        const t = Math.max(0, Math.min(1, along))
        return Math.hypot(px + t * dx - x, py + t * dy - y) >= r - RESERVE_CORE_TOLERANCE
    })
}

function contourCircle(ring, entities, beforeReserve = null) {
    for (const e of entities) {
        const [x, y] = e.c
        if (circleCoversRing(e, ring, RING_MATCH_MM, SIMPLIFIED_CIRCLE_SAGITTA)) return { x, y, r: e.r }
        // L'amorce élargit la pièce sans changer son entité de coupe.
        // L'enveloppe d'origine est convexe, donc une encoche peut y manquer :
        // le contour de collision doit au moins garder un disque jusqu'aux cordes.
        if (beforeReserve && circleCoversRing(e, beforeReserve, RING_MATCH_MM)
            && containsCircleCore(ring, e.c, e.r)) {
            return { x, y, r: e.r }
        }
    }
    return null
}

/** Cross-check each certificate against the current DXF selection. A circular
 * mark belonging to another outline must never establish the whole cut. */
export function hasOnlyCertifiedDisks(container, certificates, partsById, entityIndex) {
    const poses = container?.transforms
    if (!certificates || !poses?.length || poses.length > 64) return false
    return poses.every(t => {
        const part = partsById.get(String(t.item_id)), expected = certificates[t.item_id]
        if (!expected || !part || part.blockParts?.length || part.holes?.length
            || part.file_slug !== t.file_slug || t.handles?.length !== 1 || part.handles?.length !== 1
            || String(t.handles[0]) !== String(part.handles[0])) return false
        const entities = entityIndex(t.file_slug)?.get(String(t.handles[0]).toUpperCase())
        const e = entities?.[0]
        return entities?.length === 1 && e?.type === 'CIRCLE' && !e.bad
            && e.r === expected.r && e.c[0] === expected.x && e.c[1] === expected.y
    })
}

/** Contours CIRCLE sélectionnés par les mêmes sources, poignées et poses que
 * l'écrivain DXF. Les autres entités restent au contrôle polygonal. */
export function placedCircularParts(container, partsById, entityIndex, shapeCache, reserves = new Map(), exactLayout = false) {
    const placed = []
    for (const t of container?.transforms || []) {
        const part = partsById.get(String(t.item_id))
        if (!part || ![t.angle, t.x, t.y].every(Number.isFinite)) continue
        const exportedHandles = new Set((t.handles || []).map(String))
        const bodies = part.blockParts?.length ? part.blockParts : [part]
        for (const [partIndex, body] of bodies.entries()) {
            if (!shapeCache.has(body)) {
                const index = entityIndex(t.file_slug)
                const entities = (body.handles || []).map(String).filter((h) => exportedHandles.has(h))
                    .flatMap((h) => index?.get(h) || [])
                    .filter((e) => e.type === 'CIRCLE' && !e.bad)
                const reserve = reserves.get(t.file_slug)?.get(partIndex)
                // Le plan analytique a déjà identifié l'unique cercle sur l'anneau d'origine.
                const outer = exactLayout && entities.length === 1
                    ? { x: entities[0].c[0], y: entities[0].c[1], r: entities[0].r }
                    : contourCircle(body.coords, entities, reserve?.applied ? body.ringHull : null)
                const holes = (body.holes || []).map((ring) => contourCircle(ring, entities))
                if (reserve?.holesDropped > 0) holes.push(null)
                shapeCache.set(body, outer && { outer, holes })
            }
            const shape = shapeCache.get(body)
            if (!shape) continue
            const c = Math.cos(t.angle), s = Math.sin(t.angle)
            const move = (p) => p && ({ x: c * p.x - s * p.y + t.x, y: s * p.x + c * p.y + t.y, r: p.r })
            placed.push({ ...move(shape.outer), holes: shape.holes.map(move) })
        }
    }
    return placed
}

// Mesure dans le complément de la matière de l'hôte. Une pièce nichée dans
// un cercle de perçage conserve son vrai jeu, y compris à tangence interne.
function clearanceInHoles(part, host) {
    let best = -Infinity
    for (const hole of host.holes || []) {
        if (hole) best = Math.max(best, hole.r - part.r - Math.hypot(part.x - hole.x, part.y - hole.y))
    }
    return best
}

function pairGap(a, b) {
    const eps = circleEps(a.x, a.y, b.x, b.y, a.r, b.r)
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    const external = d - a.r - b.r
    if (external >= -eps) return Math.max(0, external)
    if (d <= eps && Math.abs(a.r - b.r) <= eps) return external
    const contained = d <= Math.abs(a.r - b.r) + eps
    if (!contained) return external
    const [part, host] = a.r < b.r ? [a, b] : [b, a]
    const insideHole = clearanceInHoles(part, host)
    if (insideHole >= -eps) return Math.max(0, insideHole)
    // Sans les trous d'origine (anciens résultats, trou non circulaire), une
    // inclusion peut être légitime. Le contrôle polygonal garde la main.
    if (!host.holes || host.holes.some((h) => !h)) return null
    return insideHole === -Infinity ? external : insideHole
}

// Polygonal verification subtracts a sagitta allowance. When the complete
// sheet consists of exact solid CIRCLEs, their real cuts and the actual DXF
// boundary give the gap directly, after all post-placement operations.
export function measureSolidDiskSheet(report, circles, transformCount, sheetShape, requested, requestedEdge = null) {
    if (report?.verifyStatus !== 'measured' || report.shapeVerified !== true || report.insideSheet !== true
        || report.overlapFree !== true || report.duplicatePoses !== 0 || report.partsOutsideOutline !== 0
        || report.zonesChecked !== 0 || report.zoneViolations !== 0 || report.zoneClear === false
        || !Number.isFinite(requested) || requested < 0 || !Array.isArray(circles)
        || circles.length !== transformCount || !circles.length || circles.length > 64
        || circles.some(c => !c || !Array.isArray(c.holes) || c.holes.length
            || ![c.x, c.y, c.r].every(Number.isFinite) || c.r <= 0)
        || !sheetShape || sheetShape.inner?.length) return report
    const separateEdge = requestedEdge !== null
    if (separateEdge !== ('edgeOk' in report)) return report
    if (separateEdge && (!Number.isFinite(requestedEdge) || requestedEdge < 0
        || typeof report.edgeOk !== 'boolean' || !Number.isFinite(report.edgeGapMm))) return report
    // A single disk has no pair to measure when its edge clearance is reported separately.
    if (!(separateEdge && circles.length === 1 && report.smallestGapMm === null)
        && (!Number.isFinite(report.smallestGapMm) || report.smallestGapMm < 0)) return report
    const sheet = diskBoundary(sheetShape)
    if (!sheet) return report
    let pair = Infinity, edge = Infinity, outside = 0
    for (const [i, a] of circles.entries()) {
        const clearance = sheetClearance(sheet, a.x, a.y) - a.r
        edge = Math.min(edge, clearance)
        if (clearance < -1e-9) outside++
        for (let j = 0; j < i; j++) {
            const b = circles[j]
            pair = Math.min(pair, Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r)
        }
    }
    const gap = separateEdge ? Math.max(0, pair) : Math.min(Math.max(0, pair), edge)
    const rounded = value => Math.round(value * 1000) / 1000
    return {
        ...report,
        smallestGapMm: Number.isFinite(gap) ? rounded(gap) : null,
        minDistToOutlineMm: rounded(edge),
        ...(separateEdge ? { edgeGapMm: rounded(edge), edgeOk: edge >= requestedEdge - 1e-9 } : {}),
        insideSheet: edge >= -1e-9, overlapFree: pair >= -1e-9,
        // These are analytic distances. Allow floating-point contact only;
        // there is no polygonal approximation to subtract from the request.
        spacingOk: pair >= requested - 1e-9 && (separateEdge || edge >= requested - 1e-9),
        partsOutsideOutline: outside,
    }
}

/** Abaisse l'écart rapporté sur preuve exacte. La mesure polygonale garde
 * les autres paires, les zones et le bord, et un contrôle sauté reste sauté. */
export function applyCircleVerification(report, sheets, requested = null) {
    if (!report || (report.overlapFree === false && report.spacingOk === false)) return report
    let gap = Infinity
    const measured = Number.isFinite(report.smallestGapMm) ? Math.max(0, report.smallestGapMm) : null
    for (const sheet of sheets) {
        // Tout autre jeu ne peut qu'abaisser l'écart courant. Fenêtre de
        // balayage par AABB et suivant l'axe le plus dispersé des centres.
        if (sheet.length < 2) continue
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const c of sheet) {
            minX = Math.min(minX, c.x)
            maxX = Math.max(maxX, c.x)
            minY = Math.min(minY, c.y)
            maxY = Math.max(maxY, c.y)
        }
        const [axis, cross] = maxX - minX >= maxY - minY ? ['x', 'y'] : ['y', 'x']
        const ordered = [...sheet].sort((a, b) => (a[axis] - a.r) - (b[axis] - b.r))
        for (let i = 0; i < ordered.length; i++) {
            const a = ordered[i]
            const limit = Math.max(0, Math.min(gap, measured ?? requested ?? 0))
            for (let j = i + 1; j < ordered.length; j++) {
                const b = ordered[j]
                if (b[axis] - b.r > a[axis] + a.r + limit) break
                if (Math.abs(b[cross] - a[cross]) > a.r + b.r + limit) continue
                const candidate = pairGap(a, b)
                if (candidate == null) continue
                gap = Math.min(gap, candidate)
                if (gap < 0) break
            }
            if (gap < 0) break
        }
        if (gap < 0) break
    }
    if (gap < 0) {
        return {
            ...report,
            overlapFree: false,
            spacingOk: false,
            // Un écart négatif est réservé au dépassement de tôle.
            smallestGapMm: Number.isFinite(report.smallestGapMm) ? Math.min(0, report.smallestGapMm) : 0,
        }
    }
    if (!Number.isFinite(gap)) return report
    const rounded = Math.round(gap * 1000) / 1000
    const under = requested != null && gap < requested - 0.01
    if ((measured == null || rounded >= measured) && !under) return report
    return {
        ...report,
        ...(measured != null && rounded < measured ? { smallestGapMm: rounded } : {}),
        ...(under ? { spacingOk: false } : {}),
    }
}

const restored = new WeakMap()

/** Les positions conservées identifient les contours des pièces. Le DXF
 * confirme que chacun est bien un CIRCLE, et non une approximation du CSV ou
 * un cercle décoratif. En l'absence de positions, aucune matière n'est déduite. */
export function verifyStoredCircles(alt) {
    const report = alt?.report ?? null
    if (!report || !alt.positions?.length || !alt.dxfs?.length) return report
    if (restored.has(alt)) return restored.get(alt)
    const sheets = []
    for (const [i, dxf] of alt.dxfs.entries()) {
        const sheet = Number(dxf?.fileName?.match(/_part_(\d+)\.dxf$/i)?.[1]) || (alt.dxfs.length === alt.positions.length ? i + 1 : 0)
        const rows = alt.positions.find((s) => s.sheet === sheet)?.rows?.filter((p) => Number.isFinite(p.d) && p.d > 0) || []
        if (rows.length < 2 || !dxf?.content) continue
        try {
            const units = dxfUnitScale(dxf.content)
            const circles = [...(readDxfEntities(dxf.content)?.values() || [])].flat()
                .filter((e) => e.type === 'CIRCLE' && !e.bad)
                .map((e) => ({ x: e.c[0] / units, y: e.c[1] / units, r: e.r / units }))
                .sort((a, b) => a.x - b.x)
            const round = []
            for (const p of [...rows].sort((a, b) => a.x - b.x)) {
                let low = 0
                let high = circles.length
                const eps = circleEps(p.x, p.y, p.d)
                while (low < high) {
                    const mid = Math.floor((low + high) / 2)
                    if (circles[mid].x < p.x - eps) low = mid + 1
                    else high = mid
                }
                for (let j = low; j < circles.length && circles[j].x <= p.x + eps; j++) {
                    const c = circles[j]
                    if (c.used || Math.abs(c.y - p.y) > eps || Math.abs(c.r - p.d / 2) > eps) continue
                    c.used = true
                    round.push(c)
                    break
                }
            }
            sheets.push(round)
        } catch {
            // DXF absent ou unité impossible à relire : la mesure reste inconnue.
        }
    }
    // Les records historiques ne gardent pas l'espacement demandé.
    const checked = applyCircleVerification(report, sheets, alt.requestedSpaceMm ?? null)
    restored.set(alt, checked)
    return checked
}
