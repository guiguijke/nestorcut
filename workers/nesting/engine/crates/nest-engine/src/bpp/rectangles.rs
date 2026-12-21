//! Complete a rectangle order or repair a row layout with insufficient clearance.
//! Use guillotine cuts and pinwheels for identical pieces, or parallel rows
//! for two references with a common side.
//! It proves feasibility only: failure leaves the annealer's result intact.

mod rows;

use super::{
    BpRun, DirBias, EngineConfig, EventSink, ExtBPInstance, ExtLayout, ExtPlacedItem, ExtShape,
    ExtTransformation, Instant, aabb_of, ext_layout_event, ext_layout_remnant, shape_points,
    space_of,
};

type Bounds = (f64, f64, f64, f64);
type Part<'a> = (Bounds, &'a [f32]);
const MAX_PIECES: u64 = 2048;
const RESERVE: f64 = 1.0 / 64.0;

fn rectangle(shape: &ExtShape) -> Option<Bounds> {
    let points = match shape {
        ExtShape::Rectangle {
            x_min,
            y_min,
            width,
            height,
        } => {
            let (x, y) = (*x_min as f64, *y_min as f64);
            let (u, v) = (x + *width as f64, y + *height as f64);
            return (x < u && y < v && [x, y, u, v].iter().all(|n| n.is_finite()))
                .then_some((x, y, u, v));
        }
        ExtShape::SimplePolygon(p) if p.0.len() <= 5 => p.0.clone(),
        ExtShape::Polygon(p) if p.inner.is_empty() && p.outer.0.len() <= 5 => p.outer.0.clone(),
        _ => return None,
    };
    let ring = match points.as_slice() {
        [a, _, _, _, b] if a == b => &points[..4],
        [_, _, _, _] => &points[..],
        _ => return None,
    };
    if ring.iter().any(|(x, y)| !x.is_finite() || !y.is_finite()) {
        return None;
    }
    let (x, y, u, v) = aabb_of(ring)?;
    // Four distinct corners, in boundary order (either winding).
    if x >= u
        || y >= v
        || ![(x, y), (u, y), (u, v), (x, v)]
            .iter()
            .all(|p| ring.contains(p))
        || ring
            .windows(2)
            .any(|p| p[0].0 != p[1].0 && p[0].1 != p[1].1)
    {
        return None;
    }
    Some((x as f64, y as f64, u as f64, v as f64))
}

#[derive(Clone, Copy)]
enum Cut {
    Empty,
    Single(bool),
    Pinwheel,
    Vertical(usize, usize),
    Horizontal(usize, usize),
}

// Every compact block spans a sum of the two padded sides. Bound the
// enumeration *before* generating sums, even for microscopic pieces.
fn spans(limit: f64, a: f64, b: f64) -> Option<Vec<f64>> {
    if limit <= 0.0 || limit > 24.0 * a.min(b) {
        return None;
    }
    let mut values = Vec::new();
    for i in 0..=(limit / a) as usize {
        let start = i as f64 * a;
        for j in 0..=((limit - start) / b) as usize {
            values.push(start + j as f64 * b);
        }
    }
    values.sort_unstable_by(f64::total_cmp);
    values.dedup();
    (values.len() <= 96).then_some(values)
}

// Only the largest remaining span is needed: a bigger box can contain
// everything that fits a smaller one. Symmetric cuts are equivalent.
fn cuts(spans: &[f64]) -> Vec<Vec<(usize, usize)>> {
    spans
        .iter()
        .map(|&limit| {
            let mut pairs = Vec::new();
            for (i, &length) in spans.iter().enumerate().skip(1) {
                if 2.0 * length > limit {
                    break;
                }
                let j = spans.partition_point(|&v| v + length <= limit) - 1;
                pairs.push((i, j));
            }
            pairs
        })
        .collect()
}

// (lower left x, lower left y, quarter turn). Leave a gap on the top
// and right of each piece, so adjacent padded rectangles can touch.
type Slot = (f64, f64, bool);

