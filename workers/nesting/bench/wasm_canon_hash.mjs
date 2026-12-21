// Runs the browser-target wasm artifact on a fixture and prints the canonical
// SHA-256 of the alternatives (cross-target determinism lock).
//   node workers/nesting/bench/wasm_canon_hash.mjs [fixture] [--alternatives] [--wasm FILE]
// Fixture par défaut : b_demo. Les autres : e0_volute (SPP, repli du
// gonflement robuste du lot E0), j7a_defaut (chemin par défaut d'un petit job,
// par `merge_alternatives` — lot A) et j7a_limite (job à la limite de la bascule
// J7-a, largeur initiale dans la fenêtre sans conteneur), et t_f / t_d (BPP).
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const root = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

const arg = process.argv.indexOf('--wasm');
const binary = arg < 0
  ? new URL('../../../public/engine/nest_wasm_bg.wasm', root)
  : pathToFileURL(process.argv[arg + 1]);
const { default: init, run_nesting, merge_alternatives } = await import(new URL('nest_wasm.js', binary));
await init({ module_or_path: readFileSync(binary) });

const fixture = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'b_demo';
// Fixture de FUSION : l'entrée de `merge_alternatives` est figée en JSON.
const mergePath = new URL(`fixtures/${fixture}/merge_input.json`, root);
let out;
if (existsSync(mergePath)) {
  out = JSON.parse(merge_alternatives(readFileSync(mergePath, 'utf8')));
} else {
  const instance = read(`fixtures/${fixture}/instance.json`);
  const config = read(`fixtures/${fixture}/config_det.json`);
  const seed = BigInt(config.match(/"prng_seed":\s*(\d+)/)[1]);
  out = JSON.parse(run_nesting(instance, config, seed));
}

// Canonical form shared with determinism_lock.py (numbers via String()).
const num = (x) => String(x);
const thin = existsSync(mergePath) ? [] : out.thin_items;
if (fixture === 'b_mouth_guard' && out.mouth_guard?.removed !== 1) {
  throw new Error('Expected one removal by the mouth guard');
}
const altStr = 'thin=' + thin.join(',') + '\n' + out.alternatives.map((alt) => {
  const head = [alt.rank, alt.bias ?? '', alt.cost_detail?.unplaced ?? '', num(alt.cost ?? alt.strip_width), num(alt.density),
    num(alt.iterations ?? alt.evaluations)].join(',');
  const layouts = (alt.solution.layouts || [alt.solution.layout]).map((l) =>
    l.container_id + ':' + l.placed_items
      .map((pi) => {
        if (pi.transformation.reflected) throw new Error('Mirrored placement');
        return [pi.item_id, num(pi.transformation.rotation),
          num(pi.transformation.translation[0]), num(pi.transformation.translation[1])].join(',');
      })
      .sort()
      .join(';')
  ).join('|');
  return head + '#' + layouts;
}).join('\n');

const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(altStr));
if (process.argv.includes('--alternatives')) {
  console.log(JSON.stringify(out.alternatives));
}
console.log([...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''));
