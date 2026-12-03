import io

import ezdxf
import pytest

from test_cut_export import main, plan, prepare


def test_stored_entity_styles_survive_clipping_and_writing_a_sheet(monkeypatch):
    source = ezdxf.new()
    # Older validDxf copies may declare meters while their coordinates are mm.
    source.header["$INSUNITS"] = 6
    source.linetypes.add("SHOP_DASH", pattern=[4., 3., -1.], description="Three on, one off")
    source.layers.add("CUT", color=5)
    source.layers.add("NC_STYLE_0", color=4, lineweight=30)
    space = source.modelspace()
    bottom = space.add_line((-100, 0), (100, 0), dxfattribs={
        "layer": "CUT", "color": 2, "true_color": 0x123456,
        "linetype": "SHOP_DASH", "lineweight": 70, "ltscale": 1.75,
    })
    sides = [space.add_line(start, end, dxfattribs={"layer": "NC_STYLE_0"}) for start, end in [
        ((10, 0), (10, 10)), ((10, 10), (0, 10)), ((0, 10), (0, 0)),
    ]]
    handles = [e.dxf.handle for e in [bottom, *sides]]
    part = {"coordinates": [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
            "holes": [], "handles": handles}
    items = [{"id": 0, "file_slug": "part", "_cutSource": {"parts": [part], "tol": .01}}]
    monkeypatch.setattr(main, "get_entities_from_dxf_file", lambda *args: (source, []))
    poses = [plan(handles, 20)]
    checked = prepare(items, poses)
    result = main.build_part(poses, cut_drawings=checked)
    stream = io.StringIO()
    result.write(stream)
    delivered = ezdxf.read(io.StringIO(stream.getvalue()))

    clipped, = delivered.modelspace().query('LINE[layer=="CUT"]')
    assert clipped.dxf.start.distance(clipped.dxf.end) == pytest.approx(10.)
    assert clipped.graphic_properties() == bottom.graphic_properties()
    assert delivered.linetypes.get("SHOP_DASH").dxf.description == "Three on, one off"
    by_layer = list(delivered.modelspace().query('LINE[layer=="NC_STYLE_0"]'))
    assert len(by_layer) == 3
    assert all(e.graphic_properties() == sides[0].graphic_properties() for e in by_layer)
    assert delivered.layers.get("NC_STYLE_0").dxf.lineweight == 30
    assert {layer.dxf.name for layer in delivered.layers} == {"0", "Defpoints", "CUT", "NC_STYLE_0"}
    assert source.header["$INSUNITS"] == 6 and bottom.dxf.layer == "CUT"
