//! Extract the source entities of a part, checking the result against the
//! imported material before handing the drawing to another consumer.
use crate::assemble::Pt;
use crate::budget::{Deadline, Limits, MAX_INSERT_DEPTH};
use crate::dxf::Document;
use crate::dxf::canonical::{assign_canonical_handles, emit_dxf, entities_with_handles};
use crate::dxf::decompose::primitive_of;
use crate::dxf::entities::{Common, Entity, Line};
use crate::dxf::flatten::flatten_primitive;
use crate::{ImportError, ImportResult, Part, import_dxf_limited};
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
mod ink;

// Two independently snapped points on the importer's 0.0001 mm grid.
// The curve-flattening tolerance is not a permitted change to the part.
const EPS: f64 = 0.00015;

#[derive(Debug, Deserialize)]
pub struct PartSelection {
    pub coordinates: Vec<Pt>,
    #[serde(default)]
    pub holes: Vec<Vec<Pt>>,
    #[serde(default)]
    pub handles: Vec<String>,
}

fn mismatch() -> ImportError {
    ImportError::Corrupt("part_extraction_mismatch".into())
}

/// Map a placement's handles (possibly a rigid block) to an exact partition
/// of complete source pieces. A repeated or shared handle is ambiguous.
pub struct PartIndex<'a> {
    parts: &'a [PartSelection],
    owner: HashMap<&'a str, Option<usize>>,
}

impl<'a> PartIndex<'a> {
    pub fn new(parts: &'a [PartSelection]) -> Self {
        let mut owner = HashMap::new();
        for (i, p) in parts.iter().enumerate() {
            for h in &p.handles {
                owner
                    .entry(h.as_str())
                    .and_modify(|v| *v = None)
                    .or_insert(Some(i));
            }
        }
        Self { parts, owner }
    }

    pub fn resolve(&self, handles: &[String]) -> Result<Vec<usize>, ImportError> {
        let wanted: HashSet<_> = handles.iter().collect();
        if wanted.is_empty() || wanted.len() != handles.len() {
            return Err(mismatch());
        }
        let mut visited = HashSet::new();
        let mut pieces = Vec::new();
        for handle in handles {
            let i = self
                .owner
                .get(handle.as_str())
                .copied()
                .flatten()
                .ok_or_else(mismatch)?;
            if visited.insert(i) {
                if !self.parts[i].handles.iter().all(|h| wanted.contains(h)) {
                    return Err(mismatch());
                }
                pieces.push(i);
            }
        }
        Ok(pieces)
    }
}

fn distance(a: Pt, b: Pt) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn open_ring(r: &[Pt]) -> &[Pt] {
    if r.len() > 1 && distance(r[0], r[r.len() - 1]) <= EPS {
        &r[..r.len() - 1]
    } else {
        r
    }
}

fn same_ring(a: &[Pt], b: &[Pt]) -> bool {
    let (a, b) = (open_ring(a), open_ring(b));
    let n = a.len();
    n >= 3
        && n == b.len()
        && b.iter().enumerate().any(|(start, &p)| {
            distance(a[0], p) <= EPS
                && (a
                    .iter()
                    .enumerate()
                    .all(|(i, &v)| distance(v, b[(start + i) % n]) <= EPS)
                    || a.iter()
                        .enumerate()
                        .all(|(i, &v)| distance(v, b[(start + n - i) % n]) <= EPS))
        })
}

fn matches(expected: &PartSelection, parts: &[Part]) -> bool {
    let [part] = parts else { return false };
    if !same_ring(&expected.coordinates, &part.coordinates)
        || expected.holes.len() != part.holes.len()
    {
        return false;
    }
    let mut matched = HashSet::new();
    expected.holes.iter().all(|hole| {
        let mut candidates = part
            .holes
            .iter()
            .enumerate()
            .filter(|(_, other)| same_ring(hole, other));
        candidates
            .next()
            .is_some_and(|(i, _)| candidates.next().is_none() && matched.insert(i))
    })
}

// Distances along AB covered by a nearly collinear source segment CD.
fn overlap(a: Pt, b: Pt, c: Pt, d: Pt) -> Option<(f64, f64)> {
    let len = distance(a, b);
    if len <= EPS {
        return None;
    }
    let ux = (b[0] - a[0]) / len;
    let uy = (b[1] - a[1]) / len;
    let offset = |p: Pt| ((p[0] - a[0]) * uy - (p[1] - a[1]) * ux).abs();
    if offset(c) > EPS || offset(d) > EPS {
        return None;
    }
    let project = |p: Pt| (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
    let (s, t) = (project(c), project(d));
    let (lo, hi) = (s.min(t).max(0.0), s.max(t).min(len));
    (hi - lo > EPS).then_some((lo, hi))
}

struct Straight<'a> {
    start: Pt,
    end: Pt,
    common: &'a Common,
}

