use crate::config::*;
use crate::consts::LBF_SAMPLE_CONFIG;
use crate::sample::search::SampleConfig;
use crate::optimizer::compress::compression_phase;
use crate::optimizer::explore::exploration_with_backoff;
use crate::optimizer::lbf::LBFBuilder;
use crate::optimizer::separator::{Separator, SeparatorConfig};
use crate::util::listener::{OptimizationPhase, ReportType, SolutionListener};
use crate::util::terminator::Terminator;
use jagua_rs::geometry::geo_enums::RotationRange;
use jagua_rs::geometry::geo_traits::TransformableFrom;
use jagua_rs::geometry::Transformation;
use jagua_rs::probs::spp::entities::{SPInstance, SPProblem, SPSolution};
use log::info;
use rand::{Rng, SeedableRng};
use std::time::Duration;
use rand::rngs::Xoshiro256PlusPlus;

pub mod lbf;
pub mod separator;
mod worker;
pub mod explore;
pub mod compress;

/// Algorithm 11 from https://doi.org/10.48550/arXiv.2509.13329
///
/// Returns a construction error if no initial solution is supplied and the
/// initial-placement heuristic cannot build one within its strip growth limit.
pub fn optimize(
    instance: SPInstance,
    rng: Xoshiro256PlusPlus,
    sol_listener: &mut impl SolutionListener,
    terminator: &mut impl Terminator,
    expl_config: &ExplorationConfig,
    cmpr_config: &CompressionConfig,
    initial_solution: Option<&SPSolution>
) -> anyhow::Result<SPSolution> {
    optimize_with_policy(instance, rng, sol_listener, terminator, expl_config, cmpr_config, initial_solution, false)
}

fn item_count(instance: &SPInstance) -> usize {
    instance.items.iter().fold(0usize, |n, (_, qty)| n.saturating_add(*qty))
}

// On series, many permutations move interchangeable copies. Give both the
// parallel and serial searches a chance to restart from a different layout
// before one stagnant attempt consumes the remaining time.
fn limit_stagnation(sep: &mut SeparatorConfig) {
    sep.iter_no_imprv_limit = sep.iter_no_imprv_limit.min(50);
    sep.strike_limit = sep.strike_limit.min(2);
}

// Number of serial candidates and whether parallel exploration may reduce its step.
fn configure_candidates(
    instance: &SPInstance,
    exploration: &mut ExplorationConfig,
    compression: &mut CompressionConfig,
) -> (usize, bool) {
    if exploration.separator_config.n_workers == 1 {
        return (serial_candidates(instance, exploration, compression), false);
    }
    // Repeated parts offer interchangeable moves. Shorten unproductive
    // attempts without increasing the number of physical workers.
    if exploration.separator_config.n_workers > 1
        && compression.separator_config.n_workers > 1
        && instance.items.len() >= 2
        && item_count(instance) > instance.items.len()
        && instance.items.iter().all(|(i, _)| *i.allowed_orientations().rotations() != RotationRange::Continuous)
    {
        exploration.shrink_step = 0.003;
        for sep in [&mut exploration.separator_config, &mut compression.separator_config] {
            sep.sample_config = SampleConfig {
                n_container_samples: 20,
                n_focussed_samples: 12,
                n_coord_descents: 2,
            };
            limit_stagnation(sep);
        }
        return (1, true);
    }
    (1, false)
}

