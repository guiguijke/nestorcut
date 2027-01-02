//! Check actual cut entities, not just the face reconstructed by polygonization.
use nest_import::{
    budget::Limits,
    canonical_dxf_scaled,
    dxf::{Document, canonical::emit_dxf, entities::Entity},
    extract::{ExtractionSource, PartSelection},
    import_dxf_limited,
};

fn poly(xs: &[i32], classic: bool) -> String {
    let mut s = if classic {
        "0\nPOLYLINE\n8\nBASE\n62\n3\n66\n1\n70\n0\n".to_owned()
    } else {
        format!("0\nLWPOLYLINE\n8\nBASE\n62\n3\n90\n{}\n70\n0\n", xs.len())
    };
    for x in xs {
        if classic {
            s.push_str("0\nVERTEX\n8\nBASE\n");
        }
        s += &format!("10\n{x}\n20\n0\n");
    }
    if classic {
        s.push_str("0\nSEQEND\n");
    }
    s
}

fn frames(bases: &str) -> Vec<u8> {
    frames_with_right_edge(bases, 0)
}

fn frames_with_right_edge(bases: &str, drop: i32) -> Vec<u8> {
    let mut dxf = String::from(
        "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n",
    );
    for x in [0, 60] {
        let y = if x == 0 { 0 } else { -drop.abs() };
        for [a, b, c, d] in [[x + 40, y, x + 40, 40], [x + 40, 40, x, 40], [x, 40, x, 0]] {
            dxf += &format!("0\nLINE\n8\nCUT\n10\n{a}\n20\n{b}\n11\n{c}\n21\n{d}\n");
        }
        if y != 0 && drop < 0 {
            dxf += &format!(
                "0\nLINE\n8\nCUT\n10\n100\n20\n{y}\n11\n60\n21\n{y}\n0\nLINE\n8\nCUT\n10\n60\n20\n{y}\n11\n60\n21\n0\n"
            );
        } else if y != 0 {
            dxf += &format!(
                "0\nLINE\n8\nCUT\n10\n100\n20\n{y}\n11\n80\n21\n{y}\n0\nLINE\n8\nCUT\n10\n80\n20\n{y}\n11\n80\n21\n0\n"
            );
        }
        dxf += &format!("0\nCIRCLE\n8\nHOLES\n10\n{}\n20\n20\n40\n5\n", x + 20);
    }
    dxf += bases;
    dxf += "0\nENDSEC\n0\nEOF\n";
    canonical_dxf_scaled(dxf.as_bytes(), 0.5).unwrap()
}

fn parts(bytes: &[u8]) -> Vec<PartSelection> {
    let imported = import_dxf_limited(bytes, 0.01, &Limits::browser()).unwrap();
    assert_eq!(imported.parts.len(), 2);
    imported
        .parts
        .into_iter()
        .map(|p| PartSelection {
            coordinates: p.coordinates,
            holes: p.holes,
            handles: p.handles,
        })
        .collect()
}

