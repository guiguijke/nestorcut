use jagua_rs::geometry::fail_fast::SPSurrogate;
use jagua_rs::geometry::geo_traits::DistanceTo;
use std::f32::consts::PI;

/// Calculates a proxy for the overlap area between two simple polygons (using poles).
/// Algorithm 3 from https://doi.org/10.48550/arXiv.2509.13329
#[inline(always)]
pub fn overlap_area_proxy(sp1: &SPSurrogate, sp2: &SPSurrogate, epsilon: f32) -> f32 {
    overlap_area_proxy_until(sp1, sp2, epsilon, |_| false).unwrap()
}

/// Every contribution is non-negative. A partial sum can therefore rule
/// out a placement, but a retained placement always evaluates every pair.
#[inline(always)]
pub(super) fn overlap_area_proxy_until(
    sp1: &SPSurrogate,
    sp2: &SPSurrogate,
    epsilon: f32,
    mut exceeds: impl FnMut(f32) -> bool,
) -> Option<f32> {
    let mut total_overlap = 0.0;
    for (i, p1) in sp1.poles.iter().enumerate() {
        for p2 in &sp2.poles {
            // Penetration depth between the two poles (circles)
            let pd = (p1.radius + p2.radius) - p1.center.distance_to(&p2.center);

            let pd_decay = match pd >= epsilon {
                true => pd,
                false => epsilon.powi(2) / (-pd + 2.0 * epsilon),
            };

            total_overlap += pd_decay * f32::min(p1.radius, p2.radius);
        }
        // The largest poles come first. Check after the first row and then
        // every four rows to amortize the cost of the weighted comparison.
        if i % 4 == 0 && exceeds(total_overlap * PI) {
            return None;
        }
    }
    total_overlap *= PI;
    debug_assert!(total_overlap.is_normal());

    Some(total_overlap)
}
