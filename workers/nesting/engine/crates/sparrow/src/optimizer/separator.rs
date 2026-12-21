use crate::optimizer::worker::{SepStats, SeparatorWorker};
use crate::optimizer::Terminator;
use crate::quantify::tracker::{CTSnapshot, CollisionTracker};
use crate::sample::search::SampleConfig;
use crate::util::assertions::tracker_matches_layout;
use crate::util::listener::{ReportType, SeparationProgress, SeparationResult, SolutionListener};
use crate::FMT;
use itertools::Itertools;
use jagua_rs::entities::PItemKey;
use jagua_rs::geometry::DTransformation;
use jagua_rs::probs::spp::entities::{SPPlacement, SPProblem, SPSolution};
use jagua_rs::Instant;
use log::{debug, error, log, Level};
use ordered_float::OrderedFloat;
use rand::{Rng, RngExt, SeedableRng};
use rand::rngs::Xoshiro256PlusPlus;
use rayon::iter::IntoParallelRefMutIterator;
use rayon::iter::ParallelIterator;
use rayon::ThreadPool;

#[derive(Debug, Clone, Copy)]
pub struct SeparatorConfig {
    pub iter_no_imprv_limit: usize,
    pub strike_limit: usize,
    pub n_workers: usize,
    pub log_level: Level,
    pub sample_config: SampleConfig,
}

pub struct Separator {
    pub rng: Xoshiro256PlusPlus,
    pub prob: SPProblem,
    pub ct: CollisionTracker,
    pub total_evals: usize,
    pub workers: Vec<SeparatorWorker>,
    pub config: SeparatorConfig,
    pub thread_pool: Option<ThreadPool>,
}

impl Separator {
    pub fn new(prob: SPProblem, mut rng: Xoshiro256PlusPlus, config: SeparatorConfig) -> Self {
        let ct = CollisionTracker::new(prob.layout());
        let workers = (0..config.n_workers).map(|_|
            SeparatorWorker {
                prob: prob.clone(),
                ct: ct.clone(),
                rng: Xoshiro256PlusPlus::seed_from_u64(rng.random()),
                sample_config: config.sample_config,
            }).collect();

        // P7 (plan PERF-UX 2026-09-05, comptabilité threads) : le pool local
        // du separator est borné au budget RAYON_NUM_THREADS posé par le
        // worker (tiers : 1/4/8). Sans cette borne, un job à budget 1
        // spawnait quand même 3 threads separator — les jetons compute
        // étaient fictifs. À budget 1, on tourne inline comme en wasm.
        let thread_budget = std::env::var("RAYON_NUM_THREADS")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&n| n >= 1);
        let effective_workers = match thread_budget {
            Some(budget) => config.n_workers.min(budget),
            None => config.n_workers,
        };
        let pool = if cfg!(target_arch = "wasm32") || effective_workers <= 1 {
            // On wasm32 no OS threads exist; with a single worker a rayon
            // pool only adds scheduling jitter — run inline everywhere (the
            // mono-walk shape the browser uses, AGENTS.md moteur).
            None
        } else {
            // Create a local thread pool to keep using the same threads for the same optimization (helps the OS scheduler)
            Some(rayon::ThreadPoolBuilder::new().num_threads(effective_workers).build().unwrap())
        };

