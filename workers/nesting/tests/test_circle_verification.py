import math
import sys
from pathlib import Path

import ezdxf
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent.parent / "common"))

from core.circle_verification import (
    circle_spacing_margin,
    circular_parts_by_item,
    touching_circle_layouts,
    verify_circle_clearance,
)
from core.placement import ResultContainer, Transform


def _ring(entity):
    return [(v.x, v.y) for v in entity.flattening(0.01)]


def test_native_reserve_covers_both_circle_chords_at_import_tolerance():
    circle = ezdxf.new().modelspace().add_circle((2, -5), 8.5)
    coords = [(v.x, v.y) for v in circle.flattening(0.1)]
    item = {"id": 0, "file_slug": "disk", "coords": coords, "handles": [circle.dxf.handle]}
    parts = circular_parts_by_item([item], lambda *_: [circle])
    sagitta = 8.5 * (1 - math.cos(math.pi / (len(coords) - 1)))
    assert 0.08 < sagitta < 0.1
    assert parts[0][0].chord_gap == pytest.approx(sagitta, abs=1e-6)
    assert circle_spacing_margin(parts, 0.02, 200) > 2 * sagitta


def _measure(items, entities_by_file, placements, requested=0.0, measured=0.1):
    parts = circular_parts_by_item(items, lambda slug, handles: [
        e for e in entities_by_file[slug] if e.dxf.handle in handles
    ])
    before = {"overlapFree": True, "spacingOk": True, "smallestGapMm": measured}
    return verify_circle_clearance(
        before, [ResultContainer(1, placements, 100, 100)], parts, requested)


@pytest.mark.parametrize(("offset", "overlap"), [(4.0, False), (4.02, True)])
def test_circle_inside_exact_circular_hole(offset, overlap):
    msp = ezdxf.new().modelspace()
    outer = msp.add_circle((0, 0), 12)
    hole = msp.add_circle((1, 0), 6)
    disk = msp.add_circle((0, 0), 2)
    items = [
        {"id": 0, "file_slug": "annulus", "coords": _ring(outer), "holes": [_ring(hole)],
         "handles": [outer.dxf.handle, hole.dxf.handle]},
        {"id": 1, "file_slug": "disk", "coords": _ring(disk), "holes": [], "handles": [disk.dxf.handle]},
    ]
    poses = [
        Transform("annulus", items[0]["handles"], 50, 50, math.pi / 2, item_id=0),
        Transform("disk", items[1]["handles"], 50, 51 + offset, 0, item_id=1),
    ]
    result = _measure(items, {"annulus": [outer, hole], "disk": [disk]}, poses)
    assert result["overlapFree"] is not overlap
    assert result["smallestGapMm"] == 0
    if overlap:
        assert result["circleOverlap"]["gapMm"] == pytest.approx(-0.02)


@pytest.mark.parametrize("old_polygon", [False, True])
def test_unknown_hole_keeps_polygon_clearance(old_polygon):
    msp = ezdxf.new().modelspace()
    host = msp.add_circle((0, 0), 12)
    disk = msp.add_circle((0, 0), 2)
    host_entities = [host]
    holes = [[[-3, -3], [-3, 3], [3, 3], [3, -3], [-3, -3]]]
    if old_polygon:
        host_entities.append(msp.add_circle((0, 0), 3))
        holes = []
    items = [
        {"id": 0, "file_slug": "host", "coords": _ring(host), "holes": holes,
         "handles": [e.dxf.handle for e in host_entities]},
        {"id": 1, "file_slug": "disk", "coords": _ring(disk), "holes": [], "handles": [disk.dxf.handle]},
    ]
    poses = [
        Transform(item["file_slug"], item["handles"], 50, 50, 0, item_id=item["id"])
        for item in items
    ]
    result = _measure(items, {"host": host_entities, "disk": [disk]}, poses)
    assert result == {"overlapFree": True, "spacingOk": True, "smallestGapMm": 0.1}


def test_block_disc_uses_exported_handle_and_mirrored_ocs():
    msp = ezdxf.new().modelspace()
    disc = msp.add_circle((5, 0), 8.5, dxfattribs={"extrusion": (0, 0, -1)})
    ornament = msp.add_circle((0, 0), 8.5)
    handle = disc.dxf.handle
    item = {
        "id": 0, "file_slug": "block", "handles": [handle, ornament.dxf.handle],
        "block": {"parts": 2}, "_blockPartHandles": [[handle], [ornament.dxf.handle]],
        "blockParts": [{"coords": _ring(disc)}, {"coords": [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]}],
    }
    poses = [
        Transform("block", item["handles"], 25, 40, math.pi, item_id=0),
        Transform("block", item["handles"], 51.98, 40, 0, item_id=0),
    ]
    assert _measure([item], {"block": [disc, ornament]}, poses)["overlapFree"] is False
    poses[1].handles = [ornament.dxf.handle]
    assert _measure([item], {"block": [disc, ornament]}, poses)["overlapFree"] is True


def test_circle_clearance_uses_requested_spacing():
    doc = ezdxf.new()
    circle = doc.modelspace().add_circle((0, 0), 8.5)
    handles = [circle.dxf.handle]
    item = {"id": 0, "file_slug": "disk", "coords": _ring(circle), "holes": [], "handles": handles}
    poses = [Transform("disk", handles, x, 35, 0, item_id=0) for x in (35, 52.05)]
    result = _measure([item], {"disk": [circle]}, poses, requested=0.1)
    assert result == {"overlapFree": True, "spacingOk": False, "smallestGapMm": 0.05}


def test_tangent_grid_uses_declared_stock_and_keeps_rotation():
    doc = ezdxf.new()
    circle = doc.modelspace().add_circle((3, -1), 8.5)
    item = {"id": 0, "file_slug": "disk", "coords": _ring(circle), "holes": [],
            "handles": [circle.dxf.handle], "count": 3, "rotations": [90]}
    parts = circular_parts_by_item([item], lambda *_: [circle])
    assert touching_circle_layouts([item], parts, [(0, 17, 34, 1)]) is None
    plans = touching_circle_layouts([item], parts, [(0, 17, 34, 1), (1, 17, 17, 1)])
    assert [layout["container_id"] for layout in plans] == [0, 1]
    assert [len(layout["placed_items"]) for layout in plans] == [2, 1]
    first = plans[0]["placed_items"][0]["transformation"]
    assert first["rotation"] == 90
    assert first["translation"] == pytest.approx([7.5, 5.5])