/// An open polyline is equivalent to one straight line only if all its
/// vertices advance along the same axis. Do not straighten a small bend,
/// a return stroke, a closed contour or even a tiny source arc.
fn straight_line(entity: &Entity) -> Option<Straight<'_>> {
    let (points, bulges, common) = match entity {
        Entity::Line(l) => {
            return Some(Straight {
                start: l.start,
                end: l.end,
                common: &l.common,
            });
        }
        Entity::LwPolyline(p) if !p.closed => (&p.points, &p.bulges, &p.common),
        Entity::Polyline(p) if !p.closed => (&p.points, &p.bulges, &p.common),
        _ => return None,
    };
    if bulges.iter().any(|&b| b != 0.) {
        return None;
    }
    let (start, end) = (*points.first()?, *points.last()?);
    let len = distance(start, end);
    if !len.is_finite() || len <= EPS {
        return None;
    }
    let (ux, uy) = ((end[0] - start[0]) / len, (end[1] - start[1]) / len);
    let mut previous = 0.;
    for &[x, y] in &points[1..] {
        let (dx, dy) = (x - start[0], y - start[1]);
        let t = dx * ux + dy * uy;
        // A translation can lose precision in the subtraction above. An
        // exact round trip in the original coordinates also proves the point.
        let collinear = (dx * uy - dy * ux).abs() <= 8. * f64::EPSILON * len
            || [start[0] + t * ux, start[1] + t * uy] == [x, y];
        if !t.is_finite() || t <= previous || !collinear {
            return None;
        }
        previous = t;
    }
    Some(Straight { start, end, common })
}

/// A graph face can use just a middle span of an originally much longer
/// straight run. The whole handle must not go into the selected file. Recover
/// only edges supported by one source, in its layer and colour. Refuse
/// ambiguous spans and never draw an edge solely from the nesting polygon.
fn restore_line_spans(
    source: &ExtractionSource,
    selected: &HashSet<&str>,
    part: &PartSelection,
    tol: f64,
    deadline: &Deadline,
    kept: &mut Vec<Entity>,
) -> Result<bool, ImportError> {
    let lines: Vec<_> = source
        .entities
        .iter()
        .filter(|e| !selected.contains(e.handle()))
        .filter_map(straight_line)
        .collect();
    if lines.is_empty() {
        return Ok(false);
    }
    let mut existing = Vec::new();
    for e in kept.iter() {
        let pts = flatten_primitive(&primitive_of(e), tol);
        existing.extend(pts.windows(2).map(|w| (w[0], w[1])));
    }
    let mut changed = false;
    for ring in std::iter::once(&part.coordinates).chain(&part.holes) {
        let ring = open_ring(ring);
        for (&a, &b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
            deadline.check().map_err(|_| mismatch())?;
            let len = distance(a, b);
            let mut candidates = lines.iter().filter_map(|l| {
                // Project the (short) edge on the source line, to avoid
                // amplifying snap errors by extrapolating past both ends.
                let (lo, hi) = overlap(l.start, l.end, a, b)?;
                (hi - lo >= len - 2. * EPS).then_some((l, lo, hi))
            });
            let Some((line, lo, hi)) = candidates.next() else {
                continue;
            };
            if existing
                .iter()
                .any(|&(c, d)| overlap(a, b, c, d).is_some() || overlap(c, d, a, b).is_some())
            {
                continue;
            }
            if candidates.next().is_some() {
                return Err(mismatch());
            }
            let length = distance(line.start, line.end);
            let at = |s: f64| {
                [
                    line.start[0] + (line.end[0] - line.start[0]) * (s / length),
                    line.start[1] + (line.end[1] - line.start[1]) * (s / length),
                ]
            };
            let (start, end) = (at(lo), at(hi));
            source.check_clip(line, tol)?;
            kept.push(Entity::Line(Line {
                start,
                end,
                common: line.common.clone(),
            }));
            existing.push((start, end));
            changed = true;
        }
    }
    Ok(changed)
}

pub struct ExtractionSource {
    entities: Vec<Entity>,
    limits: Limits,
    deadline: Deadline,
    clips: RefCell<Option<ClipChecks>>,
}

struct ClipChecks {
    tol: f64,
    parts: Vec<Part>,
    checked: HashSet<String>,
}

impl ExtractionSource {
    /// Input is the canonical mm DXF associated with the selection. Share
    /// one parse across all children of a native batch.
    pub fn new(bytes: &[u8]) -> Result<Self, ImportError> {
        Self::with_limits(bytes, false, Limits::browser())
    }

