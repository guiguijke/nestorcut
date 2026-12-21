//! Two different rectangles with one common dimension. Pack the longer
//! reference first, then use the end of each row and all remaining rows.

use super::{
    Bounds, BpRun, DirBias, EngineConfig, EventSink, ExtBPInstance, ExtLayout, ExtPlacedItem,
    ExtTransformation, Instant, MAX_PIECES, Part, RESERVE, ext_layout_event, ext_layout_remnant,
    rectangle, rotated, shape_points, space_of, valid,
};

#[derive(Clone, Copy)]
struct Footprint {
    angle: f32,
    origin: (f64, f64),
    length: f64,
    depth: f64,
}

fn options((bounds, allowed): Part<'_>, columns: bool) -> Vec<Footprint> {
    // At most two distinct footprints, even with continuous rotation.
    [[0.0, 180.0], [90.0, 270.0]]
        .into_iter()
        .filter_map(|pair| {
            // Match equivalent quarter turns, preserving the caller's angle
            // (including its sign) in the exported transformation.
            let angle = pair.into_iter().find_map(|quarter| {
                allowed
                    .iter()
                    .copied()
                    .find(|a| a.rem_euclid(360.0) == quarter)
            })?;
            let (x, y, u, v) = rotated(bounds, angle)?;
            let (length, depth) = if columns {
                (v - y, u - x)
            } else {
                (u - x, v - y)
            };
            Some(Footprint {
                angle,
                origin: (x, y),
                length,
                depth,
            })
        })
        .collect()
}

fn pack(
    sheet: Bounds,
    columns: bool,
    parts: [Footprint; 2],
    mut remaining: [u64; 2],
    opened: &[ExtLayout],
    gap: f64,
) -> Option<Vec<ExtLayout>> {
    if parts[0].depth != parts[1].depth {
        return None;
    }
    let order = if parts[0].length >= parts[1].length {
        [0, 1]
    } else {
        [1, 0]
    };
    let (x, y, u, v) = sheet;
    let (length, depth) = if columns {
        (v - y, u - x)
    } else {
        (u - x, v - y)
    };
    let pitch = gap + RESERVE;
    let mut layouts = Vec::new();
    for old in opened {
        let mut placed_items = Vec::new();
        let mut area = 0.0;
        let mut across = pitch;
        // Every pass places at least one piece or stops. Runtime is bounded
        // by the demand, including on an oversized sheet.
        while across + parts[0].depth + pitch <= depth && remaining != [0, 0] {
            let before = placed_items.len();
            let mut along = pitch;
            for id in order {
                let part = parts[id];
                while remaining[id] > 0 && along + part.length + pitch <= length {
                    let (dx, dy) = if columns {
                        (across, along)
                    } else {
                        (along, across)
                    };
                    placed_items.push(ExtPlacedItem {
                        item_id: id as u64,
                        transformation: ExtTransformation {
                            reflected: false,
                            rotation: part.angle,
                            translation: (
                                (x + dx - part.origin.0) as f32,
                                (y + dy - part.origin.1) as f32,
                            ),
                        },
                    });
                    remaining[id] -= 1;
                    area += part.length * part.depth;
                    along += part.length + pitch;
                }
            }
            if before == placed_items.len() {
                return None;
            }
            across += parts[0].depth + pitch;
        }
        if placed_items.is_empty() {
            return None;
        }
        layouts.push(ExtLayout {
            container_id: old.container_id,
            placed_items,
            density: (area / (length * depth)) as f32,
        });
    }
    (remaining == [0, 0]).then_some(layouts)
}

