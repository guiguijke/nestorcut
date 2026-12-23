import { hasPolylineArc, readDxfEntities } from './dxfEntities.js'

// Historic jobs stored the exported text even when the source drawing has
// since disappeared. Reassess that text, never the current project's parts.
const inspected = new WeakMap()

function unsafeSheet(dxf) {
    const text = dxf?.content
    if (typeof text !== 'string' || !text) return false
    const prior = inspected.get(dxf)
    if (prior?.text === text) return prior.unsafe
    let unsafe = false
    // Most output files contain no group 42 at all. A coordinate whose value
    // is 42, or an ELLIPSE end parameter, must not trigger a rejection.
    if (text.includes('POLYLINE') && /[\r\n][ \t]*0*42[ \t]*[\r\n]/.test(text)) {
        const entities = readDxfEntities(text)
        if (!entities) unsafe = true
        else {
            // The writer emits straight vertices for the sheet boundary.
            // A part can also use its layer name, so never exempt that layer.
            for (const list of entities.values()) {
                if (list.some(hasPolylineArc)) {
                    unsafe = true
                    break
                }
            }
        }
    }
    inspected.set(dxf, { text, unsafe })
    return unsafe
}

export function unsafeStoredCut(alt) {
    return Boolean(alt?.dxfs?.some(unsafeSheet))
}

// One plan, one verdict for all its outputs. In particular no SheetCam job
// may be scheduled before every sheet of its alternative has been checked.
export function requireSafeStoredCut(alt) {
    if (unsafeStoredCut(alt)) throw new Error('cut_geometry_unverified')
}
