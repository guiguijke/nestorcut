/**
 * Remplissage maximum par fiche, lot 3 : l'orchestrateur « 3i ».
 *
 * À la place de l'appel `runPool` d'un calcul ordinaire, quand le constructeur a
 * posé `payload.maxFill`. Même forme de retour que `runPool`
 * ({ ok, result, error, memory }) : la finalisation, les contrôles, les fichiers
 * et le rapport restent ceux d'aujourd'hui.
 *
 * Pour chaque sens choisi, un parcours en trois étapes (plan, section 4.2) :
 *  1. un calcul à la borne d'aire (chaque fiche cochée demandée N_ub x proportion
 *     fois, les fiches fixes à leur quantité) donne une borne basse `lb` : ses
 *     lots complets, s'il a posé toutes les pièces fixes ;
 *  2. une dichotomie cherche le plus grand nombre de lots N* qui tiennent EN
 *     ENTIER, fiches fixes comprises (un essai réussit s'il pose toute sa
 *     demande, garde d'embouchure comprise : piège 14j) ;
 *  3. sans « proportion exacte », une recharge ajoute les pièces cochées qui
 *     rentrent encore : chaque tôle utilisée devient une tôle de stock 1 dont
 *     les contours posés sont des trous, les tôles restées vides s'ajoutent
 *     sans trou.
 *
 * Forme des sous-calculs (option A, confirmée le 28/11) : UNE recherche par
 * sous-calcul, `runPool(`${jobSlug}-mf<k>`, payload, { walks: 1, concurrency: 1 })`,
 * un seul sens, budgets explicites (jamais `profile.timeBudgetSec`), graine
 * dérivée par sens et par sous-calcul (piège 16b). Seul l'essai N = 0 (fiches
 * fixes seules, quand l'étape 1 a perdu une pièce fixe) garde la forme du pool
 * d'aujourd'hui (8 recherches, concurrence et mur du palier).
 *
 * Un seul budget de workers pour tout le job, `effectiveWalks(concurrence du
 * palier)` (2 sur téléphone) : les sens tournent ensemble dans cette limite, et
 * l'essai N = 0, qui la prend toute, attend que plus aucun sous-calcul ne soit
 * en vol ; aucun ne part avant sa fin. Le plafond de 60 s est suspendu de la
 * fermeture de cette porte à la fin de l'essai.
 *
 * Module SANS Nuxt (aucun import `~~/` ni `~/`) : `runPool`, `isCancelled`, la
 * forme du pool de l'essai N = 0 et l'horloge sont passés en paramètres, pour
 * que vitest et un banc sous Node pilotent le vrai code.
 *
 * Ids (piège 3b) : les ids d'un sous-calcul sont renumérotés 0..n-1 dès qu'un
 * item en est retiré (demande nulle) ; `engineConfig.raw_holes` et
 * `closedOuterById` sont re-clés, et les poses, les `thin_items` et les refus
 * nommés reviennent aux ids de l'instance du CONSTRUCTEUR (que la finalisation
 * passe ensuite par `meta.idMap`). Une tôle s'identifie par son rang dans
 * `layouts`, jamais par `container_id` (pièges 51 et 52).
 *
 * Trous remplis par blocs (`payload.maxFill.blocks`) : chaque type d'hôte à
 * gabarit est FERMÉ dans l'instance du moteur. Juste après chaque sous-calcul,
 * `runSub` déplie chaque pose d'hôte fermé en hôte + pièces de son gabarit
 * (`expandBlocks`) : comptes, lots, réduction, images, recharge et assemblage
 * voient de vraies pièces. Seul le jugement « l'essai a tout posé » lit les
 * poses brutes (la demande du moteur ne compte pas les pièces des trous).
 */
import { deriveSeed, dirBiases, effectiveWalks, liveSheets } from './localPool.js'
import { directionClearance, packBlockRows } from './blockRowPacking.js'
import { addCircleSurplus, addMissingFixedCircle, canRepairFixedCircles, MAX_REPAIR_DISKS, relaxedDiskLayout, roundSheetCandidate } from './circleTopUp.js'
import { MAX_RELAXATION_DISKS } from './diskRelaxation.js'
import { comparePriorityScores, completeCardCopies, priorityScore } from '../utils/maxFillReport.js'
import { adaptivePlateauPatienceSec } from '../utils/plateauPatience.js'
import { netInflatedArea } from '../utils/maxFillBound.js'

// ---------------------------------------------------------------------------
// Réglages (nommés pour que le banc les règle).
// ---------------------------------------------------------------------------

/** Plafond de la recherche, compté depuis le début de l'étape 1 (l'essai N = 0 n'y entre pas). */
export const MAX_FILL_CAP_SEC = 60
/** Essais au plus par sens (montée au-dessus de N_ub comprise). */
export const MAX_FILL_MAX_TRIALS = 8
/** Étape 1 qui pose tout : montée par paliers de 25 %, deux essais au plus. */
export const MAX_FILL_CLIMB = Object.freeze({ steps: 2, ratio: 1.25 })
/** Demande totale du moteur au plus (MAX_TOTAL_PARTS du serveur). */
export const MAX_FILL_TOTAL_CEILING = 10000
/** Base des graines de sens : graine(sens d, sous-calcul s) = derive(derive(maître, base + d), s). */
const SEED_BASE = 2000
const DIR_ORDER = ['left', 'bottom', 'balanced']
const FIXED_REPAIR = Object.freeze({ candidates: 4, probes: 8, probeSec: 2, windowMs: 16_000 })
// Supplemental layouts are reproducible even when the ordinary search seed changes.
const FIXED_REPAIR_SEED = 1n

/**
 * Budgets des sous-calculs, en secondes (entiers : `time_budget_sec` est un u64).
 * Étape 1 et essais : 6 s (valeur « pb6 » de l'essai du 28/11) ; étape 1 avec une
 * seule fiche cochée : 15 s par recherche (c'est alors tout le calcul) ; recharge : 15 s.
 * Gros calculs : de `smallParts` à `bigParts` pièces demandées, le budget d'une
 * recherche irait linéairement de 6 s à `bigSec`. Banc du lot 3 (environ 1 050
 * pièces, une tôle 3000 x 3200) : à 6 s, 300 lots et la recharge faite en 52 s ;
 * de 10 à 15 s, 295 à 300 lots, le plafond de 60 s coupe et la recharge saute.
 * Règle retenue : 6 s partout (`bigSec` = 6, la rampe est plate).
 *
 * Une seule fiche cochée : l'étape 1 est reprise avec la graine dérivée suivante
 * tant que la fenêtre `step1SingleWindow` n'est pas écoulée (au plus
 * `step1SingleAttempts` recherches de `step1Single` s chacune, raccourcies au reste
 * de la fenêtre et du plafond) ; le meilleur résultat qui pose toutes les pièces
 * fixes est gardé, puis la dichotomie part de lui comme avec plusieurs fiches
 * (l'étape 1 est livrée telle quelle si aucun essai ne fait mieux). Banc du
 * lot 3 (S3, 112 étapes 1 sur 8 graines) : le moteur ne
 * distingue pas une pièce fixe d'une pièce cochée de taille voisine (il compte
 * les pièces non posées), une recherche s'arrête souvent d'elle-même en moins
 * de 3 s (arrêt par itérations, que plus de budget ne change pas), et trois
 * étapes 1 sur quatre perdent une C ; les autres donnent surtout 83 lots (82 à
 * 84, rarement 80 ou 81). Une seule recherche donnait 81 et 82 lots sur les
 * graines 1 et 2 du banc.
 */
export const MAX_FILL_BUDGETS = Object.freeze({
    step1: 6,
    step1Single: 15,
    step1SingleWindow: 30,
    step1SingleAttempts: 16,
    trial: 6,
    topUp: 15,
    bigSec: 6,
    smallParts: 200,
    bigParts: 1000,
})

/** Règle des gros calculs : budget d'une recherche (étape 1 ou essai) selon les pièces demandées. */
export function searchBudgetSec(nParts, budgets = MAX_FILL_BUDGETS, base = budgets.trial) {
    const n = Math.max(0, Number(nParts) || 0)
    const small = Number(budgets.smallParts) || 0
    const big = Math.max(small + 1, Number(budgets.bigParts) || 0)
    if (n <= small) return base
    if (n >= big) return budgets.bigSec
    return Math.round(base + ((n - small) / (big - small)) * (budgets.bigSec - base))
}

/** Budget nominal d'un sous-calcul (avant d'être raccourci au temps restant). */
export function subRunBudgetSec(stage, { nParts = 0, single = false } = {}, budgets = MAX_FILL_BUDGETS) {
    if (stage === 'step1') return single ? budgets.step1Single : searchBudgetSec(nParts, budgets, budgets.step1)
    if (stage === 'topUp') return budgets.topUp
    return searchBudgetSec(nParts, budgets, budgets.trial)
}

/**
 * Recharge sautée (le rapport le dit, champ `topUp`) : au-delà de
 * `maxPlacedPieces` pièces posées (autant de trous), ou à espacement 0 quand
 * `zeroSpacing` est vrai (des trous qui se touchent). Par défaut : jamais.
 * Banc du lot 3 : la recharge prend 0,4 à 2,5 s jusqu'à 189 trous et 4,8 s
 * pour 406 ; à espacement 0 le moteur accepte des trous qui se touchent
 * (24 B posés, aucun recouvrement). Aucun seuil n'est donc utile.
 */
export const MAX_FILL_TOPUP_SKIP = Object.freeze({ maxPlacedPieces: Infinity, zeroSpacing: false })

export function topUpSkipReason(placedCount, space, rules = MAX_FILL_TOPUP_SKIP) {
    if (Number(placedCount) > Number(rules?.maxPlacedPieces ?? Infinity)) return 'too_many_pieces'
    if (rules?.zeroSpacing && !(Number(space) > 0)) return 'zero_spacing'
    return null
}

// ---------------------------------------------------------------------------
// Lecture du payload, demandes, renumérotation.
// ---------------------------------------------------------------------------

/**
 * Gabarits des hôtes fermés (`payload.maxFill.blocks`, ids de l'instance résolue),
 * réduits à ceux dont l'hôte et toutes les pièces sont dans l'instance :
 * `{ hostId, fills: [{ itemId, rot, lx, ly }], k: Map(id de pièce -> nombre dans le gabarit) }`.
 */
function readBlocks(mf, present) {
    const out = []
    for (const b of Array.isArray(mf?.blocks) ? mf.blocks : []) {
        const hostId = Number(b?.hostItemId)
        const fills = (Array.isArray(b?.fills) ? b.fills : []).map((f) => ({
            itemId: Number(f?.itemId),
            rot: Number(f?.rot) || 0,
            lx: Number(f?.lx) || 0,
            ly: Number(f?.ly) || 0,
        }))
        if (!present.has(hostId) || !fills.length || fills.some((f) => !present.has(f.itemId))) continue
        const k = new Map()
        for (const f of fills) k.set(f.itemId, (k.get(f.itemId) || 0) + 1)
        out.push({ hostId, fills, k })
    }
    return out
}

/**
 * Ce que l'orchestrateur lit de `payload.maxFill` et de l'instance : fiches
 * cochées (ids de l'instance résolue), proportion par item, demandes fixes,
 * sens canoniques, gabarits des hôtes fermés (`blocks`, `blockOf` : id d'hôte -> gabarit).
 *
 * `maxLots` compte les pièces LIVRÉES (plafond de 10 000, plan 3.2) : avec des
 * blocs et hors exact, un lot livre en plus les pièces des gabarits des hôtes
 * cochés au-delà de la proportion de leur fiche, et un hôte fixe livre F x son
 * gabarit. En exact, jamais plus que la demande : la somme des proportions.
 * Même règle que le constructeur (`nUb`, `ceilingHit`).
 */
