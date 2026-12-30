import { prepareOfflineReport } from './reportTemplate'
/**
 * J-093 — Pool de Web Workers moteur pour le solve navigateur multi-walks.
 *
 * Le serveur impose N (« walks ») par tier (Free 1 / Unlimited 4 / Pro 8) —
 * JAMAIS navigator.hardwareConcurrency : même job + même taille de pool ⇒
 * même résultat ; un appareil plus lent est juste plus lent, pas différent.
 * Chaque walk tourne dans SON worker neuf (1 instance wasm par worker,
 * ~36 Mo, aucun SharedArrayBuffer — workers terminables à l'annulation).
 * Une fois les résultats reçus, seules les cibles de fusion restent en vie.
 * la fusion des alternatives est déléguée au moteur wasm lui-même (export
 * `merge_alternatives`, op 'merge' du worker) — AUCUNE logique de rang
 * n'est réimplémentée en JS.
 *
 * Contrats (figés avec l'agent Rust) :
 * - `deriveSeed(master, w)` = miroir BigInt EXACT de spp.rs::derive_seed.
 * - walks === 1 → UN worker, seed = master tel quel, résultat direct sans
 *   appel merge (comportement de l'ancien runInWorker mono-walk).
 * - Échec partiel (crash / error / memory_cap d'un ou plusieurs walks) : le
 *   walk perdu ne vide pas le job — si ≥ 1 worker a réussi, le merge porte
 *   sur les survivants ; si TOUS échouent → { ok:false } avec error
 *   'memory_cap' si l'un des échecs est un memory_cap (le refund côté
 *   appelant se keyedessus), sinon le premier message d'erreur.
 * - Annulation : `cancelPool(jobSlug)` termine tous les workers du job et
 *   settle { ok:false, error:'cancelled' }. L'appelant ne refunde PAS sur
 *   'cancelled' : le serveur a déjà finalisé le job + refundé le quota via
 *   POST /api/results/:slug/cancel, qui précède toujours cancelPool côté UI
 *   (voir UserResultItem.vue — « JAMAIS de local-fail ensuite »).
 *
 * Biais directionnels (preuve : workers/nesting/engine) : en mono-walk
 * (n_workers = 1, imposé à chaque worker du pool), le moteur exécute le
 * seul walk w = 0 et prend donc TOUJOURS dir_biases()[0] — spp.rs:327
 * `biases[w % biases.len()]` et bpp/mod.rs:103 idem. Le pool doit donc
 * imposer la classe du walk w via un singleton `biases: [classe]` :
 * - biases explicites dans engineConfig → singleton [dirBiases(biases)[w]]
 *   (miroir canonique de EngineConfig::dir_biases, ordre left/bottom/
 *   balanced, inconnues ignorées, vide → ALL) ;
 * - BPP sans biases → le moteur défaut à ALL en interne (bpp/mod.rs:100) :
 *   on synthétise le singleton [ALL[w % 3]] (strictement équivalent) ;
 * - SPP sans biases → flow legacy (spp.rs:305 exige biases.is_some()) :
 *   biases reste ABSENT, chaque walk ne diffère que par sa seed — comme le
 *   multi-start in-engine optimize_multi.
 */

import { engineSendOf, withSwappedCutoff } from '../utils/sheetHull'
import { compareStockScores, mergeRuns, preferStockRuns, runScorer, walkInstance } from '../utils/sheetStock'
import { relaxedDiskLayout } from './circleTopUp.js'

// ---------------------------------------------------------------------------
// derive_seed — miroir BigInt EXACT de spp.rs (splitmix64-style, wrapping
// 64 bits, masqué à 63 bits pour le round-trip Mongo Int64). La seed master
// arrive en STRING (BSON Int64 sérialisé, piège #16).
// ---------------------------------------------------------------------------
const MASK64 = (1n << 64n) - 1n
const GOLDEN = 0x9e3779b97f4a7c15n
const MIX1 = 0xbf58476d1ce4e5b9n
const MIX2 = 0x94d049bb133111ebn
const MASK63 = 0x7fffffffffffffffn

/**
 * @param {string|number|bigint} master graine maîtresse (63 bits, string)
 * @param {number} worker index du walk (0..n-1)
 * @returns {bigint} graine dérivée, ≤ i64::MAX
 */
export function deriveSeed(master, worker) {
    let z = (BigInt(master) + BigInt(worker) * GOLDEN) & MASK64
    z = ((z ^ (z >> 30n)) * MIX1) & MASK64
    z = ((z ^ (z >> 27n)) * MIX2) & MASK64
    return (z ^ (z >> 31n)) & MASK63
}

// ---------------------------------------------------------------------------
// Biais directionnels — ordre canonique du moteur (DirBias::ALL,
// constructive.rs:84). Miroir de EngineConfig::dir_biases (config.rs:137) :
// inconnues ignorées, liste vide/absente → les trois classes.
// ---------------------------------------------------------------------------
const DIR_BIAS_ORDER = ['left', 'bottom', 'balanced']

/** @param {string[]|undefined|null} biases @returns {string[]} classes canoniques actives */
export function dirBiases(biases) {
    const active = (Array.isArray(biases) ? biases : []).filter((b) => DIR_BIAS_ORDER.includes(b))
    if (!active.length) return DIR_BIAS_ORDER.slice()
    return DIR_BIAS_ORDER.filter((b) => active.includes(b))
}

// ---------------------------------------------------------------------------
// Taille effective du pool.
// ---------------------------------------------------------------------------
const MOBILE_UA = /Mobi|Android|iPhone|iPad|iPod/i

/**
 * Mobile ou peu de RAM → pool plafonné à 2 walks. Détection simple et
 * documentée : `navigator.userAgentData.mobile` quand il existe, sinon
 * fallback regex UA ; `navigator.deviceMemory ≤ 4` (Go, Chrome-only)
 * plafonne aussi. J-093 : le déterminisme se relit à taille de pool égale —
 * même job + même pool effectif ⇒ même résultat ; un appareil contraint
 * joue simplement un pool plus petit, la taille reste une donnée serveur.
 * @param {number|string} walks taille serveur
 * @param {object} [nav] navigator (injectable pour les tests)
 */
export function effectiveWalks(walks, nav = globalThis.navigator) {
    const n = Math.max(1, Math.trunc(Number(walks) || 0) || 1)
    const mobile = nav?.userAgentData?.mobile === true || MOBILE_UA.test(nav?.userAgent || '')
    const lowMem = typeof nav?.deviceMemory === 'number' && nav.deviceMemory <= 4
    return mobile || lowMem ? Math.min(n, 2) : n
}

// ---------------------------------------------------------------------------
// Pool.
// ---------------------------------------------------------------------------

/** Pools en vol, par jobSlug — requis par cancelPool. */
const pools = new Map()

/** Jobs annulés (slug racine) : `cancelPool` garde la marque même sans pool en
 * vol. Entre deux sous-calculs (remplissage maximum, zones de la grille), rien ne
 * tourne : sans la marque, l'appelant lancerait le suivant. */
const cancelledJobs = new Set()

/** Sous-calculs d'un job : `${jobSlug}-mf<k>` (remplissage maximum), `${jobSlug}-zone<k>` (grille). */
const SUB_SLUG = /^(?:mf|zone)\d+$/

/** Vrai si `slug` est un job annulé, ou l'un de ses sous-calculs. */
export function isPoolCancelled(slug) {
    const s = String(slug ?? '')
    for (const root of cancelledJobs) {
        if (s === root || (s.startsWith(`${root}-`) && SUB_SLUG.test(s.slice(root.length + 1)))) return true
    }
    return false
}

