#!/usr/bin/env node
/**
 * QA « remplissage maximum » (lot 3) : l'orchestrateur 3i sur le VRAI pool et le
 * VRAI moteur wasm, sous Node. Harnais manuel, hors CI, gardé pour que le portage
 * jagua-rs 2.0 le rejoue.
 *
 * Chaîne : vrai constructeur (`buildLocalPayload`) -> `runMaxFill`
 * (app/composables/localMaxFill.js) avec le vrai `runPool`
 * (app/composables/localPool.js) -> un faux Worker qui fait tourner
 * public/engine (nest_wasm) derrière le protocole de public/workers/engine.worker.js.
 * Budgets et plateau comme en production (temps, pas d'itérations bornées).
 * Sous Node, le faux Worker répond dans le même fil : les recherches tournent
 * l'une après l'autre (le temps mesuré est celui d'une concurrence 1).
 *
 * Formes de SYNTHÈSE seulement (essai du 28/11) : A rectangle 200 x 100
 * (proportion 1), B en L 80 x 60 (proportion 2), C carré 150 x 150 fixe (3).
 *   S1 : une tôle 1000 x 2000 ; S2 : deux tôles 1000 x 1000 ; S3 : S1 avec A seule cochée.
 * Espacement 2, rotations 0, 90, 180, 270.
 *
 * Autres scénarios (formes de synthèse aussi) :
 *   DISC : tôle importée, disque de 500 mm de diamètre avec une zone interdite (A 1, B 2, C 3 fixe) ;
 *   HOLE : S1 plus un cadre H à trou (2 fixes) et un petit F (4 fixes) que « Imbriquer dans les
 *          trous » loge dans les trous, B tient aussi dans le trou : avec --finalize, la vraie
 *          finalisation (passe des trous comprise) tourne et le banc compte les pièces cochées déplacées ;
 *   EDGE : S1 avec distance au bord 10 mm ; SP0 : S1 à espacement 0 ;
 *   BIG  : tôle 3000 x 3200, A 1, B 2 (environ 1 000 pièces), C 3 fixe.
 *
 * Trous remplis par blocs (formes de synthèse : SQ carré 100 x 100 à trou rond de rayon 35, FAN
 * éventail de 90° de rayon 28, RECT 400 x 300, FRAME cadre 600 x 600 à trou 400 x 400, SQ20 carré de 20) :
 *   OWN      : tôle 1000 x 2000, SQ 1 + FAN 5 cochés (le cas du propriétaire) ;
 *   OWN2     : OWN, proportion 1 pour 2 ; OWN25 : SQ 2 + FAN 5 ;
 *   OWNTU    : SQ 1, FAN 2, RECT 1 cochés, tôle réglée pour que la recharge garde la fiche du carré ;
 *   OWNFIX   : 10 SQ fixes + FAN coché seul ; OWNEDGE : OWN, distance au bord 10 mm ;
 *   OWNDISC  : OWN sur le disque importé de 500 mm (avec zone interdite) ;
 *   OWNROT   : OWN, SQ aux rotations {0, 90} ; OWNROT0 : OWN, FAN à la seule rotation 0 (pas de gabarit) ;
 *   ROUNDSQ  : SQ 1 + petits carrés SQ20 (--fillsize, --ratios) : étude de BLOCK_MIN_FILL sur un trou rond ;
 *   BIGHOLE  : FRAME 1 + SQ20 1 cochés (règle BLOCK_MIN_FILL : gabarit ou trou ouvert).
 *    * Option --min-fill <x> : valeur de BLOCK_MIN_FILL pour CE lancement (le module est lu avec la constante
 * remplacée, rien n'est écrit dans le dépôt). Option --tag <texte> : suffixe du fichier de sortie.
 *    * Option --move FAN=19.799:-2.8284,SQ=500:300 : chaque forme citée (et ses trous) déplacée de (dx ; dy)
 * dans son fichier, le même dessin dans un autre repère (ici l'éventail boîte calée sur l'origine et le carré
 * loin de l'origine) : le gabarit des trous ne doit pas en dépendre.
 *
 * Usage :
 *   node scripts/qa-maxfill-wasm.mjs --scenario S1 --seed 1 [--dirs left,bottom,balanced]
 *        [--exact] [--reverse-cards] [--concurrency 1] [--out <dossier>] [--space mm] [--edge mm] [--cap s]
 *        [--sheet LxH] [--ratios A=1,B=2] [--fillsize S] [--move FAN=dx:dy] [--min-fill x] [--tag t] [--finalize] [--nolive] [--topup-skip-pieces N] [--topup-skip-zero] [--budgets '{"trial":6}']
 * Sortie : <out>/maxfill_<scénario>_s<graine>_<sens>[_exact].json — sous-calculs (étape, N,
 * budget, temps, posées / demandées), lots et comptes par fiche, et pour chaque
 * proposition les pièces posées en repère de tôle (anneaux), pour un contrôle de
 * géométrie indépendant (shapely : écart >= espacement, dans la tôle, hors des trous).
 * Défaut de <out> : $QA_OUT, sinon le dossier temporaire du système.
 */
