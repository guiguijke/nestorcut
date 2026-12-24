//! Bundle WASM unique de la géométrie (mission v2 PR4) : import (DXF+SVG),
//! pré-traitement (canaux), exports (DXF tôle + SVG), rapport — une seule
//! instantiation côté navigateur, à côté de `nest_wasm` (moteur).
//!
//! Toutes les fonctions sont JSON-in/JSON-out (ou &[u8] pour les fichiers),
//! mêmes sémantiques que les libs natives — le verrou déterminisme natif↔wasm
//! (tol. 0) et exports_check (natif vs Python) impliquent navigateur == serveur.

use wasm_bindgen::prelude::*;

/// Pages mémoire wasm courantes (garde-fou du worker géométrie) — même
/// sémantique que nest_wasm::wasm_memory_pages (memory_size, exact).
#[wasm_bindgen]
pub fn wasm_memory_pages() -> usize {
    #[cfg(target_arch = "wasm32")]
    return core::arch::wasm32::memory_size(0);
    #[cfg(not(target_arch = "wasm32"))]
    0
}

/// import_file(bytes, tol) -> JSON ImportResult (détection par signature).
#[wasm_bindgen]
pub fn import_file(bytes: &[u8], tol: f64) -> Result<String, JsError> {
    let r = nest_import::import_file(bytes, tol).map_err(|e| JsError::new(&format!("{e}")))?;
    serde_json::to_string(&r).map_err(|e| JsError::new(&format!("{e}")))
}

/// import_file_limited(bytes, tol, max_entities, time_budget_ms) -> JSON
/// `{status:"ok"|"refused", ...}` : l'import du chemin navigateur AVEC ses
/// bornes (lot 2a — plafond d'entités posé avant la décomposition, budget de
/// temps qui ARRÊTE le travail). Le refus porte le nombre d'entités.
#[wasm_bindgen]
pub fn import_file_limited(
    bytes: &[u8],
    tol: f64,
    max_entities: usize,
    // u32 et non u64 : wasm-bindgen mappe u64 sur BigInt côté JS
    // (« Cannot convert 20000 to a BigInt ») — piège #16b, un entier qui
    // traverse la frontière JS reste un `number` ou une string.
    time_budget_ms: u32,
) -> Result<String, JsError> {
    let limits = nest_import::budget::Limits { max_entities, time_budget_ms: time_budget_ms as u64 };
    nest_import::guarded_import_json(bytes, tol, &limits)
        .map_err(|e| JsError::new(&format!("{e}")))
}

/// import_sheet_limited(bytes, tol, max_entities, time_budget_ms) -> JSON
/// `{status:"ok"|"refused", ...}` : la TÔLE importée d'un DXF — tous les
/// contours (anneau extérieur de chaque face bornée du dessin), sans le
/// nettoyage de l'import de pièces. Mêmes bornes et même refus « trop lourd »
/// que `import_file_limited` ; u32 pour le budget (piège #16b).
#[wasm_bindgen]
pub fn import_sheet_limited(
    bytes: &[u8],
    tol: f64,
    max_entities: usize,
    time_budget_ms: u32,
) -> Result<String, JsError> {
    let limits = nest_import::budget::Limits { max_entities, time_budget_ms: time_budget_ms as u64 };
    nest_import::sheet::guarded_sheet_json(bytes, tol, &limits)
        .map_err(|e| JsError::new(&format!("{e}")))
}

/// cut_sheet(json {outer, holes?, defects?, time_budget_ms?}) -> JSON
/// `{outer, holes, usableArea, pieces, lostArea, removedArea, changed, repairs,
/// maxShift, lostPieces, hazards}` : la région utile d'une tôle moins les défauts
/// dessinés (`nest_import::sheet_cut`) ; `hazards` = les interdits du moteur sur
/// le contour d'ORIGINE, coupés par lui. Une coordonnée est un nombre ou une CHAÎNE
/// (exacte au bit près). L'erreur est un code nommé, tel quel dans le message :
/// `sheet_no_usable_area`, `sheet_bad_geometry`, `sheet_bad_defect`,
/// `sheet_cut_too_complex`, `sheet_cut_time_budget`, `sheet_cut_failed`,
/// `sheet_cut_bad_input`.
#[wasm_bindgen]
pub fn cut_sheet(json: &str) -> Result<String, JsError> {
    nest_import::sheet_cut::cut_sheet_json(json).map_err(|e| JsError::new(e.code()))
}

