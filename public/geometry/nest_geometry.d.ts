/* tslint:disable */
/* eslint-disable */

/**
 * canonical_dxf(bytes, tol) -> bytes DXF canoniques mm (J-090) — jumeau de
 * `_make_dxf_copy` : rebuild mm ($INSUNITS=4/$MEASUREMENT=1), INSERTs
 * résolus, handles frais séquentiels = ceux de `parts[].handles` (verrou de
 * l'export DXF par handle). Retourne un Uint8Array côté JS.
 */
export function canonical_dxf(bytes: Uint8Array, tol: number): Uint8Array;

/**
 * canonical_dxf_part(bytes, handles_json) -> Uint8Array (lot E1) : le DXF
 * canonique d'UNE pièce — les entités dont le handle est dans la liste
 * (contour et trous), à l'identité. `handles_json` = `["2F","30",…]`, les
 * `handles` d'une pièce rendue par l'import.
 */
export function canonical_dxf_part(bytes: Uint8Array, handles_json: string): Uint8Array;

/**
 * canonical_dxf_scaled(bytes, factor) -> Uint8Array (lot E1) : le DXF
 * canonique du fichier, MIS À L'ÉCHELLE (longueurs × factor). C'est la
 * première étape de l'« import avancé » : tout l'aval (import ordinaire,
 * aperçu, export par handle) lit ce document comme n'importe quel autre.
 */
export function canonical_dxf_scaled(bytes: Uint8Array, factor: number): Uint8Array;

/**
 * compute_report(json {items, containers, space, edge?}) -> rapport JSON.
 * `edge` (mm, convention interne de `space`) : distance au bord réglée à part ;
 * absente, le rapport est celui d'avant (`nest_report::verify_layout_edge`).
 */
export function compute_report(json: string): string;

/**
 * cut_sheet(json {outer, holes?, defects?, time_budget_ms?}) -> JSON
 * `{outer, holes, usableArea, pieces, lostArea, removedArea, changed, repairs,
 * maxShift, lostPieces, hazards}` : la région utile d'une tôle moins les défauts
 * dessinés (`nest_import::sheet_cut`) ; `hazards` = les interdits du moteur sur
 * le contour d'ORIGINE, coupés par lui. Une coordonnée est un nombre ou une CHAÎNE
 * (exacte au bit près). L'erreur est un code nommé, tel quel dans le message :
 * `sheet_no_usable_area`, `sheet_bad_geometry`, `sheet_bad_defect`,
 * `sheet_cut_too_complex`, `sheet_cut_time_budget`, `sheet_cut_failed`,
 * `sheet_cut_bad_input`.
 */
export function cut_sheet(json: string): string;

/**
 * A separate name lets a newer app detect a cached module that predates
 * cut verification. The existing sheet API above remains checked as well.
 */
export function export_checked_dxf_sheet(slugs: string[], sources: Uint8Array[], json: string): string;

/**
 * export_dxf(dxf_bytes_source, json {transforms, space, add_out_shape,
 * bin_width, bin_height, output_unit}) -> DXF texte (une source).
 */
export function export_dxf(source: Uint8Array, json: string): string;

/**
 * export_dxf_sheet(slugs, sources, json) -> DXF texte d'une TÔLE COMBINÉE,
 * jumeau navigateur de build_part (core/main.py) : plusieurs fichiers
 * source (un par slug, bytes DXF canoniques mm), transforms portant leur
 * file_slug — les entités sont copiées PAR HANDLE depuis chaque source.
 * J-082 : parité byte-level des téléchargements Mode Local multi-fichiers.
 */
export function export_dxf_sheet(slugs: string[], sources: Uint8Array[], json: string): string;

/**
 * export_svg_sheet(json spec) -> SVG coloré de la tôle.
 */
export function export_svg_sheet(json: string): string;

/**
 * Parse the drawing once. No partial array is returned on a refused child.
 */
export function extract_dxf_parts(bytes: Uint8Array, parts_json: string, tol: number): Array<any>;

