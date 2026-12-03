use nest_import::{
    Part,
    budget::Limits,
    dxf::{Document, entities::Entity},
    extract::{ExtractionSource, PartIndex, PartSelection},
    import_dxf_limited,
};

fn selection(p: &Part) -> PartSelection {
    PartSelection {
        coordinates: p.coordinates.clone(),
        holes: p.holes.clone(),
        handles: p.handles.clone(),
    }
}

// Two vertical sides terminate on a long oblique construction line.
// Only the span between those ends belongs to the lower edge of the frame.
fn frame_and_disk() -> Vec<u8> {
    let segments = [
        [0.20675853, 140.84351258, 0.20675853, 200.0],
        [0.20675853, 200.0, 101.80675853, 200.0],
        [101.80675853, 200.0, 101.80675853, 0.41619974],
        [-550.80190821, 902.42487502, 392.96615612, -402.01226299],
    ];
    let mut dxf = String::from(
        "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n",
    );
    for (i, [x, y, u, v]) in segments.iter().enumerate() {
        dxf += &format!(
            "0\nLINE\n5\n{:X}\n8\nMetal\n62\n3\n10\n{x}\n20\n{y}\n11\n{u}\n21\n{v}\n",
            i + 16
        );
    }
    for (i, x, y, r) in [(31, 55, 175, 4), (32, 63, 180, 2), (33, 250, 250, 6)] {
        dxf += &format!("0\nCIRCLE\n5\n{i:X}\n8\nBores\n10\n{x}\n20\n{y}\n40\n{r}\n");
    }
    dxf += "0\nENDSEC\n0\nEOF\n";
    dxf.into_bytes()
}

#[test]
fn all_children_share_the_source_deadline() {
    let bytes = frame_and_disk();
    let imported = import_dxf_limited(&bytes, 0.01, &Limits::browser()).unwrap();
    let source = ExtractionSource::with_limits(&bytes, false, Limits { time_budget_ms: 100, ..Limits::browser() }).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(110));
    assert!(source.extract(&selection(&imported.parts[0]), 0.01).is_err());
}

#[test]
fn a_placement_is_an_exact_unambiguous_union_of_whole_parts() {
    let strings = |s: &[&str]| s.iter().map(|h| h.to_string()).collect::<Vec<_>>();
    // Two old selections both claim "ambiguous". This must not prevent a
    // different, independently identified piece from being retrieved.
    let parts: Vec<_> = [["a", "b"], ["c", "d"], ["x", "ambiguous"], ["y", "ambiguous"]]
        .iter().map(|hs| PartSelection { coordinates: vec![], holes: vec![], handles: strings(hs) })
        .collect();
    let index = PartIndex::new(&parts);
    assert_eq!(index.resolve(&strings(&["d", "b", "c", "a"])).unwrap(), vec![1, 0]);
    for bad in [&[][..], &["a"], &["a", "b", "a"], &["bogus"], &["x", "ambiguous"]] {
        assert!(index.resolve(&strings(bad)).is_err());
    }
}

#[test]
fn split_retains_exact_curves_and_only_the_required_span_of_a_source_line() {
    let bytes = frame_and_disk();
    let source = ExtractionSource::new(&bytes).unwrap();
    for tol in [0.01, 0.1] {
        let parent = import_dxf_limited(&bytes, tol, &Limits::browser()).unwrap();
        assert_eq!(parent.parts.len(), 2);
        let frame = parent.parts.iter().find(|p| p.holes.len() == 2).unwrap();
        let mut pick = selection(frame);
        assert_eq!(pick.coordinates.pop(), pick.coordinates.first().copied());
        pick.coordinates.reverse();
        pick.coordinates.rotate_left(2);
        pick.holes.reverse();
        for hole in &mut pick.holes {
            assert_eq!(hole.pop(), hole.first().copied());
            hole.reverse();
            hole.rotate_left(1);
        }
        let (dxf, imported) = source.extract(&pick, tol).unwrap();
        let child = &imported.parts[0];
        assert_eq!(child.holes.len(), 2);
        assert!((child.height - frame.height).abs() < 0.00015);
        let drawing = Document::parse(&dxf).unwrap();
        let circles = drawing
            .entities
            .iter()
            .filter(|e| matches!(e, Entity::Circle(_)))
            .count();
        assert_eq!(circles, 2);
        let lines: Vec<_> = drawing
            .entities
            .iter()
            .filter_map(|e| match e {
                Entity::Line(l) => Some(l),
                _ => None,
            })
            .collect();
        assert_eq!(lines.len(), 4);
        let span = lines
            .iter()
            .find(|l| (l.end[0] - l.start[0]).abs() > 90. && (l.end[1] - l.start[1]).abs() > 100.)
            .unwrap();
        assert!(
            ((span.end[0] - span.start[0]).hypot(span.end[1] - span.start[1]) - 173.3).abs() < 0.1
        );
        assert_eq!(span.common.layer, "Metal");
        assert_eq!(span.common.color, 3);
        let ordinary = parent.parts.iter().find(|p| p.holes.is_empty()).unwrap();
        let (dxf, _) = source.extract(&selection(ordinary), tol).unwrap();
        assert_eq!(
            dxf,
            nest_import::canonical_dxf_subset(&bytes, &ordinary.handles).unwrap()
        );

        // Same bounding box and hole count, but a physically different hole.
        pick.holes[0][0][0] += 0.5;
        assert!(source.extract(&pick, tol).is_err());
    }
}
