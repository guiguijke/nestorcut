/**
 * Remplissage maximum : les comptes par fiche d'une proposition et les phrases qui les
 * disent. Module PUR, sans import : il sert au navigateur (finalisation, dans un worker),
 * à l'écran du résultat, au rapport, au texte copié, au CSV et au PDF.
 *
 * `report.maxFill` = { exact, lots, fiches: [{ slug, proportion, posees, enPlus, priority? }],
 *   fixes: [{ slug, demandees, posees, manquantes }], unplaced, ceilingHit?, fixedIncomplete?, topUp? }.
 *  - lots : le plus petit des « posées ÷ proportion » des pièces cochées, arrondi par défaut ;
 *  - enPlus : pièces posées au-delà des lots (hors proportion) ;
 *  - fixes : les fiches non cochées, qui gardent leur quantité ;
 *  - unplaced : pièces fixes non posées (toujours 0, sauf la livraison partielle N = 0).
 * Les comptes se lisent sur les poses FINALES (après expansion et passes des trous),
 * jamais sur ce que le moteur a rendu.
 */

const TICKED_KEYS = (maxFill) => (Array.isArray(maxFill?.fiches) ? maxFill.fiches : [])

// One rigid block has one item id. In older instances with an id per body,
// a complete copy of the fiche requires one of EACH body.
export function completeCardCopies(counts, ids) {
    return ids.length ? ids.reduce((n, id) => Math.min(n, counts.get(id) || 0), Infinity) : 0
}

export function priorityScore(maxFill, report) {
    const cards = maxFill?.fiches
    if (maxFill?.exact || !report || !cards?.some(f => Number.isSafeInteger(f.priority) && f.priority > 0)) return null
    const copies = new Map(report.fiches?.map(f => [f.slug, f.completeCopies]))
    const totals = new Map()
    for (const f of cards) {
        const n = copies.get(f.slug)
        if (!Number.isFinite(n)) return null
        const rank = Number.isSafeInteger(f.priority) && f.priority > 0 ? f.priority : Infinity
        totals.set(rank, (totals.get(rank) || 0) + n)
    }
    return [-(report.unplaced ?? (report.fixedIncomplete ? 1 : 0)), report.lots,
        ...[...totals.keys()].sort((a, b) => a - b).map(rank => totals.get(rank))]
}

export function comparePriorityScores(a, b) {
    if (!a || !b) return 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i]
    return 0
}

/** Poses finales posées, par id de pièce (chaîne). */
function placedById(layouts) {
    const counts = new Map()
    for (const l of layouts || []) {
        for (const pi of l?.placed_items || []) {
            const id = String(pi.item_id)
            counts.set(id, (counts.get(id) || 0) + 1)
        }
    }
    return counts
}

/**
 * Comptes d'une proposition. `maxFill` : `payload.maxFill` (fiches cochées et leurs
 * ids de pièce) ; `parts` : `payload.parts` (id, file_slug, count). Sans fiche cochée :
 * null. `fixedIncomplete`, `ceilingHit`, `topUp` (état de la recharge) : ce que le
 * calcul sait et que les poses ne disent pas.
 */
export function maxFillCounts({ layouts, parts, maxFill, fixedIncomplete = false, topUp = null }) {
    const ticked = TICKED_KEYS(maxFill)
    if (!ticked.length) return null
    const counts = placedById(layouts)
    const tickedIds = new Set(ticked.flatMap((f) => (f.partIds || []).map(String)))
    const recordsPriority = ticked.length > 1 && !maxFill.exact
    const tracksCompleteCopies = !maxFill.exact && ticked.some((card) => card.priority > 0)

    let lots = Infinity
    const fiches = ticked.map((f) => {
        const ids = (f.partIds || []).map(String)
        const proportion = Number(f.proportion) || 1
        let posees = 0
        for (const id of ids) {
            const n = counts.get(id) || 0
            posees += n
            lots = Math.min(lots, Math.floor(n / proportion))
        }
        return {
            slug: f.slug, proportion, posees, enPlus: 0, _ids: ids.length,
            ...(recordsPriority ? { priority: Number.isSafeInteger(f.priority) && f.priority > 0 ? f.priority : null } : {}),
            ...(tracksCompleteCopies ? { completeCopies: completeCardCopies(counts, ids) } : {}),
        }
    })
    if (!Number.isFinite(lots)) lots = 0
    for (const f of fiches) {
        f.enPlus = f.posees - lots * f.proportion * f._ids
        delete f._ids
    }

    // Fiches fixes : par fichier, dans l'ordre des pièces.
    const fixes = []
    const bySlug = new Map()
    for (const p of parts || []) {
        if (tickedIds.has(String(p.id))) continue
        const demand = Number(p.count) || 0
        const placed = counts.get(String(p.id)) || 0
        if (demand <= 0 && placed <= 0) continue
        let row = bySlug.get(p.file_slug)
        if (!row) {
            row = { slug: p.file_slug, demandees: 0, posees: 0, manquantes: 0 }
            bySlug.set(p.file_slug, row)
            fixes.push(row)
        }
        row.demandees += demand
        row.posees += placed
        row.manquantes += Math.max(0, demand - placed)
    }
    const unplaced = fixes.reduce((n, f) => n + f.manquantes, 0)

    return {
        exact: maxFill?.exact === true,
        lots,
        fiches,
        fixes,
        unplaced,
        ...(maxFill?.ceilingHit === true ? { ceilingHit: true } : {}),
        ...(fixedIncomplete ? { fixedIncomplete: true } : {}),
        ...(topUp ? { topUp: String(topUp) } : {}),
    }
}

