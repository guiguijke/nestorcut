import { readDxfEntities } from './dxfEntities.js'
import { cutProfile, profileDistance } from './cutDistance.js'
import { meetsCutLimit } from './cutLimit.js'

// L'écrivain regroupe les poses par fichier dans l'ordre de première apparition.
// Compter APRÈS extraction des faces, jamais à partir des poignées d'origine.
// Un dessin rigide reste une pose, même s'il contient plusieurs contours.
function decodeSheet(dxf, transforms, scale, original, checkRings) {
    const { cutCounts, content } = dxf
    if (!cutCounts || cutCounts.length !== transforms.length || !transforms.length) return null
    const index = readDxfEntities(content)
    if (!index?.size) return null
    const entities = []
    for (const [handle, list] of index) {
        if (!handle || list.length !== 1) return null
        entities.push(list[0])
    }
    const files = new Map()
    transforms.forEach((t, i) => {
        if (!files.has(t.file_slug)) files.set(t.file_slug, [])
        files.get(t.file_slug).push(i)
    })
    let start = 0
    const items = []
    for (const poses of files.values()) for (const i of poses) {
        const n = cutCounts[i]
        if (!Number.isSafeInteger(n) || n <= 0 || start + n >= entities.length) return null
        const profile = cutProfile(entities.slice(start, start + n), scale, checkRings)
        if (profile) items.push({ profile, item: i + 1 })
        start += n
    }
    // Ne jamais filtrer les pièces par nom de calque : un dessin source
    // peut lui-même comporter un calque BIN_BOUNDARY ou OUT_SHAPE.
    const border = entities[start]
    if (border?.layer !== 'BIN_BOUNDARY' || !border.closed) return null
    // Les marquages ajoutés par l'écrivain suivent la tôle et ses zones.
    // Leur nombre est vérifié à l'export. Le préfixe seul n'exclut jamais
    // une entité de la coupe, notamment dans les anciens dessins.
    const nMarks = dxf.markCount ?? 0
    if (!Number.isSafeInteger(nMarks) || nMarks < 0 || start + nMarks >= entities.length) return null
    const end = entities.length - nMarks
    if (nMarks && entities.slice(end).some(e => e.bad || !e.layer?.startsWith('MARK_'))) return null
    const extra = entities.slice(start + 1, end)
    if (extra.some(e => !['FORBIDDEN_ZONE', 'OUT_SHAPE'].includes(e.layer))) return null
    // Un défaut débouchant devient une entaille du contour livré. Conserver
    // son rôle de zone à espacer, et le bord d'origine, comme nest-report.
    const ring = points => ({ type: 'LWPOLYLINE', closed: true, verts: points.map(([x, y]) => [x, y, 0]) })
    const outline = original ? ring(original.outer) : border
    const zones = original ? original.inner.map(ring) : extra.filter(e => e.layer === 'FORBIDDEN_ZONE')
    const unit = original ? 1 : scale
    const forbidden = zones.length ? cutProfile(zones, unit) : null
    const frame = cutProfile([outline], unit)
    if (!frame || (zones.length && !forbidden)) return null
    const [x, y, X, Y] = frame.bounds
    const rectangle = outline.verts.length === 4
        && [[x, y], [X, y], [X, Y], [x, Y]].every(([u, v], i) =>
            outline.verts[i][0] * unit === u && outline.verts[i][1] * unit === v)
    return { items, frame, rectangle, forbidden }
}