        Self {
            prob,
            rng,
            ct,
            total_evals: 0,
            workers,
            config,
            thread_pool: pool,
        }
    }

    /// Grow the candidate set only after sizing the pool from the physical
    /// worker budget. With one worker the existing sequential reduction runs
    /// every candidate from the same snapshot, on the calling thread.
    pub(super) fn add_serial_candidates(&mut self, count: usize) {
        if self.config.n_workers != 1 || self.thread_pool.is_some() {
            return;
        }
        for _ in self.workers.len()..count {
            self.workers.push(SeparatorWorker {
                prob: self.prob.clone(),
                ct: self.ct.clone(),
                rng: Xoshiro256PlusPlus::seed_from_u64(self.rng.random()),
                sample_config: self.config.sample_config,
            });
        }
    }

    /// Algorithm 9 from https://doi.org/10.48550/arXiv.2509.13329
    pub fn separate(&mut self, term: &impl Terminator, sol_listener: &mut impl SolutionListener) -> (SPSolution, CTSnapshot) {
        let mut min_loss_sol = (self.prob.save(), self.ct.save());
        let mut min_loss = self.ct.get_total_loss();
        let strip_width = self.prob.strip_width();
        let density = self.prob.density() * 100.0;
        let progress = |iteration, min_loss| SeparationProgress { strip_width, density, iteration, min_loss };
        sol_listener.report_separation_progress(progress(0, min_loss));
        log!(self.config.log_level,"[SEP] separating at width: {:.3} and loss: {} ", self.prob.strip_width(), FMT().fmt2(min_loss));

        let mut n_strikes = 0;
        let mut n_iter = 0;
        let mut sep_stats = SepStats { total_moves: 0, total_evals: 0 };
        let start = Instant::now();

        let serial_candidates = self.config.n_workers == 1 && self.workers.len() > 1;
        // As long as the strike limit is not reached, and the solution is not yet separated.
        'outer: while n_strikes < self.config.strike_limit && !term.kill() {
            let mut n_iter_no_improvement = 0;

            let initial_strike_loss = self.ct.get_total_loss();
            debug!("[SEP] [s:{n_strikes},i:{n_iter}]     init_l: {}",FMT().fmt2(initial_strike_loss));

            while n_iter_no_improvement < self.config.iter_no_imprv_limit {
                if serial_candidates && term.kill() {
                    self.rollback(&min_loss_sol.0, Some(&min_loss_sol.1));
                    break 'outer;
                }
                let (loss_before, w_loss_before) = (self.ct.get_total_loss(), self.ct.get_total_weighted_loss(),);
                sep_stats += self.move_items_multi();
                let (loss, w_loss) = (self.ct.get_total_loss(), self.ct.get_total_weighted_loss(),);

                debug!("[SEP] [s:{n_strikes},i:{n_iter}] ( ) l: {} -> {}, wl: {} -> {}, (min l: {})", FMT().fmt2(loss_before), FMT().fmt2(loss), FMT().fmt2(w_loss_before), FMT().fmt2(w_loss), FMT().fmt2(min_loss));
                debug_assert!(w_loss <= w_loss_before * 1.001, "weighted loss should not increase: {} -> {}", FMT().fmt2(w_loss), FMT().fmt2(w_loss_before));

                if loss == 0.0 {
                    //All collisions are resolved
                    log!(self.config.log_level,"[SEP] [s:{n_strikes},i:{n_iter}] (S)  min_l: {}",FMT().fmt2(loss));
                    min_loss_sol = (self.prob.save(), self.ct.save());
                    sol_listener.report_separation_progress(progress(n_iter + 1, loss));
                    break 'outer;
                } else if loss < min_loss {
                    //Not all collisions are resolved, but we found a new 'best' solution
                    log!(self.config.log_level,"[SEP] [s:{n_strikes},i:{n_iter}] (*) min_l: {}",FMT().fmt2(loss));
                    sol_listener.report(ReportType::ExplImproving, &self.prob.save());
                    if loss < min_loss * 0.98 {
                        //Reset the `iter_no_improvement` counter if the best solution is a substantial improvement
                        n_iter_no_improvement = 0;
                    }
                    min_loss_sol = (self.prob.save(), self.ct.save());
                    min_loss = loss;
                } else {
                    // No improvement this iteration
                    n_iter_no_improvement += 1;
                }

                sol_listener.report_separation_progress(progress(n_iter + 1, min_loss));
                // Update the GLS weights
                self.ct.update_weights();
                n_iter += 1;
            }

            if initial_strike_loss * 0.98 <= min_loss {
                // No substantial improvement during this attempt, add a strike
                n_strikes += 1;
            } else {
                // Substantial improvement, reset strike counter
                n_strikes = 0;
            }
            self.rollback(&min_loss_sol.0, Some(&min_loss_sol.1));
        }
        let secs = start.elapsed().as_secs_f32();
        self.total_evals += sep_stats.total_evals;
        log!(self.config.log_level, "[SEP] finished, evals/s: {} K, evals/move: {}, moves/s: {}, iter/s: {}, #workers: {}, total {:.3}s",
            (sep_stats.total_evals as f32/ (1000.0 * secs)) as usize,
            FMT().fmt2(sep_stats.total_evals as f32 / sep_stats.total_moves as f32),
            FMT().fmt2(sep_stats.total_moves as f32 / secs),
            FMT().fmt2(n_iter as f32 / secs),
            self.workers.len(),
            FMT().fmt2(secs),
        );
        sol_listener.report_separation_result(SeparationResult {
            success: self.ct.get_total_loss() == 0.0,
            elapsed_seconds: secs,
            total_evals: sep_stats.total_evals,
            total_moves: sep_stats.total_moves,
            iterations: n_iter,
        });

        // Return the best solution found: a feasible one if separation was successful, otherwise the 'least' infeasible one
        (min_loss_sol.0, min_loss_sol.1)
    }

    /// Algorithm 10 from https://doi.org/10.48550/arXiv.2509.13329
    fn move_items_multi(&mut self) -> SepStats {
        if self.workers.len() == 1 {
            // The sole worker owns the live master state while moving items.
            // Swapping the entire problem keeps its CDE and slot keys together
            // with the tracker. No snapshot or tracker clone is needed.
            let worker = &mut self.workers[0];
            std::mem::swap(&mut self.prob, &mut worker.prob);
            std::mem::swap(&mut self.ct, &mut worker.ct);
            let stats = worker.move_items();
            std::mem::swap(&mut self.prob, &mut worker.prob);
            std::mem::swap(&mut self.ct, &mut worker.ct);
            return stats;
        }
        let master_sol = self.prob.save();

        // Each branch builds its own closure (borrowck) — parallel via the
        // local pool when present, sequential otherwise (wasm / mono-walk).
        let sep_report = if self.thread_pool.is_some() {
            let mut separate_multi = || -> SepStats {
                self.workers.par_iter_mut().map(|worker| {
                    // Sync the workers with the master
                    worker.load(&master_sol, &self.ct);
                    // Let all of them run `move_items` with unique random orderings in which the items are moved
                    worker.move_items()
                }).sum()
            };
            self.thread_pool.as_mut().unwrap().install(&mut separate_multi)
        } else {
            self.workers.iter_mut().map(|worker| {
                worker.load(&master_sol, &self.ct);
                worker.move_items()
            }).sum()
        };

        debug!("[MOD] optimizers w_o's: {:?}",self.workers.iter().map(|opt| opt.ct.get_total_weighted_loss()).collect_vec());

        // Check what run yielded the best solution (lowest collision quantification)
        let (best_sol, best_ct) = self.workers.iter_mut()
            .min_by_key(|opt| OrderedFloat(opt.ct.get_total_weighted_loss()))
            .map(|opt| (opt.prob.save(), &opt.ct))
            .unwrap();

        // Load this 'best' solution into the master, effectively throwing away all other work.
        self.prob.restore(&best_sol);
        self.ct = best_ct.clone();

        sep_report
    }

    pub fn rollback(&mut self, sol: &SPSolution, ots: Option<&CTSnapshot>) {
        debug_assert!(sol.strip_width() == self.prob.strip_width());
        self.prob.restore(sol);

        match ots {
            Some(ots) => {
                //if a snapshot of the tracker was provided, restore it
                self.ct.restore_but_keep_weights(ots, self.prob.layout());
            }
            None => {
                //otherwise, rebuild it
                self.ct = CollisionTracker::new(self.prob.layout());
            }
        }
    }

    pub fn move_item(&mut self, pk: PItemKey, d_transf: DTransformation) -> PItemKey {
        debug_assert!(tracker_matches_layout(&self.ct, self.prob.layout()));

        let item_idx = self.prob.layout().placed_items()[pk].item().idx();

        let old_loss = self.ct.get_loss(pk);
        let old_weighted_loss = self.ct.get_weighted_loss(pk);

        //Remove the item from the problem
        self.prob.remove_item(pk);

        //Place the item again but with a new transformation
        let new_pk = self.prob.place_item(SPPlacement{d_transf,item_idx});

        self.ct.register_item_move(self.prob.layout(), pk, new_pk);

        let new_loss = self.ct.get_loss(new_pk);
        let new_weighted_loss = self.ct.get_weighted_loss(new_pk);

        debug!("[MV] moved item {} from from l: {}, wl: {} to l+1: {}, wl+1: {}"
            ,item_idx,FMT().fmt2(old_loss),FMT().fmt2(old_weighted_loss),FMT().fmt2(new_loss),FMT().fmt2(new_weighted_loss));

        debug_assert!(tracker_matches_layout(&self.ct, self.prob.layout()));

        new_pk
    }

    pub fn change_strip_width(&mut self, new_width: f32, split_position: Option<f32>) -> anyhow::Result<()> {
        //if no split position is provided, use the center of the strip
        let split_position = split_position.unwrap_or(self.prob.strip_width() / 2.0);
        let delta = new_width - self.prob.strip_width();

        //shift all items right of the split position
        let items_to_shift = self.prob.layout().placed_items().iter()
            .filter(|(_, pi)| pi.shape().centroid().0 > split_position)
            .map(|(k, pi)| (k, pi.d_transf()))
            .collect_vec();

        self.prob.change_strip_width(new_width)
            .inspect_err(|error| error!("[SEP] unexpected resize failure at width {new_width:.3}: {error:#}"))?;

        // The tracker still describes the old container; rebuild it after all shifts.
        for (pik, dtransf) in items_to_shift {
            let existing_transf = dtransf.compose();
            let new_transf = existing_transf.translate((delta, 0.0));
            let placement = self.prob.remove_item(pik);
            self.prob.place_item(SPPlacement {
                item_idx: placement.item_idx,
                d_transf: new_transf.decompose(),
            });
        }

        //rebuild the collision tracker
        self.ct = CollisionTracker::new(self.prob.layout());

        //rebuild the workers
        self.workers.iter_mut().for_each(|opt| {
            *opt = SeparatorWorker {
                prob: self.prob.clone(),
                ct: self.ct.clone(),
                rng: Xoshiro256PlusPlus::seed_from_u64(self.rng.random()),
                sample_config: self.config.sample_config,
            };
        });
        debug!("[SEP] changed strip width to {:.3}", new_width);
        Ok(())
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use jagua_rs::io::import::Importer;
    use jagua_rs::probs::spp::entities::{SPInstance, SPPlacement};
    use jagua_rs::probs::spp::io::{ext_repr::ExtSPInstance, import_instance};

    fn mixed_instance(qty: usize) -> SPInstance {
        mixed_with_angles(qty, false)
    }

    fn mixed_with_angles(qty: usize, continuous: bool) -> SPInstance {
        let ext: ExtSPInstance = serde_json::from_value(serde_json::json!({
            "name": "mixed", "strip_height": 100,
            "items": [
                {"id": 0, "demand": qty-1, "orientation": {"rotation":{"mode":"discrete","angles":[0,90]}},
                 "shape": {"type": "simple_polygon", "data": [[0,0],[20,0],[20,20],[0,20]]}},
                {"id": 1, "demand": 1, "orientation": {"rotation": if continuous { serde_json::json!({"mode":"continuous"}) } else { serde_json::json!({"mode":"discrete","angles":[0]}) }},
                 "shape": {"type": "simple_polygon", "data": [[0,0],[10,0],[10,20],[0,20]]}}
            ]
        })).unwrap();
        let defaults = crate::config::DEFAULT_SPARROW_CONFIG;
        import_instance(&Importer::new(defaults.cde_config, None, None), &ext).unwrap()
    }

    #[test]
    fn serial_candidates_keep_one_physical_worker_in_both_phases() {
        let items: Vec<_> = (0..32).map(|id| {
            let w = 10 + id;
            serde_json::json!({
                "id": id, "demand": 2,
                "orientation": {"rotation":{"mode":"discrete","angles":[0,90]}},
                "shape": {"type":"simple_polygon","data":[[0,0],[w,0],[w,20],[0,20]]}
            })
        }).collect();
        let ext: ExtSPInstance = serde_json::from_value(serde_json::json!({
            "name": "diverse", "strip_height": 100, "items": items
        })).unwrap();
        let importer = Importer::new(crate::config::DEFAULT_SPARROW_CONFIG.cde_config, None, None);
        let diverse = import_instance(&importer, &ext).unwrap();
        for (instance, expected, samples) in [
            (mixed_instance(63), 2, (20, 12, 2)),
            (mixed_instance(64), 2, (20, 12, 2)),
            (diverse, 3, (16, 10, 1)),
        ] {
            let mut cfg = crate::config::DEFAULT_SPARROW_CONFIG;
            cfg.expl_cfg.separator_config.n_workers = 1;
            cfg.cmpr_cfg.separator_config.n_workers = 1;
            let count = crate::optimizer::serial_candidates(&instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg);
            assert_eq!(count, expected);
            assert_eq!(cfg.expl_cfg.shrink_step, 0.003);
            for phase in [cfg.expl_cfg.separator_config, cfg.cmpr_cfg.separator_config] {
                let mut sep = Separator::new(SPProblem::new(instance.clone()).unwrap(),
                    Xoshiro256PlusPlus::seed_from_u64(42), phase);
                sep.add_serial_candidates(count);
                assert!(sep.thread_pool.is_none());
                assert_eq!(sep.config.n_workers, 1);
                assert_eq!(sep.workers.len(), expected);
                for worker in sep.workers {
                    let s = worker.sample_config;
                    assert_eq!((s.n_container_samples, s.n_focussed_samples, s.n_coord_descents), samples);
                }
            }
        }
    }

    #[test]
    fn serial_policy_skips_parallel_continuous_and_single_type_instances() {
        let mut instance = mixed_instance(4);
        let mut cfg = crate::config::DEFAULT_SPARROW_CONFIG;
        let untouched = |cfg: &mut crate::config::SparrowConfig, instance: &SPInstance| {
            let before = format!("{cfg:?}");
            let count = crate::optimizer::serial_candidates(instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg);
            assert_eq!(count, 1);
            assert_eq!(format!("{cfg:?}"), before);
        };
        untouched(&mut cfg, &instance);
        cfg.expl_cfg.separator_config.n_workers = 1;
        cfg.cmpr_cfg.separator_config.n_workers = 1;
        instance = mixed_with_angles(4, true);
        untouched(&mut cfg, &instance);
        instance.items.pop();
        untouched(&mut cfg, &instance);
    }

    #[test]
    fn serial_move_keeps_the_best_weighted_candidate() {
        let instance = mixed_instance(4);
        let mut prob = SPProblem::new(instance.clone()).unwrap();
        prob.change_strip_width(120.).unwrap();
        for (id, x) in [(0, 15.), (0, 18.), (0, 21.), (1, 24.)] {
            prob.place_item(SPPlacement { item_idx: id, d_transf: DTransformation::new(0., (x, 20.)) });
        }
        let mut cfg = crate::config::DEFAULT_SPARROW_CONFIG;
        cfg.expl_cfg.separator_config.n_workers = 1;
        cfg.cmpr_cfg.separator_config.n_workers = 1;
        let count = crate::optimizer::serial_candidates(&instance, &mut cfg.expl_cfg, &mut cfg.cmpr_cfg);
        let mut sep = Separator::new(prob, Xoshiro256PlusPlus::seed_from_u64(42), cfg.expl_cfg.separator_config);
        sep.add_serial_candidates(count);
        let stats = sep.move_items_multi();
        assert!(stats.total_evals > 0);
        assert_eq!(sep.prob.n_placed_items(), 4);
        let best = sep.workers.iter().map(|w| w.ct.get_total_weighted_loss()).fold(f32::INFINITY, f32::min);
        assert_eq!(sep.ct.get_total_weighted_loss(), best);
    }

    #[test]
    fn serial_candidates_recheck_termination_before_moving() {
        use std::{cell::Cell, time::Duration};

        struct StopOnSecondPoll(Cell<bool>);

        impl Terminator for StopOnSecondPoll {
            fn kill(&self) -> bool {
                self.0.replace(true)
            }

            fn new_timeout(&mut self, _: Duration) {
                unreachable!()
            }

            fn timeout_at(&self) -> Option<Instant> {
                None
            }
        }

        let instance = mixed_instance(4);
        let mut prob = SPProblem::new(instance.clone()).unwrap();
        prob.change_strip_width(120.).unwrap();
        for (id, x) in [(0, 15.), (0, 18.), (0, 21.), (1, 24.)] {
            prob.place_item(SPPlacement { item_idx: id, d_transf: DTransformation::new(0., (x, 20.)) });
        }
        let mut config = crate::config::DEFAULT_SPARROW_CONFIG.expl_cfg.separator_config;
        config.n_workers = 1;
        let mut sep = Separator::new(prob, Xoshiro256PlusPlus::seed_from_u64(42), config);
        sep.add_serial_candidates(2);
        assert!(sep.ct.get_total_loss() > 0.);
        #[derive(Default)]
        struct Listener(Option<SeparationResult>);
        impl SolutionListener for Listener {
            fn report(&mut self, _: ReportType, _: &SPSolution) {}
            fn report_separation_result(&mut self, stats: SeparationResult) {
                self.0 = Some(stats);
            }
        }
        let mut listener = Listener::default();
        sep.separate(&StopOnSecondPoll(Cell::new(false)), &mut listener);
        let stats = listener.0.unwrap();
        assert_eq!((stats.total_moves, stats.total_evals), (0, 0));
    }

    // Historical snapshot path, kept here as a reference for the inline path.
    fn move_with_snapshots(sep: &mut Separator) -> SepStats {
        let master = sep.prob.save();
        let worker = &mut sep.workers[0];
        worker.load(&master, &sep.ct);
        let stats = worker.move_items();
        let best = worker.prob.save();
        sep.prob.restore(&best);
        sep.ct = worker.ct.clone();
        stats
    }

    #[test]
    fn inline_moves_match_snapshot_reference() {
        let ext: ExtSPInstance = serde_json::from_value(serde_json::json!({
            "name": "inline-reference", "strip_height": 100.0,
            "items": [{"id": 0, "demand": 4, "orientation": {"rotation":{"mode":"discrete","angles":[0.0, 90.0]}},
                "shape": {"type": "simple_polygon", "data": [[0,0],[20,0],[20,20],[0,20],[0,0]]}}]
        })).unwrap();
        let defaults = crate::config::DEFAULT_SPARROW_CONFIG;
        let importer = Importer::new(defaults.cde_config, Some(0.001), Some((0.01, 0.01)));
        let instance = import_instance(&importer, &ext).unwrap();
        let mut prob = SPProblem::new(instance.clone()).unwrap();
        prob.change_strip_width(120.0).unwrap();
        for x in [5.0, 10.0, 15.0, 20.0] {
            prob.place_item(SPPlacement { item_idx: 0, d_transf: DTransformation::new(0.0, (x, 5.0)) });
        }
        let mut cfg = defaults.expl_cfg.separator_config;
        cfg.n_workers = 1;
        let make = || Separator::new(prob.clone(), Xoshiro256PlusPlus::seed_from_u64(42), cfg);
        let mut inline = make();
        let mut reference = make();
        for _ in 0..4 {
            let a = inline.move_items_multi();
            let b = move_with_snapshots(&mut reference);
            assert_eq!((a.total_moves, a.total_evals), (b.total_moves, b.total_evals));
            assert_eq!(inline.ct.get_total_loss().to_bits(), reference.ct.get_total_loss().to_bits());
            assert_eq!(inline.ct.get_total_weighted_loss().to_bits(), reference.ct.get_total_weighted_loss().to_bits());
            assert_eq!(inline.prob.item_demand_qtys(), reference.prob.item_demand_qtys());
            let poses = |p: &SPProblem| p.layout().placed_items().iter()
                .map(|(key, item)| (key, item.item().idx(), item.d_transf())).collect::<Vec<_>>();
            assert_eq!(poses(&inline.prob), poses(&reference.prob));
        }
    }
}
