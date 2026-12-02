//! A LINE on the diameter of a closed hole can divide the graph into four
//! faces at the same depth. Reassemble the affected part without that line
//! and accept the hole only when every other cut and handle is accounted for.
use super::{
    build_parts_stats_until, collect_linework_until, cross, dist2, point_in_ring, sub,
    AssemblyStats, BboxGrid, Pt, ARC_CONTACT_MM,
};
use crate::{
    budget::{Deadline, Expired},
    dxf::flatten::Primitive,
    Part,
};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy)]
struct Circle {
    center: Pt,
    radius: f64,
}

impl Circle {
    fn crossed_on_diameter(self, a: Pt, b: Pt) -> bool {
        let ab = sub(b, a);
        let ac = sub(self.center, a);
        let length = dist2(a, b).sqrt();
        if length == 0.0 {
            return false;
        }
        let along = (ab[0] * ac[0] + ab[1] * ac[1]) / length;
        cross(ab, ac).abs() <= ARC_CONTACT_MM * length
            && along + ARC_CONTACT_MM >= self.radius
            && length - along + ARC_CONTACT_MM >= self.radius
    }

    fn matches_hole(self, ring: &[Pt], tol: f64) -> bool {
        // A semicircle or inscribed polygon is not the full source circle:
        // the centre must be inside and each chord within tessellation error.
        point_in_ring(self.center, ring)
            && ring.windows(2).all(|s| {
                let mid = [(s[0][0] + s[1][0]) / 2.0, (s[0][1] + s[1][1]) / 2.0];
                (dist2(s[0], self.center).sqrt() - self.radius).abs() <= ARC_CONTACT_MM
                    && self.radius - dist2(mid, self.center).sqrt() <= tol + ARC_CONTACT_MM
            })
    }
}

// Remove subdivisions of a straight edge introduced by intersections; keep
// the cyclic order. This compares the outline, not just its bbox and area.
fn outline_key(ring: &[Pt]) -> Vec<(u64, u64)> {
    let n = ring.len() - usize::from(ring.len() > 1 && ring.first() == ring.last());
    let mut keys = Vec::new();
    for i in 0..n {
        let a = ring[(i + n - 1) % n];
        let b = ring[i];
        let c = ring[(i + 1) % n];
        let ac = sub(c, a);
        let ab = sub(b, a);
        let dot = ab[0] * ac[0] + ab[1] * ac[1];
        if dot > 0.0
            && dot < dist2(a, c)
            && cross(ac, ab).abs() <= ARC_CONTACT_MM * dist2(a, c).sqrt()
        {
            continue;
        }
        keys.push((b[0].to_bits(), b[1].to_bits()));
    }
    if let Some((i, _)) = keys.iter().enumerate().min_by_key(|(_, p)| *p) {
        keys.rotate_left(i);
    }
    keys
}

fn candidates<'a>(
    entities: &'a [Primitive],
    dl: &Deadline,
) -> Result<HashMap<&'a str, Vec<(&'a str, Circle)>>, Expired> {
    let mut circles = Vec::new();
    let mut lines = Vec::new();
    for (i, entity) in entities.iter().enumerate() {
        dl.check_at(i)?;
        match entity {
            Primitive::Circle {
                center,
                radius,
                handle,
                ..
            } if *radius > ARC_CONTACT_MM => circles.push((
                handle.as_str(),
                Circle {
                    center: *center,
                    radius: *radius,
                },
            )),
            Primitive::Line {
                start, end, handle, ..
            } => lines.push((*start, *end, handle.as_str())),
            _ => {}
        }
    }
    let mut axes: HashMap<_, Vec<_>> = HashMap::new();
    if lines.is_empty() || circles.is_empty() {
        return Ok(axes);
    }
    let bounds: Vec<_> = circles
        .iter()
        .map(|(_, c)| (c.center, c.center))
        .chain(lines.iter().map(|(a, b, _)| {
            (
                [
                    a[0].min(b[0]) - ARC_CONTACT_MM,
                    a[1].min(b[1]) - ARC_CONTACT_MM,
                ],
                [
                    a[0].max(b[0]) + ARC_CONTACT_MM,
                    a[1].max(b[1]) + ARC_CONTACT_MM,
                ],
            )
        }))
        .collect();
    let grid = BboxGrid::build(&bounds);
    let mut nearby = Vec::new();
    for (i, (a, b, handle)) in lines.into_iter().enumerate() {
        dl.check_at(i)?;
        grid.candidates(circles.len() + i, &mut nearby);
        for (k, &j) in nearby.iter().enumerate() {
            dl.check_at(k)?;
            if let Some(&(circle_handle, c)) = circles.get(j as usize) {
                if c.crossed_on_diameter(a, b) {
                    axes.entry(circle_handle).or_default().push((handle, c));
                }
            }
        }
    }
    Ok(axes)
}