/** Miroir de localCompute.liveSheets (gardé en sync) : cadre des frames
 * live — SPP = bande unique, BPP = bboxes des bins. Distance au bord réglée :
 * les VRAIES tôles (`sheetFrames`), la vue dessine le repère réel. */
export function liveSheets(payload) {
    const frames = payload?.sheetFrames
    if (Number(payload?.edgeShift) && Array.isArray(frames) && frames.length) {
        return frames.map((f) => [Number(f?.width) || 0, Number(f?.height) || 0])
    }
    const instance = payload?.instance || {}
    if (Array.isArray(instance.bins) && instance.bins.length) {
        return instance.bins.map((b) => {
            let w = 0
            let h = 0
            for (const [x, y] of b?.shape?.data?.outer || []) {
                w = Math.max(w, x)
                h = Math.max(h, y)
            }
            return [w, h]
        })
    }
    return [[
        Number(payload?.engineConfig?.max_strip_width) || 0,
        Number(instance.strip_height) || 0,
    ]]
}

/** Config moteur d'UN walk : mono-walk forcé (#14c) + classe directionnelle
 * du walk w en singleton (voir l'en-tête — le mono-walk interne prend
 * toujours biases[0]). */
function workerEngineConfig(payload, w, isSpp) {
    const base = withSwappedCutoff(payload?.engineConfig || {}, engineSendOf(payload).swapped)
    // Plan « dernière tôle » §8.3.3 : les WALKS ne finissent PAS leur tôle
    // partielle. La fusion n'en retient qu'une par classe : huit walks qui
    // finissent chacun la leur, c'est huit fois le même travail dont sept
    // sont jetés (+33 s mesurés au harnais). La finition se fait une seule
    // fois, dans `merge_alternatives` (merge.rs), sur les runs retenus.
    const cfg = { ...base, n_workers: 1, separator_workers: 1, finish_partial_sheet: false }
    if (Array.isArray(base.biases) && base.biases.length) {
        const active = dirBiases(base.biases)
        cfg.biases = [active[w % active.length]]
    } else if (!isSpp) {
        cfg.biases = [DIR_BIAS_ORDER[w % DIR_BIAS_ORDER.length]]
    }
    return cfg
}

function liveStrip(live) {
    const w = Number(live?.strip_width ?? live?.solution?.strip_width)
    return Number.isFinite(w) ? w : Infinity
}

/**
 * Fenêtre d'inactivité après la dernière amélioration faisable, avant
 * de figer le champion et tuer le pool. 2 s suffisent sur un petit job
 * (plusieurs frames live par seconde). Un grand n ralentit chaque eval
 * → moins de frames/s → un mur fixe de 2 s ne voit plus qu'une frame
 * et coupe une recherche encore en train de s'améliorer.
 *   plancher 2 s + 20 ms/pièce (20 → 2,4 s, 100 → 4 s, 500 → 12 s)
 *   au moins 2× l'écart live observé (la fréquence réelle)
 *   plafond = patience moteur J-083 (déjà f(n, sommets, trous))
 */
export function championIdleMs(nParts, patienceMs = 30_000, lastGapMs = 0) {
    const n = Math.max(0, Math.trunc(Number(nParts) || 0))
    const cap = Math.max(2000, Number(patienceMs) || 2000)
    const scaled = 2000 + n * 20
    const fromRate = Math.max(0, Number(lastGapMs) || 0) * 2
    return Math.min(cap, Math.max(2000, scaled, fromRate))
}

function liveHeight(live) {
    const h = Number(live?.used_height)
    return Number.isFinite(h) ? h : Infinity
}

// Fenêtre d'égalité des largeurs : le corridor phase 2 = largeur phase 1 +
// phase2_slack_mm (défaut moteur 1 mm). Les frames phase 2 vivent donc à
// largeur ≈ champion + ε : une égalité stricte (1e-4) ne se déclenche
// jamais et l'idle settle tuait le pool en pleine phase 2. À l'intérieur
// de la fenêtre, la plus petite hauteur utilisée départage (critère du
// merge SPP) — la phase 2 compresse la hauteur, son progrès redevient
// visible du champion.
const TIE_WINDOW_DEFAULT = 1e-4

/**
 * SPP : plus petit strip_width (fenêtre `win` pour les frames phase 2,
 * corridor = phase1 + slack), puis plus petite hauteur utilisée, puis plus
 * de pièces. Panne d'origine (−X seul, 2026-08-28) : les frames phase 2
 * étaient rejetées par leur strip_width transposé (corrigé moteur côté
 * emit_layout) ET la hauteur n'était jamais comparée — le champion
 * n'améliorait plus, l'idle settle figeait un layout phase 1 comme
 * résultat final.
 */
function liveBetter(a, b, win = TIE_WINDOW_DEFAULT) {
    if (!a || !a.feasible) return false
    if (!b) return true
    const aw = liveStrip(a)
    const bw = liveStrip(b)
    if (aw < bw - win) return true
    if (bw < aw - win) return false
    const ah = liveHeight(a)
    const bh = liveHeight(b)
    if (ah < bh - 1e-4) return true
    if (bh < ah - 1e-4) return false
    return (a.items?.length || 0) > (b.items?.length || 0)
}

function liveToSolution(live) {
    const placed = (live.items || []).map((raw) => {
        const id = raw[0]
        const rot = raw.length >= 5 ? raw[2] : raw[1]
        const x = raw.length >= 5 ? raw[3] : raw[2]
        const y = raw.length >= 5 ? raw[4] : raw[3]
        return { item_id: id, transformation: { rotation: rot, translation: [x, y] } }
    })
    const layout = { placed_items: placed }
    return {
        density: live.density,
        strip_width: live.strip_width,
        layout,
        layouts: [layout],
    }
}

function championAlt(pool, cls) {
    // Champion de la classe demandée (garde #7b : en multi-classes, le rang 0
    // du merge est la classe canonique 'left' — un champion 'bottom' ne doit
    // jamais se mesurer à lui ; unités historiques non comparables).
    // cls absente (settle mono-classe) : champion global. Classe inconnue
    // (aucune frame de cette classe) : null — le rang du merge fait foi.
    const live = cls == null ? pool.bestLive : (pool.bestLiveByClass?.[cls] ?? null)
    if (!live) return null
    return {
        rank: 0,
        // noteChampion ne stocke que des frames faisables — le champion
        // l'est donc par construction (liveBetter exige a.feasible, sans
        // ce champ le filet preferChampion était mort depuis J-093).
        feasible: true,
        bias: live.bias || 'left',
        strip_width: live.strip_width,
        used_height: live.used_height,
        density: live.density,
        solution: liveToSolution(live),
    }
}

function snapshotLive(live) {
    return {
        feasible: true,
        strip_width: live.strip_width,
        used_height: live.used_height,
        density: live.density,
        bias: live.bias,
        items: live.items.map((it) => it.slice()),
    }
}