fn pattern(width: f64, height: f64, a: f64, b: f64) -> Option<Vec<Slot>> {
    let xs = spans(width, a, b)?;
    let ys = spans(height, a, b)?;
    let xcuts = cuts(&xs);
    let ycuts = cuts(&ys);
    let mut best = vec![vec![(0, Cut::Empty); ys.len()]; xs.len()];
    for (i, &w) in xs.iter().enumerate() {
        for (j, &h) in ys.iter().enumerate() {
            let mut cell = if w >= a + b && h >= a + b {
                (4, Cut::Pinwheel)
            } else if w >= a && h >= b {
                (1, Cut::Single(false))
            } else if w >= b && h >= a {
                (1, Cut::Single(true))
            } else {
                continue;
            };
            for &(l, r) in &xcuts[i] {
                let n = best[l][j].0 + best[r][j].0;
                if n > cell.0 {
                    cell = (n, Cut::Vertical(l, r));
                }
            }
            for &(l, r) in &ycuts[j] {
                let n = best[i][l].0 + best[i][r].0;
                if n > cell.0 {
                    cell = (n, Cut::Horizontal(l, r));
                }
            }
            best[i][j] = cell;
        }
    }

    let mut stack = vec![(xs.len() - 1, ys.len() - 1, 0.0, 0.0)];
    let mut slots = Vec::new();
    while let Some((i, j, x, y)) = stack.pop() {
        match best[i][j].1 {
            Cut::Empty => (),
            Cut::Single(turn) => slots.push((x, y, turn)),
            Cut::Pinwheel => slots.extend([
                (x, y, false),
                (x + a, y, true),
                (x + b, y + a, false),
                (x, y + b, true),
            ]),
            Cut::Vertical(l, r) => {
                stack.push((r, j, x + xs[l], y));
                stack.push((l, j, x, y));
            }
            Cut::Horizontal(l, r) => {
                stack.push((i, r, x, y + ys[l]));
                stack.push((i, l, x, y));
            }
        }
    }
    Some(slots)
}

fn rotated((a, b, c, d): Bounds, angle: f32) -> Option<Bounds> {
    match angle.rem_euclid(360.0) {
        0.0 => Some((a, b, c, d)),
        90.0 => Some((-d, a, -b, c)),
        180.0 => Some((-c, -d, -a, -b)),
        270.0 => Some((b, -c, d, -a)),
        _ => None,
    }
}

