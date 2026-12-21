use crate::config::*;
use crate::consts::LBF_SAMPLE_CONFIG;
use crate::optimizer::compress::compression_phase;
use crate::optimizer::explore::exploration_phase;
use crate::optimizer::lbf::{ItemDoesNotFit, LBFBuilder};
use crate::optimizer::separator::Separator;
use crate::util::listener::{ReportType, SolutionListener};
use crate::util::terminator::Terminator;
use jagua_rs::probs::spp::entities::{SPInstance, SPProblem, SPSolution};
use jagua_rs::geometry::geo_enums::RotationRange;
use crate::sample::search::SampleConfig;
use log::info;
use rand::{Rng, SeedableRng};
use std::time::Duration;
use rand::rngs::Xoshiro256PlusPlus;

pub mod lbf;
pub mod separator;
mod worker;
pub mod explore;
pub mod compress;

///Algorithm 11 from https://doi.org/10.48550/arXiv.2509.13329
pub fn optimize(
    instance: SPInstance,
    rng: Xoshiro256PlusPlus,
    sol_listener: &mut impl SolutionListener,
    terminator: &mut impl Terminator,
    expl_config: &ExplorationConfig,
    cmpr_config: &CompressionConfig,
    initial_solution: Option<&SPSolution>
) -> Result<(SPSolution, usize), ItemDoesNotFit> {
    optimize_with_policy(instance, rng, sol_listener, terminator, expl_config, cmpr_config, initial_solution, false)
}

fn item_count(instance: &SPInstance) -> usize {
    instance.items.iter().fold(0usize, |n, (_, qty)| n.saturating_add(*qty))
}

fn configure_candidates(
    instance: &SPInstance,
    exploration: &mut ExplorationConfig,
    compression: &mut CompressionConfig,
) -> usize {
    if exploration.separator_config.n_workers == 1 {
        return serial_candidates(instance, exploration, compression);
    }
    // Repeated parts offer interchangeable moves. Shorten unproductive
    // attempts without increasing the number of physical workers.
    if exploration.separator_config.n_workers > 1
        && compression.separator_config.n_workers > 1
        && instance.items.len() >= 2
        && item_count(instance) > instance.items.len()
        && instance.items.iter().all(|(i, _)| i.allowed_rotation != RotationRange::Continuous)
    {
        exploration.shrink_step = 0.003;
        for sep in [&mut exploration.separator_config, &mut compression.separator_config] {
            sep.sample_config = SampleConfig {
                n_container_samples: 20,
                n_focussed_samples: 12,
                n_coord_descents: 2,
            };
            sep.iter_no_imprv_limit = sep.iter_no_imprv_limit.min(50);
            sep.strike_limit = 2;
        }
    }
    1
}

/// A candidate is a separate ordering of the same moves. It does not own a thread.
fn serial_candidates(
    instance: &SPInstance,
    exploration: &mut ExplorationConfig,
    compression: &mut CompressionConfig,
) -> usize {
    if exploration.separator_config.n_workers != 1
        || compression.separator_config.n_workers != 1
        || instance.items.len() < 2
        || instance.items.iter().any(|(i, _)| i.allowed_rotation == RotationRange::Continuous)
    {
        return 1;
    }
    let n = item_count(instance);
    let large = n >= 64;
    // Each extra candidate owns a triangular PairMatrix of CTEntry values.
    // Cap their combined footprint even on wasm32, before any allocation.
    const EXTRA_MATRIX_BYTES: usize = 32 * 1024 * 1024;
    let entries = n.saturating_mul(n.saturating_add(1)) / 2;
    let bytes = entries.saturating_mul(size_of::<crate::quantify::tracker::CTEntry>());
    let affordable = EXTRA_MATRIX_BYTES / bytes.max(1);
    if affordable == 0 {
        return 1;
    }
    let samples = SampleConfig {
        n_container_samples: if large { 16 } else { 20 },
        n_focussed_samples: if large { 10 } else { 12 },
        n_coord_descents: if large { 1 } else { 2 },
    };
    exploration.shrink_step = 0.003;
    exploration.separator_config.sample_config = samples;
    compression.separator_config.sample_config = samples;
    if large && affordable >= 2 { 3 } else { 2 }
}

// Consume the entire separator so its trackers, workers and local pool are
// released before allocating their counterparts for compression.
fn into_problem(separator: Separator) -> (SPInstance, SPProblem) {
    (separator.instance, separator.prob)
}

