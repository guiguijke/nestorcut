//! Verrous des correctifs de panique que les suites vertes laissaient retirer
//! (revue du lot A : mutation de chaque correctif, cinq survivants).
//!
//! Chaque test lance le moteur COMPLET sur l'entrée qui atteint le code retiré,
//! et exige le résultat de HEAD, pas seulement l'absence de panique : le nombre
//! de pièces posées pour une livraison, la largeur de bande en SPP, la cause pour
//! un refus.
//!
//! Jagua 2 ne construit plus de quadtree. Les deux petites tôles décalées
//! doivent désormais livrer leur pièce. Sur une bande très haute, la largeur
//! minimale du conteneur peut dépasser celle des pièces. On contrôle les deux.
//!
//! En release (`cargo test --release -p nest-engine`), `panic = "abort"` n'étant
//! pas appliqué aux tests : la panique est attrapée et rendue en échec nommé.

use nest_engine::progress::EventSink;
use nest_engine::run_json_with_sink;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

/// Issue d'un job : livré (pièces posées et largeur de bande du premier choix, si
/// SPP), refusé proprement (message), ou panique.
#[derive(Debug)]
enum Issue {
    Livre { posees: usize, largeur: Option<f64> },
    Refuse(String),
}

/// Pièces posées par une alternative : `layout` en SPP, `layouts` en BPP.
fn pieces_posees(alt: &serde_json::Value) -> usize {
    let dans = |layout: &serde_json::Value| layout["placed_items"].as_array().map_or(0, Vec::len);
    let solution = &alt["solution"];
    match solution["layouts"].as_array() {
        Some(layouts) => layouts.iter().map(dans).sum(),
        None => dans(&solution["layout"]),
    }
}

/// Exige une livraison de `attendu` pièces et rend la largeur de bande.
fn exige_livre(issue: Issue, attendu: usize) -> Option<f64> {
    match issue {
        Issue::Livre { posees, largeur } => {
            assert_eq!(posees, attendu, "pièces posées");
            largeur
        }
        Issue::Refuse(message) => panic!("livraison attendue, refus : {message}"),
        autre => panic!("attendu : livré, obtenu {autre:?}"),
    }
}

fn rect(w: f64, h: f64, x: f64, y: f64) -> serde_json::Value {
    serde_json::json!([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]])
}

fn item(id: u64, side: f64, demand: u64) -> serde_json::Value {
    serde_json::json!({
        "id": id, "demand": demand, "allowed_orientations": [0.0],
        "shape": {"type": "simple_polygon", "data": rect(side, side, 0.0, 0.0)}
    })
}

fn spp(h: f64, side: f64, demand: u64) -> String {
    serde_json::json!({"name": "verrou", "strip_height": h, "items": [item(0, side, demand)]})
        .to_string()
}

/// Tôle carrée `side` dont le coin est en (`off`, `off`), une pièce de `side / 4`.
fn bpp(side: f64, off: f64) -> String {
    serde_json::json!({
        "name": "verrou-bpp", "items": [item(0, side / 4.0, 1)],
        "bins": [{"id": 0, "stock": 1, "cost": 100, "zones": [],
                  "shape": {"type": "simple_polygon", "data": rect(side, side, off, off)}}]
    })
    .to_string()
}

fn config(sep: f64, bias: &str, two_phase: bool, max_w: Option<f64>) -> String {
    let mut c = serde_json::json!({
        "time_budget_sec": 3600, "prng_seed": 7, "n_alternatives": 1,
        "poly_simpl_tolerance": 0.001, "min_item_separation": sep,
        "narrow_concavity_cutoff": [0.01, 0.01], "live_events": false,
        "n_workers": 1, "separator_workers": 1,
        "explore_max_conseq_failed_attempts": 1, "compress_failure_decay": 0.3,
        "sa_max_iterations": 40, "biases": [bias], "two_phase": two_phase,
        "finish_partial_sheet": false
    });
    if let Some(m) = max_w {
        c["max_strip_width"] = serde_json::json!(m);
    }
    c.to_string()
}

