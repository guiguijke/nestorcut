//! Repair zero-clearance SPP contacts on the *exported* poses. The optimizer
//! works in f32, including centering and undoing the centering. Keep the
//! original JSON coordinates in f64 for the final test. Only translations
//! change, and every trial is rounded to the actual f32 wire type first.
mod compact;
mod tiling;

use crate::config::EngineConfig;
use crate::merge::SpRun;
use serde::{Deserialize, Serialize};

type Point = (f64, f64);
type Translation = (f32, f32);

#[derive(Deserialize)]
pub(crate) struct Source {
    strip_height: f64,
    items: Vec<Item>,
}

#[derive(Deserialize)]
struct Item {
    id: u64,
    shape: Shape,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
enum Shape {
    SimplePolygon(Vec<Point>),
    Polygon(Polygon),
    MultiPolygon(Vec<Polygon>),
    Rectangle {
        x_min: f64,
        y_min: f64,
        width: f64,
        height: f64,
    },
}

#[derive(Deserialize, Serialize)]
struct Polygon {
    outer: Vec<Point>,
    #[serde(default)]
    inner: Vec<Vec<Point>>,
}

#[derive(Clone, Copy)]
struct Edge(Point, Point);

impl Edge {
    fn x(self, y: f64) -> f64 {
        let Self((x0, y0), (x1, y1)) = self;
        if y == y1 {
            x1
        } else {
            x0 + (x1 - x0) * (y - y0) / (y1 - y0)
        }
    }

    // Exact sign of (x_edge(p.y) - p.x) for an upward edge. Keep both
    // halves of each product and accumulate the six terms of the determinant
    // with an error-free sum. This is only needed near a shared boundary.
    fn side(self, (x, y): Point) -> f64 {
        let Self((x0, y0), (x1, y1)) = self;
        let mut terms = [0.; 12];
        let mut len = 0;
        for (u, v) in [(x0, y1), (-x0, y), (x1, y), (-x1, y0), (-x, y1), (x, y0)] {
            let product = u * v;
            for mut sum in [libm::fma(u, v, -product), product] {
                let mut n = 0;
                for i in 0..len {
                    let add = terms[i];
                    let next = sum + add;
                    let b = next - sum;
                    let error = (sum - (next - b)) + (add - b);
                    if error != 0. {
                        terms[n] = error;
                        n += 1;
                    }
                    sum = next;
                }
                terms[n] = sum;
                len = n + 1;
            }
        }
        terms[len - 1]
    }

    fn left_at(self, other: Self, y: f64) -> bool {
        let a = self.x(y);
        let b = other.x(y);
        let scale = self
            .0
            .0
            .abs()
            .max(self.1.0.abs())
            .max(other.0.0.abs())
            .max(other.1.0.abs());
        // This bound only selects a more accurate test. No gap is forgiven.
        if (a - b).abs() <= 16. * f64::EPSILON * scale {
            if y == other.0.1 || y == other.1.1 {
                return self.side((b, y)) <= 0.;
            }
            if y == self.0.1 || y == self.1.1 {
                return other.side((a, y)) >= 0.;
            }
            if self.side(other.0) == 0. && self.side(other.1) == 0. {
                return true;
            }
        }
        a <= b
    }
}

struct Part {
    edges: Vec<Edge>,
    lo: Point,
    hi: Point,
}

impl Part {
    fn new(shape: &Shape, degrees: f32, (tx, ty): Translation) -> Self {
        let (c, s) = match f64::from(degrees).rem_euclid(360.0) {
            0.0 => (1., 0.),
            90.0 => (0., 1.),
            180.0 => (-1., 0.),
            270.0 => (0., -1.),
            _ => {
                let r = f64::from(degrees).to_radians();
                (libm::cos(r), libm::sin(r))
            }
        };
        let place = |(x, y): Point| (x * c - y * s + f64::from(tx), x * s + y * c + f64::from(ty));
        let mut lo = (f64::INFINITY, f64::INFINITY);
        let mut hi = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        let mut edges = Vec::new();
        let mut ring = |points: &[Point]| {
            let Some(&last) = points.last() else { return };
            let mut a = place(last);
            for &point in points {
                let b = place(point);
                lo = (lo.0.min(b.0), lo.1.min(b.1));
                hi = (hi.0.max(b.0), hi.1.max(b.1));
                if a.1 != b.1 {
                    edges.push(if a.1 < b.1 { Edge(a, b) } else { Edge(b, a) });
                }
                a = b;
            }
        };
        let mut polygon = |p: &Polygon| {
            ring(&p.outer);
            for hole in &p.inner {
                ring(hole);
            }
        };
        match shape {
            Shape::SimplePolygon(p) => ring(p),
            Shape::Polygon(p) => polygon(p),
            Shape::MultiPolygon(ps) => ps.iter().for_each(polygon),
            Shape::Rectangle {
                x_min: x,
                y_min: y,
                width: w,
                height: h,
            } => ring(&[(*x, *y), (x + w, *y), (x + w, y + h), (*x, y + h)]),
        }
        edges.sort_unstable_by(|Edge((_, a), _), Edge((_, b), _)| a.total_cmp(b));
        Self { lo, hi, edges }
    }