function noteChampion(pool, live) {
    if (pool.settled || !live || !Array.isArray(live.items) || !live.items.length) return
    if (live.feasible === false) return
    // Suivi par classe directionnelle (préférence du champion en fin de
    // merge) — indépendant du champion global bestLive.
    const cls = live.bias || 'best'
    if (liveBetter(live, pool.bestLiveByClass[cls], pool.tieWindow)) {
        pool.bestLiveByClass[cls] = snapshotLive(live)
    }
    if (liveBetter(live, pool.bestLive, pool.tieWindow)) {
        pool.bestLive = snapshotLive(live)
        pool.bestAt = Date.now()
        // Multi-classes : JAMAIS de chrono idle (voir runPool) — on laisse
        // chaque walk aller à sa complétion naturelle puis le merge grouper
        // par classe.
        if (pool.multiBias) return
        if (pool.champTimer) {
            clearTimeout(pool.champTimer)
            pool.champTimer = null
        }
        const wait = championIdleMs(pool.demand, pool.patienceMs, pool.liveGapMs)
        pool.champTimer = setTimeout(() => settleFromChampion(pool), wait)
        return
    }
}

function settleFromChampion(pool) {
    // multiBias : garde-fou — le chrono n'est jamais armé en multi-classes.
    // BPP : garde idem preferChampion (frame live ≠ solution).
    if (pool.stopped() || pool.multiBias || !pool.isSpp || !pool.bestLive) return
    // Live frames round angles and translations. At zero clearance only
    // completed engine solutions may be delivered.
    if (pool.zeroClearance) return
    const alt = championAlt(pool)
    pool.settle({
        ok: true,
        result: withThinItems(pool, {
            problem: pool.isSpp ? 'spp' : 'bpp',
            alternatives: alt ? [alt] : [],
        }),
        memory: poolMemory(pool),
    })
}

function preferChampion(pool, alternatives) {
    // Garde BPP : le champion est une frame LIVE en cours d'optimisation —
    // valable pour figer un layout SPP convergé (métriques bande), NON
    // sensé pour BPP (pièces en vol entre bins, chevauchements, hors
    // tôle — bug démo 2026-08-29 : 440 chevauchements livrés). Le merge
    // moteur reste la seule source en BPP.
    if (!pool.isSpp || pool.zeroClearance) return alternatives
    const inc = alternatives[0]
    // Garde #7b : le champion ne se compare qu'au rang 0 du merge DE SA
    // CLASSE (les frames non taguées vivent sous 'best', mode flat legacy).
    // En mono-classe, c'est le filet qui préserve un incumbent live
    // meilleur que le rang 0 du merge (piège #7).
    const champ = championAlt(pool, inc?.bias || 'best')
    if (!champ) return alternatives
    const incLive = inc
        ? {
            feasible: true,
            strip_width: inc.strip_width ?? inc.solution?.strip_width,
            used_height: inc.used_height ?? inc.solution?.used_height,
            items: inc.solution?.layout?.placed_items || inc.solution?.layouts?.[0]?.placed_items || [],
        }
        : null
    if (liveBetter(champ, incLive, pool.tieWindow)) return [champ, ...alternatives]
    return alternatives
}

/** Mémoire agrégée du pool : le pic d'un worker (pages wasm 64 Ko). */
function poolMemory(pool) {
    let best = null
    for (const slot of pool.slots) {
        const m = slot.outcome?.memory
        if (m && (m.pagesAfter ?? 0) > (best?.pagesAfter ?? 0)) best = m
    }
    return best || undefined
}

/**
 * Lance le solve sur un pool de `walks` workers moteur.
 * @param {string} jobSlug
 * @param {object} payload localPayload actuel ({ problem, instance, meta,
 *   engineConfig, parts, outputUnit, addOutShape }) — inchangé.
 * @param {object} [opts]
 * @param {(evt: object) => void} [opts.onLive] frames live (re-taguées
 *   `worker` = index du worker physique, + sheets/isSpp comme runInWorker).
 * @param {number} [opts.walks] taille du pool — sinon
 *   `payload.engineConfig.browser_walks ?? payload.walks ?? 1`.
 * @returns {Promise<{ ok: boolean, result?: object, error?: string, memory?: object }>}
 *   result = { problem, alternatives, ... } (forme attendue par
 *   runLocalJobPrivate ; en multi-walks, alternatives = sortie du merge
 *   moteur, jamais un rang JS).
 */
/**
 * Walks = search size (quality). Concurrency = how many at once (speed).
 * Never default concurrency to walks: a demo Free job has walks=8 and
 * concurrency=1 — falling back to walks would spawn 8 cores.
 */
export function resolvePoolShape({ localConfig, payload, walks, concurrency } = {}) {
    const n = Math.max(
        1,
        Math.trunc(Number(
            walks
            ?? localConfig?.walks
            ?? payload?.engineConfig?.browser_walks
            ?? payload?.walks
            ?? 1,
        )) || 1,
    )
    const hasConc = concurrency != null
        || localConfig?.concurrency != null
        || payload?.concurrency != null
        || payload?.engineConfig?.browser_concurrency != null
    const rawConc = hasConc
        ? (concurrency
            ?? localConfig?.concurrency
            ?? payload?.concurrency
            ?? payload?.engineConfig?.browser_concurrency)
        : n
    const conc = Math.max(1, Math.trunc(Number(rawConc)) || 1)
    return { walks: n, concurrency: Math.min(conc, n) }
}

// Keep the ordinary directional search whenever it completes the order.
// Only replace a partial result with a verified placement of every copy.
async function completeFixedDisks(jobSlug, payload, outcome, demand, jobDeadline) {
    const alts = outcome.result?.alternatives
    if (!outcome.ok || alts?.length !== 1 || !placedInAlt(alts[0]) || placedInAlt(alts[0]) >= demand) return outcome
    const demands = new Map(payload.instance.items.map(it => [it.id, it.demand]))
    const deadline = performance.now() + 1000
    if (jobDeadline?.searchMs() === 0) return outcome
    const layout = await relaxedDiskLayout(payload, demands, () =>
        isPoolCancelled(jobSlug) || performance.now() >= deadline || jobDeadline?.searchMs() === 0)
    if (isPoolCancelled(jobSlug)) return { ok: false, error: 'cancelled' }
    if (!layout) return outcome
    const alt = {
        bias: payload.engineConfig.biases[0], structural: true, selfContained: true,
        solution: { layouts: [layout] },
    }
    return { ...outcome, result: { ...outcome.result, alternatives: [alt] } }
}

