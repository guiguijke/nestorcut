// A central square lattice and a perimeter ring leave both large and small
// pockets on round stock. A trial insertion can move all centres; every
// accepted configuration is checked against the inscribed circle.
const TOLERANCE = 0.00005
const MAX_DISKS = 48

function relax(disks, radius, gap) {
    for (let step = 0; step < 650; step++) {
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
            const limit = radius - gap - a.r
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

export function packCircleGridAndRing({ radius, gap, core, count, rim, filler }) {
    if (!Number.isSafeInteger(count) || count < 2 || count >= MAX_DISKS) return null
    const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns)
    const ringCount = 2 * (columns + rows - 2)
    if (count + ringCount >= MAX_DISKS) return null
    const pitch = 2 * core.r + gap
    const disks = []
    for (let row = 0; row < rows; row++) {
        const width = Math.min(columns, count - row * columns)
        for (let col = 0; col < width; col++) {
            disks.push({ id: core.id, r: core.r, x: (col - (width - 1) / 2) * pitch, y: (row - (rows - 1) / 2) * pitch })
        }
    }
    const orbit = radius - rim.r - gap
    for (let k = 0; k < ringCount; k++) {
        const a = (k + 0.5) * 2 * Math.PI / ringCount
        disks.push({ id: rim.id, r: rim.r, x: orbit * Math.cos(a), y: orbit * Math.sin(a) })
    }
    if (!relax(disks, radius, gap)) return null
    let accepted = disks
    while (accepted.length < MAX_DISKS) {
        const site = largestPocket(accepted, radius)
        const trial = [...accepted.map(d => ({ ...d })), { ...site, r: filler.r, id: filler.id }]
        if (!relax(trial, radius, gap)) break
        accepted = trial
    }
    return accepted
}
