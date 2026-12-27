import { MAX_UPLOAD_FILE_BYTES } from '../../shared/constants/upload.constants'
import {
    readEntityRecords, tagText, tagNumber, entityEdges, isPlanar, validEdge,
} from './dxfDiagnosticSource'

const TAU = 2 * Math.PI
const encoder = new TextEncoder()
const fold = name => name.normalize('NFKD').replace(/\p{M}/gu, '')
const supported = new Set(['LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE', 'POINT'])
const annotation = new Set(['TEXT', 'MTEXT', 'DIMENSION', 'LEADER', 'MLEADER', 'MULTILEADER', 'HATCH', 'VIEWPORT'])
const infoNames = new Set([
    'DEFPOINTS', 'INFO', 'INFOS', 'INFORMATION', 'INFORMATIONS', 'NOTE', 'NOTES',
    'COTE', 'COTES', 'COTATION', 'COTATIONS', 'DIM', 'DIMS', 'DIMENSION', 'DIMENSIONS',
    'ANNOTATION', 'ANNOTATIONS', 'CONSTRUCTION', 'GUIDE', 'GUIDES', 'REFERENCE', 'REFERENCES',
    'AUX', 'AUXILIAIRE', 'AUXILIAIRES', 'CENTER', 'CENTERLINE', 'CENTERLINES', 'CENTRE',
    'AXE', 'AXES', 'AXIS', 'EJE', 'EJES', 'MEDIDAS', 'COTA', 'COTAS', 'QUOTE', 'BEMASSUNG',
    'HILFSLINIEN', 'MASSE', 'TEXTE', 'TEXTES', 'TEXT', 'TEXTS',
])
const markNames = new Set([
    'MARK', 'MARKS', 'MARKING', 'MARKINGS', 'MARKER', 'MARKIERUNG', 'MARKIEREN',
    'MARQUE', 'MARQUER', 'MARQUAGE', 'MARQUAGES', 'SCRIBE', 'SCRIBING', 'ETCH', 'ETCHING',
    'ENGRAVE', 'ENGRAVING', 'GRAVE', 'GRAVER', 'GRAVURE', 'GRAVURES', 'GRAVUR', 'GRAVIEREN',
    'GRAVACAO', 'GRAVACOES', 'GRAVAR', 'INCISIONE', 'MARCATURA', 'MARCADO', 'MARCAR',
    'MARCACAO', 'GRABADO', 'PLI', 'PLIS', 'PLIAGE', 'BEND', 'BENDING', 'FOLD', 'FOLDING',
])

function suggest({ name, types }) {
    const words = fold(name).toUpperCase().split(/[^A-Z]+/)
    // Les préfixes de nos propres exports ont priorité sur le nom d'origine.
    if (/^CUT_/i.test(name)) return 'cut'
    if (/^MARK_/i.test(name)) return 'mark'
    if (words.some((w, i) => w === 'NOCUT' || (w === 'NO' && words[i + 1] === 'CUT'))) return 'info'
    if (words.some(w => markNames.has(w))) return 'mark'
    if (words.some(w => infoNames.has(w)) || types.every(t => annotation.has(t))) return 'info'
    return 'cut'
}

export function layerOutputNames(roles) {
    const used = new Set()
    return roles.map(({ name, role }) => {
        if (role === 'info') return null
        const prefix = role === 'cut' ? 'CUT_' : 'MARK_'
        const stem = fold(name).replace(/^(?:CUT|MARK)_/i, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 52)
        const base = prefix + (stem || '0')
        let output = base
        for (let i = 2; used.has(output.toUpperCase()); i++) output = base + '_' + i
        used.add(output.toUpperCase())
        return output
    })
}

// VERTEX et SEQEND appartiennent à leur POLYLINE, même sur le calque 0.
// Les plages d'octets permettent de garder les nombres et unités d'origine.
function drawing(bytes) {
    if (!bytes.length || bytes.includes(0)) throw Error('unsupported')
    const { records } = readEntityRecords(bytes)
    if (!records.length) throw Error('unsupported')
    const items = []
    for (let i = 0; i < records.length; i++) {
        const first = records[i]
        let vertices
        if (first.type === 'POLYLINE') {
            vertices = []
            while (records[i + 1]?.type === 'VERTEX') vertices.push(records[++i])
            if (records[++i]?.type !== 'SEQEND') throw Error('unsupported')
        } else if (['VERTEX', 'SEQEND'].includes(first.type)) throw Error('unsupported')
        const name = tagText(first, 8, '0') || '0'
        if (name.length > 255) throw Error('limit')
        items.push({ first, vertices, name, end: records[i].end })
    }
    return items
}

