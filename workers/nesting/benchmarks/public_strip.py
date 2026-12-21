r"""Measure public strip-packing instances using the native nest-engine CLI.

    python benchmarks/public_strip.py --engine nest-engine \
        --instances benchmarks/instances/fu.json --budgets 5,60 \
        --seeds 11,22,33 --repeat 2 --separator-workers 3 --out <new-directory>

Replace --instances ... with --sparrow-root PATH to use a local checkout
of https://github.com/JeroenGar/sparrow at the reference revision
6067f007f02758b1a477be51b5a03a2f72db298b. Nothing is downloaded. The
23 discrete inputs and matching record SVGs are hashed as read. Record
length is the width of the strip contour in data/records/final_best_*.svg.
Reference density uses the input area and strip height. For comparison with
that strip contour, best_reported_length_gap_pct and median_reported_length_gap_pct
use 100 * (reported_length / reference_length - 1) on the minimum and median
solver-declared strip widths respectively. A positive gap means a longer strip.
These compare lengths only, without reproducing the record search budget.

The two Dighe puzzles are separate inputs from the ESICUP CC0 collection
https://github.com/ESICUP/datasets/tree/main/2d_irregular/dighe
Their XML segment coordinates, demands, fixed angles and board heights are
preserved. The benchmark uses free length and omits the XML solutions.

    python benchmarks/public_strip.py --engine nest-engine \
        --instances benchmarks/instances/dighe1.json benchmarks/instances/dighe2.json \
        --budgets 10 --seeds 11,22,33 --out <new-directory>

Use public files only. Each budget runs every master seed the requested
number of times, serially, with one walk and three separator workers by default. The
deadline is time-based, so repeated seeds need not yield identical poses.
Strip height, dimensions, quantities and rotations are taken from the file,
including any padding in the public height. No gap or width bound is added.

Shapely checks the actual exported transforms on the original polygons,
without snapping angles or repairing shapes. Coordinates cross an f32
interface. Allow eight f32 ulps per axis at each part's transformed
coordinates and translation, plus eight angular ulps at 360 degrees.
Reject uncertainty above 0.1% of the part's extent on either axis. Each
pair uses the larger of its two tolerances per axis. A positive-area
intersection is counted even when accepted as roundoff. Only slivers with
no core after erosion by half the local tolerance qualify. Record the raw
overlap areas, excursions and angular errors, including those below tolerance.

With --strict, any positive overlap area, boundary excursion or rotation
error above 1e-9 degrees disqualifies a run. Exact contact remains legal.
The strict_mode field records the selected policy in the manifest and tables.

used_length is the rightmost occupied X measured from strip origin, not
the engine's strip_width. span_length also removes any unused left margin.
Densities are percentages based on original polygon area and used_length.
Length and density aggregates include valid runs only. Wall time includes
every CLI invocation, even failed attempts, and excludes the Shapely audit.
An invalid run or engine error exits 1 after the rest of the batch.
Malformed inputs fail before launching jobs.
"""

import argparse
import csv
import hashlib
import json
import math
import os
import platform
import re
import shutil
import statistics
import subprocess
import time
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import shapely
from shapely import affinity
from shapely.geometry import Polygon


