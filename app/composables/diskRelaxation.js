import { relaxDiskCentres } from './roundSheetPacking.js'

export const MAX_RELAXATION_DISKS = 32
const RESTARTS = 24
const SWEEPS_PER_START = 768
const CHUNK = 64
// Leave room for the projection tolerance. Always check the actual distances.
const SLACK_MM = 0.0002

function fits(disks, radius, gap) {
    for (const [i, a] of disks.entries()) {
        if (!(Math.hypot(a.x, a.y) + a.r <= radius)) return false
        for (let j = 0; j < i; j++) {
            const b = disks[j]
            if (!(Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r >= gap)) return false
        }
    }
    return true
}

// Coordinates relative to the centre, in input order. The caller has already
// deducted the edge distance from the inscribed radius of the stock.
export async function packDisks({ radii, radius, gap, shouldStop }) {
    if (!Array.isArray(radii) || !radii.length || radii.length > MAX_RELAXATION_DISKS
        || !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(gap) || gap < 0
        || shouldStop?.()) return null
    for (const r of radii) {
        if (!Number.isFinite(r) || r <= 0 || r > radius) return null
    }
    if (radii.length === 1) return [{ x: 0, y: 0 }]

    // Inflating each disk and the sheet by half the gap gives an area bound.
    const half = gap / 2
    if (radii.reduce((sum, r) => sum + (r + half) ** 2, 0) > (radius + half) ** 2) return null
    const disks = radii.map((r, index) => ({ r, index, x: 0, y: 0 })).sort((a, b) => b.r - a.r)
    if (disks[0].r + disks[1].r + half > radius) return null

    // Fixed sequence and descending radii keep the search independent of card
    // order. Only yielding to the browser depends on elapsed time.
    let seed = 1
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 4294967296
    }
    let yieldAt = performance.now() + 12
    for (let attempt = 0; attempt < RESTARTS; attempt++) {
        for (const d of disks) {
            d.x = (2 * random() - 1) * (radius - d.r)
            d.y = (2 * random() - 1) * (radius - d.r)
        }
        for (let step = 0; step < SWEEPS_PER_START; step += CHUNK) {
            if (performance.now() >= yieldAt) {
                await new Promise(resolve => setTimeout(resolve, 0))
                yieldAt = performance.now() + 12
            }
            if (shouldStop?.()) return null
            if (!relaxDiskCentres(disks, radius, gap + SLACK_MM, SLACK_MM, CHUNK)) continue
            if (fits(disks, radius, gap)) {
                const centres = []
                for (const { index, x, y } of disks) centres[index] = { x, y }
                return centres
            }
            break
        }
    }
    return null
}