export function maxFillPlan(payload) {
    const mf = payload?.maxFill || {}
    const items = payload?.instance?.items || []
    const present = new Set(items.map((it) => it.id))
    const fiches = (mf.fiches || []).map((f) => ({
        slug: f.slug,
        proportion: Math.max(1, Math.trunc(Number(f.proportion)) || 1),
        ...(Number.isSafeInteger(f.priority) && f.priority > 0 ? { priority: f.priority } : {}),
        itemIds: (f.itemIds || []).map(Number).filter((id) => present.has(id)),
    }))
    const propById = new Map()
    for (const f of fiches) for (const id of f.itemIds) propById.set(id, f.proportion)
    const fixed = new Map()
    for (const it of items) if (!propById.has(it.id)) fixed.set(it.id, Math.max(0, Math.trunc(Number(it.demand)) || 0))
    const fixedTotal = [...fixed.values()].reduce((n, d) => n + d, 0)
    const ratioSum = [...propById.values()].reduce((n, p) => n + p, 0)
    const exact = mf.exact === true
    const blocks = readBlocks(mf, present)
    let deliveredRatio = ratioSum
    let deliveredFixed = fixedTotal
    if (blocks.length && !exact) {
        const perFill = new Map()
        for (const b of blocks) {
            if (!propById.has(b.hostId)) {
                deliveredFixed += (fixed.get(b.hostId) || 0) * b.fills.length
                continue
            }
            const ph = propById.get(b.hostId)
            for (const [id, k] of b.k) perFill.set(id, (perFill.get(id) || 0) + ph * k)
        }
        for (const [id, total] of perFill) deliveredRatio += Math.max(0, total - (propById.get(id) || 0))
    }
    return {
        exact,
        ranked: !exact && fiches.some(f => f.priority != null),
        nUb: Math.max(0, Math.trunc(Number(mf.nUb)) || 0),
        ceilingHit: Boolean(mf.ceilingHit),
        single: fiches.length === 1,
        fiches,
        propById,
        fixed,
        fixedTotal,
        ratioSum,
        maxLots: deliveredRatio > 0 ? Math.max(0, Math.floor((MAX_FILL_TOTAL_CEILING - deliveredFixed) / deliveredRatio)) : 0,
        itemIds: items.map((it) => it.id),
        directions: dirBiases(payload?.engineConfig?.biases),
        blocks,
        blockOf: new Map(blocks.map((b) => [b.hostId, b])),
        // Tous les trous remplis le sont par des gabarits (ni paquets, ni trou laissé ouvert au
        // moteur) : les images en direct les montrent déjà remplis (`liveItemsBack`).
        holesLive: blocks.length > 0 && !payload?.meta && !Object.keys(payload?.engineConfig?.raw_holes || {}).length,
    }
}

/**
 * Demandes d'un essai à `n` lots : N x proportion par fiche cochée, fiches fixes
 * à leur quantité. Blocs : une pièce de gabarit n'est demandée dehors qu'à
 * max(0, N x p_f - somme des H_h x k_hf), H_h = hôtes demandés du type h (N x p_h
 * s'il est coché, sa quantité s'il est fixe). Même règle dans les deux modes.
 */
export function trialDemands(plan, n) {
    const out = new Map()
    for (const id of plan.itemIds) {
        out.set(id, plan.propById.has(id) ? n * plan.propById.get(id) : plan.fixed.get(id) || 0)
    }
    for (const b of plan.blocks || []) {
        const hosts = out.get(b.hostId) || 0
        if (!(hosts > 0)) continue
        for (const [id, k] of b.k) if (out.has(id)) out.set(id, Math.max(0, out.get(id) - hosts * k))
    }
    return out
}

/**
 * Instance d'un sous-calcul : les items à demande nulle sont retirés (jagua les
 * laisse tomber puis exige des ids consécutifs, piège 3b), les autres
 * renumérotés 0..n-1. `raw_holes` et `closedOuterById` sont re-clés (entrées
 * des items retirés supprimées). `toResolved[nouvel id]` = id de l'instance du
 * constructeur ; `toOriginal` = la même correspondance composée avec `meta.idMap`.
 */
export function renumberSubRun(payload, demands) {
    const items = payload?.instance?.items || []
    const kept = items.filter((it) => (Number(demands.get(it.id)) || 0) > 0)
    const toResolved = kept.map((it) => it.id)
    const newIdOf = new Map(toResolved.map((id, i) => [id, i]))
    const rekey = (obj) => {
        if (!obj || typeof obj !== 'object') return null
        const out = {}
        for (const [key, value] of Object.entries(obj)) {
            const n = newIdOf.get(Number(key))
            if (n != null) out[String(n)] = value
        }
        return out
    }
    const rawHoles = rekey(payload?.engineConfig?.raw_holes)
    const idMap = Array.isArray(payload?.meta?.idMap) ? payload.meta.idMap : null
    return {
        items: kept.map((it, i) => ({ ...it, id: i, demand: Math.trunc(Number(demands.get(it.id))) })),
        rawHoles: rawHoles && Object.keys(rawHoles).length ? rawHoles : null,
        closedOuterById: rekey(payload?.maxFill?.closedOuterById) || {},
        toResolved,
        toOriginal: toResolved.map((id) => (idMap ? idMap[id] : id)),
    }
}

/** Layouts d'une alternative (BPP : `layouts`, SPP : `layout`). */
function layoutsOf(alt) {
    const sol = alt?.solution
    if (Array.isArray(sol?.layouts)) return sol.layouts
    return sol?.layout ? [sol.layout] : []
}

/** Copie de l'alternative, poses ramenées aux ids du constructeur (transformations copiées). */
export function mapPlacementsBack(alt, toResolved) {
    const layouts = layoutsOf(alt).map((l) => ({
        ...l,
        placed_items: (l.placed_items || []).map((pi) => ({
            ...pi,
            item_id: toResolved[pi.item_id] ?? pi.item_id,
            transformation: {
                ...(pi.transformation || {}),
                translation: [...(pi.transformation?.translation || [0, 0])],
            },
        })),
    }))
    return { ...alt, solution: { ...(alt?.solution || {}), layouts } }
}

const normDeg = (deg) => ((deg % 360) + 360) % 360

/** Pose d'une pièce de gabarit (rot, lx, ly dans le repère de l'hôte) pour un hôte posé à (h, tx, ty) : rotation (h + r) mod 360, translation R(h)·(lx, ly) + t (comme `expandPacks`). */
function composeFill(h, tx, ty, f) {
    const deg = Number(h) || 0
    const [c, s] = rotCosSin(deg)
    return { rot: normDeg(deg + f.rot), x: c * f.lx - s * f.ly + tx, y: s * f.lx + c * f.ly + ty }
}

/**
 * Blocs : chaque pose d'hôte fermé est suivie, dans SA tôle (pièges 51 et 52), des
 * pièces de son gabarit, marquées `_block = { host: rang de la pose d'hôte dans la
 * tôle, role: 'fill' }`. `cost_detail`, `seed`, `bias` recopiés ; l'alternative
 * reçue n'est pas modifiée. Sans bloc : l'alternative telle quelle.
 */
export function expandBlocks(alt, plan) {
    const blockOf = plan?.blockOf
    if (!blockOf?.size) return alt
    const layouts = layoutsOf(alt).map((l) => {
        const placed = []
        for (const pi of l.placed_items || []) {
            placed.push(pi)
            const b = blockOf.get(pi.item_id)
            if (!b) continue
            const host = placed.length - 1
            const t = pi.transformation || {}
            const tx = t.translation?.[0] ?? 0
            const ty = t.translation?.[1] ?? 0
            for (const f of b.fills) {
                const p = composeFill(t.rotation ?? 0, tx, ty, f)
                placed.push({ item_id: f.itemId, transformation: { rotation: p.rot, translation: [p.x, p.y] }, _block: { host, role: 'fill' } })
            }
        }
        return { ...l, placed_items: placed }
    })
    return { ...alt, solution: { ...(alt?.solution || {}), layouts } }
}

/** Image de l'étape 1 (`[id, rang, rot, x, y]`, ou `[id, rot, x, y]`) : ids ramenés à ceux du constructeur, hôtes fermés dépliés. */
function liveItemsBack(items, toResolved, plan) {
    const out = []
    for (const raw of items) {
        if (!Array.isArray(raw)) {
            out.push(raw)
            continue
        }
        const id = toResolved?.[raw[0]] ?? raw[0]
        out.push([id, ...raw.slice(1)])
        const b = plan?.blockOf?.get(id)
        if (!b) continue
        const five = raw.length >= 5
        const [h, x, y] = five ? [raw[2], raw[3], raw[4]] : [raw[1], raw[2], raw[3]]
        for (const f of b.fills) {
            const p = composeFill(h, Number(x) || 0, Number(y) || 0, f)
            out.push(five ? [f.itemId, raw[1], p.rot, p.x, p.y] : [f.itemId, p.rot, p.x, p.y])
        }
    }
    return out
}

/** Marques `_block` retirées (rien de nouveau n'arrive à la finalisation ni à l'enregistrement). */
function withoutBlockMarks(alt) {
    const layouts = layoutsOf(alt).map((l) => ({
        ...l,
        placed_items: (l.placed_items || []).map((pi) => {
            if (!pi?._block) return pi
            const { _block, ...rest } = pi
            return rest
        }),
    }))
    return { ...alt, solution: { ...(alt?.solution || {}), layouts } }
}

/** Ids d'un sous-calcul (thin_items...) ramenés aux ids du constructeur. */
export function mapIdsBack(ids, toResolved) {
    return (Array.isArray(ids) ? ids : [])
        .map((id) => toResolved[Number(id)])
        .filter((id) => Number.isInteger(id))
}

/** Refus nommé du moteur (`item_unplaceable:<id>`, `item_geometry:<id>`) ramené aux ids du constructeur. */
export function remapErrorIds(error, toResolved) {
    return String(error ?? '').replace(/(^|[^a-z_])(item_(?:unplaceable|geometry)):(\d+)/g,
        (m, pre, kind, id) => `${pre}${kind}:${toResolved[Number(id)] ?? id}`)
}

const REFUSAL = /(?:^|[^a-z_])item_(?:unplaceable|geometry):\d+/
const UNPLACEABLE = /(?:^|[^a-z_])item_unplaceable:(\d+)/

// ---------------------------------------------------------------------------
// Comptes et lots.
// ---------------------------------------------------------------------------

export function placedCounts(alt) {
    const counts = new Map()
    for (const l of layoutsOf(alt)) {
        for (const pi of l.placed_items || []) counts.set(pi.item_id, (counts.get(pi.item_id) || 0) + 1)
    }
    return counts
}

function placedTotal(alt) {
    return layoutsOf(alt).reduce((n, l) => n + (l.placed_items?.length || 0), 0)
}

/** Toute la demande est posée (garde d'embouchure comprise : `cost_detail.unplaced`). */
export function isComplete(alt, demands) {
    if (Number(alt?.cost_detail?.unplaced) > 0) return false
    const counts = placedCounts(alt)
    for (const [id, d] of demands) if ((counts.get(id) || 0) < d) return false
    return true
}

/** Lots complets : le plus petit des `posées ÷ proportion`, par item coché, arrondi par défaut. */
export function lotsOf(counts, plan) {
    if (!plan.propById.size) return 0
    let lots = Infinity
    for (const [id, p] of plan.propById) lots = Math.min(lots, Math.floor((counts.get(id) || 0) / p))
    return Number.isFinite(lots) ? lots : 0
}

