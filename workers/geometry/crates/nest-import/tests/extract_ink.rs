use nest_import::{
    budget::Limits,
    dxf::{Document, entities::Entity},
    extract::{ExtractionSource, PartSelection},
    import_dxf_limited,
};

fn drawing(entities: &[(&str, &str, &str)]) -> Vec<u8> {
    let mut dxf = String::from(
        "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n",
    );
    for (i, (kind, layer, fields)) in entities.iter().enumerate() {
        dxf += &format!("0\n{kind}\n5\n{:X}\n8\n{layer}\n{fields}\n", 16 + i);
    }
    dxf += "0\nENDSEC\n0\nEOF\n";
    dxf.into_bytes()
}

fn selection(input: &[u8]) -> PartSelection {
    let mut parts = import_dxf_limited(input, 0.01, &Limits::browser())
        .unwrap()
        .parts;
    assert_eq!(parts.len(), 1);
    let part = parts.pop().unwrap();
    PartSelection {
        coordinates: part.coordinates,
        holes: part.holes,
        handles: part.handles,
    }
}

#[test]
fn clips_an_assigned_long_edge_even_when_the_child_already_reimports_as_the_right_square() {
    let input = drawing(&[
        ("LINE", "bottom", "10\n-100\n20\n0\n11\n100\n21\n0"),
        ("LINE", "cut", "10\n10\n20\n0\n11\n10\n21\n10"),
        ("LINE", "cut", "10\n10\n20\n10\n11\n0\n21\n10"),
        ("LINE", "cut", "10\n0\n20\n10\n11\n0\n21\n0"),
    ]);
    let pick = selection(&input);
    assert_eq!(pick.handles.len(), 4);
    let (bytes, _) = ExtractionSource::new(&input)
        .unwrap()
        .extract(&pick, 0.01)
        .unwrap();
    let doc = Document::parse(&bytes).unwrap();
    let bottom = doc
        .entities
        .iter()
        .find_map(|e| match e {
            Entity::Line(l) if l.common.layer == "bottom" => Some(l),
            _ => None,
        })
        .unwrap();
    assert!(bottom.start[0].hypot(bottom.start[1]) < 1e-10);
    assert!((bottom.end[0] - 10.).hypot(bottom.end[1]) < 1e-10);
}

#[test]
fn rejects_a_half_arc_when_only_a_quarter_of_it_closes_the_selected_face() {
    let input = drawing(&[
        ("ARC", "arc", "10\n0\n20\n0\n40\n10\n50\n0\n51\n180"),
        ("LINE", "cut", "10\n10\n20\n0\n11\n0\n21\n0"),
        ("LINE", "cut", "10\n0\n20\n0\n11\n0\n21\n10"),
    ]);
    let pick = selection(&input);
    assert_eq!(pick.handles.len(), 3);
    assert!(
        ExtractionSource::new(&input)
            .unwrap()
            .extract(&pick, 0.01)
            .is_err()
    );
}

#[test]
fn keeps_a_mark_that_starts_along_an_edge_and_continues_inside_the_part() {
    let input = drawing(&[
        (
            "LWPOLYLINE",
            "cut",
            "90\n6\n70\n1\n10\n0\n20\n0\n10\n20\n20\n0\n10\n20\n20\n20\n10\n10\n20\n20\n10\n10\n20\n10\n10\n0\n20\n10",
        ),
        ("LINE", "engrave", "10\n0\n20\n10\n11\n18\n21\n10"),
    ]);
    let pick = selection(&input);
    let (bytes, _) = ExtractionSource::new(&input)
        .unwrap()
        .extract(&pick, 0.01)
        .unwrap();
    let doc = Document::parse(&bytes).unwrap();
    assert!(doc.entities.iter().any(|e| matches!(e,Entity::Line(l)
        if l.common.layer == "engrave" && l.start == [0.,10.] && l.end == [18.,10.])));
}

#[test]
fn preserves_interior_marks_and_hole_centres_but_rejects_an_unrelated_open_entity() {
    let input = drawing(&[
        (
            "LWPOLYLINE",
            "cut",
            "90\n4\n70\n1\n10\n0\n20\n0\n10\n20\n20\n0\n10\n20\n20\n20\n10\n0\n20\n20",
        ),
        ("CIRCLE", "bore", "10\n10\n20\n10\n40\n2"),
        ("POINT", "centre", "10\n10\n20\n10"),
        ("LINE", "engrave", "10\n2\n20\n2\n11\n7\n21\n4"),
        ("LINE", "unrelated", "10\n21\n20\n21\n11\n120\n21\n100"),
    ]);
    let mut pick = selection(&input);
    let source = ExtractionSource::new(&input).unwrap();
    assert_eq!(pick.handles.len(), 4);
    let (bytes, _) = source.extract(&pick, 0.01).unwrap();
    let doc = Document::parse(&bytes).unwrap();
    assert_eq!(doc.entities.len(), 4);
    assert!(
        doc.entities
            .iter()
            .any(|e| matches!(e,Entity::Point(p) if p.at == [10.,10.]))
    );
    assert!(
        doc.entities.iter().any(
            |e| matches!(e,Entity::Line(l) if l.common.layer == "engrave" && l.end == [7.,4.])
        )
    );
    pick.handles.push("14".into());
    assert!(source.extract(&pick, 0.01).is_err());
}