import { register } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

// Résolution des imports de l'app hors Nuxt : `~~/` -> racine du dépôt, `~/` -> app/,
// imports relatifs sans extension -> `.js`.
const argMinFill = (() => { const i = process.argv.indexOf('--min-fill'); return i >= 0 ? Number(process.argv[i + 1]) : null })()
const hook = `
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = ${JSON.stringify(pathToFileURL(ROOT + path.sep).href)}
const MINFILL = ${JSON.stringify(argMinFill)}
export async function load(url, context, next) {
    const r = await next(url, context)
    if (MINFILL != null && url.endsWith('/app/composables/localBridge.js')) {
        return { ...r, source: String(r.source).replace(/export const BLOCK_MIN_FILL = [0-9.]+/, 'export const BLOCK_MIN_FILL = ' + MINFILL) }
    }
    return r
}
export async function resolve(specifier, context, next) {
    let s = specifier
    if (s.startsWith('~~/')) s = new URL(s.slice(3), ROOT).href
    else if (s.startsWith('~/')) s = new URL('app/' + s.slice(2), ROOT).href
    if ((s.startsWith('.') || s.startsWith('file:')) && !/\\.(m?js|json|wasm)$/i.test(s)) {
        try {
            const base = s.startsWith('file:') ? s : new URL(s, context.parentURL).href
            if (existsSync(fileURLToPath(base + '.js'))) s = base + '.js'
        } catch {}
    }
    return next(s, context)
}`
register(`data:text/javascript,${encodeURIComponent(hook)}`)

function parseArgs(argv) {
    const out = { scenario: 'S1', seed: '1', dirs: 'left', exact: false, concurrency: 1, out: process.env.QA_OUT || path.join(os.tmpdir(), 'qa-maxfill') }
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--exact') out.exact = true
        else if (a === '--reverse-cards') out.reverseCards = true
        else if (a === '--finalize') out.finalize = true
        else if (a === '--nolive') out.nolive = true
        else if (a === '--topup-skip-zero') out['topup-skip-zero'] = true
        else if (a.startsWith('--')) out[a.slice(2)] = argv[++i]
    }
    out.concurrency = Math.max(1, Number(out.concurrency) || 1)
    return out
}
const args = parseArgs(process.argv.slice(2))
args.finalize = args.finalize === true || args.finalize === 'true'