    fn overlaps(&self, other: &Self) -> bool {
        if self.lo.0 >= other.hi.0 || other.lo.0 >= self.hi.0 {
            return false;
        }
        let mut y = self.lo.1.max(other.lo.1);
        let top = self.hi.1.min(other.hi.1);
        let mut a = Sweep::new(self);
        let mut b = Sweep::new(other);
        while y < top {
            let end = a.advance(y).min(b.advance(y)).min(top);
            // Within a slab between successive vertex heights every material
            // interval is bounded by two linear functions of y. Two intervals
            // are disjoint iff one stays entirely to the left at BOTH ends.
            // Reversing order within the slab is a crossing, not a contact.
            let first = a.intervals(y, end);
            let second = b.intervals(y, end);
            for u in first.chunks_exact(2) {
                for v in second.chunks_exact(2) {
                    if !(u[1].left_at(v[0], y) && u[1].left_at(v[0], end))
                        && !(v[1].left_at(u[0], y) && v[1].left_at(u[0], end))
                    {
                        return true;
                    }
                }
            }
            y = end;
        }
        false
    }
}

// Even/odd intervals handle concavities, holes and disjoint components.
// Only active edges are stored, including for large, detailed contours.
struct Sweep<'a> {
    pending: &'a [Edge],
    active: Vec<Edge>,
}

impl<'a> Sweep<'a> {
    fn new(part: &'a Part) -> Self {
        Self {
            pending: &part.edges,
            active: Vec::new(),
        }
    }

    fn advance(&mut self, y: f64) -> f64 {
        self.active.retain(|Edge(_, (_, upper))| *upper > y);
        let mut end = f64::INFINITY;
        while let Some(&edge @ Edge((_, lower), (_, upper))) = self.pending.first() {
            if lower > y {
                end = lower;
                break;
            }
            if upper > y {
                self.active.push(edge);
            }
            self.pending = &self.pending[1..];
        }
        self.active
            .iter()
            .fold(end, |v, Edge(_, (_, upper))| v.min(*upper))
    }

    fn intervals(&mut self, y: f64, end: f64) -> &[Edge] {
        self.active.sort_unstable_by(|a, b| {
            a.x(y)
                .total_cmp(&b.x(y))
                .then_with(|| a.x(end).total_cmp(&b.x(end)))
        });
        &self.active
    }
}

fn inside(t: f32, lo: f64, hi: f64, limit: f64) -> f32 {
    if lo < 0. {
        let target = f64::from(t) - lo;
        let x = target as f32;
        if f64::from(x) < target {
            x.next_up()
        } else {
            x
        }
    } else if hi > limit {
        let target = f64::from(t) - (hi - limit);
        let x = target as f32;
        if f64::from(x) > target {
            x.next_down()
        } else {
            x
        }
    } else {
        t
    }
}

