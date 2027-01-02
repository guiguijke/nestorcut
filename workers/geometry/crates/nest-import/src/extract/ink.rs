use super::{
    EPS, ExtractionSource, PartSelection, distance, mismatch, open_ring, overlap, straight_line,
};
use crate::ImportError;
use crate::assemble::{Pt, point_in_ring};
use crate::attach::{Body, PreparedBody, material_spans_split, point_in_body};
use crate::budget::Deadline;
use crate::dxf::{
    decompose::{bulge_to_arc, primitive_of},
    entities::{Entity, Line},
    flatten::flatten_primitive,
};
use std::collections::HashMap;

type Edge = (Pt, Pt);
type GridPoint = (i64, i64);
type Span = (f64, f64);
type Coverage = (usize, f64, f64);

struct Stroke {
    edge: usize,
    start: f64,
    end: f64,
    owner: usize,
    mark: bool,
}

// Keep an intact engraving continuing into the material on its own
// layer. Never infer such an exception for two ordinary contour strokes.
fn check_strokes(strokes: &mut [Stroke], result: &[Entity]) -> Result<(), ImportError> {
    let layer = |i| match &result[i] {
        Entity::Line(l) => &l.common.layer,
        Entity::LwPolyline(p) => &p.common.layer,
        Entity::Polyline(p) => &p.common.layer,
        _ => unreachable!(),
    };
    strokes.sort_unstable_by(|a, b| {
        a.edge
            .cmp(&b.edge)
            .then_with(|| a.start.total_cmp(&b.start))
    });
    let mut previous: [Option<&Stroke>; 2] = [None, None];
    for stroke in strokes.iter() {
        for &other in previous.iter().flatten() {
            if other.edge == stroke.edge
                && other.end > stroke.start + EPS
                && (other.mark == stroke.mark
                    || layer(other.owner).to_lowercase() == layer(stroke.owner).to_lowercase())
            {
                return Err(mismatch());
            }
        }
        previous[stroke.mark as usize] = Some(stroke);
    }
    Ok(())
}

// Polygonization snaps each coordinate to a 0.0001 mm grid. Equal keys
// certify an entire chord (the endpoint error is bounded by sqrt(2)/10000).
fn edge_key(a: Pt, b: Pt) -> (GridPoint, GridPoint) {
    let key = |p: Pt| {
        (
            (p[0] * 10000.).round() as i64,
            (p[1] * 10000.).round() as i64,
        )
    };
    let (a, b) = (key(a), key(b));
    if a <= b { (a, b) } else { (b, a) }
}

struct Boundary {
    edges: Vec<Edge>,
    keys: HashMap<(GridPoint, GridPoint), usize>,
}

impl Boundary {
    fn new(body: &Body) -> Self {
        let mut edges = Vec::new();
        for ring in std::iter::once(body.outer).chain(body.holes.iter().map(Vec::as_slice)) {
            let ring = open_ring(ring);
            edges.extend(
                ring.iter()
                    .zip(ring.iter().cycle().skip(1))
                    .filter(|(a, b)| a != b)
                    .map(|(&a, &b)| (a, b)),
            );
        }
        let keys = edges
            .iter()
            .enumerate()
            .map(|(i, &(a, b))| (edge_key(a, b), i))
            .collect();
        Self { edges, keys }
    }

