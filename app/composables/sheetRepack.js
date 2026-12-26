// Assemblages par coupes guillotine de boîtes simples ou de paires emboîtées.
// Le contrôle des contours de coupe reste à la charge de la finalisation.
export const REPACK_MAX_PARTS = 30 // un bit par exemplaire, masque signé sur 32 bits
const MAX_BLOCKS = 8000
const MAX_PAIRS = 300000
const MAX_VISITS = 50000

// Les tôles sont interchangeables. Choisir la prochaine parmi celles qui
// contiennent le premier exemplaire restant évite de permuter les tôles.
function cover(candidates, remaining, count) {
    let visits = 0
    const sheets = []
    function visit(mask, slots) {
        if (!mask) return true
        if (!slots) return false
        const first = mask & -mask
        for (const block of candidates) {
            if (++visits > MAX_VISITS) return false
            if (!(block.mask & first) || (block.mask & mask) !== block.mask) continue
            sheets.push(block)
            if (visit(mask ^ block.mask, slots - 1)) return true
            sheets.pop()
        }
        return false
    }
    return visit(remaining, count) ? sheets : null
}

function unpack(block, x = 0, y = 0, sheet = []) {
    if (block.items) {
        for (const pose of block.items) sheet.push({ ...pose, x: x + pose.x, y: y + pose.y })
    } else if (!block.a) {
        sheet.push({ index: block.index, turned: block.turned, x, y })
    } else {
        const { a, b, horizontal } = block
        unpack(a, x, y, sheet)
        unpack(b, x + (horizontal ? a.w : 0), y + (horizontal ? 0 : a.h), sheet)
    }
    return sheet
}

// Constituer des blocs de taille croissante, puis couvrir la commande
// exactement une fois. Les limites portent sur le travail, pas sur l'horloge.
function search(parts, width, height, gap, count, slack, alignment, bias, areas, interlocks) {
    const groups = Array.from({ length: parts.length + 1 }, () => [])
    const seen = new Map()
    const candidates = new Map()
    let blocks = 0
    let pairs = 0
    // Deux blocs portant les mêmes exemplaires sont interchangeables pour
    // la couverture. Départager leurs fronts selon le sens demandé.
    const extent = b => bias === 'left' ? b.w : bias === 'bottom' ? b.h : b.w * b.h

    function add(size, block) {
        const { w, h, area, mask } = block
        if (w > width || h > height || w * h - area > slack) return
        const variants = seen.get(mask) || []
        if (variants.some(other => other.w <= w && other.h <= h)) return
        variants.push(block)
        seen.set(mask, variants)
        groups[size].push(block)
        blocks++
        // Même si toutes les autres tôles étaient pleines, il faudrait
        // au moins cette surface de pièces sur la tôle courante.
        if (width * height - area <= slack) {
            const prev = candidates.get(mask)
            if (!prev || extent(block) < extent(prev) ||
                (extent(block) === extent(prev) && w * h < prev.w * prev.h)) candidates.set(mask, block)
        }
    }

    // Au premier passage, réserver les exemplaires appariables aux duos.
    // Le second autorise aussi leurs placements isolés (effectifs impairs,
    // partenaire déjà utilisé ou incompatible avec la tôle).
    let paired = 0
    if (alignment < 1) {
        for (const pair of interlocks) for (const item of pair.items) paired |= 1 << item.index
    }
    parts.forEach(({ width, height, turn }, index) => {
        if (paired & (1 << index)) return
        const w = width + gap
        const h = height + gap
        const leaf = { index, mask: 1 << index, w, h, area: areas[index], turned: false }
        add(1, leaf)
        if (turn === true && w !== h) add(1, { ...leaf, w: h, h: w, turned: true })
    })

    // Une paire occupe les deux bits des exemplaires. Elle peut donc
    // concourir avec leurs placements isolés et toutes les autres paires.
    for (const { width, height, items } of interlocks) {
        const [{ index: i }, { index: j }] = items
        add(2, { items, mask: (1 << i) | (1 << j), w: width + gap, h: height + gap, area: areas[i] + areas[j] })
    }

    build: for (let size = 2; size <= parts.length; size++) {
        for (let i = 1; i <= size / 2; i++) {
            const left = groups[i]
            const right = groups[size - i]
            for (let j = 0; j < left.length; j++) {
                const a = left[j]
                for (let k = left === right ? j + 1 : 0; k < right.length; k++) {
                    if (++pairs > MAX_PAIRS || blocks >= MAX_BLOCKS) break build
                    const b = right[k]
                    if (a.mask & b.mask) continue
                    const mask = a.mask | b.mask
                    const area = a.area + b.area
                    if (area > width * height) continue
                    if (a.w + b.w <= width && Math.abs(a.h - b.h) <= alignment * height) {
                        add(size, { a, b, mask, area, w: a.w + b.w, h: Math.max(a.h, b.h), horizontal: true })
                    }
                    if (a.h + b.h <= height && Math.abs(a.w - b.w) <= alignment * width) {
                        add(size, { a, b, mask, area, w: Math.max(a.w, b.w), h: a.h + b.h, horizontal: false })
                    }
                }
            }
        }
    }
    const ordered = [...candidates.values()].sort((a, b) => b.area - a.area)
    return cover(ordered, (1 << parts.length) - 1, count)?.map(block => unpack(block)) ?? null
}

/**
 * Boîtes dépliées par exemplaire, dimensions utiles hors marges.
 * Renvoie des tôles complètes en coordonnées utiles ou null en cas d'échec.
 */
export function repackSheets(parts, width, height, gap, maxSheets, bias = 'balanced', interlocks = []) {
    if (!Array.isArray(parts) || !parts.length || parts.length > REPACK_MAX_PARTS ||
        !Number.isInteger(maxSheets) || maxSheets < 1 ||
        !Number.isFinite(gap) || gap < 0 ||
        !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null

    // Un jeu côté droit et haut de chaque boîte, compensé sur le pourtour.
    const w = width + gap
    const h = height + gap
    const capacity = w * h * maxSheets
    const areas = []
    for (const part of parts) {
        if (!Number.isFinite(part?.width) || !Number.isFinite(part?.height) ||
            part.width <= 0 || part.height <= 0) return null
        areas.push((part.width + gap) * (part.height + gap))
    }
    // Une même aire minorante par exemplaire pour toutes ses orientations
    // et associations. Sinon la somme des boîtes simples écarterait les
    // commandes qui ne tiennent que grâce à des emboîtements.
    if (interlocks.length) {
        const boxes = areas.slice()
        for (const { width, height, items } of interlocks) {
            const [{ index: i }, { index: j }] = items
            const ratio = (width + gap) * (height + gap) / (boxes[i] + boxes[j])
            areas[i] = Math.min(areas[i], boxes[i] * ratio)
            areas[j] = Math.min(areas[j], boxes[j] * ratio)
        }
    }
    let slack = areas.reduce((rest, area) => rest - area, capacity)
    // Absorber uniquement les arrondis des sommes de surfaces. Les tests
    // dimensionnels de chaque assemblage restent stricts.
    slack += capacity * Number.EPSILON * (parts.length + 2)
    if (!Number.isFinite(slack) || slack < 0) return null

    // Essayer d'abord les côtés presque alignés pour conserver un budget
    // de recherche suffisant sur les commandes à forte densité.
    return search(parts, w, h, gap, maxSheets, slack, 0.01, bias, areas, interlocks) ??
        search(parts, w, h, gap, maxSheets, slack, 1, bias, areas, interlocks)
}
