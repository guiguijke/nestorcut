//! Close a narrow strip by allowing *simultaneous* slides. Gravity alone
//! cannot advance two pieces that support one another along a sloped edge.
//! Project a moving right wall and all translations onto local separating
//! planes. This only proposes a move: accept it on the original polygons
//! after rounding each coordinate to the wire type.
use super::{Point, Pose, Shape, Source, SpRun};

struct Body {
    vertices: Vec<Point>,
    lo: Point,
    hi: Point,
    radius: f64,
}

impl Body {
    fn new(p: &Pose<'_>, points: &[Point]) -> Option<Self> {
        let (lo, hi) = (p.part.lo, p.part.hi);
        let radius = (hi.0 - lo.0).min(hi.1 - lo.1) * 0.12;
        if !(radius > 0. && radius.is_finite()) {
            return None;
        }
        let (tx, ty) = (p.t.0 as f64, p.t.1 as f64);
        let (cos, sin) = match p.angle.rem_euclid(360.) {
            0. => (1., 0.),
            90. => (0., 1.),
            180. => (-1., 0.),
            270. => (0., -1.),
            _ => return None,
        };
        let vertices = points
            .iter()
            .map(|&(x, y)| (tx + x * cos - y * sin, ty + x * sin + y * cos))
            .collect();
        Some(Self {
            vertices,
            lo,
            hi,
            radius,
        })
    }
}

// Unit normal from the closest point of an edge to a neighbouring vertex.
// Offset[i] - offset[j] may approach that edge by at most gap along the normal.
struct Contact {
    i: usize,
    j: usize,
    x: f64,
    y: f64,
    gap: f64,
}

impl Contact {
    fn slack(&self, d: &[Point]) -> f64 {
        (d[self.i].0 - d[self.j].0) * self.x + (d[self.i].1 - d[self.j].1) * self.y + self.gap
    }
}

fn contacts(bodies: &[Body], pad: f64) -> Option<Vec<Contact>> {
    let mut out: Vec<Contact> = Vec::new();
    let mut tests = 0usize;
    for (i, p) in bodies.iter().enumerate() {
        for (j, q) in bodies.iter().enumerate() {
            let reach = (p.radius + q.radius) * std::f64::consts::SQRT_2;
            if i == j
                || p.lo.0 - q.hi.0 > reach
                || q.lo.0 - p.hi.0 > reach
                || p.lo.1 - q.hi.1 > reach
                || q.lo.1 - p.hi.1 > reach
            {
                continue;
            }
            // Limit both preprocessing and relaxation, including pathological
            // detailed polygons with fully overlapping bounding boxes.
            tests += p.vertices.len() * q.vertices.len();
            if tests > 16_000_000 {
                return None;
            }
            let first = out.len();
            for (&a, &b) in q.vertices.iter().zip(q.vertices.iter().cycle().skip(1)) {
                let (u, v) = (b.0 - a.0, b.1 - a.1);
                let l2 = u * u + v * v;
                if l2 == 0. {
                    continue;
                }
                let xmin = a.0.min(b.0) - reach;
                let xmax = a.0.max(b.0) + reach;
                let ymin = a.1.min(b.1) - reach;
                let ymax = a.1.max(b.1) + reach;
                if p.hi.0 < xmin || p.lo.0 > xmax || p.hi.1 < ymin || p.lo.1 > ymax {
                    continue;
                }
                for &(x, y) in &p.vertices {
                    if x < xmin || x > xmax || y < ymin || y > ymax {
                        continue;
                    }
                    let (x, y) = (x - a.0, y - a.1);
                    let t = ((x * u + y * v) / l2).clamp(0., 1.);
                    let (x, y) = (x - u * t, y - v * t);
                    let d2 = x * x + y * y;
                    if d2 >= reach * reach || d2 == 0. {
                        continue;
                    }
                    let d = d2.sqrt();
                    let c = Contact {
                        i,
                        j,
                        x: x / d,
                        y: y / d,
                        gap: d - pad,
                    };
                    // Cluster nearly parallel normals for this ordered pair.
                    // Redundant and approximate constraints never certify a fit.
                    if let Some(old) = out[first..]
                        .iter_mut()
                        .find(|old| old.x * c.x + old.y * c.y > 0.9998)
                    {
                        if old.gap > c.gap {
                            *old = c
                        }
                    } else {
                        if out.len() >= 32_768 {
                            return None;
                        }
                        out.push(c)
                    }
                }
            }
        }
    }
    Some(out)
}

