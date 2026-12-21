use itertools::Itertools;
use log::{debug, error, info, warn};
use ordered_float::OrderedFloat;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

use crate::geometry::geo_traits::{CollidesWith, DistanceTo};
use crate::geometry::primitives::Edge;
use crate::geometry::primitives::Point;
use crate::geometry::primitives::Rect;
use crate::geometry::primitives::SPolygon;
use crate::geometry::short_edges::has_short_edges;

use anyhow::{Result, bail};
use crate::io::ext_repr::ExtSPolygon;
use crate::io::import;

/// Whether to strictly inflate or deflate when making any modifications to shape.
/// Depends on the [`scope`](crate::collision_detection::hazards::HazardEntity::scope) of the [`HazardEntity`](crate::collision_detection::hazards::HazardEntity) that the shape represents.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ShapeModifyMode {
    /// Modify the shape to be strictly larger than the original (superset).
    Inflate,
    /// Modify the shape to be strictly smaller than the original (subset).
    Deflate,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
/// Shape modification settings. Supplied distances and ratios must be finite and nonnegative.
pub struct ShapeModifyConfig {
    /// Maximum deviation of the simplified polygon with respect to the original polygon area as a ratio.
    /// If undefined, no simplification is performed.
    /// See [`simplify_shape`]
    pub simplify_tolerance: Option<f32>,
    /// Offset by which to inflate or deflate the polygon.
    /// If undefined, no offset is applied.
    /// See [`offset_shape`]
    pub offset: Option<f32>,
    /// Definition for narrow concavities that can be closed by a straight edge.
    /// Defined as a tuple of (`max_distance_ratio`, `max_area_ratio`) where:
    /// - `max_distance_ratio`: maximum distance between two vertices of a polygon to consider it a narrow concavity, defined as a fraction of the item's diameter.
    /// - `max_area_ratio`: maximum area of the sub-shape formed by the vertices between the two vertices, defined as a fraction of the item's area.
    ///
    /// If undefined, no narrow concavities will be closed.
    /// See [`close_narrow_concavities`]
    pub narrow_concavity_cutoff: Option<(f32, f32)>,
}

/// Simplifies a [`SPolygon`] by reducing the number of edges.
///
/// The simplified shape will either be a subset or a superset of the original shape, depending on the [`ShapeModifyMode`].
/// Its bounding box never exceeds that of the original shape.
/// The procedure sequentially eliminates edges until either the change in area (ratio)
/// exceeds `max_area_delta` or the number of edges < 4.
pub fn simplify_shape(
    shape: &SPolygon,
    mode: ShapeModifyMode,
    max_area_change_ratio: f32,
) -> Result<SPolygon> {
    let original_area = shape.area;

    let mut ref_points = shape.vertices.clone();

    for _ in 0..shape.n_vertices() {
        let n_points = ref_points.len().cast_signed();
        if n_points < 4 {
            //can't simplify further
            break;
        }

        let mut corners = (0..n_points)
            .map(|i| {
                let i_prev = (i - 1).rem_euclid(n_points);
                let i_next = (i + 1).rem_euclid(n_points);
                Corner(
                    i_prev.cast_unsigned(),
                    i.cast_unsigned(),
                    i_next.cast_unsigned(),
                )
            })
            .collect_vec();

        if mode == ShapeModifyMode::Deflate {
            //default mode is to inflate, so we need to reverse the order of the corners and flip the corners for deflate mode
            //reverse the order of the corners
            corners.reverse();
            //reverse each corner
            corners.iter_mut().for_each(Corner::flip);
        }

        let mut candidates = vec![];

        let mut prev_corner = corners.last().expect("corners is empty");
        let mut prev_corner_type = CornerType::from(prev_corner.to_points(&ref_points));

        //Go over all corners and generate candidates
        for corner in &corners {
            let corner_type = CornerType::from(corner.to_points(&ref_points));

            //Generate a removal candidate (or not)
            match (&corner_type, &prev_corner_type) {
                (CornerType::Concave, _) => candidates.push(Candidate::Concave(*corner)),
                (CornerType::Collinear, _) => candidates.push(Candidate::Collinear(*corner)),
                (CornerType::Convex, CornerType::Convex) => {
                    candidates.push(Candidate::ConvexConvex(*prev_corner, *corner));
                }
                (_, _) => {}
            }
            (prev_corner, prev_corner_type) = (corner, corner_type);
        }

        //search the candidate with the smallest change in area that is valid
        //and does not leave edges that SPolygon::new would remove.
        //The minimum edge length depends on the diameter of the result, which a replacing vertex can grow.
        let best_candidate = candidates
            .iter()
            .sorted_by_cached_key(|c| {
                OrderedFloat(calculate_area_delta(&ref_points, c).unwrap_or(f32::INFINITY))
            })
            .filter(|c| candidate_is_valid(&ref_points, c, &shape.bbox))
            .map(|c| (c, execute_candidate(&ref_points, c)))
            .find(|(_, new_shape)| !has_short_edges(new_shape, &shape.bbox));

        //if it is within the area change constraints, execute the candidate
        if let Some((best_candidate, new_shape)) = best_candidate {
            let new_shape_area = SPolygon::calculate_area(&new_shape);
            let area_delta = (new_shape_area - original_area).abs() / original_area;
            if area_delta <= max_area_change_ratio {
                debug!(
                    "[PS] executed {:?} simplification causing {:.2}% area change",
                    best_candidate,
                    area_delta * 100.0
                );
                ref_points = new_shape;
            } else {
                break; //area change too significant
            }
        } else {
            break; //no candidate found
        }
    }

    //Convert it back to a simple polygon
    let simpl_shape = SPolygon::new(ref_points)?;

    if simpl_shape.n_vertices() < shape.n_vertices() {
        info!(
            "[PS] simplified from {} to {} edges with {:.3}% area difference",
            shape.n_vertices(),
            simpl_shape.n_vertices(),
            (simpl_shape.area - shape.area) / shape.area * 100.0
        );
    } else {
        info!("[PS] no simplification possible within area change constraints");
    }

    Ok(simpl_shape)
}

