import math
import sys
from pathlib import Path

import ezdxf
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
from core.geometry.build_geometry import build_geometry


@pytest.mark.parametrize("tol", [0.01, 0.1])
@pytest.mark.parametrize("ends", [((35,40),(65,40)), ((0,40),(100,40)), ((-5,40),(105,40)),
                                  ((0,0),(100,80))])
def test_diameter_through_a_hole(tol, ends):
    doc = ezdxf.new()
    msp = doc.modelspace()
    frame = msp.add_lwpolyline([(0,0),(100,0),(100,80),(0,80)], close=True)
    circle = msp.add_circle((50,40),15)
    axis = msp.add_line(*ends)
    stats = {"skipped": {}}
    part, = build_geometry(doc, tol, stats=stats)
    assert len(part.geometry.interiors) == 1
    assert part.geometry.area == pytest.approx(8000 - math.pi * 15**2, abs=2*math.pi*15*tol)
    assert part.handles == [frame.dxf.handle, circle.dxf.handle]
    assert part.to_mongo_dict()["handles"] == [frame.dxf.handle, circle.dxf.handle]
    assert stats["uncut"] == {"LINE": 1}
    assert doc.entitydb[axis.dxf.handle].dxftype() == "LINE"


@pytest.mark.parametrize("gap", [0, 0.0006, 0.006])
@pytest.mark.parametrize("tol", [0.01, 0.1])
@pytest.mark.parametrize("copies", [1, 2])
def test_tab_touches_true_circle_or_leaves_real_gap(copies, tol, gap):
    doc = ezdxf.new()
    msp = doc.modelspace()
    for _ in range(copies):
        msp.add_circle((0,0),20)
    y = math.sqrt(396) + gap
    for a,b in [((-2,y),(-2,40)),((-2,40),(2,40)),((2,40),(2,y))]:
        msp.add_line(a,b)
    part, = build_geometry(doc, tol)
    assert len(part.geometry.interiors) == 0
    assert part.geometry.bounds[3] == pytest.approx(40 if not gap else 20, abs=tol)
    reference = 400*math.pi + (4*(40-math.sqrt(396))-400*math.asin(0.1)+2*math.sqrt(396) if not gap else 0)
    assert part.geometry.area == pytest.approx(reference, abs=2*math.pi*20*tol)


def test_disk_keeps_its_diameter_and_open_mark():
    doc = ezdxf.new()
    msp = doc.modelspace()
    circle = msp.add_circle((0,0),20)
    axis = msp.add_line((-20,0),(20,0))
    stats = {"skipped": {}}
    part, = build_geometry(doc, .01, stats=stats)
    assert set(part.handles) == {axis.dxf.handle, circle.dxf.handle}
    assert not part.geometry.interiors
    assert not stats["uncut"]


@pytest.mark.parametrize("tol", [0.01, 0.1])
def test_shared_diameter_keeps_both_frames_and_their_other_cuts(tol):
    doc = ezdxf.new()
    msp = doc.modelspace()
    expected = []
    for x in (0, 150):
        frame = msp.add_lwpolyline([(x,0),(x+100,0),(x+100,80),(x,80)], close=True)
        circle = msp.add_circle((x+50,40),15)
        square = msp.add_lwpolyline([(x+5,5),(x+10,5),(x+10,10),(x+5,10)], close=True)
        expected.append({frame.dxf.handle, circle.dxf.handle, square.dxf.handle})
    msp.add_line((-10,40),(260,40))
    stats = {"skipped": {}}
    parts = sorted(build_geometry(doc, tol, stats=stats), key=lambda p:p.geometry.bounds)
    assert [set(p.handles) for p in parts] == expected
    assert [len(p.geometry.interiors) for p in parts] == [2,2]
    assert stats["uncut"] == {"LINE": 1}


@pytest.mark.parametrize("tol", [0.01, 0.1])
@pytest.mark.parametrize("upper", [False, True])
def test_arc_joins_lines_only_within_its_angular_sweep(upper, tol):
    doc = ezdxf.new()
    msp = doc.modelspace()
    msp.add_arc((0,0),20,0 if upper else 180,180 if upper else 360)
    msp.add_line((-20,0),(20,0))
    y = -math.sqrt(396)
    for a,b in [((-2,y),(-2,-40)),((-2,-40),(2,-40)),((2,-40),(2,y))]:
        msp.add_line(a,b)
    part, = build_geometry(doc, tol)
    assert part.geometry.bounds[1] == pytest.approx(0 if upper else -40, abs=1e-4)
