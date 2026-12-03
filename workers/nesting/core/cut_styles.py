"""Carry original entity display properties across native cut validation."""
import io

import ezdxf
from ezdxf.entities import DXFGraphic

from worker_common.cut_sources import ExtractionMismatch, drawing_bytes


def cut_source_bytes(drawing):
    source = drawing_bytes(drawing)
    styled = any(
        entity.graphic_properties().keys() - {"layer", "color"}
        for entity in drawing.modelspace() if isinstance(entity, DXFGraphic)
    )
    if not styled and drawing.header.get("$INSUNITS") == 4:
        return source, {}

    # Work on a private copy. The original, including its tables and entity
    # attributes, remains available to other uses of the drawing cache.
    working = ezdxf.read(io.StringIO(source.decode("utf-8")))
    working.header["$INSUNITS"] = 4  # Stored coordinates already are mm.
    styles = {}
    if styled:
        tags = {}
        for entity in working.modelspace():
            if not isinstance(entity, DXFGraphic):
                continue
            properties = entity.graphic_properties()
            properties.setdefault("layer", entity.dxf.layer)
            key = tuple(sorted(properties.items()))
            if key not in tags:
                tag = f"NC_STYLE_{len(tags)}"
                tags[key] = tag
                styles[tag] = properties
            # Every emitted primitive inherits its source layer, even when
            # clipped or restored from a different source LINE. Tag *all*
            # drawable entities so a real layer with this name is harmless.
            entity.dxf.layer = tags[key]
    return drawing_bytes(working), styles


def restore_cut_styles(entities, styles):
    if styles:
        for entity in entities:
            properties = styles.get(entity.dxf.layer)
            if properties is None:
                raise ExtractionMismatch("part_extraction_mismatch")
            entity.update_dxf_attribs(properties)