/// offset_ring(json {ring, distance_mm, segments_per_turn?, time_budget_ms?,
/// keep_voids?}) -> JSON `{ring, pieces, lost_area_mm2, max_shift_mm,
/// applied_distance_mm, voids}` : le contour d'une tôle décalé d'une vraie
/// distance (`nest_import::sheet_offset`), positif vers l'extérieur, négatif vers
/// l'intérieur, toujours du côté sûr (jamais plus grand que le décalage exact).
/// Une coordonnée est un nombre ou une CHAÎNE (exacte au bit près). L'erreur est
/// un code nommé, tel quel dans le message : `offset_bad_input`, `offset_empty`,
/// `offset_enclosed_void`, `offset_too_complex`, `offset_failed`,
/// `sheet_cut_time_budget`.
#[wasm_bindgen]
pub fn offset_ring(json: &str) -> Result<String, JsError> {
    nest_import::sheet_offset::offset_ring_json(json).map_err(|e| JsError::new(e.code()))
}

/// import_svg(bytes, tol) -> JSON ImportResult.
#[wasm_bindgen]
pub fn import_svg(bytes: &[u8], tol: f64) -> Result<String, JsError> {
    let r = nest_import::import_svg(bytes, tol).map_err(|e| JsError::new(&format!("{e}")))?;
    serde_json::to_string(&r).map_err(|e| JsError::new(&format!("{e}")))
}

/// canonical_dxf(bytes, tol) -> bytes DXF canoniques mm (J-090) — jumeau de
/// `_make_dxf_copy` : rebuild mm ($INSUNITS=4/$MEASUREMENT=1), INSERTs
/// résolus, handles frais séquentiels = ceux de `parts[].handles` (verrou de
/// l'export DXF par handle). Retourne un Uint8Array côté JS.
#[wasm_bindgen]
pub fn canonical_dxf(bytes: &[u8], tol: f64) -> Result<Vec<u8>, JsError> {
    nest_import::canonical_dxf(bytes, tol).map_err(|e| JsError::new(&format!("{e}")))
}

/// canonical_dxf_scaled(bytes, factor) -> Uint8Array (lot E1) : le DXF
/// canonique du fichier, MIS À L'ÉCHELLE (longueurs × factor). C'est la
/// première étape de l'« import avancé » : tout l'aval (import ordinaire,
/// aperçu, export par handle) lit ce document comme n'importe quel autre.
#[wasm_bindgen]
pub fn canonical_dxf_scaled(bytes: &[u8], factor: f64) -> Result<Vec<u8>, JsError> {
    nest_import::canonical_dxf_scaled(bytes, factor).map_err(|e| JsError::new(&format!("{e}")))
}

/// canonical_dxf_part(bytes, handles_json) -> Uint8Array (lot E1) : le DXF
/// canonique d'UNE pièce — les entités dont le handle est dans la liste
/// (contour et trous), à l'identité. `handles_json` = `["2F","30",…]`, les
/// `handles` d'une pièce rendue par l'import.
#[wasm_bindgen]
pub fn canonical_dxf_part(bytes: &[u8], handles_json: &str) -> Result<Vec<u8>, JsError> {
    let handles: Vec<String> = serde_json::from_str(handles_json)
        .map_err(|e| JsError::new(&format!("parsing handles: {e}")))?;
    nest_import::canonical_dxf_subset(bytes, &handles)
        .map_err(|e| JsError::new(&format!("{e}")))
}

/// Parse the drawing once. No partial array is returned on a refused child.
#[wasm_bindgen]
pub fn extract_dxf_parts(bytes: &[u8], parts_json: &str, tol: f64) -> Result<js_sys::Array, JsError> {
    let parts: Vec<_> = serde_json::from_str(parts_json).map_err(|e| JsError::new(&e.to_string()))?;
    let source = nest_import::extract::ExtractionSource::new(bytes).map_err(|e| JsError::new(&e.to_string()))?;
    let out = js_sys::Array::new();
    for part in parts {
        let child = extracted_child(&source, &part, tol)?;
        out.push(child.as_ref());
    }
    Ok(out)
}

fn extracted_child(source: &nest_import::extract::ExtractionSource, part: &nest_import::extract::PartSelection, tol: f64) -> Result<js_sys::Object, JsError> {
    let (bytes, imported) = source.extract(part, tol)
        .map_err(|e| JsError::new(&e.to_string()))?;
    let out = js_sys::Object::new();
    let json = serde_json::to_string(&imported).map_err(|e| JsError::new(&e.to_string()))?;
    js_sys::Reflect::set(&out, &"bytes".into(), &js_sys::Uint8Array::from(bytes.as_slice()))
        .map_err(|_| JsError::new("could not return DXF"))?;
    js_sys::Reflect::set(&out, &"imported".into(), &json.into())
        .map_err(|_| JsError::new("could not return import result"))?;
    Ok(out)
}

