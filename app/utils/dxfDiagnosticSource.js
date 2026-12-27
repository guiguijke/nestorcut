// Diagnostic à la demande sur le DXF source. Le DXF canonique et les anneaux
// du moteur peuvent déjà avoir perdu un trait ouvert ou en double. On garde
// donc les plages d'octets originales, y compris les fins de ligne et l'encodage.
import { MAX_UPLOAD_FILE_BYTES } from '../../shared/constants/upload.constants'

const MM = [1, 25.4, 304.8, 1609344, 1, 10, 1000, 1e6, 2.54e-5, 0.0254, 914.4,
    1e-7, 1e-6, 1e-3, 100, 10000, 100000, 1e12, 1.495978707e14, 9.4607304725808e18, 3.0856775814913673e19]
const TAU = 2 * Math.PI
const value = (record, code, fallback) => record.tags.find(t => t.code === code)?.text ?? fallback
const numeric = s => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) ? Number(s) : NaN
const number = (r, code, fallback) => numeric(value(r, code, fallback))
const radians = degrees => degrees * Math.PI / 180
const utf8 = new TextDecoder('utf-8', { fatal: true })
const ansi = new TextDecoder('windows-1252')

function decode(bytes) {
    try { return utf8.decode(bytes) } catch { return ansi.decode(bytes) }
}

function* pairs(bytes) {
    let i = 0
    function line() {
        const start = i
        while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++
        const end = i
        if (bytes[i] === 13) i++
        if (bytes[i] === 10) i++
        return decode(bytes.subarray(start, end)).trim()
    }
    let count = 0
    while (i < bytes.length) {
        const start = i
        const tag = line()
        if (++count > 300000) throw Error('limit')
        if (!/^\d{1,4}$/.test(tag) || i === bytes.length) throw Error('format')
        const offset = i
        yield { code: Number(tag), text: line(), start, offset, end: i }
    }
}

function entities(bytes) {
    const records = []
    const refs = new Set()
    const handles = new Set()
    let record, section, previous, units, eof = false, found = false
    for (const tag of pairs(bytes)) {
        const { code, text } = tag
        if (code === 0) {
            record = null
            if (text === 'ENDSEC') section = null
            else if (text === 'EOF') { eof = true; break }
            else if (section === 'ENTITIES') {
                record = { type: text, start: tag.start, end: tag.end, tags: [] }
                records.push(record)
                if (records.length > 20000) throw Error('limit')
            }
        } else if (previous?.code === 0 && previous.text === 'SECTION' && code === 2) {
            section = text
            if (section === 'ENTITIES') found = true
        } else if (section === 'HEADER' && previous?.code === 9 && previous.text === '$INSUNITS' && code === 70) {
            units = numeric(text)
        } else if (record) {
            record.tags.push(tag)
            record.end = tag.end
        }
        // Un handle référencé, dupliqué ou lié à des données d'application
        // ne peut être retiré sans comprendre le reste du document.
        if (code === 5 || code === 105) {
            const handle = text.toUpperCase()
            if (handles.has(handle)) refs.add(handle)
            handles.add(handle)
        }
        if ((code >= 320 && code <= 369) || (code >= 390 && code <= 399) || code === 480 || code === 481 || code === 1005) {
            refs.add(text.toUpperCase())
        }
        previous = tag
    }
    if (!found || !eof || section) throw Error('format')
    return { records, refs, units }
}

function edge(a, b, bulge = 0) {
    if (!bulge) return { a, b }
    // b = tan(angle / 4). Un signe négatif signifie un arc horaire.
    const k = (1 - bulge * bulge) / (4 * bulge)
    const center = [(a[0] + b[0]) / 2 - k * (b[1] - a[1]), (a[1] + b[1]) / 2 + k * (b[0] - a[0])]
    const radius = Math.hypot(a[0] - center[0], a[1] - center[1])
    return { a, b, center, radius, sweep: 4 * Math.atan(bulge) }
}

function segments(record, mm, classic) {
    const { type } = record
    const point = (r, code) => [number(r, code) * mm, number(r, code + 10) * mm]
    if (type === 'LINE') return [edge(point(record, 10), point(record, 11))]
    if (type === 'CIRCLE' || type === 'ARC') {
        const center = point(record, 10)
        const radius = number(record, 40) * mm
        const at = angle => [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)]
        const circle = type === 'CIRCLE'
        const start = circle ? 0 : radians(number(record, 50))
        const sweep = circle ? TAU : ((radians(number(record, 51)) - start) % TAU + TAU) % TAU
        return [{ a: at(start), b: circle ? at(start) : at(start + sweep), center, radius, sweep }]
    }

    const flags = number(record, 70, 0)
    if (![0, 1, 128, 129].includes(flags)) return []
    const vertices = []
    if (classic) {
        for (const vertex of classic) vertices.push({ p: point(vertex, 10), bulge: number(vertex, 42, 0) })
    } else {
        for (const { code, text } of record.tags) {
            if (code === 10) vertices.push({ p: [numeric(text) * mm, NaN], bulge: 0 })
            if (code === 20 && vertices.length) vertices.at(-1).p[1] = numeric(text) * mm
            if (code === 42 && vertices.length) vertices.at(-1).bulge = numeric(text)
        }
        if (number(record, 90) !== vertices.length) return []
    }
    if (vertices.length < 2 || vertices.some(v => !Number.isFinite(v.bulge))) return []
    const edges = []
    const closed = (flags & 1) !== 0
    for (let i = 0; i < vertices.length - (closed ? 0 : 1); i++) {
        const { p, bulge } = vertices[i]
        edges.push(edge(p, vertices[(i + 1) % vertices.length].p, bulge))
    }
    return edges
}

