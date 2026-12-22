use std::collections::VecDeque;

use crate::geometry::geo_traits::{CollidesWith, DistanceTo, SeparationDistance};
use crate::geometry::primitives::Circle;
use crate::geometry::primitives::Point;
use crate::geometry::primitives::Rect;
use crate::geometry::primitives::SPolygon;

use anyhow::{Result, anyhow};
use log::debug;

/// Generates a set of non-overlapping poles for a shape according to specified coverage limits.
///
/// Each new pole is the largest one that fits outside the earlier poles, so the returned order is
/// largest-remaining-first. See [`compute_pole`] for details on what a pole is.
/// Generation also stops when no further pole is found, so a thin shape can have fewer poles than the limits allow.
#[must_use]
pub fn generate_surrogate_poles(shape: &SPolygon, n_pole_limits: &[(usize, f32)]) -> Vec<Circle> {
    let mut all_poles = vec![shape.poi];
    let mut total_pole_area = shape.poi.area();
    let mut tree = PoleTree::default();

    //Generate the poles until one of the pole number / coverage limits is reached
    loop {
        let current_coverage = total_pole_area / shape.area;

        //check if any limit in the number of poles is reached at this coverage
        let active_pole_limit = n_pole_limits
            .iter()
            .filter(|(_, coverage_threshold)| current_coverage > *coverage_threshold)
            .min_by_key(|(n_poles, _)| *n_poles)
            .map(|(n_poles, _)| n_poles);

        if let Some(active_pole_limit) = active_pole_limit
            && all_poles.len() >= *active_pole_limit
        {
            //stop generating if we are above the limit
            break;
        }

        //Unlike the pole of inaccessibility, these poles are optional: they are only searched at the default depth,
        //because searching deeper for each of them is very slow in thin shapes.
        let Some(next) = tree.next(shape, &all_poles) else {
            //in a thin shape, the search can run out of room for poles before the limits are reached
            debug!("[POLE] no further pole found after {}", all_poles.len());
            break;
        };
        total_pole_area += next.area();
        all_poles.push(next);
        assert!(
            all_poles.len() < 1000,
            "More than 1000 poles were generated, please check the SPSurrogateConfig"
        );
    }
    all_poles
}

/// Computes the *pole* - the largest circle which is both inside of `shape` while being outside all other `poles`.
/// Closely related to [Pole of Inaccessibility (PoI)](https://en.wikipedia.org/wiki/Pole_of_inaccessibility),
/// and inspired by Mapbox's [`polylabel`](https://github.com/mapbox/polylabel) algorithm.
///
/// A thin shape can lie between the centers of all nodes of a shallow search tree,
/// so the search is repeated deeper until a pole is found.
/// Normal shapes find their pole at the first depth and pay nothing extra.
pub fn compute_pole(shape: &SPolygon, poles: &[Circle]) -> Result<Circle> {
    POI_TREE_DEPTHS
        .iter()
        .find_map(|&depth| search_pole(shape, poles, depth))
        .ok_or_else(|| {
            anyhow!(
                "no pole found with up to {} levels of recursion. Please check the input shape: {:?}",
                POI_TREE_DEPTHS[POI_TREE_DEPTHS.len() - 1],
                shape.vertices
            )
        })
}

/// Depths of the successive pole searches in [`compute_pole`].
/// Each level halves the size of the nodes, the root being the square around the shape's bounding box.
/// Beyond about 24 levels, `f32` cannot represent the nodes' midpoints anymore.
const POI_TREE_DEPTHS: [usize; 4] = [10, 14, 18, 22];

// Local to one polygon and an append-only sequence of poles. Keep the
// breadth-first visit order, including ties. Only the distances to newly
// appended circles can change at an already visited cell.
#[derive(Default)]
struct PoleTree {
    nodes: Vec<CachedNode>,
    queue: VecDeque<usize>,
    full: bool,
}

struct CachedNode {
    node: POINode,
    seen: usize,
    children: usize, // index of first child, or zero for an unexpanded cell
}

impl CachedNode {
    fn new(node: POINode, seen: usize) -> Self {
        Self {
            node,
            seen,
            children: 0,
        }
    }

    fn update(&mut self, poles: &[Circle]) {
        let center = self.node.bbox.centroid();
        // The signed clearance records membership even on the boundary
        // (+0 versus -0). Append to the original minimum in the same order.
        let mut inside = self.node.distance.is_sign_positive();
        let mut distance = self.node.distance.abs();
        for pole in &poles[self.seen..] {
            inside = inside && !pole.collides_with(&center);
            distance = distance.min(pole.separation_distance(&center).1);
        }
        self.node.distance = if inside { distance } else { -distance };
        self.seen = poles.len();
    }
}

impl PoleTree {
    const LIMIT: usize = 16_384;