export function runPool(jobSlug, payload, { onLive, walks, concurrency, verifyStripWave, keepFallbacks, deadline } = {}) {
    // Job déjà annulé (marque de cancelPool) : aucun worker ne démarre.
    if (isPoolCancelled(jobSlug)) return Promise.resolve({ ok: false, error: 'cancelled' })
    if (deadline?.searchMs() === 0) return Promise.resolve({ ok: false, error: 'pool_failed' })
    const shape = resolvePoolShape({ payload, walks, concurrency })
    const n = shape.walks
    // Mobile / low-RAM: cap how many run at once, NEVER how many we search.
    const conc = Math.min(n, effectiveWalks(shape.concurrency))
    const masterSeed = String(payload?.engineConfig?.prng_seed ?? '0')
    const isSpp = !Array.isArray(payload?.instance?.bins)
    // Classes de biais réellement jouées par les walks (miroir de
    // workerEngineConfig) : biases explicites → classes canoniques actives ;
    // BPP sans biases → les trois classes synthétisées ; SPP sans biases →
    // multi-start legacy, UNE seule métrique (liste vide).
    const baseCfg = payload?.engineConfig || {}
    const hasBiases = Array.isArray(baseCfg.biases) && baseCfg.biases.length
    const classesInPlay = hasBiases ? dirBiases(baseCfg.biases) : (isSpp ? [] : DIR_BIAS_ORDER)
    // Settle idle champion = MONO-CLASSE seulement (piège #7b). En
    // multi-classes, le strip_width d'une frame 'bottom' est une HAUTEUR
    // utilisée (solve transposé, spp.rs DirBias::BottomFirst), incomparable
    // à la largeur du champion 'left' : liveBetter ne réarme jamais le
    // chrono et, championIdleMs écoulé, le settle tuerait le pool PENDANT
    // que les walks des autres classes tournent → une seule alternative au
    // résultat. On attend donc la complétion naturelle de chaque walk
    // (budget + plateau), puis le merge groupe par classe.
    const multiBias = classesInPlay.length > 1 && Math.min(n, classesInPlay.length) > 1

    const demand = (payload?.instance?.items || []).reduce((n, it) => n + (Number(it.demand) || 0), 0)
    const result = new Promise((resolve) => {
        const pool = {
            slots: [],
            settled: false,
            nextWalk: 0,
            retriedWalk: null,
            // Cover every requested direction, even on a two-core device.
            // Keep the original slot indices and seeds for a possible retry.
            waveEnd: payload.openStripTrial && verifyStripWave
                ? Math.min(n, Math.max(conc, classesInPlay.length)) : n,
            verifyStripWave,
            conc,
            onLive: onLive || null,
            sheets: liveSheets(payload),
            isSpp,
            zeroClearance: isSpp && Number(baseCfg.min_item_separation ?? 0) === 0,
            demand,
            requested: new Map((payload?.instance?.items || []).map(it => [it.id, it.demand])),
            // An open-strip attempt still needs a stock check. Max-fill and
            // zone solves are subproblems, never complete orders.
            checkpoints: payload.openStripTrial || payload.maxFill || payload.maxFillRun || !onLive
                ? null : new Map(),
            masterSeed,
            limit: Math.max(1, Number(baseCfg.n_alternatives) || 3),
            multiBias,
            thinRelayed: [],
            bestLive: null,
            bestLiveByClass: {},
            // Fenêtre d'égalité des largeurs pour liveBetter : phase 2 vit
            // à corridor = phase1 + slack. Défaut moteur : 1 mm.
            tieWindow: Math.max(
                1e-4,
                Number(payload?.engineConfig?.phase2_slack_mm ?? 1.0) || 1.0,
            ),
            bestAt: 0,
            lastLiveAt: 0,
            liveGapMs: 0,
            patienceMs: Math.max(2000, (Number(payload?.engineConfig?.plateau_patience_sec) || 3) * 1000),
            champTimer: null,
            // R-4 (audit 2026-08-31 §R-3) : merge adressé à un worker mort
            // (postMessage sur worker terminé = silencieusement droppé) →
            // pool.settle jamais appelé → promesse jamais résolue → slot de
            // calcul occupé à vie. Cible vivante + timeout de merge.
            mergeTimer: null,
            mergeTarget: null,
            mergeAttempts: 0,
            // Tôle illimitée : voir `lostPieces`.
            heldBack: null,
            mergeAll: false,
            // Vérifier aussi aux retours du worker : au réveil de l'onglet
            // les messages peuvent devancer la minuterie. Un plan retenu
            // passe encore par tous les contrôles de finition de la commande.
            stopped() {
                if (!pool.settled && deadline?.searchMs() === 0) pool.expire()
                return pool.settled
            },
            expire() {
                if (pool.settled || finishSaved(pool)) return
                const kept = bestWalkDelivery(pool, payload, masterSeed, 'merge_unavailable')
                pool.settle(kept
                    ? { ok: true, result: kept, memory: poolMemory(pool) }
                    : { ok: false, error: 'pool_failed', memory: poolMemory(pool) })
            },
            settle(outcome) {
                if (pool.settled) return
                // A failed worker/merge must not discard a recoverable
                // snapshot. Cancellation always wins, even after a plan.
                if (!outcome.ok && outcome.error !== 'cancelled' && finishSaved(pool)) return
                // A merged plan can still fail on the original DXF. Keep
                // independent, complete runs local until export succeeds.
                // Do not mix in subproblems or change unlimited-stock priorities.
                if (keepFallbacks && outcome.ok && !pool.isSpp && !payload.maxFill
                    && !payload.maxFillRun && !payload.stockPriority) {
                    outcome.fallbacks = completedRuns(pool)
                        .filter(alt => completeAlternative(pool, alt))
                        .sort((a, b) => compareKeys(altKey(a), altKey(b)))
                }
                pool.settled = true
                clearTimeout(pool.deadlineTimer)
                if (pool.champTimer) {
                    clearTimeout(pool.champTimer)
                    pool.champTimer = null
                }
                if (pool.mergeTimer) {
                    clearTimeout(pool.mergeTimer)
                    pool.mergeTimer = null
                }
                for (const slot of pool.slots) releaseWorker(slot)
                pools.delete(jobSlug)
                resolve(outcome)
            },
        }
        pools.set(jobSlug, pool)
        if (deadline) pool.deadlineTimer = setTimeout(pool.expire, Math.ceil(deadline.searchMs()))

        for (let w = 0; w < n; w++) {
            pool.slots.push({ w, worker: null, outcome: null, mergeId: null, evals: 0, evalsBanked: 0 })
        }
        pumpQueue(jobSlug, pool, payload, masterSeed)
        // Tous les spawns ont pu échouer synchronement.
        checkAllSettled(jobSlug, pool, payload)
    })
    return payload.fixedCircles && !payload.maxFill && !payload.maxFillRun
        ? result.then(outcome => completeFixedDisks(jobSlug, payload, outcome, demand, deadline))
        : result
}

function pumpQueue(jobSlug, pool, payload, masterSeed) {
    if (pool.stopped()) return
    const n = pool.waveEnd
    const running = pool.slots.filter((s) => s.worker && !s.outcome).length
    let room = pool.conc - running
    while (room > 0 && pool.nextWalk < n && !pool.stopped()) {
        const w = pool.nextWalk++
        startWalk(jobSlug, pool, payload, masterSeed, w)
        // A synchronous construction failure produced no worker and
        // therefore no future message to restart the queue.
        if (!pool.slots[w].outcome) room -= 1
    }
}

// Échéance absolue par recherche démarrée. Laisser le budget entier au
// moteur, puis une marge pour le chargement, la géométrie et la copie.
// Les compteurs et les aperçus ne repoussent jamais cette échéance.
function walkTimeoutMs(config, demand) {
    const seconds = Number(config.time_budget_sec)
    const budget = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000
    // À 600 s par recherche, huit passages en série et une reprise
    // totalisent au plus 108 min de délais, sous les 120 min côté serveur.
    const margin = Math.min(120_000, 90_000 + 50 * Math.max(0, demand || 0))
    return Math.min(2_147_483_647, budget + margin)
}

function releaseWorker(slot) {
    clearTimeout(slot.walkTimer)
    slot.walkTimer = null
    const worker = slot.worker
    if (!worker) return
    slot.worker = null
    slot.dead = true
    worker.removeEventListener?.('messageerror', worker.onerror)
    worker.onmessage = worker.onerror = null
    try {
        worker.terminate()
    } catch {
        // Déjà arrêté.
    }
}

function sendToWorker(worker, message) {
    try {
        worker.postMessage(message)
        return true
    } catch {
        return false
    }
}

