"""True DXF circular paths at a line contact, before chord tessellation and noding."""
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
import math

from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon, box


CONTACT = 0.00025  # (JOIN_STEPS + 0.5) * 1e-4 mm, as in nest-import


@dataclass(slots=True)
class CircularPath:
    center: tuple[float, float]
    radius: float
    start: float
    sweep: float
    sign: int
    handle: str
    full: bool

    @classmethod
    def from_entity(cls, entity, line):
        normal = entity.dxf.extrusion
        radius = abs(float(entity.dxf.radius))
        if abs(normal.x) > 1e-12 or abs(normal.y) > 1e-12 or radius <= CONTACT:
            return None  # An inclined circle projects to an ellipse.
        center = entity.ocs().to_wcs(entity.dxf.center)
        xy = (center.x, center.y)
        x, y = line.coords[0]
        start = math.atan2(y - center.y, x - center.x)
        full = entity.dxftype() == "CIRCLE"
        sweep = (math.tau if full else
                 math.radians((entity.dxf.end_angle - entity.dxf.start_angle) % 360 or 360))
        return cls(xy, radius, start, sweep, 1 if normal.z > 0 else -1, entity.dxf.handle, full)

    def offset(self, xy):
        x, y = xy
        angle = math.atan2(y - self.center[1], x - self.center[0])
        return (self.sign * (angle - self.start)) % math.tau

    def crossed(self, a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        cx, cy = self.center[0] - a[0], self.center[1] - a[1]
        length = math.hypot(dx, dy)
        if not length:
            return False
        along = (dx * cx + dy * cy) / length
        return (abs(dx * cy - dy * cx) <= CONTACT * length
                and min(along, length - along) >= self.radius - CONTACT)


def insert_contacts(linework, curves, lines, deadline):
    """Keep tessellated copies coincident, and return source diameter candidates."""
    if not curves or not lines:
        return {}
    entries = list(curves.items())
    bounds = []
    for _, curve in entries:
        x, y = curve.center
        r = curve.radius + CONTACT
        bounds.append(box(x - r, y - r, x + r, y + r))
    tree = STRtree(bounds)
    contacts = defaultdict(set)
    axes = defaultdict(list)
    for j, (index, handle) in enumerate(lines.items()):
        if deadline is not None:
            deadline.check(j)
        line = linework[index]
        a, b = line.coords
        for xy in (a, b):
            matches = []
            for n, k in enumerate(tree.query(Point(xy))):
                if deadline is not None:
                    deadline.check(n)
                i, curve = entries[k]
                error = abs(math.dist(xy, curve.center) - curve.radius)
                angle = curve.offset(xy)
                if error <= CONTACT and 0 < angle < curve.sweep:
                    matches.append((error, i, curve))
            if matches:
                nearest = min(matches, key=lambda match: (match[0], match[1]))[2]
                for _, i, curve in matches:
                    if (curve.center, curve.radius) == (nearest.center, nearest.radius):
                        contacts[i].add(xy)
        for n, k in enumerate(tree.query(line)):
            if deadline is not None:
                deadline.check(n)
            _, curve = entries[k]
            if curve.full and curve.crossed(a, b):
                axes[curve.handle].append((handle, curve))
    for i, points in contacts.items():
        curve = curves[i]
        coords = list(linework[i].coords)
        # A near-duplicate closing sample has angle 2π even if atan2 rounded it to zero.
        angles = [0.0]
        for xy in coords[1:-1]:
            offset = curve.offset(xy)
            angles.append(curve.sweep if offset < angles[-1] else offset)
        angles.append(curve.sweep)
        groups = defaultdict(list)
        for p in sorted(points, key=lambda xy: (curve.offset(xy), xy)):
            k = min(len(coords) - 2, bisect_right(angles, curve.offset(p)) - 1)
            if all(tuple(round(v, 4) for v in p) != tuple(round(v, 4) for v in q)
                   for q in (coords[k], coords[k + 1])):
                groups[k].append(p)
        path = [xy for k, p in enumerate(coords) for xy in (p, *groups.get(k, ()))]
        linework[i] = LineString(path)
    return axes


def _is_circle(ring, curve, tolerance):
    points = list(ring.coords)
    return (Polygon(ring).contains(Point(curve.center))
            and all(abs(math.dist(p, curve.center) - curve.radius) <= CONTACT for p in points)
            and all(curve.radius - math.dist(((a[0]+b[0])/2, (a[1]+b[1])/2), curve.center)
                    <= tolerance + CONTACT for a, b in zip(points, points[1:])))


def recover_diameter_holes(parts, candidates, tolerance, reassemble, deadline):
    """Omit a diameter only if every other cut survives reassembly of its host."""
    for i, part in enumerate(parts):
        if deadline is not None:
            deadline.check(i)
        minx, miny, maxx, maxy = part.geometry.bounds
        axes = defaultdict(list)
        for handle in part.handles:
            for line, circle in candidates.get(handle, ()):
                if 2 * circle.radius < min(maxx - minx, maxy - miny) - CONTACT:
                    axes[line].append(circle)
        # A second pass restores any line that turned out to cross a standalone disk.
        for _ in range(2):
            if not axes:
                break
            keep = [h for h in part.handles if h not in axes]
            rebuilt = reassemble(keep)
            if len(rebuilt) != 1 or set(rebuilt[0].handles) != set(keep):
                break
            other = rebuilt[0].geometry
            if part.geometry.exterior.hausdorff_distance(other.exterior) > CONTACT:
                break
            confirmed = {line: [c for c in circles if any(_is_circle(h, c, tolerance)
                                                           for h in other.interiors)]
                         for line, circles in axes.items()}
            confirmed = {line: circles for line, circles in confirmed.items() if circles}
            if confirmed.keys() != axes.keys():
                axes = confirmed
                continue
            circles = [c for group in confirmed.values() for c in group]
            def covered(ring, remaining):
                return (any(ring.hausdorff_distance(other_ring) <= CONTACT for other_ring in remaining)
                        or any(_is_circle(ring, c, tolerance) for c in circles))
            if (all(covered(h, other.interiors) for h in part.geometry.interiors)
                    and all(covered(h, part.geometry.interiors) for h in other.interiors)):
                part.geometry = Polygon(part.geometry.exterior, list(other.interiors))
                part.handles = keep
            break