function fixedPlaced(counts, plan) {
    for (const [id, d] of plan.fixed) if (d > 0 && (counts.get(id) || 0) < d) return false
    return true
}

function missingFixedCopy(counts, plan) {
    let missing = null
    for (const [id, demand] of plan.fixed) {
        const deficit = demand - (counts.get(id) || 0)
        if (deficit === 0) continue
        if (deficit !== 1 || missing != null) return null
        missing = id
    }
    return missing
}

function rememberFixedRepairCandidate(st, alt, plan) {
    if (!st.fixedRepairCandidates || placedTotal(alt) >= MAX_REPAIR_DISKS) return
    const counts = placedCounts(alt)
    if (missingFixedCopy(counts, plan) == null) return
    const lots = lotsOf(counts, plan)
    if (lots <= st.bestLots) return
    st.fixedRepairCandidates.push({ alt, lots })
    st.fixedRepairCandidates.sort((a, b) => b.lots - a.lots)
    if (st.fixedRepairCandidates.length > FIXED_REPAIR.candidates) st.fixedRepairCandidates.pop()
}

/**
 * Ramené à `lots` lots complets : exactement lots x proportion pièces par item
 * coché ; les pièces en trop sont retirées des dernières tôles vers les premières
 * (dernière pose d'abord), les fixes gardées, les tôles devenues vides retirées.
 * Ordre de retrait (blocs) : 1. les hôtes cochés en trop, avec leurs pièces de trou
 * tant que la fiche de chaque pièce reste au-dessus de son compte (les autres
 * restent posées) ; 2. les pièces cochées libres ; 3. les pièces de trou (le trou
 * reste en partie vide). Retirer une pièce posée ne crée jamais de chevauchement.
 * Sans bloc, seule l'étape 2 joue : les premières poses de chaque item sont gardées.
 */
export function trimToLots(alt, lots, plan) {
    const counts = placedCounts(alt)
    const extra = new Map([...plan.propById].map(([id, p]) => [id, Math.max(0, (counts.get(id) || 0) - lots * p)]))
    const take = (id) => {
        const e = extra.get(id) || 0
        if (e <= 0) return false
        extra.set(id, e - 1)
        return true
    }
    const src = layoutsOf(alt).map((l) => l.placed_items || [])
    const gone = src.map((placed) => new Array(placed.length).fill(false))
    const blockOf = plan.blockOf || new Map()
    if (blockOf.size) {
        for (let r = src.length - 1; r >= 0; r--) {
            const placed = src[r]
            const fillsOf = new Map()
            placed.forEach((pi, j) => {
                const h = pi._block?.host
                if (h == null) return
                if (!fillsOf.has(h)) fillsOf.set(h, [])
                fillsOf.get(h).push(j)
            })
            for (let i = placed.length - 1; i >= 0; i--) {
                const pi = placed[i]
                if (pi._block || !blockOf.has(pi.item_id) || !plan.propById.has(pi.item_id) || !take(pi.item_id)) continue
                gone[r][i] = true
                for (const j of fillsOf.get(i) || []) if (take(placed[j].item_id)) gone[r][j] = true
            }
        }
    }
    for (const holeStage of [false, true]) {
        for (let r = src.length - 1; r >= 0; r--) {
            for (let i = src[r].length - 1; i >= 0; i--) {
                const pi = src[r][i]
                if (gone[r][i] || Boolean(pi._block) !== holeStage || !extra.has(pi.item_id)) continue
                if (take(pi.item_id)) gone[r][i] = true
            }
        }
    }
    const layouts = layoutsOf(alt)
        .map((l, r) => {
            // Rang des poses gardées : la marque d'une pièce de trou suit son hôte (null s'il est parti).
            const rank = new Array(src[r].length)
            let k = 0
            src[r].forEach((_, i) => { if (!gone[r][i]) rank[i] = k++ })
            const placed = []
            src[r].forEach((pi, i) => {
                if (gone[r][i]) return
                const h = pi._block?.host
                if (h === undefined) {
                    placed.push(pi)
                    return
                }
                const nh = h != null && !gone[r][h] && rank[h] != null ? rank[h] : null
                placed.push(nh === h ? pi : { ...pi, _block: { ...pi._block, host: nh } })
            })
            return { ...l, placed_items: placed }
        })
        .filter((l) => l.placed_items.length)
    return {
        ...alt,
        layout_count: layouts.length,
        ...(alt?.cost_detail ? { cost_detail: { ...alt.cost_detail, unplaced: 0 } } : {}),
        solution: { ...(alt?.solution || {}), layouts },
    }
}

/** Comptes par fiche sur les poses d'une alternative : `{ lots, fiches: [{ slug, proportion, posees, enPlus }] }`. */
export function perCardCounts(alt, plan) {
    const counts = placedCounts(alt)
    const lots = lotsOf(counts, plan)
    return {
        lots,
        fiches: plan.fiches.map((f) => {
            const posees = f.itemIds.reduce((n, id) => n + (counts.get(id) || 0), 0)
            return { slug: f.slug, proportion: f.proportion, posees, enPlus: posees - lots * f.proportion * f.itemIds.length,
                ...(plan.ranked ? { completeCopies: completeCardCopies(counts, f.itemIds) } : {}) }
        }),
    }
}

// ---------------------------------------------------------------------------
// Géométrie de la recharge.
// ---------------------------------------------------------------------------

const QUARTER = [[1, 0], [0, 1], [-1, 0], [0, -1]]

/** Cosinus et sinus d'une rotation en degrés, exacts aux quarts de tour. */
function rotCosSin(deg) {
    const q = Math.round(deg / 90)
    if (Math.abs(deg - q * 90) < 1e-9) return QUARTER[((q % 4) + 4) % 4]
    return [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
}

/** Rotation (degrés) autour de l'origine de la forme, puis translation (convention du moteur). */
function transformRing(ring, rotation, tx, ty) {
    const [c, s] = rotCosSin(Number(rotation) || 0)
    return ring.map(([x, y]) => [x * c - y * s + tx, x * s + y * c + ty])
}

const openRing = (ring) => {
    const r = Array.isArray(ring) ? ring : []
    if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) return r.slice(0, -1)
    return r.slice()
}
const closeRing = (ring) => (ring.length ? [...ring, [ring[0][0], ring[0][1]]] : ring)

function ringArea(ring) {
    let s = 0
    for (let i = 0; i < ring.length; i++) {
        const [x1, y1] = ring[i]
        const [x2, y2] = ring[(i + 1) % ring.length]
        s += x1 * y2 - x2 * y1
    }
    return Math.abs(s) / 2
}

function ringCentroid(ring) {
    let a = 0
    let cx = 0
    let cy = 0
    for (let i = 0; i < ring.length; i++) {
        const [x1, y1] = ring[i]
        const [x2, y2] = ring[(i + 1) % ring.length]
        const k = x1 * y2 - x2 * y1
        a += k
        cx += (x1 + x2) * k
        cy += (y1 + y2) * k
    }
    if (Math.abs(a) < 1e-12) {
        const n = Math.max(1, ring.length)
        return [ring.reduce((t, p) => t + p[0], 0) / n, ring.reduce((t, p) => t + p[1], 0) / n]
    }
    return [cx / (3 * a), cy / (3 * a)]
}

function pointInRing([px, py], ring) {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]
        const [xj, yj] = ring[j]
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
}

function bboxOf(ring) {
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const [x, y] of ring) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
    }
    return [x0, y0, x1, y1]
}

/**
 * Contours extérieurs fermés des pièces posées d'UNE tôle, dans son repère, prêts
 * à devenir des trous de la tôle de la recharge. Contour : `closedOuterById` (anneau
 * extérieur simplifié, sans canal ni trous). Une pièce posée dans le trou d'une
 * autre est déjà couverte par le contour de son hôte : elle n'est pas ajoutée (un
 * trou dans un trou n'est pas un contour valable). Même critère que la passe des
 * trous : centroïde dans le trou posé, trou plus grand que la pièce.
 */
export function placedOutlines(payload, layout) {
    const { placed, nested } = placedShapes(payload, layout)
    return placed.filter((_, i) => !nested[i]).map((p) => closeRing(p.ring))
}

/** Contours posés d'une tôle (repère de la tôle) et, pour chacun, s'il est logé dans le trou d'une autre pièce posée. */
function placedShapes(payload, layout) {
    const outers = payload?.maxFill?.closedOuterById || {}
    const items = new Map((payload?.instance?.items || []).map((it) => [it.id, it]))
    const idMap = Array.isArray(payload?.meta?.idMap) ? payload.meta.idMap : null
    const parts = new Map((payload?.parts || []).map((p) => [Number(p.id), p]))
    const placed = (layout?.placed_items || []).map((pi) => {
        const id = pi.item_id
        const outer = outers[String(id)] || items.get(id)?.shape?.data || []
        const t = pi.transformation || {}
        const [tx, ty] = t.translation || [0, 0]
        const rot = t.rotation ?? 0
        const ring = transformRing(openRing(outer), rot, tx, ty)
        const part = parts.get(Number(idMap ? idMap[id] : id))
        const holes = (part?.holes || []).map((h) => {
            const r = transformRing(openRing(h), rot, tx, ty)
            return { ring: r, area: ringArea(r), box: bboxOf(r) }
        })
        return { ring, area: ringArea(ring), holes }
    })
    const hosts = placed.filter((p) => p.holes.length)
    const nested = placed.map((p) => {
        if (!hosts.length) return false
        const c = ringCentroid(p.ring)
        return hosts.some((q) => q !== p && q.holes.some((h) => h.area > p.area
            && c[0] >= h.box[0] && c[0] <= h.box[2] && c[1] >= h.box[1] && c[1] <= h.box[3]
            && pointInRing(c, h.ring)))
    })
    return { placed, nested }
}

/** Aire utile d'une tôle du moteur à l'espacement s (même règle que la borne d'aire). */
function binUsableArea(payload, bin, space) {
    const shaped = (payload?.shapedSheets || []).find((s) => s.id === bin?.id)
    if (shaped && Number.isFinite(Number(shaped.usableAreaMm2))) {
        return Math.max(0, Number(shaped.usableAreaMm2) - (Number(shaped.perimeterMm) || 0) * space / 2)
    }
    const [x0, y0, x1, y1] = bboxOf(bin?.shape?.data?.outer || [])
    return Number.isFinite(x0) ? Math.max(0, (x1 - x0 - space) * (y1 - y0 - space)) : 0
}

/**
 * Aire libre de la recharge : aire utile du stock - aire gonflée des pièces posées.
 * Blocs : seules les pièces non nichées comptent (même filtre que `placedOutlines`),
 * sinon les pièces des trous compteraient deux fois. Sans bloc : toutes, comme avant.
 */
function topUpArea(payload, plan, baseAlt) {
    const space = Math.max(0, Number(payload?.engineConfig?.min_item_separation) || 0)
    const outers = payload?.maxFill?.closedOuterById || {}
    const items = new Map((payload?.instance?.items || []).map((it) => [it.id, it]))
    const memo = new Map()
    const areaOf = (id) => {
        if (!memo.has(id)) memo.set(id, netInflatedArea(outers[String(id)] || items.get(id)?.shape?.data || [], [], space))
        return memo.get(id)
    }
    const usable = (payload?.instance?.bins || []).reduce((n, b) => n + binUsableArea(payload, b, space) * (Number(b.stock) || 0), 0)
    const nestedAware = Boolean(plan?.blocks?.length)
    let placedArea = 0
    for (const l of layoutsOf(baseAlt)) {
        const placed = l.placed_items || []
        const nested = nestedAware ? placedShapes(payload, l).nested : null
        for (let i = 0; i < placed.length; i++) if (!nested?.[i]) placedArea += areaOf(placed[i].item_id)
    }
    return { free: Math.max(0, usable - placedArea), areaOf }
}

