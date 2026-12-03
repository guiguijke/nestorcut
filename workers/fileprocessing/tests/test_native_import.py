import io
from unittest.mock import patch

import ezdxf
import pytest

from core.extract_parts import extract_parts, import_canonical
from core.import_budget import ImportTooHeavy


def stored_drawing():
    doc = ezdxf.new()
    doc.header["$INSUNITS"] = 4
    msp = doc.modelspace()
    # An entity removed during preparation leaves a gap in real DXF handles.
    msp.delete_entity(msp.add_line((1, 0), (2, 0)))
    left = msp.add_circle((0, 0), 10)
    msp.delete_entity(msp.add_point((10, 0)))
    right = msp.add_circle((50, 0), 4)
    return doc, {left.dxf.handle, right.dxf.handle}


def test_native_import_and_extraction_use_stored_handles_including_gaps():
    drawing, handles = stored_drawing()
    parts = import_canonical(drawing, 0.01, 10000, 60)["parts"]
    assert {h for p in parts for h in p["handles"]} == handles
    for selected, data in zip(parts, extract_parts(drawing, parts, 0.01), strict=True):
        child = ezdxf.read(io.StringIO(data.decode("utf-8")))
        entity, = child.modelspace()
        source = drawing.entitydb[selected["handles"][0]]
        assert entity.dxftype() == "CIRCLE"
        assert entity.dxf.radius == source.dxf.radius
        assert entity.dxf.center == source.dxf.center


@pytest.mark.parametrize("old_units_header", [False, True])
def test_reopening_prepared_drawing_preserves_handles_for_nesting_and_split(monkeypatch, old_units_header):
    from core import main
    from ezdxf import recover
    from unittest.mock import MagicMock

    original = ezdxf.new()
    original.header["$INSUNITS"] = 4
    msp = original.modelspace()
    hatch = msp.add_hatch()
    hatch.paths.add_polyline_path([(0, 0), (1, 0), (1, 1)], is_closed=True)
    msp.add_circle((10, 0), 2)
    msp.add_circle((30, 0), 3)
    text = io.StringIO()
    original.write(text)
    stored = {main.user_dxf_bucket: text.getvalue().encode()}
    monkeypatch.setattr(main, "get_dek", lambda *args: None)
    monkeypatch.setattr(main, "db", MagicMock())
    valid_bucket = MagicMock()
    monkeypatch.setattr(main, "valid_dxf_bucket", valid_bucket)
    monkeypatch.setattr(main, "_drawing_cache", {})
    monkeypatch.setattr(main, "read_gridfs", lambda bucket, *args: stored[bucket])
    monkeypatch.setattr(main, "write_gridfs", lambda bucket, slug, data, *args: stored.update({bucket: data}))
    file = {"_id": 1, "slug": "canonical-handles", "ownerId": "owner"}
    main._make_dxf_copy(file)
    # The nesting worker reads this very copy using ezdxf.recover.
    nesting, _ = recover.read(io.BytesIO(stored[valid_bucket]))
    handles = {e.dxf.handle for e in nesting.modelspace().query("CIRCLE")}
    assert len(handles) == 2 and "2F" not in handles
    if old_units_header:
        nesting.header["$INSUNITS"] = 6
        text = io.StringIO()
        nesting.write(text)
        stored[valid_bucket] = text.getvalue().encode()
    reopened = main._getting_drawing(file)
    imported = import_canonical(reopened, 0.01, 10000, 60)["parts"]
    assert {h for p in imported for h in p["handles"]} == handles
    for selected, data in zip(imported, extract_parts(reopened, imported, 0.01), strict=True):
        source = nesting.entitydb[selected["handles"][0]]
        child, = ezdxf.read(io.StringIO(data.decode())).modelspace()
        assert child.dxf.center == source.dxf.center
        assert child.dxf.radius == source.dxf.radius


def test_native_entity_refusal_keeps_existing_worker_diagnostics():
    drawing, _ = stored_drawing()
    with pytest.raises(ImportTooHeavy) as refused:
        import_canonical(drawing, 0.01, 1, 60)
    assert refused.value.reason == "entities"
    assert refused.value.entity_count == 2
    assert refused.value.max_entities == 1


def test_native_process_timeout_uses_the_worker_time_refusal():
    import subprocess
    drawing, _ = stored_drawing()
    with patch("core.extract_parts.subprocess.run", side_effect=subprocess.TimeoutExpired("nest-import-cli", 3)):
        with pytest.raises(ImportTooHeavy) as refused:
            import_canonical(drawing, 0.01, 10000, 3)
    assert refused.value.reason == "time"
    assert refused.value.as_dict()["timeBudgetMs"] == 3000
