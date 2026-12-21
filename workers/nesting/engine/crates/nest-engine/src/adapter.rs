//! Stable NestorCut wire format. Keep the original item order and orientation
//! syntax in exports. Only the copy passed to jagua is normalized.
use crate::config::EngineConfig;
use anyhow::{Result, ensure};
use jagua_rs::io::{ext_repr as ext, import::Importer};
use jagua_rs::probs::{bpp, spp};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct ExtItem {
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_orientations: Option<Vec<f32>>,
    pub shape: ext::ExtShape,
    pub min_quality: Option<usize>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DemandItem {
    #[serde(flatten)]
    pub base: ExtItem,
    pub demand: u64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ExtSPInstance {
    pub name: String,
    pub items: Vec<DemandItem>,
    pub strip_height: f32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ExtBPInstance {
    pub name: String,
    pub items: Vec<DemandItem>,
    pub bins: Vec<bpp::io::ext_repr::ExtBin>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ExtSPOutput {
    #[serde(flatten)]
    pub instance: ExtSPInstance,
    pub solution: spp::io::ext_repr::ExtSPSolution,
}

impl ExtItem {
    pub(crate) fn to_jagua(&self) -> Result<ext::ExtItem> {
        use ext::ExtRotation::{Continuous, Discrete};
        let rotation = match self.allowed_orientations.as_deref() {
            None => Continuous {},
            Some([]) => Discrete { angles: vec![0.0] },
            Some(angles) => Discrete {
                angles: angles.to_vec(),
            },
        };
        ensure!(
            !matches!(&self.shape, ext::ExtShape::Polygon(p) if !p.inner.is_empty()),
            "item {} contains unsupported holes",
            self.id
        );
        Ok(ext::ExtItem {
            id: self.id,
            orientation: ext::ExtOrientation {
                rotation,
                reflection_axes: vec![],
            },
            shape: self.shape.clone(),
            min_quality: self.min_quality,
        })
    }
}

/// jagua 2 assigns indices in input order. NestorCut historically requires
/// consecutive IDs after filtering, and uses those IDs to index sequences.
fn normalized(items: &[DemandItem]) -> Result<Vec<&DemandItem>> {
    let mut items: Vec<_> = items.iter().collect();
    items.sort_by_key(|item| item.base.id);
    items.retain(|item| item.demand > 0);
    ensure!(
        items
            .iter()
            .enumerate()
            .all(|(i, item)| item.base.id == i as u64),
        "All items should have consecutive IDs starting from 0. IDs: {:?}",
        items.iter().map(|it| it.base.id).collect::<Vec<_>>()
    );
    Ok(items)
}

/// Keep the same importer for error localization, including inflation.
pub(crate) fn importer(config: &EngineConfig) -> Result<Importer> {
    let cfg = config.sparrow_config();
    Importer::new(
        cfg.cde_config,
        cfg.poly_simpl_tolerance,
        cfg.narrow_concavity_cutoff_ratio,
    )
    .with_min_item_separation(config.min_item_separation.unwrap_or_default())
}

pub fn import_sp(importer: &Importer, src: &ExtSPInstance) -> Result<spp::entities::SPInstance> {
    use spp::io::ext_repr::{ExtItem, ExtSPInstance};
    let items = normalized(&src.items)?
        .into_iter()
        .map(|it| {
            Ok(ExtItem {
                base: it.base.to_jagua()?,
                demand: it.demand,
            })
        })
        .collect::<Result<_>>()?;
    spp::io::import_instance(
        importer,
        &ExtSPInstance {
            name: src.name.clone(),
            min_item_separation: importer.shape_modify_config.offset.unwrap_or_default() * 2.0,
            strip_height: src.strip_height,
            items,
        },
    )
}

pub fn import_bp(importer: &Importer, src: &ExtBPInstance) -> Result<bpp::entities::BPInstance> {
    use bpp::io::ext_repr::{ExtBPInstance, ExtItem};
    let items = normalized(&src.items)?
        .into_iter()
        .map(|it| {
            Ok(ExtItem {
                base: it.base.to_jagua()?,
                demand: it.demand,
            })
        })
        .collect::<Result<_>>()?;
    let mut bins = src.bins.clone();
    bins.sort_by_key(|bin| bin.base.id);
    bins.retain(|bin| bin.stock > 0);
    ensure!(
        bins.iter().enumerate().all(|(i, b)| b.base.id == i as u64),
        "All bins should have consecutive IDs starting from 0. IDs: {:?}",
        bins.iter().map(|bin| bin.base.id).collect::<Vec<_>>()
    );
    bpp::io::import_instance(
        importer,
        &ExtBPInstance {
            name: src.name.clone(),
            min_item_separation: importer.shape_modify_config.offset.unwrap_or_default() * 2.0,
            bins,
            items,
        },
    )
}

pub(crate) fn check_layout(layout: &ext::ExtLayout) -> Result<()> {
    ensure!(
        layout
            .placed_items
            .iter()
            .all(|p| !p.transformation.reflected),
        "reflected placements are not supported"
    );
    Ok(())
}

// The finishing and guard passes also index source geometry by external ID.
// Keep the original value untouched for sol_instance and avoid a second copy
// on the usual, already ordered inputs.
fn ordered(items: &[DemandItem]) -> bool {
    items
        .iter()
        .enumerate()
        .all(|(i, it)| it.base.id == i as u64 && it.demand > 0)
}

impl ExtSPInstance {
    pub(crate) fn for_search(&self) -> std::borrow::Cow<'_, Self> {
        if ordered(&self.items) {
            return std::borrow::Cow::Borrowed(self);
        }
        let mut copy = self.clone();
        copy.items.sort_by_key(|it| it.base.id);
        copy.items.retain(|it| it.demand > 0);
        std::borrow::Cow::Owned(copy)
    }
}

impl ExtBPInstance {
    pub(crate) fn for_search(&self) -> std::borrow::Cow<'_, Self> {
        if ordered(&self.items)
            && self
                .bins
                .iter()
                .enumerate()
                .all(|(i, b)| b.base.id == i as u64 && b.stock > 0)
        {
            return std::borrow::Cow::Borrowed(self);
        }
        let mut copy = self.clone();
        copy.items.sort_by_key(|it| it.base.id);
        copy.items.retain(|it| it.demand > 0);
        copy.bins.sort_by_key(|bin| bin.base.id);
        copy.bins.retain(|bin| bin.stock > 0);
        std::borrow::Cow::Owned(copy)
    }
}