    fn spans(&self, a: Pt, b: Pt, len: f64, mut coverage: Option<&mut Vec<Coverage>>) -> Vec<Span> {
        if let Some(&i) = self.keys.get(&edge_key(a, b)) {
            if let Some(hits) = coverage {
                let (c, d) = self.edges[i];
                hits.push((i, 0., distance(c, d)));
            }
            return vec![(0., len)];
        }
        let mut spans = Vec::new();
        for (i, &(c, d)) in self.edges.iter().enumerate() {
            if a[0].min(b[0]) > c[0].max(d[0]) + EPS
                || a[0].max(b[0]) < c[0].min(d[0]) - EPS
                || a[1].min(b[1]) > c[1].max(d[1]) + EPS
                || a[1].max(b[1]) < c[1].min(d[1]) - EPS
            {
                continue;
            }
            // Project the shorter edge on the longer one. Extrapolating the
            // direction of a very short snapped edge magnifies endpoint noise.
            let before = spans.len();
            if let Some(span) = overlap(a, b, c, d) {
                spans.push(span);
            } else if overlap(c, d, a, b).is_some() {
                let project =
                    |p: Pt| ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len;
                let (s, t) = (project(c), project(d));
                let span = (s.min(t).max(0.), s.max(t).min(len));
                if span.1 - span.0 > EPS {
                    spans.push(span);
                }
            }
            if spans.len() > before {
                if let Some(hits) = &mut coverage {
                    // Compare cuts in a common coordinate system even if
                    // their endpoints or their direction differ.
                    let edge_len = distance(c, d);
                    let project = |p: Pt| {
                        ((p[0] - c[0]) * (d[0] - c[0]) + (p[1] - c[1]) * (d[1] - c[1])) / edge_len
                    };
                    let (u, v) = (project(a), project(b));
                    hits.push((i, u.min(v).max(0.), u.max(v).min(edge_len)));
                }
            }
        }
        merge(spans)
    }

    fn contains_point(&self, point: Pt, part: &PartSelection) -> bool {
        point_in_ring(point, &part.coordinates)
            || self.edges.iter().any(|&(a, b)| {
                let len = distance(a, b);
                let t = (((point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1]))
                    / (len * len))
                    .clamp(0., 1.);
                distance(point, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]) <= EPS
            })
    }
}

fn merge(mut spans: Vec<Span>) -> Vec<Span> {
    spans.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut merged: Vec<Span> = Vec::new();
    for (lo, hi) in spans {
        if let Some(last) = merged.last_mut() {
            if lo <= last.1 + EPS {
                last.1 = last.1.max(hi);
                continue;
            }
        }
        merged.push((lo, hi));
    }
    merged
}

fn entire(spans: &[Span], len: f64) -> bool {
    matches!(spans, [(lo,hi)] if *lo <= EPS && *hi >= len-EPS)
}

// Both lists arrive in source order. Only the original boundary intervals
// can certify a cut, never a previously visited stretch of material.
fn append_material(a: Pt, b: Pt, body: &PreparedBody, spans: &mut Vec<Span>) -> bool {
    let n = spans.len();
    let mut i = 0;
    let mut mark = false;
    let mut interior = Vec::new();
    material_spans_split(a, b, body, spans, |lo, hi| {
        while i < n && spans[i].1 < lo - EPS {
            i += 1;
        }
        if i >= n || spans[i].0 > lo + EPS || spans[i].1 < hi - EPS {
            mark = true;
        }
        interior.push((lo, hi));
    });
    spans.extend(interior);
    mark
}

pub(super) fn reject_lost_marks(
    parts: &[crate::Part],
    a: Pt,
    b: Pt,
    deadline: &Deadline,
) -> Result<(), ImportError> {
    for part in parts {
        deadline.check().map_err(|_| mismatch())?;
        if (0..2).any(|axis| {
            part.coordinates
                .iter()
                .all(|p| p[axis] < a[axis].min(b[axis]) - EPS)
                || part
                    .coordinates
                    .iter()
                    .all(|p| p[axis] > a[axis].max(b[axis]) + EPS)
        }) {
            continue;
        }
        let body = Body {
            outer: &part.coordinates,
            holes: &part.holes,
        };
        let mut spans = Boundary::new(&body).spans(a, b, distance(a, b), None);
        if append_material(a, b, &PreparedBody::new(&body), &mut spans) {
            return Err(mismatch());
        }
    }
    Ok(())
}