function lotsForArea({ free, areaOf }, fiches) {
    let perLot = 0
    for (const f of fiches) for (const id of f.itemIds) perLot += f.proportion * areaOf(id)
    if (!(perLot > 0)) return 0
    return Math.max(2, Math.ceil(free / perLot) + 2)
}

/**
 * Demande gonflée de la recharge, en lots des fiches gardées (formule de l'essai
 * du 28/11) : (aire utile du stock - aire gonflée des pièces posées) / aire d'un
 * lot, arrondi par excès, plus deux ; au moins deux. Blocs : les pièces nichées
 * dans un trou ne comptent pas dans l'aire posée (`topUpArea`).
 */
export function topUpLots(payload, plan, baseAlt, fiches) {
    return lotsForArea(topUpArea(payload, plan, baseAlt), fiches)
}

/**
 * Payload de la recharge. Chaque tôle utilisée (rang r de `layouts`) devient une
 * tôle de stock 1, ses trous = ses trous d'origine (zones d'une tôle importée)
 * + les contours posés ; les tôles du stock restées vides s'ajoutent sans trou.
 * `binMap[nouvel id]` = { rank (null pour une tôle vide), bin (id d'origine) }.
 * Tôle importée : entrées `shapedSheets` aux nouveaux ids (la substitution
 * enveloppe + poches d'une tôle concave se fait par id, `sheetHull.js`).
 * Seules les fiches `fiches` sont demandées, à demande gonflée.
 *
 * Blocs (plan 3.2) : les hôtes à gabarit sont demandés fermés à L x p_h ; les
 * pièces d'un gabarit sont demandées libres à ⌈aire libre / leur aire gonflée⌉ + 2,
 * sans rien déduire pour les trous (sinon la recharge n'en demanderait que
 * L x max(0, p_f - k_f p_h), souvent 0) ; les autres pièces à L x p. Place sous le
 * plafond, en pièces LIVRÉES : un hôte fermé y compte 1 + ses pièces de trou ;
 * L d'abord, les pièces de gabarit ensuite.
 */
export function buildTopUp(payload, baseAlt, plan, fiches) {
    const bins = payload?.instance?.bins || []
    const binById = new Map(bins.map((b) => [b.id, b]))
    const layouts = layoutsOf(baseAlt)
    const shapedById = new Map((payload?.shapedSheets || []).map((s) => [s.id, s]))
    const frames = Array.isArray(payload?.sheetFrames) ? payload.sheetFrames : null
    const newBins = []
    const binMap = []
    const shaped = []
    const newFrames = []
    const add = (src, stock, holes, rank) => {
        const id = newBins.length
        const data = src.shape?.data || {}
        const inner = [...(data.inner || []), ...holes]
        newBins.push({
            ...src,
            id,
            stock,
            shape: { ...(src.shape || {}), type: 'polygon', data: inner.length ? { outer: data.outer, inner } : { outer: data.outer } },
        })
        binMap.push({ rank, bin: src.id })
        if (shapedById.has(src.id)) shaped.push({ ...shapedById.get(src.id), id })
        if (frames) newFrames.push(frames[src.id] ?? frames[0])
    }
    layouts.forEach((l, rank) => {
        const src = binById.get(l.container_id) ?? bins[l.container_id]
        if (src) add(src, 1, placedOutlines(payload, l), rank)
    })
    for (const src of bins) {
        const used = layouts.filter((l) => l.container_id === src.id).length
        const free = (Number(src.stock) || 0) - used
        if (free > 0) add(src, free, [], null)
    }
    const room = Math.max(0, MAX_FILL_TOTAL_CEILING - placedTotal(baseAlt))
    const demands = new Map()
    const fillIds = new Set((plan.blocks || []).flatMap((b) => [...b.k.keys()]))
    if (!fillIds.size) {
        const kept = fiches.reduce((n, f) => n + f.proportion * f.itemIds.length, 0)
        const lots = Math.min(topUpLots(payload, plan, baseAlt, fiches), kept > 0 ? Math.floor(room / kept) : 0)
        for (const f of fiches) for (const id of f.itemIds) demands.set(id, lots * f.proportion)
    } else {
        const area = topUpArea(payload, plan, baseAlt)
        let kept = 0
        for (const f of fiches) {
            for (const id of f.itemIds) if (!fillIds.has(id)) kept += f.proportion * (1 + (plan.blockOf.get(id)?.fills.length || 0))
        }
        const lots = Math.min(lotsForArea(area, fiches), kept > 0 ? Math.floor(room / kept) : 0)
        let left = room - lots * kept
        for (const f of fiches) {
            for (const id of f.itemIds) {
                if (!fillIds.has(id)) {
                    demands.set(id, lots * f.proportion)
                    continue
                }
                const a = area.areaOf(id)
                const d = Math.max(0, Math.min(a > 0 ? Math.ceil(area.free / a) + 2 : 0, left))
                left -= d
                demands.set(id, d)
            }
        }
    }
    const renum = renumberSubRun(payload, demands)
    const engineConfig = { ...(payload?.engineConfig || {}), finish_partial_sheet: false }
    if (renum.rawHoles) engineConfig.raw_holes = renum.rawHoles
    else delete engineConfig.raw_holes
    const out = { ...payload, instance: { ...(payload?.instance || {}), items: renum.items, bins: newBins }, engineConfig }
    if (shaped.length) out.shapedSheets = shaped
    else delete out.shapedSheets
    if (frames) out.sheetFrames = newFrames
    return { payload: out, binMap, toResolved: renum.toResolved, demands, renum }
}

/** Poses de la recharge (déjà aux ids du constructeur, blocs dépliés) ajoutées tôle par tôle, par rang. */
export function mergeTopUp(baseAlt, topAlt, binMap) {
    const layouts = layoutsOf(baseAlt).map((l) => ({ ...l, placed_items: [...(l.placed_items || [])] }))
    const extra = []
    for (const tl of layoutsOf(topAlt)) {
        const m = binMap[tl.container_id]
        if (!m || !(tl.placed_items || []).length) continue
        if (m.rank != null && layouts[m.rank]) {
            // Marque d'une pièce de trou : rang de son hôte décalé des poses déjà sur la tôle.
            const at = layouts[m.rank].placed_items.length
            layouts[m.rank].placed_items.push(...tl.placed_items.map((pi) => (pi._block?.host != null
                ? { ...pi, _block: { ...pi._block, host: pi._block.host + at } }
                : pi)))
        } else extra.push({ ...tl, container_id: m.bin, placed_items: [...tl.placed_items] })
    }
    const all = [...layouts, ...extra]
    return { ...baseAlt, layout_count: all.length, solution: { ...(baseAlt?.solution || {}), layouts: all } }
}

/** Propositions des sens dans l'ordre canonique left, bottom, balanced (piège 12). */
export function assembleDirections(byBias, maxFill) {
    const alts = DIR_ORDER.filter(b => byBias.has(b)).map(b => byBias.get(b))
    const fixedRepair = alts.some(alt => alt.maxFill?.fixedRepair)
    const scores = new Map(alts.map(alt => {
        const mf = alt.maxFill
        return [alt, fixedRepair ? [mf?.fixedIncomplete ? -1 : 0, mf?.lots ?? 0, mf?.fiches?.[0]?.posees ?? 0]
            : priorityScore(maxFill, mf)]
    }))
    return alts.sort((a, b) => comparePriorityScores(scores.get(a), scores.get(b))).map((alt, rank) => ({ ...alt, rank }))
}

/** Image finale d'un meilleur résultat complet : `feasible: true` et `lots`. */
function finalFrame(payload, alt, { lots, bias, worker }) {
    const dims = liveSheets(payload)
    const layouts = layoutsOf(alt)
    return {
        type: 'layout',
        stage: 'final',
        feasible: true,
        lots,
        bias,
        worker,
        isSpp: false,
        bins: layouts.length,
        sheets: layouts.map((l) => dims[l.container_id] || dims[0] || [0, 0]),
        items: layouts.flatMap((l, rank) => (l.placed_items || []).map((pi) => [
            pi.item_id,
            rank,
            pi.transformation?.rotation ?? 0,
            pi.transformation?.translation?.[0] ?? 0,
            pi.transformation?.translation?.[1] ?? 0,
        ])),
    }
}

// ---------------------------------------------------------------------------
// Orchestration.
// ---------------------------------------------------------------------------

function stopped(ctx) {
    if (ctx.cancelled) return true
    if (ctx.isCancelled()) {
        ctx.cancelled = true
        return true
    }
    return Boolean(ctx.refusal)
}

/** Horloge du plafond, en ms : le temps de l'essai N = 0 (fini ou en cours) n'y compte pas. */
function capClock(ctx) {
    const paused = ctx.zeroSince != null ? ctx.now() - ctx.zeroSince : 0
    return ctx.now() - ctx.zeroMs - paused
}

function remainingMs(ctx) {
    // L'essai des pièces fixes suspend le plafond MaxFill, jamais celui du job.
    return Math.min(ctx.t0 + ctx.capMs - capClock(ctx), ctx.deadline?.searchMs() ?? Infinity)
}

/** Fin d'un sous-calcul à une recherche : son worker est rendu ; l'essai N = 0 part quand il n'en reste aucun. */
function subRunDone(ctx) {
    ctx.active -= 1
    if (ctx.active > 0) return
    for (const wake of ctx.drainWaiters.splice(0)) wake()
}

async function callPool(ctx, slug, payload, opts) {
    if (ctx.deadline?.searchMs() === 0) return { ok: false, error: 'pool_failed' }
    let out
    try {
        out = await ctx.runPool(slug, payload, { ...opts, deadline: ctx.deadline })
    } catch (e) {
        out = { ok: false, error: String(e?.message || e) }
    }
    out = out || { ok: false, error: 'pool_failed' }
    if (out.memory && (out.memory.pagesAfter ?? 0) > (ctx.memory?.pagesAfter ?? -1)) ctx.memory = out.memory
    return out
}

/** Compteur de combinaisons : somme des sous-calculs, jamais en recul (pièges 10 et 24b). */
function sendEvals(ctx) {
    if (!ctx.onLive) return
    let total = ctx.evalsBanked
    for (const v of ctx.evalsLive.values()) total += v
    if (!(total > ctx.evalsSent)) return
    ctx.evalsSent = total
    ctx.onLive({ type: 'evals', evals: total, walks: ctx.dirConc })
}

function finishEvals(ctx, k, out) {
    const live = ctx.evalsLive.get(k) || 0
    ctx.evalsLive.delete(k)
    const iters = (out?.result?.alternatives || [])
        .reduce((n, a) => n + (Number(a?.iterations ?? a?.evaluations) || 0), 0)
    ctx.evalsBanked += Math.max(live, iters)
    sendEvals(ctx)
}

/**
 * Images de l'étape 1 (re-taguées par sens) ; compteur banqué. Les ids de l'image
 * sont ramenés à ceux du constructeur (`toResolved` : une pièce de gabarit à
 * demande nulle est retirée de l'instance, piège 3b) et les hôtes fermés dépliés.
 */
