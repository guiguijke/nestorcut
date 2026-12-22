//! Recognise a rectangular dissection before starting a timed strip search.
//! Opposite edges propose translations. Only a verified placement attaining
//! the area bound can replace the search.
use super::{Part, Point, Shape, Source};
use crate::{
    adapter::ExtSPInstance, bpp::constructive::DirBias, config::EngineConfig, merge::SpRun,
    spp::derive_seed,
};
use jagua_rs::io::ext_repr::{ExtLayout, ExtPlacedItem, ExtTransformation};
use jagua_rs::probs::spp::io::ext_repr::ExtSPSolution;
use std::collections::BTreeMap;

const MAX_EXACT_INTEGER: f64 = (1 << f32::MANTISSA_DIGITS) as f64;

impl Source {
    pub(crate) fn exact_tiling(
        &self,
        instance: &ExtSPInstance,
        config: &EngineConfig,
    ) -> Option<SpRun> {
        let n = self.items.len();
        let h = self.strip_height;
        if !(2..=128).contains(&n)
            || n != instance.items.len()
            || config.min_item_separation.unwrap_or_default() != 0.
            || h <= 0.
            || h.fract() != 0.
            || h > MAX_EXACT_INTEGER
        {
            return None;
        }
        let bias = if config.biases.is_some() {
            // Preserve multi-direction portfolios.
            let [bias] = *config.dir_biases().as_slice() else {
                return None;
            };
            Some(bias)
        } else {
            None
        };
        let mut edges = BTreeMap::new();
        let mut minima = Vec::with_capacity(n);
        let mut area2 = 0.;
        let mut edge_count = 0;
        for (i, (item, spec)) in self.items.iter().zip(&instance.items).enumerate() {
            if item.id != spec.base.id
                || spec.demand != 1
                || !matches!(spec.base.allowed_orientations.as_deref(), Some([] | [0.]))
            {
                return None;
            }
            let Shape::SimplePolygon(points) = &item.shape else {
                return None;
            };
            edge_count += points.len();
            if edge_count > 1024 || points.len() < 3 {
                return None;
            }
            // Integer coordinates <= 2^20 and at most 2^10 vertices keep the
            // entire shoelace sum exact in f64, including its partial sums.
            let mut lo = points[0];
            let mut signed = 0.;
            let sides = points.iter().zip(points.iter().cycle().skip(1));
            for (&(x, y), &(u, v)) in sides.clone() {
                if x.fract() != 0. || y.fract() != 0. || x.abs().max(y.abs()) > 1_048_576. {
                    return None;
                }
                signed += x * v - y * u;
                lo = (lo.0.min(x), lo.1.min(y));
            }
            if signed == 0. {
                return None;
            }
            minima.push(lo);
            area2 += signed.abs();
            for (&a, &b) in sides {
                // Orient every contour the same way. An oblique edge cannot
                // lie on the rectangle boundary. Only use unambiguous matches.
                let (a, b) = if signed > 0. { (a, b) } else { (b, a) };
                let key = ((b.0 - a.0) as i64, (b.1 - a.1) as i64);
                if key.0 != 0 && key.1 != 0 && edges.insert(key, (i, a)).is_some() {
                    return None;
                }
            }
        }
        let width = (area2 / (2. * h)) as f32;
        if width.fract() != 0.
            || width as f64 > MAX_EXACT_INTEGER
            || width as f64 * (2. * h) != area2
            || config.max_strip_width.is_some_and(|max| width > max)
        {
            return None;
        }
        // The area bound proves minimum width only. On a wider sheet,
        // bottom/balanced and transposed compaction can trade extra width
        // for a shorter layout. A full sheet leaves no such choice.
        if config.max_strip_width != Some(width)
            && (!matches!(bias, None | Some(DirBias::LeftFirst))
                || (config.max_strip_width.is_some()
                    && config.two_phase()
                    && config.phase2_slack_mm() > 0.))
        {
            return None;
        }
        let offsets = offsets(&edges, n)?;
        let mut origin = (f64::INFINITY, f64::INFINITY);
        for (&(x, y), (u, v)) in offsets.iter().zip(minima) {
            origin = (origin.0.min(x + u), origin.1.min(y + v));
        }
        let mut parts = Vec::with_capacity(n);
        let mut placed_items = Vec::with_capacity(n);
        for (item, (x, y)) in self.items.iter().zip(offsets) {
            // Validate actual exported translations on the original polygons.
            let (tx, ty) = (x - origin.0, y - origin.1);
            if tx.abs().max(ty.abs()) > MAX_EXACT_INTEGER {
                return None;
            }
            let translation = (tx as f32, ty as f32);
            let part = Part::new(&item.shape, 0., translation);
            if part.lo.0 < 0.
                || part.lo.1 < 0.
                || part.hi.0 > width as f64
                || part.hi.1 > h
                || parts.iter().any(|other| part.overlaps(other))
            {
                return None;
            }
            parts.push(part);
            placed_items.push(ExtPlacedItem {
                item_id: item.id,
                transformation: ExtTransformation {
                    reflected: false,
                    rotation: 0.,
                    translation,
                },
            });
        }
        Some(SpRun {
            seed: derive_seed(config.prng_seed, 0),
            bias,
            evals: 0,
            used_height: h as f32,
            solution: ExtSPSolution {
                strip_width: width,
                density: 1.,
                run_time_sec: 0,
                layout: ExtLayout {
                    container_id: 0,
                    placed_items,
                    density: 1.,
                },
            },
        })
    }
}