function measureSheet(c, { items, frame, rectangle, forbidden }, sheet) {
    const [x, y, X, Y] = frame.bounds
    items.sort((a, b) => a.profile.bounds[0] - b.profile.bounds[0])
    for (const [i, { profile, item }] of items.entries()) {
        const [l, b, r, t] = profile.bounds
        // Une zone interdite obéit toujours au jeu, même si le bord est négatif.
        if (forbidden) {
            const d = profileDistance(profile, forbidden, c.zoneMm ?? Infinity)
            if (d) c.zoneMm = d.mm
        }
        if (rectangle) {
            // Valeur signée, y compris si un dépassement est autorisé.
            const distances = [l - x, b - y, X - r, Y - t]
            const mm = Math.min(...distances)
            if (mm < (c.edgeMm ?? Infinity)) {
                c.edgeMm = mm
                c.edge = { sheet, item, side: ['left', 'bottom', 'right', 'top'][distances.indexOf(mm)] }
            }
        } else {
            // L'appartenance à la tôle et l'exclusion des défauts restent
            // vérifiées séparément par le contrôle de surfaces.
            const d = profileDistance(profile, frame, c.edgeMm ?? Infinity)
            if (d && d.mm < (c.edgeMm ?? Infinity)) {
                c.edgeMm = d.mm
                c.edge = { sheet, item, side: 'outline' }
            }
        }
        for (let j = i + 1; j < items.length; j++) {
            const other = items[j]
            const limit = c.gapMm ?? Infinity
            const bounds = other.profile.bounds
            if (bounds[0] - r > limit + profile.roundoff + other.profile.roundoff) break
            // Un contact fixe le minimum à zéro, mais une autre paire peut
            // encore se traverser. Écarter les boîtes simplement adjacentes.
            if (limit === 0 && (!profile.hasRings || c.reason || bounds[0] >= r)) break
            const checkCrossings = profile.hasRings && other.profile.hasRings
                && bounds[0] < r && bounds[2] > l && bounds[1] < t && bounds[3] > b
            if (limit === 0 && !checkCrossings) continue
            const d = profileDistance(profile, other.profile, limit, checkCrossings)
            if (d && (d.mm < limit || d.reason)) {
                c.gapMm = d.mm
                c.pair = { sheet, first: item, second: other.item, a: d.a, b: d.b }
                if (d.reason) c.reason = d.reason
            }
        }
    }
}

// Toute violation mesurée écarte la proposition, même si une autre pièce
// n'est pas mesurable. Une mesure partielle n'est jamais un minimum certifié.
export function checkCutClearance(report, dxfs, containers, payload, shapes = null) {
    const requestedMm = Number(payload.requestedSpace ?? payload.engineConfig?.min_item_separation ?? 0)
    const requestedEdgeMm = Number(payload.requestedEdge ?? requestedMm)
    const c = {
        status: 'measured', requestedMm, requestedEdgeMm,
        calculatedMm: report.smallestGapMm ?? null,
        gapMm: null, edgeMm: null, zoneMm: null, pair: null, edge: null,
    }
    const scale = payload.outputUnit === 'inch' ? 25.4 : 1
    let signedEdgeKnown = true
    if (!dxfs.length || dxfs.length !== containers.length) c.status = 'unavailable'
    for (const [i, dxf] of dxfs.entries()) {
        const transforms = containers[i]?.transforms ?? []
        const sheet = decodeSheet(dxf, transforms, scale, shapes?.[i]?.engineShape, requestedMm === 0)
        if (!sheet || sheet.items.length !== transforms.length) c.status = 'unavailable'
        // La distance à une courbe traversée vaut zéro, elle ne donne pas
        // la profondeur du dépassement. Conserver alors le contrôle signé.
        if (requestedEdgeMm < 0 && !sheet?.rectangle) signedEdgeKnown = false
        if (sheet) measureSheet(c, sheet, i + 1)
    }
    if (c.reason) {
        report.cutClearance = { ...c, status: 'rejected' }
        return false
    }
    if ((c.gapMm !== null && !meetsCutLimit(c.gapMm, requestedMm))
        || (c.zoneMm !== null && !meetsCutLimit(c.zoneMm, requestedMm))
        || (c.edgeMm !== null && !meetsCutLimit(c.edgeMm, requestedEdgeMm))) return false
    if (c.status === 'unavailable') {
        c.gapMm = c.edgeMm = c.zoneMm = c.pair = c.edge = null
    } else {
        const round = v => Math.round(v * 1000) / 1000
        report.smallestGapMm = c.gapMm === null ? null : round(c.gapMm)
        report.smallestGapLowerMm = c.gapMm === null ? null : Math.max(0, report.smallestGapMm - 0.0005)
        if (!signedEdgeKnown) c.edgeMm = c.edge = null
        else {
            report.edgeGapMm = round(c.edgeMm)
            if (report.verifyStatus === 'measured' && report.insideSheet === true && report.overlapFree === true
                && report.spacingOk === true && report.edgeOk === undefined) report.edgeOk = true
        }
    }
    report.cutClearance = c
    return true
}
