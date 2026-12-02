export function diskBoundary(data) {
    if (data?.inner != null && !Array.isArray(data.inner)) return null
    const rings = [data?.outer, ...(data?.inner || [])]
    if (rings.some(r => !Array.isArray(r) || r.length < 3) || rings.reduce((n, r) => n + r.length, 0) > 4000) return null
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const edges = []
    for (const [index, ring] of rings.entries()) {
        const group = []
        for (let i = 0; i < ring.length; i++) {
            const p = ring[i], q = ring[(i + 1) % ring.length]
            if (!Array.isArray(p) || !Array.isArray(q)) return null
            const [x, y] = p, [u, v] = q
            if (![x, y, u, v].every(Number.isFinite)) return null
            if (!index) {
                minX = Math.min(minX, x)
                minY = Math.min(minY, y)
                maxX = Math.max(maxX, x)
                maxY = Math.max(maxY, y)
            }
            const dx = u - x, dy = v - y
            if (dx || dy) group.push({ x, y, dx, dy, endY: v, inv: 1 / (dx * dx + dy * dy) })
        }
        if (group.length < 3) return null
        edges.push(group)
    }
    return { edges, minX, minY, maxX, maxY, cost: edges.reduce((n, g) => n + g.length, 0) }
}

export function sheetClearance(sheet, x, y) {
    let allowed = true, nearestSquared = Infinity
    for (const [index, ring] of sheet.edges.entries()) {
        let inside = false
        for (const e of ring) {
            const u = x - e.x, v = y - e.y
            const t = Math.max(0, Math.min(1, (u * e.dx + v * e.dy) * e.inv))
            const a = u - t * e.dx, b = v - t * e.dy
            nearestSquared = Math.min(nearestSquared, a * a + b * b)
            if ((e.y > y) !== (e.endY > y) && u < v * e.dx / e.dy) inside = !inside
        }
        if (index ? inside : !inside) allowed = false
    }
    return (allowed ? 1 : -1) * Math.sqrt(nearestSquared)
}
