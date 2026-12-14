// A central square lattice and a perimeter ring leave both large and small
// pockets on round stock. A trial insertion can move all centres; every
// accepted configuration is checked against the inscribed circle.
const TOLERANCE = 0.00005
const MAX_DISKS = 48

// Shared across all attempted insertions. Count one unit per pair in a sweep,
// including projected pairs that are already far enough apart.
const MAX_RESTART_PAIR_CHECKS = 220_000_000
const MAX_RESTARTS = 640

function relax(disks, radius, gap, edge, steps = 650) {
    for (let step = 0; step < steps; step++) {
        let worst = 0
        for (let i = 0; i < disks.length; i++) {
            const a = disks[i]
            for (let j = 0; j < i; j++) {
                const b = disks[j], dx = a.x - b.x, dy = a.y - b.y
                const limit = a.r + b.r + gap
                const squared = dx * dx + dy * dy
                if (squared >= limit * limit) continue
                const distance = Math.sqrt(squared)
                if (!distance) return false
                const overlap = limit - distance
                const shift = overlap / (2 * distance)
                a.x += shift * dx
                a.y += shift * dy
                b.x -= shift * dx
                b.y -= shift * dy
                worst = Math.max(worst, overlap)
            }
        }
        for (const a of disks) {
            const limit = radius - edge - a.r
            if (limit <= 0) return false
            const distance = Math.sqrt(a.x * a.x + a.y * a.y)
            if (distance <= limit) continue
            worst = Math.max(worst, distance - limit)
            a.x *= limit / distance
            a.y *= limit / distance
        }
        if (worst <= TOLERANCE) return true
    }
    return false
}

export { relax as relaxDiskCentres }

function largestPocket(disks, radius) {
    let best = -Infinity, bx = 0, by = 0
    function sample(x, y) {
        let clearance = radius - Math.sqrt(x * x + y * y)
        if (clearance <= best) return
        for (const d of disks) {
            const dx = x - d.x, dy = y - d.y
            clearance = Math.min(clearance, Math.sqrt(dx * dx + dy * dy) - d.r)
            if (clearance <= best) return
        }
        best = clearance
        bx = x
        by = y
    }
    const step = radius / 24
    for (let i = -24; i <= 24; i++) for (let j = -24; j <= 24; j++) sample(i * step, j * step)
    for (let h = step / 2; h > step / 128; h /= 2) {
        const x = bx, y = by
        for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) sample(x + i * h, y + j * h)
    }
    return { x: bx, y: by }
}

// A jammed insertion needs a different arrangement of neighbours. Repeatedly
// exchange a few centres, perturb them on the scale of the smallest disk and
// project again. The search may explore infeasible states; only a fully
// relaxed arrangement ever leaves this function.
function overlapEnergy(disks, radius, gap, edge) {
    let energy = 0
    for (const [i, a] of disks.entries()) {
        const outside = Math.max(0, Math.hypot(a.x, a.y) + a.r + edge - radius)
        energy += outside * outside
        for (let j = 0; j < i; j++) {
            const b = disks[j]
            const overlap = Math.max(0, a.r + b.r + gap - Math.hypot(a.x - b.x, a.y - b.y))
            energy += overlap * overlap
        }
    }
    return energy
}

async function rearrange(original, radius, gap, edge, work, shouldStop) {
    const n = original.length
    const radiusScale = Math.min(...original.map(d => d.r))
    const checksPerSweep = n * (n - 1) / 2
    let nearby = original, nearbyEnergy = overlapEnergy(original, radius, gap, edge)
    let seed = 57691
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 4294967296
    }
    async function project(trial, sweeps) {
        while (sweeps > 0) {
            const chunk = Math.min(64, sweeps)
            if (work.left < chunk * checksPerSweep || shouldStop()) return false
            if (performance.now() >= work.yieldAt) {
                await new Promise(resolve => setTimeout(resolve, 0))
                if (shouldStop()) return false
                work.yieldAt = performance.now() + 12
            }
            work.left -= chunk * checksPerSweep
            if (relax(trial, radius, gap, edge, chunk)) return true
            sweeps -= chunk
        }
        return false
    }
    for (let attempt = 0; attempt < MAX_RESTARTS; attempt++) {
        if (work.left < 64 * checksPerSweep || shouldStop()) break
        const base = attempt % 3 === 0 ? original : nearby
        const trial = base.map(d => ({ ...d }))
        for (let swap = 0; swap < 1 + attempt % 4; swap++) {
            const a = trial[Math.floor(random() * n)], b = trial[Math.floor(random() * n)]
            const x = a.x, y = a.y
            a.x = b.x
            a.y = b.y
            b.x = x
            b.y = y
        }
        const amplitude = radiusScale * (0.3 + 0.7 * (attempt % 5))
        for (const d of trial) {
            d.x += (random() + random() + random() - 1.5) * amplitude
            d.y += (random() + random() + random() - 1.5) * amplitude
        }
        if (await project(trial, 450)) return trial
        const energy = overlapEnergy(trial, radius, gap, edge)
        // Periodic restarts and occasional uphill moves avoid a single jammed topology.
        if (attempt % 48 === 0 || energy < nearbyEnergy || random() < 0.04) {
            nearbyEnergy = energy
            nearby = trial
        }
        if (energy < radiusScale * radiusScale * 0.00001 && await project(trial, 5000)) return trial
    }
    return null
}

export async function packCircleGridAndRing({ radius, gap, edge, core, count, rim, filler, minRim, minFiller, shouldStop }) {
    if (!Number.isSafeInteger(count) || count < 2 || count >= MAX_DISKS) return null
    const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns)
    const ringCount = 2 * (columns + rows - 2)
    if (ringCount < minRim || count + ringCount + minFiller > MAX_DISKS) return null
    const pitch = 2 * core.r + gap
    const disks = []
    for (let row = 0; row < rows; row++) {
        const width = Math.min(columns, count - row * columns)
        for (let col = 0; col < width; col++) {
            disks.push({ id: core.id, r: core.r, x: (col - (width - 1) / 2) * pitch, y: (row - (rows - 1) / 2) * pitch })
        }
    }
    const orbit = radius - rim.r - edge
    for (let k = 0; k < ringCount; k++) {
        const a = (k + 0.5) * 2 * Math.PI / ringCount
        disks.push({ id: rim.id, r: rim.r, x: orbit * Math.cos(a), y: orbit * Math.sin(a) })
    }
    if (!relax(disks, radius, gap, edge)) return null
    const work = { left: MAX_RESTART_PAIR_CHECKS, yieldAt: performance.now() + 12 }
    let accepted = disks
    while (accepted.length < MAX_DISKS && !shouldStop()) {
        const site = largestPocket(accepted, radius)
        const trial = [...accepted.map(d => ({ ...d })), { ...site, r: filler.r, id: filler.id }]
        if (relax(trial, radius, gap, edge)) {
            accepted = trial
            continue
        }
        if (edge === gap) break
        const rearranged = await rearrange(trial, radius, gap, edge, work, shouldStop)
        if (!rearranged) break
        accepted = rearranged
    }
    return accepted
}
