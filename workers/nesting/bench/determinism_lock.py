"""Cross-target determinism lock (Phase 2 foundation): the SAME job run
through the native nest-engine binary and through the browser-target wasm
artifact (in Node/V8) must produce BIT-IDENTICAL alternatives — SHA-256 of
the canonical form, tolerance 0.

Fixtures historiques, toutes verrouillées :
  - `b_demo`      (BPP) : le job de démo, pièces convexes.
  - `e0_volute`   (SPP) : trois volutes synthétiques dont le gonflement passe
    par le REPLI robuste de `offset_shape` (lot E0) — le repli tourne aussi
    en navigateur, il doit rendre les mêmes octets que le natif.
  - `j7a_defaut`  (MERGE) : le CHEMIN PAR DÉFAUT d'un petit job — réglages
    d'usine (tôle 1000×2000, espacement 2, direction left), 2 pièces de
    40×40 mm. Le payload sort du vrai `buildLocalPayload` (bascule J7-a en
    BPP), deux walks wasm bornés en travail, puis `merge_alternatives` avec
    finition de la tôle partielle : natif (`nest-engine --merge`) et wasm.
    Avant le lot A ce chemin paniquait (strip.rs, « Offset resulted in an
    empty polygon ») ; l'entrée est `fixtures/j7a_defaut/merge_input.json`,
    produite par `make_j7a_fixture.mjs`.
  - `j7a_limite`  (SPP) : le job À LA LIMITE de cette bascule — mêmes réglages,
    un rectangle de 40×100 mm dont l'aire dépasse 4000 d'un epsilon : la largeur
    initiale tombe dans la fenêtre sans conteneur, le moteur élargit la bande.
    Natif et wasm doivent construire, ou refuser, les mêmes largeurs. Payload du
    vrai import et du vrai `buildLocalPayload`, produit par
    `make_limit_fixture.mjs`. Avant : panique (strip.rs).
  - `t_f`        (BPP) : 90 rectangles de 200 × 150 mm, une tôle de chaque
    format (1000 × 1000 et 2000 × 1000), d'après le cas F de seed_corpus.py.
    Les deux sorties doivent placer la commande entière avec 1 mm de jeu
    et de bord.
  - `t_d`        (BPP) : cas D du corpus, 30 rectangles 900 × 40 et
    300 rectangles 60 × 40 sur deux tôles 1000 × 1000.

Additional synthetic fixtures cover two-phase searches, non-orthogonal rotations,
a single tiny part, a narrow concavity, partial orders, stock priority, imported
sheets with defects (zero and positive clearance) and the raw-hole mouth guard.
The fallback item IDs emitted during import are part of the canonical form.

The fixture config is work-bounded (sa_max_iterations), so both targets do
exactly the same work regardless of machine speed (AGENTS.md moteur — libm).

Usage:
    python workers/nesting/bench/determinism_lock.py [nest-engine-bin]
    python workers/nesting/bench/determinism_lock.py --bin FILE --wasm FILE --record [JSON]
    python workers/nesting/bench/determinism_lock.py --golden [JSON]

Record only after every fixture passed on both targets. The default reference
file is fixtures/golden.json. The JS binding must sit next to its .wasm file.

Requires: the release binary built (cargo build --release) and the wasm
artifact installed (bash workers/nesting/engine/build-wasm.sh), plus node.
"""
import argparse
import hashlib
from decimal import Decimal
from pathlib import Path
import itertools
import json
import math
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.path.abspath(os.path.join(HERE, "..", "engine"))
FIXTURES = [
    ("b_demo", "bpp"),
    ("e0_volute", "spp"),
    ("j7a_defaut", "merge"),
    ("j7a_limite", "spp"),
    ("t_f", "bpp"),
    ("t_d", "bpp"),
    ("s_asymmetric", "spp"),
    ("s_concavity", "spp"),
    ("s_tiny", "spp"),
    ("b_partial", "bpp"),
    ("b_stock", "bpp"),
    ("b_sheet_0", "bpp"),
    ("b_sheet_2", "bpp"),
    ("b_mouth_guard", "merge"),
]


def jsnum(x):
    """JS String(x) equivalent for tame magnitudes: integers without '.0'."""
    f = float(x)
    if f.is_integer() and abs(f) < 1e15:
        return str(int(f))
    if not math.isfinite(f):
        raise ValueError(f"non-finite output: {x}")
    if 1e-6 <= abs(f) < 1e21:
        return format(Decimal(repr(f)), "f").removesuffix(".0")
    return repr(f).replace("e-0", "e-")