const SHAPES = {
    A: [[0, 0], [200, 0], [200, 100], [0, 100], [0, 0]],
    B: [[0, 0], [80, 0], [80, 25], [30, 25], [30, 60], [0, 60], [0, 0]],
    C: [[0, 0], [150, 0], [150, 150], [0, 150], [0, 0]],
    H: [[0, 0], [300, 0], [300, 300], [0, 300], [0, 0]],
    F: [[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]],
}
const ringCircle = (r, n = 64) => {
    const pts = Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n
        return [+(r * Math.cos(a)).toFixed(4), +(r * Math.sin(a)).toFixed(4)]
    })
    return [...pts, pts[0]]
}
// Carré 100 x 100 centré à trou rond r = 35 ; éventail de 90°, rayon 28, sommet en (0 ; 2,8284) (boîte 39,6 x 28).
SHAPES.SQ = [[-50, -50], [50, -50], [50, 50], [-50, 50], [-50, -50]]
SHAPES.FAN = (() => {
    const pts = [[0, 2.8284]]
    for (let i = 0; i <= 24; i++) {
        const a = Math.PI / 4 + (Math.PI / 2) * (i / 24)
        pts.push([+(28 * Math.cos(a)).toFixed(4), +(2.8284 + 28 * Math.sin(a)).toFixed(4)])
    }
    pts.push([0, 2.8284])
    return pts
})()
SHAPES.RECT = [[0, 0], [400, 0], [400, 300], [0, 300], [0, 0]]
SHAPES.FRAME = [[0, 0], [600, 0], [600, 600], [0, 600], [0, 0]]
SHAPES.SQ20 = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]]
// Trou du cadre H : 120 x 120 (B, 80 x 60, y entre ; F, 50 x 50, aussi).
const HOLES = {
    H: [[[90, 90], [210, 90], [210, 210], [90, 210], [90, 90]]],
    SQ: [ringCircle(35)],
    FRAME: [[[100, 100], [500, 100], [500, 500], [100, 500], [100, 100]]],
}
// Tôle importée : disque de 500 mm de diamètre (72 côtés) et une zone interdite rectangulaire.
const DISC = Array.from({ length: 73 }, (_, i) => {
    const a = (2 * Math.PI * (i % 72)) / 72
    return [+(250 + 250 * Math.cos(a)).toFixed(4), +(250 + 250 * Math.sin(a)).toFixed(4)]
})
const DISC_ZONE = [[300, 280], [420, 280], [420, 360], [300, 360], [300, 280]]
const SCENARIOS = {
    S1: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 } },
    S2: { sheets: [{ width: 1000, height: 1000, count: 2 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 } },
    S3: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1 }, fixed: { C: 3 } },
    DISC: { sheets: [{ width: 500, height: 500, count: 1, shapeId: 'sheet-disc' }], ticked: { A: 1, B: 2 }, fixed: { C: 3 }, disc: true },
    HOLE: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1, B: 2 }, fixed: { C: 3, H: 2, F: 4 } },
    EDGE: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 }, edge: 10 },
    SP0: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 }, space: 0 },
    BIG: { sheets: [{ width: 3000, height: 3200, count: 1 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 } },
    OWN: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { SQ: 1, FAN: 5 }, fixed: {} },
    OWN2: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { SQ: 1, FAN: 2 }, fixed: {} },
    OWN25: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { SQ: 2, FAN: 5 }, fixed: {} },
    OWNTU: { sheets: [{ width: 3000, height: 1000, count: 1 }], ticked: { SQ: 1, FAN: 2, RECT: 1 }, fixed: {} },
    OWNFIX: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { FAN: 1 }, fixed: { SQ: 10 } },
    OWNEDGE: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { SQ: 1, FAN: 5 }, fixed: {}, edge: 10 },
    OWNDISC: { sheets: [{ width: 500, height: 500, count: 1, shapeId: 'sheet-disc' }], ticked: { SQ: 1, FAN: 5 }, fixed: {}, disc: true },
    OWNROT: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { SQ: 1, FAN: 5 }, fixed: {}, rots: { SQ: [0, 90] } },
    OWNROT0: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { SQ: 1, FAN: 5 }, fixed: {}, rots: { FAN: [0] } },
    ROUNDSQ: { sheets: [{ width: 600, height: 1000, count: 1 }], ticked: { SQ: 1, SQ20: 8 }, fixed: {} },
    BIGHOLE: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { FRAME: 1, SQ20: 1 }, fixed: {} },
}
// Graines de l'essai du 28/11 (maître du calcul ; les sous-calculs en dérivent).
const SEEDS = { 1: '4122680510047324256', 2: '987654321987' }
const scn = SCENARIOS[args.scenario]
if (!scn) throw new Error(`scénario inconnu : ${args.scenario}`)
if (args.ratios) {
    // --ratios SQ=1,FAN=5 : remplace les proportions (fiches cochées) ou quantités (fiches fixes) du scénario.
    for (const kv of String(args.ratios).split(',')) {
        const [card, v] = kv.split('=')
        if (card in (scn.ticked || {})) scn.ticked[card] = Number(v)
        else if (card in (scn.fixed || {})) scn.fixed[card] = Number(v)
        else throw new Error(`--ratios : fiche inconnue ${card}`)
    }
}
if (args.sheet) {
    // --sheet LxH : remplace la taille de la tôle rectangulaire du scénario (réglage de banc).
    const [w, h] = String(args.sheet).split('x').map(Number)
    scn.sheets = scn.sheets.map((sh) => ({ ...sh, width: w, height: h }))
}
if (args.fillsize) {
    // --fillsize S : la petite pièce SQ20 devient un carré de S mm (étude de BLOCK_MIN_FILL).
    const f = Number(args.fillsize)
    SHAPES.SQ20 = [[0, 0], [f, 0], [f, f], [0, f], [0, 0]]
}
if (args.move) {
    // --move FAN=dx:dy,SQ=dx:dy : la forme et ses trous déplacés de (dx ; dy), même dessin, autre repère.
    for (const kv of String(args.move).split(',')) {
        const [card, d] = kv.split('=')
        const [dx, dy] = String(d ?? '').split(':').map(Number)
        if (!SHAPES[card] || !Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error(`--move : ${kv}`)
        const mv = (ring) => ring.map(([x, y]) => [x + dx, y + dy])
        SHAPES[card] = mv(SHAPES[card])
        if (HOLES[card]) HOLES[card] = HOLES[card].map(mv)
    }
}
const SPACE = args.space != null ? Number(args.space) : (scn.space ?? 2)
const EDGE = args.edge != null ? Number(args.edge) : (scn.edge ?? null)
const directions = String(args.dirs).split(',').map((s) => s.trim()).filter(Boolean)

// --- le moteur derrière le protocole de public/workers/engine.worker.js -------
const engine = await import(pathToFileURL(path.join(ROOT, 'public/engine/nest_wasm.js')).href)
await engine.default({ module_or_path: fs.readFileSync(path.join(ROOT, 'public/engine/nest_wasm_bg.wasm')) })
let geometry = null
class FakeWorker {
    constructor(url) {
        // Le worker géométrie (trous, finalisation) : le corps de public/workers/geometry.worker.js.
        if (!String(url).includes('geometry.worker')) return
        const src = fs.readFileSync(path.join(ROOT, 'public/workers/geometry.worker.js'), 'utf8')
        const names = /import init, \{([^}]*)\}/.exec(src)[1].split(',').map((n) => n.trim()).filter(Boolean)
        const body = src.replace(/import init, \{[^}]*\} from '[^']*'/, '')
        const self = { postMessage: (data) => queueMicrotask(() => this.onmessage?.({ data })) }
        new Function('self', 'init', ...names, body)(self, async () => {}, ...names.map((n) => geometry[n]))
        this.inner = self
    }

    postMessage(msg) {
        if (this.inner) { this.inner.onmessage({ data: msg }); return }
        const reply = (data) => queueMicrotask(() => this.onmessage?.({ data }))
        if (msg.op === 'merge') {
            try {
                reply({ id: msg.id, jobSlug: msg.jobSlug, ok: true, result: engine.merge_alternatives(JSON.stringify(msg.merge)) })
            } catch (e) {
                reply({ id: msg.id, jobSlug: msg.jobSlug, ok: false, error: String(e?.message || e) })
            }
            return
        }
        try {
            const instance = JSON.stringify(msg.instance)
            const config = JSON.stringify(msg.engineConfig)
            const raw = msg.live
                ? engine.run_nesting_live(instance, config, BigInt(msg.seed), (line) => {
                    try {
                        const evt = JSON.parse(line)
                        if (evt.type === 'layout') reply({ jobSlug: msg.jobSlug, live: evt })
                        else if (evt.type === 'import' && evt.kind === 'thin_items') reply({ jobSlug: msg.jobSlug, thin: Array.isArray(evt.items) ? evt.items : [] })
                        else if (evt.type === 'evals' || evt.type === 'heartbeat') {
                            reply({ jobSlug: msg.jobSlug, evals: { n: evt.evals ?? evt.iterations ?? 0 } })
                        }
                    } catch { /* ligne non JSON */ }
                })
                : engine.run_nesting(instance, config, BigInt(msg.seed))
            reply({ ok: true, jobSlug: msg.jobSlug, result: JSON.parse(raw), memory: { pagesBefore: 0, pagesAfter: 0 } })
        } catch (e) {
            reply({ ok: false, jobSlug: msg.jobSlug, error: String(e?.message || e) })
        }
    }

    terminate() {}
}
globalThis.Worker = FakeWorker
geometry = await import(pathToFileURL(path.join(ROOT, 'public/geometry/nest_geometry.js')).href)
geometry.initSync({ module: new WebAssembly.Module(fs.readFileSync(path.join(ROOT, 'public/geometry/nest_geometry_bg.wasm'))) })