function geometry({ first, vertices }) {
    if (!supported.has(first.type) || !isPlanar(first) || vertices?.some(v => !isPlanar(v))
        || tagNumber(first, 67, 0) !== 0 || tagText(first, 410, 'Model').toLowerCase() !== 'model'
        || first.tags.filter(t => t.code === 8).length > 1) return null
    if (first.type === 'POINT') {
        const point = [tagNumber(first, 10), tagNumber(first, 20)]
        return point.every(v => Math.abs(v) <= 1e9) ? [{ point }] : null
    }
    const edges = entityEdges(first, 1, vertices)
    // Certains logiciels répètent le premier sommet malgré le drapeau fermé.
    const last = edges.at(-1)
    if (last && !last.center && last.a[0] === last.b[0] && last.a[1] === last.b[1]
        && (tagNumber(first, 70, 0) & 1)) edges.pop()
    return edges.length && edges.every(validEdge) ? edges : null
}

function inspect(bytes) {
    if (bytes.length > MAX_UPLOAD_FILE_BYTES) throw Error('limit')
    const items = drawing(bytes)
    const layers = new Map()
    let count = 0
    for (const item of items) {
        const { name, first } = item
        if (!layers.has(name)) layers.set(name, { name, count: 0, supported: true, types: new Set(), paths: [] })
        const layer = layers.get(name)
        layer.count++
        layer.types.add(first.type.slice(0, 32))
        item.edges = geometry(item)
        if (!item.edges) layer.supported = false
        count += item.edges?.length || 0
        if (count > 50000 || layers.size > 512) throw Error('limit')
    }
    // On a classified sheet the writer also emits the stock outline.
    // Suggest its exclusion, but never silently remove a user's geometry.
    const classified = [...layers.keys()].some(name => /^CUT_/.test(name))
    for (const layer of layers.values()) {
        layer.types = [...layer.types]
        layer.role = classified && /^(BIN_BOUNDARY|OUT_SHAPE|FORBIDDEN_ZONE)$/.test(layer.name)
            ? 'info' : suggest(layer)
    }
    return { items, layers }
}

const xy = ([x, y]) => x + ' ' + -y
function arcPath(edge, to, sweep) {
    return 'A' + edge.radius + ' ' + edge.radius + ' 0 ' + (Math.abs(sweep) > Math.PI ? 1 : 0)
        + ' ' + (sweep < 0 ? 1 : 0) + ' ' + xy(to)
}

function preview({ items, layers }) {
    let l = Infinity, b = Infinity, r = -Infinity, t = -Infinity
    function include([x, y]) {
        l = Math.min(l, x)
        b = Math.min(b, y)
        r = Math.max(r, x)
        t = Math.max(t, y)
    }
    for (const { edges, name } of items) {
        if (!edges) continue
        if (edges[0].point) { include(edges[0].point); continue }
        let path = 'M' + xy(edges[0].a)
        include(edges[0].a)
        for (const e of edges) {
            include(e.b)
            if (!e.center) {
                path += 'L' + xy(e.b)
                continue
            }
            const [x, y] = e.center
            const start = Math.atan2(e.a[1] - y, e.a[0] - x)
            for (let i = 0; i < 4; i++) {
                const a = i * Math.PI / 2
                if (((a - start) * Math.sign(e.sweep) + TAU) % TAU <= Math.abs(e.sweep)) {
                    include([x + e.radius * Math.cos(a), y + e.radius * Math.sin(a)])
                }
            }
            // Un arc SVG dont les extrémités se confondent est invisible.
            if (e.sweep === TAU) path += arcPath(e, [x - e.radius, y], Math.PI)
            path += arcPath(e, e.b, e.sweep === TAU ? Math.PI : e.sweep)
        }
        layers.get(name).paths.push(path)
    }
    if (!Number.isFinite(l)) return '0 0 1 1'
    const span = Math.max(r - l, t - b) || 1
    const pad = span * 0.04, d = span * 0.004
    for (const { edges, name } of items) if (edges?.[0].point) {
        const [x, y] = edges[0].point
        layers.get(name).paths.push('M' + xy([x - d, y]) + 'h' + (2 * d) + 'M' + xy([x, y - d]) + 'v' + (2 * d))
    }
    return [l - pad, -t - pad, r - l + 2 * pad, t - b + 2 * pad].join(' ')
}