function forwardLive(ctx, st, k, evt, toResolved) {
    if (ctx.cancelled || !ctx.onLive || !evt) return
    if (evt.type === 'evals') {
        const n = Number(evt.evals) || 0
        const last = ctx.evalsLive.get(k) || 0
        if (n < last) ctx.evalsBanked += last
        ctx.evalsLive.set(k, n)
        sendEvals(ctx)
        return
    }
    // Étapes internes du pool (fin de tôle d'une fusion) : jamais montrées ici.
    if (evt.type === 'progress') return
    if (Array.isArray(evt.items)) ctx.onLive({ ...evt, items: liveItemsBack(evt.items, toResolved, ctx.plan), worker: st.index })
    else ctx.onLive({ ...evt, worker: st.index })
}

/** Nouveau meilleur résultat complet d'un sens ; image finale si l'écran gagne des lots (piège 7). */
function noteBest(ctx, st, alt, lots) {
    // Proportion exacte avec blocs : jamais plus que la demande (les pièces de trou d'un
    // hôte fixe au-delà de lots x p_f sont retirées). Sans hôte fixe à gabarit, sans effet.
    if (ctx.plan.exact && ctx.plan.blocks.length) alt = trimToLots(alt, lots, ctx.plan)
    const ownBefore = ctx.bestLots.get(st.bias) ?? -1
    st.best = alt
    st.bestLots = lots
    ctx.bestLots.set(st.bias, Math.max(ownBefore, lots))
    // Une image finale par progrès d'un sens : chaque carte de la vue garde SON meilleur résultat.
    if (!ctx.onLive || ctx.cancelled || !(lots > ownBefore) || !placedTotal(alt)) return
    ctx.displayedLots = Math.max(ctx.displayedLots, lots)
    ctx.onLive(finalFrame(ctx.payload, alt, { lots, bias: st.bias, worker: st.index }))
}

/** `{ type: 'progress', stage: 'maxfill', lots, cible }` : la ligne suit le sens qui a le plus de lots. */
function progress(ctx, st, cible, phase = 'search') {
    if (!ctx.onLive || ctx.cancelled) return
    let leader = null
    let lead = -Infinity
    for (const b of ctx.plan.directions) {
        const v = ctx.bestLots.get(b)
        if (v != null && v > lead) {
            lead = v
            leader = b
        }
    }
    if (leader != null && leader !== st.bias) return
    ctx.onLive({ type: 'progress', stage: 'maxfill', lots: Math.max(0, Number.isFinite(lead) ? lead : 0), cible, phase, ...(ctx.plan.single ? { single: true } : {}) })
}

function prepare(ctx, demands, n) {
    const renum = renumberSubRun(ctx.payload, demands)
    return {
        base: { ...ctx.payload, instance: { ...(ctx.payload?.instance || {}), items: renum.items } },
        renum,
        n,
    }
}

/**
 * Un sous-calcul à une recherche. Rend `{ stop: 'cancelled' | 'time' }`,
 * `{ ok: false, error }` (ids du constructeur) ou `{ ok: true, alt, raw }` :
 * `raw` les poses du moteur ramenées aux ids du constructeur, `alt` la même avec
 * les hôtes fermés dépliés (blocs ; sans bloc, la même alternative). Le jugement
 * « l'essai a tout posé » lit `raw`, tout le reste `alt`.
 */
async function runSub(ctx, st, stage, prepared) {
    // L'essai N = 0 attend ou tourne : il a tous les workers du palier.
    while (ctx.zeroGate) await ctx.zeroGate
    if (stopped(ctx)) return { stop: 'cancelled' }
    // Rien n'attend d'ici au lancement : l'essai N = 0 ne peut pas se glisser entre les deux.
    const items = prepared.renum.items
    const nParts = items.reduce((n, it) => n + (Number(it.demand) || 0), 0)
    const nVertices = items.reduce((n, it) => n + (it.shape?.data?.length || 0) * (Number(it.demand) || 0), 0)
    const nominal = subRunBudgetSec(stage, { nParts, single: ctx.plan.single }, ctx.budgets)
    // `maxMs` : reste de la fenêtre des reprises de l'étape 1 (une seule fiche cochée).
    const budget = Math.min(nominal, Math.floor(Math.min(remainingMs(ctx), prepared.maxMs ?? Infinity) / 1000))
    if (!(budget >= 1)) return { stop: 'time' }
    const index = st.sub++
    const seed = (prepared.seed ?? deriveSeed(st.dirSeed, index)).toString()
    const live = stage === 'step1' && Boolean(ctx.onLive) && !st.rowsShown
    const engineConfig = {
        ...(prepared.base.engineConfig || {}),
        time_budget_sec: budget,
        plateau_patience_sec: adaptivePlateauPatienceSec(budget, nParts, nVertices, Boolean(ctx.payload?.hasHoles)),
        prng_seed: seed,
        biases: [st.bias],
        n_alternatives: 1,
        n_workers: 1,
        separator_workers: 1,
        browser_walks: 1,
        browser_concurrency: 1,
        finish_partial_sheet: false,
        live_events: live,
    }
    if (prepared.renum.rawHoles) engineConfig.raw_holes = prepared.renum.rawHoles
    else delete engineConfig.raw_holes
    const runPayload = {
        ...prepared.base,
        engineConfig,
        // Étiquette du sous-calcul (journal du banc, tests) : jamais envoyée au moteur.
        maxFillRun: { stage, bias: st.bias, n: prepared.n ?? null, index },
    }
    const k = ctx.counter++
    const onLive = live ? (evt) => forwardLive(ctx, st, k, evt, prepared.renum.toResolved) : undefined
    ctx.active += 1
    let out
    try {
        out = await callPool(ctx, `${ctx.jobSlug}-mf${k}`, runPayload,
            { walks: 1, concurrency: 1, ...(onLive ? { onLive } : {}) })
    } finally {
        subRunDone(ctx)
    }
    finishEvals(ctx, k, out)
    if (out.error === 'cancelled') {
        ctx.cancelled = true
        return { stop: 'cancelled' }
    }
    if (!out.ok) return { ok: false, error: remapErrorIds(out.error || 'engine error', prepared.renum.toResolved) }
    const first = out.result?.alternatives?.[0]
    if (!first) return { ok: false, error: 'no_alternative' }
    const raw = mapPlacementsBack(first, prepared.renum.toResolved)
    // Graine 63 bits en STRING (piège 16b) : celle de la recherche interne du walk.
    raw.seed = deriveSeed(seed, 0).toString()
    raw.bias = st.bias
    if (stage !== 'fixedRepairProbe') {
        for (const id of mapIdsBack(out.result?.thin_items, prepared.renum.toResolved)) ctx.thin.add(id)
    }
    const alt = prepared.onlyRequested ? raw : expandBlocks(raw, ctx.plan)
    if (stage === 'step1' || stage === 'trial') rememberFixedRepairCandidate(st, alt, ctx.plan)
    return { ok: true, alt, raw }
}

/**
 * Essai N = 0 (fiches fixes seules) : le calcul d'aujourd'hui, une seule fois pour
 * tous les sens. Il prend tous les workers du palier : la porte `zeroGate` arrête
 * les nouveaux sous-calculs, l'essai attend la fin de ceux qui sont en vol, puis
 * la porte se rouvre à sa fin. Le plafond est suspendu pendant tout ce temps.
 */
function zeroTrial(ctx) {
    if (ctx.zero) return ctx.zero
    ctx.zero = (async () => {
        if (stopped(ctx)) return { stop: 'cancelled' }
        const demands = new Map([...ctx.plan.fixed].filter(([, d]) => d > 0))
        const renum = renumberSubRun(ctx.payload, demands)
        const engineConfig = { ...(ctx.payload?.engineConfig || {}) }
        if (renum.rawHoles) engineConfig.raw_holes = renum.rawHoles
        else delete engineConfig.raw_holes
        const runPayload = {
            ...ctx.payload,
            instance: { ...(ctx.payload?.instance || {}), items: renum.items },
            engineConfig,
            maxFillRun: { stage: 'zero', bias: null, n: 0, index: null },
        }
        let open
        ctx.zeroGate = new Promise((resolve) => { open = resolve })
        ctx.zeroSince = ctx.now()
        try {
            if (ctx.active > 0) await new Promise((resolve) => ctx.drainWaiters.push(resolve))
            if (stopped(ctx)) return { stop: 'cancelled' }
            const k = ctx.counter++
            const out = await callPool(ctx, `${ctx.jobSlug}-mf${k}`, runPayload,
                { walks: ctx.poolShape.walks, concurrency: ctx.poolShape.concurrency })
            finishEvals(ctx, k, out)
            if (out.error === 'cancelled') {
                ctx.cancelled = true
                return { stop: 'cancelled' }
            }
            if (!out.ok) return { ok: false, error: remapErrorIds(out.error || 'engine error', renum.toResolved) }
            for (const id of mapIdsBack(out.result?.thin_items, renum.toResolved)) ctx.thin.add(id)
            // Un hôte fixe à gabarit part fermé ici aussi : ses pièces de trou, dépliées, sont des pièces en plus.
            const raws = (out.result?.alternatives || []).map((a) => mapPlacementsBack(a, renum.toResolved))
            return { ok: true, alts: raws.map((a) => expandBlocks(a, ctx.plan)), raws, demands }
        } finally {
            ctx.zeroMs += ctx.now() - ctx.zeroSince
            ctx.zeroSince = null
            ctx.zeroGate = null
            open()
        }
    })()
    return ctx.zero
}

/** Alternative de l'essai N = 0 pour un sens : `{ alt (dépliée), raw }`, ou null. */
function zeroAltFor(zero, bias, singleDirection) {
    const raws = zero.raws || []
    let i = raws.findIndex((a) => a.bias === bias)
    // An unlabelled legacy result can only be attributed to an unambiguous
    // request. A partial pool may have lost the walk for this direction.
    if (i < 0 && singleDirection) i = raws.findIndex((a) => !a.bias)
    return i < 0 ? null : { alt: zero.alts[i], raw: raws[i] }
}

async function trial(ctx, st, n) {
    st.trials += 1
    progress(ctx, st, n)
    const demands = trialDemands(ctx.plan, n)
    const r = await runSub(ctx, st, 'trial', prepare(ctx, demands, n))
    if (r.stop) return r
    const complete = Boolean(r.ok) && isComplete(r.raw, demands)
    st.log.push({ stage: 'trial', n, complete, ...(r.ok ? {} : { failed: true }) })
    return { complete, alt: r.alt }
}

async function topUp(ctx, st, base) {
    // Ranked jobs replenish once the best base for this direction is known.
    if (ctx.plan.ranked) return { alt: base, status: { status: 'none' } }
    return topUpGroup(ctx, st, base, ctx.plan.fiches)
}