// Boundaries of imported POLYLINEs are represented by chords. A complete
// boundary chord retains its source bulge. For a mark elsewhere, the *arc*
// must stay in the material. Split it at its intersections with all straight
// ring edges and classify each interval, including excursions into a bore.
fn check_bulged_mark(
    a: Pt,
    b: Pt,
    bulge: f64,
    boundary: &Boundary,
    body: &PreparedBody,
    deadline: &Deadline,
) -> Result<(), ImportError> {
    let (c, start, end, r) = bulge_to_arc(a, b, bulge);
    let start = start.to_radians();
    let sweep = (end.to_radians() - start).rem_euclid(std::f64::consts::TAU);
    if !r.is_finite() || r <= 0. || !sweep.is_finite() || sweep == 0. {
        return Err(mismatch());
    }
    let mut breaks = vec![0., sweep];
    for (i, &(s, t)) in boundary.edges.iter().enumerate() {
        deadline.check_at(i).map_err(|_| mismatch())?;
        let len = distance(s, t);
        let (ux, uy) = ((t[0] - s[0]) / len, (t[1] - s[1]) / len);
        let (cx, cy) = (c[0] - s[0], c[1] - s[1]);
        let along = cx * ux + cy * uy;
        let offset = (cx * uy - cy * ux).abs();
        if offset > r {
            continue;
        }
        let delta = ((r - offset) * (r + offset)).sqrt();
        for at in [along - delta, along + delta] {
            if at < 0. || at > len {
                continue;
            }
            let angle = libm::atan2(s[1] + at * uy - c[1], s[0] + at * ux - c[0]);
            let relative = (angle - start).rem_euclid(std::f64::consts::TAU);
            if relative < sweep {
                breaks.push(relative);
            }
        }
    }
    breaks.sort_by(f64::total_cmp);
    for (i, w) in breaks.windows(2).enumerate() {
        deadline.check_at(i).map_err(|_| mismatch())?;
        if w[1] == w[0] {
            continue;
        }
        let angle = start + (w[0] + w[1]) / 2.;
        let mid = [c[0] + r * libm::cos(angle), c[1] + r * libm::sin(angle)];
        if !point_in_body(mid, body) {
            return Err(mismatch());
        }
    }
    Ok(())
}

/// A split is ambiguous even if another source covers only part of the
/// proposed span. Flattened arc chords cannot certify a straight stroke.
pub(super) fn unique_span(
    entities: &[Entity],
    owner: &str,
    a: Pt,
    b: Pt,
    deadline: &Deadline,
) -> Result<(), ImportError> {
    let shared = |c, d| overlap(a, b, c, d).is_some() || overlap(c, d, a, b).is_some();
    for (i, entity) in entities.iter().enumerate() {
        deadline.check_at(i).map_err(|_| mismatch())?;
        if entity.handle() == owner {
            continue;
        }
        let (points, bulges, closed) = match entity {
            Entity::Line(l) if shared(l.start, l.end) => return Err(mismatch()),
            Entity::LwPolyline(p) => (&p.points, &p.bulges, p.closed),
            Entity::Polyline(p) => (&p.points, &p.bulges, p.closed),
            _ => continue,
        };
        let ends = points.iter().cycle().skip(1);
        for (j, (&c, &d)) in points.iter().zip(ends).enumerate() {
            deadline.check_at(j).map_err(|_| mismatch())?;
            if !closed && j + 1 == points.len() {
                break;
            }
            if bulges.get(j).copied().unwrap_or(0.) == 0. && shared(c, d) {
                return Err(mismatch());
            }
        }
    }
    Ok(())
}

