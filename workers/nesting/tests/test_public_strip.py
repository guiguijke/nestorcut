"""Independent strip audit and command-line persistence, without a solver dependency."""

import csv
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from shapely import affinity
from shapely.geometry import Polygon, box
from shapely.ops import unary_union

BENCHMARKS = Path(__file__).resolve().parents[1] / "benchmarks"
spec = importlib.util.spec_from_file_location("public_strip", BENCHMARKS / "public_strip.py")
bench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bench)


def mock_engine(monkeypatch, launch):
    # Keep subprocess.run available to platform.platform() on Linux.
    runner = SimpleNamespace(run=launch, TimeoutExpired=subprocess.TimeoutExpired)
    monkeypatch.setattr(bench, "subprocess", runner)


@pytest.mark.parametrize("name, count, translations", [
    ("dighe1", 16, [
        (0, 0), (35, 0), (68, 0), (0, 0), (51, 0), (0, 34), (48, 34), (76, 33),
        (78, 41), (80, 41), (47, 62), (20, 57), (0, 60), (44, 71), (44, 73), (80, 73),
    ]),
    ("dighe2", 10, [
        (0, 0), (33, 0), (70, 0), (0, 0), (3, 11), (47, 30), (7, 33), (0, 36),
        (10, 63), (26, 72),
    ]),
])
def test_dighe_area_lower_bound_is_attainable(name, count, translations):
    _, _, instance, _ = bench.load_input(BENCHMARKS / "instances" / f"{name}.json")
    items = instance["items"]
    assert instance["name"] == name
    assert instance["strip_height"] == 100
    assert len(items) == count == len(translations)
    assert all(i["demand"] == 1 and i["allowed_orientations"] == [0] for i in items)
    pieces = [affinity.translate(Polygon(i["shape"]["data"]), x, y)
              for i, (x, y) in zip(items, translations)]
    assert sum(p.area for p in pieces) == 10000
    assert unary_union(pieces).equals(box(0, 0, 100, 100))


def example():
    return {
        "name": "sample", "strip_height": 3,
        "items": [{
            "id": 0, "demand": 2, "allowed_orientations": [0, 180],
            "shape": {"type": "simple_polygon", "data": [[0, 0], [2, 0], [2, 1], [0, 1]]},
        }],
    }


def pose(x, y, angle=0, idx=0):
    return {"item_id": idx, "transformation": {"rotation": angle, "translation": [x, y]}}


def solve(*poses, width=8):
    return {"strip_width": width, "layout": {"placed_items": list(poses)}}


def test_public_rotation_objects_and_legacy_arrays():
    case = example()
    item = case["items"][0]
    legacy = bench.normalize(case)
    del item["allowed_orientations"]
    item["orientation"] = {"rotation": {"mode": "discrete", "angles": [0, 180]}}
    assert bench.normalize(case) == legacy
    item["orientation"] = {"rotation": {"mode": "continuous"}}
    continuous = bench.normalize(case)
    assert continuous["items"][0]["allowed_orientations"] is None
    assert bench.audit(continuous, solve(pose(1, 0, 30), pose(5, 0)))["status"] == "ok"
    item["orientation"] = {"rotation": {"mode": "unknown"}}
    with pytest.raises(ValueError):
        bench.normalize(case)


@pytest.mark.parametrize("location, field, value", [
    ("source", "min_item_separation", 1),
    ("item", "min_quality", 2),
    ("item", "mirror", True),
    ("item", "zones", [{"id": 0}]),
    ("shape", "holes", []),
    ("pose", "mirror", True),
    ("transform", "mirror", True),
    ("transform", "scale", 0.5),
])
def test_unhandled_constraints_and_pose_fields_are_rejected(location, field, value):
    source = example()
    item = source["items"][0]
    placed = pose(0, 0)
    target = {"source": source, "item": item, "shape": item["shape"], "pose": placed,
              "transform": placed["transformation"]}[location]
    target[field] = value
    with pytest.raises(ValueError):
        bench.audit(bench.normalize(source), solve(placed, pose(2, 0)))


def test_disjoint_large_coordinate_cannot_mask_overlap_or_vertical_excursion():
    case = example()
    case["strip_height"] = 10
    case["items"][0]["demand"] = 3
    case["items"][0]["shape"]["data"] = [[0, 0], [10, 0], [10, 10], [0, 10]]
    row = bench.audit(bench.normalize(case), solve(
        pose(0, 0), pose(6, 0), pose(1e9, 300), width=1e9 + 10))
    assert row["status"] == "invalid"
    assert set(row["issues"].split(",")) == {"overlap", "outside", "precision"}
    assert row["invalid_pairs"] == 1
    assert row["max_overlap_area"] == 40
    assert row["max_outside"] == 300