fn geometry(instance: &ExtBPInstance) -> Option<(Bounds, [Part<'_>; 2])> {
    let [bin] = instance.bins.as_slice() else {
        return None;
    };
    let [a, b] = instance.items.as_slice() else {
        return None;
    };
    if a.demand + b.demand > MAX_PIECES || !bin.base.zones.is_empty() {
        return None;
    }
    let sheet = rectangle(&bin.base.shape)?;
    let (first, second) = (rectangle(&a.base.shape)?, rectangle(&b.base.shape)?);
    fn angles(allowed: Option<&[f32]>) -> &[f32] {
        match allowed {
            None => &[0.0, 90.0],
            Some([]) => &[0.0],
            Some(angles) => angles,
        }
    }
    let parts = [
        (first, angles(a.base.allowed_orientations.as_deref())),
        (second, angles(b.base.allowed_orientations.as_deref())),
    ];
    Some((sheet, parts))
}

fn strict_rows(instance: &ExtBPInstance, parts: &[Part<'_>; 2], gap: f64) -> bool {
    gap > 0.0
        && instance.items.iter().all(|item| {
            item.base
                .allowed_orientations
                .as_ref()
                .is_some_and(|angles| angles.iter().all(|v| v.rem_euclid(90.0) == 0.0))
        })
        && [false, true].into_iter().any(|columns| {
            let second = options(parts[1], columns);
            options(parts[0], columns)
                .iter()
                .any(|p| second.iter().any(|q| p.depth == q.depth))
        })
}

pub(super) fn finish_loses_clearance(
    instance: &ExtBPInstance,
    config: &EngineConfig,
    placed: &[ExtPlacedItem],
) -> bool {
    let Some((sheet, parts)) = geometry(instance) else {
        return false;
    };
    let gap = space_of(config) as f64;
    strict_rows(instance, &parts, gap) && !valid(placed, &parts, sheet, gap)
}

pub(super) fn complete(
    instance: &ExtBPInstance,
    runs: &mut [BpRun],
    config: &EngineConfig,
    started: &Instant,
    sink: &EventSink,
) {
    let Some((sheet, parts)) = geometry(instance) else {
        return;
    };
    let bin = &instance.bins[0];
    let (a, b) = (&instance.items[0], &instance.items[1]);
    let points = [shape_points(&a.base.shape), shape_points(&b.base.shape)];
    let gap = space_of(config) as f64;
    let area = |(x, y, u, v): Bounds| (u - x) * (v - y);
    let used = a.demand as f64 * area(parts[0].0) + b.demand as f64 * area(parts[1].0);

    // A complete walk can still lose a few microns when the transformations
    // are exported as f32. Check every complete alternative before ranking:
    // correcting only the current champion can promote another unsafe walk.
    let candidates: Vec<usize> = if runs.iter().any(|r| r.cost.unplaced == 0) {
        if !strict_rows(instance, &parts, gap) {
            return;
        }
        runs.iter()
            .enumerate()
            .filter(|(_, r)| {
                r.cost.unplaced == 0
                    && r.solution
                        .layouts
                        .iter()
                        .any(|l| !valid(&l.placed_items, &parts, sheet, gap))
            })
            .map(|(i, _)| i)
            .collect()
    } else {
        DirBias::ALL
            .into_iter()
            .filter_map(|bias| {
                runs.iter()
                    .enumerate()
                    .filter(|(_, r)| r.bias == bias)
                    .min_by_key(|(_, r)| (r.cost.cmp_key(), r.seed))
                    .map(|(i, _)| i)
            })
            .collect()
    };
    'walk: for idx in candidates {
        let run = &mut runs[idx];
        let opened = &run.solution.layouts;
        if opened.is_empty()
            || opened.len() > bin.stock
            || opened.iter().any(|l| l.container_id != bin.base.id)
        {
            continue;
        }
        let prefer_columns = run.bias == DirBias::LeftFirst;
        for columns in [prefer_columns, !prefer_columns] {
            let short_options = options(parts[1], columns);
            for p in options(parts[0], columns) {
                for &q in &short_options {
                    let Some(layouts) =
                        pack(sheet, columns, [p, q], [a.demand, b.demand], opened, gap)
                    else {
                        continue;
                    };
                    if !layouts
                        .iter()
                        .all(|l| valid(&l.placed_items, &parts, sheet, gap))
                    {
                        continue;
                    }
                    run.cost.unplaced = 0;
                    run.cost.remnant = layouts
                        .iter()
                        .map(|l| ext_layout_remnant(bin, l, &points))
                        .fold(0.0_f64, f64::max);
                    run.cost.falkenauer =
                        layouts.iter().map(|l| (l.density * l.density) as f64).sum();
                    run.solution.density = (used / (area(sheet) * layouts.len() as f64)) as f32;
                    run.solution.layouts = layouts;
                    if config.live_events() {
                        sink(&ext_layout_event(run, started));
                    }
                    continue 'walk;
                }
            }
        }
    }
}
