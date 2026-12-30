import { engineBinShape, perimeterSplitOf } from './sheetShape'
import { effectiveSheets, isUnlimitedSheet } from './sheetStock'
import { buildRotationAngles, readPieceRotation } from './rotationChoice'
import { inflatedArea, REFERENCE_PACKING } from '../composables/capacityClient'

/**
 * Modèle PUR de l'estimation « ≈ n tôles » de la page projet : les tôles et les
 * pièces que `capacityReport` doit voir. Aucune lecture du navigateur ici : la
 * page lit IndexedDB et passe `shapeStats`.
 *
 * Sur rectangles, l'estimation part des boîtes des pièces sauf en présence
 * d'ouvertures réutilisables. Avec une tôle importée, l'estimation prend
 * l'aire utile de son contour et l'aire des contours des pièces.
 *
 * shapeStats : { [shapeId]: { widthMm, heightMm, usableAreaMm2, perimeterMm }   lue
 *                         | null                                               absente ou inutilisable
 *                         | SHAPE_UNREADABLE }                                 lecture refusée
 *   un shapeId absent de la table = pas encore lu.
 */

const toNumber = (v) => Number(String(v ?? '').replace(',', '.')) || 0
const shapeIdOf = (row) => (typeof row?.shapeId === 'string' && row.shapeId ? row.shapeId : null)
const isActive = (row) => Math.trunc(Number(row?.count)) > 0

/** Lecture REFUSÉE (IndexedDB fermée) : autre cas que « pas d'enregistrement ». */
export const SHAPE_UNREADABLE = Object.freeze({ unreadable: true })

/** Anneau d'une pièce de la liste (coordonnées, sinon rectangle de sa boîte). */
export function partCoords(p) {
    return p.coordinates ?? p.coords ?? (
        p.width && p.height
            ? [[0, 0], [p.width, 0], [p.width, p.height], [0, p.height], [0, 0]]
            : []
    )
}

/** Les seuls nombres que l'estimation garde d'une forme (jamais le contour).
 * Avec des zones, le périmètre est aussi dit en deux parts (contour, zones) pour
 * la distance au bord ; sans zone il est tout entier celui du contour : rien de
 * plus, l'objet d'avant. */
export function shapeStatsFromShape(s) {
    const split = Array.isArray(s?.outer) ? perimeterSplitOf(s) : null
    return {
        widthMm: s.widthMm,
        heightMm: s.heightMm,
        usableAreaMm2: s.usableAreaMm2,
        perimeterMm: s.perimeterMm,
        ...(split && split.zonesPerimeterMm > 0 ? split : {}),
    }
}

/** Enregistrement absent ou inutilisable (contour illisible, coupe périmée : engineBinShape lève) : null. */
export function shapeStatsOfRecord(record) {
    if (!record) return null
    try {
        return shapeStatsFromShape(engineBinShape(record))
    } catch {
        return null
    }
}

/** Le projet porte-t-il au moins une tôle importée qui SERVIRA (quantité > 0) ? */
export function hasActiveImportedSheet(settings) {
    return effectiveSheets(settings || []).some((row) => shapeIdOf(row) && isActive(row))
}

/**
 * Tôles données à capacityReport.
 * - sans tôle importée active : {width, height, count} de chaque ligne, comme avant ;
 * - avec : les lignes actives seulement (quantité > 0, comme le calcul) ; la tôle
 *   importée donne sa boîte, son aire utile et son périmètre.
 * `state` : 'ready' ; 'pending' (une forme pas encore lue) ; 'unreadable' (une
 * lecture refusée) ; 'missing' (enregistrement absent ou inutilisable, noms dans
 * `missing`) ; 'inactive' (une tôle importée et AUCUNE ligne avec une quantité : le
 * champ est vide le temps d'une saisie). Jamais un repli sur la boîte d'une tôle importée.
 * Tôle à quantité illimitée : sa quantité EFFECTIVE (`effectiveSheets`), jamais
 * celle saisie, et la marque `unlimited` (lue par `stockFirstEstimate`) ; dans un
 * tel projet, une ligne sans quantité est écartée, comme au calcul. `settings` :
 * les lignes telles que le projet les lit (`sheetsForProject`).
 * @returns {{ sheets: object[], state: string, missing: string[], imported: boolean }}
 */
