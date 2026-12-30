use nest_report::{Container, Item, Offcut, Transform, enrich_offcut, largest_empty_rectangle};

fn rect(x: f64, y: f64, right: f64, top: f64) -> [[f64; 2]; 4] {
    [[x, y], [right, y], [right, top], [x, top]]
}

fn scan(w: f64, h: f64, rings: &[[[f64; 2]; 4]]) -> Option<Offcut> {
    let mut sheet = Container {
        bin_width: w,
        bin_height: h,
        ..Default::default()
    };
    let mut items = Vec::new();
    for (i, ring) in rings.iter().enumerate() {
        let id = i.to_string();
        let mut coords = ring.to_vec();
        coords.push(ring[0]);
        sheet.transforms.push(Transform {
            item_id: id.clone(),
            x: 0.0,
            y: 0.0,
            angle: 0.0,
        });
        items.push(Item {
            id,
            coords,
            holes: vec![],
        });
    }
    largest_empty_rectangle(&[sheet], &items)
}

fn expect_size(actual: Option<Offcut>, width: f64, height: f64) {
    assert_eq!(
        actual,
        Some(Offcut {
            width,
            height,
            area: width * height
        })
    );
}

#[test]
fn all_four_edge_bands_use_the_unrounded_extrema() {
    // A disconnected boundary and a free-space face with its centroid inside
    // the part must not hide a band. Swap axes and mirror both placements.
    let end = 100.022613525390625;
    for (lo, hi) in [(0.01, end), (150.0 - end, 149.99)] {
        expect_size(
            scan(150.0, 100.0, &[rect(lo, 1.0, hi, 99.0)]),
            150.0 - end,
            100.0,
        );
        expect_size(
            scan(100.0, 150.0, &[rect(1.0, lo, 99.0, hi)]),
            100.0,
            150.0 - end,
        );
    }
}

#[test]
fn full_height_bars_block_their_interiors_not_their_boundaries() {
    for start in [2, 0, 1, 3] {
        for offset in [0.0, 0.00001, 0.00006, 0.123456] {
            let mut bars = [
                rect(0.0, 0.0, 25.0 + offset, 100.0),
                rect(50.0, 0.0, 75.0 + offset, 100.0),
            ];
            for bar in &mut bars {
                bar.rotate_left(start);
            }
            for _ in 0..2 {
                expect_size(scan(150.0, 100.0, &bars), 150.0 - (75.0 + offset), 100.0);
                for bar in &mut bars {
                    bar.reverse();
                }
            }
        }
    }
}

#[test]
fn an_interior_corridor_can_beat_all_edge_bands() {
    let x = 25.00001;
    let y = 110.123456;
    let bars = [rect(2.0, 0.0, x, 100.0), rect(y, 0.0, 148.0, 100.0)];
    expect_size(scan(150.0, 100.0, &bars), y - x, 100.0);
    expect_size(
        scan(100.0, 150.0, &bars.map(|r| r.map(|[x, y]| [y, x]))),
        100.0,
        y - x,
    );
}

#[test]
fn overhangs_cannot_produce_a_rectangle_outside_the_sheet() {
    let bars = [
        rect(-10.0, -5.0, 30.0, 105.0),
        rect(100.0, -5.0, 155.0, 105.0),
    ];
    expect_size(scan(150.0, 100.0, &bars), 70.0, 100.0);
    assert_eq!(scan(150.0, 100.0, &[rect(-1.0, -1.0, 151.0, 101.0)]), None);
}

#[test]
fn reusable_uses_the_raw_shorter_side_and_large_layouts_keep_the_band_budget() {
    for edge in [49.9999, 50.0, 50.0001] {
        let offcut = scan(150.0, 120.0, &[rect(0.0, 0.0, edge, 120.0)]);
        assert_eq!(enrich_offcut(offcut.as_ref())["reusable"], edge <= 50.0);
        expect_size(offcut, 150.0 - edge, 120.0);
    }
    let mut bars = vec![rect(99.0, 0.0, 100.0, 50.0)];
    for i in 0..60 {
        bars.push(rect(i as f64, 0.0, i as f64 + 0.5, 50.0));
    }
    // 61 parts: use the guaranteed perimeter band, not the inner corridor.
    expect_size(scan(110.0, 50.0, &bars), 10.0, 50.0);
}
