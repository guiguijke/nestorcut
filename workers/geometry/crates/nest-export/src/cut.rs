//! Resolve a placement to complete source pieces before applying its sheet
//! transform. Handles alone select whole entities, including the unused end
//! of a long line that happens to close a face.
use crate::Placement;
use nest_import::{
    ImportError,
    budget::Limits,
    dxf::{canonical::assign_canonical_handles, entities::Entity},
    extract::{ExtractionSource, PartIndex, PartSelection},
    import_canonical_limited,
};
use std::collections::HashMap;
use std::ops::Range;

#[derive(serde::Deserialize)]
pub struct CutSource {
    pub parts: Vec<PartSelection>,
    pub tol: f64,
}

fn mismatch() -> ImportError {
    ImportError::Corrupt("part_extraction_mismatch".into())
}

fn saved_or_imported(
    bytes: &[u8],
    saved: Option<CutSource>,
    limits: &Limits,
) -> Result<CutSource, ImportError> {
    if let Some(saved) = saved {
        if !saved.tol.is_finite() || saved.tol <= 0. {
            return Err(mismatch());
        }
        return Ok(saved);
    }
    // Older browser jobs predate saved cut selections. Match their original
    // handles against complete faces in the same canonical source document.
    let tol = 0.01;
    let parts = import_canonical_limited(bytes, tol, limits)?
        .parts
        .into_iter()
        .map(|p| PartSelection {
            coordinates: p.coordinates,
            holes: p.holes,
            handles: p.handles,
        })
        .collect();
    Ok(CutSource { parts, tol })
}

/// Returns the checked entities of one file. Rewrite this file's transforms
/// to the new internal handles, before the ordinary writer computes either
/// the placed entities or their output bounds. Repeated placements reuse the
/// same entities; blocks are exact unions of complete source pieces.
pub fn prepare_source(
    bytes: &[u8],
    saved: Option<CutSource>,
    slug: &str,
    transforms: &mut [Placement],
) -> Result<Vec<Entity>, ImportError> {
    let limits = Limits::browser();
    let source = ExtractionSource::with_limits(bytes, true, limits)?;
    let spec = saved_or_imported(bytes, saved, &limits)?;
    let parts_index = PartIndex::new(&spec.parts);
    let mut prepared = Vec::new();
    let mut part_ranges: HashMap<usize, Range<usize>> = HashMap::new();
    let mut groups = HashMap::new();
    for pose in transforms.iter().filter(|p| p.file_slug == slug) {
        if groups.contains_key(&pose.handles) {
            continue;
        }
        let mut group = Vec::new();
        for index in parts_index.resolve(&pose.handles)? {
            let part = &spec.parts[index];
            let range = match part_ranges.entry(index) {
                std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::hash_map::Entry::Vacant(e) => {
                    let start = prepared.len();
                    prepared.extend(source.cut_entities(part, spec.tol)?);
                    e.insert(start..prepared.len())
                }
            };
            group.extend(range.clone());
        }
        groups.insert(pose.handles.clone(), group);
    }
    assign_canonical_handles(&mut prepared);
    let mapped: HashMap<_, Vec<_>> = groups
        .into_iter()
        .map(|(key, group)| {
            (
                key,
                group
                    .into_iter()
                    .map(|i| prepared[i].handle().to_owned())
                    .collect(),
            )
        })
        .collect();
    for pose in transforms.iter_mut().filter(|p| p.file_slug == slug) {
        pose.handles.clone_from(&mapped[&pose.handles]);
    }
    Ok(prepared)
}