async function topUpGroup(ctx, st, base, group) {
    const space = Number(ctx.payload?.engineConfig?.min_item_separation) || 0
    const skip = topUpSkipReason(placedTotal(base), space, ctx.topUpSkip)
    if (skip) return { alt: base, status: { status: 'skipped', reason: skip } }
    let fiches = group.filter((f) => f.itemIds.length)
    const dropped = []
    const withDropped = (s) => (dropped.length ? { ...s, dropped } : s)
    try {
        for (let attempt = 0; attempt <= ctx.plan.fiches.length && fiches.length; attempt++) {
            progress(ctx, st, null, 'topup')
            const tu = buildTopUp(ctx.payload, base, ctx.plan, fiches)
            if (!tu.renum.items.length) break
            const r = await runSub(ctx, st, 'topUp', { base: tu.payload, renum: tu.renum, n: null, onlyRequested: ctx.plan.ranked })
            if (r.stop === 'cancelled') return { stop: 'cancelled' }
            if (r.stop === 'time') return { alt: base, status: withDropped({ status: 'skipped', reason: 'time' }) }
            if (!r.ok) {
                // Une fiche qui ne rentre plus nulle part : retirée, puis relance (au plus une fois par fiche).
                const m = UNPLACEABLE.exec(String(r.error))
                const id = m ? Number(m[1]) : null
                const f = id == null ? null : fiches.find((x) => x.itemIds.includes(id))
                if (f) {
                    fiches = fiches.filter((x) => x !== f)
                    dropped.push(f.slug)
                    st.log.push({ stage: 'topUp', dropped: f.slug })
                    continue
                }
                st.log.push({ stage: 'topUp', failed: true })
                return { alt: base, status: withDropped({ status: 'failed' }) }
            }
            const added = placedTotal(r.alt)
            st.log.push({ stage: 'topUp', added })
            return { alt: mergeTopUp(base, r.alt, tu.binMap), status: withDropped({ status: 'done', added }) }
        }
    } catch (e) {
        // Exception d'un utilitaire de la recharge (contour mal formé...) : comme un échec du moteur, le résultat à N* est gardé.
        console.warn('[local] remplissage maximum : recharge en échec', e)
        st.log.push({ stage: 'topUp', failed: true })
        return { alt: base, status: withDropped({ status: 'failed' }) }
    }
    return { alt: base, status: withDropped({ status: 'done', added: 0 }) }
}

async function rankedTopUp(ctx, st, outcome) {
    const plan = ctx.plan
    const baseCounts = placedCounts(outcome.alt)
    if (outcome.fixedIncomplete || !fixedPlaced(baseCounts, plan)) return outcome
    const skip = topUpSkipReason(placedTotal(outcome.alt), ctx.payload.engineConfig?.min_item_separation, ctx.topUpSkip)
    if (skip) return { ...outcome, topUp: { status: 'skipped', reason: skip } }
    const groups = new Map()
    for (const f of plan.fiches) {
        const rank = f.priority ?? Infinity
        if (!groups.has(rank)) groups.set(rank, [])
        groups.get(rank).push(f)
    }
    const ranks = [...groups.keys()].sort((a, b) => a - b)
    const lots = lotsOf(baseCounts, plan)
    // Keep previously placed surplus of the highest rank. Clear lower
    // surplus before trying higher priorities on the frozen complete lots.
    const keep = new Map(plan.propById)
    for (const f of groups.get(ranks[0])) {
        for (const id of f.itemIds) keep.delete(id)
    }
    let alt = trimToLots(outcome.alt, lots, { ...plan, propById: keep })
    let status = 'done', reason
    for (const priority of ranks) {
        const group = groups.get(priority)
        const eligible = new Set(group.flatMap(f => f.itemIds))
        let more = true
        while (more && placedTotal(alt) < MAX_FILL_TOTAL_CEILING) {
            if (stopped(ctx)) return null
            // Actual holes between exact disks can be filled cheaply before
            // the generic solver spends its remaining time on this rank.
            const extra = addCircleSurplus(ctx.payload, alt, plan, MAX_FILL_TOTAL_CEILING - placedTotal(alt), eligible)
            if (extra) {
                alt = extra.alt
                st.log.push({ stage: 'circleTopUp', priority: Number.isFinite(priority) ? priority : null, added: extra.added })
            }
            const top = await topUpGroup(ctx, st, alt, group)
            if (top.stop) return null
            alt = top.alt
            more = top.status.status === 'done' && top.status.added > 0
            if (top.status.status !== 'done') {
                status = top.status.status
                reason = top.status.reason
            }
        }
        if (status !== 'done') break
    }
    // A timed or heuristic search can miss poses that the initial search
    // found. Keep that valid baseline whenever it has the better rank vector.
    const score = candidate => priorityScore(plan, perCardCounts(candidate, plan))
    if (comparePriorityScores(score(outcome.alt), score(alt)) < 0) alt = outcome.alt
    const finalCounts = placedCounts(alt)
    const added = [...plan.propById].reduce((n, [id, ratio]) => n + Math.max(0, (finalCounts.get(id) || 0) - lots * ratio), 0)
    return { ...outcome, alt, topUp: { status, added, ...(reason ? { reason } : {}) } }
}

function deliverOf(st, alt, topUpStatus, extra = {}) {
    return { alt, topUp: topUpStatus, log: st.log, nStar: Math.max(0, st.bestLots), ...extra }
}

function addCircularSurplus(ctx, outcome) {
    const { payload, plan } = ctx
    if (!outcome || outcome.fixedIncomplete || plan.exact || plan.ranked
        || outcome.topUp?.status === 'skipped' || !payload.maxFill?.circles) return outcome
    const { alt, topUp, log } = outcome
    const extra = addCircleSurplus(payload, alt, plan, MAX_FILL_TOTAL_CEILING - placedTotal(alt))
    if (!extra) return outcome
    return {
        ...outcome,
        alt: extra.alt,
        topUp: { ...topUp, status: 'done', added: (topUp?.added || 0) + extra.added },
        log: [...log, { stage: 'circleTopUp', added: extra.added }],
    }
}

function materialArea(part) {
    return ringArea(part.coords) - (part.holes || []).reduce((a, h) => a + ringArea(h), 0)
}

// Une seule tôle rectangulaire du constructeur, un hôte à gabarit et un seul
// type de pièce libre. Tout autre stock ou géométrie conserve le parcours 3i.
function blockRowCandidate(ctx, st) {
    const { payload, plan } = ctx
    if (plan.blocks.length !== 1 || plan.fiches.length !== 2 || plan.itemIds.length !== 2
        || plan.fixed.size || payload.meta || payload.stockPriority || payload.shapedSheets?.length
        || payload.edgeShift || !plan.holesLive || payload.parts?.some((p) => p.blockParts?.length)) return null
    const bins = payload.instance.bins
    const bin = bins?.[0]
    if (bins?.length !== 1 || bin.stock !== 1 || bin.shape?.type !== 'polygon'
        || bin.shape.data?.inner?.length || bin.zones?.length || bin.quality_zones?.length) return null
    const outer = openRing(bin.shape.data?.outer)
    // buildBin place les quatre coins dans cet ordre. Une ancienne instance ou
    // un contour libre dont la boîte serait rectangulaire ne suffit pas.
    if (outer.length !== 4) return null
    const width = outer[1][0], height = outer[2][1]
    if (!(width > 0 && height > 0) || outer[0][0] !== 0 || outer[0][1] !== 0
        || outer[1][1] !== 0 || outer[2][0] !== width || outer[3][0] !== 0 || outer[3][1] !== height) return null
    const [block] = plan.blocks
    const hostRatio = plan.propById.get(block.hostId)
    if (block.k.size !== 1 || !hostRatio) return null
    const [fillId] = block.k.keys()
    const host = payload.instance.items.find((it) => it.id === block.hostId)
    const fill = payload.instance.items.find((it) => it.id === fillId)
    const fillRatio = plan.propById.get(fillId)
    if (!fillRatio || fillId === block.hostId || host?.shape?.type !== 'simple_polygon'
        || fill?.shape?.type !== 'simple_polygon' || !fill.allowed_orientations?.length
        || !host.allowed_orientations?.length || host.allowed_orientations.some((r) => r % 90 !== 0)) return null
    const rotations = new Set(fill.allowed_orientations.map(normDeg))
    const hostRotations = host.allowed_orientations.filter((h) => block.fills.every((f) => rotations.has(normDeg(h + f.rot))))
    if (!hostRotations.length) return null
    const areas = new Map((payload.parts || []).map((p) => [p.id, materialArea(p)]))
    if (!(areas.get(host.id) > 0 && areas.get(fill.id) > 0)) return null
    const spacing = Number(payload.engineConfig?.min_item_separation) || 0
    // Cette passe synchrone partage le fil de la vue. Les gros contours doivent
    // rendre la main même quand le plafond général laisse encore une minute.
    const until = Math.min(remainingMs(ctx), 100) + ctx.now()
    const rows = packBlockRows({
        width, height, spacing, minimumBorder: payload.requestedSpace ?? 0,
        hostRing: host.shape.data, fillRing: fill.shape.data, hostRotations, fillRotations: fill.allowed_orientations,
        hostRatio, fillRatio, fillsPerHost: block.fills.length, exact: plan.exact,
        hostMaterialArea: areas.get(host.id), fillMaterialArea: areas.get(fill.id),
        maxPieces: MAX_FILL_TOTAL_CEILING, bias: st.bias, shouldStop: () => stopped(ctx) || ctx.now() >= until,
    })
    if (!rows || stopped(ctx)) return null
    const placed = [
        ...rows.hosts.map((transformation) => ({ item_id: host.id, transformation })),
        ...rows.fillers.map((transformation) => ({ item_id: fill.id, transformation })),
    ]
    let alt = expandBlocks({
        bias: st.bias, seed: st.dirSeed.toString(), layout_count: 1,
        solution: { layouts: [{ container_id: bin.id, placed_items: placed }] },
    }, plan)
    const lots = lotsOf(placedCounts(alt), plan)
    if (lots < 1 || lots > plan.maxLots || placedTotal(alt) > MAX_FILL_TOTAL_CEILING) return null
    if (plan.exact) alt = trimToLots(alt, lots, plan)
    const certified = hostRotations.length === host.allowed_orientations.length && rows.lotUpperBound === lots
    st.log.push({ stage: 'blockRows', lots, placed: placedTotal(alt), certified })
    return { alt, lots, certified, width, height, areas, remnant: rows.remnant, clearance: rows.clearance }
}

// À nombre de lots égal, les surplus se comparent en aire de matière, trous
// déduits. La bande libre le long d'un bord départage les surfaces égales.
function preferRows(ctx, rows, other) {
    if (!other?.alt) return true
    const counts = placedCounts(other.alt)
    const otherLots = lotsOf(counts, ctx.plan)
    if (rows.lots !== otherLots) return rows.lots > otherLots
    const rowCounts = placedCounts(rows.alt)
    let difference = 0
    for (const [id, area] of rows.areas) {
        difference += ((rowCounts.get(id) || 0) - (counts.get(id) || 0)) * area
    }
    if (difference) return difference > 0
    let left = rows.width, right = rows.width, bottom = rows.height, top = rows.height
    for (const layout of layoutsOf(other.alt)) for (const p of layout.placed_items) {
        const t = p.transformation
        const ring = ctx.payload.maxFill.closedOuterById[p.item_id]
        const [x0, y0, x1, y1] = bboxOf(transformRing(ring, t.rotation, ...t.translation))
        left = Math.min(left, x0)
        right = Math.min(right, rows.width - x1)
        bottom = Math.min(bottom, y0)
        top = Math.min(top, rows.height - y1)
    }
    const clearance = directionClearance(rows.alt.bias, rows.width, rows.height, right, top)
    if (Math.abs(rows.clearance - clearance) > 1e-8) return rows.clearance > clearance
    return rows.remnant > Math.max(Math.max(left, right) * rows.height, Math.max(bottom, top) * rows.width)
}

