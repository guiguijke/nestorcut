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
 * Usage :
 *   node scripts/qa-maxfill-wasm.mjs --scenario S1 --seed 1 [--dirs left,bottom,balanced]
 *        [--exact] [--concurrency 1] [--out <dossier>]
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
const hook = `
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = ${JSON.stringify(pathToFileURL(ROOT + path.sep).href)}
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
        else if (a.startsWith('--')) out[a.slice(2)] = argv[++i]
    }
    out.concurrency = Math.max(1, Number(out.concurrency) || 1)
    return out
}
const args = parseArgs(process.argv.slice(2))

const SHAPES = {
    A: [[0, 0], [200, 0], [200, 100], [0, 100], [0, 0]],
    B: [[0, 0], [80, 0], [80, 25], [30, 25], [30, 60], [0, 60], [0, 0]],
    C: [[0, 0], [150, 0], [150, 150], [0, 150], [0, 0]],
}
const SCENARIOS = {
    S1: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 } },
    S2: { sheets: [{ width: 1000, height: 1000, count: 2 }], ticked: { A: 1, B: 2 }, fixed: { C: 3 } },
    S3: { sheets: [{ width: 1000, height: 2000, count: 1 }], ticked: { A: 1 }, fixed: { C: 3 } },
}
// Graines de l'essai du 28/11 (maître du calcul ; les sous-calculs en dérivent).
const SEEDS = { 1: '4122680510047324256', 2: '987654321987' }
const scn = SCENARIOS[args.scenario]
if (!scn) throw new Error(`scénario inconnu : ${args.scenario}`)
const directions = String(args.dirs).split(',').map((s) => s.trim()).filter(Boolean)

// --- le moteur derrière le protocole de public/workers/engine.worker.js -------
const engine = await import(pathToFileURL(path.join(ROOT, 'public/engine/nest_wasm.js')).href)
await engine.default({ module_or_path: fs.readFileSync(path.join(ROOT, 'public/engine/nest_wasm_bg.wasm')) })
class FakeWorker {
    postMessage(msg) {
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

const mod = (p) => import(pathToFileURL(path.join(ROOT, p)).href)
const { buildLocalPayload } = await mod('app/composables/localPayloadBuilder.js')
const { runPool } = await mod('app/composables/localPool.js')
const { runMaxFill } = await mod('app/composables/localMaxFill.js')

// --- le payload, par le vrai constructeur --------------------------------------
const files = [
    ...Object.entries(scn.ticked).map(([card, ratio]) => ({ card, count: ratio, ratio })),
    ...Object.entries(scn.fixed).map(([card, count]) => ({ card, count })),
].map(({ card, count, ratio }) => ({
    slug: card.toLowerCase(),
    name: `${card}.dxf`,
    count,
    rotations: [0, 90, 180, 270],
    ...(ratio != null ? { ratio } : {}),
    parts: [{ coordinates: SHAPES[card], holes: [], handles: ['1'] }],
}))
const { payload } = await buildLocalPayload({
    files,
    params: { sheets: scn.sheets, space: 2, maxFill: { exact: args.exact }, directions, alternativesCount: directions.length },
    profile: { timeBudgetSec: 600 },
}, {})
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
        budgetSec: p.engineConfig.time_budget_sec, wallSec: +((performance.now() - t0) / 1000).toFixed(2),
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
    onLive: (e) => { if (e?.stage === 'final') finals += 1; else if (e?.type === 'layout') frames += 1 },
})
const wallSec = +((performance.now() - t0) / 1000).toFixed(2)

// --- sortie : comptes et poses en repère de tôle ----------------------------------
const partsById = new Map(payload.parts.map((p) => [p.id, p]))
const quarter = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const place = (ring, rot, tx, ty) => {
    const q = Math.round(rot / 90)
    const [c, s] = Math.abs(rot - q * 90) < 1e-9 ? quarter[((q % 4) + 4) % 4] : [Math.cos(rot * Math.PI / 180), Math.sin(rot * Math.PI / 180)]
    return ring.map(([x, y]) => [x * c - y * s + tx, x * s + y * c + ty])
}
const alternatives = (outcome.result?.alternatives || []).map((alt) => ({
    bias: alt.bias,
    maxFill: alt.maxFill,
    sheets: alt.solution.layouts.map((l) => {
        const bin = payload.instance.bins[l.container_id]
        return {
            container_id: l.container_id,
            outer: bin.shape.data.outer,
            inner: bin.shape.data.inner || [],
            pieces: l.placed_items.map((pi) => {
                const part = partsById.get(pi.item_id)
                const [tx, ty] = pi.transformation.translation
                const rot = pi.transformation.rotation
                return {
                    id: pi.item_id,
                    card: part.file_slug,
                    ring: place(part.coords, rot, tx, ty),
                    holes: (part.holes || []).map((h) => place(h, rot, tx, ty)),
                }
            }),
        }
    }),
}))
const tag = `maxfill_${args.scenario}_s${args.seed}_${directions.join('-')}${args.exact ? '_exact' : ''}`
fs.mkdirSync(args.out, { recursive: true })
const file = path.join(args.out, `${tag}.json`)
fs.writeFileSync(file, JSON.stringify({
    scenario: args.scenario, seed: args.seed, directions, exact: args.exact, concurrency: args.concurrency,
    space: payload.engineConfig.min_item_separation, nUb: payload.maxFill.nUb,
    ok: outcome.ok, error: outcome.error ?? null, wallSec, liveFrames: frames, finalFrames: finals,
    subRuns, summary: outcome.result?.maxFill ?? null, alternatives,
}, null, 1))
for (const alt of alternatives) {
    console.log(`${alt.bias} : ${alt.maxFill.lots} lots, ${alt.maxFill.fiches.map((f) => `${f.posees} ${f.slug}`).join(', ')}, recharge ${alt.maxFill.topUp?.status}`)
}
console.log(`${outcome.ok ? 'ok' : `échec ${outcome.error}`} en ${wallSec} s -> ${file}`)