    fn next(&mut self, shape: &SPolygon, poles: &[Circle]) -> Option<Circle> {
        let depth = POI_TREE_DEPTHS[0];
        if self.full {
            return search_pole(shape, poles, depth);
        }
        if self.nodes.is_empty() {
            let root = POINode::new(shape.bbox.inflate_to_square(), depth, shape, poles);
            self.nodes.push(CachedNode::new(root, poles.len()));
        }
        self.queue.push_back(0);
        let mut best = None;
        let mut radius = 0.0;
        while let Some(index) = self.queue.pop_front() {
            let entry = &mut self.nodes[index];
            entry.update(poles);
            let node = &entry.node;
            if node.distance > radius {
                radius = node.distance;
                best = Some(Circle::try_new(node.bbox.centroid(), radius).unwrap());
            }
            if node.distance_upperbound() > radius {
                let mut first = entry.children;
                if first == 0 {
                    let Some(children) = node.split(shape, poles) else {
                        continue;
                    };
                    first = self.nodes.len();
                    if first + 4 > Self::LIMIT {
                        // Drop the cache and repeat this step without it.
                        *self = Self {
                            full: true,
                            ..Self::default()
                        };
                        return search_pole(shape, poles, depth);
                    }
                    self.nodes[index].children = first;
                    self.nodes
                        .extend(children.map(|n| CachedNode::new(n, poles.len())));
                }
                self.queue.extend(first..first + 4);
            }
        }
        best
    }
}

fn search_pole(shape: &SPolygon, poles: &[Circle], depth: usize) -> Option<Circle> {
    let square_bbox = shape.bbox.inflate_to_square();
    let root = POINode::new(square_bbox, depth, shape, poles);
    let mut queue = VecDeque::from([root]);
    let mut best: Option<Circle> = None;
    let distance = |circle: &Option<Circle>| circle.as_ref().map_or(0.0, |c| c.radius);

    while let Some(node) = queue.pop_front() {
        //check if better than current best
        if node.distance > distance(&best) {
            best = Some(Circle::try_new(node.bbox.centroid(), node.distance).unwrap());
        }

        //see if worth it to split
        if node.distance_upperbound() > distance(&best)
            && let Some(children) = node.split(shape, poles)
        {
            queue.extend(children);
        }
    }
    best
}

struct POINode {
    pub level: usize,
    pub bbox: Rect,
    pub radius: f32,
    pub distance: f32,
}

impl POINode {
    fn new(bbox: Rect, level: usize, poly: &SPolygon, poles: &[Circle]) -> Self {
        let radius = bbox.diameter() / 2.0;

        let centroid_inside = poly.collides_with(&bbox.centroid())
            && poles.iter().all(|c| !c.collides_with(&bbox.centroid()));

        let distance = {
            let distance_to_edges = poly.edge_iter().map(|e| e.distance_to(&bbox.centroid()));

            let distance_to_poles = poles
                .iter()
                .map(|c| c.separation_distance(&bbox.centroid()).1);

            let distance_to_border = distance_to_edges
                .chain(distance_to_poles)
                .fold(f32::MAX, f32::min);

            //if the centroid is outside, distance is counted negative
            if centroid_inside {
                distance_to_border
            } else {
                -distance_to_border
            }
        };

        Self {
            level,
            bbox,
            radius,
            distance,
        }
    }

    fn split(&self, poly: &SPolygon, poles: &[Circle]) -> Option<[POINode; 4]> {
        let Point(m_x, m_y) = self.bbox.centroid();
        let Rect {
            x_min,
            y_min,
            x_max,
            y_max,
        } = self.bbox;
        //far from the origin, the midpoint can round onto a side, which would leave a quadrant without area
        let splittable = x_min < m_x && m_x < x_max && y_min < m_y && m_y < y_max;
        match self.level {
            0 => None,
            _ if !splittable => None,
            _ => Some(
                self.bbox
                    .quadrants()
                    .map(|qd| POINode::new(qd, self.level - 1, poly, poles)),
            ),
        }
    }

    fn distance_upperbound(&self) -> f32 {
        self.radius + self.distance
    }
}

#[test]
fn cached_poles_match_fresh_search_bit_for_bit() {
    // Symmetric ties, a slender strip and a re-entrant corner.
    for vertices in [
        vec![(0., 0.), (40., 0.), (40., 40.), (0., 40.)],
        vec![(0., 0.), (810., 0.), (810., 10.), (0., 10.)],
        vec![
            (0., 0.),
            (94., 0.),
            (94., 12.),
            (13., 7.),
            (7., 60.),
            (0., 60.),
        ],
    ] {
        let shape =
            SPolygon::new(vertices.into_iter().map(|(x, y)| Point(x, y)).collect()).unwrap();
        let bits = |c: Circle| {
            [
                c.center.0.to_bits(),
                c.center.1.to_bits(),
                c.radius.to_bits(),
            ]
        };
        let mut poles = vec![shape.poi];
        let mut tree = PoleTree::default();
        for _ in 1..64 {
            let expected = search_pole(&shape, &poles, POI_TREE_DEPTHS[0]);
            let cached = tree.next(&shape, &poles);
            assert_eq!(cached.map(bits), expected.map(bits));
            let Some(pole) = cached else { break };
            poles.push(pole);
        }
        assert!(!tree.full);
    }
}
