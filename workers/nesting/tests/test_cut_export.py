import io
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import ezdxf
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
os.environ.setdefault("MONGO_URI", "mongodb://localhost:27017/nestorcut_tests_no_db")
from core import main
from core.placement import Transform
from worker_common.cut_sources import ExtractionMismatch, drawing_bytes, run_native


def fixture(monkeypatch):
    doc = ezdxf.new()
    doc.header["$INSUNITS"] = 4
    doc.layers.add("CUT", color=4, lineweight=30)
    parts = []
    for size, x, color in [(10, 0, 256), (5, 20, 2)]:
        ring = [(x, 0), (x + size, 0), (x + size, size), (x, size)]
        entity = doc.modelspace().add_lwpolyline(ring, close=True, dxfattribs={"layer": "CUT", "color": color})
        parts.append({"coordinates": ring + [ring[0]], "holes": [], "handles": [entity.dxf.handle]})
    monkeypatch.setattr(main, "get_entities_from_dxf_file", lambda *args: (doc, []))
    return parts, [{"id": 0, "file_slug": "part", "_cutSource": {"parts": parts, "tol": 0.01}}]


def plan(handles, x=0):
    return Transform("part", handles, x, 0, 0)


def prepare(items, placements):
    container = SimpleNamespace(transforms=placements)
    return main._prepare_cut_drawings(items, [({}, "alt", [container]), ({}, "other", [container])], "owner", None)


def test_export_selects_each_contour_and_rigid_block_exactly(monkeypatch):
    parts, items = fixture(monkeypatch)
    a, b = [p["handles"] for p in parts]
    placements = [plan(a), plan(b, 10), plan(a + b, 60), plan(a, 100)]
    calls = []
    extract = main.extract_cut_parts
    def counted(*args, **kwargs):
        calls.append(tuple(kwargs["pose_handles"]))
        return extract(*args, **kwargs)
    monkeypatch.setattr(main, "extract_cut_parts", counted)
    checked = prepare(items, placements)
    assert len(calls) == 3   # Four placements in each of two alternatives.
    result = main.build_part(placements, cut_drawings=checked)
    stream = io.StringIO()
    result.write(stream)
    result = ezdxf.read(io.StringIO(stream.getvalue()))
    layer = result.layers.get("CUT")
    assert (layer.color, layer.dxf.lineweight) == (4, 30)
    positions = sorted((min(x for x, y in e.get_points("xy")), e.dxf.color)
                       for e in result.modelspace().query('LWPOLYLINE[layer=="CUT"]'))
    assert positions == [(0, 256), (30, 2), (60, 256), (80, 2), (100, 256)]


def test_reversed_block_keeps_its_own_component_cut_order(monkeypatch):
    parts, items = fixture(monkeypatch)
    a, b = [p["handles"] for p in parts]
    placements = [plan(a + b), plan(b + a, 100)]
    doc = main.build_part(placements, cut_drawings=prepare(items, placements))
    assert [min(x for x, _ in e.get_points("xy")) for e in doc.modelspace().query("LWPOLYLINE")] == [0, 20, 120, 100]


@pytest.mark.parametrize("bad", ["empty", "unknown", "duplicate", "changed"])
def test_unverifiable_selection_stops_the_entire_batch(monkeypatch, bad):
    parts, items = fixture(monkeypatch)
    a, b = [p["handles"] for p in parts]
    handles = {"empty": [], "unknown": ["FFFF"], "duplicate": b + b, "changed": b}[bad]
    if bad == "changed":
        parts[1]["coordinates"][1] = (34, 0)
    with pytest.raises(ExtractionMismatch):
        prepare(items, [plan(a), plan(handles)])


def test_two_squares_export_only_the_used_span_of_a_long_line(monkeypatch):
    source = ezdxf.new()
    source.header["$INSUNITS"] = 4
    for start, end in [((-30, 0), (150, 0)), ((10, 0), (10, 10)),
                       ((10, 10), (0, 10)), ((0, 10), (0, 0))]:
        source.modelspace().add_line(start, end)
    imported = run_native(["--import-canonical", "0.01", "10000", "60000"], drawing_bytes(source), 60)
    imported.check_returncode()
    part, = json.loads(imported.stdout)["result"]["parts"]
    monkeypatch.setattr(main, "get_entities_from_dxf_file", lambda *args: (source, []))
    items = [{"id": 0, "file_slug": "part", "_cutSource": {"parts": [part], "tol": 0.01}}]
    placements = [plan(part["handles"], x=1), plan(part["handles"], x=25)]
    checked = prepare(items, placements)
    doc = main.build_part(placements, bin_width=50, bin_height=50, cut_drawings=checked)
    stream = io.StringIO()
    doc.write(stream)
    lines = list(ezdxf.read(io.StringIO(stream.getvalue())).modelspace().query("LINE"))
    assert len(lines) == 8
    assert [line.dxf.start.distance(line.dxf.end) for line in lines] == pytest.approx([10] * 8)


@pytest.mark.parametrize("stage, reason", [("validate", "cut_geometry_unverified"), ("save", "result_export_failed")])
def test_job_withholds_results_and_clears_previous_downloads_after_failure(monkeypatch, stage, reason):
    from test_sheet_stock import prepare_job, sheet
    job, exports = prepare_job(monkeypatch, [sheet(300, 1)], demand=1)
    job.update(alternatives=[{"dxf_files": ["previous"]}], dxf_files=["previous"], svg_files=["previous-svg"])
    placement = {"item_id": 0, "transformation": {"rotation": 0, "translation": [100, 100]}}
    monkeypatch.setattr(main, "run_engine", lambda *args, **kwargs: [
        {"bias": "left", "solution": {"layouts": [{"container_id": 0, "placed_items": [placement]}],
                                     "cost": 1}, "metrics": {}}])
    purged = []
    monkeypatch.setattr(main, "_discard_cut_outputs", lambda slug, owner: purged.append((slug, owner)))
    if stage == "validate":
        def timeout(*args):
            raise subprocess.TimeoutExpired("nest-import-cli", 60)
        monkeypatch.setattr(main, "_prepare_cut_drawings", timeout)
    else:
        def failed_write(*args):
            raise OSError("save interrupted")
        monkeypatch.setattr(main, "save_dxf_result", failed_write)
    with pytest.raises(main.UserFacingError):
        main.nesting_process(job)
    assert job["status"] == "error" and job["errorCode"] == reason
    assert not exports and purged == [(job["slug"], job["ownerId"])]
    assert not any(key in job for key in ("alternatives", "dxf_files", "svg_files"))