fn run(problem: &str, inst: &str, cfg: &str) -> Issue {
    let silent: EventSink = Arc::new(|_: &str| {});
    let r = catch_unwind(AssertUnwindSafe(|| run_json_with_sink(problem, inst, cfg, silent)));
    match r {
        Err(p) => {
            let msg = p
                .downcast_ref::<String>()
                .cloned()
                .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                .unwrap_or_default();
            panic!("{problem} : le moteur a paniqué : {msg}");
        }
        Ok(Err(e)) => Issue::Refuse(format!("{e:#}")),
        Ok(Ok(out)) => {
            assert!(!out.alternatives.is_empty(), "livré sans aucune alternative");
            let alt = &out.alternatives[0];
            Issue::Livre {
                posees: pieces_posees(alt),
                largeur: alt.get("strip_width").and_then(|w| w.as_f64()),
            }
        }
    }
}

#[test]
fn bande_de_1e_5_balanced_une_phase_aboutit() {
    let issue = run(
        "spp",
        &spp(1e-5, 2e-6, 4),
        &config(0.0, "balanced", false, Some(1000.0)),
    );
    let w = exige_livre(issue, 4).expect("largeur de bande");
    assert!((w - 2.00003e-6).abs() < 1e-8, "largeur {w}");
}

#[test]
fn tole_bpp_de_5e_4_loin_de_l_origine_aboutit_sans_quadtree() {
    let sink: EventSink = Arc::new(|_| {});
    let out = run_json_with_sink("bpp", &bpp(5e-4, 1000.0), &config(0.0, "left", false, None), sink).unwrap();
    let alt = &out.alternatives[0];
    assert_eq!(pieces_posees(alt), 1);
    let pose = &alt["solution"]["layouts"][0]["placed_items"][0];
    assert_eq!(pose["item_id"], 0);
    assert_eq!(pose["transformation"]["rotation"].as_f64(), Some(0.0));
    for axis in 0..2 {
        let start = pose["transformation"]["translation"][axis].as_f64().unwrap();
        assert!(start >= 1000.0 && start + 0.000125 <= 1000.0005, "axis {axis}, origin {start}");
    }
}

#[test]
fn tole_bpp_de_0_002_loin_de_l_origine_aboutit() {
    let issue = run("bpp", &bpp(0.002, 1000.0), &config(0.0, "left", false, None));
    exige_livre(issue, 1);
}

fn check_tall_strip(height: f64, side: f64) {
    let sink: EventSink = Arc::new(|_| {});
    let out = run_json_with_sink(
        "spp", &spp(height, side, 2), &config(0.0, "left", false, Some(1000.0)), sink,
    ).unwrap();
    let alt = &out.alternatives[0];
    assert_eq!(pieces_posees(alt), 2);
    // Below 1e-5 of its diameter the container loses an edge. Demand
    // the smallest constructible strip AND check the occupied width.
    let width = alt["strip_width"].as_f64().unwrap();
    assert!((width / (height * 1e-5) - 1.0).abs() < 1e-4, "width {width}");
    let mut ys = Vec::new();
    for pose in alt["solution"]["layout"]["placed_items"].as_array().unwrap() {
        assert_eq!(pose["item_id"], 0);
        let t = &pose["transformation"];
        assert_eq!(t["rotation"].as_f64(), Some(0.0));
        let x = t["translation"][0].as_f64().unwrap();
        let y = t["translation"][1].as_f64().unwrap();
        assert!(x >= 0.0 && x + side <= side * 1.0001, "x={x}");
        assert!(y >= 0.0 && y + side <= height, "y={y}");
        ys.push(y);
    }
    assert!((ys[0] - ys[1]).abs() >= side as f32 as f64, "overlap {ys:?}");
}

#[test]
fn sans_espacement_h_2000_pieces_de_1e_3_est_livre() {
    check_tall_strip(2000.0, 1e-3);
}

#[test]
fn sans_espacement_h_6000_pieces_de_1e_5_est_livre() {
    check_tall_strip(6000.0, 1e-5);
}