def canon(alternatives, thin_items=()):
    if not alternatives:
        raise ValueError("empty alternative list")
    lines = ["thin=" + ",".join(map(str, thin_items))]
    for alt in alternatives:
        cost = alt.get("cost")
        strip = alt.get("strip_width")
        head = ",".join([
            str(alt.get("rank")),
            str(alt.get("bias") or ""),
            str((alt.get("cost_detail") or {}).get("unplaced", "")),
            jsnum(cost) if cost is not None else jsnum(strip),
            jsnum(alt.get("density")),
            str(alt.get("iterations") if alt.get("iterations") is not None else alt.get("evaluations")),
        ])
        sol = alt.get("solution") or {}
        layouts = sol.get("layouts") or ([sol.get("layout")] if sol.get("layout") else [])
        lay_lines = []
        for l in layouts:
            items = []
            for pi in l["placed_items"]:
                t = pi["transformation"]
                if t.get("reflected", False):
                    raise ValueError("mirrored placement")
                items.append(",".join([
                    str(pi["item_id"]),
                    jsnum(t["rotation"]),
                    jsnum(t["translation"][0]),
                    jsnum(t["translation"][1]),
                ]))
            lay_lines.append(str(l["container_id"]) + ":" + ";".join(sorted(items)))
        lines.append(head + "#" + "|".join(lay_lines))
    return "\n".join(lines)


def verify_fixture(fixture, alternatives, thin, guard=None):
    if fixture == "e0_volute" and not thin:
        raise ValueError("expected import fallback for the spiral fixture")
    if fixture == "b_mouth_guard" and (guard or {}).get("removed") != 1:
        raise ValueError("expected one removal by the mouth guard")
    if fixture in ("b_partial", "b_mouth_guard"):
        if alternatives[0]["cost_detail"]["unplaced"] != 1:
            raise ValueError(f"{fixture}: expected one unplaced item")
    if fixture == "b_stock":
        sheets = sorted(l["container_id"] for l in alternatives[0]["solution"]["layouts"])
        if sheets != [0, 1, 2]:
            raise ValueError(f"{fixture}: expected stock before open format, got {sheets}")


def native_hash(bin_path, fixture, problem):
    d = os.path.join(HERE, "fixtures", fixture)
    if problem == "merge":
        # Entrée de `merge_alternatives` (pool de walks navigateur) : même
        # fonction que l'export wasm, appelée par le mode `--merge` du CLI.
        with tempfile.TemporaryDirectory(prefix="nest_det_lock_") as tmp:
            subprocess.run(
                [bin_path, "--merge", os.path.join(d, "merge_input.json"), "-s", tmp],
                check=True, stdout=subprocess.PIPE,
            )
            merged = json.load(open(os.path.join(tmp, "merged.json")))
        alternatives = merged["alternatives"]
        verify_fixture(fixture, alternatives, [], merged.get("mouth_guard"))
        return hashlib.sha256(canon(alternatives).encode()).hexdigest(), alternatives
    with tempfile.TemporaryDirectory(prefix="nest_det_lock_") as tmp:
        result = subprocess.run(
            [bin_path, "-i", os.path.join(d, "instance.json"),
             "-c", os.path.join(d, "config_det.json"),
             "-s", tmp, "-p", problem],
            check=True, stdout=subprocess.PIPE,
        )
        alternatives = json.load(open(os.path.join(tmp, "alternatives.json")))
    thin_items = []
    for line in result.stdout.splitlines():
        if line.startswith(b"{"):
            event = json.loads(line)
            if event.get("type") == "import" and event.get("kind") == "thin_items":
                thin_items.extend(event["items"])
    verify_fixture(fixture, alternatives, thin_items)
    return hashlib.sha256(canon(alternatives, thin_items).encode()).hexdigest(), alternatives


def wasm_hash(fixture, include_alternatives=False, wasm=None):
    args = ["node", os.path.join(HERE, "wasm_canon_hash.mjs"), fixture]
    if wasm:
        args += ["--wasm", wasm]
    if include_alternatives:
        args.append("--alternatives")
    r = subprocess.run(
        args, check=True, stdout=subprocess.PIPE, text=True,
    )
    lines = r.stdout.strip().splitlines()
    return lines[-1], json.loads(lines[-2]) if include_alternatives else None


def check_rectangles(alternatives, sheet_sizes, pieces):
    """Measure emitted rigid poses in physical mm. All rotations are quarter turns."""
    layouts = alternatives[0]["solution"]["layouts"]
    assert set(layout["container_id"] for layout in layouts) == set(sheet_sizes), (
        "expected the specified stock layouts"
    )
    counts = {item_id: 0 for item_id in pieces}
    tolerance_mm = 1e-9  # Trigonometric roundoff at quarter turns only.
    for layout in layouts:
        sheet_id = layout["container_id"]
        width, height = sheet_sizes[sheet_id]
        boxes = []
        for index, item in enumerate(layout["placed_items"], start=1):
            label = f"sheet {sheet_id}, piece {index}"
            item_id = item["item_id"]
            assert item_id in pieces, f"{label}: unknown item ID"
            w, h, demand, rotations = pieces[item_id]
            counts[item_id] += 1
            pose = item["transformation"]
            angle = pose["rotation"]
            tx, ty = pose["translation"]
            assert all(map(math.isfinite, (angle, tx, ty))), f"{label}: non-finite pose"
            assert any(abs(math.remainder(angle - r, 360)) <= 0.0001 for r in rotations), (
                f"{label}: disallowed rotation {angle}"
            )
            radians = math.radians(angle)
            c, s = math.cos(radians), math.sin(radians)
            corners = ((0, 0), (w, 0), (w, h), (0, h))
            xs, ys = zip(*[(c*x - s*y + tx, s*x + c*y + ty) for x, y in corners])
            xmin, xmax, ymin, ymax = min(xs), max(xs), min(ys), max(ys)
            edge = min(xmin, ymin, width - xmax, height - ymax)
            assert edge >= 1 - tolerance_mm, f"{label}: edge clearance {edge:.6f} mm"
            boxes.append((index, xmin, ymin, xmax, ymax))
        for a, b in itertools.combinations(boxes, 2):
            dx = max(0, a[1] - b[3], b[1] - a[3])
            dy = max(0, a[2] - b[4], b[2] - a[4])
            gap = math.hypot(dx, dy)
            assert gap >= 1 - tolerance_mm, (
                f"sheet {sheet_id}, pieces {a[0]} and {b[0]}: gap {gap:.6f} mm"
            )
    assert counts == {i: p[2] for i, p in pieces.items()}, f"incorrect placed counts: {counts}"