// Rotate exactly and promote the exported f32 translations before addition.
// At large offsets, f32 sums can hide overlap even when the gap is zero.
fn valid(placed: &[ExtPlacedItem], parts: &[Part<'_>], sheet: Bounds, gap: f64) -> bool {
    let (x, y, u, v) = sheet;
    let mut boxes: Vec<Bounds> = Vec::with_capacity(placed.len());
    for p in placed {
        let angle = p.transformation.rotation;
        let Some(&(part, allowed)) = parts.get(p.item_id as usize) else {
            return false;
        };
        if !allowed.contains(&angle) {
            return false;
        }
        let Some((x0, y0, x1, y1)) = rotated(part, angle) else {
            return false;
        };
        let (tx, ty) = p.transformation.translation;
        let (tx, ty) = (tx as f64, ty as f64);
        let (l, b, r, t) = (tx + x0, ty + y0, tx + x1, ty + y1);
        if !(l - x >= gap && b - y >= gap && u - r >= gap && v - t >= gap && r > l && t > b)
            || boxes.iter().any(|&(x0, y0, x1, y1)| {
                let dx = (l - x1).max(x0 - r);
                let dy = (b - y1).max(y0 - t);
                // Negative on both axes means positive-area overlap, even
                // when contact is legal. Diagonal clearance is Euclidean.
                (dx < 0.0 && dy < 0.0) || dx.max(0.0).powi(2) + dy.max(0.0).powi(2) < gap * gap
            })
        {
            return false;
        }
        boxes.push((l, b, r, t));
    }
    true
}

fn eligible(instance: &ExtBPInstance, config: &EngineConfig) -> bool {
    (1..=2).contains(&instance.items.len())
        && instance
            .items
            .iter()
            .enumerate()
            .all(|(i, it)| it.base.id == i as u64 && (1..=MAX_PIECES).contains(&it.demand))
        && instance.bins.len() <= 16
        && config
            .raw_holes
            .as_ref()
            .is_none_or(|holes| holes.is_empty())
}

pub(super) fn finish_loses_clearance(
    instance: &ExtBPInstance,
    config: &EngineConfig,
    placed: &[ExtPlacedItem],
) -> bool {
    eligible(instance, config) && rows::finish_loses_clearance(instance, config, placed)
}

pub(super) fn complete(
    instance: &ExtBPInstance,
    runs: &mut [BpRun],
    config: &EngineConfig,
    started: &Instant,
    sink: &EventSink,
) {
    if !eligible(instance, config) {
        return;
    }
    let [item] = instance.items.as_slice() else {
        return rows::complete(instance, runs, config, started, sink);
    };
    if runs.iter().any(|r| r.cost.unplaced == 0) {
        return;
    }
    let Some(part @ (x, y, u, v)) = rectangle(&item.base.shape) else {
        return;
    };
    // Both footprints must be legal. Use only actual permitted angles.
    let allowed = item
        .base
        .allowed_orientations
        .as_deref()
        .unwrap_or(&[0.0, 90.0]);
    let flat = if allowed.contains(&0.0) {
        (0.0, x, y)
    } else if allowed.contains(&180.0) {
        (180.0, -u, -v)
    } else {
        return;
    };
    let turned = if allowed.contains(&90.0) {
        (90.0, -v, x)
    } else if allowed.contains(&270.0) {
        (270.0, y, -u)
    } else {
        return;
    };

    let w = u - x;
    let h = v - y;
    let gap = space_of(config) as f64;
    let pitch = gap + RESERVE; // roundoff reserve, never decrease the gap
    let points = [shape_points(&item.base.shape)];
    let mut plans = Vec::new();
    for bin in &instance.bins {
        let Some(bounds @ (bx, by, bu, bv)) = rectangle(&bin.base.shape) else {
            return;
        };
        if !bin.base.zones.is_empty() {
            return;
        }
        let width = bu - bx;
        let height = bv - by;
        // The trailing gap of the last piece doubles as the far margin.
        let Some(slots) = pattern(width - pitch, height - pitch, w + pitch, h + pitch) else {
            return;
        };
        plans.push((bounds, width * height, slots));
    }

    // One champion per active direction, just like finish_exported_runs.
    // The existing layouts already encode stock, format priorities and cost.
    for bias in DirBias::ALL {
        let Some(run) = runs
            .iter_mut()
            .filter(|r| r.bias == bias)
            .min_by_key(|r| (r.cost.cmp_key(), r.seed))
        else {
            continue;
        };
        let count = run.solution.layouts.len();
        let mut remaining = item.demand as usize;
        let mut layouts = Vec::new();
        let mut total_area = 0.0;
        let mut remnant = 0.0_f64;
        let mut fill_score = 0.0;
        for old in &run.solution.layouts {
            let Some(idx) = instance
                .bins
                .iter()
                .position(|b| b.base.id == old.container_id)
            else {
                break;
            };
            let (bounds, area, slots) = &plans[idx];
            let take = slots
                .len()
                .min(remaining.saturating_sub(count - layouts.len() - 1));
            if take == 0 {
                break;
            }
            let mut order = slots.clone();
            let (bx, by, bu, bv) = *bounds;
            order.sort_by(|p, q| {
                let extent = |&(x, y, turn): &Slot| {
                    let right = (x + if turn { h } else { w }) / (bu - bx);
                    let top = (y + if turn { w } else { h }) / (bv - by);
                    match bias {
                        DirBias::LeftFirst => right,
                        DirBias::BottomFirst => top,
                        DirBias::Balanced => right.max(top),
                    }
                };
                extent(p).total_cmp(&extent(q))
            });
            let placed_items = order
                .into_iter()
                .take(take)
                .map(|(px, py, turn)| {
                    let (rotation, ox, oy) = if turn { turned } else { flat };
                    ExtPlacedItem {
                        item_id: item.base.id,
                        transformation: ExtTransformation {
                            reflected: false,
                            rotation,
                            translation: (
                                (bx + pitch + px - ox) as f32,
                                (by + pitch + py - oy) as f32,
                            ),
                        },
                    }
                })
                .collect::<Vec<_>>();
            if !valid(&placed_items, &[(part, allowed)], *bounds, gap) {
                break;
            }
            let density = (take as f64 * w * h / area) as f32;
            let layout = ExtLayout {
                container_id: old.container_id,
                placed_items,
                density,
            };
            remnant = remnant.max(ext_layout_remnant(&instance.bins[idx], &layout, &points));
            fill_score += (density * density) as f64;
            total_area += area;
            layouts.push(layout);
            remaining -= take;
        }
        if remaining != 0 || layouts.len() != count {
            continue;
        }
        run.solution.layouts = layouts;
        run.solution.density = (item.demand as f64 * w * h / total_area) as f32;
        run.cost.unplaced = 0;
        run.cost.remnant = remnant;
        run.cost.falkenauer = fill_score;
        if config.live_events() {
            sink(&ext_layout_event(run, started));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bpp::{
        ExtBPSolution, pair_min_distance, poses_are_feasible, run_bpp_mem, sa, shape_aabb,
    };
    use jagua_rs::io::ext_repr::{ExtQualityZone, ExtSPolygon};
    use serde_json::json;

    fn order() -> ExtBPInstance {
        serde_json::from_value(json!({
            "name": "mixed-sheets",
            "items": [{
                "id": 0, "demand": 90, "allowed_orientations": [0,90,180,270],
                "shape": {"type":"simple_polygon",
                    "data": [[0,0],[200,0],[200,150],[0,150],[0,0]]}
            }],
            "bins": [
                {"id": 0, "cost": 100, "stock": 1, "shape": {"type":"polygon",
                    "data": {"outer":[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]}}},
                {"id": 1, "cost": 200, "stock": 1, "shape": {"type":"polygon",
                    "data": {"outer":[[0,0],[2000,0],[2000,1000],[0,1000],[0,0]]}}}
            ],
        }))
        .unwrap()
    }

    fn config() -> EngineConfig {
        serde_json::from_value(json!({
            "time_budget_sec": 1,
            "prng_seed": 1,
            "n_workers": 1,
            "sa_max_iterations": 0,
            "min_item_separation": 1.0,
            "finish_partial_sheet": false,
        }))
        .unwrap()
    }

    fn silent() -> EventSink {
        std::sync::Arc::new(|_| {})
    }

    #[test]
    fn t_f_completes_in_one_walk_before_merge() {
        let instance = order();
        let config = config();
        let out = run_bpp_mem(instance.clone(), &config, &silent()).unwrap();
        let alt = &out.alternatives[0];
        let result: ExtBPSolution = serde_json::from_value(alt["solution"].clone()).unwrap();
        assert_eq!(alt["cost_detail"]["unplaced"], 0);
        assert_eq!(alt["cost_detail"]["bin_cost"], 300);
        assert_eq!(result.cost, 300);
        assert_eq!(result.layouts.len(), 2);
        assert_ne!(
            result.layouts[0].container_id,
            result.layouts[1].container_id
        );
        assert_eq!(
            result
                .layouts
                .iter()
                .map(|l| l.placed_items.len())
                .sum::<usize>(),
            90
        );
        assert!((result.density - 0.9).abs() < 1e-6);
        for layout in &result.layouts {
            let bin = &instance.bins[layout.container_id as usize];
            let bounds = shape_aabb(&bin.base.shape).unwrap();
            assert!(poses_are_feasible(
                &instance,
                &config,
                &layout.placed_items,
                bounds
            ));
            assert!(pair_min_distance(&instance, &layout.placed_items) >= 1.0);
            assert!(layout.placed_items.iter().all(|p| p.item_id == 0));
        }
    }

    fn partial() -> BpRun {
        BpRun {
            seed: 1,
            bias: DirBias::BottomFirst,
            iterations: 3,
            cost: sa::Cost {
                unplaced: 88,
                bin_cost: 300,
                remnant: 0.97,
                falkenauer: 0.001125,
            },
            solution: ExtBPSolution {
                layouts: [1, 0]
                    .into_iter()
                    .map(|container_id| ExtLayout {
                        container_id,
                        placed_items: vec![ExtPlacedItem {
                            item_id: 0,
                            transformation: ExtTransformation {
                                reflected: false,
                                rotation: 0.0,
                                translation: (5.0, 5.0),
                            },
                        }],
                        density: if container_id == 0 { 0.03 } else { 0.015 },
                    })
                    .collect(),
                cost: 300,
                density: 0.02,
                run_time_sec: 1,
            },
            finish: None,
        }
    }

    #[test]
    fn exported_translations_must_keep_exact_clearance_at_large_offsets() {
        let part = rectangle(&ExtShape::Rectangle {
            x_min: 0.0,
            y_min: 0.0,
            width: 200.01,
            height: 150.0,
        })
        .unwrap();
        let sheet = (1_000_000.0, 0.0, 1_000_500.0, 150.25);
        let mut poses = [1_000_000.0, 1_000_200.0].map(|x| ExtPlacedItem {
            item_id: 0,
            transformation: ExtTransformation {
                reflected: false,
                rotation: 0.0,
                translation: (x, 0.0),
            },
        });
        // The first piece ends 0.01 mm beyond the start of the second.
        assert!(!valid(&poses, &[(part, &[0.0])], sheet, 0.0));
        poses[1].transformation.translation.0 += 0.125;
        assert!(valid(&poses, &[(part, &[0.0])], sheet, 0.0));
        assert!(!valid(&poses, &[(part, &[90.0])], sheet, 0.0));
        let larger = (999_999.0, -1.0, 1_000_500.0, 151.0);
        assert!(valid(&poses, &[(part, &[0.0])], larger, 0.11));
        assert!(!valid(&poses, &[(part, &[0.0])], larger, 0.12));
    }

    fn two_sizes() -> (ExtBPInstance, BpRun) {
        let job = serde_json::from_value(json!({
            "name": "strips",
            "items": [
                {"id":0,"demand":30,"allowed_orientations":[0,90],
                 "shape":{"type":"simple_polygon","data":[[0,0],[900,0],[900,40],[0,40],[0,0]]}},
                {"id":1,"demand":300,"allowed_orientations":[0,90,180,270],
                 "shape":{"type":"simple_polygon","data":[[0,0],[60,0],[60,40],[0,40],[0,0]]}}
            ],
            "bins": [{"id":0,"stock":2,"cost":150,"shape":{"type":"polygon",
                "data":{"outer":[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]}}}]
        }))
        .unwrap();
        let mut run = partial();
        run.solution.layouts[0].container_id = 0;
        run.cost.unplaced = 328;
        (job, run)
    }

    fn assert_two_sizes(job: &ExtBPInstance, run: &BpRun) {
        assert_eq!(run.solution.layouts.len(), 2);
        assert_eq!(run.cost.unplaced, 0);
        assert_eq!(run.cost.bin_cost, 300);
        assert_eq!(run.solution.cost, 300);
        assert!((run.solution.density - 0.9).abs() < 1e-6);
        let mut counts = [0, 0];
        let bounds = shape_aabb(&job.bins[0].base.shape).unwrap();
        for layout in &run.solution.layouts {
            assert_eq!(layout.container_id, 0);
            assert!(poses_are_feasible(
                job,
                &config(),
                &layout.placed_items,
                bounds
            ));
            assert!(pair_min_distance(job, &layout.placed_items) >= 1.0);
            for p in &layout.placed_items {
                let idx = p.item_id as usize;
                counts[idx] += 1;
                assert!(
                    job.items[idx]
                        .base
                        .allowed_orientations
                        .as_ref()
                        .unwrap()
                        .contains(&p.transformation.rotation)
                );
            }
        }
        assert_eq!(counts, [30, 300]);
    }

    #[test]
    fn diagonal_clearance_is_euclidean_and_zero_gap_still_forbids_overlap() {
        let parts: [Part<'_>; 1] = [((0., 0., 60., 40.), &[0.])];
        let sheet = (0., 0., 200., 200.);
        let mut poses = [(1., 1.), (61.8, 41.8)].map(|translation| ExtPlacedItem {
            item_id: 0,
            transformation: ExtTransformation {
                reflected: false,
                rotation: 0.,
                translation,
            },
        });
        assert!(valid(&poses, &parts, sheet, 1.0));
        poses[1].transformation.translation = (61.6, 41.6);
        assert!(!valid(&poses, &parts, sheet, 1.0));
        poses[1].transformation.translation = (61., 1.);
        assert!(valid(&poses, &parts, sheet, 0.0));
        poses[1].transformation.translation = (60.9, 1.);
        assert!(!valid(&poses, &parts, sheet, 0.0));
    }

    #[test]
    fn row_finish_rejects_pair_and_edge_deficits_inside_spp_slack() {
        let (mut job, _) = two_sizes();
        let cfg = config();
        let mut poses = [(1., 1.), (62., 1.)].map(|translation| ExtPlacedItem {
            item_id: 1,
            transformation: ExtTransformation {
                reflected: false,
                rotation: 0.,
                translation,
            },
        });
        let sheet = (0., 0., 1000., 1000.);
        assert!(!finish_loses_clearance(&job, &cfg, &poses));
        poses[1].transformation.translation.0 -= 1.0 / 65536.0;
        assert!(poses_are_feasible(&job, &cfg, &poses, sheet));
        assert!(finish_loses_clearance(&job, &cfg, &poses));
        poses[1].transformation.translation.0 = 62.;
        poses[0].transformation.translation.0 = 0.99;
        assert!(poses_are_feasible(&job, &cfg, &poses, sheet));
        assert!(finish_loses_clearance(&job, &cfg, &poses));
        // No common side: leave the standard SPP checks in force.
        job.items[0].base.shape = ExtShape::Rectangle {
            x_min: 0.,
            y_min: 0.,
            width: 900.,
            height: 41.,
        };
        assert!(!finish_loses_clearance(&job, &cfg, &poses));
    }

    #[test]
    fn t_d_fills_row_ends_and_remaining_rows_on_the_same_stock() {
        let (job, run) = two_sizes();
        let (_, mut other) = two_sizes();
        other.bias = DirBias::LeftFirst;
        let mut runs = [run, other];
        complete(&job, &mut runs, &config(), &Instant::now(), &silent());
        for run in &runs {
            assert_two_sizes(&job, run);
        }
    }

    #[test]
    fn t_d_repairs_roundoff_in_complete_walks_without_replacing_safe_ones() {
        let (job, run) = two_sizes();
        let mut runs = [run];
        complete(&job, &mut runs, &config(), &Instant::now(), &silent());
        let [safe] = runs;
        assert_two_sizes(&job, &safe);
        // Different valid order to detect an unnecessary rebuild.
        let mut safe = safe;
        safe.solution.layouts.reverse();
        let original = json!([safe.solution, safe.cost]);
        let damaged = |seed| BpRun {
            seed,
            bias: safe.bias,
            cost: safe.cost,
            iterations: safe.iterations,
            solution: safe.solution.clone(),
            finish: None,
        };
        let mut pair = damaged(2);
        let mut edge = damaged(3);
        // Two long pieces in adjacent horizontal rows. Reproduce the DXF
        // deficit (1 - 2^-16 mm) after the engine has already placed all 330.
        let first = &mut pair.solution.layouts[1].placed_items;
        assert_eq!((first[0].item_id, first[2].item_id), (0, 0));
        let short = 1.0_f32 - 1.0 / 65536.0;
        first[2].transformation.translation.1 =
            first[0].transformation.translation.1 + 40.0 + short;
        edge.solution.layouts[1].placed_items[0]
            .transformation
            .translation
            .0 = short;
        let mut runs = [safe, pair, edge];
        complete(&job, &mut runs, &config(), &Instant::now(), &silent());
        assert_eq!(json!([runs[0].solution, runs[0].cost]), original);
        for repaired in &runs[1..] {
            assert_two_sizes(&job, repaired);
            for l in &repaired.solution.layouts {
                for p in &l.placed_items {
                    let (x, y) = p.transformation.translation;
                    assert!(x >= 1.0 && y >= 1.0);
                }
            }
        }
    }

    #[test]
    fn two_sizes_can_share_columns_with_independent_angles_and_offset_origins() {
        let (mut job, mut run) = two_sizes();
        // Equivalent to 270°, but the exported angle must remain -90°.
        job.items[0].base.allowed_orientations = Some(vec![-90.0]);
        job.items[1].base.allowed_orientations = Some(vec![180.0]);
        job.items[1].base.shape = ExtShape::Rectangle {
            x_min: -135.0,
            y_min: 7.0,
            width: 40.0,
            height: 60.0,
        };
        job.bins[0].base.shape = ExtShape::Rectangle {
            x_min: 140.0,
            y_min: -275.0,
            width: 1000.0,
            height: 1000.0,
        };
        complete(
            &job,
            std::slice::from_mut(&mut run),
            &config(),
            &Instant::now(),
            &silent(),
        );
        assert_two_sizes(&job, &run);
    }

    #[test]
    fn two_sizes_need_legal_angles_capacity_and_plain_sheets() {
        let (job, mut run) = two_sizes();
        let mut fixed = job.clone();
        fixed.items[0].base.allowed_orientations = Some(vec![0.0]);
        fixed.items[1].base.allowed_orientations = Some(vec![90.0]);
        let mut shortage = job.clone();
        shortage.items[1].demand = 319;
        let mut overstock = job.clone();
        overstock.bins[0].stock = 1;
        let mut zoned = job.clone();
        zoned.bins[0].base.zones.push(ExtQualityZone {
            quality: 0,
            shape: job.items[1].base.shape.clone(),
        });
        let snapshot = json!([run.solution, run.cost]);
        for invalid in [fixed, shortage, overstock, zoned] {
            complete(
                &invalid,
                std::slice::from_mut(&mut run),
                &config(),
                &Instant::now(),
                &silent(),
            );
            assert_eq!(json!([run.solution, run.cost]), snapshot);
        }
    }

    #[test]
    fn respects_offsets_angles_quantities_and_container_order() {
        let mut instance = order();
        instance.items[0].base.allowed_orientations = Some(vec![180.0, 270.0]);
        instance.items[0].base.shape = ExtShape::Rectangle {
            x_min: -33.0,
            y_min: 125.0,
            width: 201.0,
            height: 151.0,
        };
        instance.bins[1].base.shape = ExtShape::Rectangle {
            x_min: 245.0,
            y_min: -300.0,
            width: 2000.0,
            height: 1000.0,
        };
        let mut runs = [partial()];
        complete(&instance, &mut runs, &config(), &Instant::now(), &silent());
        let run = &runs[0];
        assert_eq!(run.cost.unplaced, 0);
        assert_eq!(run.cost.bin_cost, 300);
        let layouts = &run.solution.layouts;
        assert_eq!([layouts[0].container_id, layouts[1].container_id], [1, 0]);
        assert_eq!(
            layouts[0].placed_items.len() + layouts[1].placed_items.len(),
            90
        );
        let mut score = 0.0;
        for layout in layouts {
            let bin = &instance.bins[layout.container_id as usize];
            assert!(poses_are_feasible(
                &instance,
                &config(),
                &layout.placed_items,
                shape_aabb(&bin.base.shape).unwrap()
            ));
            assert!(
                layout
                    .placed_items
                    .iter()
                    .all(|p| [180.0, 270.0].contains(&p.transformation.rotation))
            );
            score += (layout.density * layout.density) as f64;
        }
        assert_eq!(run.cost.falkenauer, score);
        assert!(run.cost.remnant < 0.97);
    }

    fn unchanged(instance: &ExtBPInstance, config: &EngineConfig) {
        let mut runs = [partial()];
        let snapshot = json!([runs[0].solution, runs[0].cost]);
        complete(instance, &mut runs, config, &Instant::now(), &silent());
        assert_eq!(json!([runs[0].solution, runs[0].cost]), snapshot);
    }

    #[test]
    fn leaves_partial_result_if_rotation_stock_or_clearance_prevents_completion() {
        let mut fixed = order();
        fixed.items[0].base.allowed_orientations = Some(vec![0.0, 180.0]);
        unchanged(&fixed, &config());
        let mut short = order();
        short.items[0].demand = 110;
        unchanged(&short, &config());
        let mut large_gap = config();
        large_gap.min_item_separation = Some(20.0);
        unchanged(&order(), &large_gap);
        assert!(pattern(1e9, 1e9, 0.01, 0.02).is_none());
    }

    #[test]
    fn rejects_non_solid_shapes_zones_and_mixed_references() {
        let mut job = order();
        job.items[0].base.shape = ExtShape::SimplePolygon(ExtSPolygon(vec![
            (0., 0.),
            (200., 0.),
            (197., 150.),
            (0., 150.),
        ]));
        unchanged(&job, &config());
        let mut job = order();
        let ExtShape::Polygon(ref mut p) = job.bins[1].base.shape else {
            unreachable!()
        };
        p.inner
            .push(ExtSPolygon(vec![(30., 30.), (40., 30.), (30., 40.)]));
        unchanged(&job, &config());
        let mut job = order();
        job.bins[0].base.zones.push(ExtQualityZone {
            quality: 0,
            shape: job.items[0].base.shape.clone(),
        });
        unchanged(&job, &config());
        let mut job = order();
        let mut second = job.items[0].clone();
        second.base.id = 1;
        job.items.push(second);
        unchanged(&job, &config());
    }

    #[test]
    fn leaves_all_walks_alone_when_any_walk_is_complete() {
        let job = order();
        let mut runs = [partial(), partial()];
        runs[0].bias = DirBias::LeftFirst;
        complete(&job, &mut runs[..1], &config(), &Instant::now(), &silent());
        assert_eq!(runs[0].cost.unplaced, 0);
        let before = json!([runs[0].solution, runs[1].solution]);
        complete(&job, &mut runs, &config(), &Instant::now(), &silent());
        assert_eq!(json!([runs[0].solution, runs[1].solution]), before);
    }
}