const mod = (p) => import(pathToFileURL(path.join(ROOT, p)).href)
const { buildLocalPayload } = await mod('app/composables/localPayloadBuilder.js')
const { runPool } = await mod('app/composables/localPool.js')
const { runMaxFill, MAX_FILL_BUDGETS } = await mod('app/composables/localMaxFill.js')

// --- le payload, par le vrai constructeur --------------------------------------
const files = [
    ...Object.entries(scn.ticked).map(([card, ratio]) => ({ card, count: ratio, ratio })),
    ...Object.entries(scn.fixed).map(([card, count]) => ({ card, count })),
].map(({ card, count, ratio }) => ({
    slug: card.toLowerCase(),
    name: `${card}.dxf`,
    count,
    rotations: scn.rots?.[card] || [0, 90, 180, 270],
    ...(ratio != null ? { ratio } : {}),
    parts: [{ coordinates: SHAPES[card], holes: HOLES[card] || [], handles: ['1'] }],
}))
if (args.reverseCards) files.reverse()
// Dépendances du constructeur : trous (géométrie wasm) et, pour DISC, l'enregistrement de la tôle importée.
const geo = await mod('app/composables/geometryClient.js')
const { makeSheetRecord } = await mod('app/utils/sheetShape.js')
const bboxOf = (ring) => {
    const xs = ring.map((p) => p[0])
    const ys = ring.map((p) => p[1])
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
const areaOf = (ring) => Math.abs(ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + p[0] * q[1] - q[0] * p[1] }, 0)) / 2
const contour = (ring, depth, parent) => ({ ring, depth, parent, areaMm2: areaOf(ring), bbox: bboxOf(ring) })
const deps = {
    openHoles: (c, h, sp) => geo.geoOpenHoles(c, h, sp),
    pinwheelCapacity: (r, c, sp, a) => geo.geoPinwheelCapacity(r, c, sp, a),
    offsetRing: (r, d, o) => geo.geoOffsetRing(r, d, o),
    getSheetRecord: async (id) => (scn.disc && id === 'sheet-disc'
        ? makeSheetRecord({
            id, projectSlug: 'qa', name: 'Disque', sourceFileName: 'disque.dxf', sourceUnits: 'mm',
            contours: [contour(DISC, 1, null), contour(DISC_ZONE, 2, 0)], outlineIndex: 0, forbidden: [1], addedAt: 1,
        })
        : null),
}
const { payload } = await buildLocalPayload({
    files,
    params: {
        sheets: scn.sheets, space: SPACE, maxFill: { exact: args.exact }, directions, alternativesCount: directions.length,
        ...(EDGE != null ? { edgeDistance: EDGE } : {}),
    },
    profile: { timeBudgetSec: 600 },
}, deps)
payload.engineConfig.prng_seed = SEEDS[args.seed] || String(args.seed)

