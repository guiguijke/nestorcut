//! Final SPP clearance check on the exported poses before ranking walks.
//! A prefilled host is a solid obstacle here. Its contents will follow the
//! host during expansion. Open channels need their own raw-wall guard.
use super::{EngineConfig, ExtSPInstance, SpRun};
use crate::geometry_check::{
    Rings, bbox, bbox_gap, material_distance, min_pair_distance_upto, place_rings, rings_of_shape,
};
use jagua_rs::io::ext_repr::ExtPlacedItem;
use std::collections::BTreeMap;

pub(crate) fn repair(instance: &ExtSPInstance, config: &EngineConfig, runs: &mut Vec<SpRun>) {
    let gap = config.min_item_separation.unwrap_or_default();
    if gap <= 0.0 || config.raw_holes.as_ref().is_some_and(|h| !h.is_empty()) {
        return;
    }
    let mut shapes = BTreeMap::new();
    for item in &instance.items {
        let mut rings = rings_of_shape(&item.base.shape);
        if rings.len() != 1 {
            return;
        }
        shapes.insert(item.base.id, rings.remove(0));
    }
    let mut clearance_ok = Vec::with_capacity(runs.len());
    let mut best_feasible_count: Option<usize> = None;
    for run in runs.iter_mut() {
        let mut resolved = true;
        let width = config.max_strip_width.unwrap_or(run.solution.strip_width);
        let placed = &run.solution.layout.placed_items;
        let mut parts = Vec::with_capacity(placed.len());
        for p in placed {
            let Some(shape) = shapes.get(&p.item_id) else {
                return;
            };
            parts.push(place_rings(shape, &p.transformation));
        }
        let limit = (gap - crate::bpp::PAIR_SLACK).max(0.0);
        let mut moves = Vec::new();
        // Keep the search bounded on malformed layouts. Every relocation
        // clears all other parts, so it cannot create a new conflicting pair.
        while let (distance, Some((a, b))) = min_pair_distance_upto(&parts, gap) {
            if distance > 0.0 && distance >= limit {
                break;
            }
            if moves.len() == 8 {
                resolved = false;
                break;
            }
            let boxes: Vec<_> = parts.iter().map(|p| bbox(&p.outer)).collect();
            let mut pair = [a, b];
            pair.sort_by(|&i, &j| {
                let area = |k: usize| {
                    let (x, y, u, v) = boxes[k];
                    (u - x) * (v - y)
                };
                area(i).total_cmp(&area(j))
            });
            let sheet = Sheet {
                parts: &parts,
                boxes: &boxes,
                gap,
                width,
                height: instance.strip_height,
            };
            let Some((i, candidate, shape)) = pair.into_iter().find_map(|i| {
                sheet
                    .relocate(i, &placed[i], &shapes[&placed[i].item_id])
                    .map(|(p, shape)| (i, p, shape))
            }) else {
                resolved = false;
                break;
            };
            parts[i] = shape;
            moves.push((i, candidate));
        }
        // Commit atomically. No change to a valid walk or a failed repair.
        if resolved && !moves.is_empty() {
            let mut candidate = run.solution.clone();
            for (i, pose) in moves {
                let (_, _, x, _) = bbox(&parts[i].outer);
                candidate.strip_width = candidate.strip_width.max(x + gap);
                candidate.layout.placed_items[i] = pose;
            }
            // Both transposed and ordinary walks are in the original frame
            // by now. Measure the inflated shapes again, just as merge does
            // for a browser walk with no used_height. The highest item may
            // have moved down, and widening changes both densities.
            let restored = crate::adapter::importer(config)
                .and_then(|importer| crate::adapter::import_sp(&importer, instance))
                .and_then(|inst| jagua_rs::probs::spp::io::import_solution(&inst, &candidate));
            if let Ok(sol) = restored {
                run.used_height = super::used_height(&sol);
                candidate.density = sol.density();
                candidate.layout.density = sol.layout_snapshot().density();
                run.solution = candidate;
            } else {
                resolved = false;
            }
        }
        clearance_ok.push(resolved);
        if resolved && run.solution.strip_width <= width {
            best_feasible_count =
                best_feasible_count.max(Some(run.solution.layout.placed_items.len()));
        }
    }

    // Direction priority can hide the only feasible walk when the caller
    // requests one alternative. An equally complete walk in any direction
    // can replace a failed repair, including at the later browser merge.
    // Width alone never disqualifies a walk here: the sheet policy owns it.
    if let Some(count) = best_feasible_count {
        let mut status = clearance_ok.into_iter();
        runs.retain(|r| status.next().unwrap() || r.solution.layout.placed_items.len() > count);
    }
}

type Bounds = (f32, f32, f32, f32);

