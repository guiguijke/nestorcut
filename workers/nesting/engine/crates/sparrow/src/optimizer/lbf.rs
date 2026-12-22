use crate::eval::lbf_evaluator::LBFEvaluator;
use crate::eval::sample_eval::SampleEval;
use crate::sample::search::{search_placement_seeded, SampleConfig};
use itertools::Itertools;
use jagua_rs::entities::{Item, Layout};
use jagua_rs::geometry::geo_enums::RotationRange;
use jagua_rs::geometry::geo_traits::TransformableFrom;
use jagua_rs::geometry::{DTransformation, Transformation};
use jagua_rs::probs::spp::entities::{SPInstance, SPPlacement, SPProblem};
use jagua_rs::Instant;
use log::debug;
use ordered_float::OrderedFloat;
use std::cmp::Reverse;
use std::iter;
use rand::rngs::Xoshiro256PlusPlus;

/// The initial-placement heuristic could not construct a solution.
/// This is not a proof that the instance is infeasible.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConstructionError {
    /// The item's ID in the input instance.
    pub external_id: u64,
}

impl std::fmt::Display for ConstructionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "could not construct an initial placement for item {}", self.external_id)
    }
}

impl std::error::Error for ConstructionError {}

pub struct LBFBuilder {
    pub instance: SPInstance,
    pub prob: SPProblem,
    pub rng: Xoshiro256PlusPlus,
    pub sample_config: SampleConfig,
}

impl LBFBuilder {
    pub fn new(
        instance: SPInstance,
        rng: Xoshiro256PlusPlus,
        sample_config: SampleConfig,
    ) -> anyhow::Result<Self> {
        let prob = SPProblem::new(instance.clone())?;

        Ok(Self {
            instance,
            prob,
            rng,
            sample_config,
        })
    }

    /// Builds a complete initial placement.
    ///
    /// Returns an error if strip growth reaches the heuristic limit.
    pub fn construct(mut self) -> anyhow::Result<Self> {
        let start = Instant::now();
        let n_items = self.instance.items.len();
        let sorted_item_indices = (0..n_items)
            .sorted_by_cached_key(|id| {
                let item_shape = self.instance.item(*id).shape_cd().as_ref();
                let convex_hull_area = item_shape.surrogate().convex_hull_area;
                let diameter = item_shape.diameter();
                Reverse(OrderedFloat(convex_hull_area * diameter))
            })
            .flat_map(|id| {
                let missing_qty = self.prob.item_demand_qtys()[id];
                iter::repeat_n(id, missing_qty)
            })
            .collect_vec();

        debug!("[CONSTR] placing items in order: {:?}",sorted_item_indices);

        for item_idx in sorted_item_indices {
            self.place_item(item_idx)?;
        }

        // For a tiny part on a tall strip, tightening can collapse the
        // container's short edges at f32 resolution. change_strip_width
        // leaves the original strip intact in that case. Only keep a
        // nonempty, verified placement; propagate all other failures.
        if let Err(err) = self.prob.fit_strip() {
            anyhow::ensure!(
                self.prob.n_placed_items() > 0 && self.prob.layout().is_collision_free(),
                err
            );
        }
        debug!("[CONSTR] placed all items in width: {:.3} (in {:?})",self.prob.strip_width(), start.elapsed());
        Ok(self)
    }