/**
 * Sous remplissage maximum, le « demandé » vaut le posé : seules les pièces fixes
 * peuvent manquer. Rend `{ placed, unplaced, requested }` (null sans fiche cochée).
 */
export function maxFillRequested({ layouts, parts, maxFill }) {
    const mf = maxFillCounts({ layouts, parts, maxFill })
    if (!mf) return null
    const placed = [...placedById(layouts).values()].reduce((n, v) => n + v, 0)
    return { placed, unplaced: mf.unplaced, requested: placed + mf.unplaced }
}

/** Quantité « demandée » par fichier, lue du calcul : pièces cochées = posées, fixes = leur quantité. */
export function maxFillRequestedBySlug(mf) {
    if (!mf || typeof mf !== 'object') return null
    const out = {}
    for (const f of mf.fiches || []) out[f.slug] = Number(f.posees) || 0
    for (const f of mf.fixes || []) out[f.slug] = Number(f.demandees) || 0
    return Object.keys(out).length ? out : null
}

/** Nom affiché d'une fiche : celui du dessin, sans son extension. */
export function cardLabel(name) {
    return String(name ?? '').replace(/\.(dxf|dwg|job)$/i, '')
}

/**
 * Les phrases de l'écran, dans l'ordre : `[{ kind, text }]`.
 *  - 'lots'   : « 60 lots : 60 A, 120 B, + 11 B » (plusieurs fiches cochées) ;
 *  - 'single' : « Maximum posé : 84 A » (une seule fiche cochée) ;
 *  - 'fixed'  : « Quantités fixes : 3 C, toutes placées » (seulement si toutes sont posées) ;
 *  - 'ceiling': « Plafond de 10 000 pièces atteint ».
 * `t`, `tp` : traducteurs de l'écran ; `nameOf(slug)` : nom de la fiche.
 */
export function maxFillLines(mf, { t, tp, nameOf }) {
    if (!mf || !Array.isArray(mf.fiches) || !mf.fiches.length) return []
    const name = (slug) => cardLabel(typeof nameOf === 'function' ? nameOf(slug) : slug)
    const out = []
    if (mf.fiches.length === 1) {
        const f = mf.fiches[0]
        out.push({ kind: 'single', text: t('report.maxFillSingle', { list: `${f.posees} ${name(f.slug)}` }) })
    } else {
        const bases = mf.fiches.map((f) => `${f.posees - f.enPlus} ${name(f.slug)}`)
        const extras = mf.fiches
            .filter((f) => f.enPlus > 0)
            .map((f) => t('report.lotsExtra', { list: `${f.enPlus} ${name(f.slug)}` }))
        out.push({ kind: 'lots', text: tp('report.lots', Number(mf.lots) || 0, { list: [...bases, ...extras].join(', ') }) })
    }
    const fixes = (mf.fixes || []).filter((f) => f.demandees > 0)
    if (fixes.length && !(Number(mf.unplaced) > 0)) {
        out.push({ kind: 'fixed', text: t('report.fixedPlaced', { list: fixes.map((f) => `${f.posees} ${name(f.slug)}`).join(', ') }) })
    }
    if (mf.ceilingHit === true) out.push({ kind: 'ceiling', text: t('report.maxFillCeiling') })
    return out
}

/** Slugs de toutes les fiches nommées par un rapport de lots (cochées et fixes) et par le plan du builder. */
export function maxFillSlugs(reportMaxFill, payloadMaxFill = null) {
    return [
        ...(reportMaxFill?.fiches || []).map((f) => f?.slug),
        ...(reportMaxFill?.fixes || []).map((f) => f?.slug),
        ...(payloadMaxFill?.fiches || []).map((f) => f?.slug),
    ].filter(Boolean)
}