fn calculate_area_delta(shape: &[Point], candidate: &Candidate) -> Result<f32, InvalidCandidate> {
    //calculate the difference in area of the shape if the candidate were to be executed
    let area = match candidate {
        Candidate::Collinear(_) => 0.0,
        Candidate::Concave(c) => {
            //Triangle formed by i_prev, i and i_next will correspond to the change area
            let Point(x0, y0) = shape[c.0];
            let Point(x1, y1) = shape[c.1];
            let Point(x2, y2) = shape[c.2];

            let area = (x0 * y1 + x1 * y2 + x2 * y0 - x0 * y2 - x1 * y0 - x2 * y1) / 2.0;

            area.abs()
        }
        Candidate::ConvexConvex(c1, c2) => {
            let replacing_vertex = replacing_vertex_convex_convex_candidate(shape, (*c1, *c2))?;

            //the triangle formed by corner c1, c2, and replacing vertex will correspond to the change in area
            let Point(x0, y0) = shape[c1.1];
            let Point(x1, y1) = replacing_vertex;
            let Point(x2, y2) = shape[c2.1];

            let area = (x0 * y1 + x1 * y2 + x2 * y0 - x0 * y2 - x1 * y0 - x2 * y1) / 2.0;

            area.abs()
        }
    };
    Ok(area)
}

fn candidate_is_valid(shape: &[Point], candidate: &Candidate, bbox: &Rect) -> bool {
    //ensure the removal/replacement does not create any self intersections, degenerate edges or grow the bounding box
    match candidate {
        Candidate::Collinear(_) => true,
        Candidate::Concave(c) => {
            let Ok(new_edge) = Edge::try_new(shape[c.0], shape[c.2]) else {
                return false;
            };
            let affected_points = [shape[c.0], shape[c.1], shape[c.2]];

            //check for self-intersections
            edge_iter(shape)
                .filter(|l| !affected_points.contains(&l.start))
                .filter(|l| !affected_points.contains(&l.end))
                .all(|l| !l.collides_with(&new_edge))
        }
        Candidate::ConvexConvex(c1, c2) => {
            match replacing_vertex_convex_convex_candidate(shape, (*c1, *c2)) {
                Err(_) => false,
                //a replacing vertex outside the bounding box would make the shape larger in some dimension,
                //which can prevent an item from fitting in a container it fits in originally
                Ok(new_vertex) if !bbox.collides_with(&new_vertex) => false,
                Ok(new_vertex) => {
                    let (Ok(new_edge_1), Ok(new_edge_2)) = (
                        Edge::try_new(shape[c1.0], new_vertex),
                        Edge::try_new(new_vertex, shape[c2.2]),
                    ) else {
                        return false;
                    };

                    let affected_points = [shape[c1.1], shape[c1.0], shape[c2.1], shape[c2.2]];

                    //check for self-intersections
                    edge_iter(shape)
                        .filter(|l| !affected_points.contains(&l.start))
                        .filter(|l| !affected_points.contains(&l.end))
                        .all(|l| !l.collides_with(&new_edge_1) && !l.collides_with(&new_edge_2))
                }
            }
        }
    }
}

//only used on points without short edges (see `simplify_shape`), so every edge is valid
fn edge_iter(points: &[Point]) -> impl Iterator<Item = Edge> + '_ {
    let n_points = points.len();
    (0..n_points).map(move |i| {
        let j = (i + 1) % n_points;
        Edge::try_new(points[i], points[j]).unwrap()
    })
}

fn execute_candidate(shape: &[Point], candidate: &Candidate) -> Vec<Point> {
    let mut points = shape.iter().copied().collect_vec();
    match candidate {
        Candidate::Collinear(c) | Candidate::Concave(c) => {
            points.remove(c.1);
        }
        Candidate::ConvexConvex(c1, c2) => {
            let replacing_vertex = replacing_vertex_convex_convex_candidate(shape, (*c1, *c2))
                .expect("invalid candidate cannot be executed");
            points.remove(c1.1);
            let other_index = if c1.1 < c2.1 { c2.1 - 1 } else { c2.1 };
            points.remove(other_index);
            points.insert(other_index, replacing_vertex);
        }
    }
    points
}

fn replacing_vertex_convex_convex_candidate(
    shape: &[Point],
    (c1, c2): (Corner, Corner),
) -> Result<Point, InvalidCandidate> {
    assert_eq!(c1.2, c2.1, "non-consecutive corners {c1:?},{c2:?}");
    assert_eq!(c1.1, c2.0, "non-consecutive corners {c1:?},{c2:?}");

    let edge_prev = Edge::try_new(shape[c1.0], shape[c1.1]).unwrap();
    let edge_next = Edge::try_new(shape[c2.2], shape[c2.1]).unwrap();

    calculate_intersection_in_front(&edge_prev, &edge_next).ok_or(InvalidCandidate)
}

fn calculate_intersection_in_front(l1: &Edge, l2: &Edge) -> Option<Point> {
    //Calculates the intersection point between l1 and l2 if both were extended in front to infinity.

    //https://en.wikipedia.org/wiki/Line%E2%80%93line_intersection#Given_two_points_on_each_line_segment
    //vector 1 = [(x1,y1),(x2,y2)[ and vector 2 = [(x3,y3),(x4,y4)[
    let Point(x1, y1) = l1.start;
    let Point(x2, y2) = l1.end;
    let Point(x3, y3) = l2.start;
    let Point(x4, y4) = l2.end;

    //used formula is slightly different to the one on wikipedia. The orientation of the line segments are flipped
    //We consider an intersection if t == ]0,1] && u == ]0,1]

    let t_nom = (x2 - x4) * (y4 - y3) - (y2 - y4) * (x4 - x3);
    let t_denom = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);

    let u_nom = (x2 - x4) * (y2 - y1) - (y2 - y4) * (x2 - x1);
    let u_denom = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);

    let t = if t_denom == 0.0 { 0.0 } else { t_nom / t_denom };

    let u = if u_denom == 0.0 { 0.0 } else { u_nom / u_denom };

    if t < 0.0 && u < 0.0 {
        //intersection is in front both vectors
        Some(Point(x2 + t * (x1 - x2), y2 + t * (y1 - y2)))
    } else {
        //no intersection (parallel or not in front)
        None
    }
}

#[derive(Debug, Clone)]
struct InvalidCandidate;

#[derive(Clone, Debug, PartialEq)]
enum Candidate {
    Concave(Corner),
    ConvexConvex(Corner, Corner),
    Collinear(Corner),
}

#[derive(Clone, Copy, Debug, PartialEq)]
///Corner is defined as the left hand side of points 0-1-2
struct Corner(pub usize, pub usize, pub usize);

impl Corner {
    pub fn flip(&mut self) {
        std::mem::swap(&mut self.0, &mut self.2);
    }