export function preflightSheetsOf(settings, shapeStats, toMm) {
    const rows = effectiveSheets(settings || [])
    const imported = hasActiveImportedSheet(rows)
    const inactive = !rows.some(isActive) && rows.some((row) => shapeIdOf(row))
    const open = rows.some(isUnlimitedSheet)
    const sheets = []
    const missing = []
    let pending = false
    let unreadable = false
    for (const row of rows) {
        const id = shapeIdOf(row)
        const mark = isUnlimitedSheet(row) ? { unlimited: true } : {}
        if (!id) {
            if ((imported || open) && !isActive(row)) continue
            sheets.push({
                width: toMm(toNumber(row.width)),
                height: toMm(toNumber(row.height)),
                count: Number(row.count) || 1,
                ...mark,
            })
            continue
        }
        if (!isActive(row)) continue
        const st = shapeStats ? shapeStats[id] : undefined
        if (st === undefined) {
            pending = true
        } else if (st === null) {
            missing.push(String(row.name || id))
        } else if (st === SHAPE_UNREADABLE) {
            unreadable = true
        } else {
            sheets.push({
                width: st.widthMm,
                height: st.heightMm,
                count: Number(row.count) || 1,
                usableAreaMm2: st.usableAreaMm2,
                perimeterMm: st.perimeterMm,
                // Distance au bord : partage contour / zones, quand la forme en a.
                ...(Number.isFinite(st.outlinePerimeterMm) ? { outlinePerimeterMm: st.outlinePerimeterMm } : {}),
                ...(Number.isFinite(st.zonesPerimeterMm) ? { zonesPerimeterMm: st.zonesPerimeterMm } : {}),
                ...mark,
            })
        }
    }
    const state = inactive ? 'inactive' : missing.length ? 'missing' : unreadable ? 'unreadable' : pending ? 'pending' : 'ready'
    return { sheets, state, missing, imported }
}

/**
 * Pièces données à capacityReport. Sans tôle importée : la boîte de chaque pièce,
 * comme avant. Avec : l'aire et le périmètre du contour quand la fiche les porte
 * (un bloc = UN item, l'enveloppe de toutes ses pièces) ; sinon la boîte, comme avant.
 */
export function preflightParts(files, imported) {
    const parts = []
    for (const f of files || []) {
        const count = Number(f.count) || 0
        if (!count) continue
        const block = f.block
        if (imported && block && Number(block.outlineAreaMm2) > 0) {
            parts.push({
                coords: partCoords({ width: block.width, height: block.height }),
                outlineAreaMm2: block.outlineAreaMm2,
                outlinePerimeterMm: block.outlinePerimeterMm,
                count,
            })
            continue
        }
        for (const p of f.parts || []) {
            const item = { coords: partCoords(p), count }
            if (imported && Number(p.outlineAreaMm2) > 0) {
                item.outlineAreaMm2 = p.outlineAreaMm2
                item.outlinePerimeterMm = p.outlinePerimeterMm
            }
            parts.push(item)
        }
    }
    return parts
}

function fitsOpening(hole, host, guest, space) {
    const width = hole.width - 2 * space
    const height = hole.height - 2 * space
    const p = guest.part
    if (hole.round) {
        const round = 4 * Math.PI * p.outlineAreaMm2 / (p.outlinePerimeterMm ** 2) > 0.995
        return (round ? Math.max(p.width, p.height) : Math.hypot(p.width, p.height)) <= Math.min(width, height)
    }
    // Les angles sont relatifs à la pièce porteuse. Ne retenir que les
    // orientations où les dimensions de la boîte sont connues.
    return guest.angles.some(a =>
        (p.width <= width && p.height <= height && host.directions.has(a % 180))
        || (p.height <= width && p.width <= height && host.directions.has((a + 90) % 180)))
}