// A candidate is a separate ordering of the same moves. It does not own a thread.
fn serial_candidate_count(
    instance: &SPInstance,
    exploration: &ExplorationConfig,
    compression: &CompressionConfig,
) -> usize {
    if exploration.separator_config.n_workers != 1
        || compression.separator_config.n_workers != 1
        || instance.items.len() < 2
        || instance.items.iter().any(|(i, _)| *i.allowed_orientations().rotations() == RotationRange::Continuous)
    {
        return 1;
    }
    let n = item_count(instance);
    let large = n >= 64 && n < 4 * instance.items.len();
    // Each extra candidate owns a triangular PairMatrix of CTEntry values.
    // Cap their combined footprint even on wasm32, before any allocation.
    const EXTRA_MATRIX_BYTES: usize = 32 * 1024 * 1024;
    let entries = n.saturating_mul(n.saturating_add(1)) / 2;
    let bytes = entries.saturating_mul(size_of::<crate::quantify::tracker::CTEntry>());
    let affordable = EXTRA_MATRIX_BYTES / bytes.max(1);
    if affordable == 0 {
        return 1;
    }
    if large && affordable >= 2 { 3 } else { 2 }
}

/// Whether a timed standalone strip search uses multiple edge-guided starts.
/// The caller checks that the search is time-bounded and starts from scratch.
pub fn uses_repeated_bar_search(
    instance: &SPInstance,
    expl_config: &ExplorationConfig,
    cmpr_config: &CompressionConfig,
) -> bool {
    serial_candidate_count(instance, expl_config, cmpr_config) == 3
        && lbf::has_repeated_long_bars(instance)
}

fn serial_candidates(
    instance: &SPInstance,
    exploration: &mut ExplorationConfig,
    compression: &mut CompressionConfig,
) -> usize {
    let count = serial_candidate_count(instance, exploration, compression);
    if count == 1 {
        return count;
    }
    let n = item_count(instance);
    let large = n >= 64 && n < 4 * instance.items.len();
    let samples = SampleConfig {
        n_container_samples: if large { 16 } else { 20 },
        n_focussed_samples: if large { 10 } else { 12 },
        n_coord_descents: if large { 1 } else { 2 },
    };
    exploration.shrink_step = 0.003;
    for sep in [&mut exploration.separator_config, &mut compression.separator_config] {
        sep.sample_config = samples;
        if n > instance.items.len() {
            limit_stagnation(sep);
        }
    }
    count
}

// Consume the entire separator so its trackers, workers and local pool are
// released before allocating their counterparts for compression.
fn into_problem(separator: Separator) -> SPProblem {
    separator.prob
}