struct Pose<'a> {
    shape: &'a Shape,
    angle: f32,
    t: Translation,
    part: Part,
}

impl<'a> Pose<'a> {
    fn new(shape: &'a Shape, angle: f32, t: Translation) -> Self {
        Self {
            shape,
            angle,
            t,
            part: Part::new(shape, angle, t),
        }
    }

    fn bounded(&self, width: f64, height: f64) -> bool {
        let p = &self.part;
        p.lo.0 >= 0. && p.lo.1 >= 0. && p.hi.0 <= width && p.hi.1 <= height
    }

    fn step(&self) -> Translation {
        let p = &self.part;
        let ulp = |v: f32, high: f64| {
            let scale = v.abs().max(high as f32);
            scale.next_up() - scale
        };
        (ulp(self.t.0, p.hi.0), ulp(self.t.1, p.hi.1))
    }
}

fn separate(
    parts: &mut [Pose<'_>],
    i: usize,
    j: usize,
    width: f64,
    height: f64,
    chain: bool,
    extended: bool,
) -> bool {
    let steps = [1., 2., 4., 8., 16., 32., 64., 128., 256.];
    for &step in &steps[..if extended { steps.len() } else { 6 }] {
        for index in [j, i] {
            let p = &parts[index];
            let (dx, dy) = p.step();
            let (x, y) = p.t;
            for (a, b) in [
                (1., 0.),
                (-1., 0.),
                (0., 1.),
                (0., -1.),
                (1., 1.),
                (-1., 1.),
                (1., -1.),
                (-1., -1.),
            ] {
                let t = (x + a * dx * step, y + b * dy * step);
                if extended && ((t.0 - x).abs() > 0.05 || (t.1 - y).abs() > 0.05) {
                    continue;
                }
                let candidate = Pose::new(p.shape, p.angle, t);
                if candidate.bounded(width, height)
                    && parts.iter().enumerate().all(|(k, other)| {
                        k == index
                            || !candidate.part.overlaps(&other.part)
                            || (chain && k != i && k != j && p.part.overlaps(&other.part))
                    })
                {
                    parts[index] = candidate;
                    return true;
                }
            }
        }
    }
    false
}

// Last resort for a contact blocked by adjacent pieces. Translate the
// blocking component together, keeping the opposite endpoint fixed. Reject
// any new intersection, including ones introduced by f32 rounding.
fn separate_group(parts: &mut [Pose<'_>], i: usize, j: usize, width: f64, height: f64) -> bool {
    const MAX_GROUP: usize = 16;
    for (start, fixed) in [(j, i), (i, j)] {
        let (ux, uy) = parts[start].step();
        for step in [1., 2., 4., 8., 16., 32., 64., 128., 256.] {
            for (a, b) in [(1., 0.), (-1., 0.), (0., 1.), (0., -1.),
                           (1., 1.), (-1., 1.), (1., -1.), (-1., -1.)] {
                let (dx, dy) = (a * ux * step, b * uy * step);
                if dx.abs() > 0.05 || dy.abs() > 0.05 {
                    continue;
                }
                let mut group: Vec<(usize, Pose<'_>)> = Vec::new();
                let mut pending = vec![start];
                let mut valid = true;
                while let Some(k) = pending.pop() {
                    if group.iter().any(|(idx, _)| *idx == k) {
                        continue;
                    }
                    if k == fixed || group.len() >= MAX_GROUP {
                        valid = false;
                        break;
                    }
                    let old = &parts[k];
                    let t = (old.t.0 + dx, old.t.1 + dy);
                    if (t.0 - old.t.0).abs() > 0.05 || (t.1 - old.t.1).abs() > 0.05 {
                        valid = false;
                        break;
                    }
                    let next = Pose::new(old.shape, old.angle, t);
                    if !next.bounded(width, height) {
                        valid = false;
                        break;
                    }
                    // A previously disjoint obstacle must move too. Existing
                    // conflicts may remain pending until the outer pass.
                    for (n, other) in parts.iter().enumerate() {
                        if n != k && next.part.overlaps(&other.part)
                            && !old.part.overlaps(&other.part)
                            && !group.iter().any(|(idx, _)| *idx == n)
                        {
                            pending.push(n);
                        }
                    }
                    group.push((k, next));
                }
                if !valid {
                    continue;
                }
                // Include internal pairs and the fixed endpoint in the final
                // check. A move can retain an old conflict, never create one.
                for (idx, next) in &group {
                    for (n, old) in parts.iter().enumerate() {
                        if n == *idx { continue; }
                        let other = group.iter().find(|(k, _)| *k == n)
                            .map(|(_, p)| p).unwrap_or(old);
                        if next.part.overlaps(&other.part)
                            && ((n == fixed && *idx == start)
                                || !parts[*idx].part.overlaps(&old.part))
                        {
                            valid = false;
                        }
                    }
                }
                if valid {
                    for (idx, next) in group {
                        parts[idx] = next;
                    }
                    return true;
                }
            }
        }
    }
    false
}

impl Source {
    // The exported instance is also consumed on its own. Preserve the same
    // contours used by the final check, without copying unrelated JSON fields.
    pub(crate) fn restore_geometry(&self, output: &mut serde_json::Value) -> anyhow::Result<()> {
        output["strip_height"] = self.strip_height.into();
        if let Some(items) = output["items"].as_array_mut() {
            for (item, original) in items.iter_mut().zip(&self.items) {
                item["shape"] = serde_json::to_value(&original.shape)?;
            }
        }
        Ok(())
    }

    pub(crate) fn repair(
        &self,
        runs: &mut Vec<SpRun>,
        config: &EngineConfig,
    ) -> anyhow::Result<()> {
        // The metadata-only merge API can rank runs without any source shapes.
        if self.items.is_empty() || runs.is_empty() {
            return Ok(());
        }
        let count = |r: &SpRun| r.solution.layout.placed_items.len();
        let most = runs.iter().map(count).max();
        runs.retain_mut(|run| {
            self.repair_run(run, config.max_strip_width, false).is_some()
                || self.repair_run(run, config.max_strip_width, true).is_some()
        });
        anyhow::ensure!(
            runs.iter().map(count).max() == most,
            "no valid SPP export: cannot resolve zero-clearance contact or boundary on original contours"
        );
        Ok(())
    }

    fn repair_run(&self, run: &mut SpRun, limit: Option<f32>, extended: bool) -> Option<()> {
        let sol = &mut run.solution;
        // The caller already filtered declared widths with its ranking slack.
        // Material itself must stay within both physical limits.
        let width = f64::from(sol.strip_width.min(limit.unwrap_or(f32::INFINITY)));
        let height = self.strip_height;
        let mut parts = Vec::with_capacity(sol.layout.placed_items.len());
        let mut changed = false;
        // The extended pass is a last resort. Bound displacement in both
        // representable f32 steps and physical units.
        let within_budget = |delta: f32, ulp: f32| {
            delta <= (if extended { 256. } else { 32. }) * ulp
                && (!extended || delta <= 0.05)
        };
        for pose in &sol.layout.placed_items {
            let shape = &self.items.iter().find(|it| it.id == pose.item_id)?.shape;
            let angle = pose.transformation.rotation;
            let t = pose.transformation.translation;
            let mut p = Pose::new(shape, angle, t);
            if !p.bounded(width, height) {
                let (dx, dy) = p.step();
                let next = (
                    inside(t.0, p.part.lo.0, p.part.hi.0, width),
                    inside(t.1, p.part.lo.1, p.part.hi.1, height),
                );
                if !within_budget((next.0 - t.0).abs(), dx)
                    || !within_budget((next.1 - t.1).abs(), dy)
                {
                    return None;
                }
                p = Pose::new(shape, angle, next);
                if !p.bounded(width, height) {
                    return None;
                }
                changed = true;
            }
            parts.push(p);
        }
        for i in 0..parts.len() {
            for j in i + 1..parts.len() {
                if parts[i].part.overlaps(&parts[j].part) {
                    // A chain can block both endpoints. In that case allow a
                    // pending conflict to remain, but only if this pair clears
                    // and no new pair starts colliding.
                    if !separate(&mut parts, i, j, width, height, false, extended)
                        && !separate(&mut parts, i, j, width, height, true, extended)
                        && !(extended && separate_group(&mut parts, i, j, width, height))
                    {
                        return None;
                    }
                    changed = true;
                }
            }
        }
        // Every accepted trial checked all other parts, so a resolved pair
        // stays resolved. Commit only after the whole layout passes.
        if changed {
            // Bound the cumulative shift as well as each trial in a chain.
            for (pose, p) in sol.layout.placed_items.iter().zip(&parts) {
                let (x, y) = pose.transformation.translation;
                let (dx, dy) = p.step();
                if !within_budget((p.t.0 - x).abs(), dx) || !within_budget((p.t.1 - y).abs(), dy) {
                    return None;
                }
            }
            run.used_height = parts.iter().fold(0.0f64, |v, p| v.max(p.part.hi.1)) as f32;
            for (pose, p) in sol.layout.placed_items.iter_mut().zip(parts) {
                pose.transformation.translation = p.t;
            }
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use crate::merge::merge_alternatives_json;
    use serde_json::{Value, json};

    fn pair() -> Value {
        // The f32 version of the contour is exactly 10 wide. The original
        // extends beyond it, so testing against the imported contour would pass.
        json!({
            "problem": "spp",
            "instance": {"name": "pair", "strip_height": 10, "items": [
                {"id": 0, "demand": 2, "allowed_orientations": [0],
                 "shape": {"type":"simple_polygon",
                           "data": [[0,0],[10.0000001,0],[10.0000001,5],[0,5]]}}
            ]},
            "runs": [{"seed": 1, "used_height": 10, "solution": {
                "strip_width": 21, "density": 0.5, "run_time_sec": 0,
                "layout": {"container_id": 0, "density": 0.5, "placed_items": [
                    {"item_id": 0, "transformation": {"rotation": 0, "translation": [0,5]}},
                    {"item_id": 0, "transformation": {"rotation": 0, "translation": [10,5]}}
                ]}
            }}]
        })
    }

    #[test]
    fn correct_original_edges_and_top_without_touching_angles_or_quantities() {
        let mut input = pair();
        input["runs"][0]["solution"]["layout"]["placed_items"][1]["transformation"]["translation"]
            [1] = json!(5.000001);
        let out = merge_alternatives_json(&input).unwrap();
        let solution = &out["sol_instance"]["solution"];
        assert_eq!(solution, &out["alternatives"][0]["solution"]);
        let poses = solution["layout"]["placed_items"].as_array().unwrap();
        assert_eq!(poses.len(), 2);
        for p in poses {
            assert_eq!(p["transformation"]["rotation"], 0.0);
            assert!(p["transformation"]["translation"][1].as_f64().unwrap() <= 5.0);
        }
        assert!(
            poses[1]["transformation"]["translation"][0]
                .as_f64()
                .unwrap()
                >= 10.0000001
        );
        assert_eq!(solution["strip_width"], 21.0);
    }

    #[test]
    fn preserve_only_original_geometry_in_the_embedded_instance() {
        let mut input = pair();
        input["instance"]["strip_height"] = json!(10.0000002);
        input["instance"]["items"][0]["custom"] = json!(123);
        input["instance"]["items"][0]["shape"]["extra"] = json!(456);
        let out = merge_alternatives_json(&input).unwrap();
        let embedded = &out["sol_instance"];
        assert_eq!(embedded["strip_height"], 10.0000002);
        let item = &embedded["items"][0];
        assert_eq!(item["shape"]["data"][1][0], 10.0000001);
        assert!(item.get("custom").is_none());
        assert!(item["shape"].get("extra").is_none());
        assert_eq!(embedded["solution"], out["alternatives"][0]["solution"]);
    }

    #[test]
    fn full_height_chain_uses_free_space_at_the_far_end() {
        let mut input = pair();
        input["instance"]["strip_height"] = json!(5);
        input["instance"]["items"][0]["demand"] = json!(3);
        let solution = &mut input["runs"][0]["solution"];
        solution["strip_width"] = json!(31);
        solution["layout"]["placed_items"] = Value::Array(
            [0, 10, 20]
                .into_iter()
                .map(|x| json!({"item_id":0,"transformation":{"rotation":0,"translation":[x,0]}}))
                .collect(),
        );
        let out = merge_alternatives_json(&input).unwrap();
        let result = &out["sol_instance"]["solution"];
        assert_eq!(result["strip_width"], 31.0);
        let poses = result["layout"]["placed_items"].as_array().unwrap();
        assert_eq!(poses.len(), 3);
        let mut right = 0.;
        for pose in poses {
            let t = &pose["transformation"]["translation"];
            let x = t[0].as_f64().unwrap();
            assert_eq!(t[1], 0.0);
            assert!(x >= right);
            right = x + 10.0000001;
        }
        assert!(right <= 31.);
    }

    #[test]
    fn extended_repair_only_after_small_steps_fail() {
        let mut input = pair();
        input["instance"]["strip_height"] = json!(5);
        input["instance"]["items"][0]["shape"]["data"] =
            json!([[0,0],[10.00015,0],[10.00015,5],[0,5]]);
        input["runs"][0]["solution"]["layout"]["placed_items"][0]["transformation"]["translation"] =
            json!([0,0]);
        input["runs"][0]["solution"]["layout"]["placed_items"][1]["transformation"]["translation"] =
            json!([10,0]);
        let out = merge_alternatives_json(&input).unwrap();
        let poses = out["sol_instance"]["solution"]["layout"]["placed_items"].as_array().unwrap();
        let left = poses[0]["transformation"]["translation"][0].as_f64().unwrap();
        let right = poses[1]["transformation"]["translation"][0].as_f64().unwrap();
        assert!(right >= left + 10.00015);
        assert!(right + 10.00015 <= 21.);
        assert!((right - 10.).abs() <= 0.05);
    }

    #[test]
    fn blocked_contact_moves_its_neighbor_without_new_overlap() {
        use super::{separate, separate_group, Pose, Shape};
        let wide = Shape::SimplePolygon(vec![(0.,0.),(10.00015,0.),(10.00015,5.),(0.,5.)]);
        let square = Shape::SimplePolygon(vec![(0.,0.),(10.,0.),(10.,5.),(0.,5.)]);
        let mut parts = vec![Pose::new(&wide, 0., (0.,0.)),
                             Pose::new(&square, 0., (10.,0.)),
                             Pose::new(&square, 0., (20.,0.))];
        assert!(parts[0].part.overlaps(&parts[1].part));
        assert!(!separate(&mut parts, 0, 1, 31., 5., false, true));
        assert!(separate_group(&mut parts, 0, 1, 31., 5.));
        for i in 0..3 {
            assert!(parts[i].bounded(31., 5.));
            for j in i+1..3 {
                assert!(!parts[i].part.overlaps(&parts[j].part));
            }
        }
        assert!(parts[2].t.0 > 20.);
    }

    #[test]
    fn impossible_contact_requires_an_equally_complete_alternative() {
        let mut input = pair();
        let mut valid = input["runs"][0].clone();
        valid["seed"] = json!(2);
        input["runs"][0]["solution"]["layout"]["placed_items"][1]["transformation"]["translation"] =
            json!([8, 5]);
        let err = merge_alternatives_json(&input).unwrap_err();
        assert!(err.to_string().contains("no valid SPP export"));

        let mut incomplete = valid.clone();
        incomplete["seed"] = json!(3);
        incomplete["solution"]["layout"]["placed_items"]
            .as_array_mut()
            .unwrap()
            .pop();
        input["runs"].as_array_mut().unwrap().push(incomplete);
        assert!(merge_alternatives_json(&input).is_err());
        input["runs"][1] = valid;
        let out = merge_alternatives_json(&input).unwrap();
        assert_eq!(out["alternatives"].as_array().unwrap().len(), 1);
        assert_eq!(out["alternatives"][0]["seed"], 2);
    }

    #[test]
    fn check_physical_limit_independently_of_ranking_slack() {
        let mut input = pair();
        input["runs"][0]["solution"]["layout"]["placed_items"][1]["transformation"]["translation"] =
            json!([10, 6]);
        assert!(merge_alternatives_json(&input).is_err());
        let mut input = pair();
        input["engineConfig"] = json!({"max_strip_width": 20.99999});
        let out = merge_alternatives_json(&input).unwrap();
        assert_eq!(out["sol_instance"]["solution"]["strip_width"], 21.0);
        input["runs"][0]["solution"]["strip_width"] = json!(20);
        input["engineConfig"] = json!({"max_strip_width": 19.99999});
        assert!(merge_alternatives_json(&input).is_err());
    }

    #[test]
    fn splitting_a_shared_diagonal_does_not_create_overlap() {
        use super::{Part, Shape};
        let first = Part::new(
            &Shape::SimplePolygon(vec![(0., 0.), (49., 0.), (49., 49.)]),
            0.,
            (0., 0.),
        );
        let second = |x| {
            Part::new(
                &Shape::SimplePolygon(vec![(0., 0.), (x, 1.), (49., 49.), (0., 49.)]),
                0.,
                (0., 0.),
            )
        };
        assert!(!first.overlaps(&second(1.0)));
        assert!(first.overlaps(&second(1f64.next_up())));
    }

    #[test]
    fn legal_contacts_and_positive_clearance_skip_changes() {
        let mut input = pair();
        input["instance"]["items"][0]["shape"]["data"] = json!([[0, 0], [10, 0], [10, 5], [0, 5]]);
        let out = merge_alternatives_json(&input).unwrap();
        let placed = &out["sol_instance"]["solution"]["layout"]["placed_items"];
        assert_eq!(
            placed[0]["transformation"]["translation"],
            json!([0.0, 5.0])
        );
        assert_eq!(
            placed[1]["transformation"]["translation"],
            json!([10.0, 5.0])
        );
        let mut input = pair();
        input["engineConfig"] = json!({"min_item_separation": 1.0});
        let out = merge_alternatives_json(&input).unwrap();
        assert_eq!(
            placed,
            &out["sol_instance"]["solution"]["layout"]["placed_items"]
        );
    }

    #[test]
    fn crossing_strips_holes_and_shared_vertices() {
        use super::{Part, Shape};
        let make = |shape: Value| {
            Part::new(
                &serde_json::from_value::<Shape>(shape).unwrap(),
                0.,
                (0., 0.),
            )
        };
        let a = make(json!({"type": "simple_polygon", "data": [[0,0],[1,0],[11,10],[10,10]]}));
        let b = make(json!({"type": "simple_polygon", "data": [[10,0],[11,0],[1,10],[0,10]]}));
        assert!(a.overlaps(&b));
        let host = make(json!({"type":"polygon","data":{
            "outer":[[-1,-1],[12,-1],[12,11],[-1,11]],
            "inner":[[[0,0],[11,0],[11,10],[0,10]]]
        }}));
        assert!(!host.overlaps(&a));
        assert!(!host.overlaps(&b));
        assert!(host.overlaps(&host));
    }
}
