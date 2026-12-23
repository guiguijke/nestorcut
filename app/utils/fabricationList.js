import { processingType } from '~~/constants/files.constants'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_ROWS = 5000
const MAX_COLUMNS = 128

function fail(code, line) {
    throw Object.assign(new Error(code), { code, line })
}

export async function readFabricationCsv(file) {
    if (!/\.csv$/i.test(file.name)) fail('format')
    if (file.size > MAX_BYTES) fail('limit')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8'
    let text
    try {
        text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    } catch {
        if (encoding !== 'utf-8') fail('format')
        text = new TextDecoder('windows-1252').decode(bytes)
    }
    return parseFabricationCsv(text)
}

const headers = {
    reference: ['reference', 'ref', 'fichier', 'nomfichier', 'nomdufichier', 'piece', 'part', 'partnumber',
        'file', 'filename', 'name', 'nom', 'referenz', 'datei', 'dateiname', 'referencia', 'archivo',
        'ficheiro', 'arquivo', 'riferimento', 'nomefile'],
    quantity: ['quantity', 'qty', 'qte', 'quantite', 'anzahl', 'menge', 'stuck', 'quantita', 'qta',
        'cantidad', 'cant', 'quantidade', 'qtd'],
    id: ['nestorcutid'],
}

const cleanHeader = s => s.normalize('NFD').toLowerCase().replace(/[\u0300-\u036f\s._-]/g, '')

// Read physical line numbers even when a quoted field spans lines. The first
// unquoted separator on the header determines the dialect unless Excel set it.
export function parseFabricationCsv(source) {
    const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    if (text.includes('\0')) fail('format')
    const directive = /^sep=([;,\t])\n/i.exec(text)
    let delimiter = directive?.[1]
    let line = directive ? 2 : 1
    let start = line
    let cells = []
    let field = ''
    let quoted = false
    let closed = false
    const records = []
    for (let i = directive?.[0].length || 0; i <= text.length; i++) {
        const c = text[i] ?? '\n'
        if (quoted) {
            if (i === text.length) fail('syntax', start)
            if (c === '"') {
                if (text[i + 1] === '"') {
                    field += '"'
                    i++
                } else {
                    closed = true
                    quoted = false
                }
            } else {
                if (c === '\n') line++
                field += c
            }
            continue
        }
        if (!delimiter && ';,\t'.includes(c)) delimiter = c
        if (c === delimiter || c === '\n') {
            if (cells.length >= MAX_COLUMNS) fail('limit', start)
            cells.push(field.trim())
            if (c === '\n') {
                if (cells.length > 1 || cells[0] || closed) {
                    if (records.length > MAX_ROWS) fail('limit', start)
                    if (cells.length < 2 || (records.length && cells.length !== records[0].cells.length)) fail('width', start)
                    records.push({ line: start, cells })
                }
                cells = []
                start = ++line
            }
            field = ''
            closed = false
        } else if (closed) {
            if (!/\s/.test(c)) fail('syntax', start)
        } else if (c === '"') {
            if (field.trim()) fail('syntax', start)
            quoted = true
            field = ''
        } else {
            field += c
        }
    }
    if (records.length < 2) fail('empty')
    const columns = records.shift().cells
    const names = columns.map(cleanHeader)
    const find = (key) => {
        const indices = names.flatMap((name, i) => headers[key].includes(name) ? [i] : [])
        if (key === 'id' && indices.length > 1) fail('format')
        return indices.length === 1 ? indices[0] : -1
    }
    return { columns, rows: records, reference: find('reference'), quantity: find('quantity'), id: find('id') }
}

const key = s => s.trim().normalize('NFC').toLowerCase()
const stem = s => s.replace(/\.(dxf|dwg|svg|job)$/i, '')
const validCount = n => Number.isInteger(n) && n >= 0 && n <= 999

export function editableFabricationFile(file) {
    return file.processingStatus === processingType.done && !file.expired && file.ratio == null && validCount(file.count)
}

const modelId = file => 'NC-' + file.slug
// Quote fields for CSV syntax and escape spreadsheet formulas independently.
const modelName = file => /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/.test(file.name) ? "'" + file.name : file.name
const quote = value => '"' + value.replaceAll('"', '""') + '"'

export function fabricationTemplate(files) {
    const rows = files.filter(editableFabricationFile).map(file =>
        [quote(modelName(file)), file.count, quote(modelId(file))].join(';'))
    return '\uFEFFReference;Quantity;NestorCut ID\r\n' + rows.join('\r\n') + '\r\n'
}

export function previewFabricationList(csv, files, reference = csv.reference, quantity = csv.quantity) {
    if (reference < 0 || quantity < 0 || new Set([reference, quantity, csv.id]).size < 3) return null
    const ids = new Map()
    const byName = new Map()
    for (const file of files) {
        ids.set(modelId(file), file)
        const name = key(file.name)
        for (const alias of new Set([name, stem(name)])) {
            byName.set(alias, byName.has(alias) ? null : file)
        }
    }

    const seen = new Map()
    const rows = csv.rows.map(({ line, cells }) => {
        const name = cells[reference]
        const raw = cells[quantity]
        const id = cells[csv.id]
        const file = csv.id >= 0 ? ids.get(id) : byName.get(key(name))
        const row = { line, name, raw, file, count: Number(raw), errors: [] }
        if (!name) row.errors.push('missing')
        else if (csv.id >= 0 && (!file || key(modelName(file)) !== key(name))) row.errors.push('mismatch')
        else if (file === null) row.errors.push('ambiguous')
        else if (!file) row.errors.push('unknown')
        else {
            if (!editableFabricationFile(file)) row.errors.push(file.ratio != null ? 'maximum' : 'unavailable')
            const previous = seen.get(file.slug)
            if (previous) {
                if (!previous.errors.includes('duplicate')) previous.errors.push('duplicate')
                row.errors.push('duplicate')
            } else {
                seen.set(file.slug, row)
            }
        }
        if (!/^\d+$/.test(raw) || !validCount(row.count)) row.errors.push('invalid')
        return row
    })
    const errors = rows.filter(row => row.errors.length)
    const changes = errors.length ? [] : rows.filter(row => row.file.count !== row.count)
        .map(row => ({ slug: row.file.slug, from: row.file.count, to: row.count }))
    return { rows, errors, changes }
}

// Compare all expected counts before replacing the list, including on undo.
// Never mutate the source array or replace metadata on unrelated pieces.
export function applyFabricationChanges(files, changes) {
    if (!changes.length) return null
    const bySlug = new Map(files.map(file => [file.slug, file]))
    const counts = new Map()
    for (const { slug, from, to } of changes) {
        const file = bySlug.get(slug)
        if (!file || !editableFabricationFile(file) || file.count !== from || !validCount(to) || counts.has(slug)) return null
        counts.set(slug, to)
    }
    if (bySlug.size !== files.length) return null
    return files.map(file => counts.has(file.slug) ? { ...file, count: counts.get(file.slug) } : file)
}