    pub fn with_limits(
        bytes: &[u8],
        source_handles: bool,
        limits: Limits,
    ) -> Result<Self, ImportError> {
        let deadline = Deadline::new(limits.time_budget_ms);
        let doc = Document::parse(bytes)?;
        if source_handles {
            crate::require_normalized(&doc)?;
        }
        let (entities, _, _) =
            entities_with_handles(&doc, limits.max_entities, MAX_INSERT_DEPTH, source_handles)
                .map_err(|_| mismatch())?;
        if entities.len() > limits.max_entities {
            return Err(mismatch());
        }
        deadline.check().map_err(|_| mismatch())?;
        Ok(Self {
            entities,
            limits,
            deadline,
            clips: RefCell::new(None),
        })
    }

    fn reimport(&self, bytes: &[u8], tol: f64) -> Result<ImportResult, ImportError> {
        let remaining = self
            .limits
            .time_budget_ms
            .saturating_sub(self.deadline.elapsed_ms());
        if self.limits.time_budget_ms > 0 && remaining == 0 {
            return Err(mismatch());
        }
        import_dxf_limited(
            bytes,
            tol,
            &Limits {
                time_budget_ms: remaining,
                ..self.limits
            },
        )
    }

    // A clipped stroke can enter an entirely different body whose contour
    // already closes. Inspect the complete drawing lazily, once per batch.
    fn check_clip(&self, segment: &Straight, tol: f64) -> Result<(), ImportError> {
        let mut clips = self.clips.borrow_mut();
        if clips.as_ref().is_none_or(|checks| checks.tol != tol) {
            let bytes = emit_dxf(&self.entities, "AC1027");
            let parts = self.reimport(&bytes, tol)?.parts;
            *clips = Some(ClipChecks {
                tol,
                parts,
                checked: HashSet::new(),
            });
        }
        let checks = clips.as_mut().ok_or_else(mismatch)?;
        if !checks.checked.contains(&segment.common.handle) {
            ink::unique_span(
                &self.entities,
                &segment.common.handle,
                segment.start,
                segment.end,
                &self.deadline,
            )?;
            ink::reject_lost_marks(&checks.parts, segment.start, segment.end, &self.deadline)?;
            checks.checked.insert(segment.common.handle.clone());
        }
        Ok(())
    }

    pub fn extract(
        &self,
        part: &PartSelection,
        tol: f64,
    ) -> Result<(Vec<u8>, ImportResult), ImportError> {
        let (_, bytes, imported) = self.validated(part, tol)?;
        Ok((bytes, imported))
    }

    /// Validated source-space primitives for regular sheet export. The
    /// writer rotates and translates these only after their cuts are checked.
    pub fn cut_entities(&self, part: &PartSelection, tol: f64) -> Result<Vec<Entity>, ImportError> {
        Ok(self.validated(part, tol)?.0)
    }

    fn validated(
        &self,
        part: &PartSelection,
        tol: f64,
    ) -> Result<(Vec<Entity>, Vec<u8>, ImportResult), ImportError> {
        let deadline = &self.deadline;
        deadline.check().map_err(|_| mismatch())?;
        let selected: HashSet<_> = part.handles.iter().map(String::as_str).collect();
        let mut kept: Vec<_> = self
            .entities
            .iter()
            .filter(|e| selected.contains(e.handle()))
            .cloned()
            .collect();
        if !tol.is_finite()
            || tol <= 0.
            || kept.len() != selected.len()
            || part.handles.len() != selected.len()
            || kept.is_empty()
        {
            return Err(mismatch());
        }
        ink::prepare_selected(self, &mut kept, part, tol, deadline)?;
        let verify = |kept: &mut Vec<Entity>| -> Result<_, ImportError> {
            assign_canonical_handles(kept);
            let bytes = emit_dxf(kept, "AC1027");
            let imported = self.reimport(&bytes, tol)?;
            let all_assigned = imported
                .parts
                .first()
                .is_some_and(|p| p.handles.len() == kept.len());
            let faithful = all_assigned && matches(part, &imported.parts);
            deadline.check().map_err(|_| mismatch())?;
            Ok(faithful.then_some((bytes, imported)))
        };
        if let Some((bytes, imported)) = verify(&mut kept)? {
            return Ok((kept, bytes, imported));
        }
        if restore_line_spans(self, &selected, part, tol, deadline, &mut kept)? {
            if let Some((bytes, imported)) = verify(&mut kept)? {
                return Ok((kept, bytes, imported));
            }
        }
        Err(mismatch())
    }
}