// --- le calcul ------------------------------------------------------------------
const subRuns = []
const loggedPool = async (slug, p, opts) => {
    const t0 = performance.now()
    const out = await runPool(slug, p, opts)
    const run = p.maxFillRun || {}
    const demand = p.instance.items.reduce((n, it) => n + it.demand, 0)
    const placed = (out.result?.alternatives?.[0]?.solution?.layouts || []).reduce((n, l) => n + l.placed_items.length, 0)
    subRuns.push({
        slug, stage: run.stage, bias: run.bias, n: run.n, walks: opts.walks,
        budgetSec: p.engineConfig.time_budget_sec, plateauSec: p.engineConfig.plateau_patience_sec ?? null, wallSec: +((performance.now() - t0) / 1000).toFixed(2),
        demand, placed, unplaced: out.result?.alternatives?.[0]?.cost_detail?.unplaced ?? null,
        holes: run.stage === 'topUp' ? p.instance.bins.reduce((n, b) => n + (b.shape?.data?.inner?.length || 0), 0) : undefined,
        ok: out.ok, error: out.ok ? null : String(out.error).slice(0, 160),
    })
    console.error(`  ${run.stage}${run.n != null ? ` N=${run.n}` : ''} [${run.bias ?? 'tous'}] ${subRuns.at(-1).wallSec}s ${placed}/${demand}${out.ok ? '' : ` ${subRuns.at(-1).error}`}`)
    return out
}
let frames = 0
let finals = 0
const t0 = performance.now()
const outcome = await runMaxFill('qa-maxfill', payload, {
    runPool: loggedPool,
    walks: 8,
    concurrency: args.concurrency,
    capSec: args.cap != null ? Number(args.cap) : undefined,
    budgets: args.budgets ? { ...MAX_FILL_BUDGETS, ...JSON.parse(args.budgets) } : undefined,
    topUpSkip: args['topup-skip-pieces'] != null || args['topup-skip-zero']
        ? { maxPlacedPieces: args['topup-skip-pieces'] != null ? Number(args['topup-skip-pieces']) : Infinity, zeroSpacing: Boolean(args['topup-skip-zero']) }
        : undefined,
    onLive: args.nolive ? undefined : (e) => { if (e?.stage === 'final') finals += 1; else if (e?.type === 'layout') frames += 1 },
})
const wallSec = +((performance.now() - t0) / 1000).toFixed(2)

