use crate::consts::OVERLAP_PROXY_EPSILON_DIAM_RATIO;
use crate::quantify::overlap_proxy::overlap_area_proxy;
use jagua_rs::geometry::geo_traits::DistanceTo;
use jagua_rs::geometry::primitives::{Rect, SPolygon};

pub mod overlap_proxy;
mod pair_matrix;
pub mod tracker;
#[cfg(feature = "simd")]
pub mod simd;

/// Quantifies a collision between two simple polygons.
/// Algorithm 4 from https://doi.org/10.48550/arXiv.2509.13329
#[inline(always)]
pub fn quantify_collision_poly_poly(s1: &SPolygon, s2: &SPolygon) -> f32 {
    let epsilon = f32::max(s1.diameter(), s2.diameter()) * OVERLAP_PROXY_EPSILON_DIAM_RATIO;

    let overlap_proxy = overlap_area_proxy(s1.surrogate(), s2.surrogate(), epsilon) + epsilon.powi(2);

    debug_assert!(overlap_proxy.is_normal());

    let penalty = calc_shape_penalty(s1, s2);

    overlap_proxy.sqrt() * penalty
}

/// Compare in the same units and f32 operation order as the full weighted
/// loss. Inverting the bound by division and squaring can reject a tie.
#[cfg(not(feature = "simd"))]
#[inline(always)]
pub(crate) fn bounded_pair_loss(
    s1: &SPolygon,
    s2: &SPolygon,
    weight: f32,
    max_loss: f32,
) -> Option<f32> {
    if max_loss == f32::INFINITY {
        let loss = quantify_collision_poly_poly(s1, s2) * weight;
        return (loss <= max_loss).then_some(loss);
    }

    let epsilon = f32::max(s1.diameter(), s2.diameter()) * OVERLAP_PROXY_EPSILON_DIAM_RATIO;
    let penalty = calc_shape_penalty(s1, s2);
    let weighted = |area: f32| (area + epsilon.powi(2)).sqrt() * penalty * weight;
    // The pair tracker only uses positive weights. The epsilon floor alone
    // suffices when a clear placement is already known.
    debug_assert!(weight > 0.0);
    if weighted(0.0) > max_loss {
        return None;
    }
    let area = overlap_proxy::overlap_area_proxy_until(
        s1.surrogate(),
        s2.surrogate(),
        epsilon,
        |partial| weighted(partial) > max_loss,
    )?;
    let loss = weighted(area);
    (loss <= max_loss).then_some(loss)
}

pub fn calc_shape_penalty(s1: &SPolygon, s2: &SPolygon) -> f32 {
    // The shape-based penalty between two shapes is defined as the geometric mean of the square roots of their convex hull areas.
    let p1 = f32::sqrt(s1.surrogate().convex_hull_area);
    let p2 = f32::sqrt(s2.surrogate().convex_hull_area);
    (p1 * p2).sqrt()
}

/// Quantifies a collision between a simple polygon and the exterior of the container.
#[inline(always)]
pub fn quantify_collision_poly_container(s: &SPolygon, c_bbox: Rect) -> f32 {
    let s_bbox = s.bbox();
    let overlap = match Rect::intersection(s_bbox, c_bbox) {
        Some(r) => {
            //intersection exist, calculate the area of the intersection (+ a small value to ensure it is never zero)
            (s_bbox.area() - r.area()) + 0.0001 * s_bbox.area()
        }
        None => {
            //no intersection, guide towards intersection with container
            s_bbox.area() + s_bbox.centroid().distance_to(&c_bbox.centroid())
        }
    };
    debug_assert!(overlap.is_normal());

    let penalty = calc_shape_penalty(s, s);

    2.0 * overlap.sqrt() * penalty
}

#[cfg(all(test, not(feature = "simd")))]
mod tests {
    use super::*;
    use crate::consts::GLS_WEIGHT_MAX;
    use jagua_rs::geometry::fail_fast::SPSurrogateConfig;
    use jagua_rs::geometry::primitives::Point;

    fn triangle(x: f32, limit: usize) -> SPolygon {
        let mut shape =
            SPolygon::new(vec![Point(x, 0.0), Point(x + 10.0, 0.0), Point(x, 7.0)]).unwrap();
        shape
            .generate_surrogate(SPSurrogateConfig {
                n_pole_limits: [(limit, 0.0); 3],
                ff_pole_area_ratio: 0.5,
            })
            .unwrap();
        shape
    }

    #[test]
    fn bounded_loss_preserves_ties_and_rejects_one_ulp_less() {
        let a = triangle(0.0, 64);
        for b in [triangle(0.0, 64), triangle(3.75, 8), triangle(9.99, 1)] {
            for (p, q) in [(&a, &b), (&b, &a)] {
                for weight in [1.0, 1.2, 19.625, GLS_WEIGHT_MAX] {
                    let loss = quantify_collision_poly_poly(p, q) * weight;
                    for bound in [0.0, loss.next_down(), loss, loss.next_up(), f32::INFINITY] {
                        assert_eq!(
                            bounded_pair_loss(p, q, weight, bound).map(f32::to_bits),
                            (loss <= bound).then_some(loss.to_bits()),
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn rejected_pair_stops_before_all_pole_pairs_are_visited() {
        let a = triangle(0.0, 64);
        let poles = a.surrogate();
        let eps = a.diameter() * OVERLAP_PROXY_EPSILON_DIAM_RATIO;
        let full = overlap_area_proxy(poles, poles, eps);
        let mut seen = Vec::new();
        let result = overlap_proxy::overlap_area_proxy_until(poles, poles, eps, |partial| {
            seen.push(partial);
            partial > 0.0
        });
        assert!(result.is_none());
        assert_eq!(seen.len(), 1);
        assert!(seen[0] < full);
    }
}