fn offsets(bodies: &[Body], w: f64, h: f64) -> Option<Vec<Point>> {
    let s = w.min(h);
    let mut constraints = contacts(bodies, w.max(h) * 1e-6)?;
    let mut d = vec![(0f64, 0f64); bodies.len()];
    let mut wall = 0.;
    let mut active = 0;
    // The first sweeps push the wall inwards with decreasing pressure.
    // The rest relax the contacts with the wall free to retreat.
    const PUSH: usize = 700;
    const SWEEPS: usize = 1600;
    for k in 0..SWEEPS {
        if k < PUSH {
            wall -= s * 0.002 * (1. - k as f64 / PUSH as f64);
        }
        for (b, (dx, dy)) in bodies.iter().zip(&mut d) {
            let penetration = *dx + b.hi.0 - w - wall;
            if penetration > 0. {
                *dx -= penetration * 0.74;
                wall += penetration * 0.74;
            }
            *dx = dx.max(-b.lo.0).clamp(-b.radius, b.radius);
            *dy = dy.max(-b.lo.1).min(h - b.hi.1).clamp(-b.radius, b.radius);
        }
        // Refresh the active set periodically. For every violated half-space
        // project both participants equally, with mild over-relaxation.
        if k % 32 == 0 {
            active = 0;
            for idx in 0..constraints.len() {
                if constraints[idx].slack(&d) <= s * 0.00025 {
                    constraints.swap(active, idx);
                    active += 1;
                }
            }
        }
        for c in &constraints[..active] {
            let v = c.slack(&d);
            if v < 0. {
                let v = -v * 0.72;
                d[c.i].0 += c.x * v;
                d[c.i].1 += c.y * v;
                d[c.j].0 -= c.x * v;
                d[c.j].1 -= c.y * v;
            }
        }
    }
    Some(d)
}

