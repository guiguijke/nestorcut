"""Unlimited rectangular sheet supply through preparation, reports and exports."""
import io
from xml.etree import ElementTree

import ezdxf
import pytest

from test_sheet_file_names import FakeDb, FakeCollection, _pose, _sq, m
from core.residual import fill_residual_bands
from core.sheet_stock import effective_sheets, prioritize_alternatives, sheet_bins, solve_stock_variants


def sheet(size, count, unlimited=False):
    row = {"width": size, "height": size, "count": count}
    if unlimited:
        row["unlimited"] = True
    return row


def test_effective_stock_bounds_and_engine_costs():
    rows = [sheet(200, 17, True), sheet(50, 0), sheet(100, 4), sheet(100, 0, True)]
    effective = effective_sheets(rows)
    assert [r["count"] for r in effective] == [498, 0, 4, 498]
    assert rows[0]["count"] == 17
    bins, formats, new_bins = sheet_bins(effective, effective, 0)
    assert list(formats.values()) == [2, 2, 0, 3]
    assert [(b["stock"], b["cost"]) for b in bins] == [(1, 0), (3, 1), (498, 1600), (498, 400)]
    assert new_bins == {2, 3}
    assert effective_sheets([sheet(10, 1000), sheet(10, 0, True)])[1]["count"] == 1
    finite = [sheet(10, 0), sheet(50, 1)]
    assert effective_sheets(finite) is finite
    assert sheet_bins(finite, finite, 0)[2] is None


def test_delivered_ranking():
    options = [{}, {}, {}, {}, {}]
    scores = [(1, 0, 90, 1), (0, 120, 90, 1), (0, 90, 70, 1),
              (0, 90, 80, 2), (0, 90, 79.5, 1)]
    by_id = dict(zip(map(id, options), scores))
    prioritize_alternatives(options, by_id)
    assert [by_id[id(opt)] for opt in options] == [scores[i] for i in [4, 3, 2, 1, 0]]


def prepare_job(monkeypatch, rows, demand=3):
    doc = {"_id": "test", "slug": "stock", "ownerId": "owner", "projectSlug": "proj",
           "files": [{"slug": "sq", "count": demand, "rotations": [0.0]}],
           "params": {"sheets": rows, "space": 2.0, "timeBudgetSec": 3,
                      "alternativesCount": 1, "directions": ["left"], "vcores": 1}}
    monkeypatch.setenv("NEST_REVEAL_STEP_SEC", "0")
    monkeypatch.setattr(m, "db", FakeDb(nesting_jobs=FakeCollection([doc])))
    monkeypatch.setattr(m, "get_dek", lambda db, owner: None)
    source = ezdxf.new()
    poly = source.modelspace().add_lwpolyline(_sq(45)[:-1], close=True)
    item = {"id": 0, "file_slug": "sq", "coords": _sq(45), "holes": [],
            "handles": [poly.dxf.handle], "color": None, "count": demand, "rotations": [0.0]}
    item["_cutSource"] = {"parts": [{"coordinates": item["coords"], "holes": [], "handles": item["handles"]}], "tol": 0.01}
    monkeypatch.setattr(m, "convert_files_to_input_items", lambda files, dek, stats, **kw: [item])
    monkeypatch.setattr(m, "get_entities_from_dxf_file", lambda *args: (source, [poly]))
    exports = {}
    monkeypatch.setattr(m, "write_gridfs", lambda bucket, name, data, *args: exports.update({name: data}))
    return doc, exports


@pytest.mark.parametrize("stock_count,engine_ids,expected",
                         [(2, [2, 1, 0], ["stock", "stock", "new"]),
                          (0, [0, 0, 0], ["new", "new", "new"])])
