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
 */
import { deriveSeed, dirBiases, effectiveWalks, liveSheets } from './localPool.js'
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
 * Ce que l'orchestrateur lit de `payload.maxFill` et de l'instance : fiches
 * cochées (ids de l'instance résolue), proportion par item, demandes fixes,
 * sens canoniques.
 */
export function maxFillPlan(payload) {
    const mf = payload?.maxFill || {}
    const items = payload?.instance?.items || []
    const present = new Set(items.map((it) => it.id))
    const fiches = (mf.fiches || []).map((f) => ({
        slug: f.slug,
        proportion: Math.max(1, Math.trunc(Number(f.proportion)) || 1),
        itemIds: (f.itemIds || []).map(Number).filter((id) => present.has(id)),
    }))
    const propById = new Map()
    for (const f of fiches) for (const id of f.itemIds) propById.set(id, f.proportion)
    const fixed = new Map()
    for (const it of items) if (!propById.has(it.id)) fixed.set(it.id, Math.max(0, Math.trunc(Number(it.demand)) || 0))
    const fixedTotal = [...fixed.values()].reduce((n, d) => n + d, 0)
    const ratioSum = [...propById.values()].reduce((n, p) => n + p, 0)
    return {
        exact: mf.exact === true,
        nUb: Math.max(0, Math.trunc(Number(mf.nUb)) || 0),
        ceilingHit: Boolean(mf.ceilingHit),
        single: fiches.length === 1,
        fiches,
        propById,
        fixed,
        fixedTotal,
        ratioSum,
        maxLots: ratioSum > 0 ? Math.max(0, Math.floor((MAX_FILL_TOTAL_CEILING - fixedTotal) / ratioSum)) : 0,
        itemIds: items.map((it) => it.id),
        directions: dirBiases(payload?.engineConfig?.biases),
    }
}

/** Demandes d'un essai à `n` lots : N x proportion par fiche cochée, fiches fixes à leur quantité. */
export function trialDemands(plan, n) {
    const out = new Map()
    for (const id of plan.itemIds) {
        out.set(id, plan.propById.has(id) ? n * plan.propById.get(id) : plan.fixed.get(id) || 0)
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

/** Ramené à `lots` lots complets : les pièces cochées en trop sont retirées (les dernières tôles d'abord, dans l'ordre des poses), les fixes gardées, les tôles devenues vides retirées. */
export function trimToLots(alt, lots, plan) {
    const left = new Map([...plan.propById].map(([id, p]) => [id, lots * p]))
    const layouts = layoutsOf(alt)
        .map((l) => ({
            ...l,
            placed_items: (l.placed_items || []).filter((pi) => {
                if (!left.has(pi.item_id)) return true
                const r = left.get(pi.item_id)
                if (r <= 0) return false
                left.set(pi.item_id, r - 1)
                return true
            }),
        }))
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
            return { slug: f.slug, proportion: f.proportion, posees, enPlus: posees - lots * f.proportion * f.itemIds.length }
        }),
    }
}

// ---------------------------------------------------------------------------
// Géométrie de la recharge.
// ---------------------------------------------------------------------------

const QUARTER = [[1, 0], [0, 1], [-1, 0], [0, -1]]