// --- sortie : comptes et poses en repère de tôle ----------------------------------
const partsById = new Map(payload.parts.map((p) => [p.id, p]))
const idMap = Array.isArray(payload.meta?.idMap) ? payload.meta.idMap : null
const quarter = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const place = (ring, rot, tx, ty) => {
    const q = Math.round(rot / 90)
    const [c, s] = Math.abs(rot - q * 90) < 1e-9 ? quarter[((q % 4) + 4) % 4] : [Math.cos(rot * Math.PI / 180), Math.sin(rot * Math.PI / 180)]
    return ring.map(([x, y]) => [x * c - y * s + tx, x * s + y * c + ty])
}
// Distance au bord : le moteur travaille sur une tôle décalée de d ; la vraie tôle est au repère (x + d, y + d).
const shift = Number(payload.edgeShift) || 0
const shiftRing = (ring) => (shift ? ring.map(([x, y]) => [x + shift, y + shift]) : ring)
const poseOf = (pi) => {
    const part = partsById.get(idMap ? idMap[pi.item_id] : pi.item_id)
    const [tx, ty] = pi.transformation.translation
    const rot = pi.transformation.rotation
    return {
        id: pi.item_id,
        card: part.file_slug,
        ring: shiftRing(place(part.coords, rot, tx, ty)),
        holes: (part.holes || []).map((h) => shiftRing(place(h, rot, tx, ty))),
    }
}
// Vraie tôle : le contour d'origine à distance au bord, sinon celui du moteur.
const realSheet = (l) => {
    const bin = payload.instance.bins[l.container_id]
    const frame = shift ? payload.sheetFrames?.[l.container_id] : null
    return {
        outer: frame ? (frame.outer || [[0, 0], [frame.width, 0], [frame.width, frame.height], [0, frame.height], [0, 0]]) : bin.shape.data.outer,
        inner: frame ? (frame.inner || []) : (bin.shape.data.inner || []),
    }
}
// Décalage vers la vraie tôle d'un layout : d pour un layout moteur, 0 pour un layout déjà réel
// (la finalisation livre des layouts `edgeReal`).
const realShiftOf = (l) => (shift && !l.edgeReal ? shift : 0)
const tickedSlugs = new Set(payload.maxFill.fiches.map((f) => f.slug))
const alternatives = (outcome.result?.alternatives || []).map((alt) => ({
    bias: alt.bias,
    maxFill: alt.maxFill,
    sheets: alt.solution.layouts.map((l) => ({
        container_id: l.container_id,
        ...realSheet(l),
        pieces: l.placed_items.map(poseOf),
    })),
}))