// Keep the separator's random stream independent of the number of starts.
// Charge construction to exploration and estimate the cost of the next
// attempt before spending more than a sixth of that budget on starts.
fn construct_mixed_series(
    instance: SPInstance,
    mut rng: Xoshiro256PlusPlus,
    budget: &mut Duration,
) -> anyhow::Result<SPProblem> {
    let start = jagua_rs::Instant::now();
    let samples = SampleConfig {
        n_container_samples: 240,
        n_focussed_samples: 2048,
        ..LBF_SAMPLE_CONFIG
    };
    let mut best = LBFBuilder::new(instance, rng.clone(), samples)?.construct()?;
    let first_cost = start.elapsed();
    for _ in 1..3 {
        if start.elapsed().saturating_add(first_cost) > *budget / 6 {
            break;
        }
        let next = Xoshiro256PlusPlus::seed_from_u64(rng.next_u64());
        let trial = LBFBuilder::new(best.instance.clone(), next, samples)?;
        if let Ok(other) = trial.construct()
            && other.prob.strip_width() < best.prob.strip_width()
        {
            best = other;
        }
    }
    *budget = budget.saturating_sub(start.elapsed());
    Ok(best.prob)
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
) -> anyhow::Result<SPSolution> {
    let mut next_rng = || Xoshiro256PlusPlus::seed_from_u64(rng.next_u64());
    let (mut exploration, mut compression) = (*expl_config, *cmpr_config);
    let (candidates, backoff) = if timed_spp {
        configure_candidates(&instance, &mut exploration, &mut compression)
    } else {
        (1, false)
    };

    // First build an initial solution if none is provided
    let start_prob = match initial_solution {
        // When long bars repeat, random draws miss the narrow lanes they leave.
        None if timed_spp && uses_repeated_bar_search(&instance, expl_config, cmpr_config) => {
            construct_mixed_series(instance, next_rng(), &mut exploration.time_limit)?
        }
        None => LBFBuilder::new(instance, next_rng(), LBF_SAMPLE_CONFIG)?.construct()?.prob,
        Some(init_sol) => {
            info!("[OPT] warm starting from provided initial solution");
            let mut prob = jagua_rs::probs::spp::entities::SPProblem::new(instance)?;
            prob.restore(init_sol);
            prob
        }
    };

    // Begin by executing the exploration phase
    let (expl_config, cmpr_config) = (&exploration, &compression);
    sol_listener.report_phase(OptimizationPhase::Exploration);
    terminator.new_timeout(expl_config.time_limit);
    let mut expl_separator = Separator::new(start_prob, next_rng(), expl_config.separator_config);
    expl_separator.add_serial_candidates(candidates);
    let solutions = exploration_with_backoff(
        &mut expl_separator,
        sol_listener,
        terminator,
        expl_config,
        backoff,
    );
    let final_explore_sol = solutions.into_iter().next_back().unwrap();
    let cmpr_prob = into_problem(expl_separator);

    // Start the compression phase from the final solution from the exploration phase
    sol_listener.report_phase(OptimizationPhase::Compression);
    terminator.new_timeout(cmpr_config.time_limit);
    let mut cmpr_separator = Separator::new(cmpr_prob, next_rng(), cmpr_config.separator_config);
    cmpr_separator.add_serial_candidates(candidates);
    let cmpr_sol = compression_phase(
        &mut cmpr_separator,
        &final_explore_sol,
        sol_listener,
        terminator,
        cmpr_config,
    );

    sol_listener.report(ReportType::Final, &cmpr_sol);

    // Return the final compressed solution
    Ok(cmpr_sol)
}

/// Conservative lower bound on strip width, including the container's inset.
/// Leave relative slack for f32 rotation and bounding-box rounding near exact fits.
fn strip_width_lower_bound(prob: &SPProblem) -> f32 {
    const REL_TOL: f32 = 1e-6;
    let container = prob.layout().container().outer_cd().bbox();
    let width_inset = prob.strip_width() - container.width();
    let area: f64 = prob.instance().items.iter()
        .map(|(item, qty)| f64::from(item.shape_cd().area()) * *qty as f64)
        .sum();
    let mut width_lower_bound = (area / f64::from(container.height())) as f32 * (1.0 - REL_TOL);

    for (item, _) in &prob.instance().items {
        let rotations = match item.allowed_orientations().rotations() {
            RotationRange::None => &[0.0][..],
            RotationRange::Discrete(rotations) => rotations.as_slice(),
            // ponytail: continuous rotations use only the area bound; add exact rotational bounds if this is too weak.
            RotationRange::Continuous => continue,
        };
        let tolerance = item.shape_cd().diameter() * REL_TOL;
        let mut shape = item.shape_cd().as_ref().clone();
        let item_width = rotations.iter()
            .filter_map(|&rotation| {
                let bbox = shape.transform_from(item.shape_cd().as_ref(), &Transformation::from_rotation(rotation)).bbox();
                (bbox.height() <= container.height() + tolerance)
                    .then_some((bbox.width() - tolerance).max(0.0))
            })
            .fold(f32::INFINITY, f32::min);
        width_lower_bound = width_lower_bound.max(item_width);
    }
    width_lower_bound + width_inset
}


#[cfg(test)]
mod tests {
    use super::*;
    use jagua_rs::io::import::Importer;
    use jagua_rs::probs::spp::io::import_instance;

    fn series() -> SPInstance {
        series_with_angles(false)
    }