/**
 * Demande d'aire indicative pour l'affichage seul. Une pièce compatible déjà
 * décomptée ne peut plus remplir une autre ouverture. Aucune pose n'est imposée
 * au calcul et les pièces de la commande d'origine restent intactes.
 */
export function openingDemand(files, { fillHoles, imported, maxFill, space = 0, rotationCount } = {}) {
    if (fillHoles !== true || imported || maxFill || !(space >= 0)) return null
    const active = files.filter(f => Number(f.count) > 0)
    if (active.length < 2 || !active.some(f => f.parts?.[0]?.openings?.length)) return null
    const defaults = buildRotationAngles(rotationCount)
    const items = []
    const holes = []
    for (const f of active) {
        const part = f.parts?.[0]
        if (f.block || f.parts?.length !== 1 || f.ratio != null || !Number.isSafeInteger(Number(f.count))
            || !(part?.outlineAreaMm2 > 0 && part.outlinePerimeterMm > 0 && part.width > 0 && part.height > 0)) return null
        const angles = f.rotation == null ? defaults : readPieceRotation(f.rotation)
        if (!angles) return null
        const item = { part, angles, directions: new Set(angles.map(a => a % 180)),
            area: inflatedArea(part, space), count: Number(f.count) }
        items.push(item)
        for (const hole of part.openings || []) {
            const area = hole.area - hole.perimeter * space / 2 + (hole.round ? Math.PI / 4 : 1) * space ** 2
            if (area > 0 && area < item.area) holes.push({ host: item, hole, area, copies: item.count })
        }
    }
    // Petites ouvertures d'abord. Budget d'aire à la densité de référence,
    // sauf pour une pièce unique dont la boîte entre à elle seule.
    items.sort((a, b) => b.area - a.area)
    holes.sort((a, b) => a.area - b.area)
    let matched = false
    for (const { host, hole, area, copies } of holes) {
        const budget = area * REFERENCE_PACKING
        let remaining = copies * budget
        let singles = copies
        for (const guest of items) {
            if (!guest.count || guest === host || guest.area > area || !fitsOpening(hole, host, guest, space)) continue
            const large = guest.area > area / 2
            const cost = Math.min(guest.area, budget)
            const used = Math.min(guest.count, Math.floor(remaining / cost), large ? singles : Infinity)
            if (!used) continue
            guest.count -= used
            if (large) singles -= used
            remaining -= used * cost
            matched = true
            if (remaining <= 0) break
        }
    }
    return matched ? items.filter(i => i.count).map(({ part, count }) => ({
        coords: partCoords(part), count, outlineAreaMm2: part.outlineAreaMm2, outlinePerimeterMm: part.outlinePerimeterMm,
    })) : null
}

/**
 * Le chiffre « ≈ n tôles » : sans tôle importée, toujours dit (repli à 1 d'avant).
 * Avec une tôle importée : seulement si toutes les formes sont lues ET que
 * capacityReport a rendu un rapport. Le panneau de refus suit le même chiffre (une
 * seule source, il suit les réglages) ; sans chiffre, il garde celui du refus.
 */
export function sheetFigure({ imported, state, report }) {
    if (state === 'inactive') return { show: false, n: 1, panelSheets: null }
    if (!imported) return { show: true, n: report?.sheetsNeeded ?? 1, panelSheets: report?.openingEstimate ? null : report?.sheetsNeeded ?? null }
    const show = state === 'ready' && Boolean(report)
    return { show, n: report?.sheetsNeeded ?? 1, panelSheets: show ? report.sheetsNeeded : null }
}
