use jagua_rs::geometry::DTransformation;
use jagua_rs::io::import::Importer;
use nest_engine::adapter::{ExtSPInstance, import_sp};
use nest_engine::merge::merge_alternatives_json;
use serde_json::{Value, json};

fn item(id: u64, demand: u64, rotations: Value) -> Value {
    json!({"id":id, "demand":demand, "allowed_orientations":rotations,
        "shape":{"type":"simple_polygon","data":[[0,0],[10,0],[10,10],[0,10]]}})
}

fn instance(items: Value) -> ExtSPInstance {
    serde_json::from_value(json!({"name":"wire","strip_height":100, "items":items})).unwrap()
}

fn importer() -> Importer {
    Importer::new(
        sparrow::config::DEFAULT_SPARROW_CONFIG.cde_config,
        None,
        None,
    )
    .with_min_item_separation(2.0)
    .unwrap()
}

#[test]
fn import_orders_demand_by_id_and_preserves_wire_permissions() {
    let source = instance(json!([
        item(1, 2, json!([])),
        item(0, 1, Value::Null),
        item(2, 1, json!([90]))
    ]));
    let inst = import_sp(&importer(), &source).unwrap();
    let sorted = instance(json!([
        item(0, 1, Value::Null),
        item(1, 2, json!([])),
        item(2, 1, json!([90]))
    ]));
    let reference = import_sp(&importer(), &sorted).unwrap();
    for idx in 0..3 {
        assert_eq!(inst.item(idx).external_id(), idx as u64);
        assert_eq!(inst.item_qty(idx), reference.item_qty(idx));
        let orientations = inst.item(idx).allowed_orientations();
        for angle in [0_f32, 45., 90.] {
            let pose = DTransformation::new(angle.to_radians(), (0., 0.));
            assert_eq!(
                orientations.allows(&pose),
                idx == 0 || (idx == 1 && angle == 0.) || (idx == 2 && angle == 90.)
            );
            assert!(!orientations.allows(&pose.with_reflection(true)));
        }
    }
    assert_eq!(source.items[0].base.id, 1);
    assert_eq!(inst.base_strip.shape_modify_config.offset, Some(1.0));
}

#[test]
fn zero_demand_is_removed_before_checking_for_gaps() {
    let valid = instance(json!([item(1, 0, json!([])), item(0, 1, json!([]))]));
    assert_eq!(import_sp(&importer(), &valid).unwrap().total_item_qty(), 1);
    let invalid = instance(json!([
        item(0, 1, json!([])),
        item(1, 0, json!([])),
        item(2, 2, json!([]))
    ]));
    let err = import_sp(&importer(), &invalid).unwrap_err();
    assert_eq!(
        err.to_string(),
        "All items should have consecutive IDs starting from 0. IDs: [0, 2]"
    );
}

#[test]
fn merge_keeps_original_item_order_and_rejects_mirrored_poses() {
    let src = instance(json!([item(1, 1, json!([])), item(0, 1, json!([0, 90]))]));
    let mut request = json!({
    "problem":"spp", "instance":src, "engineConfig":{"min_item_separation":2.0},
    "runs":[{"seed":7,"used_height":14.0,"solution":{"strip_width":30.0,"density":0.066,
    "run_time_sec":0, "layout":{"container_id":0,"density":0.066,"placed_items":[
    {"item_id":0,"transformation":{"rotation":0,"translation":[2,2]}},
    {"item_id":1,"transformation":{"rotation":0,"translation":[16,2]}}
    ]}}}]});
    let result = merge_alternatives_json(&request).unwrap();
    let mut out = result["sol_instance"].clone();
    out.as_object_mut().unwrap().remove("solution");
    assert_eq!(
        serde_json::to_vec(&out).unwrap(),
        serde_json::to_vec(&request["instance"]).unwrap()
    );
    request["runs"][0]["solution"]["layout"]["placed_items"][0]["transformation"]["reflected"] =
        json!(true);
    assert!(
        merge_alternatives_json(&request)
            .unwrap_err()
            .to_string()
            .contains("reflected")
    );
}