/// A face can close correctly even with a 200 mm source LINE under a 10 mm
/// edge. Validate the delivered ink as well as the separately checked face.
pub(super) fn prepare_selected(
    source: &ExtractionSource,
    kept: &mut Vec<Entity>,
    part: &PartSelection,
    tol: f64,
    deadline: &Deadline,
) -> Result<(), ImportError> {
    let body = Body {
        outer: &part.coordinates,
        holes: &part.holes,
    };
    let boundary = Boundary::new(&body);
    let prepared = PreparedBody::new(&body);
    let mut result = Vec::with_capacity(kept.len());
    let mut coverage = Vec::new();
    let mut strokes = Vec::new();
    for entity in kept.drain(..) {
        deadline.check().map_err(|_| mismatch())?;
        let pts = flatten_primitive(&primitive_of(&entity), tol);
        // Points in a bore (e.g. centre marks) belong to the outer silhouette,
        // as do zero-length source lines used as position marks.
        if pts.is_empty() {
            return Err(mismatch());
        }
        if pts.iter().all(|&p| distance(p, pts[0]) <= EPS) {
            if !pts.iter().all(|&p| boundary.contains_point(p, part)) {
                return Err(mismatch());
            }
            result.push(entity);
            continue;
        }

        let line = straight_line(&entity);
        let mut trimmed = false;
        let mut has_mark = false;
        let mut clips = Vec::new();
        let bulges = match &entity {
            Entity::LwPolyline(p) => p.bulges.as_slice(),
            Entity::Polyline(p) => p.bulges.as_slice(),
            _ => &[],
        };
        for (i, pair) in pts.windows(2).enumerate() {
            deadline.check_at(i).map_err(|_| mismatch())?;
            let (a, b) = (pair[0], pair[1]);
            let len = distance(a, b);
            if len == 0. {
                continue;
            }
            let straight = matches!(
                entity,
                Entity::Line(_) | Entity::LwPolyline(_) | Entity::Polyline(_)
            ) && bulges.get(i).copied().unwrap_or(0.) == 0.;
            let mut spans = boundary.spans(a, b, len, straight.then_some(&mut coverage));
            if line.is_some() && !spans.is_empty() {
                // Ordinary LINE and two-vertex entities need no allocation
                // when their only edge is already entirely on the boundary.
                if pts.len() == 2 && entire(&spans, len) {
                    continue;
                }
                for &(lo, hi) in &spans {
                    let at = |s: f64| {
                        [
                            a[0] + (b[0] - a[0]) * (s / len),
                            a[1] + (b[1] - a[1]) * (s / len),
                        ]
                    };
                    clips.push((at(lo), at(hi)));
                }
            }
            if entire(&spans, len) {
                continue;
            }
            if let Some(&bulge) = bulges.get(i) {
                if bulge != 0. {
                    check_bulged_mark(a, b, bulge, &boundary, &prepared, deadline)?;
                    continue;
                }
            }
            has_mark |= append_material(a, b, &prepared, &mut spans);
            let spans = merge(spans);
            if entire(&spans, len) {
                continue;
            }
            // Only a straight contour edge has an unambiguous exact clip.
            // An interior engraving, or a curve with an unsupported sweep,
            // must not be silently shortened.
            if line.is_none() {
                return Err(mismatch());
            }
            trimmed = true;
        }
        strokes.extend(coverage.drain(..).map(|(edge, start, end)| Stroke {
            edge,
            start,
            end,
            owner: result.len(),
            mark: has_mark && line.is_some(),
        }));
        if trimmed {
            if clips.is_empty() {
                return Err(mismatch());
            }
            let segment = line.ok_or_else(mismatch)?;
            // Check for lost marks on the whole straight run in every body.
            // At a snapped vertex a subsegment alone can start just inside
            // the part without seeing the boundary on the preceding segment.
            source.check_clip(&segment, tol)?;
            for (start, end) in clips {
                result.push(Entity::Line(Line {
                    start,
                    end,
                    common: segment.common.clone(),
                }));
            }
        } else {
            result.push(entity);
        }
    }
    check_strokes(&mut strokes, &result)?;
    *kept = result;
    Ok(())
}