function startWalk(jobSlug, pool, payload, masterSeed, w) {
    const slot = pool.slots[w]
    const n = pool.slots.length
    try {
        prepareOfflineReport()
        slot.worker = new Worker('/workers/engine.worker.js', { type: 'module' })
    } catch (err) {
        slot.outcome = { ok: false, error: String(err?.message || err) }
        return
    }
    const worker = slot.worker
    slot.dead = false
    // Un événement déjà en file peut arriver après la réutilisation du slot.
    const current = () => slot.worker === worker && !pool.stopped()
    worker.onmessage = (event) => {
        if (!current()) return
        slot.received = true
        onWorkerMessage(jobSlug, pool, slot, event, payload, masterSeed)
    }
    worker.onerror = (event) => {
        if (!current()) return
        const error = event?.type === 'messageerror' ? 'pool_failed' : event?.message || 'worker error'
        failSlot(jobSlug, pool, slot, payload, error, masterSeed)
    }
    // Certains navigateurs émettent cet événement sans exposer onmessageerror.
    worker.addEventListener?.('messageerror', worker.onerror)
    const engineConfig = workerEngineConfig(payload, w, pool.isSpp)
    slot.walkTimer = setTimeout(() => {
        if (!current() || slot.outcome) return
        if (!pool.retriedWalk) {
            pool.retriedWalk = slot
            releaseWorker(slot)
            slot.evalsBanked += slot.evals
            slot.evals = 0
            startWalk(jobSlug, pool, payload, masterSeed, w)
            if (!slot.outcome) return
        } else if (payload.openStripTrial && w === 0 && pool.retriedWalk === slot && !slot.received
            && !pool.slots.some(s => s !== slot && (s.worker || s.outcome?.ok))) {
            // Piste facultative entièrement muette, même après reprise.
            // Garder le temps restant pour le calcul principal.
            return pool.settle({ ok: false, error: 'pool_failed', memory: poolMemory(pool) })
        }
        failSlot(jobSlug, pool, slot, payload, 'pool_failed', masterSeed)
    }, walkTimeoutMs(engineConfig, pool.demand))
    const sent = sendToWorker(worker, {
        jobSlug,
        // Tôle concave : enveloppe + poches (sheetHull.js), sinon payload.instance lui-même.
        // Tôle illimitée : un walk sur deux (par tranches d'un walk par sens)
        // reçoit la seconde recette de coût du stock (`walkInstance`).
        instance: walkInstance(engineSendOf(payload).instance, payload, w,
            dirBiases(payload?.engineConfig?.biases).length),
        engineConfig,
        seed: n === 1 ? masterSeed : deriveSeed(masterSeed, w).toString(),
        live: Boolean(pool.onLive),
        worker: w,
    })
    if (!sent) {
        // L'appelant fait avancer la file en cas d'échec synchrone.
        releaseWorker(slot)
        slot.outcome = { ok: false, error: 'pool_failed' }
    }
}

/**
 * Termine tous les workers du job et settle { ok:false, error:'cancelled' }.
 * Appelé APRÈS POST /api/results/:slug/cancel (le serveur finalise et
 * refunde) — l'appelant ne doit JAMAIS poster local-fail sur 'cancelled'.
 * Le matching est PAR PRÉFIXE (`${jobSlug}` ou `${jobSlug}-…`) : les pools
 * de zones du pass structurel vivent sous des slugs dérivés
 * (`${jobSlug}-zone1`…) et doivent mourir avec le job — sans ça, un cancel
 * en pleine phase grille laissait les sous-solves tourner (constat user
 * 2026-08-28 : « impossible d'annuler »).
 * La marque du job reste ensuite (`isPoolCancelled`) : un sous-calcul lancé plus
 * tard sous ce job rend `cancelled` sans démarrer.
 * @returns {boolean} true si au moins un pool en vol a été annulé.
 */
export function cancelPool(jobSlug) {
    cancelledJobs.add(String(jobSlug))
    let cancelled = false
    for (const [slug, pool] of pools) {
        if (pool.settled) continue
        if (slug === jobSlug || slug.startsWith(`${jobSlug}-`)) {
            pool.settle({ ok: false, error: 'cancelled' })
            cancelled = true
        }
    }
    return cancelled
}

// SPP live snapshots can be delivered through the usual finalization path
// (as in the idle lock), except at zero clearance. In BPP only a finished
// walk is usable: live items may still be moving between sheets.
function completeOrder(pool, items) {
    if (!pool.demand || items.length !== pool.demand) return false
    const remaining = new Map(pool.requested)
    for (const item of items) {
        const id = Array.isArray(item) ? item[0] : item?.item_id
        const n = remaining.get(id)
        if (!(n > 0)) return false
        remaining.set(id, n - 1)
    }
    return true
}

function completeAlternative(pool, alt) {
    const sol = alt?.solution
    const layouts = sol?.layouts ?? [sol?.layout]
    return alt?.feasible !== false && !(alt?.cost_detail?.unplaced > 0)
        && Array.isArray(layouts) && placedInAlt(alt) === pool.demand
        && completeOrder(pool, layouts.flatMap(l => l?.placed_items || []))
}

function checkpoint(pool, payload, slot, alt, live = false) {
    if (!pool.checkpoints) return
    if (live) {
        if (!pool.isSpp || pool.zeroClearance || !alt.feasible || !Array.isArray(alt.items)
            || !completeOrder(pool, alt.items)
            || alt.items.some(it => !Array.isArray(it) || it.length !== 4 || !it.every(Number.isFinite))) return
    } else if (!completeAlternative(pool, alt)) return
    if (pool.isSpp && !(liveStrip(alt) <= payload.engineConfig.max_strip_width
        && liveHeight(alt) <= payload.instance.strip_height)) return

    // Keep distinct directions. A bottom-first height must never displace
    // a left-first width. Prefer exact engine poses on a tie.
    const bias = alt.bias || 'left'
    if (!DIR_BIAS_ORDER.includes(bias)) return
    const previous = pool.checkpoints.get(bias)
    const score = runScorer(payload)
    const rank = score?.(alt)
    const key = altKey(alt, Boolean(score))
    if (pool.isSpp && bias === 'balanced') {
        const top = payload.instance.strip_height - liveHeight(alt)
        const right = payload.engineConfig.max_strip_width - liveStrip(alt)
        key.unshift(Math.round(Math.abs(top - right) * 1e4))
    }
    if (previous) {
        const diff = (score ? compareStockScores(rank, previous.rank) : 0) || compareKeys(key, previous.key)
        if (diff > 0 || (diff === 0 && (live || !previous.live))) return
    }
    const first = !pool.checkpoints.size
    const candidate = live ? snapshotLive(alt) : alt
    pool.checkpoints.set(bias, { candidate, live, key, rank, w: slot.w })
    if (first) pool.onLive({ type: 'progress', stage: 'can-finish' })
}

function finishSaved(pool) {
    if (!pool?.checkpoints?.size || pool.settled) return false
    const alternatives = DIR_BIAS_ORDER.filter(bias => pool.checkpoints.has(bias))
        .slice(0, pool.limit).map((bias, rank) => {
            const { candidate, live, w } = pool.checkpoints.get(bias)
            const walkSeed = pool.slots.length === 1 ? BigInt(pool.masterSeed) : deriveSeed(pool.masterSeed, w)
            const seed = deriveSeed(walkSeed, 0).toString()
            if (!live) return { ...candidate, rank, seed }
            const { items, ...metrics } = candidate
            return { ...metrics, rank, bias, seed, solution: liveToSolution(candidate) }
        })
    if (!alternatives.length) return false
    pool.settle({
        ok: true, memory: poolMemory(pool),
        result: withThinItems(pool, { problem: pool.isSpp ? 'spp' : 'bpp', alternatives }),
    })
    return true
}

