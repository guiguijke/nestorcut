use crate::geometry::DTransformation;
use crate::geometry::shape_modification::ShapeModifyConfig;
use crate::io::import::{Importer, ext_to_int_transformation};
use crate::probs::spp::entities::{SPInstance, SPPlacement, SPProblem, SPSolution, Strip};
use crate::probs::spp::io::ext_repr::{ExtSPInstance, ExtSPSolution};
use anyhow::{Result, anyhow, ensure};
use itertools::Itertools;
#[cfg(not(target_arch = "wasm32"))]
use rayon::prelude::*;

/// Erreur typée : la hauteur de la bande ne laisse pas de quoi construire un
/// conteneur une fois l'espacement retiré, quelle que soit la largeur. Remontée
/// par `import_instance` au lieu d'une panique.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StripHeightBelowSeparation {
    pub strip_height: f32,
    pub separation: f32,
}

impl std::fmt::Display for StripHeightBelowSeparation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "strip_height_below_separation: strip height {} leaves no room for item separation {}",
            self.strip_height, self.separation
        )
    }
}

impl std::error::Error for StripHeightBelowSeparation {}

fn ensure_strip_height_above_separation(strip_height: f32, separation: f32) -> Result<()> {
    if strip_height <= separation {
        return Err(StripHeightBelowSeparation { strip_height, separation }.into());
    }
    Ok(())
}

/// Nombre d'essais de [`first_buildable_strip`]. Du plancher à la hauteur il y a
/// au plus 24 doublements (la mantisse d'un f32) ; la marge ne coûte que sur un
/// job dont la bande n'existe pas.
const STRIP_PROBE_MAX: usize = 32;

/// Première largeur `séparation + terme` dont le conteneur se construit, le
/// terme partant de `total / (H - séparation)` et doublant, avec un plancher à
/// quelques ulp de la plus grande cote : la fenêtre sans conteneur grandit avec
/// la hauteur, seule la construction dit où elle s'arrête. `None` si la hauteur
/// est en cause : une bande déjà plus large que haute ne fait que s'amincir.
fn first_buildable_strip(template: Strip, total_item_area: f32, separation: f32) -> Option<Strip> {
    let height = template.fixed_height;
    let floor = f32::EPSILON * height.max(separation);
    let mut term = total_item_area / (height - separation);
    for _ in 0..STRIP_PROBE_MAX {
        let strip = Strip { width: separation + term, ..template };
        if strip.width.is_finite() && crate::entities::Container::try_from(strip).is_ok() {
            return Some(strip);
        }
        if strip.width >= height {
            return None;
        }
        term = (term * 2.0).max(floor);
    }
    None
}

/// Imports an instance into the library
#[allow(clippy::cast_precision_loss)]
pub fn import_instance(importer: &Importer, ext_instance: &ExtSPInstance) -> Result<SPInstance> {
    let importer = importer.with_min_item_separation(ext_instance.min_item_separation)?;
    ensure!(
        ext_instance
            .items
            .iter()
            .map(|item| item.base.id)
            .all_unique(),
        "item IDs must be unique"
    );
    let entries = ext_instance
        .items
        .iter()
        .filter(|item| item.demand > 0)
        .collect_vec();
    #[cfg(not(target_arch = "wasm32"))]
    let entries = entries.into_par_iter();
    #[cfg(target_arch = "wasm32")]
    let entries = entries.into_iter();
    let items = entries
        .enumerate()
        .map(|(idx, item)| {
            Ok((
                importer.import_item(&item.base, idx)?,
                usize::try_from(item.demand)?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    ensure!(!items.is_empty(), "instance must have positive item demand");

    let total_item_area = items
        .iter()
        .map(|(item, demand)| item.area() * *demand as f32)
        .sum::<f32>();

    let fixed_height = ext_instance.strip_height;

    let separation = ext_instance.min_item_separation;
    ensure_strip_height_above_separation(fixed_height, separation)?;
    let usable_height = fixed_height - separation;
    // Initialize the usable area for 100% density.
    let width = separation + total_item_area / usable_height;

    let base_strip = Strip::new(
        fixed_height,
        importer.cde_config,
        ShapeModifyConfig {
            offset: importer.shape_modify_config.offset,
            simplify_tolerance: None,
            narrow_concavity_cutoff: None,
        },
        width,
    )?;

    // A positive usable width can still round down to the separation.
    let base_strip = first_buildable_strip(base_strip, total_item_area, separation)
        .ok_or(StripHeightBelowSeparation { strip_height: fixed_height, separation })?;

    Ok(SPInstance::new(items, base_strip))
}

/// Imports a solution into the library.
pub fn import_solution(instance: &SPInstance, ext_solution: &ExtSPSolution) -> Result<SPSolution> {
    let mut prob = SPProblem::new(instance.clone())?;
    prob.change_strip_width(ext_solution.strip_width)?;

    for ext_placement in ext_solution.layout.placed_items.iter().cloned() {
        let item_idx = instance
            .item_idx(ext_placement.item_id)
            .ok_or_else(|| anyhow!("unknown item ID {}", ext_placement.item_id))?;
        ensure!(
            prob.item_demand_qtys()[item_idx] > 0,
            "solution places item {} more often than its demand",
            ext_placement.item_id
        );
        let d_transf = {
            let ext_transf = DTransformation::from(ext_placement.transformation);
            let item = &instance.item(item_idx);
            ext_to_int_transformation(&ext_transf, &item.shape_orig.pre_transform)
        };
        prob.place_item(SPPlacement { item_idx, d_transf });
    }

    Ok(prob.save())
}