function planar(record) {
    return [30, 31, 38, 39, 210, 220].every(code => number(record, code, 0) === 0)
        && number(record, 230, 1) === 1
}

function valid(e) {
    const coords = [...e.a, ...e.b, ...(e.center || [])]
    if (coords.some(x => !(Math.abs(x) <= 1e9))) return false
    if (e.center) return e.radius > 0 && e.radius <= 1e9 && Number.isFinite(e.sweep) && e.sweep !== 0
    return e.a[0] !== e.b[0] || e.a[1] !== e.b[1]
}

// Le tri des calques travaille dans les unités du fichier, sur les mêmes
// enregistrements et les mêmes arcs que le diagnostic avant conversion.
export {
    entities as readEntityRecords, value as tagText, number as tagNumber,
    segments as entityEdges, planar as isPlanar, valid as validEdge,
}

function edits(record, refs) {
    const { type, tags, start, end } = record
    const handle = value(record, 5, '').toUpperCase()
    if (type === 'POLYLINE' || refs.has(handle) || (handle && !/^[0-9A-F]+$/.test(handle))
        || tags.some(t => t.code === 102 || t.code === 999 || t.code >= 1000 || (t.code >= 320 && t.code !== 330))) return {}
    const same = JSON.stringify([type, tags.filter(t => t.code !== 5).map(t => [t.code, t.text])])
    const remove = { start, end }
    // Seule la bascule du drapeau « fermée » d'une polyligne simple
    // est éligible. Aucun déplacement de sommet, ni ajout d'entité/handle.
    const flag = tags.find(t => t.code === 70)
    if (type !== 'LWPOLYLINE' || flag?.text !== '0' || tags.filter(t => t.code === 70).length !== 1
        || tags.some(t => [40, 41, 42, 43].includes(t.code) && numeric(t.text) !== 0)) return { same, remove }
    return { same, remove, flag }
}

export function readDiagnosticSource(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    if (bytes.length > MAX_UPLOAD_FILE_BYTES) throw Error('limit')
    if (!bytes.length || bytes.includes(0)) throw Error('format')
    const { records, refs, units } = entities(bytes)
    const mm = MM[units] || 1
    const items = []
    const skipped = new Set()
    let count = 0
    for (let i = 0; i < records.length; i++) {
        const record = records[i]
        const { type } = record
        let classic
        if (type === 'POLYLINE') {
            classic = []
            while (records[i + 1]?.type === 'VERTEX') classic.push(records[++i])
            if (records[i + 1]?.type !== 'SEQEND') throw Error('format')
            i++
        }
        if (number(record, 67, 0) !== 0 || value(record, 410, 'Model').toLowerCase() !== 'model') {
            skipped.add('67/410')
            continue
        }
        if (!['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE'].includes(type)
            || !planar(record) || classic?.some(v => !planar(v))) {
            skipped.add(type.slice(0, 32))
            continue
        }
        const edges = segments(record, mm, classic)
        if (!edges.length || !edges.every(valid)) { skipped.add(type); continue }
        count += edges.length
        if (items.length >= 10000 || count > 25000) throw Error('limit')
        const layer = value(record, 8, '0')
        if (layer.length > 255) throw Error('limit')
        // Ces tracés ouverts ou répétés peuvent être intentionnels. Même
        // sur copie, ne pas toucher les calques identifiés de fabrication.
        const protectedLayer = /grav|etch|mark|marq|scribe|text|lead|amorc|pierc|perç|fold|pliage|bend|incis|grabado|marcad|anfahr|anschnitt/i.test(layer)
        const { same, remove, flag } = protectedLayer ? {} : edits(record, refs)
        let close
        if (flag) {
            const offset = bytes.indexOf(48, flag.offset)
            if (offset >= flag.offset && offset < flag.end) close = { start: offset, end: offset + 1, byte: 49 }
        }
        items.push({ type, layer, id: value(record, 5, String(i + 1)).slice(0, 32), edges, same, remove, close })
    }
    return { items, skipped: [...skipped], assumed: !units || !MM[units] }
}