/** Voluntary finish, distinct from cancellation. Never matches a subpool by prefix. */
export function finishPool(jobSlug) {
    return !isPoolCancelled(jobSlug) && finishSaved(pools.get(jobSlug))
}

// ---------------------------------------------------------------------------
// Internes.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Lot A — livraison du MEILLEUR WALK quand la fusion échoue.
//
// La fusion (`merge_alternatives`) finit la tôle partielle et peut paniquer
// (panic = "abort" : trap `unreachable`, le worker répond ok:false, ou meurt).
// Les walks, eux, ont réussi : jeter ce calcul pour un échec est le pire
// choix. On garde donc le meilleur walk COMPLET (qui pose toute la demande),
// comme le fait déjà le mode mono-walk — la même sortie moteur, finalisée par
// `finalizeLocal` et son filet physique comme n'importe quel résultat.
//
// Ce n'est PAS un second classement : seul le walk gagnant est repris, tel
// qu'exporté par le moteur. Aucun walk complet (ex. refus « pièce à la cote
// exacte », zéro pièce posée) → null : l'échec de la fusion reste l'échec.
// ---------------------------------------------------------------------------

/** Nombre de pièces posées d'une alternative exportée (SPP ou BPP). */
function placedInAlt(alt) {
    const sol = alt?.solution
    if (Array.isArray(sol?.layouts)) {
        return sol.layouts.reduce((n, l) => n + (l?.placed_items?.length || 0), 0)
    }
    return sol?.layout?.placed_items?.length || 0
}

/** Clé de comparaison d'une alternative (plus petit = meilleur). `ranked` (tôle
 * illimitée) : le choix du stock est déjà passé (`compareStockScores`), ni les
 * pièces non posées ni le coût des tôles ne départagent plus. */
function altKey(alt, ranked = false) {
    const d = alt?.cost_detail
    if (d && typeof d === 'object') {
        return [
            ...(ranked ? [] : [Number(d.unplaced) || 0, Number(d.bin_cost) || 0]),
            -(Number(d.remnant) || 0),
            -(Number(d.falkenauer) || 0),
        ]
    }
    const width = Number(alt?.strip_width ?? alt?.solution?.strip_width)
    const height = Number(alt?.used_height ?? alt?.solution?.used_height)
    return [
        Number.isFinite(width) ? width : Infinity,
        Number.isFinite(height) ? height : Infinity,
        Number(alt?.cost) || 0,
    ]
}

function compareKeys(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const d = (a[i] ?? 0) - (b[i] ?? 0)
        if (d !== 0) return d
    }
    return 0
}

/**
 * Résultat du meilleur walk complet, ou null. Les seeds 63 bits sont
 * réécrites en STRING depuis la dérivation BigInt exacte (piège 16b :
 * `JSON.parse` du worker les a manglées au-delà de 2^53), comme le fait la
 * fusion. `degraded` porte la raison jusqu'à la comptabilité (local-quota) ;
 * `message` (texte brut de la fusion) ne va QUE dans la console du
 * navigateur : il peut citer une pièce, il ne quitte pas l'appareil.
 */
function bestWalkDelivery(pool, payload, masterSeed, reason, message) {
    let best = null
    // Tôle illimitée : le même choix qu'avant la fusion, puis la chute restante.
    const score = runScorer(payload)
    for (const slot of pool.slots) {
        if (!slot.outcome?.ok) continue
        const alts = slot.outcome.result?.alternatives
        if (!Array.isArray(alts)) continue
        const complete = alts.filter(a => completeAlternative(pool, a))
        if (!complete.length) continue
        const rank = score?.(complete[0])
        const key = altKey(complete[0], Boolean(score))
        if (!best || ((score ? compareStockScores(rank, best.rank) : 0) || compareKeys(key, best.key)) < 0) {
            best = { slot, complete, key, rank }
        }
    }
    if (!best) return null
    const walkSeed = pool.slots.length === 1
        ? BigInt(masterSeed)
        : deriveSeed(masterSeed, best.slot.w)
    const runSeed = deriveSeed(walkSeed, 0).toString()
    const alternatives = best.complete.map((alt, rank) => ({ ...alt, rank, seed: runSeed }))
    console.warn(`[local] fusion dégradée (${reason}) : meilleur walk ${best.slot.w} livré sans fusion ni finition${message ? ` — ${message}` : ''}`)
    return withThinItems(pool, {
        ...best.slot.outcome.result,
        problem: best.slot.outcome.result?.problem ?? payload?.problem,
        alternatives,
        degraded: { reason, walk: best.slot.w },
    })
}

/**
 * Items dont le gonflement d'import a pris le repli, tels que les walks
 * ABOUTIS les ont nommés (`thin_items`, lot E2). Tous les walks importent la
 * même instance au même espacement : leurs listes sont égales ; l'union
 * triée ne sert qu'à tenir si un walk a échoué ou rend une liste partielle.
 */
function walkThinItems(pool) {
    const seen = new Set()
    const add = (list) => {
        if (!Array.isArray(list)) return
        for (const id of list) {
            const n = Number(id)
            if (Number.isInteger(n) && n >= 0) seen.add(n)
        }
    }
    // Ids relayés par l'événement d'import (engine.worker.js) : présents dès
    // le début du solve, donc aussi quand aucun walk n'a rendu son résultat
    // (settle idle du champion).
    add(pool.thinRelayed)
    for (const slot of pool.slots) {
        if (!slot.outcome?.ok) continue
        add(slot.outcome.result?.thin_items)
    }
    return [...seen].sort((a, b) => a - b)
}

/** Résultat réglé + union des items à traits fins (relayés et walks). */
function withThinItems(pool, result) {
    const thinItems = walkThinItems(pool)
    return thinItems.length ? { ...result, thin_items: thinItems } : result
}