async function repairDirectionOutcome(ctx, st, ordinary, deadline) {
    const { payload, plan } = ctx
    // Compare after the ordinary surplus pass, keeping that placement on a tie.
    // The complete candidate is already available even if the probe budget ran out.
    if (ctx.relaxedLayout) {
        const alt = { bias: st.bias, seed: st.dirSeed.toString(), layout_count: 1, solution: { layouts: [ctx.relaxedLayout] } }
        const lots = lotsOf(placedCounts(alt), plan)
        if (ordinary.fixedIncomplete || lots > lotsOf(placedCounts(ordinary.alt), plan)) {
            noteBest(ctx, st, alt, lots)
            st.log.push({ stage: 'roundSheet', lots, pieces: placedTotal(alt) })
            ordinary = addCircularSurplus(ctx, deliverOf(st, alt, { status: 'none' }))
        }
    }
    const bestLots = ordinary.fixedIncomplete ? 0 : lotsOf(placedCounts(ordinary.alt), plan)
    const target = bestLots + 1
    const maxLots = Math.min(plan.maxLots, Math.floor((MAX_REPAIR_DISKS - plan.fixedTotal) / plan.ratioSum))
    if (target > maxLots || stopped(ctx)) return ordinary
    const repairRemainingMs = () => Math.min(remainingMs(ctx), deadline - capClock(ctx))
    const shouldStop = () => stopped(ctx) || repairRemainingMs() <= 0
    const tryRepair = (alt) => {
        if (shouldStop()) return null
        const counts = placedCounts(alt)
        const lots = lotsOf(counts, plan)
        if (lots <= bestLots || missingFixedCopy(counts, plan) == null) return null
        const repaired = addMissingFixedCircle(payload, alt, plan, { shouldStop })
        if (!repaired || shouldStop() || !fixedPlaced(placedCounts(repaired.alt), plan)) return null
        // The probe may have requested more variable copies than are delivered.
        // This proposal fully meets its own lot and fixed-piece counts.
        const complete = {
            ...repaired.alt,
            ...(repaired.alt.cost_detail ? { cost_detail: { ...repaired.alt.cost_detail, unplaced: 0 } } : {}),
        }
        noteBest(ctx, st, complete, lots)
        st.log.push({ stage: 'fixedRepair', lots, added: repaired.added })
        return addCircularSurplus(ctx, deliverOf(st, complete, { status: 'none' }, { fixedRepair: true }))
    }

    for (const { alt } of st.fixedRepairCandidates) {
        const repaired = tryRepair(alt)
        if (repaired) return repaired
    }

    // Let the solver build a dense near-miss. The smallest required disk is
    // the easiest to reinsert, so probe that deficit before trying other sizes.
    const fixedIds = [...plan.fixed].filter(([, demand]) => demand > 0).map(([id]) => id)
        .sort((a, b) => payload.maxFill.circles[a].r - payload.maxFill.circles[b].r || a - b)
    if (!fixedIds.length) return ordinary
    const n = Math.min(maxLots, Math.max(target, plan.nUb))
    const dirSeed = deriveSeed(FIXED_REPAIR_SEED, SEED_BASE + st.index)
    for (let i = 0; i < FIXED_REPAIR.probes && !shouldStop(); i++) {
        const id = i === FIXED_REPAIR.probes - 1 && fixedIds.length > 1 ? fixedIds[1] : fixedIds[0]
        const demands = trialDemands(plan, n)
        demands.set(id, demands.get(id) - 1)
        const probe = prepare(ctx, demands, n)
        // Every item here is a certified disk. Keep one angle from the input
        // so equivalent rotations of its tessellation do not split the search.
        for (const item of probe.renum.items) {
            if (item.allowed_orientations?.length) item.allowed_orientations = item.allowed_orientations.slice(0, 1)
        }
        const r = await runSub(ctx, st, 'fixedRepairProbe', {
            ...probe, seed: deriveSeed(dirSeed, i),
            maxMs: Math.min(FIXED_REPAIR.probeSec * 1000, repairRemainingMs()),
        })
        if (r.stop) break
        if (!r.ok) continue
        const repaired = tryRepair(r.alt)
        if (repaired) return repaired
    }
    return ordinary
}

// Try a bounded number of complete lots before the ordinary search can spend
// the whole budget. A miss at one size does not rule out a smaller layout.
async function relaxedFillCandidate(ctx, shouldStop) {
    const { plan, payload } = ctx
    if (!ctx.fixedRepair || plan.directions.length !== 1 || !(payload.requestedSpace > 0)) return null
    const upper = Math.min(plan.nUb, plan.maxLots, Math.floor((MAX_RELAXATION_DISKS - plan.fixedTotal) / plan.ratioSum))
    for (let n = upper; n > 0 && upper - n < MAX_FILL_MAX_TRIALS && !shouldStop(); n--) {
        const layout = await relaxedDiskLayout(payload, trialDemands(plan, n), shouldStop)
        if (layout) return layout
    }
    return null
}

/** Un parcours 3i pour un sens. Rend la proposition du sens, ou null (échec, annulation, temps). */
async function runDirection(ctx, bias) {
    const index = DIR_ORDER.indexOf(bias)
    const st = {
        bias, index, sub: 0, trials: 0, best: null, bestLots: -1, step1Full: null, lb1: null, log: [],
        dirSeed: deriveSeed(ctx.masterSeed, SEED_BASE + index),
        fixedRepairCandidates: ctx.fixedRepair ? [] : null,
    }
    const base = await chooseDirectionBase(ctx, st)
    if (!ctx.plan.ranked) {
        if (base && st.fixedRepairCandidates) ctx.fixedRepair.set(bias, st)
        return base
    }
    const ordinary = base && await rankedTopUp(ctx, st, base)
    if (!ctx.roundLayout || stopped(ctx)) return ordinary
    const alt = { bias, seed: st.dirSeed.toString(), layout_count: 1, solution: { layouts: [ctx.roundLayout] } }
    const candidate = perCardCounts(alt, ctx.plan)
    if (!candidate.lots) return ordinary
    if (ordinary && !ordinary.fixedIncomplete
        && comparePriorityScores(priorityScore(ctx.plan, candidate), priorityScore(ctx.plan, perCardCounts(ordinary.alt, ctx.plan))) >= 0) return ordinary
    st.log.push({ stage: 'roundSheet', lots: candidate.lots, pieces: placedTotal(alt) })
    noteBest(ctx, st, alt, candidate.lots)
    return rankedTopUp(ctx, st, deliverOf(st, alt, { status: 'none' }))
}

async function chooseDirectionBase(ctx, st) {
    let rows = null
    try {
        try {
            rows = blockRowCandidate(ctx, st)
        } catch (e) {
            console.warn('[local] rangées de blocs indisponibles, poursuite de la recherche', e)
        }
        if (stopped(ctx)) return null
        if (rows) {
            ctx.constructiveFeasible = true
            noteBest(ctx, st, rows.alt, rows.lots)
            st.rowsShown = true
            progress(ctx, st, rows.lots)
            if (rows.certified) {
                // Laisser la vue traiter cette image et une éventuelle annulation
                // même si le candidat suffit à terminer le calcul.
                await new Promise((resolve) => setTimeout(resolve, 0))
                if (stopped(ctx)) return null
                if (ctx.plan.exact) return deliverOf(st, rows.alt, { status: 'none' })
                // La borne prouve les lots, pas la matière des surplus. Donner au
                // solveur son essai habituel avant de recharger le meilleur.
                const n = Math.max(1, ctx.plan.nUb)
                const trial = await runSub(ctx, st, 'step1', prepare(ctx, trialDemands(ctx.plan, n), n))
                if (stopped(ctx)) return null
                let base = rows.alt
                if (trial.ok) {
                    const lots = lotsOf(placedCounts(trial.alt), ctx.plan)
                    st.log.push({ stage: 'step1', n, lots })
                    if (!preferRows(ctx, rows, trial)) {
                        base = trial.alt
                        noteBest(ctx, st, base, lots)
                    }
                }
                const top = await topUp(ctx, st, base)
                return top.stop ? null : deliverOf(st, top.alt, top.status)
            }
        }
        const found = await runSteps(ctx, st)
        if (rows && !stopped(ctx) && preferRows(ctx, rows, found)) {
            return deliverOf(st, rows.alt, { status: 'none' }, { nStar: rows.lots })
        }
        return found
    } catch (e) {
        // Exception hors du moteur (utilitaire, affichage) : le meilleur résultat complet
        // déjà trouvé est livré, sans recharge (plan 4.3) ; sans lui, le sens échoue.
        if (!st.best || stopped(ctx)) throw e
        console.warn('[local] remplissage maximum : parcours interrompu, meilleur résultat complet gardé', e)
        st.log.push({ stage: 'error' })
        // Aucun essai n'a fait mieux que l'étape 1 : elle est livrée telle quelle (ses pièces en plus comprises).
        const alt = !ctx.plan.exact && st.step1Full && st.bestLots === st.lb1 ? st.step1Full : st.best
        const found = deliverOf(st, alt, { status: ctx.plan.exact ? 'none' : 'failed' })
        return rows && preferRows(ctx, rows, found) ? { ...found, alt: rows.alt, nStar: rows.lots } : found
    }
}

/**
 * Étape 1 avec une seule fiche cochée (c'est alors tout le calcul) : reprise avec
 * la graine dérivée suivante tant que la fenêtre `step1SingleWindow` n'est pas
 * écoulée, au plus `step1SingleAttempts` recherches. Le meilleur résultat qui
 * pose toutes les pièces fixes est gardé (le plus de lots ; à égalité, le
 * premier) et montré dès qu'il gagne des lots. Un résultat qui pose tout arrête
 * les reprises (la montée suit). Rend la forme de `runSub`, `logged` en plus :
 * chaque recherche est déjà notée au journal.
 */
async function step1Attempts(ctx, st, d1, n1) {
    const { plan, budgets } = ctx
    const windowMs = Math.max(0, Number(budgets.step1SingleWindow) || 0) * 1000
    const maxAttempts = Math.max(1, Math.trunc(Number(budgets.step1SingleAttempts)) || 1)
    const start = capClock(ctx)
    let best = null
    let lost = null
    for (let a = 0; a < maxAttempts; a++) {
        const left = windowMs - (capClock(ctx) - start)
        // La première recherche a toujours son budget ; les reprises, le reste de la fenêtre.
        if (a > 0 && left < 1000) break
        const r = await runSub(ctx, st, 'step1', { ...prepare(ctx, d1, n1), ...(a > 0 ? { maxMs: left } : {}) })
        if (r.stop === 'cancelled') return r
        if (r.stop) break
        if (!r.ok) {
            // Refus nommé (une pièce ne tient nulle part) : il ne dépend pas de la graine.
            if (REFUSAL.test(r.error) || (!best && !lost)) return r
            break
        }
        const counts = placedCounts(r.alt)
        const complete = isComplete(r.raw, d1)
        const fixedOk = fixedPlaced(counts, plan)
        const lots = lotsOf(counts, plan)
        st.log.push({ stage: 'step1', n: n1, attempt: a, complete, fixedOk, lots })
        if (complete) return { ...r, logged: true }
        if (!fixedOk) {
            lost = r
            continue
        }
        if (!best || lots > best.lots) {
            best = { r, lots }
            noteBest(ctx, st, trimToLots(r.alt, lots, plan), lots)
        }
    }
    if (best) return { ...best.r, logged: true }
    return lost ? { ...lost, logged: true } : { stop: 'time' }
}