def test_contact_allowed_and_origin_length_distinct_from_span_and_report():
    result = bench.audit(bench.normalize(example()), solve(pose(1, 0), pose(5, 1, -180)))
    assert result["status"] == "ok"
    assert result["positive_overlap_pairs"] == 0
    assert result["reported_length"] == 8
    assert result["used_length"] == 5
    assert result["span_length"] == 4
    assert result["density_pct"] == pytest.approx(100 * 4 / 15)


@pytest.mark.parametrize("poses, issue", [
    ([pose(0, 0)], "quantities"),
    ([pose(0, 0), pose(4, 0, 90)], "rotation"),
    ([pose(0, 0), pose(6.01, 0)], "outside"),
    ([pose(0, 0), pose(4, 2.01)], "outside"),
    ([pose(-0.01, 0), pose(4, 0)], "outside"),
    ([pose(0, 0), pose(1.999, 0)], "overlap"),
    ([pose(0, 0), pose(0, 0)], "overlap"),
])
def test_bad_exports_do_not_qualify(poses, issue):
    row = bench.audit(bench.normalize(example()), solve(*poses))
    assert row["status"] == "invalid"
    assert row["issues"] == issue


def test_quantity_checked_per_item_even_with_correct_total():
    case = example()
    case["items"][0]["demand"] = 1
    case["items"].append(dict(case["items"][0], id=1))
    row = bench.audit(bench.normalize(case), solve(pose(0, 0), pose(3, 0)))
    assert row["placed"] == row["requested"]
    assert row["issues"] == "quantities"


def test_sub_ulp_sliver_is_counted_even_if_accepted():
    row = bench.audit(bench.normalize(example()), solve(pose(0, 0), pose(2-1e-7, 0)))
    assert row["status"] == "ok"
    assert row["positive_overlap_pairs"] == 1
    assert row["max_overlap_area"] == pytest.approx(1e-7)


@pytest.mark.parametrize("flags, seeds, exit_code, issues", [
    ([], "1,2,3,4", 0, ["", "", "", ""]),
    (["--strict"], "1,2,3,4", 1, ["overlap", "outside", "rotation", ""]),
    (["--strict"], "4", 0, [""]),
])
def test_cli_strict_mode_and_ranking(tmp_path, monkeypatch, flags, seeds, exit_code, issues):
    src = tmp_path / "input.json"
    src.write_text(json.dumps(example()))
    out = tmp_path / "measures"
    solutions = {
        1: solve(pose(0, 0), pose(2-1e-7, 0), width=4),
        2: solve(pose(-1e-7, 0), pose(2, 0), width=4),
        3: solve(pose(0, 0), pose(3, 0, 1e-8), width=6),
        4: solve(pose(1, 0), pose(3, 0), width=7),
    }

    def launch(cmd, **kwargs):
        seed = json.loads(Path(cmd[cmd.index("-c")+1]).read_text())["prng_seed"]
        folder = Path(cmd[cmd.index("-s")+1])
        (folder / "sol_instance.json").write_text(json.dumps({"solution": solutions[seed]}))
        return subprocess.CompletedProcess(cmd, 0)

    mock_engine(monkeypatch, launch)
    assert bench.main(["--engine", sys.executable, "--instances", str(src), "--seeds", seeds,
                       "--out", str(out), *flags]) == exit_code
    rows = json.loads((out / "runs.json").read_text())
    summary, = json.loads((out / "summary.json").read_text())
    manifest = json.loads((out / "manifest.json").read_text())
    assert all(r["strict_mode"] == bool(flags) for r in [manifest, summary, *rows])
    assert [r["issues"] for r in rows] == issues
    assert summary["valid"] == issues.count("")
    assert summary["min_reported_length"] == (7 if flags else 4)
    assert summary["best_used_run"] == rows[-1 if flags else 0]["run"]