struct Sheet<'a> {
    parts: &'a [Rings],
    boxes: &'a [Bounds],
    gap: f32,
    width: f32,
    height: f32,
}

impl Sheet<'_> {
    fn relocate(
        &self,
        i: usize,
        placed: &ExtPlacedItem,
        raw: &Rings,
    ) -> Option<(ExtPlacedItem, Rings)> {
        let (x, y, _, _) = self.boxes[i];
        let clearance = self.gap + 0.01;
        // First try short shifts. Then use corners of free rectangles next
        // to existing parts, including the strip of unused sheet at right.
        let mut targets = Vec::new();
        for d in [0.02, 0.1, 0.5, 1.0, clearance] {
            targets.extend([(x - d, y), (x + d, y), (x, y - d), (x, y + d)]);
        }
        targets.push((clearance, clearance));
        for &(left, bottom, right, top) in self.boxes {
            targets.extend([
                (right + clearance, bottom.max(clearance)),
                (left.max(clearance), top + clearance),
                (right + clearance, clearance),
                (clearance, top + clearance),
            ]);
        }
        let (tx, ty) = placed.transformation.translation;
        for (u, v) in targets {
            let mut candidate = placed.clone();
            candidate.transformation.translation = (tx + (u - x), ty + (v - y));
            let shape = place_rings(raw, &candidate.transformation);
            let bounds = bbox(&shape.outer);
            if bounds.0 < self.gap
                || bounds.1 < self.gap
                || bounds.2 + self.gap > self.width
                || bounds.3 + self.gap > self.height
            {
                continue;
            }
            if self.parts.iter().enumerate().all(|(j, other)| {
                j == i
                    || bbox_gap(bounds, self.boxes[j]) >= self.gap
                    || material_distance(&shape, other) >= self.gap
            }) {
                return Some((candidate, shape));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jagua_rs::io::ext_repr::{ExtLayout, ExtTransformation};
    use jagua_rs::probs::spp::io::ext_repr::ExtSPSolution;
    use serde_json::json;

    fn repair_one(instance: &ExtSPInstance, config: &EngineConfig, run: &mut SpRun) {
        let mut runs = vec![SpRun {
            seed: run.seed,
            bias: run.bias,
            evals: run.evals,
            used_height: run.used_height,
            solution: run.solution.clone(),
        }];
        repair(instance, config, &mut runs);
        *run = runs.pop().unwrap();
    }

    fn fixture() -> (ExtSPInstance, EngineConfig, SpRun) {
        let instance: ExtSPInstance = serde_json::from_value(json!({
            "name": "prefilled-and-loose", "strip_height": 2000, "items": [
                {"id": 0, "demand": 100, "shape": {"type":"simple_polygon",
                    "data": [[-50,-50],[50,-50],[50,50],[-50,50]]}},
                {"id": 1, "demand": 200, "shape": {"type":"simple_polygon",
                    "data": [[-19,22],[0,30],[19,22],[0,3]]}}
            ]
        }))
        .unwrap();
        let config: EngineConfig = serde_json::from_value(json!({
            "prng_seed": 1, "time_budget_sec": 1,
            "max_strip_width": 1000, "min_item_separation": 2.12
        }))
        .unwrap();
        let mut placed_items = Vec::new();
        for i in 0..100 {
            placed_items.push(ExtPlacedItem {
                item_id: 0,
                transformation: ExtTransformation {
                    rotation: 0.,
                    reflected: false,
                    translation: (53. + (i % 6) as f32 * 103., 53. + (i / 6) as f32 * 103.),
                },
            });
        }
        for i in 0..200 {
            placed_items.push(ExtPlacedItem {
                item_id: 1,
                transformation: ExtTransformation {
                    rotation: 90.,
                    reflected: false,
                    translation: (660. + (i % 5) as f32 * 32., 25. + (i / 5) as f32 * 45.),
                },
            });
        }
        let solution = ExtSPSolution {
            strip_width: 800.,
            density: 0.75,
            run_time_sec: 1,
            layout: ExtLayout {
                container_id: 0,
                density: 0.75,
                placed_items,
            },
        };
        (
            instance,
            config,
            SpRun {
                solution,
                used_height: 1900.,
                seed: 1,
                bias: None,
                evals: 0,
            },
        )
    }

    #[test]
    fn prefilled_hosts_stay_solid_and_loose_parts_recover_the_requested_clearance() {
        let (instance, config, mut run) = fixture();
        let reference = serde_json::to_value(&run.solution).unwrap();
        repair_one(&instance, &config, &mut run);
        assert_eq!(serde_json::to_value(&run.solution).unwrap(), reference);
        // Cross a host edge and a second loose part, at distinct poses.
        run.solution.layout.placed_items[100]
            .transformation
            .translation = (631., 25.);
        run.solution.layout.placed_items[199]
            .transformation
            .translation = (760., 1781.);
        repair_one(&instance, &config, &mut run);
        let places = &run.solution.layout.placed_items;
        assert_eq!(places.len(), 300);
        let mut parts = Vec::new();
        for (i, p) in places.iter().enumerate() {
            if i != 100 && i != 199 {
                assert_eq!(
                    serde_json::to_value(p).unwrap(),
                    reference["layout"]["placed_items"][i]
                );
            } else {
                assert_eq!(p.transformation.rotation, 90.);
            }
            let item = &instance.items[usize::from(p.item_id == 1)];
            let shape = place_rings(&rings_of_shape(&item.base.shape)[0], &p.transformation);
            let (x, y, u, v) = bbox(&shape.outer);
            assert!(
                x >= 2.12 && y >= 2.12 && u + 2.12 <= run.solution.strip_width && v + 2.12 <= 2000.
            );
            parts.push(shape);
        }
        assert!(run.solution.strip_width <= 1000.);
        // The stale height was 1900. The highest occupied edge is
        // y = 1799 before offset, with several sectors sharing that row.
        assert!((run.used_height - 1800.06).abs() < 0.1);
        assert!(min_pair_distance_upto(&parts, 3.).0 >= 2.12);
    }

    #[test]
    fn unsuccessful_relocation_does_not_commit_partial_changes() {
        let (instance, mut config, mut run) = fixture();
        run.solution.layout.placed_items[100]
            .transformation
            .translation = (631., 25.);
        run.solution.layout.placed_items[1]
            .transformation
            .translation = (140., 53.);
        config.max_strip_width = Some(40.);
        let before = serde_json::to_value(&run.solution).unwrap();
        repair_one(&instance, &config, &mut run);
        assert_eq!(serde_json::to_value(&run.solution).unwrap(), before);
    }

    #[test]
    fn wasm_merge_prefers_a_valid_peer_even_in_another_direction() {
        use crate::merge::merge_alternatives_json;
        // The bad walk is narrower. Neither square can be moved alone to
        // recover the gap because both occupy the middle of the sheet.
        let walk = |seed, width, left, right| {
            json!({
                "seed": seed, "bias": "left", "used_height": 13,
                "solution": {
                    "strip_width": width, "density": 0.5, "run_time_sec": 1,
                    "layout": {"container_id": 0, "density": 0.5, "placed_items": [
                        {"item_id": 0, "transformation": {"rotation": 0, "translation": [left,2]}},
                        {"item_id": 0, "transformation": {"rotation": 0, "translation": [right,2]}}
                    ]}
                }
            })
        };
        let bad = walk(1, 21, 5, 9);
        let mut good = walk(2, 26, 2, 14);
        let merge = |runs: serde_json::Value, count: usize| {
            let input = json!({
                "problem": "spp", "biases": ["left", "bottom"], "n_alternatives": count,
                "engineConfig": {"min_item_separation": 2, "max_strip_width": 26},
                "instance": {"name": "tight", "strip_height":14, "items":[
                    {"id": 0, "demand":2, "shape": {"type":"simple_polygon",
                        "data":[[0,0],[10,0],[10,10],[0,10]]}}
                ]},
                "runs": runs
            });
            merge_alternatives_json(&input).unwrap()["alternatives"]
                .as_array()
                .unwrap()
                .clone()
        };
        for runs in [json!([bad, good]), json!([good, bad])] {
            let result = merge(runs, 3);
            assert_eq!(result.len(), 1);
            assert_eq!(result[0]["seed"], 2);
        }
        assert_eq!(merge(json!([bad]), 1).len(), 1);
        good["bias"] = json!("bottom");
        for runs in [json!([bad, good]), json!([good, bad])] {
            let result = merge(runs, 1);
            assert_eq!(result.len(), 1);
            assert_eq!(result[0]["seed"], 2);
            assert_eq!(result[0]["bias"], "bottom");
        }
    }

    #[test]
    fn width_alone_never_eliminates_a_clear_walk() {
        use crate::bpp::constructive::DirBias;
        let (instance, config, mut left) = fixture();
        let (_, _, mut bottom) = fixture();
        left.bias = Some(DirBias::LeftFirst);
        left.solution.strip_width = 1010.;
        bottom.bias = Some(DirBias::BottomFirst);
        let mut runs = vec![left, bottom];
        let before = runs
            .iter()
            .map(|r| serde_json::to_value(&r.solution).unwrap())
            .collect::<Vec<_>>();
        repair(&instance, &config, &mut runs);
        assert_eq!(runs.len(), 2);
        for (r, original) in runs.iter().zip(before) {
            assert_eq!(serde_json::to_value(&r.solution).unwrap(), original);
        }
    }
}
