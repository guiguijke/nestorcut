// L'import ferme les anneaux, arrondit les sommets à 0,0001 mm et peut
// changer le sens et l'origine du parcours. Exiger une correspondance
// sommet par sommet : une poignée seule peut aussi désigner une gravure.
function matchesRing(verts, ring) {
    const n = verts.length
    if (n < 3 || ring.length !== n + 1) return false
    const same = ([x, y], [a, b]) => Math.abs(x - a) <= 0.000050001 && Math.abs(y - b) <= 0.000050001
    const start = verts.findIndex(v => same(v, ring[0]))
    if (start < 0 || !same(verts[start], ring[n])) return false
    return [1, -1].some(step => verts.every((_, i) => same(verts[(start + step * i + n) % n], ring[i])))
}

/** Anneaux physiques pour le rapport WASM, uniquement si toutes les pièces
 * sont des polylignes fermées sans arc. Le moindre doute (bloc, entité en
 * plus, trou sans poignée…) conserve la borne avec réserve de courbure. */
export function linearCutItems(parts, cutSources, entityIndex) {
    const items = []
    for (const part of parts) {
        if (!(part.count > 0)) continue
        const source = cutSources[part.file_slug]?.parts
        if (part.block || part.blockParts?.length || source?.length !== 1) return null
        const [{ coordinates, holes = [], handles = [] }] = source
        if (handles.length !== holes.length + 1 || handles.length !== part.handles?.length
            || holes.length !== (part.holes?.length || 0)
            || handles.some((h, i) => !h || h !== part.handles[i])) return null
        const index = entityIndex(part.file_slug)
        const candidates = []
        for (const h of handles) {
            const entities = index?.get(h)
            if (entities?.length !== 1) return null
            const [e] = entities
            if (e.bad || e.type !== 'LWPOLYLINE' || !e.closed || e.verts.some(v => v[2] !== 0)) return null
            candidates.push(e.verts)
        }
        const rings = []
        for (const ring of [coordinates, ...holes]) {
            const i = candidates.findIndex(verts => matchesRing(verts, ring))
            if (i < 0) return null
            const [verts] = candidates.splice(i, 1)
            const points = verts.map(([x, y]) => [x, y])
            points.push(points[0])
            rings.push(points)
        }
        items.push({ id: String(part.id), coords: rings[0], holes: rings.slice(1) })
    }
    return items.length ? items : null
}