@pytest.mark.parametrize("workers, flags", [(3, []), (1, ["--separator-workers", "1"])])
def test_repetitions_preserve_bad_exports_and_exclude_them_from_best(tmp_path, monkeypatch, workers, flags):
    src = tmp_path / "input.json"
    src.write_text(json.dumps(example()))
    out = tmp_path / "measures"
    calls = []

    def launch(cmd, **kwargs):
        config = json.loads(Path(cmd[cmd.index("-c")+1]).read_text())
        folder = Path(cmd[cmd.index("-s")+1])
        assert cmd[cmd.index("-p")+1] == "spp"
        assert config["n_workers"] == 1
        assert config["separator_workers"] == workers
        assert config["poly_simpl_tolerance"] == 0.001
        assert config["narrow_concavity_cutoff"] == [0.01, 0.01]
        assert config["min_item_separation"] is None
        assert config.get("max_strip_width") is None
        calls.append(config["prng_seed"])
        if len(calls) == 1:
            raise subprocess.TimeoutExpired(cmd, 61)
        x = 1 if len(calls) == 2 else 4
        (folder / "sol_instance.json").write_text(json.dumps({
            "solution": solve(pose(0, 0), pose(x, 0))}))
        return subprocess.CompletedProcess(cmd, 0)

    mock_engine(monkeypatch, launch)
    status = bench.main(["--engine", sys.executable, "--instances", str(src), "--seeds", "4,5",
                         "--budgets", "1", "--repeat", "2", "--out", str(out), *flags])
    assert status == 1
    assert calls == [4, 4, 5, 5]
    summary, = json.loads((out / "summary.json").read_text())
    assert (summary["valid"], summary["invalid"], summary["errors"]) == (2, 1, 1)
    assert summary["min_used_length"] == 6
    assert summary["valid_pct"] == 50
    assert summary["separator_workers"] == workers
    with (out / "runs.csv").open(newline="") as stream:
        rows = list(csv.DictReader(stream))
    assert [r["status"] for r in rows] == ["error", "invalid", "ok", "ok"]
    assert summary["total_wall_sec"] == pytest.approx(sum(float(r["wall_sec"]) for r in rows))
    bad = rows[1]
    assert bad["source_sha256"] == bench.digest(src.read_bytes())
    assert bad["solution_sha256"] == bench.digest((out / bad["run"] / "sol_instance.json").read_bytes())


def svg(group="bin_0", path="M0,0 L5,0 L5,3 L0,3 z"):
    return (f'<svg xmlns="http://www.w3.org/2000/svg"><g id="{group}">'
            f'<path d="{path}"/><title>unrelated 9999</title></g>'
            '<g id="items"><path d="M0,0 L88,0 L88,3 L0,3 z"/></g></svg>').encode()


def test_record_requires_the_correct_strip_outline():
    assert bench.reference_length(svg(), 3) == 5
    assert bench.reference_length(svg("container_0"), 3) == 5
    with pytest.raises(ValueError):
        bench.reference_length(svg(), 4)
    with pytest.raises(ValueError):
        bench.reference_length(svg("other"), 3)
    with pytest.raises(ValueError):
        bench.reference_length(svg(path="M0,0 L5,0 L6,3 L0,3 z"), 3)
    with pytest.raises(ValueError):
        bench.reference_length(b"<!DOCTYPE svg>" + svg(), 3)


def test_sparrow_records_and_gaps_exclude_continuous_and_failed_runs(tmp_path, monkeypatch):
    inputs = tmp_path / "data" / "input"
    records = tmp_path / "data" / "records"
    inputs.mkdir(parents=True)
    records.mkdir()
    (inputs / "gardeyn0_c.json").write_text("excluded")
    for name in bench.DISCRETE_INSTANCES:
        (inputs / f"{name}.json").write_text(json.dumps(dict(example(), name=name)))
        (records / f"final_best_{name}.svg").write_bytes(svg())

    def launch(cmd, **kwargs):
        folder = Path(cmd[cmd.index("-s")+1])
        case = json.loads(Path(cmd[cmd.index("-i")+1]).read_text())
        if case["name"] == "fu":
            raise OSError("failed to start")
        seed = json.loads(Path(cmd[cmd.index("-c")+1]).read_text())["prng_seed"]
        (folder / "sol_instance.json").write_text(json.dumps({
            "solution": solve(pose(0, 0), pose(seed, 0), width={1: 4, 2: 10, 6: 8}[seed])}))
        return subprocess.CompletedProcess(cmd, 0)

    mock_engine(monkeypatch, launch)
    out = tmp_path / "measures"
    status = bench.main(["--engine", sys.executable, "--sparrow-root", str(tmp_path),
                         "--seeds", "1,2,6", "--out", str(out)])
    assert status == 1
    groups = json.loads((out / "summary.json").read_text())
    assert len(groups) == 23
    for row in groups:
        assert row["reference_length"] == 5
        assert row["reference_sha256"] == bench.digest(svg())
        assert row["reference_density_pct"] == pytest.approx(100 * 4 / 15)
        if row["instance"] == "fu":
            assert row["valid_pct"] == 0 and row["errors"] == 3
            assert row["total_wall_sec"] >= 0
            assert row["best_reported_length_gap_pct"] is row["median_reported_length_gap_pct"] is None
        else:
            assert row["valid"] == 2 and row["invalid"] == 1
            assert row["min_used_length"] == 4 and row["median_used_length"] == 6
            assert row["min_reported_length"] == 8 and row["median_reported_length"] == 9
            assert row["best_reported_run"] != row["best_used_run"]
            assert row["best_reported_length_gap_pct"] == pytest.approx(60)
            assert row["median_reported_length_gap_pct"] == pytest.approx(80)
