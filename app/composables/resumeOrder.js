// Candidat local pour une nouvelle commande. Seule la meilleure disposition
// précédente est essayée. Les dessins, placements et exports restent distincts.
import { normalizeLayouts } from './localBridge'
import { maxFillCounts, comparePriorityScores, priorityScore } from '../utils/maxFillReport.js'
import { compareStockScores, deliveredScore } from '../utils/sheetStock.js'
import { reusableOffcutMm2 } from '../utils/resultQuality.js'

function demandKey(payload) {
    const fill = payload.maxFill
    return JSON.stringify([
        payload.parts.map(p => p.count),
        fill?.exact,
        fill?.fiches.map(f => [f.slug, f.proportion, f.priority]),
    ])
}

// liveLayout est déjà conservé en repère réel dans le résultat. Il lui
// manque le format des tôles rectangulaires et la révision des dessins.
export function resumeSeedFor(payload, result, revisions) {
    if (!revisions?.length || !revisions.every(Boolean) || !payload?.parts?.length) return null
    const layouts = normalizeLayouts(result?.alternatives?.[0]?.solution)
    if (!layouts.length) return null
    return {
        revisions,
        demand: demandKey(payload),
        formats: layouts.map(l => l.container_id ?? 0),
    }
}

export function previousPlan(previous, payload, revisions, key) {
    const seed = previous?.resumeSeed
    const strategy = previous?.alternatives?.[0]?.strategy
    if (!key || previous?.orderSnapshot?.compatibilityKey !== key || !seed
        || !['left', 'bottom', 'balanced', 'grid'].includes(strategy)
        || !revisions?.length || !revisions.every(Boolean)
        || JSON.stringify(seed.revisions) !== JSON.stringify(revisions)
        || seed.demand === demandKey(payload)
        || !Array.isArray(seed.formats) || !Array.isArray(previous.liveLayout?.items)) return null
    const files = previous.orderSnapshot.files
    const fixed = !payload.maxFill && Array.isArray(files)
        && files.every(f => f.mode === 'fixed' && Number.isInteger(f.requested))
    const requested = fixed && new Map(files.map(f => [f.slug, f.requested]))
    return {
        from: previous.slug, strategy,
        fixedIncrease: fixed && payload.parts.some(p => p.count > requested.get(p.file_slug)),
        formats: seed.formats, items: previous.liveLayout.items,
    }
}

// Une reprise partielle doit servir plus de pièces que chaque variante
// libre, sans retirer le moindre exemplaire à la proposition principale.
function improvesCoverage(free, parts, remaining, missing) {
    if (!free.alternatives.every(a => a.report?.unplaced > missing)) return false
    const poses = free.liveLayout?.items
    if (!poses || poses.length !== free.placed) return false
    const gain = new Map(parts.map(p => [p.id, p.count - remaining.get(p.id)]))
    for (const [id] of poses) {
        if (!(gain.get(id) > 0)) return false
        gain.set(id, gain.get(id) - 1)
    }
    return [...gain.values()].some(n => n > 0)
}

function trimmedPlan({ formats, items, strategy, fixedIncrease }, payload, free) {
    const bins = payload.instance?.bins
    const stock = bins ? bins.map(b => b.stock) : [1]
    const layouts = formats.map(container_id => {
        if (!Number.isInteger(container_id) || !(stock[container_id] > 0)) throw new Error('stock')
        stock[container_id]--
        // Déjà en coordonnées réelles, y compris si bord et jeu diffèrent.
        return { container_id, edgeReal: true, placed_items: [] }
    })
    const parts = payload.parts
    const remaining = new Map(parts.map(p => [p.id, p.count]))
    const fill = payload.maxFill
    // Une fiche au maximum vise des copies complètes. En proportions
    // exactes, garder uniquement des lots entiers au nouveau rapport.
    if (fill) {
        const available = new Map()
        for (const [id] of items) available.set(id, (available.get(id) || 0) + 1)
        const copies = fill.fiches.map(f => Math.min(...f.partIds.map(id => available.get(id) || 0)))
        const lots = Math.min(...fill.fiches.map((f, i) => Math.floor(copies[i] / f.proportion)))
        fill.fiches.forEach((f, i) => {
            for (const id of f.partIds) remaining.set(id, fill.exact ? lots * f.proportion : copies[i])
        })
    }
    // Garder les premières poses permet de libérer les dernières tôles.
    // Ne jamais compléter des manques en déplaçant un autre article.
    for (const [id, bin, rotation, x, y] of items) {
        if (!remaining.has(id) || !Number.isInteger(bin) || !layouts[bin]
            || ![rotation, x, y].every(Number.isFinite)) throw new Error('pose')
        if (remaining.get(id) <= 0) continue
        layouts[bin].placed_items.push({ item_id: id, transformation: { rotation, translation: [x, y] } })
        remaining.set(id, remaining.get(id) - 1)
    }
    const missing = [...remaining.values()].reduce((sum, n) => sum + n, 0)
    if (missing && (fill || !fixedIncrease || !improvesCoverage(free, parts, remaining, missing))) return null
    const used = layouts.filter(l => l.placed_items.length)
    if (!used.length) return null
    const maxFill = maxFillCounts({ layouts: used, parts, maxFill: fill })
    const alt = {
        structural: true, selfContained: true, solution: { layouts: used },
        ...(strategy === 'grid' ? {} : { bias: strategy }),
        ...(maxFill ? { maxFill } : {}),
    }
    return { alt, missing }
}