fn offsets(edges: &BTreeMap<(i64, i64), (usize, Point)>, n: usize) -> Option<Vec<Point>> {
    let mut links = vec![vec![]; n];
    for (&(dx, dy), &(i, (x, y))) in edges {
        let &(j, (u, v)) = edges.get(&(-dx, -dy))?;
        links[i].push((j, x + dx as f64 - u, y + dy as f64 - v));
    }
    let mut positions = vec![None; n];
    let mut stack = vec![(0, (0., 0.))];
    while let Some((i, p)) = stack.pop() {
        match positions[i] {
            Some(prev) if prev != p => return None,
            Some(_) => continue,
            None => positions[i] = Some(p),
        }
        for &(j, dx, dy) in &links[i] {
            stack.push((j, (p.0 + dx, p.1 + dy)));
        }
    }
    positions.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn cut() -> Value {
        // Opposite winding and unrelated local origins.
        json!({"name":"cut", "strip_height":6, "items":[
            {"id":0, "demand":1, "allowed_orientations":[0],
             "shape":{"type":"simple_polygon","data":[[0,0],[8,0],[0,6]]}},
            {"id":1, "demand":1, "allowed_orientations":[],
             "shape":{"type":"simple_polygon","data":[[-5,2],[3,2],[3,-4]]}}
        ]})
    }

    fn try_cut(data: Value, overrides: Value) -> Option<SpRun> {
        let source: Source = serde_json::from_value(data.clone()).unwrap();
        let mut cfg = json!({"time_budget_sec":1, "prng_seed":1});
        cfg.as_object_mut()
            .unwrap()
            .extend(overrides.as_object().unwrap().clone());
        source.exact_tiling(
            &serde_json::from_value(data).unwrap(),
            &serde_json::from_value(cfg).unwrap(),
        )
    }

    #[test]
    fn exports_exact_contacts_without_search() {
        let out = crate::run_json_with_sink(
            "spp",
            &cut().to_string(),
            &json!({"time_budget_sec":1, "prng_seed":3, "max_strip_width":8, "biases":["left"]})
                .to_string(),
            std::sync::Arc::new(|_| {}),
        )
        .unwrap();
        let alt = &out.alternatives[0];
        assert_eq!(alt["bias"], "left");
        assert_eq!(alt["evaluations"], 0);
        assert_eq!(alt["strip_width"], 8.);
        assert_eq!(alt["density"], 1.);
        let items = &alt["solution"]["layout"]["placed_items"];
        assert_eq!(items[0]["transformation"]["translation"], json!([0., 0.]));
        assert_eq!(items[1]["transformation"]["translation"], json!([5., 4.]));
    }

    #[test]
    fn preserves_constraints_and_falls_back_on_ambiguous_edges() {
        assert!(try_cut(cut(), json!({"max_strip_width":7})).is_none());
        assert!(try_cut(cut(), json!({"min_item_separation":0.001})).is_none());
        assert!(try_cut(cut(), json!({"biases":["left","bottom"]})).is_none());
        let mut data = cut();
        data["items"][0]["allowed_orientations"] = json!([90]);
        assert!(try_cut(data, json!({})).is_none());
        let mut data = cut();
        data["items"][0]["shape"]["data"][1][0] = json!(8.0000001);
        assert!(try_cut(data, json!({})).is_none());
        let mut data = cut();
        data["items"][1]["shape"] = data["items"][0]["shape"].clone();
        assert!(try_cut(data, json!({})).is_none());
    }

    #[test]
    fn preserves_height_and_balance_search_unless_sheet_is_full() {
        for bias in ["bottom", "balanced"] {
            assert!(try_cut(cut(), json!({"biases":[bias]})).is_none());
            assert!(
                try_cut(
                    cut(),
                    json!({"biases":[bias],"max_strip_width":9,"two_phase":false})
                )
                .is_none()
            );
            assert!(try_cut(cut(), json!({"biases":[bias],"max_strip_width":8})).is_some());
        }
        for biases in [json!(null), json!(["left"])] {
            assert!(try_cut(cut(), json!({"biases":biases})).is_some());
            assert!(try_cut(cut(), json!({"biases":biases,"max_strip_width":9})).is_none());
            assert!(
                try_cut(
                    cut(),
                    json!({"biases":biases,"max_strip_width":9,"two_phase":false})
                )
                .is_some()
            );
        }
    }

    #[test]
    fn rejects_an_overlap_despite_matching_area_and_diagonal() {
        let mut data = cut();
        data["items"][0]["shape"]["data"] = json!([[0, 0], [8, 0], [8, 2], [6, 2], [2, 4], [0, 4]]);
        data["items"][1]["shape"]["data"] = json!([[0, 4], [2, 4], [6, 2], [8, 2], [8, 6], [0, 6]]);
        assert!(try_cut(data.clone(), json!({})).is_some());
        // Shift a unit square across the horizontal seam with no area change.
        data["items"][0]["shape"]["data"] = json!([
            [0, 0],
            [8, 0],
            [8, 2],
            [6, 2],
            [2, 4],
            [2, 3],
            [1, 3],
            [1, 5],
            [0, 5]
        ]);
        assert!(try_cut(data, json!({})).is_none());
    }
}
