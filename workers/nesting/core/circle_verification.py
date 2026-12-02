"""Use the exported DXF circles to complement polygonal layout verification."""

import math
import struct
from collections import defaultdict
from dataclasses import dataclass
from itertools import chain, repeat

from shapely.geometry import Point, Polygon, box
from shapely.strtree import STRtree

_RADIAL_MATCH_MM = 0.0002
# The input can be flattened at 0.1 mm, then simplified by up to 0.05 mm.
_MIN_SAGITTA_MM = 0.15


@dataclass(frozen=True)
class Circle:
    x: float
    y: float
    r: float


@dataclass(frozen=True)
class CircularContour:
    handle: str
    circle: Circle


@dataclass(frozen=True)
class CircularPart:
    outer: CircularContour
    holes: tuple[CircularContour | None, ...]
    chord_gap: float = 0.0


def _dxf_circle(entity):
    if entity.dxftype() != "CIRCLE":
        return None
    normal = entity.dxf.extrusion
    if normal.x != 0 or normal.y != 0 or not math.isfinite(normal.z) or normal.z == 0:
        return None
    center = entity.ocs().to_wcs(entity.dxf.center)
    radius = entity.dxf.radius
    if radius > 0 and all(map(math.isfinite, (center.x, center.y, radius))):
        return CircularContour(entity.dxf.handle, Circle(center.x, center.y, radius))
    return None


def _matches_ring(circle, ring):
    if len(ring) < 5:
        return False
    x, y, radius = circle.x, circle.y, circle.r
    if not all(abs(math.hypot(px - x, py - y) - radius) <= _RADIAL_MATCH_MM for px, py in ring):
        return False
    angles = sorted(math.atan2(py - y, px - x) for px, py in ring)
    gap = max(angles[0] + math.tau - angles[-1],
              max(b - a for a, b in zip(angles, angles[1:])))
    sagitta = radius * (1 - math.cos(gap / 2))
    return gap < math.pi / 2 - 1e-14 and sagitta <= max(_MIN_SAGITTA_MM, radius / 100)


def circular_parts_by_item(items, read_entities):
    """Resolve the same sources and handles as the exporter, one scan per file."""
    bodies_by_file = defaultdict(list)
    handles_by_file = defaultdict(set)
    for item in items:
        slug = item.get("file_slug")
        if not slug:
            continue
        bodies = item.get("blockParts")
        if bodies:
            body_handles = item.get("_blockPartHandles") or [()] * len(bodies)
        else:
            bodies, body_handles = [item], [item.get("handles")]
        for body, handles in zip(bodies, body_handles):
            if not handles or len({tuple(p) for p in body["coords"]}) < 5:
                continue
            bodies_by_file[slug].append((item["id"], body, handles))
            handles_by_file[slug].update(handles)

    parts = defaultdict(list)
    for slug, bodies in bodies_by_file.items():
        entities = {}
        for entity in read_entities(slug, handles_by_file[slug]):
            contour = _dxf_circle(entity)
            if contour:
                entities[contour.handle] = contour
        for item_id, body, handles in bodies:
            contours = [entities[h] for h in handles if h in entities]

            def matching(ring):
                return next((c for c in contours if _matches_ring(c.circle, ring)), None)

            outer = matching(body["coords"])
            if outer:
                holes = tuple(matching(ring) for ring in body.get("holes") or [])
                matched = {c.handle for c in (outer, *holes) if c is not None}
                if None not in holes and any(
                    c.handle not in matched
                    and math.hypot(c.circle.x - outer.circle.x, c.circle.y - outer.circle.y) + c.circle.r
                    <= outer.circle.r + _RADIAL_MATCH_MM
                    for c in contours
                ):
                    # Les anciens polygones peuvent omettre un cercle intérieur exporté.
                    holes += (None,)
                circle = outer.circle
                # The native solver imports its polygon vertices as f32.
                coords = [struct.unpack("ff", struct.pack("ff", x, y)) for x, y in body["coords"]]
                distance = Point(circle.x, circle.y).distance(Polygon(coords).exterior)
                parts[item_id].append(CircularPart(outer, holes, max(0.0, circle.r - distance)))
    return dict(parts)


def circle_spacing_margin(parts, ordinary, sheet_extent):
    circles = [part for bodies in parts.values() for part in bodies]
    extent = max(sheet_extent, 1.0, *(max(abs(p.outer.circle.x), abs(p.outer.circle.y))
                                       + p.outer.circle.r for p in circles))
    # Two chord deficits, f32 translation rounding and the engine's 1% slack.
    reserve = max(ordinary, 2 * max(p.chord_gap for p in circles))
    return (reserve + 0.002 + extent * 2**-21) / 0.99


def _placed_parts(container, parts):
    for pose, transform in enumerate(container.transforms):
        shapes = parts.get(transform.item_id)
        if not shapes:
            continue
        handles = set(transform.handles or [])
        cs, sn = math.cos(transform.angle), math.sin(transform.angle)

        def place(contour):
            if contour is None or contour.handle not in handles:
                return None
            c = contour.circle
            return Circle(cs * c.x - sn * c.y + transform.x,
                          sn * c.x + cs * c.y + transform.y, c.r)

        for shape in shapes:
            outer = place(shape.outer)
            if outer:
                yield pose, outer, tuple(place(hole) for hole in shape.holes)


