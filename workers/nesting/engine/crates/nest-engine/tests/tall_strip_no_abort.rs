//! A mapped-back width may be too narrow to build a container at the
//! original strip height. Exercise the real abort-on-panic binary.
use serde_json::{Value, json};
use std::fs;
use std::process::Command;

#[test]
fn tall_strip_returns_a_solution_or_a_clean_refusal() {
    let dir = std::env::temp_dir().join(format!(
        "nest-tall-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&dir).unwrap();
    let instance = json!({
        "name":"tall", "strip_height":100000000.0,
        "items":[{"id":0,"demand":1,"allowed_orientations":[0.0],
                  "shape":{"type":"simple_polygon","data":[[0,0],[1,0],[1,1],[0,1]]}}]
    });
    let input = dir.join("instance.json");
    let config = dir.join("config.json");
    fs::write(&input, instance.to_string()).unwrap();
    for (mode, two_phase) in [
        ("left", true),
        ("bottom", false),
        ("balanced", true),
        ("legacy", true),
        ("left", false),
        ("balanced", false),
    ] {
        let mut cfg = json!({
            "prng_seed":7, "time_budget_sec":2, "n_alternatives":1,
            "n_workers":1, "separator_workers":1, "two_phase":two_phase,
            "max_strip_width":2.0, "min_item_separation":0,
            "explore_max_conseq_failed_attempts":1, "compress_failure_decay":0.3
        });
        if mode != "legacy" {
            cfg["biases"] = json!([mode]);
        }
        fs::write(&config, cfg.to_string()).unwrap();
        let out = dir.join(format!("{mode}-{two_phase}"));
        let result = Command::new(env!("CARGO_BIN_EXE_nest-engine"))
            .arg("-i")
            .arg(&input)
            .arg("-c")
            .arg(&config)
            .arg("-s")
            .arg(&out)
            .args(["-p", "spp"])
            .output()
            .unwrap();
        let error = String::from_utf8_lossy(&result.stderr);
        match result.status.code() {
            Some(0) => {
                let sol: Value =
                    serde_json::from_slice(&fs::read(out.join("sol_instance.json")).unwrap())
                        .unwrap();
                assert!(sol["solution"]["strip_width"].as_f64().unwrap() <= 2.0);
                assert_eq!(
                    sol["solution"]["layout"]["placed_items"]
                        .as_array()
                        .unwrap()
                        .len(),
                    1
                );
            }
            Some(1) => {
                let events = String::from_utf8_lossy(&result.stdout);
                assert!(error.starts_with("nest-engine failed:"), "{mode}: {error}");
                assert!(
                    events.lines().any(|line| {
                        let event: Value = serde_json::from_str(line).unwrap();
                        event["type"] == "error"
                            && (event["reason"] == "infeasible"
                                || event["kind"] == "item_unplaceable")
                    }),
                    "{mode}: {error}"
                );
            }
            other => panic!("unexpected exit for {mode}: {other:?} {error}"),
        }
    }
    fs::remove_dir_all(&dir).unwrap();
}
