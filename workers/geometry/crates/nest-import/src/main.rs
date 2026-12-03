//! nest-import-cli: reads a DXF or SVG file and prints the ImportResult JSON
//! on stdout — the parity-harness driver (workers/geometry/parity/).
//! Format detected by CONTENT signature (AGENTS #31), never by extension.

use std::io::{Read, Write};

fn extract_batch() -> Result<(), Box<dyn std::error::Error>> {
    use nest_import::extract::{ExtractionSource, PartIndex, PartSelection};
    use std::io::BufRead;
    #[derive(serde::Deserialize)]
    struct Batch {
        parts: Vec<PartSelection>,
        #[serde(default, rename = "poseHandles")]
        pose_handles: Option<Vec<String>>,
        tol: f64,
        #[serde(default, rename = "sourceHandles")]
        source_handles: bool,
        #[serde(default)]
        limits: Option<[u64; 2]>,
    }
    let mut input = std::io::stdin().lock();
    let mut header = String::new();
    input.read_line(&mut header)?;
    let batch: Batch = serde_json::from_str(&header)?;
    let mut bytes = Vec::new();
    input.read_to_end(&mut bytes)?;
    let limits = batch
        .limits
        .map(|[n, ms]| nest_import::budget::Limits {
            max_entities: n as usize,
            time_budget_ms: ms,
        })
        .unwrap_or_default();
    let source = ExtractionSource::with_limits(&bytes, batch.source_handles, limits)?;
    // The consumer checks the process exit status before accepting any frames.
    let mut output = std::io::BufWriter::new(std::io::stdout().lock());
    let indices = match batch.pose_handles {
        Some(handles) => PartIndex::new(&batch.parts).resolve(&handles)?,
        None => (0..batch.parts.len()).collect(),
    };
    for i in indices {
        let (drawing, _) = source.extract(&batch.parts[i], batch.tol)?;
        output.write_all(&u32::try_from(drawing.len())?.to_le_bytes())?;
        output.write_all(&drawing)?;
    }
    output.flush()?;
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|s| s == "--import-canonical") {
        let parsed = args.get(2).and_then(|tol| {
            Some((
                tol.parse::<f64>().ok()?,
                args.get(3)?.parse::<usize>().ok()?,
                args.get(4)?.parse::<u64>().ok()?,
            ))
        });
        let Some((tol, max_entities, time_budget_ms)) =
            parsed.filter(|(t, _, _)| t.is_finite() && *t > 0. && args.len() == 5)
        else {
            eprintln!(
                "usage: nest-import-cli --import-canonical tolerance max_entities time_budget_ms"
            );
            std::process::exit(2);
        };
        let mut bytes = Vec::new();
        if let Err(e) = std::io::stdin().read_to_end(&mut bytes) {
            eprintln!("{e}");
            std::process::exit(1);
        }
        let limits = nest_import::budget::Limits {
            max_entities,
            time_budget_ms,
        };
        match nest_import::guarded_canonical_import_json(&bytes, tol, &limits) {
            Ok(output) => println!("{output}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(3);
            }
        }
        return;
    }
    if args.get(1).is_some_and(|s| s == "--extract-parts") {
        if args.len() != 2 {
            eprintln!("usage: nest-import-cli --extract-parts < framed_input");
            std::process::exit(2);
        }
        if let Err(e) = extract_batch() {
            eprintln!("{e}");
            // 3 = source geometry could not be extracted faithfully, 1 =
            // protocol/I/O failure. The worker must discard all frames on
            // either failure and may offer to keep the original on code 3.
            std::process::exit(if e.is::<nest_import::ImportError>() {
                3
            } else {
                1
            });
        }
        return;
    }
    if args.len() < 2 {
        eprintln!(
            "usage: nest-import-cli <file.dxf|file.svg> [flatten_tol | --canonical | --sheet [flatten_tol]], or --extract-parts"
        );
        std::process::exit(2);
    }
    let canonical = args.get(2).is_some_and(|a| a == "--canonical");
    let sheet = args.get(2).is_some_and(|a| a == "--sheet");
    let tol: f64 = if sheet {
        args.get(3).and_then(|s| s.parse().ok()).unwrap_or(0.01)
    } else {
        args.get(2).and_then(|s| s.parse().ok()).unwrap_or(0.01)
    };
    let mut buf = Vec::new();
    match std::fs::File::open(&args[1]).and_then(|mut f| f.read_to_end(&mut buf)) {
        Ok(_) => {}
        Err(e) => {
            eprintln!("cannot read {}: {e}", args[1]);
            std::process::exit(1);
        }
    }
    if sheet {
        // La tôle : les contours du dessin (nest_import::sheet), JSON sur stdout.
        match nest_import::sheet::import_sheet_contours(
            &buf,
            tol,
            &nest_import::budget::Limits::unlimited(),
        ) {
            Ok(res) => println!("{}", serde_json::to_string(&res).unwrap()),
            Err(e) => {
                eprintln!("sheet import failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if canonical {
        // Les octets DXF canoniques, ceux que le navigateur stocke et dont
        // l'export copie les entités (parity/wcs_check.py les relit par ezdxf).
        match nest_import::canonical_dxf(&buf, tol) {
            Ok(bytes) => std::io::stdout().write_all(&bytes).expect("stdout"),
            Err(e) => {
                eprintln!("canonical failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    match nest_import::import_file(&buf, tol) {
        Ok(res) => {
            println!("{}", serde_json::to_string(&res).unwrap());
        }
        Err(e) => {
            eprintln!("import failed: {e}");
            std::process::exit(1);
        }
    }
}
