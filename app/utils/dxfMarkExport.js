import { geoExportDxfMarks } from '../composables/geometryClient.js'
import { hasPolylineArc, readDxfEntities } from './dxfEntities.js'

function requireValid(value) {
    if (!value) throw new Error('cut_geometry_unverified')
}

// Même règle que PartIndex de nest-import : une pose représente une ou
// plusieurs pièces complètes (bloc), jamais un sous-ensemble de poignées.
function markPlacements({ groups, marks }, poses) {
    const source = marks ? readDxfEntities(marks) : new Map()
    const owner = new Map(), assigned = new Set()
    requireValid(source && Array.isArray(groups))
    for (const group of groups) {
        requireValid(Array.isArray(group.handles) && group.handles.length && Array.isArray(group.marks))
        for (const h of group.handles) {
            requireValid(h && !owner.has(h))
            owner.set(h, group)
        }
        for (const h of group.marks) {
            const entities = source.get(h)
            requireValid(h && !assigned.has(h) && entities?.length === 1)
            const e = entities[0]
            requireValid(!e.bad && !hasPolylineArc(e) && /^MARK_[A-Za-z0-9_-]+$/.test(e.layer))
            assigned.add(h)
        }
    }
    requireValid(assigned.size === source.size)

    const transforms = [], expected = []
    for (const pose of poses) {
        const wanted = new Set(pose.handles)
        requireValid(wanted.size && wanted.size === pose.handles.length)
        const handles = []
        for (const group of new Set(pose.handles.map(h => owner.get(h)))) {
            requireValid(group?.handles.every(h => wanted.has(h)))
            for (const h of group.marks) {
                handles.push(h)
                expected.push(source.get(h)[0])
            }
        }
        if (handles.length) transforms.push({ ...pose, handles })
    }
    return { transforms, expected }
}

// Lecture par paires des seules sorties de dxf_writer.rs (table LAYER
// unique et section ENTITIES terminale). Un nom « 5 » n'est pas un code.
function drawing(text) {
    const lines = text.split('\n')
    let table, count, endTable, first, last, highest = 0
    const names = new Set()
    for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = lines[i], value = lines[i + 1]
        if (code === '0' && value === 'TABLE') table = i
        if (table != null && count == null && code === '70') count = i + 1
        if (code === '0' && value === 'ENDTAB') endTable = i
        if (count != null && endTable == null && code === '2') names.add(value)
        if (code === '2' && value === 'ENTITIES' && endTable != null) first = i + 2
        if (code === '0' && value === 'ENDSEC' && first != null) last = i
        if (code === '5') highest = Math.max(highest, Number.parseInt(value, 16))
    }
    requireValid(table < count && count < endTable && endTable < first && first <= last
        && lines[table + 4] === '5' && Number(lines[count]) === names.size && Number.isSafeInteger(highest))
    return { lines, count, tableHandle: lines[table + 5], endTable, first, last, highest, names }
}

// En commande mixte, réserver MARK_ aux marquages et distinguer un ancien
// calque de coupe homonyme. La géométrie et ses poignées restent inchangées.
function reserveMarkNames(cut) {
    const used = new Set([...cut.names].map(name => name.toUpperCase()))
    const renamed = new Map()
    for (const name of cut.names) {
        if (!/^MARK_/i.test(name)) continue
        const base = 'CUT_' + name.slice(0, 244)
        let next = base
        for (let n = 2; used.has(next.toUpperCase()); n++) next = base + '_' + n
        renamed.set(name, next)
        used.add(next.toUpperCase())
    }
    if (renamed.size) {
        for (let i = cut.count + 1; i < cut.last; i += 2) {
            if (cut.lines[i] !== (i < cut.endTable ? '2' : '8')) continue
            const replacement = renamed.get(cut.lines[i + 1])
            if (replacement) cut.lines[i + 1] = replacement
        }
    }
}

// Ajouter les traits APRÈS les entités de coupe, le contour de tôle et les
// éventuelles zones interdites. Ainsi ni le cadre ni le jeu ne dépendent
// du marquage. Un allocateur commun garantit des poignées toutes distinctes.
export async function attachDxfMarks(content, transforms, plans, outputUnit) {
    const byFile = new Map()
    for (const pose of transforms) {
        if (!Object.hasOwn(plans, pose.file_slug)) continue
        if (!byFile.has(pose.file_slug)) byFile.set(pose.file_slug, [])
        byFile.get(pose.file_slug).push(pose)
    }
    const cut = drawing(content)
    reserveMarkNames(cut)
    let id = cut.highest, markCount = 0
    const next = () => (++id).toString(16).toUpperCase()
    const layers = new Map(), additions = []
    for (const [slug, poses] of byFile) {
        const plan = plans[slug]
        const selected = markPlacements(plan, poses)
        if (!selected.transforms.length) continue
        const text = await geoExportDxfMarks(plan.marks, selected.transforms, outputUnit)
        const actual = readDxfEntities(text)
        requireValid(actual?.size === selected.expected.length)
        let j = 0
        for (const group of actual.values()) {
            const expected = selected.expected[j++]
            requireValid(group.length === 1 && !group[0].bad && group[0].type === expected.type
                && group[0].layer === expected.layer)
        }
        const marks = drawing(text)
        for (let i = marks.first; i < marks.last; i += 2) {
            if (marks.lines[i] === '5') marks.lines[i + 1] = next()
            if (marks.lines[i] === '8') {
                const name = marks.lines[i + 1]
                const key = name.toUpperCase()
                if (!layers.has(key)) layers.set(key, name)
                marks.lines[i + 1] = layers.get(key)
            }
        }
        additions.push(marks.lines.slice(marks.first, marks.last).join('\n'))
        markCount += actual.size
    }
    if (!markCount) return { content: cut.lines.join('\n') }

    const records = []
    for (const layer of layers.values()) {
        records.push('0', 'LAYER', '5', next(), '330', cut.tableHandle,
            '100', 'AcDbSymbolTableRecord', '100', 'AcDbLayerTableRecord',
            '2', layer, '70', '0', '62', '3')
    }
    cut.lines[cut.count] = String(cut.names.size + layers.size)
    cut.lines.splice(cut.last, 0, additions.join('\n'))
    cut.lines.splice(cut.endTable, 0, records.join('\n'))
    return { content: cut.lines.join('\n'), markCount }
}
