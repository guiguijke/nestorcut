/**
 * PR4 (flag-gated QA): runs the geometry WASM bundle OFF the main thread.
 * Une seule instantiation, réutilisée (même pattern que engine.worker.js).
 * Protocol (JSON): in {id, op, ...args} -> out {id, ok, result|error}.
 * ops: import_file (bytes as Array — DXF ou SVG, détection par signature) ;
 * open_holes / export_svg_sheet / compute_report (json string) ;
 * export_dxf_sheet (slugs + sources:Array[] + json).
 * J-090 : + canonical_dxf (bytes as Array -> bytes canoniques mm, renvoyés
 * en Array) et pinwheel_capacity (json string) — l'import 100 % client.
 * Lot E1 : + canonical_dxf_scaled (mise à l'échelle du dessin complet) et
 * extract_dxf_parts (les DXF des pièces, vérifiés avant remplacement) — l'« import
 * avancé ». + import_sheet_limited (tôle importée d'un DXF : les contours du
 * dessin, mêmes bornes que import_file_limited) et cut_sheet (json string :
 * la tôle moins ses défauts dessinés). + offset_ring (json string : le contour
 * d'une tôle décalé de la distance au bord). Le worker importe des symboles NOMMÉS :
 * toute op ajoutée ici exige le rebuild du bundle DANS LA MÊME PR (piège AGENTS
 * #33b).
 */
import init, {
    import_file, import_file_limited, import_sheet_limited, cut_sheet, offset_ring, open_holes, export_svg_sheet,
    compute_report,
    export_checked_dxf_sheet, export_dxf,
    canonical_dxf, canonical_dxf_scaled, extract_dxf_parts, pinwheel_capacity,
} from '/geometry/nest_geometry.js'

let ready = null

self.onmessage = async (event) => {
    const { id, op, ...args } = event.data || {}
    try {
        ready = ready || init()
        await ready
        let result
        switch (op) {
            case 'import_file':
                result = import_file(new Uint8Array(args.bytes), args.tol ?? 0.01)
                break
            case 'import_file_limited':
                // Lot 2a : import BORNÉ (plafond d'entités posé avant la
                // décomposition, budget de temps qui arrête le travail).
                // Rend un JSON {status:"ok"|"refused", …} — un refus n'est
                // pas une exception, il porte le nombre d'entités.
                result = import_file_limited(
                    new Uint8Array(args.bytes),
                    args.tol ?? 0.01,
                    args.maxEntities,
                    args.timeBudgetMs,
                )
                break
            case 'import_sheet_limited':
                // Tôle importée : tous les contours du DXF (aucun nettoyage de
                // pièce). Même enveloppe {status:"ok"|"refused", …} que
                // import_file_limited, mêmes bornes.
                result = import_sheet_limited(
                    new Uint8Array(args.bytes),
                    args.tol ?? 0.01,
                    args.maxEntities,
                    args.timeBudgetMs,
                )
                break
            case 'cut_sheet':
                // Tôle moins défauts dessinés ; l'erreur est un code nommé.
                result = cut_sheet(args.json)
                break
            case 'offset_ring':
                // Contour de tôle décalé ; l'erreur est un code nommé.
                result = offset_ring(args.json)
                break
            case 'open_holes':
                result = open_holes(args.json)
                break
            case 'export_svg_sheet':
                result = export_svg_sheet(args.json)
                break
            case 'compute_report':
                result = compute_report(args.json)
                break
            case 'export_dxf_marks':
                // Même écrivain et mêmes transformations que la coupe, pour
                // les seules entités de marquage déjà associées à une pièce.
                result = export_dxf(args.bytes, args.json)
                break
            case 'export_dxf_sheet':
            case 'export_checked_dxf_sheet':
                // slugs: string[] ; sources: bytes[][] (une entrée par slug)
                result = export_checked_dxf_sheet(
                    args.slugs,
                    (args.sources || []).map((b) => new Uint8Array(b)),
                    args.json,
                )
                break
            case 'canonical_dxf':
                // Bytes source (DXF/SVG) -> bytes DXF canoniques mm (renvoyés
                // en Array simple : le structured clone d'Uint8Array passe,
                // mais l'Array uniformise avec les autres ops bytes).
                result = Array.from(canonical_dxf(new Uint8Array(args.bytes), args.tol ?? 0.01))
                break
            case 'canonical_dxf_scaled':
                // Lot E1 : DXF canonique du dessin COMPLET, longueurs × factor.
                result = Array.from(
                    canonical_dxf_scaled(new Uint8Array(args.bytes), args.factor),
                )
                break
            case 'extract_dxf_parts': {
                const extracted = extract_dxf_parts(args.bytes, JSON.stringify(args.parts), args.tol ?? 0.01)
                const children = extracted.map(({ bytes, imported }) => ({ bytes, imported: JSON.parse(imported) }))
                self.postMessage({ id, ok: true, result: children }, children.map(child => child.bytes.buffer))
                return
            }
            case 'pinwheel_capacity':
                result = pinwheel_capacity(args.json)
                break
            default:
                throw new Error(`unknown op ${op}`)
        }
        self.postMessage({ id, ok: true, result })
    } catch (err) {
        self.postMessage({ id, ok: false, error: String(err && err.message ? err.message : err) })
    }
}