fn check_cut(input: &[u8]) {
    let src = ExtractionSource::new(input).unwrap();
    let export = ExtractionSource::with_limits(input, true, Limits::browser()).unwrap();
    let mut starts = Vec::new();
    for p in parts(input) {
        let (bytes, child) = src.extract(&p, 0.01).unwrap();
        assert_eq!(child.parts.len(), 1);
        assert_eq!(child.parts[0].holes.len(), 1);
        let doc = Document::parse(&bytes).unwrap();
        assert_eq!(doc.source_insunits, 4);
        let x = p.coordinates.iter().map(|v| v[0]).reduce(f64::min).unwrap();
        starts.push(x as i32);
        for entities in [doc.entities, export.cut_entities(&p, 0.01).unwrap()] {
            let mut bottom = Vec::new();
            let mut circles = 0;
            let mut length = 0.;
            for entity in entities {
                match entity {
                    Entity::Circle(c) => {
                        assert_eq!(c.common.layer, "HOLES");
                        assert_eq!(c.radius, 2.5);
                        assert_eq!(c.center, [x + 10., 10.]);
                        circles += 1;
                    }
                    Entity::Line(l) => {
                        length += (l.start[0] - l.end[0]).hypot(l.start[1] - l.end[1]);
                        if l.start[1] == 0. && l.end[1] == 0. {
                            assert_eq!(l.common.layer, "BASE");
                            assert_eq!(l.common.color, 3);
                            bottom.push([l.start[0].min(l.end[0]), l.start[0].max(l.end[0])]);
                        }
                    }
                    _ => panic!("unexpected source ink"),
                }
            }
            assert_eq!(length, 80.);
            assert_eq!(circles, 1);
            bottom.sort_by(|l, r| l[0].total_cmp(&r[0]));
            let mut start = x;
            for [lo, hi] in bottom {
                assert_eq!(lo, start);
                assert!(hi > lo);
                start = hi;
            }
            assert_eq!(start, x + 20.);
        }
    }
    starts.sort();
    assert_eq!(starts, [0, 30]);
}
#[test]
fn shared_open_base_clipped_and_recovered_without_bridge() {
    for classic in [false, true] {
        for xs in [
            &[-10, 110][..],
            &[0, 50, 100],
            &[110, 50, -10],
            &[-10, 20, 50, 80, 110],
        ] {
            check_cut(&frames(&poly(xs, classic)));
        }
    }
}
#[test]
fn overhang_beyond_vertex_does_not_remove_the_edge() {
    let separate = "0\nLINE\n8\nBASE\n62\n3\n10\n60\n20\n0\n11\n100\n21\n0\n";
    check_cut(&frames(&(poly(&[0, 40, 42], false) + separate)));
}
#[test]
fn duplicate_or_partially_overlapping_bases_are_not_unambiguous() {
    for xs in [&[0, 40][..], &[10, 30], &[60, 90], &[60, 100], &[110, -10]] {
        let bytes = frames(&(poly(&[-10, 110], false) + &poly(xs, false)));
        let src = ExtractionSource::new(&bytes).unwrap();
        let picks = parts(&bytes);
        assert!(
            picks.iter().any(|p| src.extract(p, 0.01).is_err()),
            "{xs:?}"
        );
        assert!(
            picks.iter().any(|p| src.cut_entities(p, 0.01).is_err()),
            "{xs:?}"
        );
    }
}

#[test]
fn never_turn_a_curve_return_stroke_closed_path_or_bend_into_a_cut_line() {
    let bytes = frames(&poly(&[-10, 50, 110], false));
    let selections = parts(&bytes);
    for case in ["bulge", "closed", "return", "bend"] {
        let mut doc = Document::parse(&bytes).unwrap();
        let Entity::LwPolyline(p) = doc.entities.last_mut().unwrap() else {
            panic!()
        };
        match case {
            "bulge" => p.bulges[0] = 0.1,
            "closed" => p.closed = true,
            "return" => p.points[1][0] = 60.,
            "bend" => p.points[1][1] = 0.00001,
            _ => unreachable!(),
        }
        let invalid = emit_dxf(&doc.entities, "AC1027");
        let src = ExtractionSource::new(&invalid).unwrap();
        for selected in &selections {
            assert!(src.extract(selected, 0.01).is_err(), "{case}");
            assert!(src.cut_entities(selected, 0.01).is_err(), "{case}");
        }
    }
}

#[test]
fn untrimmed_open_sources_keep_their_type_and_unrelated_engraving_cannot_be_cut() {
    let bases = poly(&[0, 40], false) + &poly(&[60, 100], false);
    let bytes = frames(&bases);
    let src = ExtractionSource::new(&bytes).unwrap();
    for pick in parts(&bytes) {
        let (child, _) = src.extract(&pick, 0.01).unwrap();
        assert_eq!(
            child,
            nest_import::canonical_dxf_subset(&bytes, &pick.handles).unwrap()
        );
        assert!(
            src.cut_entities(&pick, 0.01)
                .unwrap()
                .iter()
                .any(|e| matches!(e, Entity::LwPolyline(_)))
        );
    }
    let invalid = frames(
        &(bases + "0\nLWPOLYLINE\n8\nENGRAVE\n90\n2\n70\n0\n10\n-5\n20\n7\n10\n18\n20\n7\n"),
    );
    let doc = Document::parse(&invalid).unwrap();
    let mark = doc.entities.last().unwrap().handle().to_owned();
    let src = ExtractionSource::new(&invalid).unwrap();
    let mut pick = parts(&bytes)
        .into_iter()
        .find(|p| p.coordinates.iter().any(|q| q[0] == 0.))
        .unwrap();
    pick.handles.push(mark);
    assert!(src.extract(&pick, 0.01).is_err());
    assert!(src.cut_entities(&pick, 0.01).is_err());
}