    pub fn to_points(self, points: &[Point]) -> [Point; 3] {
        [points[self.0], points[self.1], points[self.2]]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum CornerType {
    Concave,
    Convex,
    Collinear,
}

impl CornerType {
    pub fn from([p1, p2, p3]: [Point; 3]) -> Self {
        //returns the corner type on the left-hand side p1->p2->p3
        //From: https://algorithmtutor.com/Computational-Geometry/Determining-if-two-consecutive-segments-turn-left-or-right/

        let p1p2 = (p2.0 - p1.0, p2.1 - p1.1);
        let p1p3 = (p3.0 - p1.0, p3.1 - p1.1);
        let cross_prod = p1p2.0 * p1p3.1 - p1p2.1 * p1p3.0;

        //a positive cross product indicates that p2p3 turns to the left with respect to p1p2
        match cross_prod.partial_cmp(&0.0).expect("cross product is NaN") {
            Ordering::Less => CornerType::Concave,
            Ordering::Equal => CornerType::Collinear,
            Ordering::Greater => CornerType::Convex,
        }
    }
}

/// Offsets a [`SPolygon`] by a certain `distance` either inwards or outwards depending on the [`ShapeModifyMode`].
/// NestorCut: geo-buffer, with a checked fallback for inflation.
pub fn offset_shape(sp: &SPolygon, mode: ShapeModifyMode, distance: f32) -> Result<SPolygon> {
    offset_shape_with(sp, mode, distance, &robust_inflate_ring)
}

/// Repli de gonflement injectable (les tests y mettent un repli qui échoue ou
/// qui compte ses appels ; le moteur n'utilise que `robust_inflate_ring`).
pub type InflateFallback<'a> = &'a dyn Fn(&[Point], f32) -> Result<Vec<(f32, f32)>>;

/// [`offset_shape`] avec le repli de gonflement passé en paramètre.
pub fn offset_shape_with(
    sp: &SPolygon,
    mode: ShapeModifyMode,
    distance: f32,
    fallback: InflateFallback,
) -> Result<SPolygon> {
    offset_shape_with_limits(sp, mode, distance, fallback, INFLATE_FALLBACK_MAX_WORK)
}

/// [`offset_shape_with`] avec la borne de travail du repli PROCHE en
/// paramètre (`INFLATE_FALLBACK_MAX_WORK` pour le moteur).
pub fn offset_shape_with_limits(
    sp: &SPolygon,
    mode: ShapeModifyMode,
    distance: f32,
    fallback: InflateFallback,
    max_work: f64,
) -> Result<SPolygon> {
    let offset = match mode {
        ShapeModifyMode::Deflate => -distance,
        ShapeModifyMode::Inflate => distance,
    };

    // Convert the SPolygon to a geo_types::Polygon
    let geo_poly = geo_types::Polygon::new(
        sp.vertices
            .iter()
            .map(|p| (p.0 as f64, p.1 as f64))
            .collect(),
        vec![],
    );

    // Create the offset polygon
    let geo_poly_offsets = geo_buffer::buffer_polygon_rounded(&geo_poly, offset as f64).0;

    let import_first = |poly: &geo_types::Polygon<f64>| {
        let ext_s_polygon = ExtSPolygon(
            poly.exterior()
                .points()
                .map(|p| (p.x() as f32, p.y() as f32))
                .collect_vec(),
        );
        import::import_simple_polygon(&ext_s_polygon)
    };

    // ÉROSION : comportement d'origine, inchangé (pas de repli, pas de contrôle).
    if mode == ShapeModifyMode::Deflate {
        let first = match geo_poly_offsets.len() {
            0 => bail!("Offset resulted in an empty polygon"),
            1 => &geo_poly_offsets[0],
            _ => {
                // If there are multiple polygons, we take the first one.
                // This can happen if the offset creates multiple disconnected parts.
                warn!("Offset resulted in multiple polygons, taking the first one.");
                &geo_poly_offsets[0]
            }
        };
        return import_first(first);
    }

    // GONFLEMENT. `kept` = ce que le code d'AVANT le contrôle rendait quand
    // il ne passait pas par le repli : le premier polygone de `geo_buffer`,
    // s'il s'importe ; sinon l'erreur d'avant. Si le repli échoue à son tour,
    // c'est EXACTEMENT cela qu'on rend (un job qui marchait ne devient jamais
    // une erreur à cause du contrôle) et la pièce est nommée : son espacement
    // n'est plus garanti.
    let n_polys = geo_poly_offsets.len();
    let kept: Result<SPolygon> = match geo_poly_offsets.first() {
        None => Err(anyhow::anyhow!("Offset resulted in an empty polygon")),
        Some(poly) => import_first(poly),
    };

    // Contrôle de l'anneau de `geo_buffer` (défaut C6) : un anneau SIMPLE peut
    // être faux (plus petit que la pièce, ou collé à elle). Le contrôle ne
    // fait que LIRE : un bon anneau repart tel quel, bit pour bit.
    // Deux niveaux : GROSSIER (repli + pièce nommée) et PROCHE (repli
    // silencieux tant qu'il réussit : l'anneau de repli est exact).
    // 0 ou plusieurs polygones = résultat faux (une pièce creuse ne se réduit
    // pas à sa première composante) : GROSSIER.
    let (why, close) = match (&kept, n_polys) {
        (Ok(shape), 1) => match inflate_verdict(sp, shape, distance) {
            // CHEMIN NORMAL, INCHANGÉ : rien ne bouge, pas un flottant de
            // plus (verrou de déterminisme).
            InflateVerdict::Good => return kept,
            InflateVerdict::Close(_) => ("geo_buffer ring closer than the spacing".to_owned(), true),
            InflateVerdict::Gross(why) => (format!("geo_buffer ring rejected: {why}"), false),
        },
        (Err(e), 1) => (e.to_string(), false),
        _ => (format!("geo_buffer returned {n_polys} polygons for an inflation"), false),
    };

    // REPLI (patch vendorisé §3, lot E0 de `docs/PLAN-ECLATEMENT-2026-09-12.md`).
    let run_fallback = || -> Result<SPolygon> {
        let ring = fallback(&sp.vertices, distance)
            .map_err(|e| anyhow::anyhow!("offset fallback failed: {e} (geo_buffer: {why})"))?;
        import::import_simple_polygon(&ExtSPolygon(ring)).map_err(|e| {
            anyhow::anyhow!("offset fallback produced no simple ring: {e} (geo_buffer: {why})")
        })
    };

    if close {
        let geo_ring = kept.expect("niveau PROCHE : l'anneau de geo_buffer existe");
        // Travail du repli trop grand (sommets minuscules devant d) : il peut
        // durer des minutes. On garde l'anneau de `geo_buffer`, qui tient la
        // pièce à plus de `d * GROSS_RATIO`, et on nomme la pièce.
        if inflate_fallback_work(&sp.vertices, distance, max_work) > max_work {
            note_fallback();
            return Ok(geo_ring);
        }
        // Le réimport peut retirer une arête courte et rogner la marge.
        // Seul le verdict sur la géométrie effectivement utilisée permet
        // de rendre le repli sans signaler la pièce.
        if let Ok(ring) = run_fallback() {
            if inflate_verdict(sp, &ring, distance) == InflateVerdict::Good {
                return Ok(ring);
            }
        }
        note_fallback();
        return Ok(geo_ring);
    }

    note_fallback();
    match run_fallback() {
        Ok(shape) => Ok(shape),
        Err(fallback_err) => match kept {
            Ok(shape) => {
                warn!("Inflation fallback failed, keeping the geo_buffer ring: {fallback_err}");
                Ok(shape)
            }
            // Aucun polygone : l'ancien code rendait cette erreur-là sans repli.
            Err(old) if n_polys == 0 => Err(old),
            Err(_) => Err(fallback_err),
        },
    }
}

/// Seuils du contrôle de gonflement, SEUL endroit. Distances de bord entre la
/// pièce et l'anneau de `geo_buffer`.
/// MESURÉ (`tests/inflate_invariant.rs`, `distribution_des_rapports`) : un bon
/// anneau de `geo_buffer` est à 0,9987 d (corde des arrondis) ; à d = 1 certains
/// anneaux uniques, importables et contenants tombent plus bas (0,36 d pour une
/// pièce de `b_demo` à encoche étroite), les anneaux faux à <= 0,014 d.
/// - GROSSIER : distance < d * INFLATE_GROSS_RATIO -> repli ET pièce nommée.
/// - PROCHE (si `INFLATE_HOLD_SPACING`) : distance < d * INFLATE_HELD_RATIO -
///   INFLATE_HELD_SLACK -> repli SANS nommer la pièce (anneau de repli exact).
pub const INFLATE_GROSS_RATIO: f64 = 0.1;
pub const INFLATE_HELD_RATIO: f64 = 0.99;
pub const INFLATE_HELD_SLACK: f64 = 0.001;
/// Allume le niveau PROCHE. `false` = comportement du commit 76d9ddf7 (T1).
pub const INFLATE_HOLD_SPACING: bool = true;

/// Verdict sur l'anneau gonflé de `geo_buffer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InflateVerdict {
    /// Sain : l'anneau repart tel quel.
    Good,
    /// Utilisable mais plus près que l'espacement tenu : repli silencieux.
    Close(&'static str),
    /// Faux : repli et pièce nommée.
    Gross(&'static str),
}

fn pts_f64(v: &[Point]) -> Vec<[f64; 2]> {
    v.iter().map(|p| [p.0 as f64, p.1 as f64]).collect()
}

/// Distance minimale EXACTE (mm) entre le bord de `part` et celui de `ring`,
/// sans sortie anticipée ; 0 si les bords se croisent. Pour les harnais de
/// mesure. Même arithmétique que `inflate_ring_defect` (même `seg_seg_dist2`).
pub fn inflate_min_boundary_distance(part: &SPolygon, ring: &SPolygon) -> f64 {
    let (a, b) = (pts_f64(&part.vertices), pts_f64(&ring.vertices));
    if a.len() < 2 || b.len() < 2 {
        return f64::INFINITY;
    }
    min_boundary_dist2_exact(&a, &b).sqrt()
}

/// Verdict à deux niveaux sur l'anneau gonflé `ring` (UNE passe de grille,
/// élaguée au plus grand des deux seuils, puis comparaison).
/// GROSSIER : aire sous celle de la pièce, anneau dégénéré, bords qui se
/// croisent ou se touchent (distance 0, quels que soient les seuils), bord à
/// moins de `d * GROSS_RATIO`, pièce hors de l'anneau. PROCHE : sinon, bord à
/// moins de `d * HELD_RATIO - HELD_SLACK` (si `INFLATE_HOLD_SPACING`).
///
/// Arithmétique : + - * / et comparaisons en f64, plus `sqrt` (taille de case
/// de la grille et mesure exacte, racine IEEE correctement arrondie) et
/// `powi(2)` ; aucune transcendante, aucun hasard : identique natif ≡ wasm.
/// Le verdict ne dépend pas de la taille de case : la grille ne fait qu'élaguer
/// (tout couple à distance <= rayon est visité) et la double boucle de repli
/// rend le même minimum.
pub fn inflate_verdict(part: &SPolygon, ring: &SPolygon, distance: f32) -> InflateVerdict {
    use InflateVerdict::*;
    if !(ring.area >= part.area) {
        return Gross("area below the part's");
    }
    let gross = (distance as f64 * INFLATE_GROSS_RATIO).max(0.0);
    let held = if INFLATE_HOLD_SPACING {
        (distance as f64 * INFLATE_HELD_RATIO - INFLATE_HELD_SLACK).max(0.0)
    } else {
        0.0
    };
    let (a, b) = (pts_f64(&part.vertices), pts_f64(&ring.vertices));
    if a.len() < 3 || b.len() < 3 {
        return Gross("degenerate ring");
    }
    let big = gross.max(held);
    let best = pass_min_dist2(&a, &b, big, gross * gross);
    // `best == 0` : croisement (ou contact) — grossier même à seuil nul.
    if best <= 0.0 || best < gross * gross {
        return Gross("boundary closer than the offset distance");
    }
    // Bords disjoints : un sommet de la pièce dedans (ou dehors) tranche.
    if !point_in_ring(a[0], &b) {
        return Gross("part not inside the ring");
    }
    if INFLATE_HOLD_SPACING && best < held * held {
        return Close("boundary closer than the held spacing");
    }
    Good
}

/// Enveloppe : `None` si l'anneau est sain, sinon la raison (grossier ou proche).
pub fn inflate_ring_defect(part: &SPolygon, ring: &SPolygon, distance: f32) -> Option<&'static str> {
    match inflate_verdict(part, ring, distance) {
        InflateVerdict::Good => None,
        InflateVerdict::Close(w) | InflateVerdict::Gross(w) => Some(w),
    }
}

/// Boîte (xmin, ymin, xmax, ymax) de l'arête p-q.
fn edge_box(p: [f64; 2], q: [f64; 2]) -> [f64; 4] {
    [p[0].min(q[0]), p[1].min(q[1]), p[0].max(q[0]), p[1].max(q[1])]
}

/// Double boucle simple de la passe de recherche : mêmes boîtes élaguées à
/// `radius`, même `seg_seg_dist2`, même sortie anticipée sous `stop_below`.
fn brute_pass_min_dist2(
    a: &[[f64; 2]],
    b: &[[f64; 2]],
    b_boxes: &[[f64; 4]],
    radius: f64,
    stop_below: f64,
) -> f64 {
    let m = b.len();
    let mut best = f64::INFINITY;
    for i in 0..a.len() {
        let (p, q) = (a[i], a[(i + 1) % a.len()]);
        let pb = edge_box(p, q);
        for (e, bb) in b_boxes.iter().enumerate() {
            if pb[0] - bb[2] > radius || bb[0] - pb[2] > radius
                || pb[1] - bb[3] > radius || bb[1] - pb[3] > radius
            {
                continue;
            }
            let d2 = seg_seg_dist2(p, q, b[e], b[(e + 1) % m]);
            if d2 < best {
                best = d2;
                if best < stop_below {
                    return best;
                }
            }
        }
    }
    best
}

/// La grille cède la place à la double boucle quand son coût (cases remplies
/// + cases parcourues) dépasse `max(GRID_MIN_COST, couples / GRID_MAX_FRACTION)`.
/// MESURÉ (`cout_du_controle`) : le coût de la grille vaut 0,05 % à 2,5 % des
/// couples sur les cercles et les couronnes de 500 à 20 000 sommets, 3,3 %
/// sur la spirale carrée de 4 002 sommets alignée sur les axes (4 ms), mais
/// 70 % une fois cette spirale tournée de 45 degrés (grille seule : 1 310 ms,
/// double boucle : 155 ms). Une case coûte à peu près un test de couple
/// (8 ns contre 10 ns mesurés) : 1/8 des couples laisse une marge x3 au plus
/// mauvais cas sain mesuré (3,3 %) et coupe bien avant que la grille ne
/// coûte autant que la double boucle. Le plancher évite de basculer sur les
/// petites pièces où tout est gratuit.
const GRID_MAX_FRACTION: u64 = 8;
const GRID_MIN_COST: u64 = 4096;

/// Passe de recherche : plus petit carré de distance parmi les couples
/// d'arêtes dont les boîtes sont à moins de `radius` l'une de l'autre (grille
/// sur les arêtes de `b`). S'arrête dès qu'un couple tombe sous `stop_below`.
/// La grille ne fait qu'élaguer : tout couple à distance <= `radius` est
/// visité, donc le minimum rendu est exact dès qu'il est <= radius².
fn pass_min_dist2(a: &[[f64; 2]], b: &[[f64; 2]], radius: f64, stop_below: f64) -> f64 {
    let m = b.len();
    let b_boxes: Vec<[f64; 4]> = (0..m).map(|j| edge_box(b[j], b[(j + 1) % m])).collect();
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for bb in &b_boxes {
        x0 = x0.min(bb[0]);
        y0 = y0.min(bb[1]);
        x1 = x1.max(bb[2]);
        y1 = y1.max(bb[3]);
    }
    let (w, h) = (x1 - x0, y1 - y0);
    let mut cs = radius.max((w * h / (4.0 * m as f64 + 16.0)).sqrt()).max(w.max(h) / 2048.0);
    if !(cs > 0.0) {
        cs = 1.0;
    }
    let nx = ((w / cs) as usize + 1).max(1);
    let ny = ((h / cs) as usize + 1).max(1);
    let cell = |v: f64, o: f64, n: usize| (((v - o) / cs).max(0.0) as usize).min(n - 1);
    let range = |bb: &[f64; 4], r: f64| {
        (
            cell(bb[0] - r, x0, nx),
            cell(bb[2] + r, x0, nx),
            cell(bb[1] - r, y0, ny),
            cell(bb[3] + r, y0, ny),
        )
    };
    // COÛT de la grille, compté AVANT de la construire : cases remplies par
    // les arêtes de `b` + cases parcourues par les requêtes de `a`. Une longue
    // arête DIAGONALE remplit toute sa boîte (grille inutile : spirale carrée
    // de 4 002 sommets tournée de 45 degrés, 1 310 ms contre 157 ms pour la
    // double boucle). Au-delà de `GRID_MAX_FRACTION` du nombre de couples,
    // double boucle simple : MÊME arithmétique, mêmes couples retenus (la
    // grille ne fait qu'élaguer), donc même minimum et même verdict.
    let cells_of = |(i0, i1, j0, j1): (usize, usize, usize, usize)| ((i1 - i0 + 1) * (j1 - j0 + 1)) as u64;
    let slop = radius * 1e-9 + 1e-12;
    let grid_cost: u64 = b_boxes.iter().map(|bb| cells_of(range(bb, 0.0))).sum::<u64>()
        + (0..a.len())
            .map(|i| cells_of(range(&edge_box(a[i], a[(i + 1) % a.len()]), radius + slop)))
            .sum::<u64>();
    let pairs = a.len() as u64 * m as u64;
    if grid_cost > GRID_MIN_COST.max(pairs / GRID_MAX_FRACTION) {
        return brute_pass_min_dist2(a, b, &b_boxes, radius, stop_below);
    }
    // Grille en CSR : `start[c]..start[c+1]` indexe `items`.
    let mut start = vec![0u32; nx * ny + 1];
    for bb in &b_boxes {
        let (i0, i1, j0, j1) = range(bb, 0.0);
        for j in j0..=j1 {
            for i in i0..=i1 {
                start[j * nx + i + 1] += 1;
            }
        }
    }
    for c in 0..nx * ny {
        start[c + 1] += start[c];
    }
    let mut fill = start.clone();
    let mut items = vec![0u32; start[nx * ny] as usize];
    for (e, bb) in b_boxes.iter().enumerate() {
        let (i0, i1, j0, j1) = range(bb, 0.0);
        for j in j0..=j1 {
            for i in i0..=i1 {
                let c = j * nx + i;
                items[fill[c] as usize] = e as u32;
                fill[c] += 1;
            }
        }
    }
    let mut stamp = vec![u32::MAX; m];
    let mut best = f64::INFINITY;
    for i in 0..a.len() {
        let (p, q) = (a[i], a[(i + 1) % a.len()]);
        let pb = edge_box(p, q);
        let (i0, i1, j0, j1) = range(&pb, radius + slop);
        for j in j0..=j1 {
            for ci in i0..=i1 {
                let c = j * nx + ci;
                for &e in &items[start[c] as usize..start[c + 1] as usize] {
                    let e = e as usize;
                    if stamp[e] == i as u32 {
                        continue;
                    }
                    stamp[e] = i as u32;
                    let bb = &b_boxes[e];
                    if pb[0] - bb[2] > radius || bb[0] - pb[2] > radius
                        || pb[1] - bb[3] > radius || bb[1] - pb[3] > radius
                    {
                        continue;
                    }
                    let d2 = seg_seg_dist2(p, q, b[e], b[(e + 1) % m]);
                    if d2 < best {
                        best = d2;
                        if best < stop_below {
                            return best;
                        }
                    }
                }
            }
        }
    }
    best
}

/// Minimum exact : rayon de recherche multiplié par 4 jusqu'à ce que le
/// minimum trouvé tienne dans le rayon.
fn min_boundary_dist2_exact(a: &[[f64; 2]], b: &[[f64; 2]]) -> f64 {
    let m = b.len();
    let per: f64 = (0..m)
        .map(|j| {
            let (p, q) = (b[j], b[(j + 1) % m]);
            ((q[0] - p[0]).powi(2) + (q[1] - p[1]).powi(2)).sqrt()
        })
        .sum::<f64>()
        / m as f64;
    let mut r = (2.0 * per).max(1e-6);
    loop {
        let best = pass_min_dist2(a, b, r, 0.0);
        if best <= r * r {
            return best;
        }
        r *= 4.0;
    }
}

fn orient2(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn pt_seg_dist2(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let l2 = dx * dx + dy * dy;
    let t = if l2 == 0.0 {
        0.0
    } else {
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0)
    };
    let (ex, ey) = (p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
    ex * ex + ey * ey
}

/// Distance AU CARRÉ entre deux segments, 0 s'ils se croisent.
fn seg_seg_dist2(p1: [f64; 2], p2: [f64; 2], q1: [f64; 2], q2: [f64; 2]) -> f64 {
    let (o1, o2) = (orient2(p1, p2, q1), orient2(p1, p2, q2));
    let (o3, o4) = (orient2(q1, q2, p1), orient2(q1, q2, p2));
    if ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0))
        && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
    {
        return 0.0;
    }
    pt_seg_dist2(p1, q1, q2)
        .min(pt_seg_dist2(p2, q1, q2))
        .min(pt_seg_dist2(q1, p1, p2))
        .min(pt_seg_dist2(q2, p1, p2))
}

fn point_in_ring(pt: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let mut j = ring.len() - 1;
    for i in 0..ring.len() {
        let (pi, pj) = (ring[i], ring[j]);
        if (pi[1] > pt[1]) != (pj[1] > pt[1])
            && pt[0] < (pj[0] - pi[0]) * (pt[1] - pi[1]) / (pj[1] - pi[1]) + pi[0]
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Travail estimé de `robust_inflate_ring` pour une pièce : `n + Σ k_i²`, où
/// `k_i` est le nombre d'AUTRES sommets à moins de `2 d` du sommet `i` (leurs
/// disques de rayon `d` et les rectangles de leurs arêtes se recouvrent : la
/// profondeur de recouvrement coûte plus que le nombre de couples, mesuré :
/// à nombre de couples égal, une clique de sommets est 15 fois plus lente
/// qu'un bord long). Une pièce à sommets minuscules devant `d` fait exploser
/// ce nombre (500 sommets sur un rayon de 0,5 mm à d = 5 : 255 s mesurés).
///
/// Le compte se fait sur une grille de pas `2 d`. Il rend `f64::INFINITY` dès
/// que le nombre de couples rend la somme supérieure à `cap` (Cauchy-Schwarz :
/// `Σ k_i² >= (2 P)² / n`), ce qui borne le coût du compte par `cap`.
/// Arithmétique : additions, produits, comparaisons f64 et une division par
/// `2 d` ; aucune transcendante, aucun hasard : même valeur natif ≡ wasm.
pub fn inflate_fallback_work(vertices: &[Point], distance: f32, cap: f64) -> f64 {
    use std::collections::HashMap;
    let n = vertices.len();
    if n < 3 || !(distance > 0.0) {
        return n as f64;
    }
    let reach = 2.0 * distance as f64;
    let reach2 = reach * reach;
    let cell_of = |p: Point| ((p.0 as f64 / reach).floor() as i64, (p.1 as f64 / reach).floor() as i64);
    let mut grid: HashMap<(i64, i64), Vec<u32>> = HashMap::new();
    for (i, p) in vertices.iter().enumerate() {
        grid.entry(cell_of(*p)).or_default().push(i as u32);
    }
    let mut k = vec![0u32; n];
    let mut pairs = 0.0f64;
    let mut visit = |a: u32, b: u32| -> f64 {
        let (p, q) = (vertices[a as usize], vertices[b as usize]);
        let (dx, dy) = ((p.0 - q.0) as f64, (p.1 - q.1) as f64);
        if dx * dx + dy * dy <= reach2 {
            k[a as usize] += 1;
            k[b as usize] += 1;
            1.0
        } else {
            0.0
        }
    };
    // Chaque couple de cellules voisines est visité une fois (moitié des 8
    // voisins) : le compte ne dépend pas de l'ordre de la table.
    for (&(cx, cy), cell) in &grid {
        for (i, &a) in cell.iter().enumerate() {
            for &b in &cell[i + 1..] {
                pairs += visit(a, b);
            }
        }
        for (ox, oy) in [(1i64, -1i64), (1, 0), (1, 1), (0, 1)] {
            if let Some(other) = grid.get(&(cx + ox, cy + oy)) {
                for &a in cell {
                    for &b in other {
                        pairs += visit(a, b);
                    }
                }
            }
        }
        if (2.0 * pairs) * (2.0 * pairs) / n as f64 > cap {
            return f64::INFINITY;
        }
    }
    n as f64 + k.iter().map(|&c| c as f64 * c as f64).sum::<f64>()
}

/// Au-delà de ce travail estimé, le niveau PROCHE garde l'anneau de
/// `geo_buffer` et nomme la pièce au lieu d'appeler le repli. Calibré sur
/// des mesures (voir `tests/inflate_corpus.rs`, `calibrage_du_repli`).
pub const INFLATE_FALLBACK_MAX_WORK: f64 = 3.0e7;

/// Items dont le gonflement a pris le REPLI (lot E2, patch vendorisé §4).
///
/// Pourquoi un état global : `offset_shape` est appelé au fond de
/// `Item::new`, qui ne rend rien d'autre que la forme. Sans ce canal, le
/// moteur ne peut pas dire QUELLE pièce a des traits plus fins que
/// l'espacement — et c'est exactement ce que l'utilisateur doit lire. Le
/// canal est écrit par `Importer::import_item` (l'endroit qui connaît l'id)
/// et vidé par l'appelant après l'import.
///
/// Déterminisme : l'import peut être parallèle (`maybe_par_iter`), donc
/// l'ORDRE d'arrivée n'est pas stable — `take_fallback_items` trie et
/// dédoublonne avant de rendre.
static FALLBACK_ITEMS: std::sync::Mutex<Vec<u64>> = std::sync::Mutex::new(Vec::new());

std::thread_local! {
    static CURRENT_ITEM: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
}

/// Déclare l'item en cours d'import (ou `None` à la sortie).
pub fn set_current_item(id: Option<u64>) {
    CURRENT_ITEM.with(|c| c.set(id));
}

/// Vide la liste des items dont le gonflement a pris le repli, triée et
/// dédoublonnée.
pub fn take_fallback_items() -> Vec<u64> {
    let mut guard = match FALLBACK_ITEMS.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let mut out = std::mem::take(&mut *guard);
    out.sort_unstable();
    out.dedup();
    out
}

fn note_fallback() {
    let id = CURRENT_ITEM.with(|c| c.get());
    if let Some(id) = id {
        if let Ok(mut guard) = FALLBACK_ITEMS.lock() {
            guard.push(id);
        }
    }
}

/// Nombre de côtés du polygone qui remplace le disque du gonflement.
/// Le polygone est CIRCONSCRIT (rayon `d / cos(π/K)`) : le résultat contient
/// donc la somme de Minkowski exacte — jamais moins d'espacement que promis,
/// au prix de +0,2 % d'aire à K = 32.
const INFLATE_DISK_SIDES: usize = 32;

/// Gonflement ROBUSTE d'un anneau, utilisé quand `geo_buffer` rend un contour
/// que `SPolygon::new` refuse.
///
/// Pourquoi ne pas réparer la sortie de `geo_buffer` : elle n'est pas
/// réparable. Mesuré sur une volute synthétique (deux brins séparés de
/// 0,3 mm) à un offset de 1 mm — `geo_buffer` rend un contour de 278 points
/// d'aire 47 mm² là où la pièce brute en fait 353 : l'information est déjà
/// perdue, aucune union ne la rend.
///
/// On recalcule donc le gonflement depuis l'anneau D'ORIGINE, comme une somme
/// de Minkowski explicite : réunion de la pièce, d'un rectangle par arête
/// (l'arête décalée de ±d) et d'un polygone à `INFLATE_DISK_SIDES` côtés par
/// sommet. L'union se fait en arithmétique ENTIÈRE (i_overlay, règle positive
/// sur des morceaux tous orientés en sens direct).
///
/// Trois propriétés, qui sont les raisons de cette forme :
/// - le résultat CONTIENT la pièce (elle est un des morceaux) : une aire
///   gonflée ne peut pas être plus petite que l'aire brute ;
/// - il contient le disque de rayon `d` autour de chaque point du bord
///   (polygones circonscrits) : la séparation `space` reste tenue ;
/// - il est reproductible natif ≡ wasm : les seules transcendantales sont
///   celles du crate `libm` (règle AGENTS #14b), et le booléen d'i_overlay
///   travaille en entier.
///
/// Publique pour les harnais de mesure (`tests/inflate_corpus.rs`) ; le moteur ne l'appelle que par `offset_shape`.
pub fn robust_inflate_ring(vertices: &[Point], distance: f32) -> Result<Vec<(f32, f32)>> {
    use i_overlay::core::fill_rule::FillRule;
    use i_overlay::float::simplify::SimplifyShape;

    let n = vertices.len();
    if n < 3 {
        bail!("inflate fallback: ring with {n} vertices");
    }
    let d = distance as f64;
    if !(d > 0.0) {
        bail!("inflate fallback: distance {distance}");
    }

    fn signed_area(ring: &[[f64; 2]]) -> f64 {
        let mut a = 0.0;
        for i in 0..ring.len() {
            let p = ring[i];
            let q = ring[(i + 1) % ring.len()];
            a += p[0] * q[1] - q[0] * p[1];
        }
        a / 2.0
    }

    // Tous les morceaux sont poussés en sens DIRECT : la règle « positive »
    // d'i_overlay en fait alors exactement l'union.
    let mut pieces: Vec<Vec<Vec<[f64; 2]>>> = Vec::with_capacity(2 * n + 1);
    let mut push_ccw = |ring: Vec<[f64; 2]>| {
        let mut ring = ring;
        if signed_area(&ring) < 0.0 {
            ring.reverse();
        }
        pieces.push(vec![ring]);
    };

    let pts: Vec<[f64; 2]> = vertices.iter().map(|p| [p.0 as f64, p.1 as f64]).collect();
    push_ccw(pts.clone());

    // Le disque, une fois pour toutes : polygone circonscrit de rayon
    // d / cos(π/K), sommets alignés sur les mêmes angles pour tous les points
    // (une seule table ⇒ pas de dérive d'un sommet à l'autre).
    let k = INFLATE_DISK_SIDES;
    let step = 2.0 * core::f64::consts::PI / k as f64;
    let r = d / libm::cos(core::f64::consts::PI / k as f64);
    let disk: Vec<[f64; 2]> = (0..k)
        .map(|i| {
            let a = step * i as f64;
            [r * libm::cos(a), r * libm::sin(a)]
        })
        .collect();

    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let len = (dx * dx + dy * dy).sqrt();
        if len > 0.0 {
            // Normale unitaire × d : `sqrt`, division et multiplication sont
            // exactes au bit près sur les deux cibles.
            let (nx, ny) = (-dy / len * d, dx / len * d);
            push_ccw(vec![
                [a[0] - nx, a[1] - ny],
                [b[0] - nx, b[1] - ny],
                [b[0] + nx, b[1] + ny],
                [a[0] + nx, a[1] + ny],
            ]);
        }
        push_ccw(disk.iter().map(|p| [a[0] + p[0], a[1] + p[1]]).collect());
    }

    let shapes = pieces.simplify_shape(FillRule::Positive);
    let best = shapes
        .iter()
        .filter_map(|shape| shape.first())
        .filter(|ring| ring.len() >= 3)
        .map(|ring| (signed_area(ring).abs(), ring))
        .filter(|(area, _)| *area > 0.0)
        // Ordre TOTAL (aire puis longueur) : le choix ne dépend jamais de
        // l'ordre dans lequel le booléen a sorti ses formes.
        .max_by(|a, b| {
            OrderedFloat(a.0)
                .cmp(&OrderedFloat(b.0))
                .then_with(|| a.1.len().cmp(&b.1.len()))
        });

    match best {
        // Les trous éventuels du résultat (une volute dont les brins se
        // rejoignent en enferme) sont laissés pleins : `SPolygon` n'a pas de
        // trous, et un anneau plein est un SUR-ensemble — jamais moins
        // d'espacement.
        Some((_, ring)) => Ok(ring.iter().map(|p| (p[0] as f32, p[1] as f32)).collect()),
        None => bail!("inflate fallback: union produced no ring"),
    }
}

#[allow(clippy::too_many_lines)]
/// Closes narrow concavities in a [`SPolygon`] by replacing them with a straight edge, eliminating the vertices in between.
#[must_use]
pub fn close_narrow_concavities(
    orig_shape: &SPolygon,
    mode: ShapeModifyMode,
    (cutoff_distance_ratio, cutoff_area_ratio): (f32, f32),
) -> Result<SPolygon> {
    let mut n_concav_closed = 0;
    let mut shape = orig_shape.clone();

    for _ in 0..shape.n_vertices() {
        let n_points = shape.n_vertices();

        let calc_vert_elim = |i, j| {
            if j > i {
                j - i - 1
            } else {
                n_points - i + j - 1
            }
        };

        let mut best_candidate = None;
        for i in 0..n_points {
            for j in 0..n_points {
                if i == j || (i + 1) % n_points == j || (j + 1) % n_points == i {
                    continue; //skip adjacent points
                }
                //Simulate the replacing edge
                let c_edge = Edge::try_new(shape.vertex(i), shape.vertex(j))
                    .expect("invalid edge in string candidate")
                    .scale(0.9999); //slightly shrink the edge to avoid self-intersections

                if c_edge.length() > cutoff_distance_ratio * shape.diameter {
                    //If the edge is too long, skip it
                    continue;
                }

                if c_edge.length() < SPolygon::MIN_EDGE_LENGTH_RATIO * shape.diameter {
                    //If the edge is too short, SPolygon::new would remove one of its vertices, skip it
                    continue;
                }

                if mode == ShapeModifyMode::Inflate
                    && (shape.collides_with(&c_edge.start) || shape.collides_with(&c_edge.end))
                {
                    //If we are only allowed to inflate the shape and any end point is inside the shape, skip it
                    continue;
                }

                if mode == ShapeModifyMode::Deflate
                    && !(shape.collides_with(&c_edge.start) && shape.collides_with(&c_edge.end))
                {
                    //If we are only allowed to deflate the shape and both end points are not inside the shape, skip it
                    continue;
                }

                if shape.edge_iter().any(|e| e.collides_with(&c_edge)) {
                    //If the edge collides with any edge of the shape, reject always
                    continue;
                }
                //the region cut off by the edge (from i to j, closed by the edge from j back to i)
                //should have a negative area (in inflation mode) or positive area (in deflation mode)
                let sub_shape_area = {
                    let sub_shape_points = if j > i {
                        shape.vertices[i..=j].to_vec()
                    } else {
                        [&shape.vertices[i..], &shape.vertices[..=j]].concat()
                    };
                    SPolygon::calculate_area(&sub_shape_points)
                };
                let wrong_side = match mode {
                    ShapeModifyMode::Inflate => sub_shape_area >= 0.0,
                    ShapeModifyMode::Deflate => sub_shape_area <= 0.0,
                };
                if wrong_side {
                    //if the region lies on the wrong side of the edge, skip it
                    continue;
                }
                if sub_shape_area.abs() > cutoff_area_ratio * shape.area {
                    //if the area is too large, skip it
                    continue;
                }

                //Valid candidate found...
                match best_candidate {
                    None => {
                        //first candidate found
                        best_candidate = Some((i, j));
                    }
                    Some((best_i, best_j)) => {
                        //check the number of points that would be removed
                        if calc_vert_elim(i, j) > calc_vert_elim(best_i, best_j) {
                            best_candidate = Some((i, j));
                        }
                    }
                }
            }
        }
        if let Some((i, j)) = best_candidate {
            let mut ref_points = shape.vertices.clone();
            let start = i.cast_signed() + 1;
            let end = j.cast_signed() - 1;
            debug!(
                "[PS] closing concavity between points (idx: {}, {:?}) and (idx: {}, {:?}) with edge length {:.3} ({} vertices eliminated)",
                i,
                shape.vertex(i),
                j,
                shape.vertex(j),
                Edge::try_new(shape.vertex(i), shape.vertex(j))
                    .expect("invalid edge in string candidate")
                    .length(),
                calc_vert_elim(i, j)
            );
            if start <= end {
                // if j does not wrap around the shape
                ref_points.drain(start.cast_unsigned()..=end.cast_unsigned());
            } else {
                // if j wraps around the shape
                if start.cast_unsigned() < n_points {
                    //remove from `start` to back
                    ref_points.drain(start.cast_unsigned()..);
                }
                if end >= 0 {
                    //remove from front to `end`
                    ref_points.drain(0..=end.cast_unsigned());
                }
            }
            shape = SPolygon::new(ref_points)?;
            n_concav_closed += 1;
        } else {
            //no more candidates found, break the loop
            break;
        }
    }

    if n_concav_closed > 0 {
        info!(
            "[PS] [EXPERIMENTAL] closed {} concavities closer than {:.3}% of diameter and less than {:.3}% of area, reducing vertices from {} to {}",
            n_concav_closed,
            cutoff_distance_ratio * 100.0,
            cutoff_area_ratio * 100.0,
            orig_shape.n_vertices(),
            shape.n_vertices()
        );
    }

    Ok(shape)
}

#[must_use]
pub fn shape_modification_valid(orig: &SPolygon, simpl: &SPolygon, mode: ShapeModifyMode) -> bool {
    //make sure each point of the original shape is either in the new shape or included (in case of inflation)/excluded (in case of deflation) in the new shape
    let on_edge = |p: &Point| {
        simpl
            .edge_iter()
            .any(|e| e.distance_to(p) < simpl.diameter * 1e-6)
    };

    for p in orig.vertices.iter().filter(|p| !simpl.vertices.contains(p)) {
        let vertex_on_edge = on_edge(p);
        let vertex_in_simpl = simpl.collides_with(p);

        let error = match mode {
            ShapeModifyMode::Inflate => !vertex_in_simpl && !vertex_on_edge,
            ShapeModifyMode::Deflate => vertex_in_simpl && !vertex_on_edge,
        };

        if error {
            error!(
                "[PS] point {:?} from original shape is incorrect in simplified shape (original vertices: {:?}, simplified vertices: {:?})",
                p,
                orig.vertices.iter().map(|p| (p.0, p.1)).collect_vec(),
                simpl.vertices.iter().map(|p| (p.0, p.1)).collect_vec()
            );
            return false; //point is not in the new shape and does not collide with it
        }
    }
    true
}
