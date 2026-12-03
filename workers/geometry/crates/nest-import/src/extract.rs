//! Extract the source entities of a part, checking the result against the
//! imported material before handing the drawing to another consumer.
use crate::assemble::Pt;
use crate::budget::{Deadline, Limits, MAX_INSERT_DEPTH};
use crate::dxf::Document;
use crate::dxf::canonical::{assign_canonical_handles, entities_with_handles, emit_dxf};
use crate::dxf::decompose::primitive_of;
use crate::dxf::entities::{Entity, Line};
use crate::dxf::flatten::flatten_primitive;
use crate::{ImportError, ImportResult, Part, import_dxf_limited};
use serde::Deserialize;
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
                owner.entry(h.as_str()).and_modify(|v| *v = None).or_insert(Some(i));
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
            let i = self.owner.get(handle.as_str()).copied().flatten().ok_or_else(mismatch)?;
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

/// A graph face can use just a middle span of an originally much longer
/// LINE. The whole handle must not go into the selected file. Recover only
/// edges supported by one source LINE, in its layer and colour. Refuse
/// ambiguous spans and never draw an edge solely from the nesting polygon.
fn restore_line_spans(
    entities: &[Entity],
    selected: &HashSet<&str>,
    part: &PartSelection,
    tol: f64,
    deadline: &Deadline,
    kept: &mut Vec<Entity>,
) -> Result<bool, ImportError> {
    let lines: Vec<_> = entities
        .iter()
        .filter_map(|e| match e {
            Entity::Line(l) if !selected.contains(e.handle()) => Some(l),
            _ => None,
        })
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
                (hi - lo >= len - 2. * EPS).then_some((*l, lo, hi))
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
}

impl ExtractionSource {
    /// Input is the canonical mm DXF associated with the selection. Share
    /// one parse across all children of a native batch.
    pub fn new(bytes: &[u8]) -> Result<Self, ImportError> {
        Self::with_limits(bytes, false, Limits::browser())
    }

    pub fn with_limits(bytes: &[u8], source_handles: bool, limits: Limits) -> Result<Self, ImportError> {
        let deadline = Deadline::new(limits.time_budget_ms);
        let doc = Document::parse(bytes)?;
        if source_handles { crate::require_normalized(&doc)?; }
        let (entities, _, _) = entities_with_handles(&doc, limits.max_entities, MAX_INSERT_DEPTH, source_handles)
            .map_err(|_| mismatch())?;
        if entities.len() > limits.max_entities {
            return Err(mismatch());
        }
        deadline.check().map_err(|_| mismatch())?;
        Ok(Self { entities, limits, deadline })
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
        let limits = self.limits;
        let deadline = &self.deadline;
        deadline.check().map_err(|_| mismatch())?;
        let selected: HashSet<_> = part.handles.iter().map(String::as_str).collect();
        let mut kept: Vec<_> = self
            .entities
            .iter()
            .filter(|e| selected.contains(e.handle()))
            .cloned()
            .collect();
        if !tol.is_finite() || tol <= 0. || kept.len() != selected.len() || kept.is_empty() {
            return Err(mismatch());
        }
        ink::prepare_selected(&mut kept, part, tol, deadline)?;
        let verify = |kept: &mut Vec<Entity>| -> Result<_, ImportError> {
            assign_canonical_handles(kept);
            let bytes = emit_dxf(kept, "AC1027");
            let remaining = limits.time_budget_ms.saturating_sub(deadline.elapsed_ms());
            if limits.time_budget_ms > 0 && remaining == 0 {
                return Err(mismatch());
            }
            let imported = import_dxf_limited(
                &bytes,
                tol,
                &Limits {
                    time_budget_ms: remaining,
                    ..limits
                },
            )?;
            let all_assigned = imported.parts.first().is_some_and(|p| p.handles.len() == kept.len());
            let faithful = all_assigned && matches(part, &imported.parts);
            deadline.check().map_err(|_| mismatch())?;
            Ok(faithful.then_some((bytes, imported)))
        };
        if let Some((bytes, imported)) = verify(&mut kept)? {
            return Ok((kept, bytes, imported));
        }
        if restore_line_spans(&self.entities, &selected, part, tol, deadline, &mut kept)? {
            if let Some((bytes, imported)) = verify(&mut kept)? {
                return Ok((kept, bytes, imported));
            }
        }
        Err(mismatch())
    }
}