#[test]
fn no_double_cut_even_for_an_already_matched_side_or_a_backtrack() {
    let bases = poly(&[0, 40], false) + &poly(&[60, 100], false);
    for (extra, expected) in [
        (bases.clone() + &poly(&[0, 40], false), false),
        (bases + &poly(&[30, 10], false), false),
        (
            poly(&[0, 40, 0, 40], false) + &poly(&[60, 100], false),
            false,
        ),
        (
            poly(&[-10, 110], false) + "0\nLINE\n8\nCUT\n10\n40\n20\n10\n11\n40\n21\n30\n",
            false,
        ),
        (
            poly(&[0, 20], false) + &poly(&[40, 20], false) + &poly(&[60, 100], false),
            true,
        ),
    ] {
        let bytes = frames(&extra);
        let src = ExtractionSource::new(&bytes).unwrap();
        let pick = parts(&bytes)
            .into_iter()
            .find(|p| p.coordinates.iter().any(|q| q[0] == 0.))
            .unwrap();
        assert_eq!(src.extract(&pick, 0.01).is_ok(), expected, "{extra}");
        assert_eq!(src.cut_entities(&pick, 0.01).is_ok(), expected, "{extra}");
    }
}

#[test]
fn do_not_lose_an_interior_mark_while_restoring_a_different_piece() {
    for end in [80, 90] {
        let bytes = frames_with_right_edge(&poly(&[-10, end], false), 10);
        let src = ExtractionSource::new(&bytes).unwrap();
        let right = parts(&bytes)
            .into_iter()
            .find(|p| p.coordinates.iter().any(|q| q[1] < 0.))
            .unwrap();
        assert_eq!(src.extract(&right, 0.01).is_ok(), end == 80);
        assert_eq!(src.cut_entities(&right, 0.01).is_ok(), end == 80);
    }
}

#[test]
fn only_intact_marks_on_another_layer_can_continue_inside_the_body() {
    for (xs, layer, ok) in [
        (&[60, 90][..], "base", false),
        (&[60, 80, 90], "BASE", false),
        (&[60, 80], "OTHER", false),
        (&[60, 80, 90], "MARK", true),
        (&[60, 90], "MARK", true),
    ] {
        let bases = poly(&[0, 40], false)
            + &poly(&[60, 80], false)
            + &poly(xs, false).replace("BASE", layer);
        let bytes = frames_with_right_edge(&bases, 10);
        let src = ExtractionSource::new(&bytes).unwrap();
        let right = parts(&bytes)
            .into_iter()
            .find(|p| p.coordinates.iter().any(|q| q[1] < 0.))
            .unwrap();
        assert_eq!(src.extract(&right, 0.01).is_ok(), ok, "{xs:?}/{layer}");
        assert_eq!(src.cut_entities(&right, 0.01).is_ok(), ok, "{xs:?}/{layer}");
    }
}

