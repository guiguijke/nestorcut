use nest_engine::run_json_with_sink;
use serde_json::json;
use std::sync::Arc;

#[test]
fn tiny_single_item_delivers_in_all_directions() {
    let mut failures = Vec::new();
    for side in [4.0, 0.1, 0.01, 0.001] {
        let inst = json!({"name":"tiny","strip_height":2000.0,"items":[
            {"id":0,"demand":1,"allowed_orientations":[0.0],
             "shape":{"type":"simple_polygon","data":[[0,0],[side,0],[side,side],[0,side]]}}
        ]})
        .to_string();
        for bias in ["left", "bottom", "balanced"] {
            for two_phase in [false, true] {
                let cfg = json!({
                    "time_budget_sec":10, "prng_seed":7, "n_alternatives":1,
                    "n_workers":1, "separator_workers":1, "max_strip_width":1000,
                    "explore_max_conseq_failed_attempts":1, "compress_failure_decay":0.3,
                    "biases":[bias], "two_phase":two_phase, "gravity":true,
                    "column_fill":true, "min_item_separation":0.0
                })
                .to_string();
                let result = std::panic::catch_unwind(|| {
                    run_json_with_sink("spp", &inst, &cfg, Arc::new(|_| {}))
                });
                let out = match result.expect("no panic") {
                    Ok(out) => out,
                    Err(e) => {
                        failures.push(format!(
                            "side={side} bias={bias} two_phase={two_phase}: {e:#}"
                        ));
                        continue;
                    }
                };
                assert!(!out.alternatives.is_empty());
                assert_eq!(
                    out.sol_instance["solution"]["layout"]["placed_items"]
                        .as_array()
                        .unwrap()
                        .len(),
                    1
                );
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn post_pass_keeps_feasible_strip_when_tightening_fails() {
    use jagua_rs::geometry::DTransformation;
    use jagua_rs::io::import::Importer;
    use jagua_rs::probs::spp::entities::{SPPlacement, SPProblem};
    use nest_engine::adapter::{ExtSPInstance, import_sp};
    let wire: ExtSPInstance = serde_json::from_value(json!({
        "name":"narrow", "strip_height":2000.0, "items":[{
            "id":0,"demand":1,"allowed_orientations":[0.0],
            "shape":{"type":"simple_polygon","data":[[0,0],[0.001,0],[0.001,0.001],[0,0.001]]}
        }]
    }))
    .unwrap();
    let importer = Importer::new(
        sparrow::config::DEFAULT_SPARROW_CONFIG.cde_config,
        None,
        None,
    );
    let mut prob = SPProblem::new(import_sp(&importer, &wire).unwrap()).unwrap();
    prob.change_strip_width(10.0).unwrap();
    prob.place_item(SPPlacement {
        item_idx: 0,
        d_transf: DTransformation::new(0.0, (0.002, 1.0)),
    });
    assert!(prob.layout().is_collision_free());
    assert!(
        prob.fit_strip().is_err(),
        "fixture must exercise the failure"
    );
    nest_engine::gravity::gravity_compact(&mut prob);
    assert_eq!(prob.strip_width(), 10.0);
    assert!(prob.layout().is_collision_free());
    let saved = prob.save();
    assert_eq!(saved.layout_snapshot().placed_items().len(), 1);
}