export function analyzeLayers(input) {
    try {
        const analysis = inspect(input instanceof Uint8Array ? input : new Uint8Array(input))
        return { layers: [...analysis.layers.values()], viewBox: preview(analysis) }
    } catch (error) {
        if (error.message === 'limit') throw error
        return null
    }
}

// Sur une même droite ou un même cercle, seuls des intervalles de longueur
// commune positive sont superposés. Les raccords et croisements restent permis.
function checkOverlaps(items, targets) {
    const groups = new Map(), points = new Set()
    const exact = v => Math.round(v * 1e9) / 1e9
    function add(key, a, b) {
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push([Math.min(a, b), Math.max(a, b)])
    }
    for (const { name, edges } of items) {
        if (!targets.get(name)) continue
        for (const e of edges) {
            if (e.point) {
                const key = e.point.join()
                if (points.has(key)) throw Error('overlap')
                points.add(key)
            } else if (e.center) {
                const [x, y] = e.center
                const key = 'a' + [x, y, e.radius].map(exact).join()
                const p = e.sweep > 0 ? e.a : e.b
                const a = (Math.atan2(p[1] - y, p[0] - x) + TAU) % TAU
                const b = a + Math.abs(e.sweep)
                add(key, a, Math.min(b, TAU))
                if (b > TAU) add(key, 0, b - TAU)
            } else {
                const axis = Math.abs(e.b[0] - e.a[0]) >= Math.abs(e.b[1] - e.a[1]) ? 0 : 1
                const slope = (e.b[1 - axis] - e.a[1 - axis]) / (e.b[axis] - e.a[axis])
                const offset = e.a[1 - axis] - slope * e.a[axis]
                add('l' + [axis, exact(slope), exact(offset)].join(), e.a[axis], e.b[axis])
            }
        }
    }
    for (const spans of groups.values()) {
        spans.sort((a, b) => a[0] - b[0])
        for (let i = 1; i < spans.length; i++) {
            if (spans[i][0] < spans[i - 1][1] - 1e-10) throw Error('overlap')
        }
    }
}

function rewrite(bytes, items, select) {
    const chunks = []
    let pos = 0
    for (const item of items) {
        const output = select(item)
        if (output === true) continue
        const { first } = item
        if (!output) {
            chunks.push(bytes.subarray(pos, first.start))
            pos = item.end
            continue
        }
        const tag = first.tags.find(t => t.code === 8)
        const offset = tag?.offset ?? first.tags[0].start
        chunks.push(bytes.subarray(pos, offset))
        const newline = bytes[offset - 2] === 13 && bytes[offset - 1] === 10 ? '\r\n' : '\n'
        chunks.push(encoder.encode((tag ? '' : '8' + newline) + output + newline))
        pos = tag?.end ?? offset
    }
    chunks.push(bytes.subarray(pos))
    const result = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let i = 0
    for (const c of chunks) { result.set(c, i); i += c.length }
    return result
}

export function splitLayers(input, roles) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    let analysis
    try { analysis = inspect(bytes) } catch (e) { throw Error(e.message === 'limit' ? 'limit' : 'unsupported') }
    const { items, layers } = analysis
    if (!Array.isArray(roles) || roles.length !== layers.size) throw Error('unsupported')
    const chosen = new Map()
    for (const choice of roles) {
        const { name, role } = choice || {}
        const layer = layers.get(name)
        if (!layer || chosen.has(name) || !['mark', 'info', 'cut'].includes(role)
            || (role !== 'info' && !layer.supported)) throw Error('unsupported')
        chosen.set(name, role)
    }
    const names = layerOutputNames(roles)
    const targets = new Map(roles.map(({ name }, i) => [name, names[i]]))
    if (!roles.some(r => r.role === 'cut')) throw Error('noCut')
    checkOverlaps(items, targets)
    const select = role => rewrite(bytes, items, ({ name }) => chosen.get(name) === role && targets.get(name))
    return {
        cut: select('cut'),
        marks: roles.some(r => r.role === 'mark') ? select('mark') : null,
        layers: roles.map(({ name, role }, i) => ({ name, role, count: layers.get(name).count, output: names[i] })),
    }
}

export function filterCanonicalMarks(input, handles) {
    if (!handles.length) return null
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    const wanted = new Set(handles)
    if (wanted.size !== handles.length) throw Error('unsupported')
    const seen = new Set()
    const selected = rewrite(bytes, drawing(bytes), ({ first }) => {
        const handle = tagText(first, 5)
        if (!handle || seen.has(handle)) throw Error('unsupported')
        seen.add(handle)
        return wanted.delete(handle)
    })
    if (wanted.size) throw Error('unsupported')
    return selected
}