/// pinwheel_capacity(json {hole_ring, filler_coords, space_mm, allowed?})
///   -> JSON {rotations: [...]} — miroir exact de holefill.py (J-085/J-089,
/// trou érodé de space en entier, espacement > space strict).
#[wasm_bindgen]
pub fn pinwheel_capacity(json: &str) -> Result<String, JsError> {
    #[derive(serde::Deserialize)]
    struct In {
        hole_ring: Vec<[f64; 2]>,
        filler_coords: Vec<[f64; 2]>,
        space_mm: f64,
        #[serde(default)]
        allowed: Option<Vec<f64>>,
    }
    let i: In = serde_json::from_str(json).map_err(|e| JsError::new(&format!("{e}")))?;
    let rotations = nest_preprocess::pinwheel::pinwheel_capacity(
        &i.hole_ring,
        &i.filler_coords,
        i.space_mm,
        i.allowed.as_deref(),
    );
    serde_json::to_string(&serde_json::json!({ "rotations": rotations }))
        .map_err(|e| JsError::new(&format!("{e}")))
}

/// open_holes(json {outer, holes, space_mm}) -> JSON {ring, channels_opened}.
#[wasm_bindgen]
pub fn open_holes(json: &str) -> Result<String, JsError> {
    #[derive(serde::Deserialize)]
    struct In {
        outer: Vec<[f64; 2]>,
        #[serde(default)]
        holes: Vec<Vec<[f64; 2]>>,
        space_mm: f64,
    }
    let i: In = serde_json::from_str(json).map_err(|e| JsError::new(&format!("{e}")))?;
    if !nest_preprocess::channels_usable(i.space_mm) {
        return serde_json::to_string(&serde_json::json!({
            "ring": i.outer, "channels_opened": false
        }))
        .map_err(|e| JsError::new(&format!("{e}")));
    }
    let w = nest_preprocess::channel_width_for_space(i.space_mm);
    let ring = nest_preprocess::open_holes_difference(&i.outer, &i.holes, w);
    serde_json::to_string(&serde_json::json!({ "ring": ring, "channels_opened": true }))
        .map_err(|e| JsError::new(&format!("{e}")))
}

/// export_svg_sheet(json spec) -> SVG coloré de la tôle.
#[wasm_bindgen]
pub fn export_svg_sheet(json: &str) -> Result<String, JsError> {
    #[derive(serde::Deserialize)]
    struct Spec {
        transforms: Vec<nest_export::Placement>,
        #[serde(default)]
        items: std::collections::HashMap<String, nest_export::svg::Item>,
        bin_width: f64,
        bin_height: f64,
        #[serde(default = "one")]
        unit_scale: f64,
        #[serde(default = "mm")]
        unit_attr: String,
    }
    fn one() -> f64 {
        1.0
    }
    fn mm() -> String {
        "mm".into()
    }
    let s: Spec = serde_json::from_str(json).map_err(|e| JsError::new(&format!("{e}")))?;
    Ok(nest_export::svg::build_colored_sheet_svg(
        &s.transforms,
        &s.items,
        s.bin_width,
        s.bin_height,
        s.unit_scale,
        &s.unit_attr,
    ))
}

/// compute_report(json {items, containers, space, edge?}) -> rapport JSON.
/// `edge` (mm, convention interne de `space`) : distance au bord réglée à part ;
/// absente, le rapport est celui d'avant (`nest_report::verify_layout_edge`).
#[wasm_bindgen]
pub fn compute_report(json: &str) -> Result<String, JsError> {
    #[derive(serde::Deserialize)]
    struct Spec {
        items: Vec<nest_report::Item>,
        containers: Vec<nest_report::Container>,
        #[serde(default)]
        space: f64,
        /// Distance au bord propre (mm, convention interne de `space`). Absente :
        /// rapport d'avant, octet pour octet.
        #[serde(default)]
        edge: Option<f64>,
    }
    let s: Spec = serde_json::from_str(json).map_err(|e| JsError::new(&format!("{e}")))?;
    let sheets = nest_report::per_sheet_metrics(&s.containers, &s.items);
    let totals = nest_report::report_totals(&sheets);
    let verify = nest_report::verify_layout_edge(&s.containers, &s.items, s.space, s.edge);
    serde_json::to_string(&serde_json::json!({
        "per_sheet": sheets,
        "totals": totals,
        "verify": verify,
    }))
    .map_err(|e| JsError::new(&format!("{e}")))
}