DISCRETE_INSTANCES = (
    "albano", "blaz1", "dagli", "fu", "jakobs1", "jakobs2", "mao", "marques",
    "shapes0", "shapes1", "shirts", "swim", "trousers",
    *(f"gardeyn{i}" for i in range(10)),
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_json(path, obj):
    data = (json.dumps(obj, indent=2, allow_nan=False) + "\n").encode()
    path.write_bytes(data)
    return digest(data)


def number(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("expected a finite number")
    return value


def rotations(item):
    """Sparrow rotation objects and the older jagua angle arrays are distinct."""
    if "orientation" in item:
        orientation = item["orientation"]
        if "allowed_orientations" in item or set(orientation) != {"rotation"}:
            raise ValueError("ambiguous or unsupported orientation")
        rotation = orientation["rotation"]
        if rotation == {"mode": "continuous"}:
            return None
        if set(rotation) != {"mode", "angles"} or rotation["mode"] != "discrete":
            raise ValueError("unsupported rotation mode")
        angles = rotation["angles"]
        if not angles:
            raise ValueError("missing discrete angles")
    else:
        angles = item.get("allowed_orientations")
        if angles is None:
            return None
        if angles == []:  # jagua uses [] for a fixed, unrotated part
            return [0]
    if not isinstance(angles, list):
        raise ValueError("expected discrete angle array")
    return [number(a) for a in angles]


def normalize(source):
    """Keep the original coordinates and IDs; reject unsupported constraints."""
    if set(source) != {"name", "strip_height", "items"}:
        raise ValueError("unexpected instance fields")
    height = number(source["strip_height"])
    if height <= 0 or not source["items"]:
        raise ValueError("expected positive strip height and nonempty demand")
    items = []
    for idx, item in enumerate(source["items"]):
        # A DXF filename is informational. Some Sparrow files also include empty zones.
        if (set(item) - {"id", "demand", "shape", "dxf", "allowed_orientations", "orientation", "zones"}
                or item.get("zones", []) != []):
            raise ValueError(f"unsupported constraints on item {idx}")
        if type(item["id"]) is not int or item["id"] != idx:
            raise ValueError("expected consecutive IDs starting at zero")
        if type(item["demand"]) is not int or item["demand"] <= 0:
            raise ValueError("expected positive integer demand")
        shape = item["shape"]
        if set(shape) != {"type", "data"} or shape["type"] != "simple_polygon":
            raise ValueError("only simple_polygon instances are supported")
        points = [(number(x), number(y)) for x, y in shape["data"]]
        poly = Polygon(points)
        if not poly.is_valid or poly.area <= 0:
            raise ValueError(f"invalid source polygon {idx}")
        items.append({"id": idx, "shape": shape, "demand": item["demand"],
                      "allowed_orientations": rotations(item)})
    return {"name": source["name"], "strip_height": height, "items": items}


def tolerance(scale):
    return 8 * math.ldexp(1.0, math.frexp(scale)[1] - 24)


def reference_length(svg, height):
    """Read the plain, origin-aligned rectangle used by the Sparrow records."""
    text = svg.decode("utf-8")
    if "<!DOCTYPE" in text or "<!ENTITY" in text:
        raise ValueError("unexpected XML declaration")
    root = ET.fromstring(text)
    ns = "{http://www.w3.org/2000/svg}"
    groups = [g for g in root.findall(ns + "g") if g.get("id") in ("bin_0", "container_0")]
    if root.tag != ns + "svg" or len(groups) != 1:
        raise ValueError("missing or ambiguous strip contour")
    group = groups[0]
    paths = group.findall(ns + "path")
    if len(paths) != 1 or any("transform" in el.attrib for el in (root, group, paths[0])):
        raise ValueError("expected one untransformed contour")
    # Accept only the M L L L Z format. Never render the record or follow links.
    point = r"([0-9]+(?:\.[0-9]+)?),([0-9]+(?:\.[0-9]+)?)"
    match = re.fullmatch("M" + point + (r"\s+L" + point) * 3 + r"\s+[zZ]", paths[0].get("d", "").strip())
    if not match:
        raise ValueError("unsupported strip path")
    coords = tuple(map(float, match.groups()))
    width = number(coords[2])
    if width <= 0 or coords != (0, 0, width, 0, width, height, 0, height):
        raise ValueError("strip contour or height mismatch")
    return width


def load_input(path, records=None):
    data = path.read_bytes()
    instance = normalize(json.loads(data))
    reference = {}
    if records is not None:
        if instance["name"] != path.stem or any(
                item["allowed_orientations"] is None for item in instance["items"]):
            raise ValueError(f"{path.name}: expected matching discrete instance")
        svg = (records / f"final_best_{path.stem}.svg").read_bytes()
        height = instance["strip_height"]
        width = reference_length(svg, height)
        area = math.fsum(Polygon(i["shape"]["data"]).area * i["demand"] for i in instance["items"])
        reference = {"reference_sha256": digest(svg), "reference_length": width,
                     "reference_density_pct": 100 * area / (height * width)}
    return path.stem, digest(data), instance, reference


def sparrow_inputs(root):
    data = root / "data"
    return [load_input(data / "input" / f"{name}.json", data / "records")
            for name in DISCRETE_INSTANCES]


def audit(instance, solution, *, strict=False):
    """Validate a saved solution against normalize(original), not its embedded copy."""
    if (set(solution) - {"strip_width", "layout", "density", "run_time_sec"}
            or set(solution["layout"]) - {"container_id", "density", "placed_items"}):
        raise ValueError("unsupported solution or layout fields")
    height = instance["strip_height"]
    width = number(solution["strip_width"])
    if width <= 0:
        raise ValueError("invalid reported width")
    items = instance["items"]
    expected = {i["id"]: i["demand"] for i in items}
    shapes = [Polygon(i["shape"]["data"]) for i in items]
    poses = solution["layout"]["placed_items"]
    actual = Counter()
    parts = []
    tolerances = []
    outside = 0.0
    excessive_uncertainty = out_of_bounds = False
    angle_error = 0.0
    issues = []
    for pose in poses:
        if set(pose) != {"item_id", "transformation"}:
            raise ValueError("unsupported placement fields")
        idx = pose["item_id"]
        if type(idx) is not int or idx not in expected:
            raise ValueError("unexpected item ID")
        actual[idx] += 1
        transform = pose["transformation"]
        if set(transform) != {"translation", "rotation"}:
            raise ValueError("unsupported transformation fields")
        x, y = map(number, transform["translation"])
        angle = number(transform["rotation"])
        angles = items[idx]["allowed_orientations"]
        if angles is not None:
            error = min(abs(math.remainder(angle - a, 360)) for a in angles)
            angle_error = max(angle_error, error)
        part = affinity.translate(affinity.rotate(shapes[idx], angle, origin=(0, 0)), x, y)
        if not part.is_valid or part.area <= 0:
            raise ValueError(f"invalid transformed polygon {idx}")
        left, bottom, right, top = part.bounds
        tx = tolerance(max(abs(x), abs(left), abs(right)))
        ty = tolerance(max(abs(y), abs(bottom), abs(top)))
        tolerances.append((tx, ty))
        if tx > (right - left) * 0.001 or ty > (top - bottom) * 0.001:
            excessive_uncertainty = True
        dx, dy = max(-left, right - width), max(-bottom, top - height)
        outside = max(outside, dx, dy)
        if dx > tx or dy > ty:
            out_of_bounds = True
        parts.append(part)
    if actual != expected:
        issues.append("quantities")
    angle_limit = 1e-9 if strict else tolerance(360)
    if angle_error > angle_limit:
        issues.append("rotation")
    if not parts:
        raise ValueError("no placements")

    xmin = min(p.bounds[0] for p in parts)
    xmax = max(p.bounds[2] for p in parts)
    if excessive_uncertainty:
        issues.append("precision")
    if out_of_bounds or xmax <= 0 or (strict and outside > 0):
        issues.append("outside")
    # Spatial index only narrows the search. Area is measured on exact
    # transformed polygons, including edge/vertex contacts.
    tree = shapely.STRtree(parts)
    overlaps = invalid_pairs = 0
    max_area = total_area = 0.0
    for i, p in enumerate(parts):
        for j in tree.query(p):
            if j <= i:
                continue
            q = parts[j]
            intersection = p.intersection(q)
            area = intersection.area
            if area > 0:
                overlaps += 1
                max_area = max(max_area, area)
                total_area += area
                if strict:
                    invalid_pairs += 1
                    continue
                tx = max(tolerances[i][0], tolerances[j][0])
                ty = max(tolerances[i][1], tolerances[j][1])
                # Normalize each axis separately before testing the sliver thickness.
                local = affinity.scale(intersection, 1 / tx, 1 / ty, origin=(0, 0))
                if area >= min(p.area, q.area) * 0.5 or not local.buffer(-0.5).is_empty:
                    invalid_pairs += 1
    if invalid_pairs:
        issues.append("overlap")
    material = math.fsum(p.area * actual[i] for i, p in enumerate(shapes))
    return {
        "status": "invalid" if issues else "ok", "issues": ",".join(issues),
        "requested": sum(expected.values()), "placed": len(parts),
        "strip_height": height, "reported_length": width,
        "used_length": xmax, "span_length": xmax - xmin, "min_x": xmin,
        "area": material, "density_pct": 100 * material / (height * xmax) if xmax > 0 else None,
        "linear_tolerance": 0.0 if strict else max(max(t) for t in tolerances), "max_outside": outside,
        "angle_tolerance_deg": angle_limit, "max_angle_error_deg": angle_error,
        "positive_overlap_pairs": overlaps, "invalid_pairs": invalid_pairs,
        "max_overlap_area": max_area, "total_overlap_area": total_area,
    }


def run_once(engine, folder, input_file, instance, budget, seed, separator_workers, *, strict=False):
    folder.mkdir()
    config = {
        "time_budget_sec": budget, "prng_seed": seed, "n_workers": 1,
        "separator_workers": separator_workers, "n_alternatives": 1,
        "poly_simpl_tolerance": 0.001, "narrow_concavity_cutoff": [0.01, 0.01],
        "min_item_separation": None,
        "two_phase": False, "live_events": False,
    }
    config_file = folder / "config.json"
    result = {"config_sha256": write_json(config_file, config),
              "status": "error", "issues": "", "wall_sec": None}
    command = [engine, "-p", "spp", "-i", input_file, "-c", config_file, "-s", folder]
    with (folder / "progress.jsonl").open("wb") as stream, (folder / "stderr.log").open("wb") as err:
        start = time.perf_counter()
        try:
            proc = subprocess.run(command, stdout=stream, stderr=err, timeout=budget+60)
        except subprocess.TimeoutExpired:
            result["issues"] = "timeout"
            return result
        except OSError as exc:
            result["issues"] = f"engine_start: {type(exc).__name__}: {exc}"
            return result
        finally:
            result["wall_sec"] = time.perf_counter() - start
    if proc.returncode:
        result["issues"] = f"engine_exit_{proc.returncode}"
        return result
    try:
        raw = (folder / "sol_instance.json").read_bytes()
        result["solution_sha256"] = digest(raw)
        result.update(audit(instance, json.loads(raw)["solution"], strict=strict))
    except (OSError, ValueError, TypeError, KeyError, OverflowError, shapely.errors.ShapelyError) as exc:
        result.update(status="invalid", issues=f"solution: {type(exc).__name__}: {exc}")
    return result


def summarize(rows):
    groups = {}
    for row in rows:
        key = (row["instance"], row["source_sha256"], row["budget_sec"], row["separator_workers"],
               row.get("strict_mode", False))
        groups.setdefault(key, []).append(row)
    for (name, sha, budget, workers, strict), runs in groups.items():
        valid = [r for r in runs if r["status"] == "ok"]
        best_used = min(valid, key=lambda r: r["used_length"], default=None)
        best_reported = min(valid, key=lambda r: r["reported_length"], default=None)
        stats = {"instance": name, "source_sha256": sha, "budget_sec": budget, "strict_mode": strict,
                 "separator_workers": workers, "runs": len(runs), "valid": len(valid),
                 "valid_pct": 100 * len(valid) / len(runs),
                 "invalid": sum(r["status"] == "invalid" for r in runs),
                 "errors": sum(r["status"] == "error" for r in runs),
                 "best_used_run": best_used["run"] if best_used else None,
                 "best_reported_run": best_reported["run"] if best_reported else None,
                 "total_wall_sec": math.fsum(r["wall_sec"] for r in runs)}
        for field, subset in (("wall_sec", runs), ("used_length", valid),
                              ("reported_length", valid), ("density_pct", valid)):
            values = [r[field] for r in subset]
            for label, func in (("min", min), ("median", statistics.median),
                                ("mean", statistics.fmean), ("max", max)):
                stats[f"{label}_{field}"] = func(values) if values else None
        if "reference_length" in runs[0]:
            for key in ("reference_sha256", "reference_length", "reference_density_pct"):
                stats[key] = runs[0][key]
            for label, field in (("best", "min_reported_length"), ("median", "median_reported_length")):
                stats[f"{label}_reported_length_gap_pct"] = (
                    100 * (stats[field] / stats["reference_length"] - 1) if valid else None)
        yield stats


def tables(out, name, rows):
    write_json(out / f"{name}.json", rows)
    fields = list(dict.fromkeys(k for row in rows for k in row))
    with (out / f"{name}.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--engine", default=os.environ.get("NEST_ENGINE_BIN", "nest-engine"))
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--instances", type=Path, nargs="+", help="JSON files or directories")
    source.add_argument("--sparrow-root", type=Path, help="local Sparrow checkout with input and record files")
    parser.add_argument("--out", type=Path, required=True, help="new or empty output directory")
    parser.add_argument("--budgets", default="60", help="comma-separated integer seconds")
    parser.add_argument("--seeds", required=True, help="comma-separated unsigned master seeds")
    parser.add_argument("--repeat", type=int, default=1, help="runs per seed and budget")
    parser.add_argument("--separator-workers", type=int, default=3, help="workers per walk (default 3)")
    parser.add_argument("--strict", action="store_true",
                        help="reject any overlap or excursion and angle errors above 1e-9 degrees")
    args = parser.parse_args(argv)
    engine = shutil.which(args.engine)
    if not engine:
        parser.error("native nest-engine executable not found")
    engine = Path(engine).resolve()
    try:
        seeds = [int(s) for s in args.seeds.split(",")]
        budgets = [int(b) for b in args.budgets.split(",")]
    except ValueError:
        parser.error("invalid seed or budget list")
    if (args.repeat < 1 or args.separator_workers < 1
            or min(budgets) < 1 or min(seeds) < 0 or max(seeds) >= 2**64
            or len(set(budgets)) != len(budgets) or len(set(seeds)) != len(seeds)):
        parser.error("invalid or duplicate parameter")
    files = []
    for path in args.instances or []:
        paths = sorted(path.glob("*.json")) if path.is_dir() else [path]
        if not paths or any(not p.is_file() for p in paths):
            parser.error(f"missing instance(s): {path}")
        files.extend(paths)
    if args.out.exists() and (not args.out.is_dir() or any(args.out.iterdir())):
        parser.error("output must be new or empty")
    engine_hash = digest(engine.read_bytes())
    inputs = sparrow_inputs(args.sparrow_root) if args.sparrow_root else [load_input(p) for p in files]
    args.out.mkdir(parents=True, exist_ok=True)
    write_json(args.out / "manifest.json", {
        "started_utc": datetime.now(timezone.utc).isoformat(),
        "engine_sha256": engine_hash, "harness_sha256": digest(Path(__file__).read_bytes()),
        "python": platform.python_version(), "system": platform.platform(),
        "shapely": shapely.__version__, "geos": shapely.geos_version_string,
        "budgets_sec": budgets, "seeds": seeds, "repeat": args.repeat,
        "n_workers": 1, "separator_workers": args.separator_workers, "strict_mode": args.strict,
        "source": "sparrow_discrete" if args.sparrow_root else "instances",
    })
    rows = []
    for idx, (name, sha, instance, reference) in enumerate(inputs):
        input_file = args.out / f"instance-{idx:03d}.json"
        normalized = write_json(input_file, instance)
        for budget in budgets:
            for seed in seeds:
                for repeat in range(1, args.repeat + 1):
                    label = f"run-{len(rows)+1:05d}"
                    folder = args.out / label
                    row = {"run": label, "instance": name, "budget_sec": budget,
                           "separator_workers": args.separator_workers, "strict_mode": args.strict,
                           "seed": seed, "repeat": repeat, "engine_sha256": engine_hash,
                           "source_sha256": sha, "input": input_file.name,
                           "input_sha256": normalized, **reference}
                    row.update(run_once(engine, folder, input_file, instance, budget, seed,
                                        args.separator_workers, strict=args.strict))
                    write_json(folder / "measurement.json", row)
                    rows.append(row)
                    print(label, name, budget, seed, repeat, row["status"],
                          row.get("used_length"), row["issues"], flush=True)
    tables(args.out, "runs", rows)
    tables(args.out, "summary", list(summarize(rows)))
    return int(any(row["status"] != "ok" for row in rows))


if __name__ == "__main__":
    raise SystemExit(main())