impl Source {
    pub(crate) fn compact_strip(&self, run: &mut SpRun, sheet_limit: Option<f32>) -> Option<()> {
        let sol = &mut run.solution;
        let width = f64::from(sol.strip_width.min(sheet_limit.unwrap_or(f32::INFINITY)));
        let mut height = self.strip_height;
        let count = sol.layout.placed_items.len();
        if !(2..=256).contains(&count) || !width.is_finite() || !(height > 0.) {
            return None;
        }
        let mut parts = Vec::with_capacity(count);
        let mut bodies = Vec::with_capacity(count);
        let mut n = 0;
        for pose in &sol.layout.placed_items {
            let shape = &self.items.iter().find(|it| it.id == pose.item_id)?.shape;
            let Shape::SimplePolygon(points) = shape else {
                return None;
            };
            n += points.len();
            if n > 24000 || pose.transformation.reflected {
                return None;
            }
            let p = Pose::new(
                shape,
                pose.transformation.rotation,
                pose.transformation.translation,
            );
            bodies.push(Body::new(&p, points)?);
            parts.push(p);
        }
        let old_end = parts.iter().map(|p| p.part.hi.0).fold(0., f64::max);
        if sheet_limit.is_some() {
            // Keep orthogonal grids intact. Sliding has value here along
            // sloping edges. Never trade away an existing top offcut.
            if !bodies.iter().any(|b| {
                b.vertices
                    .iter()
                    .zip(b.vertices.iter().cycle().skip(1))
                    .any(|(a, b)| a.0 != b.0 && a.1 != b.1)
            }) {
                return None;
            }
            let top = parts.iter().map(|p| p.part.hi.1).fold(0., f64::max);
            height = height.min(top).min(f64::from(run.used_height));
        }
        let shifts = offsets(&bodies, width, height)?;
        let mut end = 0f64;
        let mut top = 0f64;
        for (p, (dx, dy)) in parts.iter_mut().zip(shifts) {
            let t = (
                (f64::from(p.t.0) + dx) as f32,
                (f64::from(p.t.1) + dy) as f32,
            );
            if !t.0.is_finite() || !t.1.is_finite() {
                return None;
            }
            let mut next = Pose::new(p.shape, p.angle, t);
            if !next.bounded(width, height) {
                let t = (
                    super::inside(t.0, next.part.lo.0, next.part.hi.0, width),
                    super::inside(t.1, next.part.lo.1, next.part.hi.1, height),
                );
                next = Pose::new(p.shape, p.angle, t);
            }
            if !next.bounded(width, height) {
                return None;
            }
            end = end.max(next.part.hi.0);
            top = top.max(next.part.hi.1);
            *p = next;
        }
        let mut next_width = end as f32;
        if f64::from(next_width) < end {
            next_width = next_width.next_up();
        }
        if end >= old_end || next_width >= sol.strip_width || next_width <= 0. {
            return None;
        }
        for (i, p) in parts.iter().enumerate() {
            if parts[..i].iter().any(|q| p.part.overlaps(&q.part)) {
                return None;
            }
        }
        // Commit together. Poses, reported length and both densities refer
        // to the same fully checked solution.
        let ratio = sol.strip_width / next_width;
        sol.strip_width = next_width;
        sol.density *= ratio;
        sol.layout.density *= ratio;
        run.used_height = top as f32;
        for (pose, p) in sol.layout.placed_items.iter_mut().zip(parts) {
            pose.transformation.translation = p.t;
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn triangles() -> (Source, SpRun) {
        let source = serde_json::from_value(json!({
            "strip_height":5.4,
            "items":[{"id":7,"shape":{"type":"simple_polygon","data":[[0,0],[5,0],[0,5]]}}]
        }))
        .unwrap();
        let density = 25.0 / (5.4 * 5.4);
        let solution = serde_json::from_value(json!({
            "strip_width":5.4,"density":density,"run_time_sec":10,
            "layout":{"container_id":0,"density":density,"placed_items":[
                {"item_id":7,"transformation":{"rotation":0,"translation":[0,0.3]}},
                {"item_id":7,"transformation":{"rotation":-180,"translation":[5.4,5]}}
            ]}
        }))
        .unwrap();
        (
            source,
            SpRun {
                solution,
                seed: 1,
                bias: None,
                evals: 100,
                used_height: 5.3,
            },
        )
    }

    #[test]
    fn slide_along_diagonal_reduces_length_without_a_rotation() {
        let (source, mut run) = triangles();
        source.compact_strip(&mut run, None).unwrap();
        let sol = &run.solution;
        let items = &sol.layout.placed_items;
        assert_eq!(items.len(), 2);
        let a = &items[0].transformation;
        let b = &items[1].transformation;
        assert_eq!((a.rotation, b.rotation), (0., -180.));
        assert!(sol.strip_width < 5.25);
        assert!(b.translation.0 <= sol.strip_width && b.translation.0 >= 5.);
        assert!(a.translation.1 < 0.3 || b.translation.1 > 5.);
        assert!(
            b.translation.0 as f64 + b.translation.1 as f64
                >= 10. + a.translation.0 as f64 + a.translation.1 as f64
        );
        assert!(run.used_height <= 5.4);
        assert!((sol.density * sol.strip_width * 5.4 - 25.).abs() < 1e-5);
        assert_eq!(sol.layout.density, sol.density);
    }

    #[test]
    fn sheet_keeps_both_the_physical_limit_and_the_previous_height() {
        let (source, mut run) = triangles();
        let before = run.used_height;
        source.compact_strip(&mut run, Some(6.)).unwrap();
        assert!(run.solution.strip_width < 5.4);
        assert!(run.used_height <= before);
        let placed = &run.solution.layout.placed_items;
        assert!(placed[0].transformation.translation.1 as f64 + 5. <= 5.3);
        assert!(placed[1].transformation.translation.1 as f64 <= 5.3);
        let saved = serde_json::to_string(&run.solution).unwrap();
        assert!(source.compact_strip(&mut run, Some(4.)).is_none());
        assert_eq!(serde_json::to_string(&run.solution).unwrap(), saved);
    }

    #[test]
    fn no_change_when_blocked_or_ineligible() {
        let (source, mut run) = triangles();
        run.solution.strip_width = 5.;
        run.solution.layout.placed_items[0]
            .transformation
            .translation = (0., 0.);
        run.solution.layout.placed_items[1]
            .transformation
            .translation = (5., 5.);
        for angle in [0., 33.] {
            run.solution.layout.placed_items[0].transformation.rotation = angle;
            let before = serde_json::to_string(&run.solution).unwrap();
            assert!(source.compact_strip(&mut run, None).is_none());
            assert_eq!(serde_json::to_string(&run.solution).unwrap(), before);
        }
    }
}