/// Spec commune aux exports DXF (une source ou tôle combinée multi-sources).
#[derive(serde::Deserialize)]
struct DxfSheetSpec {
    transforms: Vec<nest_export::Placement>,
    #[serde(default)]
    cut_sources: std::collections::HashMap<String, nest_export::cut::CutSource>,
    /// Return the number of emitted entities per placement, in input order.
    #[serde(default)]
    with_cut_counts: bool,
    #[serde(default)]
    space: f64,
    #[serde(default)]
    add_out_shape: bool,
    bin_width: Option<f64>,
    bin_height: Option<f64>,
    #[serde(default = "mm_default")]
    output_unit: String,
    /// Tôle importée : contour + zones interdites (mm). Absent = rectangle.
    #[serde(default)]
    bin_shape: Option<nest_export::BinShape>,
}

fn mm_default() -> String {
    "mm".into()
}

/// export_dxf(dxf_bytes_source, json {transforms, space, add_out_shape,
/// bin_width, bin_height, output_unit}) -> DXF texte (une source).
#[wasm_bindgen]
pub fn export_dxf(source: &[u8], json: &str) -> Result<String, JsError> {
    let i: DxfSheetSpec = serde_json::from_str(json).map_err(|e| JsError::new(&format!("{e}")))?;
    let doc = nest_import::dxf::Document::parse(source).map_err(|e| JsError::new(&format!("{e}")))?;
    let mut sources = std::collections::HashMap::new();
    sources.insert("src".to_string(), (doc.entities, doc.blocks));
    let mut t = i.transforms;
    for p in t.iter_mut() {
        p.file_slug = "src".into();
    }
    Ok(nest_export::build_part_dxf_shaped(
        &sources,
        &t,
        i.add_out_shape,
        i.space,
        i.bin_width,
        i.bin_height,
        &i.output_unit,
        i.bin_shape.as_ref(),
    ))
}

/// export_dxf_sheet(slugs, sources, json) -> DXF texte d'une TÔLE COMBINÉE,
/// jumeau navigateur de build_part (core/main.py) : plusieurs fichiers
/// source (un par slug, bytes DXF canoniques mm), transforms portant leur
/// file_slug — les entités sont copiées PAR HANDLE depuis chaque source.
/// J-082 : parité byte-level des téléchargements Mode Local multi-fichiers.
#[wasm_bindgen]
pub fn export_dxf_sheet(
    slugs: Box<[String]>,
    sources: Box<[js_sys::Uint8Array]>,
    json: &str,
) -> Result<String, JsError> {
    export_checked_dxf_sheet(slugs, sources, json)
}

/// A separate name lets a newer app detect a cached module that predates
/// cut verification. The existing sheet API above remains checked as well.
#[wasm_bindgen]
pub fn export_checked_dxf_sheet(
    slugs: Box<[String]>,
    sources: Box<[js_sys::Uint8Array]>,
    json: &str,
) -> Result<String, JsError> {
    let mut i: DxfSheetSpec = serde_json::from_str(json).map_err(|e| JsError::new(&format!("{e}")))?;
    if slugs.len() != sources.len() {
        return Err(JsError::new("slugs/sources length mismatch"));
    }
    let mut map = std::collections::HashMap::new();
    for (slug, bytes) in slugs.iter().zip(sources.iter()) {
        let cuts = nest_export::cut::prepare_source(&bytes.to_vec(), i.cut_sources.remove(slug), slug, &mut i.transforms)
            .map_err(|e| JsError::new(&format!("part_extraction_mismatch ({slug}): {e}")))?;
        if map.insert(slug.clone(), (cuts, Vec::new())).is_some() {
            return Err(JsError::new("part_extraction_mismatch: duplicate source"));
        }
    }
    if i.transforms.iter().any(|t| !map.contains_key(&t.file_slug)) {
        return Err(JsError::new("part_extraction_mismatch: missing source"));
    }
    let dxf = nest_export::build_part_dxf_shaped(
        &map,
        &i.transforms,
        i.add_out_shape,
        i.space,
        i.bin_width,
        i.bin_height,
        &i.output_unit,
        i.bin_shape.as_ref(),
    );
    if !i.with_cut_counts {
        return Ok(dxf);
    }
    // prepare_source replaced source handles with one unique handle per
    // emitted entity. In particular a trimmed face may have changed size.
    let counts: Vec<usize> = i.transforms.iter().map(|t| t.handles.len()).collect();
    serde_json::to_string(&(counts, dxf)).map_err(|e| JsError::new(&format!("{e}")))
}