fn bounded_config() -> String {
    json!({
        "time_budget_sec": 60, "prng_seed": 42, "n_alternatives": 1,
        "n_workers": 1, "separator_workers": 1, "biases": ["left"],
        "min_item_separation": 1.0, "finish_partial_sheet": false,
        "sa_max_iterations": 3, "explore_max_conseq_failed_attempts": 1,
        "compress_failure_decay": 0.5
    })
    .to_string()
}

fn stock(id: u64, width: u64, height: u64, cost: u64) -> Value {
    json!({"id": id, "stock": 1, "cost": cost,
        "shape": {"type": "simple_polygon", "data": [[0,0],[width,0],[width,height],[0,height]]}})
}

#[test]
fn bpp_order_does_not_change_poses_cost_or_densities_and_round_trips_in_source_order() {
    // Neither part can rotate. Each fits only the stock with the *other* ID.
    let wide = json!({"id": 0, "demand": 1, "allowed_orientations": [0],
        "shape": {"type": "simple_polygon", "data": [[0,0],[100,0],[100,20],[0,20]]}});
    let tall = json!({"id": 1, "demand": 1, "allowed_orientations": [0],
        "shape": {"type": "simple_polygon", "data": [[0,0],[25,0],[25,90],[0,90]]}});
    let vertical = stock(0, 60, 115, 3);
    let horizontal = stock(1, 120, 45, 5);
    let run = |items: Value, bins: Value| {
        let input = json!({"name": "order", "items": items, "bins": bins});
        let out = nest_engine::run_json("bpp", &input.to_string(), &bounded_config()).unwrap();
        for field in ["items", "bins"] {
            let ids = |v: &Value| {
                v[field]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row["id"].as_u64().unwrap())
                    .collect::<Vec<_>>()
            };
            assert_eq!(ids(&out.sol_instance), ids(&input), "{field}");
        }
        let alt = &out.alternatives[0];
        let solution = &out.sol_instance["solution"];
        assert_eq!(&alt["solution"], solution);
        assert_eq!(alt["cost_detail"]["unplaced"], 0);
        assert_eq!(alt["cost"], 8);
        assert_eq!(solution["cost"], alt["cost"]);
        assert_eq!(solution["density"], alt["density"]);
        let mut layouts = solution["layouts"].as_array().unwrap().clone();
        layouts.sort_by_key(|l| l["container_id"].as_u64().unwrap());
        assert_eq!(layouts.len(), 2);
        for (i, density) in [2250.0 / 6900.0, 2000.0 / 5400.0].into_iter().enumerate() {
            assert_eq!(layouts[i]["container_id"], i);
            let poses = layouts[i]["placed_items"].as_array().unwrap();
            assert_eq!(poses.len(), 1);
            assert_eq!(poses[0]["item_id"], 1 - i);
            assert!((layouts[i]["density"].as_f64().unwrap() - density).abs() < 1e-6);
        }
        assert!((solution["density"].as_f64().unwrap() - 4250.0 / 12300.0).abs() < 1e-6);
        // Layouts include the complete rigid poses. Exclude only the wall clock.
        (layouts, alt["cost_detail"].clone(), alt["density"].clone())
    };
    let reversed = run(json!([tall, wide]), json!([horizontal, vertical]));
    let sorted = run(json!([wide, tall]), json!([vertical, horizontal]));
    assert_eq!(reversed, sorted);
}

#[test]
fn run_json_rejects_item_holes_with_the_declared_item_id() {
    let holed = json!({"id": 1, "demand": 1, "allowed_orientations": [0],
    "shape": {"type": "polygon", "data": {
        "outer": [[0,0],[30,0],[30,30],[0,30]],
        "inner": [[[10,10],[10,20],[20,20],[20,10]]]
    }}});
    let items = json!([holed, item(0, 1, json!([0]))]);
    for (problem, input) in [
        (
            "spp",
            json!({"name":"holes","items":items,"strip_height":100}),
        ),
        (
            "bpp",
            json!({"name":"holes","items":items,"bins":[stock(0,100,100,1)]}),
        ),
    ] {
        let err = nest_engine::run_json(problem, &input.to_string(), &bounded_config())
            .err()
            .expect("an unopened item hole must be rejected");
        assert!(
            err.to_string().starts_with("item_geometry:1:"),
            "{problem}: {err:#}"
        );
        assert!(
            err.to_string().contains("unsupported holes"),
            "{problem}: {err:#}"
        );
    }
}
