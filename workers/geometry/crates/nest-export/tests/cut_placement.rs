use nest_export::{
    Placement, build_part_dxf,
    cut::{CutSource, prepare_source},
};
use nest_import::{
    budget::Limits,
    dxf::{Document, entities::Entity},
    import_canonical_limited,
};
use std::collections::HashMap;

fn source(entities: &[(&str, &str, &str)]) -> Vec<u8> {
    let mut dxf = String::from(
        "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n",
    );
    for (i, (kind, layer, fields)) in entities.iter().enumerate() {
        dxf += &format!("0\n{kind}\n5\n{:X}\n8\n{layer}\n62\n3\n{fields}\n", i + 100);
    }
    dxf += "0\nENDSEC\n0\nEOF\n";
    dxf.into_bytes()
}

fn saved(bytes: &[u8], tol: f64) -> CutSource {
    let import = import_canonical_limited(bytes, tol, &Limits::browser()).unwrap();
    serde_json::from_value(serde_json::json!({"parts": import.parts, "tol": tol})).unwrap()
}

fn pose(handles: Vec<String>, angle: f64) -> Placement {
    Placement {
        item_id: "part".into(),
        file_slug: "drawing".into(),
        handles,
        angle,
        x: 20.,
        y: 20.,
        color: None,
    }
}

fn placed_rectangle(angle: f64, x: f64, y: f64, unit: &str) -> Document {
    let bytes = source(&[(
        "LWPOLYLINE",
        "cut",
        "90\n4\n70\n1\n10\n0\n20\n0\n10\n80\n20\n0\n10\n80\n20\n40\n10\n0\n20\n40",
    )]);
    let spec = saved(&bytes, 0.1);
    let mut poses = [Placement { x, y, ..pose(spec.parts[0].handles.clone(), angle) }];
    let entities = prepare_source(&bytes, Some(spec), "drawing", &mut poses).unwrap();
    let prepared = HashMap::from([("drawing".into(), (entities, vec![]))]);
    let text = build_part_dxf(&prepared, &poses, true, 2., Some(605.), Some(985.), unit);
    Document::parse(text.as_bytes()).unwrap()
}

#[test]
fn half_turn_preserves_the_exact_two_mm_edge_in_the_dxf() {
    for angle in [-std::f64::consts::PI, std::f64::consts::PI] {
        let doc = placed_rectangle(angle, 82., 42., "mm");
        let Entity::LwPolyline(part) = &doc.entities[0] else {
            panic!("expected the original rectangle")
        };
        assert_eq!(part.points, [[82., 42.], [2., 42.], [2., 2.], [82., 2.]]);
    }
}

#[test]
fn quarter_turn_keeps_the_two_mm_gap_after_json_and_dxf_round_trip() {
    let [angle, x, y]: [f64; 3] =
        serde_json::from_str("[-1.5707963267948966,3.001,574.007]").unwrap();
    assert_eq!([angle, x, y], [-std::f64::consts::FRAC_PI_2, 3.001, 574.007]);
    let doc = placed_rectangle(angle, x, y, "mm");
    let Entity::LwPolyline(part) = &doc.entities[0] else { panic!("expected cut") };
    assert_eq!(part.points[1][1] - 492.007, 2.0);
    assert_eq!(part.points, [[3.001, 574.007], [3.001, 494.007], [43.001, 494.007], [43.001, 574.007]]);
}

#[test]
fn reverse_quarter_turn_does_not_move_the_three_mm_edge() {
    let x: f64 = serde_json::from_str("43.001").unwrap();
    assert_eq!(x, 43.001);
    let doc = placed_rectangle(std::f64::consts::FRAC_PI_2, x, 2., "mm");
    let Entity::LwPolyline(part) = &doc.entities[0] else { panic!("expected cut") };
    assert_eq!(part.points[2][0], 3.001);
}

#[test]
fn inch_cut_and_frame_keep_the_original_order_of_operations() {
    let doc = placed_rectangle(-std::f64::consts::FRAC_PI_2, 3.001, 574.007, "inch");
    let Entity::LwPolyline(part) = &doc.entities[0] else { panic!("expected cut") };
    let Entity::LwPolyline(frame) = doc.entities.last().unwrap() else { panic!("expected frame") };
    assert_eq!(frame.common.layer, "OUT_SHAPE");
    assert_eq!(part.points[1][1], (574.007 - 80.) * (1. / 25.4));
    assert_eq!(frame.points[0][1], (574.007 - 80. - 2.) * (1. / 25.4));
}