function onWorkerMessage(jobSlug, pool, slot, event, payload, masterSeed) {
    if (pool.settled) return
    const data = event.data || {}
    if (slot.outcome && !(data.id && data.id === slot.mergeId)) return
    // Événement d'import `thin_items` relayé par engine.worker.js : on garde
    // les ids (jamais un règlement de solve).
    if (Array.isArray(data.thin)) {
        pool.thinRelayed.push(...data.thin)
        return
    }
    // Frame live intermédiaire : re-taguée avec l'index du worker PHYSIQUE
    // (le moteur interne mono-walk émet toujours worker:0) — le champion
    // lock de LiveNestingView gère N workers comme le flux SSE serveur.
    if (data.live) {
        const now = Date.now()
        if (pool.lastLiveAt) pool.liveGapMs = now - pool.lastLiveAt
        pool.lastLiveAt = now
        noteChampion(pool, data.live)
        checkpoint(pool, payload, slot, data.live, true)
        pool.onLive?.({ ...data.live, worker: slot.w, sheets: pool.sheets, isSpp: pool.isSpp })
        return
    }
    // Compteur live de combinaisons (SPP 'evals', BPP 'heartbeat.iterations'
    // — normalisé en amont par engine.worker.js). Le compteur d'une
    // instance wasm repart à zéro à chaque nouvelle phase du solve : on
    // banque le dernier total dès qu'un walk recule (miroir du pipeline
    // Python, piège #10), puis on somme tous les walks du pool.
    if (data.evals) {
        const n = Number(data.evals.n) || 0
        if (n < slot.evals) slot.evalsBanked += slot.evals
        slot.evals = n
        const total = pool.slots.reduce((acc, s) => acc + s.evals + s.evalsBanked, 0)
        pool.onLive?.({ type: 'evals', evals: total, walks: pool.conc })
        return
    }
    // Réponse à l'op 'merge' (opération adressée par id, protocole worker).
    if (data.id && data.id === slot.mergeId) {
        if (!data.ok) {
            // Lot A : la fusion a échoué (panique de la finition, bundle
            // périmé…) alors que des walks ont ABOUTI. Le travail n'est pas
            // perdu : on livre le meilleur walk complet, sans fusion ni
            // finition (comme le mode mono-walk). Aucun walk complet →
            // l'échec reste un échec, avec le message de la fusion.
            const kept = bestWalkDelivery(pool, payload, masterSeed, 'merge_failed', data.error)
            if (kept) {
                pool.settle({ ok: true, result: kept, memory: poolMemory(pool) })
                return
            }
            // Échec propre côté appelant — notamment
            // 'merge_alternatives_unavailable' si le bundle wasm publié est
            // antérieur à J-093. Le quota est refundé par l'appelant.
            pool.settle({ ok: false, error: data.error || 'merge_failed', memory: poolMemory(pool) })
            return
        }
        let merged
        try {
            merged = JSON.parse(data.result)
            if (!Array.isArray(merged?.alternatives)) throw new Error('merge_parse')
            // J-093 : JSON.parse mangle les seeds 63 bits (> 2^53) — on les
            // réécrit depuis la string brute du merge (ordre des
            // alternatives ; seeds émises en nombre ou en string selon le
            // chemin moteur — les deux formes sont reprises).
            const rawSeeds = [...data.result.matchAll(/"seed"\s*:\s*"?(\d+)"?/g)].map((m) => m[1])
            if (Array.isArray(merged?.alternatives)) {
                merged.alternatives.forEach((alt, i) => {
                    if (rawSeeds[i] != null) alt.seed = rawSeeds[i]
                })
            }
        } catch {
            const kept = bestWalkDelivery(pool, payload, masterSeed, 'merge_failed', 'merge_parse')
            if (kept) {
                pool.settle({ ok: true, result: kept, memory: poolMemory(pool) })
                return
            }
            pool.settle({ ok: false, error: 'merge_parse', memory: poolMemory(pool) })
            return
        }
        const alternatives = merged.alternatives
        // Tôle illimitée : la fusion n'avait que les runs retenus. Si sa garde
        // d'embouchure leur a retiré des pièces alors qu'une recherche du même
        // sens était complète, elle est refaite avec toutes les recherches (une
        // fois ; la tentative ne compte pas parmi celles d'un worker perdu).
        if (lostPieces(pool, alternatives)) {
            pool.mergeAll = true
            pool.mergeTarget = null
            pool.mergeAttempts -= 1
            postMerge(jobSlug, pool, payload)
            return
        }
        if (pool.checkpoints?.size && !alternatives.some(alt => completeAlternative(pool, alt))
            && finishSaved(pool)) return
        const preferred = preferChampion(pool, alternatives)
        // La fusion ne voit pas l'import : `merge.rs` rend `thin_items` vide
        // (« rempli par l'appelant »). L'appelant, ici, c'est le pool — sans
        // cette reprise l'avertissement des pièces à traits fins ne sortait
        // jamais d'un calcul à plusieurs walks.
        const thinItems = walkThinItems(pool)
        pool.settle({
            ok: true,
            result: {
                ...merged,
                ...(thinItems.length ? { thin_items: thinItems } : {}),
                problem: merged.problem ?? payload?.problem ?? slot.outcome?.result?.problem,
                alternatives: preferred,
            },
            memory: poolMemory(pool),
        })
        return
    }
    // Réponse à une op adressée que ce slot n'attend plus (merge reposté
    // ailleurs après perte de la cible — R-4) : JAMAIS un règlement de
    // solve, ne doit pas écraser slot.outcome.
    if (data.id) return
    // Règlement du solve de ce walk : { ok, result|error, memory }.
    clearTimeout(slot.walkTimer)
    slot.walkTimer = null
    slot.outcome = data
    if (data.ok && Array.isArray(data.result?.alternatives)) {
        for (const alt of data.result.alternatives) checkpoint(pool, payload, slot, alt)
    }
    // postMessage already copied the complete result out of WASM. Keep
    // only a merge worker and a replacement, not every finished engine
    // across all waves. The open strip trial never sends a merge.
    const standby = pool.slots.filter(s => s !== slot && s.outcome?.ok && !s.dead && s.worker)
    if (!data.ok || payload.openStripTrial || standby.length >= MERGE_MAX_ATTEMPTS) {
        releaseWorker(slot)
    }
    pumpQueue(jobSlug, pool, payload, masterSeed ?? String(payload?.engineConfig?.prng_seed ?? '0'))
    checkAllSettled(jobSlug, pool, payload)
}

/** Une option fusionnée n'a pas toutes les pièces, alors que la fusion n'avait
 * reçu qu'une partie des runs et qu'une recherche du même sens était complète.
 * Jamais vrai sans tôle illimitée (la fusion reçoit tout). */
function lostPieces(pool, alternatives) {
    const complete = pool.heldBack
    return Boolean(complete) && alternatives.some((alt) => complete.has(alt.bias)
        && (Number(alt.cost_detail?.unplaced) > 0 || placedInAlt(alt) < pool.demand))
}

function failSlot(jobSlug, pool, slot, payload, message, masterSeed) {
    if (pool.settled) return
    if (!slot.outcome) slot.outcome = { ok: false, error: String(message || 'worker error') }
    // R-4 : ce worker est MORT (terminate ci-dessous) — il ne peut plus
    // recevoir l'op merge, ni répondre à celle déjà postée.
    releaseWorker(slot)
    pumpQueue(jobSlug, pool, payload, masterSeed ?? String(payload?.engineConfig?.prng_seed ?? '0'))
    checkAllSettled(jobSlug, pool, payload)
}

async function checkStripWave(jobSlug, pool, payload) {
    pool.checkingWave = true
    let complete = false
    try {
        complete = await pool.verifyStripWave(completedRuns(pool))
    } catch {
        // A failed contour check is never a reason to drop the remaining seeds.
    }
    if (pool.stopped()) return
    pool.checkingWave = false
    if (complete) {
        postMerge(jobSlug, pool, payload)
        return
    }
    pool.waveEnd = pool.slots.length
    pumpQueue(jobSlug, pool, payload, pool.masterSeed)
    checkAllSettled(jobSlug, pool, payload)
}

function checkAllSettled(jobSlug, pool, payload) {
    if (pool.stopped() || pool.checkingWave) return
    if (pool.slots.some((s) => s.w < pool.waveEnd && !s.outcome)) return
    const n = pool.slots.length
    if (pool.waveEnd < n) return checkStripWave(jobSlug, pool, payload)

    // Mono-walk : résultat direct, jamais de merge (chemin historique).
    if (n === 1) {
        const out = pool.slots[0].outcome
        if (out.ok && pool.checkpoints?.size
            && !out.result?.alternatives?.some(alt => completeAlternative(pool, alt))
            && finishSaved(pool)) return
        pool.settle(out.ok
            ? { ok: true, result: withThinItems(pool, out.result), memory: out.memory }
            : { ok: false, error: out.error || 'engine error', memory: out.memory })
        return
    }

    const survivors = pool.slots.filter((s) => s.outcome.ok)
    if (!survivors.length) {
        // Tous les walks ont échoué : memory_cap l'emporte (le refund côté
        // appelant se keyedessus), sinon premier message d'erreur.
        const anyCap = pool.slots.some((s) => s.outcome.error === 'memory_cap')
        const first = pool.slots.find((s) => s.outcome.error)?.outcome.error
        pool.settle({ ok: false, error: anyCap ? 'memory_cap' : String(first || 'pool_failed'), memory: poolMemory(pool) })
        return
    }

    // Échec partiel : le walk perdu ne vide pas le job — le merge porte sur
    // les survivants. runs = concaténation des alternatives par index de
    // worker (ordre stable), chaque alternative porte déjà seed / bias /
    // evaluations|iterations / solution (export moteur).
    postMerge(jobSlug, pool, payload)
}