def check_t_f(alternatives):
    assert len(alternatives[0]["solution"]["layouts"]) == 2, "expected two sheets"
    check_rectangles(alternatives, {0: (1000, 1000), 1: (2000, 1000)},
                     {0: (200, 150, 90, (0, 90, 180, 270))})


def check_t_d(alternatives):
    # Both layouts share bin type 0, with stock 2.
    layouts = alternatives[0]["solution"]["layouts"]
    assert len(layouts) == 2, "expected two sheets"
    assert all(layout["container_id"] == 0 for layout in layouts), "incorrect stock"
    check_rectangles(alternatives, {0: (1000, 1000)},
                     {0: (900, 40, 30, (0, 90)), 1: (60, 40, 300, (0, 90, 180, 270))})


def main():
    if not __debug__:
        raise RuntimeError("geometry checks require Python without -O")
    parser = argparse.ArgumentParser(description="Compare native and browser engine outputs")
    parser.add_argument("binary", nargs="?")
    parser.add_argument("--bin", help="native executable")
    parser.add_argument("--wasm", help="browser artifact (.wasm)")
    default = Path(HERE) / "fixtures" / "golden.json"
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--record", nargs="?", const=default, type=Path)
    mode.add_argument("--golden", nargs="?", const=default, type=Path)
    args = parser.parse_args()
    if args.binary and args.bin:
        parser.error("specify either the positional executable or --bin")
    hashes = {}
    golden = None
    if args.golden:
        golden = json.loads(args.golden.read_text(encoding="utf-8"))
        if not isinstance(golden, dict) or set(golden) != {name for name, _ in FIXTURES}:
            parser.error("reference must contain exactly the full fixture set")
    bin_path = args.bin or args.binary or os.path.join(
        ENGINE, "target", "release",
        "nest-engine.exe" if os.name == "nt" else "nest-engine",
    )
    print(f"[lock] native binary: {bin_path}")
    failed = []
    for fixture, problem in FIXTURES:
        nh, alts = native_hash(bin_path, fixture, problem)
        wh, wasm_alts = wasm_hash(fixture, include_alternatives=fixture in ("t_f", "t_d"), wasm=args.wasm)
        a = alts[0]
        print(f"[lock] {fixture} ({problem})")
        print(f"[lock]   native SHA-256: {nh}")
        print(f"[lock]   wasm   SHA-256: {wh}")
        print(f"[lock]   native best: cost={a.get('cost')} "
              f"strip_width={a.get('strip_width')} density={a.get('density')} "
              f"iterations={a.get('iterations') or a.get('evaluations')}")
        fixture_failed = nh != wh
        if fixture_failed:
            print(f"[lock]   FAIL — alternatives diverge between native and wasm")
        hashes[fixture] = nh
        if golden is not None and (nh != golden[fixture] or wh != golden[fixture]):
            print(f"[lock]   FAIL — expected SHA-256: {golden[fixture]}")
            fixture_failed = True
        if fixture in ("t_f", "t_d"):
            for target, alternatives in (("native", alts), ("wasm", wasm_alts)):
                try:
                    (check_t_f if fixture == "t_f" else check_t_d)(alternatives)
                except AssertionError as error:
                    print(f"[lock]   FAIL — {target} {fixture}: {error}")
                    fixture_failed = True
                else:
                    print(f"[lock]   {target} {fixture}: stock, counts and clearances verified")
        if fixture_failed:
            failed.append(fixture)
    if failed:
        print("[lock] FAIL — " + ", ".join(failed))
        sys.exit(1)
    if args.record:
        args.record.write_text(json.dumps(hashes, indent=2) + "\n", encoding="utf-8")
        print(f"[lock] wrote {args.record}")
    print(f"[lock] OK — {len(FIXTURES)} fixtures bit-identical (tolerance 0)")


if __name__ == "__main__":
    main()