// Ne proposer un remplacement que sur un gain strict : service de la
// commande, objectifs du surplus, stock, puis matière et chute exploitable.
// À égalité ou dans le doute, c'est toujours la recherche libre qui gagne.
function improves(candidate, free, payload) {
    const a = candidate.alternatives[0]
    const b = free.alternatives[0]
    if (b.report.unplaced > 0) return true
    if (payload.maxFill) {
        const ca = a.report.maxFill
        const cb = b.report.maxFill
        if (!ca || !cb) return false
        if (ca.lots !== cb.lots) return ca.lots > cb.lots
        const byPriority = comparePriorityScores(priorityScore(payload.maxFill, ca), priorityScore(payload.maxFill, cb))
        if (byPriority) return byPriority < 0
        if (candidate.placed !== free.placed) return candidate.placed > free.placed
    }
    if (payload.stockPriority) {
        const score = out => deliveredScore(out.alternatives[0].report, out.result.alternatives[0].solution, payload)
        const first = score(candidate)
        const second = score(free)
        if (!first || !second) return false
        const byStock = compareStockScores(first, second)
        if (byStock) return byStock < 0
    }
    if (a.layoutCount !== b.layoutCount) return a.layoutCount < b.layoutCount
    const ar = a.report.sheetAreaMm2
    const br = b.report.sheetAreaMm2
    if (!(ar > 0 && br > 0)) return false
    if (Math.abs(ar - br) > 0.001) return ar < br
    return (reusableOffcutMm2(a) ?? 0) > (reusableOffcutMm2(b) ?? 0) + 0.001
}

// Finalisation isolée : un candidat invalide, ou même son export en échec,
// ne doit en aucun cas invalider le fichier déjà obtenu par recherche libre.
export async function competeWithPrevious(free, resume, payload, assemble) {
    if (!resume || free.cutExportError || !free.alternatives?.length) return free
    const trace = { from: resume.from, candidate: 'invalid' }
    try {
        const trimmed = trimmedPlan(resume, payload, free)
        if (!trimmed) {
            trace.candidate = 'insufficient'
            return { ...free, reoptimization: trace }
        }
        const { alt, missing } = trimmed
        const candidate = await assemble({ problem: payload.problem, alternatives: [alt] })
        const plan = candidate.alternatives?.[0]
        const v = plan?.report
        if (candidate.cutExportError || !plan?.dxfs?.length || v?.unplaced !== missing
            || (missing && candidate.placed + missing !== payload.parts.reduce((n, p) => n + p.count, 0))
            || v.insideSheet !== true || v.spacingOk !== true || v.overlapFree !== true
            || v.edgeOk === false || v.duplicatePoses || v.holesOverflow || v.verifyStatus !== 'measured'
            || (payload.shapedSheets?.length && v.shapeVerified !== true)) {
            return { ...free, reoptimization: trace }
        }
        trace.placed = candidate.placed
        trace.sheets = plan.layoutCount
        trace.candidate = 'outscored'
        const best = free.alternatives[0]
        if ((best.report.unplaced > missing || resume.strategy === best.strategy) && improves(candidate, free, payload)) {
            // Si la stratégie gagnante a déjà un onglet secondaire, y déplacer
            // l'ancienne tête avec ses exports pour ne pas dédoubler cet onglet.
            plan.strategy = resume.strategy
            trace.candidate = 'kept'
            const rank = free.alternatives.findIndex(a => a.strategy === resume.strategy)
            const replaceFirst = (first, rows) => {
                const next = [first, ...rows.slice(1)]
                if (rank > 0) next[rank] = rows[0]
                return next
            }
            const alternatives = replaceFirst(plan, free.alternatives)
            if (rank > 0) {
                const dxfs = best.dxfs.map(d => d.fileName ? {
                    ...d, fileName: d.fileName.replace(/_alt0_part_(\d+\.dxf)$/, `_alt${rank}_part_$1`),
                } : d)
                alternatives[rank] = { ...best, altId: rank, dxfs }
            }
            return {
                ...free, reoptimization: trace, placed: candidate.placed,
                liveLayout: candidate.liveLayout, maxFillStats: candidate.maxFillStats,
                alternatives,
                result: { ...free.result, alternatives: replaceFirst(alt, free.result.alternatives) },
                jobSheets: replaceFirst(candidate.jobSheets[0], free.jobSheets),
            }
        }
    } catch { /* historique illisible : ne pas perdre la solution libre */ }
    return { ...free, reoptimization: trace }
}
