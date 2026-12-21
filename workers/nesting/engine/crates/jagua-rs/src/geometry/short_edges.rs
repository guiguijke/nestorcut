use std::fmt;

use itertools::Itertools;

use crate::geometry::geo_traits::DistanceTo;
use crate::geometry::primitives::{Point, Rect, SPolygon};

/// Removes every vertex that lies closer than [`SPolygon::MIN_EDGE_LENGTH_RATIO`] times the diameter
/// of `points` to the previous kept vertex, including across the edge that closes the polygon.
/// Comparing against the previous *kept* vertex thins out a dense run of short edges
/// (e.g. a finely sampled arc) instead of removing it entirely.
pub(crate) fn remove_short_edges(points: &mut Vec<Point>) -> ShortEdgeRemoval {
    let min_length = min_edge_length(points);
    let min_sq_length = min_length * min_length;

    let mut removed = vec![];
    let mut kept: Vec<(usize, Point)> = Vec::with_capacity(points.len());
    for (idx, &point) in points.iter().enumerate() {
        match kept.last() {
            Some(&(kept_idx, kept_point)) if kept_point.sq_distance_to(&point) < min_sq_length => {
                removed.push(RemovedVertex {
                    idx,
                    point,
                    kept_idx,
                    kept_point,
                    distance: kept_point.distance_to(&point),
                });
            }
            _ => kept.push((idx, point)),
        }
    }
    // the closing edge runs from the last kept vertex back to the first one
    while kept.len() > 1 && kept[kept.len() - 1].1.sq_distance_to(&kept[0].1) < min_sq_length {
        let (idx, point) = kept.pop().expect("kept is not empty");
        removed.push(RemovedVertex {
            idx,
            point,
            kept_idx: kept[0].0,
            kept_point: kept[0].1,
            distance: kept[0].1.distance_to(&point),
        });
    }
    removed.sort_by_key(|r| r.idx);

    *points = kept.into_iter().map(|(_, p)| p).collect();
    ShortEdgeRemoval {
        min_length,
        removed,
    }
}

/// Whether [`remove_short_edges`] would remove any vertex of `points`.
/// All vertices must be inside `bounds`, as guaranteed by candidate_is_valid.
pub(crate) fn has_short_edges(points: &[Point], bounds: &Rect) -> bool {
    // The box diagonal bounds every candidate diameter. Most candidates have
    // no edge near that threshold, so avoid rebuilding the convex hull and
    // comparing every pair of its vertices after every simplification step.
    let shortest_sq = points
        .iter()
        .circular_tuple_windows()
        .map(|(a, b)| a.sq_distance_to(b))
        .fold(f32::INFINITY, f32::min);
    let upper = SPolygon::MIN_EDGE_LENGTH_RATIO * bounds.diameter();
    if shortest_sq >= upper * upper {
        return false;
    }
    // The diagonal is only a bound. Keep the exact, strict test whenever
    // the candidate might contain a short edge, including the closing edge.
    let min_length = min_edge_length(points);
    shortest_sq < min_length * min_length
}

#[test]
fn bounded_short_edge_test_agrees_with_vertex_removal() {
    // The candidate fits a loose box. An edge below the diagonal threshold
    // may still be long enough to keep. Include the last-to-first edge.
    let bounds = Rect::try_new(0.0, 0.0, 1000.0, 1000.0).unwrap();
    for (length, expected) in [(0.0001, true), (0.002, false), (1.0, false)] {
        let mut points = vec![
            Point(0.0, 0.0),
            Point(100.0, 0.0),
            Point(0.0, 100.0),
            Point(0.0, length),
        ];
        assert_eq!(has_short_edges(&points, &bounds), expected);
        assert_eq!(!remove_short_edges(&mut points).removed.is_empty(), expected);
    }
}

fn min_edge_length(points: &[Point]) -> f32 {
    SPolygon::MIN_EDGE_LENGTH_RATIO * SPolygon::calculate_diameter(points.to_vec())
}

/// Result of [`remove_short_edges`].
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ShortEdgeRemoval {
    /// Minimum edge length that was enforced
    pub min_length: f32,
    /// Removed vertices, in the order of the input points
    pub removed: Vec<RemovedVertex>,
}

impl ShortEdgeRemoval {
    /// Maximum number of removed vertices listed when displayed
    const MAX_LISTED: usize = 10;
}

/// A vertex removed by [`remove_short_edges`]. Indices refer to its input points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct RemovedVertex {
    pub idx: usize,
    pub point: Point,
    /// Index of the kept vertex it lay too close to
    pub kept_idx: usize,
    pub kept_point: Point,
    pub distance: f32,
}

impl fmt::Display for ShortEdgeRemoval {
    /// Describes the removed vertices, listing at most [`ShortEdgeRemoval::MAX_LISTED`] of them.
    /// Coordinates are written like in the JSON input (`[x, y]`), so they can be searched for.
    /// They match the input text whenever it is exactly representable as `f32`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let n = self.removed.len();
        write!(
            f,
            "removed {n} {} closer than {:?} ({:?} times the diameter) to the previous kept vertex: ",
            if n == 1 { "vertex" } else { "vertices" },
            self.min_length,
            SPolygon::MIN_EDGE_LENGTH_RATIO
        )?;
        for (i, r) in self.removed.iter().take(Self::MAX_LISTED).enumerate() {
            if i > 0 {
                write!(f, ", ")?;
            }
            write!(
                f,
                "vertex {} [{:?}, {:?}] is {:?} from vertex {} [{:?}, {:?}]",
                r.idx, r.point.0, r.point.1, r.distance, r.kept_idx, r.kept_point.0, r.kept_point.1
            )?;
        }
        if n > Self::MAX_LISTED {
            write!(f, " and {} more", n - Self::MAX_LISTED)?;
        }
        Ok(())
    }
}