#[test]
fn oblique_vertex_at_the_end_of_a_cut_must_not_become_a_mark() {
    let (sin, cos) = 0.32_f64.sin_cos();
    let rotate = |[x, y]: [f64; 2]| [cos * x - sin * y, sin * x + cos * y];
    for xs in [&[-10, 80, 110][..], &[-10, 80, 100, 110]] {
        let mut doc = Document::parse(&frames(&poly(xs, false))).unwrap();
        for e in &mut doc.entities {
            match e {
                Entity::LwPolyline(p) => p.points.iter_mut().for_each(|pt| *pt = rotate(*pt)),
                Entity::Line(l) => {
                    l.start = rotate(l.start);
                    l.end = rotate(l.end)
                }
                Entity::Circle(c) => c.center = rotate(c.center),
                _ => panic!(),
            }
        }
        let bytes = emit_dxf(&doc.entities, "AC1027");
        let src = ExtractionSource::new(&bytes).unwrap();
        let right = parts(&bytes)
            .into_iter()
            .find(|p| p.coordinates.iter().any(|pt| pt[0] > 35.))
            .unwrap();
        let (child, _) = src.extract(&right, 0.01).unwrap();
        for ink in [
            Document::parse(&child).unwrap().entities,
            src.cut_entities(&right, 0.01).unwrap(),
        ] {
            let mut projected = Vec::new();
            for entity in ink {
                if let Entity::Line(l) = entity {
                    if l.common.layer == "BASE" {
                        let along = |[x, y]: [f64; 2]| cos * x + sin * y;
                        projected.push((along(l.start), along(l.end)));
                    }
                }
            }
            projected.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut last = 30.;
            for (lo, hi) in projected {
                assert!((lo - last).abs() <= 0.00015 && hi > lo);
                last = hi;
            }
            assert!((last - 50.).abs() <= 0.00015);
        }
    }
}

#[test]
fn rotated_overhang_keeps_its_direction_after_scaling() {
    for offset in [0., 250.] {
        for xs in [&[0, 42][..], &[0, 40, 42]] {
            let mut doc =
                Document::parse(&frames(&(poly(xs, false) + &poly(&[60, 100], false)))).unwrap();
            let rotate =
                |[x, y]: [f64; 2]| [offset + 0.8 * x - 0.6 * y, offset + 0.6 * x + 0.8 * y];
            for e in &mut doc.entities {
                match e {
                    Entity::LwPolyline(p) => p.points.iter_mut().for_each(|pt| *pt = rotate(*pt)),
                    Entity::Line(l) => {
                        l.start = rotate(l.start);
                        l.end = rotate(l.end)
                    }
                    Entity::Circle(c) => c.center = rotate(c.center),
                    _ => panic!(),
                }
            }
            let bytes = emit_dxf(&doc.entities, "AC1027");
            let src = ExtractionSource::new(&bytes).unwrap();
            let p = parts(&bytes)
                .into_iter()
                .find(|p| p.coordinates.contains(&[offset, offset]))
                .unwrap();
            let (child, _) = src.extract(&p, 0.01).unwrap();
            for ink in [
                Document::parse(&child).unwrap().entities,
                src.cut_entities(&p, 0.01).unwrap(),
            ] {
                let mut bases = ink.iter().filter_map(|e| match e {
                    Entity::Line(l) if l.common.layer == "BASE" => Some(l),
                    _ => None,
                });
                let base = bases.next().expect("clipped straight stroke");
                assert!(bases.next().is_none());
                assert_eq!(base.start, [offset, offset]);
                for (actual, expected) in base.end.into_iter().zip(rotate([20., 0.])) {
                    assert!(
                        (actual - expected).abs() < 1e-10,
                        "{actual} != {expected} for {xs:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn clipping_checks_other_bodies_even_when_their_contours_already_close() {
    let bytes = frames_with_right_edge(&poly(&[-10, 80], false), -10);
    let src = ExtractionSource::new(&bytes).unwrap();
    let left = parts(&bytes)
        .into_iter()
        .find(|p| p.coordinates.iter().any(|q| q[0] == 0.))
        .unwrap();
    assert!(src.extract(&left, 0.01).is_err());
    assert!(src.cut_entities(&left, 0.01).is_err());
}

#[test]
fn repeated_handle_is_not_an_extra_source() {
    let bytes = frames(&poly(&[-10, 110], false));
    let src = ExtractionSource::new(&bytes).unwrap();
    let mut pick = parts(&bytes).remove(0);
    pick.handles.push(pick.handles[0].clone());
    assert!(src.extract(&pick, 0.01).is_err());
    assert!(src.cut_entities(&pick, 0.01).is_err());
}