    fn place_item(&mut self, item_idx: usize) -> anyhow::Result<()> {
        loop {
            if let Some(placement) = self.find_placement(item_idx) {
                self.prob.place_item(placement);
                debug!("[CONSTR] placing item {}/{} with idx {} at [{}]", self.prob.layout().placed_items().len(), self.instance.total_item_qty(), placement.item_idx, placement.d_transf);
                return Ok(());
            }

            let next_width = self.prob.strip_width() * 1.2;
            // Retain the existing heuristic ceiling, without treating it as infeasibility.
            let width_limit = 2.0 * self.instance.items.iter()
                .map(|(item, qty)| item.shape_cd().diameter() * *qty as f32)
                .sum::<f32>();
            if next_width >= width_limit {
                let external_id = self.instance.item(item_idx).external_id();
                return Err(ConstructionError { external_id }.into());
            }
            debug!("[CONSTR] failed to place item with idx {}, expanding strip width", item_idx);
            // Widening a very shallow strip can collapse its short edges.
            // Keep the cause and identify the item so other directions can run.
            self.prob.change_strip_width(next_width).map_err(|error| {
                error.context(ConstructionError {
                    external_id: self.instance.item(item_idx).external_id(),
                })
            })?;
        }
    }

    fn find_placement(&mut self, item_idx: usize) -> Option<SPPlacement> {
        let layout = self.prob.layout();
        let item = self.instance.item(item_idx);
        let evaluator = LBFEvaluator::new(layout, item);

        // A new part has no reference placement. Focus on the exposed edges
        // of neighbours instead, leaving the uniform draws for concavities.
        let seeds = edge_samples(layout, item, self.sample_config.n_focussed_samples);
        let (best_sample, _) = search_placement_seeded(
            layout, item, None, evaluator, self.sample_config, &mut self.rng, &seeds,
        );

        match best_sample {
            Some((d_transf, SampleEval::Clear { .. })) => {
                Some(SPPlacement { item_idx, d_transf })
            }
            _ => None
        }
    }
}

fn slender_bar(item: &Item) -> bool {
    let b = item.shape_cd().bbox();
    b.width().min(b.height()) * 8.0 < b.width().max(b.height())
}

pub(super) fn has_repeated_long_bars(instance: &SPInstance) -> bool {
    instance.items.iter().any(|(item, qty)| {
        let b = item.shape_cd().bbox();
        *qty > 1 && slender_bar(item) && b.width().max(b.height()) > instance.base_strip.fixed_height * 0.5
    })
}

// Bounding boxes only suggest poses. The regular LBF collision checks and
// coordinate descent still apply to every selected pose.
fn edge_samples(layout: &Layout, item: &Item, limit: usize) -> Vec<DTransformation> {
    let mut seeds = Vec::new();
    if limit == 0 {
        return seeds;
    }
    let angles = match item.allowed_orientations().rotations() {
        RotationRange::None => &[0.0][..],
        RotationRange::Discrete(rotations) => rotations.as_slice(),
        RotationRange::Continuous => return seeds,
    };
    let bounds = layout.container().outer_cd().bbox();
    let mut shape = item.shape_cd().as_ref().clone();
    let slender = slender_bar(item);
    // Give each orientation a share, even when there are many neighbours.
    let per_angle = limit / angles.len().max(1);
    let stride = layout.placed_items().len().saturating_mul(if slender { 3 } else { 2 })
        .div_ceil(per_angle.saturating_sub(1).max(1)).max(1);
    const EPS_MM: f32 = 0.01;
    for &angle in angles {
        if seeds.len() == limit {
            break;
        }
        let bbox = shape.transform_from(item.shape_cd(), &Transformation::from_rotation(angle)).bbox();
        let mut add = |x: f32, y: f32| {
            if seeds.len() < limit && x + bbox.width() < bounds.x_max && y + bbox.height() < bounds.y_max {
                seeds.push(DTransformation::new(angle, (x - bbox.x_min, y - bbox.y_min)));
            }
        };
        add(bounds.x_min + EPS_MM, bounds.y_min + EPS_MM);
        for neighbour in layout.placed_items().values().step_by(stride) {
            let r = neighbour.shape().bbox();
            add(r.x_max + EPS_MM, r.y_min);
            add(r.x_min, r.y_max + EPS_MM);
            // A long bar often needs the full height of the strip.
            if slender {
                add(r.x_max + EPS_MM, bounds.y_min + EPS_MM);
            }
        }
    }
    seeds
}
