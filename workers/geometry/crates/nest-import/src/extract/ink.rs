use super::{EPS, PartSelection, distance, mismatch, open_ring, overlap};
use crate::ImportError;
use crate::assemble::{Pt, point_in_ring};
use crate::attach::{Body, PreparedBody, material_spans};
use crate::budget::Deadline;
use crate::dxf::{decompose::primitive_of, entities::Entity, flatten::flatten_primitive};
use std::collections::HashSet;

type Edge = (Pt, Pt);
type GridPoint = (i64, i64);
type Span = (f64, f64);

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
    keys: HashSet<(GridPoint, GridPoint)>,
}

impl Boundary {
    fn new(part: &PartSelection) -> Self {
        let mut edges = Vec::new();
        for ring in std::iter::once(&part.coordinates).chain(&part.holes) {
            let ring = open_ring(ring);
            edges.extend(
                ring.iter()
                    .zip(ring.iter().cycle().skip(1))
                    .filter(|(a, b)| a != b)
                    .map(|(&a, &b)| (a, b)),
            );
        }
        let keys = edges.iter().map(|&(a, b)| edge_key(a, b)).collect();
        Self { edges, keys }
    }

    fn spans(&self, a: Pt, b: Pt, len: f64) -> Vec<Span> {
        if self.keys.contains(&edge_key(a, b)) {
            return vec![(0., len)];
        }
        let mut spans = Vec::new();
        for &(c, d) in &self.edges {
            if a[0].min(b[0]) > c[0].max(d[0]) + EPS
                || a[0].max(b[0]) < c[0].min(d[0]) - EPS
                || a[1].min(b[1]) > c[1].max(d[1]) + EPS
                || a[1].max(b[1]) < c[1].min(d[1]) - EPS
            {
                continue;
            }
            // Project the shorter edge on the longer one. Extrapolating the
            // direction of a very short snapped edge magnifies endpoint noise.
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

/// A face can close correctly even with a 200 mm source LINE under a 10 mm
/// edge. Validate the delivered ink as well as the separately checked face.
pub(super) fn prepare_selected(
    kept: &mut Vec<Entity>,
    part: &PartSelection,
    tol: f64,
    deadline: &Deadline,
) -> Result<(), ImportError> {
    let boundary = Boundary::new(part);
    let body = Body {
        outer: &part.coordinates,
        holes: &part.holes,
    };
    let prepared = PreparedBody::new(&body);
    let mut result = Vec::with_capacity(kept.len());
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

        let mut trimmed = false;
        for (i, pair) in pts.windows(2).enumerate() {
            deadline.check_at(i).map_err(|_| mismatch())?;
            let (a, b) = (pair[0], pair[1]);
            let len = distance(a, b);
            if len == 0. {
                continue;
            }
            let mut spans = boundary.spans(a, b, len);
            if entire(&spans, len) {
                continue;
            }
            let shares_edge = !spans.is_empty();
            material_spans(a, b, &prepared, |lo, hi| spans.push((lo, hi)));
            let spans = merge(spans);
            if entire(&spans, len) {
                continue;
            }
            // Only a straight contour edge has an unambiguous exact clip.
            // An interior engraving, or a curve with an unsupported sweep,
            // must not be silently shortened.
            if let Entity::Line(line) = &entity {
                if shares_edge {
                    let at = |s: f64| {
                        [
                            a[0] + (b[0] - a[0]) * (s / len),
                            a[1] + (b[1] - a[1]) * (s / len),
                        ]
                    };
                    for (lo, hi) in spans {
                        let mut segment = line.clone();
                        segment.start = at(lo);
                        segment.end = at(hi);
                        result.push(Entity::Line(segment));
                    }
                    trimmed = true;
                    continue;
                }
            }
            return Err(mismatch());
        }
        if !trimmed {
            result.push(entity);
        }
    }
    *kept = result;
    Ok(())
}