    fn series_with_angles(continuous: bool) -> SPInstance {
        let input = serde_json::from_value(serde_json::json!({
            "name": "series", "strip_height": 100,
            "items": [
                {"id": 0, "demand": 2, "orientation": {"rotation":{"mode":"discrete","angles":[0,90]}},
                 "shape": {"type":"simple_polygon","data":[[0,0],[20,0],[20,10],[0,10]]}},
                {"id": 1, "demand": 1, "orientation": {"rotation": if continuous { serde_json::json!({"mode":"continuous"}) } else { serde_json::json!({"mode":"discrete","angles":[0]}) }},
                 "shape": {"type":"simple_polygon","data":[[0,0],[15,0],[0,30]]}}
            ]
        })).unwrap();
        let importer = Importer::new(DEFAULT_SPARROW_CONFIG.cde_config, None, None);
        import_instance(&importer, &input).unwrap()
    }

    #[test]
    fn lbf_bound_preserves_ties_and_rejects_strictly_worse_positions() {
        use crate::eval::lbf_evaluator::LBFEvaluator;
        use crate::eval::sample_eval::{SampleEval, SampleEvaluator};
        use jagua_rs::geometry::DTransformation;

        let instance = series_with_angles(true);
        let mut prob = SPProblem::new(instance.clone()).unwrap();
        prob.change_strip_width(200.).unwrap();
        let mut eval = LBFEvaluator::new(prob.layout(), instance.item(1));
        for i in 0..24 {
            let dt = DTransformation::new(i as f32 * 0.175, (60., 50.));
            let exact = eval.evaluate_sample(dt, None);
            let SampleEval::Clear { loss } = exact else { panic!("clear position expected") };
            // Includes rotations beyond the cache capacity. Coordinate descent
            // may move to an approximately tied sample in either direction.
            let near = SampleEval::Clear { loss: loss.next_down() };
            assert_eq!(eval.evaluate_sample(dt, Some(near)), exact);
        }
        let worse = DTransformation::new(0., (120., 50.));
        let best = eval.evaluate_sample(DTransformation::new(0., (60., 50.)), None);
        assert!(matches!(eval.evaluate_sample(worse, None), SampleEval::Clear { .. }));
        assert_eq!(eval.evaluate_sample(worse, Some(best)), SampleEval::Invalid);
    }