async function runSteps(ctx, st) {
    const { plan } = ctx
    const { bias } = st
    const deliver = (alt, topUpStatus, extra = {}) => deliverOf(st, alt, topUpStatus, extra)

    // Étape 1 : la borne basse.
    const n1 = Math.max(1, plan.nUb)
    const d1 = trialDemands(plan, n1)
    const r1 = plan.single
        ? await step1Attempts(ctx, st, d1, n1)
        : await runSub(ctx, st, 'step1', prepare(ctx, d1, n1))
    if (r1.stop) return null
    if (!r1.ok) {
        // Règle du 07/11 : une pièce qui ne tient nulle part arrête tout le calcul, pièce nommée.
        // Une autre direction a pu déjà placer chaque type dans une rangée
        // faisable. Le refus de cet essai ne peut alors invalider le job.
        if (REFUSAL.test(r1.error) && !ctx.constructiveFeasible) ctx.refusal = ctx.refusal || r1.error
        else ctx.errors.push(r1.error)
        return null
    }
    const alt1 = r1.alt
    const c1 = placedCounts(alt1)
    const all1 = isComplete(r1.raw, d1)
    const fixed1 = fixedPlaced(c1, plan)
    if (!r1.logged) st.log.push({ stage: 'step1', n: n1, complete: all1, fixedOk: fixed1, lots: lotsOf(c1, plan) })
    let lo
    let hi = null
    let lb1 = null
    if (all1) {
        // Tout posé : la borne d'aire était trop basse. Montée par paliers de 25 %.
        lo = n1
        noteBest(ctx, st, alt1, n1)
        let n = n1
        for (let c = 0; c < MAX_FILL_CLIMB.steps && st.trials < MAX_FILL_MAX_TRIALS; c++) {
            const next = Math.min(plan.maxLots, Math.max(n + 1, Math.ceil(n * MAX_FILL_CLIMB.ratio)))
            if (!(next > n)) break
            const r = await trial(ctx, st, next)
            if (r.stop) break
            if (r.complete) {
                lo = next
                n = next
                noteBest(ctx, st, r.alt, next)
            } else {
                hi = next
                break
            }
        }
    } else if (fixed1) {
        lb1 = lotsOf(c1, plan)
        lo = lb1
        st.lb1 = lb1
        st.step1Full = alt1
        noteBest(ctx, st, trimToLots(alt1, lb1, plan), lb1)
        // Une seule fiche cochée aussi : la dichotomie part du meilleur résultat des
        // reprises (banc du lot 3 : une reprise tombée seule à 80 lots, quand les
        // essais tiennent 82) ; si aucun essai ne fait mieux, l'étape 1 est livrée telle quelle.
        hi = n1
    } else {
        // Une pièce fixe manque : l'étape 1 de ce sens n'est jamais livrée. Essai N = 0.
        const z = await zeroTrial(ctx)
        if (z.stop) return null
        if (!z.ok) {
            if (REFUSAL.test(z.error) && !ctx.constructiveFeasible) ctx.refusal = ctx.refusal || z.error
            else ctx.errors.push(z.error)
            return null
        }
        const zpick = zeroAltFor(z, bias, ctx.plan.directions.length === 1)
        if (!zpick) {
            ctx.errors.push('pool_failed')
            return null
        }
        const za = { ...zpick.alt, bias }
        const zComplete = isComplete(zpick.raw, z.demands)
        st.log.push({ stage: 'zero', complete: zComplete })
        if (!zComplete) {
            // Les fiches fixes ne tiennent pas seules : ce résultat partiel, comme aujourd'hui, 0 lot.
            // Exact avec blocs : sans les pièces de trou d'un hôte fixe (0 lot), garde d'embouchure gardée.
            const partial = plan.exact && plan.blocks.length
                ? { ...trimToLots(za, 0, plan), ...(za.cost_detail ? { cost_detail: za.cost_detail } : {}) }
                : za
            return deliver(partial, { status: 'none' }, { fixedIncomplete: true })
        }
        lo = 0
        noteBest(ctx, st, za, 0)
        hi = n1
    }
    if (ctx.cancelled) return null

    // Étape 2 : la dichotomie.
    while (hi != null && hi - lo > 1 && st.trials < MAX_FILL_MAX_TRIALS) {
        const mid = Math.floor((lo + hi) / 2)
        const r = await trial(ctx, st, mid)
        if (r.stop) break
        if (r.complete) {
            lo = mid
            noteBest(ctx, st, r.alt, mid)
        } else {
            hi = mid
        }
    }
    if (stopped(ctx)) return null

    // Étape 3 : la fin.
    if (plan.exact) return deliver(st.best, { status: 'none' })
    // Aucun essai n'a fait mieux que l'étape 1 : elle est livrée telle quelle, ses pièces en plus y sont déjà.
    if (lb1 != null && lo === lb1) return deliver(st.step1Full, { status: 'none' })
    const top = await topUp(ctx, st, st.best)
    if (top.stop) return null
    return deliver(top.alt, top.status)
}

async function runLimited(ctx, tasks, limit) {
    const results = new Array(tasks.length).fill(null)
    let next = 0
    const lane = async () => {
        while (next < tasks.length) {
            const i = next++
            if (stopped(ctx)) continue
            try {
                results[i] = await tasks[i]()
            } catch (e) {
                console.warn('[local] remplissage maximum : parcours en échec', e)
                ctx.errors.push(String(e?.message || e))
            }
        }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, lane))
    return results
}

/**
 * Le calcul de remplissage maximum.
 * @param {string} jobSlug
 * @param {object} payload payload du constructeur, avec `maxFill`
 * @param {object} opts
 * @param {Function} opts.runPool le pool (`localPool.runPool`, ou un double)
 * @param {Function} [opts.onLive] images de l'étape 1, images finales, progression, compteur
 * @param {number} [opts.walks] forme du pool d'aujourd'hui (essai N = 0 seulement)
 * @param {number} [opts.concurrency] concurrence du palier (essai N = 0 ; sens en parallèle)
 * @param {Function} [opts.isCancelled] marque d'annulation, lue avant chaque sous-calcul et avant de rendre
 * @param {Function} [opts.now] horloge (ms)
 * @param {object} [opts.nav] navigator (téléphone : 2 à la fois)
 * @param {object} [opts.budgets] budgets (défaut MAX_FILL_BUDGETS)
 * @param {object} [opts.topUpSkip] seuils de la recharge sautée (défaut : jamais)
 * @param {number} [opts.capSec] plafond (défaut 60 s)
 * @returns {Promise<{ ok: boolean, result?: object, error?: string, memory?: object }>}
 */
export async function runMaxFill(jobSlug, payload, opts = {}) {
    const {
        runPool, onLive = null, walks, concurrency, deadline: jobDeadline,
        isCancelled = () => false, now = () => Date.now(), nav = globalThis.navigator,
        budgets = MAX_FILL_BUDGETS, topUpSkip = MAX_FILL_TOPUP_SKIP, capSec = MAX_FILL_CAP_SEC,
    } = opts
    if (typeof runPool !== 'function') throw new Error('runMaxFill: runPool requis')
    if (isCancelled()) return { ok: false, error: 'cancelled' }
    const plan = maxFillPlan(payload)
    // Aucune pièce cochée dans l'instance (le constructeur le refuse déjà) : le calcul d'aujourd'hui.
    if (!plan.propById.size) return runPool(jobSlug, payload, { onLive: onLive || undefined, walks, concurrency, deadline: jobDeadline })
    const directions = plan.directions
    const dirConc = Math.max(1, Math.min(directions.length, effectiveWalks(concurrency ?? 1, nav)))
    // Les images de l'étape 1 arrivent avant la progression de la recherche des lots.
    const emitLive = onLive && plan.holesLive ? (evt) => onLive({ ...evt, holesLive: true }) : onLive
    const ctx = {
        jobSlug, payload, plan, runPool, onLive: emitLive, isCancelled, now, budgets, topUpSkip, dirConc, deadline: jobDeadline,
        poolShape: { walks, concurrency },
        masterSeed: String(payload?.engineConfig?.prng_seed ?? '0'),
        t0: now(), capMs: Number(capSec) * 1000, zeroMs: 0, zeroSince: null,
        counter: 0, cancelled: false, refusal: null, errors: [], memory: null, thin: new Set(),
        active: 0, zeroGate: null, drainWaiters: [],
        evalsBanked: 0, evalsLive: new Map(), evalsSent: 0,
        displayedLots: -Infinity, bestLots: new Map(), zero: null,
        fixedRepair: !plan.ranked && canRepairFixedCircles(payload, plan) ? new Map() : null,
    }
    // Keep an ordinary first search available even if the optional geometry
    // search spends its allowance and produces no feasible alternative.
    const firstSearchMs = 1000 * Math.max(2, budgets.step1 ?? MAX_FILL_BUDGETS.step1)
    const endGeometrySearch = () => stopped(ctx) || remainingMs(ctx) <= firstSearchMs
    if (plan.ranked) ctx.roundLayout = await roundSheetCandidate(payload, plan, endGeometrySearch)
    else ctx.relaxedLayout = await relaxedFillCandidate(ctx, endGeometrySearch)
    ctx.constructiveFeasible = Boolean(ctx.roundLayout)
    const bases = await runLimited(ctx, directions.map((bias) => () => runDirection(ctx, bias)), dirConc)
    const outcomes = stopped(ctx) || jobDeadline?.searchMs() === 0 ? bases : bases.map(outcome => addCircularSurplus(ctx, outcome))
    // Supplemental probes get only the time left by the ordinary directions.
    if (ctx.fixedRepair?.size && !stopped(ctx) && jobDeadline?.searchMs() !== 0) {
        const deadline = capClock(ctx) + FIXED_REPAIR.windowMs
        await runLimited(ctx, directions.map((bias, i) => async () => {
            const st = ctx.fixedRepair.get(bias)
            if (st) outcomes[i] = await repairDirectionOutcome(ctx, st, outcomes[i], deadline)
        }), dirConc)
    }
    // Annulation : lue avant la finalisation ; jamais de local-fail ensuite (le serveur a remboursé).
    if (ctx.cancelled || isCancelled()) return { ok: false, error: 'cancelled' }
    const memory = ctx.memory ? { memory: ctx.memory } : {}
    if (ctx.refusal) return { ok: false, error: ctx.refusal, ...memory }
    const byBias = new Map()
    let completed = false
    const summary = []
    directions.forEach((bias, i) => {
        const o = outcomes[i]
        if (!o) return
        completed = true
        const counts = perCardCounts(o.alt, plan)
        summary.push({ bias, lots: counts.lots, nStar: o.nStar, topUp: o.topUp, search: o.log })
        if (!placedTotal(o.alt)) return
        byBias.set(bias, {
            ...(plan.blocks.length ? withoutBlockMarks(o.alt) : o.alt),
            bias,
            maxFill: {
                exact: plan.exact,
                lots: counts.lots,
                nStar: o.nStar,
                fiches: counts.fiches,
                topUp: o.topUp,
                search: o.log,
                ...(o.fixedRepair ? { fixedRepair: true } : {}),
                ...(o.fixedIncomplete ? { fixedIncomplete: true } : {}),
            },
        })
    })
    if (!byBias.size) {
        if (jobDeadline?.searchMs() === 0) return { ok: false, error: 'pool_failed', ...memory }
        if (!completed && ctx.errors.length) {
            return { ok: false, error: ctx.errors.includes('memory_cap') ? 'memory_cap' : String(ctx.errors[0]), ...memory }
        }
        // Rien à poser : aucune fiche fixe, aucun lot, aucune pièce en plus (remboursé, pas compté).
        return { ok: false, error: 'max_fill_none', ...memory }
    }
    const thin = [...ctx.thin].sort((a, b) => a - b)
    return {
        ok: true,
        result: {
            problem: payload?.problem ?? 'bpp',
            alternatives: assembleDirections(byBias, plan),
            ...(thin.length ? { thin_items: thin } : {}),
            maxFill: { exact: plan.exact, nUb: plan.nUb, ceilingHit: plan.ceilingHit, directions: summary },
        },
        ...memory,
    }
}