/// Only standalone, time-bounded strip searches opt into candidate tuning.
#[allow(clippy::too_many_arguments)]
pub fn optimize_with_policy(
    instance: SPInstance,
    mut rng: Xoshiro256PlusPlus,
    sol_listener: &mut impl SolutionListener,
    terminator: &mut impl Terminator,
    expl_config: &ExplorationConfig,
    cmpr_config: &CompressionConfig,
    initial_solution: Option<&SPSolution>,
    timed_spp: bool,
) -> Result<(SPSolution, usize), ItemDoesNotFit> {
    let mut next_rng = || Xoshiro256PlusPlus::seed_from_u64(rng.next_u64());
    let (mut exploration, mut compression) = (*expl_config, *cmpr_config);
    let candidates = if timed_spp {
        configure_candidates(&instance, &mut exploration, &mut compression)
    } else {
        1
    };
    let (expl_config, cmpr_config) = (&exploration, &compression);
    
    // First build an initial solution if none is provided
    let start_prob = match initial_solution {
        None => {
            let builder = LBFBuilder::new(instance.clone(), next_rng(), LBF_SAMPLE_CONFIG).construct()?;
            builder.prob
        }
        Some(init_sol) => {
            info!("[OPT] warm starting from provided initial solution");
            let mut prob = jagua_rs::probs::spp::entities::SPProblem::new(instance.clone());
            prob.restore(init_sol);
            prob
        }
    };

    // Begin by executing the exploration phase
    terminator.new_timeout(expl_config.time_limit);
    let mut expl_separator = Separator::new(instance.clone(), start_prob, next_rng(), expl_config.separator_config);
    expl_separator.add_serial_candidates(candidates);
    let (solutions, expl_stats) = exploration_phase(
        &instance,
        &mut expl_separator,
        sol_listener,
        terminator,
        expl_config,
    );
    let final_explore_sol = solutions.into_iter().next_back().unwrap();
    let (cmpr_instance, cmpr_prob) = into_problem(expl_separator);

    // Start the compression phase from the final solution from the exploration phase
    terminator.new_timeout(cmpr_config.time_limit);
    let mut cmpr_separator = Separator::new(cmpr_instance, cmpr_prob, next_rng(), cmpr_config.separator_config);
    cmpr_separator.add_serial_candidates(candidates);
    let (cmpr_sol, cmpr_stats) = compression_phase(
        &instance,
        &mut cmpr_separator,
        &final_explore_sol,
        sol_listener,
        terminator,
        cmpr_config,
        expl_stats.total_evals,
    );

    sol_listener.report(ReportType::Final, &cmpr_sol, &instance);

    // Return the final compressed solution with the total number of
    // placement evaluations performed across both phases.
    Ok((cmpr_sol, expl_stats.total_evals + cmpr_stats.total_evals))
}

#[cfg(test)]
mod tests {
    use super::*;
    use jagua_rs::io::import::Importer;
    use jagua_rs::probs::spp::io::import_instance;

    fn series() -> SPInstance {
        let input = serde_json::from_value(serde_json::json!({
            "name": "series", "strip_height": 100,
            "items": [
                {"id": 0, "demand": 2, "allowed_orientations": [0,90],
                 "shape": {"type":"simple_polygon","data":[[0,0],[20,0],[20,10],[0,10]]}},
                {"id": 1, "demand": 1, "allowed_orientations": [0],
                 "shape": {"type":"simple_polygon","data":[[0,0],[15,0],[0,30]]}}
            ]
        })).unwrap();
        let importer = Importer::new(DEFAULT_SPARROW_CONFIG.cde_config, None, None, None);
        import_instance(&importer, &input).unwrap()
    }

    #[test]
    fn extra_pair_matrices_fit_the_shared_memory_budget() {
        let mut instance = series();
        for (qty, expected) in [(64, 3), (2047, 3), (2048, 2), (2895, 2), (2896, 1), (usize::MAX, 1)] {
            instance.items[0].1 = qty - 1;
            let mut cfg = DEFAULT_SPARROW_CONFIG;
            cfg.expl_cfg.separator_config.n_workers = 1;
            cfg.cmpr_cfg.separator_config.n_workers = 1;
            let count = configure_candidates(&instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg);
            assert_eq!(count, expected, "quantity {qty}");
            if count == 1 {
                assert_eq!(cfg.expl_cfg.shrink_step, DEFAULT_SPARROW_CONFIG.expl_cfg.shrink_step);
            }
        }
        instance.items[0].1 = usize::MAX;
        assert_eq!(item_count(&instance), usize::MAX);
    }

    #[test]
    fn parallel_series_keeps_worker_counts_and_caps_attempts_in_both_phases() {
        let mut cfg = DEFAULT_SPARROW_CONFIG;
        cfg.expl_cfg.separator_config.n_workers = 2;
        cfg.cmpr_cfg.separator_config.n_workers = 3;
        cfg.cmpr_cfg.separator_config.iter_no_imprv_limit = 17;
        assert_eq!(configure_candidates(&series(), &mut cfg.expl_cfg, &mut cfg.cmpr_cfg), 1);
        assert_eq!(cfg.expl_cfg.shrink_step, 0.003);
        for (sep, workers, limit) in [
            (cfg.expl_cfg.separator_config, 2, 50),
            (cfg.cmpr_cfg.separator_config, 3, 17)
        ] {
            assert_eq!(sep.n_workers, workers);
            assert_eq!(sep.iter_no_imprv_limit, limit);
            assert_eq!(sep.strike_limit, 2);
            let s = sep.sample_config;
            assert_eq!((s.n_container_samples, s.n_focussed_samples, s.n_coord_descents), (20, 12, 2));
        }
    }

    #[test]
    fn parallel_unit_orders_single_types_and_free_angles_keep_their_settings() {
        let mut instance = series();
        let unchanged = |instance: &SPInstance| {
            let mut cfg = DEFAULT_SPARROW_CONFIG;
            let before = format!("{cfg:?}");
            assert_eq!(configure_candidates(instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg), 1);
            assert_eq!(format!("{cfg:?}"), before);
        };
        instance.items[0].1 = 1;
        unchanged(&instance);
        instance.items[0].1 = 2;
        instance.items[1].0.allowed_rotation = RotationRange::Continuous;
        unchanged(&instance);
        instance.items.pop();
        unchanged(&instance);
    }
}