    #[test]
    fn lbf_bound_keeps_the_same_placements_evaluation_counts_and_random_stream() {
        use crate::eval::lbf_evaluator::LBFEvaluator;
        use crate::eval::sample_eval::{SampleEval, SampleEvaluator};
        use crate::sample::search::search_placement;
        use jagua_rs::geometry::DTransformation;
        use jagua_rs::probs::spp::entities::SPPlacement;

        struct Full<'a>(LBFEvaluator<'a>);
        impl SampleEvaluator for Full<'_> {
            fn evaluate_sample(&mut self, dt: DTransformation, _: Option<SampleEval>) -> SampleEval {
                self.0.evaluate_sample(dt, None)
            }
            fn n_evals(&self) -> usize {
                self.0.n_evals()
            }
        }

        for continuous in [false, true] {
            let instance = series_with_angles(continuous);
            for seed in [42, 139, 357] {
                let mut prob = SPProblem::new(instance.clone()).unwrap();
                prob.change_strip_width(200.).unwrap();
                let mut rng = Xoshiro256PlusPlus::seed_from_u64(seed);
                for item_idx in [0, 1, 0] {
                    let item = instance.item(item_idx);
                    let layout = prob.layout();
                    let mut reference = rng.clone();
                    let expected = search_placement(
                        layout, item, None, Full(LBFEvaluator::new(layout, item)), LBF_SAMPLE_CONFIG, &mut reference,
                    );
                    let actual = search_placement(
                        layout, item, None, LBFEvaluator::new(layout, item), LBF_SAMPLE_CONFIG, &mut rng,
                    );
                    assert_eq!(actual, expected);
                    assert_eq!(rng.clone().next_u64(), reference.next_u64());
                    let (d_transf, _) = actual.0.unwrap();
                    prob.place_item(SPPlacement { item_idx, d_transf });
                }
            }
        }
    }

    #[test]
    fn edge_starts_fit_repeated_bars_without_uniform_draws() {
        let input = serde_json::from_value(serde_json::json!({
            "name": "slats", "strip_height": 100,
            "items": [
                {"id": 0, "demand": 5, "orientation": {"rotation":{"mode":"discrete","angles":[0,90]}},
                 "shape": {"type":"simple_polygon","data":[[0,0],[62,0],[62,4],[0,4]]}},
                {"id": 1, "demand": 2, "orientation": {"rotation":{"mode":"discrete","angles":[0]}},
                 "shape": {"type":"simple_polygon","data":[[0,0],[12,0],[12,12],[0,12]]}}
            ]
        })).unwrap();
        let importer = Importer::new(DEFAULT_SPARROW_CONFIG.cde_config, None, None);
        let mut instance = import_instance(&importer, &input).unwrap();
        assert!(lbf::has_repeated_long_bars(&instance));
        let samples = SampleConfig {
            n_container_samples: 0,
            n_focussed_samples: 32,
            ..LBF_SAMPLE_CONFIG
        };
        let builder = LBFBuilder::new(instance.clone(), Xoshiro256PlusPlus::seed_from_u64(2), samples)
            .unwrap().construct().unwrap();
        assert_eq!(builder.prob.n_placed_items(), 7);
        assert!(builder.prob.layout().is_collision_free());
        // The bars must be upright and share the width with the small squares.
        assert!(builder.prob.strip_width() < 21.0);
        // The budget decision and construction must agree on mixed series.
        // Only quantity, orientation and dimensions are read by this check.
        let mut cfg = DEFAULT_SPARROW_CONFIG;
        cfg.expl_cfg.separator_config.n_workers = 1;
        cfg.cmpr_cfg.separator_config.n_workers = 1;
        let eligible = |s: &SPInstance, c: &SparrowConfig| {
            uses_repeated_bar_search(s, &c.expl_cfg, &c.cmpr_cfg)
        };
        assert!(!eligible(&instance, &cfg));
        let mut large = instance.clone();
        large.items.resize(32, instance.items[1].clone());
        assert!(eligible(&large, &cfg));
        cfg.cmpr_cfg.separator_config.n_workers = 2;
        assert!(!eligible(&large, &cfg));
        instance.items[0].1 = 1;
        assert!(!lbf::has_repeated_long_bars(&instance));
        instance.items[0].1 = 5;
        instance.base_strip.fixed_height = 200.0;
        assert!(!lbf::has_repeated_long_bars(&instance));
        assert!(!lbf::has_repeated_long_bars(&series()));
    }

    #[test]
    fn extra_starts_preserve_the_first_fit_and_debit_exploration() {
        let rng = Xoshiro256PlusPlus::seed_from_u64(7);
        let mut no_time = Duration::ZERO;
        let first = construct_mixed_series(series(), rng.clone(), &mut no_time).unwrap();
        assert_eq!(no_time, Duration::ZERO);
        let initial = Duration::from_secs(5);
        let mut remaining = initial;
        let best = construct_mixed_series(series(), rng, &mut remaining).unwrap();
        assert!(remaining < initial);
        assert!(best.strip_width() <= first.strip_width());
        assert!(best.layout().is_collision_free());
        assert_eq!(best.n_placed_items(), first.n_placed_items());
    }

    #[test]
    fn extra_pair_matrices_fit_the_shared_memory_budget() {
        let mut instance = series();
        for (qty, expected) in [(64, 3), (2047, 3), (2048, 2), (2895, 2), (2896, 1), (usize::MAX, 1)] {
            // Exercise the three-candidate policy up to its allocation cap.
            // Only orientation and demand are consulted during configuration.
            let types = qty.min(2896).div_ceil(2);
            instance.items.resize(types, instance.items[1].clone());
            instance.items[0].1 = qty - (types - 1);
            let mut cfg = DEFAULT_SPARROW_CONFIG;
            cfg.expl_cfg.separator_config.n_workers = 1;
            cfg.cmpr_cfg.separator_config.n_workers = 1;
            let (count, backoff) = configure_candidates(&instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg);
            assert!(!backoff);
            assert_eq!(count, expected, "quantity {qty}");
            if count == 1 {
                assert_eq!(cfg.expl_cfg.shrink_step, DEFAULT_SPARROW_CONFIG.expl_cfg.shrink_step);
            }
        }
        instance.items[0].1 = usize::MAX;
        assert_eq!(item_count(&instance), usize::MAX);
    }

    #[test]
    fn serial_series_balance_candidate_count_and_local_search() {
        for (qty, types, candidates, descents) in [
            (63, 20, 2, 2),
            (64, 20, 3, 1),
            (79, 20, 3, 1),
            (80, 20, 2, 2),
            (80, 5, 2, 2),
        ] {
            let mut instance = series();
            instance.items.resize(types, instance.items[1].clone());
            instance.items[0].1 = qty - (types - 1);
            for workers in [1, 3] {
                let mut cfg = DEFAULT_SPARROW_CONFIG;
                cfg.expl_cfg.separator_config.n_workers = workers;
                cfg.cmpr_cfg.separator_config.n_workers = workers;
                let (count, backoff) = configure_candidates(&instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg);
                assert_eq!(backoff, workers > 1);
                assert_eq!(count, if workers == 1 { candidates } else { 1 });
                for sep in [cfg.expl_cfg.separator_config, cfg.cmpr_cfg.separator_config] {
                    assert_eq!(sep.n_workers, workers);
                    assert_eq!(sep.sample_config.n_coord_descents, if workers == 1 { descents } else { 2 });
                }
            }
        }
    }

    #[test]
    fn serial_series_caps_stagnation_but_not_single_copy_orders() {
        let mut instance = series();
        let mut cfg = DEFAULT_SPARROW_CONFIG;
        cfg.expl_cfg.separator_config.n_workers = 1;
        cfg.cmpr_cfg.separator_config.n_workers = 1;
        cfg.cmpr_cfg.separator_config.iter_no_imprv_limit = 17;
        cfg.cmpr_cfg.separator_config.strike_limit = 1;
        let mut single = cfg;
        assert_eq!(configure_candidates(&instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg), (2, false));
        let limits = |sep: SeparatorConfig| (sep.iter_no_imprv_limit, sep.strike_limit);
        assert_eq!(limits(cfg.expl_cfg.separator_config), (50, 2));
        assert_eq!(limits(cfg.cmpr_cfg.separator_config), (17, 1));

        instance.items[0].1 = 1;
        let before = limits(single.expl_cfg.separator_config);
        configure_candidates(&instance, &mut single.expl_cfg, &mut single.cmpr_cfg);
        assert_eq!(limits(single.expl_cfg.separator_config), before);
    }

    #[test]
    fn parallel_series_keeps_worker_counts_and_caps_attempts_in_both_phases() {
        let mut cfg = DEFAULT_SPARROW_CONFIG;
        cfg.expl_cfg.separator_config.n_workers = 2;
        cfg.cmpr_cfg.separator_config.n_workers = 3;
        cfg.cmpr_cfg.separator_config.iter_no_imprv_limit = 17;
        assert_eq!(configure_candidates(&series(), &mut cfg.expl_cfg, &mut cfg.cmpr_cfg), (1, true));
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
            assert_eq!(configure_candidates(instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg), (1, false));
            assert_eq!(format!("{cfg:?}"), before);
        };
        instance.items[0].1 = 1;
        unchanged(&instance);
        instance.items[0].1 = 2;
        instance = series_with_angles(true);
        unchanged(&instance);
        instance.items.pop();
        unchanged(&instance);
    }
}