pub(crate) fn preserve_diameter_holes_until(
    prims: &[Primitive],
    parts: &mut [Part],
    stats: &mut AssemblyStats,
    tol: f64,
    dl: &Deadline,
) -> Result<(), Expired> {
    let diameters = candidates(prims, dl)?;
    if diameters.is_empty() {
        return Ok(());
    }
    let by_handle: HashMap<_, _> = prims.iter().map(|p| (p.handle(), p)).collect();
    for (i, part) in parts.iter_mut().enumerate() {
        dl.check_at(i)?;
        let mut axes: HashMap<_, Vec<_>> = HashMap::new();
        for handle in &part.handles {
            if let Some(pairs) = diameters.get(handle.as_str()) {
                for &(line, circle) in pairs {
                    if 2.0 * circle.radius < part.width - ARC_CONTACT_MM
                        && 2.0 * circle.radius < part.height - ARC_CONTACT_MM
                    {
                        axes.entry(line).or_default().push(circle);
                    }
                }
            }
        }
        if axes.is_empty() {
            continue;
        }
        let entities: Vec<_> = part
            .handles
            .iter()
            .filter_map(|h| by_handle.get(h.as_str()).copied())
            .collect();
        // A diameter of a disk with no surrounding host is a possible cut.
        // Exclude only the lines belonging to a hole in the alternative.
        for _ in 0..2 {
            let keep: Vec<_> = entities
                .iter()
                .copied()
                .filter(|e| !axes.contains_key(e.handle()))
                .cloned()
                .collect();
            let (lw, _, _) = collect_linework_until(&keep, tol, dl)?;
            let (mut candidate, _) = build_parts_stats_until(lw, tol, dl)?;
            if candidate.len() != 1 {
                break;
            }
            let other = candidate.pop().unwrap();
            let valid = |c: Circle| other.holes.iter().any(|h| c.matches_hole(h, tol));
            let num = axes.len();
            axes.retain(|_, circles| circles.iter().copied().any(valid));
            if axes.is_empty() {
                break;
            }
            if axes.len() != num {
                continue;
            }
            if keep.len() != other.handles.len()
                || outline_key(&part.coordinates) != outline_key(&other.coordinates)
            {
                break;
            }
            let confirmed: HashSet<_> = other.handles.iter().map(String::as_str).collect();
            if keep.iter().any(|e| !confirmed.contains(e.handle())) {
                break;
            }
            let old: HashSet<_> = part.holes.iter().map(|h| outline_key(h)).collect();
            let new: HashSet<_> = other.holes.iter().map(|h| outline_key(h)).collect();
            if part.holes.iter().any(|h| {
                !new.contains(&outline_key(h))
                    && !axes
                        .values()
                        .flatten()
                        .any(|c| c.matches_hole(h, tol) && valid(*c))
            }) || other.holes.iter().any(|h| {
                !old.contains(&outline_key(h))
                    && !axes.values().flatten().any(|c| c.matches_hole(h, tol))
            }) {
                break;
            }
            // The canonical DXF continues to contain the original LINE. Only
            // part exports filter by handles; their omission is reported by
            // the same typed import.entitiesUncut finding as a loose entity.
            part.holes = other.holes;
            part.handles.retain(|h| {
                if axes.contains_key(h.as_str()) {
                    stats.uncut_handles.push(h.clone());
                    false
                } else {
                    true
                }
            });
            break;
        }
    }
    Ok(())
}