def test_report_and_real_export(monkeypatch, stock_count, engine_ids, expected):
    rows = [sheet(120, 0, True), sheet(30, 0), sheet(100, stock_count)]
    doc, exports = prepare_job(monkeypatch, rows)
    from core.livedeco import LiveDecorator
    monkeypatch.setattr(LiveDecorator, "submit", lambda self, event: self._decorate(event))
    frames = []

    def fake_engine(instance, config, problem_type, **kwargs):
        sizes = [b["shape"]["data"]["outer"][1][0] for b in instance["bins"]]
        kwargs["on_event"]({"type": "layout", "stage": "bpp-search", "container_ids": engine_ids,
                            "items": [[0, rank, 0, sizes[i]/2, sizes[i]/2] for rank, i in enumerate(engine_ids)]})
        frames.append(doc["liveLayout"])
        layouts = [{"container_id": i, "placed_items": [_pose(sizes[i]/2, sizes[i]/2)]}
                   for i in engine_ids]
        return [{"bias": "left", "finish": {"sheet": 0},
                 "solution": {"layouts": layouts, "cost": 3}, "metrics": {}}]

    monkeypatch.setattr(m, "run_engine", fake_engine)
    m.nesting_process(doc)
    result = next(alt for alt in doc["alternatives"] if alt["strategy"] == "left")
    assert [s["supply"] for s in result["report"]["sheets"]] == expected
    assert result["finish"]["sheet"] == stock_count
    assert frames[0]["sheets"] == [[100, 100]] * stock_count + [[120, 120]] * (3 - stock_count)
    assert all(2*x == frames[0]["sheets"][rank][0] for _, rank, _, x, _ in frames[0]["items"])
    assert frames[0]["density"] == pytest.approx(3 * 90**2 / sum(w*h for w, h in frames[0]["sheets"]))
    for i, row in enumerate(result["report"]["sheets"]):
        width = 100 if expected[i] == "stock" else 120
        assert row["widthMm"] == width and row["partCount"] == 1
        dxf = result["dxf_files"][i]
        svg = result["svg_files"][i]
        assert dxf == f"stock_alt0_part_{i + 1}.dxf" and svg == dxf[:-3] + "svg"
        model = ezdxf.read(io.StringIO(exports[dxf].decode())).modelspace()
        outline, = model.query('LWPOLYLINE[layer=="BIN_BOUNDARY"]')
        assert max(x for x, y in outline.get_points("xy")) == width
        assert len(model.query('LWPOLYLINE[layer=="0"]')) == 1
        assert ElementTree.fromstring(exports[svg]).tag.endswith("svg")


def test_payload_ids_and_frames_with_reordered_same_length(monkeypatch):
    doc, _ = prepare_job(monkeypatch, [sheet(120, 0, True), sheet(30, 0), sheet(100, 2)])
    doc["params"].update(computeLocation="local", edgeDistance=3)
    m.nesting_process(doc)
    payload = doc["localPayload"]
    assert payload["containerMapBack"] == [[0, 2], [1, 2], [2, 0]]
    assert payload["stockPriority"] == {"unlimitedBins": [2]}
    assert [f["width"] for f in payload["sheetFrames"]] == [100, 100, 120]


def test_unused_stock_draws_from_new_and_stops_at_finite_count():
    # Three 20-mm squares on a new sheet. Only two finite 25-mm scraps exist.
    layouts = [{"container_id": 1, "placed_items": [_pose(12, 12), _pose(36, 12), _pose(60, 12)]}]
    items = [{"id": 0, "coords": _sq(10), "holes": [], "rotations": [0.0]}]
    moved = fill_residual_bands(layouts, items, {0: (25, 25), 1: (100, 100)}, 2,
                                new_bins={1}, stock_limits={0: 2})
    assert moved == 2
    assert [(l["container_id"], len(l["placed_items"])) for l in layouts] == [(1, 1), (0, 1), (0, 1)]
    for layout in layouts[1:]:
        x, y = layout["placed_items"][0]["transformation"]["translation"]
        assert 12 <= x <= 13 and 12 <= y <= 13


def test_both_recipes_keep_the_better_result_and_share_the_walk_limit():
    rows = effective_sheets([sheet(100, 2), sheet(100, 0, True)])
    bins, _, new = sheet_bins(rows, rows, 0)
    instance = {"bins": bins, "items": [{"id": 0, "shape": {"data": _sq(5)}}]}
    cfg = {"time_budget_sec": 12, "n_workers": 8, "prng_seed": 1, "biases": ["left"]}
    calls = []

    def run(inst, config, worker_offset=0):
        assert worker_offset == (4 if calls else 0)
        calls.append((config["n_workers"], [b["cost"] for b in inst["bins"]]))
        eid = 1 if len(calls) == 2 else 2
        return [{"bias": "left", "solution": {"layouts": [{"container_id": eid, "placed_items": [_pose(10, 10)]}]}}]

    best, = solve_stock_variants(instance, cfg, new, run)
    assert best["solution"]["layouts"][0]["container_id"] == 1
    assert calls == [(4, [0, 1, 200]), (4, [0, 0, 200])]