/** Rotation (degrés) autour de l'origine de la forme, puis translation (convention du moteur). */
function transformRing(ring, rotation, tx, ty) {
    const deg = Number(rotation) || 0
    const q = Math.round(deg / 90)
    let c
    let s
    if (Math.abs(deg - q * 90) < 1e-9) [c, s] = QUARTER[((q % 4) + 4) % 4]
    else {
        c = Math.cos((deg * Math.PI) / 180)
        s = Math.sin((deg * Math.PI) / 180)
    }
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
    return placed
        .filter((p) => {
            if (!hosts.length) return true
            const c = ringCentroid(p.ring)
            return !hosts.some((q) => q !== p && q.holes.some((h) => h.area > p.area
                && c[0] >= h.box[0] && c[0] <= h.box[2] && c[1] >= h.box[1] && c[1] <= h.box[3]
                && pointInRing(c, h.ring)))
        })
        .map((p) => closeRing(p.ring))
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
 * Demande gonflée de la recharge, en lots des fiches gardées (formule de l'essai
 * du 28/11) : (aire utile du stock - aire gonflée des pièces posées) / aire d'un
 * lot, arrondi par excès, plus deux ; au moins deux.
 */
export function topUpLots(payload, plan, baseAlt, fiches) {
    const space = Math.max(0, Number(payload?.engineConfig?.min_item_separation) || 0)
    const outers = payload?.maxFill?.closedOuterById || {}
    const items = new Map((payload?.instance?.items || []).map((it) => [it.id, it]))
    const memo = new Map()
    const areaOf = (id) => {
        if (!memo.has(id)) memo.set(id, netInflatedArea(outers[String(id)] || items.get(id)?.shape?.data || [], [], space))
        return memo.get(id)
    }
    const usable = (payload?.instance?.bins || []).reduce((n, b) => n + binUsableArea(payload, b, space) * (Number(b.stock) || 0), 0)
    let placedArea = 0
    for (const l of layoutsOf(baseAlt)) for (const pi of l.placed_items || []) placedArea += areaOf(pi.item_id)
    let perLot = 0
    for (const f of fiches) for (const id of f.itemIds) perLot += f.proportion * areaOf(id)
    if (!(perLot > 0)) return 0
    return Math.max(2, Math.ceil(Math.max(0, usable - placedArea) / perLot) + 2)
}

/**
 * Payload de la recharge. Chaque tôle utilisée (rang r de `layouts`) devient une
 * tôle de stock 1, ses trous = ses trous d'origine (zones d'une tôle importée)
 * + les contours posés ; les tôles du stock restées vides s'ajoutent sans trou.
 * `binMap[nouvel id]` = { rank (null pour une tôle vide), bin (id d'origine) }.
 * Tôle importée : entrées `shapedSheets` aux nouveaux ids (la substitution
 * enveloppe + poches d'une tôle concave se fait par id, `sheetHull.js`).
 * Seules les fiches `fiches` sont demandées, à demande gonflée.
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
    const kept = fiches.reduce((n, f) => n + f.proportion * f.itemIds.length, 0)
    const room = Math.max(0, MAX_FILL_TOTAL_CEILING - placedTotal(baseAlt))
    const lots = Math.min(topUpLots(payload, plan, baseAlt, fiches), kept > 0 ? Math.floor(room / kept) : 0)
    const demands = new Map()
    for (const f of fiches) for (const id of f.itemIds) demands.set(id, lots * f.proportion)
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

/** Poses de la recharge (déjà aux ids du constructeur) ajoutées tôle par tôle, par rang. */
export function mergeTopUp(baseAlt, topAlt, binMap) {
    const layouts = layoutsOf(baseAlt).map((l) => ({ ...l, placed_items: [...(l.placed_items || [])] }))
    const extra = []
    for (const tl of layoutsOf(topAlt)) {
        const m = binMap[tl.container_id]
        if (!m || !(tl.placed_items || []).length) continue
        if (m.rank != null && layouts[m.rank]) layouts[m.rank].placed_items.push(...tl.placed_items)
        else extra.push({ ...tl, container_id: m.bin, placed_items: [...tl.placed_items] })
    }
    const all = [...layouts, ...extra]
    return { ...baseAlt, layout_count: all.length, solution: { ...(baseAlt?.solution || {}), layouts: all } }
}

/** Propositions des sens dans l'ordre canonique left, bottom, balanced (piège 12). */
export function assembleDirections(byBias) {
    return DIR_ORDER.filter((b) => byBias.has(b)).map((b, rank) => ({ ...byBias.get(b), rank }))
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
    return ctx.t0 + ctx.capMs - capClock(ctx)
}

/** Fin d'un sous-calcul à une recherche : son worker est rendu ; l'essai N = 0 part quand il n'en reste aucun. */
function subRunDone(ctx) {
    ctx.active -= 1
    if (ctx.active > 0) return
    for (const wake of ctx.drainWaiters.splice(0)) wake()
}

async function callPool(ctx, slug, payload, opts) {
    let out
    try {
        out = await ctx.runPool(slug, payload, opts)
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

/** Images de l'étape 1 telles qu'aujourd'hui (re-taguées par sens) ; compteur banqué. */
function forwardLive(ctx, st, k, evt) {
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
    ctx.onLive({ ...evt, worker: st.index })
}

/** Nouveau meilleur résultat complet d'un sens ; image finale si l'écran gagne des lots (piège 7). */
function noteBest(ctx, st, alt, lots) {
    const ownBefore = st.bestLots
    st.best = alt
    st.bestLots = lots
    ctx.bestLots.set(st.bias, lots)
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
 * `{ ok: false, error }` (ids du constructeur) ou `{ ok: true, alt }`.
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
    const seed = deriveSeed(st.dirSeed, index).toString()
    const live = stage === 'step1' && Boolean(ctx.onLive)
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
    const onLive = live ? (evt) => forwardLive(ctx, st, k, evt) : undefined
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
    const raw = out.result?.alternatives?.[0]
    if (!raw) return { ok: false, error: 'no_alternative' }
    const alt = mapPlacementsBack(raw, prepared.renum.toResolved)
    // Graine 63 bits en STRING (piège 16b) : celle de la recherche interne du walk.
    alt.seed = deriveSeed(seed, 0).toString()
    alt.bias = st.bias
    for (const id of mapIdsBack(out.result?.thin_items, prepared.renum.toResolved)) ctx.thin.add(id)
    return { ok: true, alt }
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
            const alts = (out.result?.alternatives || []).map((a) => mapPlacementsBack(a, renum.toResolved))
            return { ok: true, alts, demands }
        } finally {
            ctx.zeroMs += ctx.now() - ctx.zeroSince
            ctx.zeroSince = null
            ctx.zeroGate = null
            open()
        }
    })()
    return ctx.zero
}