/**
 * import_file(bytes, tol) -> JSON ImportResult (détection par signature).
 */
export function import_file(bytes: Uint8Array, tol: number): string;

/**
 * import_file_limited(bytes, tol, max_entities, time_budget_ms) -> JSON
 * `{status:"ok"|"refused", ...}` : l'import du chemin navigateur AVEC ses
 * bornes (lot 2a — plafond d'entités posé avant la décomposition, budget de
 * temps qui ARRÊTE le travail). Le refus porte le nombre d'entités.
 */
export function import_file_limited(bytes: Uint8Array, tol: number, max_entities: number, time_budget_ms: number): string;

/**
 * import_sheet_limited(bytes, tol, max_entities, time_budget_ms) -> JSON
 * `{status:"ok"|"refused", ...}` : la TÔLE importée d'un DXF — tous les
 * contours (anneau extérieur de chaque face bornée du dessin), sans le
 * nettoyage de l'import de pièces. Mêmes bornes et même refus « trop lourd »
 * que `import_file_limited` ; u32 pour le budget (piège #16b).
 */
export function import_sheet_limited(bytes: Uint8Array, tol: number, max_entities: number, time_budget_ms: number): string;

/**
 * import_svg(bytes, tol) -> JSON ImportResult.
 */
export function import_svg(bytes: Uint8Array, tol: number): string;

/**
 * offset_ring(json {ring, distance_mm, segments_per_turn?, time_budget_ms?,
 * keep_voids?}) -> JSON `{ring, pieces, lost_area_mm2, max_shift_mm,
 * applied_distance_mm, voids}` : le contour d'une tôle décalé d'une vraie
 * distance (`nest_import::sheet_offset`), positif vers l'extérieur, négatif vers
 * l'intérieur, toujours du côté sûr (jamais plus grand que le décalage exact).
 * Une coordonnée est un nombre ou une CHAÎNE (exacte au bit près). L'erreur est
 * un code nommé, tel quel dans le message : `offset_bad_input`, `offset_empty`,
 * `offset_enclosed_void`, `offset_too_complex`, `offset_failed`,
 * `sheet_cut_time_budget`.
 */
export function offset_ring(json: string): string;

/**
 * open_holes(json {outer, holes, space_mm}) -> JSON {ring, channels_opened}.
 */
export function open_holes(json: string): string;

/**
 * pinwheel_capacity(json {hole_ring, filler_coords, space_mm, allowed?})
 *   -> JSON {rotations: [...]} — miroir exact de holefill.py (J-085/J-089,
 * trou érodé de space en entier, espacement > space strict).
 */
export function pinwheel_capacity(json: string): string;

/**
 * Pages mémoire wasm courantes (garde-fou du worker géométrie) — même
 * sémantique que nest_wasm::wasm_memory_pages (memory_size, exact).
 */
export function wasm_memory_pages(): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly canonical_dxf: (a: number, b: number, c: number) => [number, number, number, number];
    readonly canonical_dxf_part: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly canonical_dxf_scaled: (a: number, b: number, c: number) => [number, number, number, number];
    readonly compute_report: (a: number, b: number) => [number, number, number, number];
    readonly cut_sheet: (a: number, b: number) => [number, number, number, number];
    readonly export_checked_dxf_sheet: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly export_dxf: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly export_svg_sheet: (a: number, b: number) => [number, number, number, number];
    readonly extract_dxf_parts: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly import_file: (a: number, b: number, c: number) => [number, number, number, number];
    readonly import_file_limited: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly import_sheet_limited: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly import_svg: (a: number, b: number, c: number) => [number, number, number, number];
    readonly offset_ring: (a: number, b: number) => [number, number, number, number];
    readonly open_holes: (a: number, b: number) => [number, number, number, number];
    readonly pinwheel_capacity: (a: number, b: number) => [number, number, number, number];
    readonly wasm_memory_pages: () => number;
    readonly export_dxf_sheet: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