// --- finalisation réelle (passe des trous comprise) : les pièces cochées ne bougent pas ---------
let finalCheck = null
if (args.finalize && outcome.ok) {
    const { assembleBrowserArtifacts } = await mod('app/composables/finalizeLocal.js')
    const key = (slug, rot, tx, ty) => `${slug}|${Math.round(rot)}|${tx.toFixed(3)}|${ty.toFixed(3)}`
    // Poses comparées sur la vraie tôle : avant (moteur) et après (finalisation, déjà réelle).
    const tickedKeys = (alt, resolved) => alt.solution.layouts.map((l) => l.placed_items
        .map((pi) => {
            const slug = partsById.get(resolved && idMap ? idMap[pi.item_id] : pi.item_id)?.file_slug
            const [tx, ty] = pi.transformation.translation
            const dx = realShiftOf(l)
            return tickedSlugs.has(slug) ? key(slug, pi.transformation.rotation, tx + dx, ty + dx) : null
        })
        .filter(Boolean).sort())
    const before = new Map(outcome.result.alternatives.map((a) => [a.bias, tickedKeys(a, true)]))
    const t1 = performance.now()
    const out = await assembleBrowserArtifacts({ result: structuredClone(outcome.result), payload, sources: {}, jobSlug: 'qa-maxfill', withPositions: false })
    finalCheck = { sec: +((performance.now() - t1) / 1000).toFixed(2), allAlternativesInvalid: out.allAlternativesInvalid, perBias: [] }
    for (const alt of out.result?.alternatives || []) {
        const b = before.get(alt.bias)
        const after = tickedKeys(alt, false)
        let moved = 0
        let missing = 0
        if (b) {
            for (let i = 0; i < Math.max(b.length, after.length); i++) {
                const x = new Set(after[i] || [])
                const y = new Set(b[i] || [])
                moved += [...y].filter((k) => !x.has(k)).length
                missing += (b[i] || []).length - (after[i] || []).length
            }
        }
        finalCheck.perBias.push({ bias: alt.bias, tickedMoved: moved, tickedCountDelta: -missing })
    }
    finalCheck.reports = (out.alternatives || []).map((a) => ({
        bias: a.strategy ?? a.bias, overlapFree: a.report?.overlapFree, insideSheet: a.report?.insideSheet,
        unplaced: a.report?.unplaced, holesFilled: a.report?.verify?.holesFilled, maxFill: a.report?.maxFill ?? null,
    }))
    // Pièces finales (après la passe des trous) pour le contrôle de géométrie indépendant, sur la
    // vraie tôle (distance au bord : la finalisation rend des poses réelles, pas celles du moteur).
    finalCheck.alternatives = (out.result?.alternatives || []).map((alt) => ({
        bias: alt.bias,
        sheets: alt.solution.layouts.map((l) => ({
            ...realSheet(l),
            pieces: l.placed_items.map((pi) => {
                const part = partsById.get(pi.item_id)
                const [x, y] = pi.transformation.translation
                const dx = realShiftOf(l)
                const [tx, ty] = [x + dx, y + dx]
                return {
                    id: pi.item_id, card: part.file_slug,
                    ring: place(part.coords, pi.transformation.rotation, tx, ty),
                    holes: (part.holes || []).map((h) => place(h, pi.transformation.rotation, tx, ty)),
                }
            }),
        })),
    }))
}
const tag = `maxfill_${args.scenario}_s${args.seed}_${directions.join('-')}${args.exact ? '_exact' : ''}${args.reverseCards ? '_reversed' : ''}${args.tag ? `_${args.tag}` : ''}`
fs.mkdirSync(args.out, { recursive: true })
const file = path.join(args.out, `${tag}.json`)
fs.writeFileSync(file, JSON.stringify({
    scenario: args.scenario, seed: args.seed, directions, exact: args.exact, concurrency: args.concurrency,
    cardOrder: files.map((file) => file.slug),
    space: payload.engineConfig.min_item_separation ?? 0, requestedSpace: SPACE, edge: EDGE, edgeShift: shift,
    ticked: scn.ticked, fixed: scn.fixed, move: args.move ?? null, nUb: payload.maxFill.nUb, minFill: argMinFill, instanceItems: payload.instance.items.length,
    blocks: (payload.maxFill.blocks || []).map((b) => ({ host: b.hostItemId, fills: b.fills.map((f) => ({ item: f.itemId, rot: f.rot })) })),
    ok: outcome.ok, error: outcome.error ?? null, wallSec, liveFrames: frames, finalFrames: finals,
    subRuns, summary: outcome.result?.maxFill ?? null, alternatives, finalCheck,
}, null, 1))
for (const alt of alternatives) {
    console.log(`${alt.bias} : ${alt.maxFill.lots} lots, ${alt.maxFill.fiches.map((f) => `${f.posees} ${f.slug}`).join(', ')}, recharge ${alt.maxFill.topUp?.status}`)
}
if (finalCheck) console.log(`finalisation ${finalCheck.sec} s, pièces cochées déplacées : ${JSON.stringify(finalCheck.perBias)}`)
console.log(`${outcome.ok ? 'ok' : `échec ${outcome.error}`} en ${wallSec} s -> ${file}`)