function zeroAltFor(zero, bias) {
    const alts = zero.alts || []
    return alts.find((a) => a.bias === bias)
        || alts.find((a) => isComplete(a, zero.demands))
        || alts[0]
        || null
}

async function trial(ctx, st, n) {
    st.trials += 1
    progress(ctx, st, n)
    const demands = trialDemands(ctx.plan, n)
    const r = await runSub(ctx, st, 'trial', prepare(ctx, demands, n))
    if (r.stop) return r
    const complete = Boolean(r.ok) && isComplete(r.alt, demands)
    st.log.push({ stage: 'trial', n, complete, ...(r.ok ? {} : { failed: true }) })
    return { complete, alt: r.alt }
}

async function topUp(ctx, st, base) {
    const space = Number(ctx.payload?.engineConfig?.min_item_separation) || 0
    const skip = topUpSkipReason(placedTotal(base), space, ctx.topUpSkip)
    if (skip) return { alt: base, status: { status: 'skipped', reason: skip } }
    let fiches = ctx.plan.fiches.filter((f) => f.itemIds.length)
    const dropped = []
    const withDropped = (s) => (dropped.length ? { ...s, dropped } : s)
    try {
        for (let attempt = 0; attempt <= ctx.plan.fiches.length && fiches.length; attempt++) {
            progress(ctx, st, null, 'topup')
            const tu = buildTopUp(ctx.payload, base, ctx.plan, fiches)
            if (!tu.renum.items.length) break
            const r = await runSub(ctx, st, 'topUp', { base: tu.payload, renum: tu.renum, n: null })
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

function deliverOf(st, alt, topUpStatus, extra = {}) {
    return { alt, topUp: topUpStatus, log: st.log, nStar: Math.max(0, st.bestLots), ...extra }
}

/** Un parcours 3i pour un sens. Rend la proposition du sens, ou null (échec, annulation, temps). */
async function runDirection(ctx, bias) {
    const index = DIR_ORDER.indexOf(bias)
    const st = {
        bias, index, sub: 0, trials: 0, best: null, bestLots: -1, step1Full: null, lb1: null, log: [],
        dirSeed: deriveSeed(ctx.masterSeed, SEED_BASE + index),
    }
    try {
        return await runSteps(ctx, st)
    } catch (e) {
        // Exception hors du moteur (utilitaire, affichage) : le meilleur résultat complet
        // déjà trouvé est livré, sans recharge (plan 4.3) ; sans lui, le sens échoue.
        if (!st.best || stopped(ctx)) throw e
        console.warn('[local] remplissage maximum : parcours interrompu, meilleur résultat complet gardé', e)
        st.log.push({ stage: 'error' })
        // Aucun essai n'a fait mieux que l'étape 1 : elle est livrée telle quelle (ses pièces en plus comprises).
        const alt = !ctx.plan.exact && st.step1Full && st.bestLots === st.lb1 ? st.step1Full : st.best
        return deliverOf(st, alt, { status: ctx.plan.exact ? 'none' : 'failed' })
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
        const complete = isComplete(r.alt, d1)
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
        if (REFUSAL.test(r1.error)) ctx.refusal = ctx.refusal || r1.error
        else ctx.errors.push(r1.error)
        return null
    }
    const alt1 = r1.alt
    const c1 = placedCounts(alt1)
    const all1 = isComplete(alt1, d1)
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
            if (REFUSAL.test(z.error)) ctx.refusal = ctx.refusal || z.error
            else ctx.errors.push(z.error)
            return null
        }
        const zalt = zeroAltFor(z, bias)
        if (!zalt) {
            ctx.errors.push('pool_failed')
            return null
        }
        const za = { ...zalt, bias }
        st.log.push({ stage: 'zero', complete: isComplete(za, z.demands) })
        // Les fiches fixes ne tiennent pas seules : ce résultat partiel, comme aujourd'hui, 0 lot.
        if (!isComplete(za, z.demands)) return deliver(za, { status: 'none' }, { fixedIncomplete: true })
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
        runPool, onLive = null, walks, concurrency,
        isCancelled = () => false, now = () => Date.now(), nav = globalThis.navigator,
        budgets = MAX_FILL_BUDGETS, topUpSkip = MAX_FILL_TOPUP_SKIP, capSec = MAX_FILL_CAP_SEC,
    } = opts
    if (typeof runPool !== 'function') throw new Error('runMaxFill: runPool requis')
    if (isCancelled()) return { ok: false, error: 'cancelled' }
    const plan = maxFillPlan(payload)
    // Aucune pièce cochée dans l'instance (le constructeur le refuse déjà) : le calcul d'aujourd'hui.
    if (!plan.propById.size) return runPool(jobSlug, payload, { onLive: onLive || undefined, walks, concurrency })
    const directions = plan.directions
    const dirConc = Math.max(1, Math.min(directions.length, effectiveWalks(concurrency ?? 1, nav)))
    const ctx = {
        jobSlug, payload, plan, runPool, onLive, isCancelled, now, budgets, topUpSkip, dirConc,
        poolShape: { walks, concurrency },
        masterSeed: String(payload?.engineConfig?.prng_seed ?? '0'),
        t0: now(), capMs: Number(capSec) * 1000, zeroMs: 0, zeroSince: null,
        counter: 0, cancelled: false, refusal: null, errors: [], memory: null, thin: new Set(),
        active: 0, zeroGate: null, drainWaiters: [],
        evalsBanked: 0, evalsLive: new Map(), evalsSent: 0,
        displayedLots: -Infinity, bestLots: new Map(), zero: null,
    }
    const outcomes = await runLimited(ctx, directions.map((bias) => () => runDirection(ctx, bias)), dirConc)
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
            ...o.alt,
            bias,
            maxFill: {
                exact: plan.exact,
                lots: counts.lots,
                nStar: o.nStar,
                fiches: counts.fiches,
                topUp: o.topUp,
                search: o.log,
                ...(o.fixedIncomplete ? { fixedIncomplete: true } : {}),
            },
        })
    })
    if (!byBias.size) {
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
            alternatives: assembleDirections(byBias),
            ...(thin.length ? { thin_items: thin } : {}),
            maxFill: { exact: plan.exact, nUb: plan.nUb, ceilingHit: plan.ceilingHit, directions: summary },
        },
        ...memory,
    }
}
