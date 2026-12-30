//! Affine de placement — sémantique `build_part` (main.py) validée
//! empiriquement (J-069) : `matrix = z_rotate(angle) * translate(x, y)` en
//! convention vecteur-LIGNE ezdxf = **rotate puis translate** :
//!   p' = R(θ)·p + (x, y)
//! puis scaling d'unité uniforme appliqué à tout le modelspace en fin :
//!   p'' = unit_scale · p'
//! Composition NON devinée : vérifiée contre ezdxf sur 90°/180°/37°.

use std::f64::consts::{FRAC_PI_2, PI, TAU};

pub type Pt = [f64; 2];

/// Placement d'une pièce (jumeau du Transform Python : item_id, file_slug,
/// handles, angle (radians), x, y, color).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Placement {
    pub item_id: String,
    pub file_slug: String,
    pub handles: Vec<String>,
    /// angle en radians (convention moteur, CCW).
    pub angle: f64,
    pub x: f64,
    pub y: f64,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Affine {
    pub cos: f64,
    pub sin: f64,
    pub tx: f64,
    pub ty: f64,
    pub scale: f64,
    pub angle: f64,
    offset_um: [Option<i64>; 2],
}

// Chaque opérande est borné à 2^51 µm : la somme entière tient dans 2^52
// et reste exacte en f64 avant division. Le candidat doit restituer tous
// les bits d'origine, y compris pour un point à un seul flottant de la grille.
fn exact_um(mm: f64) -> Option<i64> {
    let um = (mm * 1000.0).round() as i64;
    (um.unsigned_abs() <= 1 << 51 && (um as f64 / 1000.0).to_bits() == mm.to_bits()).then_some(um)
}

fn translate(mm: f64, offset: f64, offset_um: Option<i64>) -> f64 {
    if let Some(delta) = offset_um {
        if let Some(value) = exact_um(mm) {
            return (value + delta) as f64 / 1000.0;
        }
    }
    mm + offset
}

impl Affine {
    pub fn new(angle: f64, x: f64, y: f64, scale: f64) -> Affine {
        // sin(-π) résiduel suffit à faire passer un bord de 2 mm sous 2 mm.
        // Reste signé : normaliser un très petit angle négatif dans [0, 2π[
        // pourrait l'arrondir à un tour entier. Aucune tolérance angulaire.
        const THREE_QUARTERS: f64 = 3.0 * FRAC_PI_2;
        let turn = angle % TAU;
        let (cos, sin, quarter) = match turn.abs() {
            0.0 => (1.0, turn, true),
            FRAC_PI_2 => (0.0, turn.signum(), true),
            PI => (-1.0, 0.0, true),
            THREE_QUARTERS => (0.0, -turn.signum(), true),
            _ => (libm::cos(angle), libm::sin(angle), false),
        };
        let offset_um = if quarter && scale == 1.0 {
            [exact_um(x), exact_um(y)]
        } else {
            [None; 2]
        };
        Affine { cos, sin, tx: x, ty: y, scale, angle, offset_um }
    }

    /// La boîte se mesure avant conversion d'unité mais garde l'arithmétique
    /// de la pièce, notamment si l'export est en pouces.
    pub(crate) fn for_bounds(self) -> Self {
        Self { scale: 1.0, ..self }
    }

    /// p'' = scale · (R·p + t)
    pub fn apply(&self, p: Pt) -> Pt {
        let x = translate(self.cos * p[0] - self.sin * p[1], self.tx, self.offset_um[0]);
        let y = translate(self.sin * p[0] + self.cos * p[1], self.ty, self.offset_um[1]);
        [x * self.scale, y * self.scale]
    }

    /// Rotation appliquée à un angle (degrés CCW) — pour ARC.
    pub fn rotate_deg(&self, deg: f64) -> f64 {
        deg + self.angle * 180.0 / std::f64::consts::PI
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translation_only_changes_exact_micrometre_operands_in_range() {
        let quarter = -FRAC_PI_2;
        let tx = 574.007_f64;
        assert_eq!(Affine::new(quarter, 0., tx, 1.).apply([80., 0.])[1], 494.007);
        for offset in [tx.next_down(), tx.next_up(), 574.00701, 1.0e15] {
            assert_eq!(exact_um(offset), None);
            let m = Affine::new(quarter, 0., offset, 1.);
            assert_eq!(m.apply([80., 0.])[1].to_bits(), (offset - 80.).to_bits());
        }
        for input in [80.0_f64.next_down(), 80.0_f64.next_up(), 80.000001, 1.0e15] {
            assert_eq!(exact_um(input), None);
            let m = Affine::new(quarter, 0., tx, 1.);
            assert_eq!(m.apply([input, 0.])[1].to_bits(), (tx - input).to_bits());
        }
        for angle in [quarter.next_down(), quarter.next_up()] {
            let m = Affine::new(angle, 0., tx, 1.);
            assert_eq!(m.apply([80., 0.])[1].to_bits(), (libm::sin(angle) * 80. + tx).to_bits());
        }
    }

    #[test]
    fn exact_quarter_turns_and_their_neighbours() {
        let expected = [[3., 5.], [-5., 3.], [-3., -5.], [5., -3.]];
        for n in -8_i32..=8 {
            let angle = f64::from(n) * FRAC_PI_2;
            let m = Affine::new(angle, 0., 0., 1.);
            assert_eq!(m.apply([3., 5.]), expected[n.rem_euclid(4) as usize]);
            for near in [angle.next_down(), angle.next_up()] {
                let m = Affine::new(near, 0., 0., 1.);
                assert_eq!(m.cos.to_bits(), libm::cos(near).to_bits());
                assert_eq!(m.sin.to_bits(), libm::sin(near).to_bits());
            }
        }
    }

    #[test]
    fn rotate_then_translate_matches_ezdxf() {
        // Validé contre ezdxf : p(1,0) sous angle=90°, t=(10,20) => (10,21).
        let m = Affine::new(std::f64::consts::FRAC_PI_2, 10.0, 20.0, 1.0);
        let q = m.apply([1.0, 0.0]);
        assert!((q[0] - 10.0).abs() < 1e-9, "x={}", q[0]);
        assert!((q[1] - 21.0).abs() < 1e-9, "y={}", q[1]);
    }

    #[test]
    fn scale_applied_last() {
        let m = Affine::new(0.0, 10.0, 20.0, 0.5);
        let q = m.apply([2.0, 4.0]);
        assert!((q[0] - 6.0).abs() < 1e-9);
        assert!((q[1] - 12.0).abs() < 1e-9);
    }
}