def _pair_gap(first, second):
    a, b = first[1], second[1]
    d = math.hypot(a.x - b.x, a.y - b.y)
    external = d - a.r - b.r
    eps = max(1e-9, 16 * max(map(math.ulp, (a.x, a.y, a.r, b.x, b.y, b.r))))
    if external >= -eps:
        return max(0.0, external)
    if d > abs(a.r - b.r) + eps or (d <= eps and abs(a.r - b.r) <= eps):
        return external
    part, host = (first, second) if a.r < b.r else (second, first)
    inner = part[1]
    clearances = [h.r - inner.r - math.hypot(h.x - inner.x, h.y - inner.y)
                  for h in host[2] if h is not None]
    clearance = max(clearances, default=external)
    if clearance >= -eps:
        return max(0.0, clearance)
    # A non-circular or unmatched hole may contain the part. Keep the polygonal verdict.
    return None if None in host[2] else clearance


def _aabb(circle, padding=0.0):
    r = circle.r + padding
    return box(circle.x - r, circle.y - r, circle.x + r, circle.y + r)


def verify_circle_clearance(report, containers, circular_parts, requested_space):
    """Only override a pairwise verdict when the original circles prove it."""
    if not circular_parts:
        return report
    measured = report["smallestGapMm"]
    search = max(0.0, measured if measured is not None else requested_space)
    minimum = math.inf
    for sheet in containers:
        parts = list(_placed_parts(sheet, circular_parts))
        if len(parts) < 2:
            continue
        tree = STRtree([_aabb(circle) for _, circle, _ in parts])
        for i, first in enumerate(parts):
            for j in tree.query(_aabb(first[1], min(search, minimum))):
                if j <= i:
                    continue
                second = parts[j]
                gap = _pair_gap(first, second)
                if gap is None:
                    continue
                if gap < 0:
                    return {**report, "overlapFree": False, "spacingOk": False,
                            "smallestGapMm": 0.0,
                            "circleOverlap": {"sheet": sheet.container_id,
                                              "poses": [first[0], second[0]], "gapMm": gap}}
                minimum = min(minimum, gap)
    if minimum < math.inf:
        report = dict(report)
        if measured is not None:
            report["smallestGapMm"] = min(measured, round(minimum, 3))
        if minimum < requested_space - 0.01:
            report["spacingOk"] = False
    return report


def verify_tangent_grid_edges(report, containers, circular_parts):
    """Verify the grid's sheet edges against its exact CIRCLEs."""
    clearance = math.inf
    for sheet in containers:
        parts = list(_placed_parts(sheet, circular_parts))
        if len(parts) != len(sheet.transforms):
            return {**report, "insideSheet": False}
        width, height = sheet.bin_width, sheet.bin_height
        for _, c, _ in parts:
            gap = min(c.x, c.y, width - c.x, height - c.y) - c.r
            eps = max(1e-9, 16 * max(map(math.ulp, (c.x, c.y, c.r, width, height))))
            if gap < -eps:
                return {**report, "insideSheet": False}
            clearance = min(clearance, max(0.0, gap))
    measured = report["smallestGapMm"]
    return {**report, "insideSheet": True,
            "smallestGapMm": min(measured, round(clearance, 3)) if measured is not None else None}


def touching_circle_layouts(items, circular_parts, sheet_stock):
    """A complete tangent grid for equal solid disks, only if it fits declared stock."""
    groups = []
    radius = None
    for item in items:
        count = item.get("count") or 0
        if count <= 0:
            continue
        parts = circular_parts.get(item["id"], [])
        if item.get("block") or item.get("holes") or len(parts) != 1 or len(item.get("handles") or []) != 1:
            return None
        circle = parts[0].outer.circle
        if radius is not None and radius != circle.r:
            return None
        radius = circle.r
        rotation = (item.get("rotations") or [0.0])[0]
        angle = math.radians(rotation)
        cs, sn = math.cos(angle), math.sin(angle)
        center = (cs * circle.x - sn * circle.y, sn * circle.x + cs * circle.y)
        groups.append((count, item["id"], rotation, center))

    remaining = sum(group[0] for group in groups)
    if not remaining:
        return None
    parts = chain.from_iterable(repeat(group[1:], group[0]) for group in groups)
    diameter = 2 * radius

    def slots(length):
        ratio = length / diameter
        return math.floor(ratio + 2 * math.ulp(ratio))

    layouts = []
    for bin_id, width, height, stock in sheet_stock:
        rows = slots(height)
        capacity = slots(width) * rows
        if not capacity:
            continue
        for _ in range(stock):
            placed = []
            for i in range(min(remaining, capacity)):
                item_id, rotation, (cx, cy) = next(parts)
                x = radius + (i // rows) * diameter
                y = radius + (i % rows) * diameter
                placed.append({"item_id": item_id, "transformation": {
                    "rotation": rotation, "translation": [x - cx, y - cy],
                }})
            layouts.append({"container_id": bin_id, "placed_items": placed})
            remaining -= len(placed)
            if remaining == 0:
                return layouts
    return None