// R-4 (audit 2026-08-31 §R-3) : le merge doit être posté à un worker
// VIVANT, sous peine d'impasse — postMessage sur un worker terminé est
// silencieusement droppé (checkAllSettled re-postait au même survivor[0]
// mort, pool.settle jamais appelé, promesse jamais résolue, slot de calcul
// occupé à vie). Un timeout de merge réessaie une fois sur un autre
// survivant puis livre le premier run survivant tel quel (dégradé, borné).
// §8.3.3 : le merge FINIT désormais la tôle partielle de chaque alternative
// retenue (jusqu'à 16 s chacune, mesuré) — un timeout fixe de 30 s coupait
// la fusion en plein travail et livrait un résultat dégradé.
const MERGE_BASE_TIMEOUT_MS = 30_000
const MERGE_PER_ALT_MS = 16_000
export function mergeTimeoutMs(nAlternatives) {
    const n = Math.max(1, Math.trunc(Number(nAlternatives) || 1))
    return MERGE_BASE_TIMEOUT_MS + n * MERGE_PER_ALT_MS
}
const MERGE_MAX_ATTEMPTS = 2

function completedRuns(pool) {
    const runs = []
    for (const slot of pool.slots) {
        if (!slot.outcome?.ok) continue
        // Restore the exact 63-bit seed lost in the worker's JSON.parse.
        const walkSeed = pool.slots.length === 1 ? BigInt(pool.masterSeed) : deriveSeed(pool.masterSeed, slot.w)
        const runSeed = deriveSeed(walkSeed, 0).toString()
        for (const alt of slot.outcome.result?.alternatives || []) {
            runs.push({ ...alt, seed: runSeed })
        }
    }
    return runs
}

function postMerge(jobSlug, pool, payload) {
    if (pool.stopped()) return
    // Merge déjà en vol sur un worker vivant : ne pas re-poster (le timeout
    // ci-dessous couvre la perte de la cible).
    if (pool.mergeTarget && !pool.mergeTarget.dead) return
    const survivors = pool.slots.filter((s) => s.outcome?.ok)
    const alive = survivors.filter((s) => !s.dead && s.worker)
    if ((!alive.length && !payload.openStripTrial) || pool.mergeAttempts >= MERGE_MAX_ATTEMPTS) {
        // Plus personne (ou plus de tentatives) pour merger : on livre le
        // MEILLEUR walk complet (lot A ; sinon le premier survivant) — une
        // alternative au lieu de la fusion, dégradé mais le job TERMINE (le
        // quota n'est pas brûlé pour rien).
        const masterForDegrade = String(payload?.engineConfig?.prng_seed ?? '0')
        const kept = bestWalkDelivery(pool, payload, masterForDegrade, 'merge_unavailable')
        if (kept) {
            pool.settle({ ok: true, result: kept, memory: poolMemory(pool) })
            return
        }
        // Aucun walk complet : jamais livré en succès (même règle que la
        // fusion en échec). Échec propre, quota remboursé par l'appelant.
        console.warn('[local] fusion indisponible (merge_unavailable) et aucun walk complet : échec du job')
        pool.settle({ ok: false, error: 'merge_failed', memory: poolMemory(pool) })
        return
    }
    const runs = completedRuns(pool)
    // The transposed strip's nominal width can include numerical padding
    // beyond the stock. For the open-strip trial keep the full precision
    // poses per walk. The caller checks the actual contours against the
    // stock and retains one complete solution per direction.
    if (payload.openStripTrial) {
        pool.settle({
            ok: true, memory: poolMemory(pool),
            result: withThinItems(pool, { problem: 'spp', alternatives: runs }),
        })
        return
    }
    // Tôle illimitée : de chaque sens, les runs qui se servent le mieux du stock
    // (`preferStockRuns`). Sans elle : la liste elle-même.
    const chosen = pool.mergeAll ? mergeRuns(runs, payload) : preferStockRuns(runs, payload)
    // Runs écartés : les sens dont une recherche posait toutes les pièces.
    pool.heldBack = chosen.length < runs.length
        ? new Set(runs.filter((r) => r.cost_detail && !(Number(r.cost_detail.unplaced) > 0)).map((r) => r.bias))
        : null
    const target = alive[0]
    pool.mergeAttempts += 1
    // Une seule cible à la fois : les réponses tardives d'une cible perdue
    // sont ignorées (mergeId vidé + garde `if (data.id) return`).
    for (const s of pool.slots) if (s !== target) s.mergeId = null
    pool.mergeTarget = target
    const mergeId = `merge:${jobSlug}`
    target.mergeId = mergeId
    // §8.3.3 : la fusion finit la dernière tôle — la vue doit dire ce qui se
    // passe, sinon l'écran se fige sur le dernier layout pendant ~16 s.
    pool.onLive?.({ type: 'progress', stage: 'bpp-finish' })
    const sent = sendToWorker(target.worker, {
        id: mergeId,
        jobSlug,
        op: 'merge',
        merge: {
            problem: payload?.problem ?? target.outcome.result?.problem,
            instance: engineSendOf(payload).instance,
            // J-093 : prng_seed arrive en STRING (63 bits, piège #16) mais le
            // parse EngineConfig du merge exige un u64 — et le passer en
            // number le mangle. Le merge ne cherche pas (la seed ne sert
            // qu'aux walks, déjà joués) : placeholder 0 documenté.
            engineConfig: {
                ...payload?.engineConfig,
                prng_seed: 0,
                // Tôle importée : la finition de la tôle partielle repackerait
                // dans le rectangle englobant (hors contour, dans les zones
                // interdites). Le builder l'éteint déjà ; on la garde éteinte
                // ici aussi, pour qu'aucun payload venu d'ailleurs ne la
                // rallume à la fusion. Absent pour un job rectangulaire.
                ...(Array.isArray(payload?.shapedSheets) && payload.shapedSheets.length
                    ? { finish_partial_sheet: false }
                    : {}),
                // Tôle concave substituée : même config que les walks.
                ...(engineSendOf(payload).swapped ? { narrow_concavity_cutoff: null } : {}),
            },
            runs: chosen,
            biases: payload?.engineConfig?.biases || [],
            n_alternatives: payload?.engineConfig?.n_alternatives,
        },
    })
    if (!sent) return failSlot(jobSlug, pool, target, payload, 'pool_failed', pool.masterSeed)
    if (pool.mergeTimer) clearTimeout(pool.mergeTimer)
    pool.mergeTimer = setTimeout(() => {
        if (pool.settled) return
        // Cible perdue : retry sur un autre survivant, sinon settle dégradé
        // (postMerge gère les deux via alive/tentatives).
        releaseWorker(target)
        postMerge(jobSlug, pool, payload)
    }, mergeTimeoutMs(payload?.engineConfig?.n_alternatives))
}
