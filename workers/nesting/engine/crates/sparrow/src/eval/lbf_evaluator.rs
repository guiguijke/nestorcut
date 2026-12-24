use crate::eval::sample_eval::{SampleEval, SampleEvaluator};
use jagua_rs::collision_detection::hazards::filter::NoFilter;
use jagua_rs::entities::Item;
use jagua_rs::entities::Layout;
use jagua_rs::geometry::geo_traits::{Transformable, TransformableFrom};
use jagua_rs::geometry::primitives::{Point, SPolygon};
use jagua_rs::geometry::{DTransformation, Transformation};

pub const X_MULTIPLIER: f32 = 10.0;
pub const Y_MULTIPLIER: f32 = 1.0;

fn loss(poi: Point, corner: Point) -> f32 {
    X_MULTIPLIER * (poi.0 + corner.0) + Y_MULTIPLIER * (poi.1 + corner.1)
}

// The uniform sampler uses at most 16 angles for continuous rotation.
// Bound storage even if the subsequent descent tries many more.
const MAX_CACHED_ANGLES: usize = 16;
struct Rotated {
    angle: f32,
    poi: Point,
    corner: Point,
}

impl Rotated {
    fn new(shape: &SPolygon, angle: f32) -> Self {
        let rotation = Transformation::from_rotation(angle);
        let mut poi = shape.poi().center;
        poi.transform(&rotation);
        // Use the actual extreme vertices. A degenerate bounding box may
        // have been widened by one ULP, which would not be a lower bound.
        let mut corner = Point(f32::MIN, f32::MIN);
        for mut p in shape.vertices().iter().copied() {
            p.transform(&rotation);
            corner.0 = corner.0.max(p.0);
            corner.1 = corner.1.max(p.1);
        }
        Self { angle, poi, corner }
    }

    fn translated_loss(&self, (x, y): (f32, f32)) -> f32 {
        // Point::transform adds the translation last. Addition is monotone,
        // so max(v + t) = max(v) + t. Keep the two additions separate.
        loss(
            Point(self.poi.0 + x, self.poi.1 + y),
            Point(self.corner.0 + x, self.corner.1 + y),
        )
    }
}

/// Simple evaluator for the Left-Bottom-Fill constructor.
/// Basically either returns [SampleEval::Invalid] in case of any collision or [SampleEval::Clear] with a loss value
/// that rewards placements that are closer to the left-bottom corner of the container.
pub struct LBFEvaluator<'a> {
    layout: &'a Layout,
    item: &'a Item,
    shape_buff: SPolygon,
    rotated: Vec<Rotated>,
    n_evals: usize
}

impl<'a> LBFEvaluator<'a> {
    pub fn new(layout: &'a Layout, item: &'a Item) -> Self {
        Self {
            layout,
            item,
            shape_buff: item.shape_cd().as_ref().clone(),
            rotated: Vec::new(),
            n_evals: 0
        }
    }

    fn cannot_improve(&mut self, dt: DTransformation, best: f32) -> bool {
        if dt.reflected {
            return false;
        }
        let angle = dt.rotation();
        let rotated = match self.rotated.iter().find(|r| r.angle == angle) {
            Some(r) => r,
            None if self.rotated.len() < MAX_CACHED_ANGLES => {
                self.rotated.push(Rotated::new(self.item.shape_cd(), angle));
                self.rotated.last().unwrap()
            }
            None => return false,
        };
        // Descent keeps ties. Preserve a margin wider than two successive
        // FPA comparisons (pair, then incumbent), as in the BPP evaluator.
        let tolerance = 32.0 * f32::EPSILON * best.abs().max(1.0);
        rotated.translated_loss(dt.translation()) > best + tolerance
    }
}

impl<'a> SampleEvaluator for LBFEvaluator<'a> {
    fn evaluate_sample(&mut self, dt: DTransformation, upper_bound: Option<SampleEval>) -> SampleEval {
        self.n_evals += 1;
        if let Some(SampleEval::Clear { loss: best }) = upper_bound
            && self.cannot_improve(dt, best)
        {
            return SampleEval::Invalid;
        }
        let cde = self.layout.cde();
        let transf = dt.into();
        match cde.detect_surrogate_collision(self.item.shape_cd().surrogate(), &transf, &NoFilter) {
            true => SampleEval::Invalid, // Surrogate collides with something
            false => {
                self.shape_buff.transform_from(self.item.shape_cd(), &transf);
                match cde.detect_poly_collision(&self.shape_buff, &NoFilter) {
                    true => SampleEval::Invalid, // Exact shape collides with something
                    false => {
                        // No collisions
                        let poi = self.shape_buff.poi().center;
                        let bbox_corner = self.shape_buff.bbox().corners()[0];
                        SampleEval::Clear { loss: loss(poi, bbox_corner) }
                    }
                }
            }
        }
    }

    fn n_evals(&self) -> usize {
        self.n_evals
    }
}