#[test]
fn ordinary_export_clips_source_before_each_placement_and_unit_conversion() {
    let bytes = source(&[
        ("LINE", "bottom", "10\n-100\n20\n0\n11\n100\n21\n0"),
        ("LINE", "cut", "10\n10\n20\n0\n11\n10\n21\n10"),
        ("LINE", "cut", "10\n10\n20\n10\n11\n0\n21\n10"),
        ("LINE", "cut", "10\n0\n20\n10\n11\n0\n21\n0"),
    ]);
    for legacy in [true, false] {
        let spec = saved(&bytes, 0.1);
        let h = spec.parts[0].handles.clone();
        let mut poses = [pose(h.clone(), 0.), pose(h, std::f64::consts::FRAC_PI_2)];
        let entities =
            prepare_source(&bytes, (!legacy).then_some(spec), "drawing", &mut poses).unwrap();
        assert_eq!(entities.len(), 4);
        let prepared = HashMap::from([("drawing".into(), (entities, vec![]))]);
        let text = build_part_dxf(&prepared, &poses, false, 0., Some(50.), Some(50.), "inch");
        let doc = Document::parse(text.as_bytes()).unwrap();
        let lines: Vec<_> = doc
            .entities
            .iter()
            .filter_map(|e| {
                if let Entity::Line(l) = e {
                    Some(l)
                } else {
                    None
                }
            })
            .collect();
        assert_eq!(lines.len(), 8);
        for line in &lines {
            assert!(
                ((line.end[0] - line.start[0]).hypot(line.end[1] - line.start[1]) * 25.4 - 10.)
                    .abs()
                    < 1e-8
            );
            assert_eq!(line.common.color, 3);
        }
        let bottom: Vec<_> = lines
            .into_iter()
            .filter(|l| l.common.layer == "bottom")
            .collect();
        for (i, p) in [[30., 20.], [20., 30.]].iter().enumerate() {
            assert!((bottom[i].end[0] * 25.4 - p[0]).abs() < 1e-9);
            assert!((bottom[i].end[1] * 25.4 - p[1]).abs() < 1e-9);
        }
    }
}

#[test]
fn a_block_keeps_the_whole_bulge_and_centre_marks_but_refuses_a_partial_piece() {
    let bytes = source(&[
        (
            "LWPOLYLINE",
            "round-edge",
            "90\n4\n70\n1\n10\n0\n20\n0\n42\n0.25\n10\n20\n20\n0\n10\n20\n20\n20\n10\n0\n20\n20",
        ),
        ("CIRCLE", "bore", "10\n10\n20\n10\n40\n3"),
        ("POINT", "centre", "10\n10\n20\n10"),
        ("LINE", "engraving", "10\n2\n20\n2\n11\n4\n21\n2"),
        ("CIRCLE", "disk", "10\n50\n20\n50\n40\n4"),
    ]);
    let spec = saved(&bytes, 0.01);
    assert_eq!(spec.parts.len(), 2);
    let mut h: Vec<_> = spec
        .parts
        .iter()
        .flat_map(|p| p.handles.iter().cloned())
        .collect();
    assert_eq!(h.len(), 5);
    let entities =
        prepare_source(&bytes, Some(spec), "drawing", &mut [pose(h.clone(), 0.)]).unwrap();
    assert!(
        entities
            .iter()
            .any(|e| matches!(e,Entity::LwPolyline(p) if p.bulges[0]==0.25))
    );
    assert!(
        entities
            .iter()
            .any(|e| matches!(e,Entity::Point(p) if p.common.layer=="centre"))
    );
    assert!(
        entities
            .iter()
            .any(|e| matches!(e,Entity::Line(l) if l.common.layer=="engraving"))
    );
    h.remove(0);
    assert!(prepare_source(&bytes, None, "drawing", &mut [pose(h, 0.)]).is_err());
}

#[test]
fn a_half_arc_cannot_be_exported_as_the_quarter_used_to_close_a_face() {
    let bytes = source(&[
        ("ARC", "arc", "10\n0\n20\n0\n40\n10\n50\n0\n51\n180"),
        ("LINE", "cut", "10\n10\n20\n0\n11\n0\n21\n0"),
        ("LINE", "cut", "10\n0\n20\n0\n11\n0\n21\n10"),
    ]);
    let spec = saved(&bytes, 0.01);
    let h = spec.parts[0].handles.clone();
    assert!(prepare_source(&bytes, Some(spec), "drawing", &mut [pose(h, 0.)]).is_err());
}

#[test]
fn validate_the_actual_bulge_of_an_interior_engraving() {
    for (bulge, safe) in [(0.25, true), (-0.25, true), (5., false), (-5., false)] {
        let mark = format!("90\n2\n70\n0\n10\n3\n20\n10\n42\n{bulge}\n10\n17\n20\n10");
        let bytes = source(&[
            (
                "LWPOLYLINE",
                "square",
                "90\n4\n70\n1\n10\n0\n20\n0\n10\n20\n20\n0\n10\n20\n20\n20\n10\n0\n20\n20",
            ),
            ("LWPOLYLINE", "mark", &mark),
        ]);
        let spec = saved(&bytes, 0.01);
        let h = spec.parts[0].handles.clone();
        assert_eq!(h.len(), 2);
        let result = prepare_source(&bytes, Some(spec), "drawing", &mut [pose(h, 0.)]);
        assert_eq!(result.is_ok(), safe, "bulge = {bulge}");
        if let Ok(entities) = result {
            assert!(entities.iter().any(|e| matches!(e,Entity::LwPolyline(p) if p.common.layer=="mark" && p.bulges[0]==bulge)));
        }
    }
}
