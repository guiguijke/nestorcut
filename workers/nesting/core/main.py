from datetime import datetime
import copy
import sys
import os
import re
from gridfs.errors import NoFile
import io
from pathlib import Path
from worker_common.mongo import db, get_bucket
from core.nesting_input_builder import (
    build_bpp_instance,
    build_engine_config,
    build_item,
    build_spp_instance,
    deterministic_seed,
)
from core.engine import (EngineCancelled, EngineError,
                         item_geometry_message, item_unplaceable_message,
                         too_large_message,
                         original_item_id, parse_item_geometry,
                         thin_items_original, thin_named_count,
                         parse_item_unplaceable,
                         run_engine, thin_parts)
from core.edge import (EdgeCtx, EdgeRefusal, edge_engine_sheets, edge_request_of,
                       edge_shift_mm, edge_too_large_detail, js_deterministic_seed,
                       sheet_frame_of)
from core.holed_polygons import channel_width_for_space, channels_usable, open_holes_with_channels
from core.sheet_stock import (effective_sheets, ordered_layouts, prioritize_alternatives,
                             sheet_bins, solve_stock_variants, tag_and_score)
from core.placement import ResultContainer, Transform, parse_result_containers
from core.metrics import (
    compute_used_sheet_share,
    enrich_offcut,
    largest_empty_rectangle,
    per_class_counts_match,
    per_class_placed_counts,
    per_sheet_metrics,
    report_totals,
    verify_layout,
    verify_raw_spacing,
)
from dxf.dxf_utils import read_dxf
from core.circle_verification import (
    circular_parts_by_item,
    circle_spacing_margin,
    touching_circle_layouts,
    verify_circle_clearance,
    verify_tangent_grid_edges,
)
from core.svg_colored import build_colored_sheet_svg
from ezdxf.document import Drawing
import ezdxf
from ezdxf import xref
import ezdxf.bbox
import math
import io
from ezdxf.math import Matrix44

sys.path.append(str(Path(__file__).parent.parent))

from worker_common.logger import setup_logger
from worker_common.crypto import get_dek, read_gridfs, resolve_polygon_parts, write_gridfs
from worker_common.colors import resolve_part_color
from worker_common.geometry.units import output_scale_and_headers
from worker_common.cut_sources import ExtractionMismatch, extract_cut_parts
from core.cut_styles import cut_source_bytes, restore_cut_styles

valid_dxf_bucket = get_bucket("validDxf")
dxf_result_bucket = get_bucket("nestDxf")
svg_result_bucket = get_bucket("nestSvg")

logger = setup_logger("core_nesting")


class UserFacingError(Exception):
    """Refus dont le message est écrit pour l'utilisateur et peut citer le nom
    de son fichier. Le gestionnaire générique du worker ne journalise que
    `log_message`, jamais ce texte."""

    log_message = "Job refused (message withheld from logs: may name a user file)"


class JobCancelled(Exception):
    """The user cancelled the job while it was being processed. The job doc
    is already finalized (status=cancelled) when this is raised — the daemon
    only needs to refund the charge and move on."""

# Simplification tolerance (mm) applied to part geometry before it is sent
# to the engine. Ornate DXFs come in as 1000-3000-vertex polylines (splines
# flattened at ~0.2mm): every collision check scales with vertex count and
# jagua's own area-ratio simplification is quadratic on top of it. A 0.05mm
# Douglas-Peucker pass cuts the vertex count by ~5x in milliseconds, with a
# deviation far below any real kerf/spacing (result DXFs are rebuilt from
# the ORIGINAL entities, so cutting fidelity is untouched).
SIMPLIFY_MM = float(os.environ.get("NEST_SIMPLIFY_MM", "0.05"))


def _simplify_part(coords, holes):
    """Lightens a part's rings (Douglas-Peucker). Returns (coords, holes)."""
    if SIMPLIFY_MM <= 0:
        return coords, holes
    from shapely.geometry import Polygon
    poly = Polygon(coords, holes)
    simplified = poly.simplify(SIMPLIFY_MM, preserve_topology=True)
    if simplified.is_empty or simplified.geom_type != "Polygon":
        return coords, holes
    new_coords = [[x, y] for x, y in simplified.exterior.coords]
    new_holes = [[[x, y] for x, y in ring.coords] for ring in simplified.interiors]
    if len(new_coords) < len(coords):
        logger.info(
            "Part simplified",
            extra={"before": len(coords), "after": len(new_coords)},
        )
    return new_coords, new_holes


# Marge d'espacement : le contour simplifié passe À L'INTÉRIEUR de la vraie
# pièce, donc l'espacement garanti par le moteur entre contours simplifiés
# est plus petit sur les courbes. Espacement interne = demandé + marge.
SPACING_MARGIN_CAP_MM = 0.12
_FLATTEN_RESERVE_MM = 0.02


def _note_simplification(stats, orig_rings, new_rings):
    """Cumule dans `stats` l'écart max de simplification (distance d'un
    sommet d'origine à l'anneau simplifié) et la présence d'un anneau > 8
    sommets. Anneau inchangé : écart 0."""
    import shapely
    for orig, new in zip(orig_rings, new_rings):
        if len(orig) - 1 > 8:
            stats["curved"] = True
        if len(new) == len(orig):
            continue
        d = shapely.distance(shapely.linearrings(new), shapely.points(orig))
        gap = float(d.max())
        stats["gap"] = max(stats.get("gap", 0.0), gap)
        # Un sommet retiré hors de la ligne = courbe aplatie : réserve
        # d'aplatissement, même sous 8 sommets (arc peu cintré en 3 segments).
        if gap > 1e-9:
            stats["curved"] = True


def spacing_margin(stats, requested):
    """Marge mesurée = 2 x écart max + 0,02 (anneau > 8 sommets ou sommet
    retiré par la simplification), plafonnée à 0,12 ; 0 si l'espacement
    demandé est 0 (contact permis).

    Limite connue : une courbe aplatie en UN SEUL segment n'est pas
    détectable ici (rien ne la distingue d'un côté droit) ; sa perte est
    bornée à 0,02 mm (la tolérance d'aplatissement vaut 0,01 mm de chaque
    côté)."""
    if not (requested and requested > 0):
        return 0.0
    margin = 2 * stats.get("gap", 0.0) + (
        _FLATTEN_RESERVE_MM if stats.get("curved") else 0.0)
    return min(SPACING_MARGIN_CAP_MM, margin)


def user_max_spacing(internal_max, margin, zero_margin=0.0):
    """Espacement maximal qui tient, dit à l'utilisateur : (interne - marge)
    arrondi au centième PAR DÉFAUT. Retourne (valeur, zero_tient). Quand
    la valeur tombe à 0, on ne le propose que si le maximum couvre la
    réserve géométrique encore nécessaire à espacement nul.
    Maximum interne 0 : rien ne tient même sans espacement (False)."""
    internal = float(internal_max or 0)
    if internal <= 0:
        return 0.0, False
    requested = max(0.0, math.floor((internal - float(margin or 0)) * 100 + 1e-9) / 100)
    return requested, requested == 0 and internal >= zero_margin


def _convex_hull_ring(points):
    """E4-a (§8.1) : enveloppe convexe — miroir EXACT de convexHullRing
    (localPayloadBuilder.js) : chaîne monotone d'Andrew, anneau FERMÉ,
    anti-horaire, sommets stricts (colinéaires exclus), départ au sommet
    lexico-minimal (x puis y). Même expression du produit vectoriel que le
    JS — parité des sommets verrouillée à 1e-6 (fixture du dessin du
    collègue). Moins de 3 points distincts : anneau vide."""
    pts = sorted((float(x), float(y)) for x, y in points)
    if len(pts) < 3:
        return []
    distinct = [pts[0]]
    for p in pts[1:]:
        if p != distinct[-1]:
            distinct.append(p)
    if len(distinct) < 3:
        return []

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for p in distinct:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(distinct):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    lower.pop()
    upper.pop()
    ring = lower + upper
    if len(ring) < 3:
        return []
    ring.append(ring[0])
    return [[x, y] for x, y in ring]


def _ring_hull_of(ring):
    """Miroir de ringHullOf (localPayloadBuilder.js) : enveloppe convexe d'un
    anneau, ou None s'il est illisible ou trop petit."""
    if not isinstance(ring, (list, tuple)) or len(ring) < 3:
        return None
    try:
        pts = [(float(p[0]), float(p[1])) for p in ring]
    except (TypeError, ValueError, IndexError):
        return None
    if any(not math.isfinite(x) or not math.isfinite(y) for x, y in pts):
        return None
    hull = _convex_hull_ring(pts)
    return hull if len(hull) >= 4 else None


def _blocks_report(input_items, result_containers):
    """E4-a : décompte blocs/pièces placés (« N blocs (M pièces) », §8.1.3) —
    {} pour un job sans bloc (champ ADDITIF, jamais posé sinon)."""
    if not any(i.get("block") for i in input_items):
        return {}
    by_id = {i["id"]: i for i in input_items}
    placed_blocks = 0
    pieces = 0
    for c in result_containers:
        for t in c.transforms:
            it = by_id.get(getattr(t, "item_id", None))
            if it is None or not it.get("block"):
                continue
            placed_blocks += 1
            pieces += len(it.get("blockParts") or [])
    return {"blocks": {"placed": placed_blocks, "pieces": pieces}}


# Mirror shared/constants/demo.constants.js and server/plugins/4_demoProjectSeed.js.
DEMO_PROJECT_SLUG = "demo"
DEMO_OWNER_ID = "demo"


def _source_owner(job):
    # Only the seeded project shares inputs. Results still belong to the caller.
    return DEMO_OWNER_ID if job["projectSlug"] == DEMO_PROJECT_SLUG else job["ownerId"]


def _source_query(job, file_slug):
    # Scope comes from the claimed job, never from an individual file entry.
    query = {"ownerId": job.get("ownerId"), "projectSlug": job.get("projectSlug"), "slug": file_slug}
    if not all(isinstance(s, str) and s for s in query.values()):
        raise ValueError("File source unavailable")
    if job["projectSlug"] == DEMO_PROJECT_SLUG:
        query.update(ownerId=_source_owner(job), isDemo=True)
    return query


def convert_files_to_input_items(job, dek=None, stats=None):
    """Builds the nesting input items from the project's files.

    The requested gap (`space`) is enforced natively by jagua-rs via
    `min_item_separation` (exact distance, geometry unmodified). Holes
    (interior rings extracted at file processing time) are carried along and
    opened with a hairline channel so the engine nests parts inside cutouts
    natively. Geometry is lightly simplified first (see SIMPLIFY_MM).
    `stats` (dict, optionnel) reçoit l'écart de simplification mesuré
    (voir spacing_margin).
    """
    input_items = []
    id = 0
    for file in job["files"]:
        file_slug = file.get("slug")
        count = file.get("count")
        rotations = file.get("rotations", [0, 90, 180, 270]) or [0.0]  # P-m.1 : [] -> [0] a l'entree

        user_dxf_file = db["user_dxf_files"].find_one(_source_query(job, file_slug))
        if user_dxf_file is None:
            raise ValueError("File source unavailable")
        # Decrypts the enc blob when the file was processed while the vault
        # was enabled; passes legacy plaintext through untouched.
        plogonParts = resolve_polygon_parts(db, user_dxf_file, dek)
        cut_source = {
            "tol": user_dxf_file.get("flattening") or 0.01,
            "parts": [{"coordinates": p["coordinates"], "holes": p.get("holes") or [],
                       "handles": p.get("handles") or []} for p in plogonParts],
        }
        # E4-a (§8.1) : chaque pièce passe par le traitement ORDINAIRE
        # inchangé ; la fiche à PLUSIEURS pièces non éclatées devient ensuite
        # UN item bloc rigide (miroir de localPayloadBuilder.js) ; à une
        # pièce, le chemin historique est rejoué à l'identique.
        processed = []
        for part_index, part in enumerate(plogonParts):
            coords, holes = _simplify_part(
                part.get("coordinates"), part.get("holes") or []
            )
            if stats is not None:
                _note_simplification(
                    stats,
                    [part.get("coordinates")] + list(part.get("holes") or []),
                    [coords] + list(holes),
                )
            processed.append({
                "coords": coords,
                "holes": holes,
                "handles": part.get("handles"),
                # Enveloppe de l'anneau ORIGINAL (avant simplification) : ne sert
                # qu'au payload d'un bloc (miroir de ringHullOf du JS).
                "ring_hull": _ring_hull_of(part.get("coordinates")) if len(plogonParts) > 1 else None,
                # Display color (screen rendering only — never applied to the
                # production DXF). Persisted at import; deterministic fallback
                # for files imported before colors existed.
                "color": resolve_part_color(part, file_slug, part_index),
            })
        if len(processed) > 1:
            # Forme de collision = ENVELOPPE CONVEXE de l'union des contours
            # extérieurs simplifiés, SANS trou ; demande/rotations de la
            # fiche ; handles = union (l'export entités-par-handle transporte
            # tout le dessin sous la même pose, §8.1.2). blockParts : les
            # géométries VRAIES (aire du rapport, SVG, densité live).
            hull = _convex_hull_ring(
                [pt for p in processed for pt in p["coords"]]
            )
            if len(hull) < 4:
                raise Exception(
                    f"File '{file_slug}': degenerate block hull "
                    f"({len(processed)} parts, all points collinear) — "
                    "explode the file into parts first."
                )
            input_items.append({
                'id': id,
                'file_slug': file_slug,
                '_cutSource': cut_source,
                'coords': hull,
                'holes': [],
                'handles': [h for p in processed for h in (p["handles"] or [])],
                'count': count,
                'rotations': rotations,
                'color': processed[0]["color"],
                'block': {'parts': len(processed)},
                'blockParts': [
                    {'coords': p["coords"], 'holes': p["holes"], 'color': p["color"],
                     'ringHull': p["ring_hull"],
                     **({'handles': p["handles"]} if p["handles"] is not None else {})}
                    for p in processed
                ],
                '_blockPartHandles': [p["handles"] for p in processed],
            })
            id += 1
            continue
        for p in processed:
            input_items.append({
                'id': id,
                'file_slug': file_slug,
                '_cutSource': cut_source,
                'coords': p["coords"],
                'holes': p["holes"],
                'handles': p["handles"],
                'count': count,
                'rotations': rotations,
                'color': p["color"],
            })
            id += 1

    return input_items


def adaptive_plateau_patience_sec(time_budget_sec, n_parts, n_vertices, has_holes):
    """J-083 — patience adaptative : on arrête dès que la recherche converge.

    Le plancher historique de 12 s faisait tourner un job trivial (quelques
    pièces, dizaines de sommets) jusqu'au budget mur entier alors qu'il
    converge en ~1 s (« 14 s pour 4 pièces »). La patience est le temps
    d'attente toléré SANS amélioration globale avant de déclarer la
    convergence — le budget mur reste le filet de sécurité anytime :
      - plancher 2 s : même le job le plus simple doit confirmer son plateau
        (ne pas couper sur un creux isolé) ;
      - + charge de sommets placés : les instances denses voient des
        améliorations plus tardives ;
      - + prime trous PROPORTIONNELLE : le remplissage de trous (phase 2)
        améliore tard, mais seulement quand il y a de la matière à remplir —
        un job à 1 trou converge aussi vite qu'un job sans trou ;
      - + densité de pièces, plafonnée ;
      - plafond 30 s, et jamais au-delà du budget mur.
    """
    base = (
        2.0
        + n_vertices / 1500.0
        + (min(3.0, n_parts / 15.0) if has_holes else 0.0)
        + min(6.0, n_parts / 20.0)
    )
    return max(2.0, min(base, 30.0, float(time_budget_sec)))


def save_dxf_result(owner_id, file_name, drawing, dek=None):
    dxf_copy_text_stream = io.StringIO()
    drawing.write(dxf_copy_text_stream)
    dxf_copy_text = dxf_copy_text_stream.getvalue()
    dxf_copy_text_stream.close()

    dxf_copy_bytes = dxf_copy_text.encode('utf-8')

    write_gridfs(dxf_result_bucket, file_name, dxf_copy_bytes, owner_id, dek)

def save_svg_result(owner_id, file_name, transforms, items_by_id, dek=None,
                    bin_width=None, bin_height=None, unit_scale=1.0, unit_attr="mm"):
    # Colored per-part render from the placements + source rings — the
    # production DXF is never recolored, only this on-screen SVG is.
    # bin dims stay in canonical mm; the generator applies unit_scale itself.
    svg_string = build_colored_sheet_svg(
        transforms,
        items_by_id,
        bin_width,
        bin_height,
        unit_scale,
        unit_attr,
    )
    svg_bytes = svg_string.encode('utf-8')
    write_gridfs(svg_result_bucket, file_name, svg_bytes, owner_id, dek)

def build_result_dxf_files(owner_id, slug, result_containers, input_items, add_out_shape=False, space=0, dek=None,
                           output_unit="mm", cut_drawings=None):
    """
    Iterates through containers, builds a combined/transformed DXF for each,
    and saves the result. Returns (dxf_files, svg_files) — the caller is
    responsible for persisting them on the job document.
    """
    print(f"Starting build process for slug: {slug}")

    unit_scale, _, _ = output_scale_and_headers(output_unit)
    unit_attr = "in" if output_unit == "inch" else "mm"

    # O(1) color/ring lookup for the colored SVG render.
    items_by_id = {item["id"]: item for item in input_items}
    if cut_drawings is None:
        cut_drawings = _prepare_cut_drawings(input_items, [(None, slug, result_containers)], owner_id, dek)

    dxf_files = []
    svg_files = []
    for result_container in result_containers:
        dxf_file_name = f"{slug}_part_{result_container.container_id}.dxf"

        new_drawing = build_part(
            result_container.transforms,
            add_out_shape,
            space,
            owner_id,
            dek,
            result_container.bin_width,
            result_container.bin_height,
            output_unit, cut_drawings=cut_drawings,
        )

        logger.info("Saving combined file", extra={"file_name": dxf_file_name})
        save_dxf_result(owner_id, dxf_file_name, new_drawing, dek)
        dxf_files.append(dxf_file_name)

        svg_file_name = f"{slug}_part_{result_container.container_id}.svg"
        save_svg_result(
            owner_id,
            svg_file_name,
            result_container.transforms,
            items_by_id,
            dek,
            result_container.bin_width,
            result_container.bin_height,
            unit_scale,
            unit_attr,
        )
        svg_files.append(svg_file_name)

    return dxf_files, svg_files

def _discard_cut_outputs(job_slug, owner_id):
    """Remove every prior result version of this owner's exact job."""
    for bucket, suffix in ((dxf_result_bucket, "dxf"), (svg_result_bucket, "svg")):
        name = re.compile(rf"^{re.escape(job_slug)}(?:_alt(?:[0-9]+|-[a-zA-Z0-9-]+))?_part_[0-9]+\.{suffix}$")
        for blob in bucket.find({"metadata.ownerId": owner_id, "filename": name}):
            try:
                bucket.delete(blob._id)
            except NoFile:
                pass  # The normal purge can remove an expired job concurrently.


def _prepare_cut_drawings(input_items, export_plans, owner_id, dek):
    """Validate each distinct pose selection once, before writing any sheet."""
    sources = {item["file_slug"]: item.get("_cutSource") for item in input_items}
    requested = {}
    for _, _, containers in export_plans:
        for container in containers:
            for pose in container.transforms:
                # The order of component handles is also the cut order.
                key = tuple(pose.handles or ())
                requested.setdefault(pose.file_slug, {}).setdefault(key, pose.handles or [])

    checked = {}
    for slug, groups in requested.items():
        spec = sources.get(slug)
        if not spec or not spec["parts"]:
            raise ExtractionMismatch("part_extraction_mismatch")
        # validDxf coordinates are already mm. Some historical stored copies
        # retained their source's header; relabel only, never scale the drawing.
        source_doc, _ = get_entities_from_dxf_file(slug, (), owner_id, dek)
        data, styles = cut_source_bytes(source_doc)
        for key, handles in groups.items():
            payloads = extract_cut_parts(data, spec["parts"], spec["tol"], pose_handles=handles)
            entities = [entity for payload in payloads
                        for entity in ezdxf.read(io.StringIO(payload.decode("utf-8"))).modelspace()]
            restore_cut_styles(entities, styles)
            checked[slug, key] = (source_doc, entities)
    return checked


def build_part(transforms, add_out_shape=False, space=0, owner_id=None, dek=None, bin_width=None, bin_height=None,
               output_unit="mm", *, cut_drawings=None):
    """
    Creates a single new DXF drawing by fetching, transforming, and combining
    entities from a list of transform operations. When bin dimensions are
    provided, the sheet boundary is always drawn on a BIN_BOUNDARY layer.

    Placements sharing a verified source selection reuse the original layer
    table and the validated cut entities.
    """

    logger.info("Building part", extra={"add_out_shape": add_out_shape})

    new_doc = ezdxf.new()
    new_msp = new_doc.modelspace()
    added_entities = []

    # All placements of one verified source selection share its source drawings.
    selections = {}
    for transform in transforms:
        key = (transform.file_slug, tuple(transform.handles or ()))
        selections.setdefault(key, []).append(transform)
    for key, file_transforms in selections.items():
        components = (cut_drawings or {}).get(key)
        if not components:
            raise ExtractionMismatch("part_extraction_mismatch")
        source_doc, entities = components
        # The validated fragments carry their entity color and layer. The
        # source layer table also holds BYLAYER color, line type and weight.
        loader = ezdxf.xref.Loader(source_doc, new_doc)
        loader.load_layers(list({entity.dxf.layer for entity in entities}))
        linetypes = {entity.dxf.linetype for entity in entities if entity.dxf.hasattr("linetype")}
        if linetypes:
            loader.load_linetypes(sorted(linetypes))
        loader.execute()
        for transform in file_transforms:
            matrix = Matrix44.z_rotate(transform.angle) * Matrix44.translate(transform.x, transform.y, 0)
            for entity in entities:
                placed = entity.copy()
                placed.transform(matrix)
                new_msp.add_entity(placed)
                added_entities.append(placed)

    if bin_width is not None and bin_height is not None:
        # Sheet boundary — always drawn so the user sees the plate outline in
        # the result, distinct from the parts (blue layer).
        try:
            if "BIN_BOUNDARY" not in new_doc.layers:
                new_doc.layers.new(name="BIN_BOUNDARY", dxfattribs={"color": 5})  # blue
            new_msp.add_lwpolyline(
                [(0, 0), (bin_width, 0), (bin_width, bin_height), (0, bin_height)],
                close=True,
                dxfattribs={"layer": "BIN_BOUNDARY"},
            )
        except Exception as e:
            logger.error("Failed to add bin boundary", extra={"error": e})

    if add_out_shape and added_entities:
        try:
            bbox = ezdxf.bbox.extents(added_entities)
            if bbox.has_data:
                # Create a new layer for the bounding box
                if "OUT_SHAPE" not in new_doc.layers:
                    new_doc.layers.new(name="OUT_SHAPE", dxfattribs={"color": 1}) # Red color

                points = [
                    (bbox.extmin.x - space, bbox.extmin.y - space),
                    (bbox.extmax.x + space, bbox.extmin.y - space),
                    (bbox.extmax.x + space, bbox.extmax.y + space),
                    (bbox.extmin.x - space, bbox.extmax.y + space)
                ]
                new_msp.add_lwpolyline(points, close=True, dxfattribs={"layer": "OUT_SHAPE"})
                logger.info("Added bounding box to layout on layer OUT_SHAPE")
        except Exception as e:
            logger.error("Failed to add bounding box", extra={"error": e})

    # Export boundary: geometry was computed in canonical mm. Scale the whole
    # modelspace (parts, BIN_BOUNDARY, OUT_SHAPE) to the user's output unit —
    # full precision, never rounded — and make the headers agree with the
    # numbers so any CAM reads the file correctly.
    unit_scale, insunits, measurement = output_scale_and_headers(output_unit)
    if unit_scale != 1.0:
        scale_matrix = Matrix44.scale(unit_scale, unit_scale, 1.0)
        for entity in new_msp:
            entity.transform(scale_matrix)
    new_doc.header["$INSUNITS"] = insunits
    new_doc.header["$MEASUREMENT"] = measurement

    return new_doc

dxf_document_cache = {}

def get_entities_from_dxf_file(dxf_file_slug, handles, owner_id=None, dek=None):
    """
    Opens a DXF file and returns the doc object and a list of entities
    matching the given handles.
    """
    key = (owner_id, dxf_file_slug)
    if key in dxf_document_cache:
        doc = dxf_document_cache[key]
    else:
        dxf_bytes = read_gridfs(valid_dxf_bucket, dxf_file_slug, owner_id, dek)
        doc = read_dxf(io.BytesIO(dxf_bytes))
        if doc is None:
            # validDxf a pourtant été écrit par fileprocessing : la relecture
            # en échec est rare, mais sans garde on cache None et on meurt
            # d'un AttributeError inexploitable au premier modelspace().
            raise Exception(
                f"The stored DXF copy for file {dxf_file_slug} could not "
                "be re-read (recovery failed). Re-upload the file."
            )
        dxf_document_cache[key] = doc

    msp = doc.modelspace()

    handle_set = set(handles)

    entities = []
    for entity in msp:
        if entity.dxf.handle in handle_set:
            entities.append(entity)

    return doc, entities

N_ALTERNATIVES_DEFAULT = 3
DEFAULT_TIME_BUDGET_SEC = 45

# Human-readable labels for the live progress shown in the UI while a job runs.
STAGE_LABELS = {
    "preparing": "Preparing geometry",
    "explore": "Exploring layouts",
    "compress": "Compressing layout",
    "bpp-search": "Optimizing sheets",
    "reveal": "Revealing final layouts",
    "building": "Building result files",
}

def part_fits_any_sheet(w, h, sheets, space):
    """Q-1 (audit 2026-08-31 §Q-1) : faisabilité jagua d'une bbox de pièce
    (w, h) sur une des tôles. jagua inflate l'item de space/2 ET déflate le
    conteneur de space/2 (jagua-rs/src/io/import.rs) → la condition réelle
    de placement est w + 2·space ≤ sw (space = 0 : w ≤ sw). L'ancienne
    garde `w + space` laissait passer 8×8 / tôle 10 / space 2 → panique SPP
    « strip-width is running away » (lbf.rs, panic = abort). Miroir exact :
    localPayloadBuilder.js::partFitsAnySheet (piège #49).
    """
    for sheet in sheets:
        sw, sh = float(sheet.get("width")), float(sheet.get("height"))
        if w + 2 * space <= sw + 1e-6 and h + 2 * space <= sh + 1e-6:
            return True
    return False


def nesting_process(doc):
    # P-m.5 (audit 2026-08-31 §P-m.5) : le cache ezdxf ne doit pas survivre
    # au job — le doc du job N restait en RAM pendant tout l'idle du worker
    # (vidé seulement au début du job SUIVANT, dizaines de Mo sur un gros
    # DXF). Le clear d'entrée reste (défense contre un résiduel).
    # P8 (contrôle intermédiaire §5) : le cache de poses de residual suit la
    # même règle — vidé PAR JOB (centaines de Mo retenus sinon pendant des
    # heures dans un worker de longue durée, plafond mémoire homelab 2 Go)
    # ET la clé par id() ne peut pas fuiter d'un job à l'autre.
    from core.residual import _PLACED_CACHE
    try:
        return _nesting_process_impl(doc)
    finally:
        dxf_document_cache.clear()
        _PLACED_CACHE.clear()


def _nesting_process_impl(doc):
    logger.info("Processing nesting", extra={"doc": doc["slug"]})
    dxf_document_cache.clear()

    slug = doc.get("slug")
    params = doc.get("params")
    space = params.get("space") or 0
    allow_rotation = params.get("allowRotation", True)
    add_out_shape = params.get("addOutShape", False)
    # Hole filling switch (UI setting): when off, holed parts stay sealed —
    # the engine sees their plain outer ring, so nothing can be nested inside
    # their cutouts. Default ON for backward compatibility (jobs and clients
    # predating the switch always filled holes).
    fill_holes = bool(params.get("fillHoles", True))
    owner_id = doc.get("ownerId")

    # Sheet types: new multi-sheet format, falling back to the legacy single
    # width/height/sheetCount params.
    sheets = params.get("sheets")
    if not sheets:
        sheets = [{
            "width": params.get("width"),
            "height": params.get("height"),
            "count": params.get("sheetCount"),
        }]

    sheets = effective_sheets(sheets)

    # Time budget (wall-clock cap) and number of alternatives are set
    # server-side at enqueue time based on the owner's tier
    # (params.timeBudgetSec / params.alternativesCount). Defaults cover jobs
    # enqueued before the tiered-compute feature existed.
    time_budget_sec = int(params.get("timeBudgetSec") or DEFAULT_TIME_BUDGET_SEC)
    n_alternatives = max(1, int(params.get("alternativesCount") or N_ALTERNATIVES_DEFAULT))

    # Tier compute: vcores caps the engine's parallelism (server-side value,
    # never the client's), directions picks the layout biases to explore.
    # Defaults: legacy jobs without tier fields get the previous behaviour
    # (engine auto-sizes threads, all directions).
    vcores = max(1, int(params.get("vcores") or 0))
    directions = params.get("directions") or None
    # Unit of the exported result DXF/SVG, written server-side at enqueue
    # from the owner's preference. Legacy jobs have no field -> mm (safe).
    output_unit = params.get("outputUnit") or "mm"

    # Unwrapped DEK when the owner's vault is unlocked, None on the legacy
    # plaintext path. Raises VaultLockedError when files are encrypted but
    # the session expired mid-queue.
    dek = get_dek(db, doc)

    # Map allowRotation boolean to allowed_orientations array (fallback for backward compatibility)
    default_allowed_orientations = [0.0, 90.0, 180.0, 270.0] if allow_rotation else [0.0]

    # Espacement DEMANDÉ (dit à l'utilisateur, jugé par verify_layout) ;
    # `space` devient l'INTERNE = demandé + marge, pour tout le pipeline.
    requested_space = space
    _simpl_stats = {}
    input_items = convert_files_to_input_items(doc, dek, _simpl_stats)
    source_owner = _source_owner(doc)
    circular_parts = {}
    circle_sources_checked = set()

    def _load_circle_sources(item_ids, *, optional=False):
        unchecked = item_ids - circle_sources_checked
        if not unchecked:
            return
        groups = {}
        for item in input_items:
            if item["id"] in unchecked:
                groups.setdefault(item.get("file_slug"), []).append(item)
        for group in groups.values():
            try:
                shapes = circular_parts_by_item(group, lambda slug, handles:
                    get_entities_from_dxf_file(slug, handles, source_owner, dek)[1])
            except Exception:
                if not optional:
                    raise
                # The final verifier retries any source which is actually placed.
                logger.warning("Circle reserve source unavailable")
                continue
            circular_parts.update(shapes)
            circle_sources_checked.update(it["id"] for it in group)

    margin = spacing_margin(_simpl_stats, requested_space)
    zero_margin = 0.0
    if params.get("computeLocation") != "local":
        _load_circle_sources({it["id"] for it in input_items if it.get("count", 0) > 0}, optional=True)
        extent = max((max(float(s["width"]), float(s["height"])) for s in sheets
                      if s.get("count", 0) > 0), default=0.0)
        if circular_parts:
            zero_margin = circle_spacing_margin(circular_parts, spacing_margin(_simpl_stats, 1.0), extent)
            margin = zero_margin + requested_space * (1 / 0.99 - 1)
    space = requested_space + margin

    # Distance au bord (piège 68) : d = e - s. d == 0 (réglage absent ou égal à
    # l'espacement) : RIEN ne change, `engine_sheets` EST `sheets`, aucune clé
    # ajoutée au payload. Sinon le calcul se fait dans le navigateur (le serveur
    # Nuxt route ainsi) et le moteur reçoit une tôle décalée de d.
    requested_edge = edge_request_of(params)
    edge_shift = edge_shift_mm(requested_space, requested_edge)
    engine_sheets = sheets
    if edge_shift != 0:
        if params.get("computeLocation") != "local":
            # Défense : le serveur n'envoie jamais un tel job au calcul serveur.
            information = "Edge distance requires the in-browser computation."
            db["nesting_jobs"].update_one(
                {"slug": slug},
                {
                    "$set": {
                        "placed": 0,
                        "status": "error",
                        "information": information,
                        "finishedAt": datetime.now(),
                        "update_ts": datetime.now(),
                    },
                    "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""},
                },
            )
            raise UserFacingError(information)

        def _user_file_name(file_slug):
            # Nom du fichier de l'utilisateur, jamais l'identifiant interne
            # (à défaut, le slug : comme le constructeur navigateur).
            name = None
            if file_slug:
                try:
                    name = (db["user_dxf_files"].find_one(
                        _source_query(doc, file_slug), {"name": 1}) or {}).get("name")
                except Exception:
                    name = None
            return name or file_slug

        edge_ctx = EdgeCtx(
            sheets, input_items, space - requested_space, requested_space,
            space, default_allowed_orientations, _user_file_name)

        def _refuse_edge(code, detail):
            logger.warning("Edge distance refused", extra={"code": code})
            db["nesting_jobs"].update_one(
                {"slug": slug},
                {
                    "$set": {
                        "placed": 0,
                        "status": "error",
                        "finishedAt": datetime.now(),
                        "update_ts": datetime.now(),
                        "information": code,
                        "edgeDetail": detail,
                    },
                    "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""},
                },
            )
            raise UserFacingError(code)

        try:
            engine_sheets = edge_engine_sheets(edge_ctx, requested_edge, edge_shift)
        except EdgeRefusal as refusal:
            _refuse_edge(refusal.code, refusal.detail)
    # Tôles que le MOTEUR reçoit (décalées à distance au bord réglée, sinon
    # les vraies tôles) : bins, dimensions et coûts les lisent ; `sheets` (les
    # vraies) ne sert qu'aux messages et au repère réel.
    bin_dims = {i: (float(row["width"]), float(row["height"]))
                for i, row in enumerate(engine_sheets)}
    bins, container_map_back, new_bins = sheet_bins(sheets, engine_sheets, edge_shift)
    # bin_dims_engine : clés = ids MOTEUR (0..len(bins)-1), valeurs = dims
    # du format d'origine (identité quand aucun format n'est filtré).
    bin_dims_engine = {
        eid: bin_dims[fid] for eid, fid in container_map_back.items()}

    # ------------------------------------------------------------------
    # Instant feasibility pre-check: an item whose bbox (+ the requested
    # spacing, which the engine enforces on every side) does not fit in ANY
    # sheet in ANY allowed orientation can never be placed. Failing here
    # saves a full (pointless) optimization run and, more importantly, tells
    # the user EXACTLY which part is the problem.
    # ------------------------------------------------------------------
    from shapely.geometry import Polygon as _Polygon
    from shapely.affinity import rotate as _sh_rotate

    def _item_fits(item, sheet_list):
        poly = _Polygon(item.get("coords"), item.get("holes") or [])
        rotations = item.get("rotations", default_allowed_orientations) or [0.0]
        for angle in rotations:
            rotated = _sh_rotate(poly, float(angle), origin=(0, 0)) if angle else poly
            bx = rotated.bounds
            w, h = bx[2] - bx[0], bx[3] - bx[1]
            if part_fits_any_sheet(w, h, sheet_list, space):
                return True
        return False

    # Les tôles MOTEUR décident (à distance au bord réglée, la tôle est plus
    # petite que la vraie).
    unplaceable = []
    failing_items = []
    for item in input_items:
        if not _item_fits(item, engine_sheets):
            poly = _Polygon(item.get("coords"), item.get("holes") or [])
            bx = poly.bounds
            failing_items.append(item)
            unplaceable.append({
                "slug": item.get("file_slug"),
                "width": bx[2] - bx[0],
                "height": bx[3] - bx[1],
                "count": item.get("count"),
            })

    exact_circles = None
    if unplaceable and circular_parts and requested_space == 0 and edge_shift == 0:
        stock = [(b["id"], *bin_dims_engine[b["id"]], b["stock"]) for b in bins]
        layouts = touching_circle_layouts(input_items, circular_parts, stock)
        if layouts:
            exact_circles = {"structural": True, "touchingCircles": True, "self_contained": True,
                             "solution": {"layouts": layouts,
                                          "cost": sum(bins[l["container_id"]]["cost"] for l in layouts)}}
            unplaceable = []
            space = 0.0
            zero_margin = 0.0

    # Distance au bord plus grande que l'espacement : une pièce qui tenait sur
    # la vraie tôle et ne tient plus sur la tôle moteur ne tient pas à CETTE
    # distance au bord. Une pièce trop grande même sans distance au bord garde
    # le refus d'avant (c'est elle qu'il faut changer d'abord).
    if unplaceable and edge_shift > 0:
        if all(_item_fits(item, sheets) for item in failing_items):
            _refuse_edge("edge_too_large",
                         edge_too_large_detail(edge_ctx, requested_edge))

    if unplaceable:
        # Nom du fichier de l'utilisateur, jamais le slug interne.
        for p in unplaceable:
            p["name"] = None
            if p.get("slug"):
                try:
                    p["name"] = (db["user_dxf_files"].find_one(
                        _source_query(doc, p["slug"]), {"name": 1}) or {}).get("name")
                except Exception:
                    p["name"] = None
        message = too_large_message(
            unplaceable, sheets, requested_space, space - requested_space)
        logger.warning("Unplaceable parts detected", extra={
            "unplaceable": [{k: v for k, v in p.items() if k != "name"}
                            for p in unplaceable]})
        db["nesting_jobs"].update_one(
            { "slug": slug },
            {
                "$set": {
                    "placed": 0,
                    "status": "error",
                    "finishedAt": datetime.now(),
                    "update_ts": datetime.now(),
                    "information": message,
                },
                "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""}
            },
        )
        raise UserFacingError(message)

    jaguar_items = []

    # Holed parts are opened to the exterior with a hairline channel so the
    # engine can nest parts inside their cutouts natively (the channel exists
    # only in the collision geometry; result DXFs use the original entities).
    # When the user disabled hole filling, holes stay sealed: the collision
    # geometry is the plain outer ring and cutouts become dead space. The
    # Python-side item['holes'] is kept either way (exact verification and
    # hole-fill metrics still see the true geometry).
    #
    # Sealed-channel guard: jagua inflates items by space/2 on each side, so
    # a channel narrower than `space` is crushed shut — and the crushed ring
    # breaks the engine import (duplicate vertices / empty offset). Opening
    # holes in that case is worse than useless: skip the channel entirely and
    # let the holes go unused, which is the SAFE degradation the docstring of
    # holed_polygons.channel_width_for_space already promises.
    channel_width = channel_width_for_space(space)
    channels_sealed = fill_holes and not channels_usable(space)
    if channels_sealed:
        logger.warning(
            "Spacing seals hole channels — holes stay closed this run",
            extra={"space": space, "channel_width": channel_width},
        )
    has_holes = (
        fill_holes
        and not channels_sealed
        and any(item.get("holes") for item in input_items)
    )

    total_requested_count = 0
    # §19.3 : anneaux de trou BRUTS des items dont les trous sont ouverts
    # par un canal — rempli juste en dessous, au même endroit que
    # l'ouverture.
    raw_holes_by_id = {}
    # A4 : compte demandé PAR item_id (la garde anti-perte par total seul
    # laissait passer doublon + perte compensée).
    requested_by_id = {}
    total_part_area = 0.0
    total_outer_area = 0.0
    # Aire ENVELOPPE (anneaux externes, trous NON déduits) : c'est ce que le
    # placement occupe réellement — le test SPP « tout tient sur une
    # tôle » doit la utiliser, pas l'aire nette (bug démo 2026-08-29 :
    # 24 pièces marines à trous, net 75 % <= 80 % -> SPP forcé à tort,
    # 3 tôles écrasées en 1 seule, chevauchements).
    for item in input_items:
        count = item.get("count")
        # Use per-file rotations if available, otherwise fall back to global setting
        # P-m.1 : liste vide → [0] (plus de liste vide passée au moteur —
        # comportement jagua indéfini sur allowed_orientations vide).
        allowed_orientations = (
            item.get("rotations", default_allowed_orientations) or [0.0]
        )
        shape_coords = item.get("coords")
        if has_holes and item.get("holes"):
            # Channel widened past the separation inflation, otherwise jagua
            # seals it and the holes become unreachable (see holed_polygons).
            shape_coords = open_holes_with_channels(
                shape_coords, item["holes"], channel_width
            )
            # §19.3 : l'anneau d'ORIGINE reste de la matière à la découpe,
            # alors que le polygone ouvert n'a plus de paroi sur la largeur
            # du canal. On le transmet au moteur, qui garde l'embouchure à
            # l'export (clé = id de l'instance résolue, re-mappée plus bas
            # si la réduction J-085 s'applique).
            raw_holes_by_id[item.get("id")] = [
                [(float(x), float(y)) for x, y in ring] for ring in item["holes"]
            ]
        jaguar_item = build_item(item.get("id"), count, shape_coords, allowed_orientations)
        total_requested_count += count
        requested_by_id[item.get("id")] = count
        # E4-a : un bloc compte son AIRE VRAIE (somme des aires nettes de
        # ses pièces, §8.1.3) — jamais celle de l'enveloppe, forme de
        # collision seulement.
        if item.get("blockParts"):
            true_area = sum(
                _Polygon(bp["coords"], bp.get("holes") or []).area
                for bp in item["blockParts"]
            )
        else:
            true_area = _Polygon(item.get("coords"), item.get("holes") or []).area
        total_part_area += true_area * count
        total_outer_area += _Polygon(item.get("coords") or []).area * count
        jaguar_items.append(jaguar_item)

    # Map engine item ids back to (file, part) for the live visualizer:
    # input_items are built sequentially, so the part index is its position
    # within its file's polygonParts.
    # E4-a : un item bloc couvre TOUTES les pièces de sa fiche — l'entrée
    # porte `parts` pour que la vue live dessine chacune sous la même pose.
    part_index_by_id = {}
    per_file_counter = {}
    for item in input_items:
        item_file_slug = item.get("file_slug")
        entry = {
            "slug": item_file_slug,
            "part": per_file_counter.get(item_file_slug, 0),
        }
        if item.get("block"):
            entry["parts"] = item["block"]["parts"]
        part_index_by_id[item["id"]] = entry
        per_file_counter[item_file_slug] = per_file_counter.get(item_file_slug, 0) + 1

    db["nesting_jobs"].update_one(
        {"_id": doc.get("_id")},
        {
            "$set": {
                "requested": total_requested_count,
                "itemMap": [
                    {"id": item_id, **m}
                    for item_id, m in part_index_by_id.items()
                ],
                "update_ts": datetime.now()
            },
        }
    )

    # Live progress for the UI (the results SSE stream polls the job every
    # second). Writes are throttled: Mongo sees at most one update per 2s
    # unless a stage completes.
    import time as _time
    import threading as _threading
    _last_progress_write = [0.0]
    _last_stage = [None]
    _job_started = _time.monotonic()
    # Shared with the heartbeat: the latest stage state, re-written with a
    # fresh elapsed time so the UI timer keeps ticking during long stages
    # where nothing else reports.
    _current_progress = {"stage": "preparing", "done": 0, "total": 1}
    _heartbeat_stop = _threading.Event()

    # Live combinations counter: SPP feeds it with placement evaluations
    # ('evals' events), BPP with SA iterations ('heartbeat' events) — the
    # progress doc carries the sum across workers. Per-worker counters are
    # RUN-scoped: a worker starting a new phase (new engine run) restarts at
    # zero, so the pipeline accumulates deltas into a monotone total.
    _worker_evals = {}
    _worker_evals_offset = {}

    def _record_worker_evals(worker, evals):
        if worker is None:
            return
        prev = _worker_evals.get(worker, 0)
        if evals < prev:
            # New run for this worker: bank the previous run's total.
            _worker_evals_offset[worker] = _worker_evals_offset.get(worker, 0) + prev
        _worker_evals[worker] = evals

    def _total_evals():
        return sum(_worker_evals.values()) + sum(_worker_evals_offset.values())

    def report_progress(stage, done, total, pct=None):
        _current_progress.update({"stage": stage, "done": done, "total": total, "pct": pct})
        now = _time.time()
        # Stage changes are always written immediately — throttling them away
        # made the UI look stuck on the previous stage's final count.
        stage_changed = stage != _last_stage[0]
        if not stage_changed and done < total and now - _last_progress_write[0] < 2.0:
            return
        _last_progress_write[0] = now
        _last_stage[0] = stage
        try:
            db["nesting_jobs"].update_one(
                {"_id": doc.get("_id")},
                {"$set": {
                    "progress": {
                        "stage": stage,
                        "label": STAGE_LABELS.get(stage, stage),
                        "done": done,
                        "total": total,
                        # Ticking seconds prove the worker is alive even on
                        # long stages.
                        "elapsed_sec": int(_time.monotonic() - _job_started),
                        **({"evals": _total_evals()} if _worker_evals else {}),
                    },
                    "update_ts": datetime.now(),
                }},
            )
        except Exception as e:
            logger.warning("Failed to write progress", extra={"error": str(e)})

    def _progress_heartbeat():
        while not _heartbeat_stop.is_set():
            p = dict(_current_progress)
            try:
                # Self-terminating: a daemon thread must never rewrite the
                # progress of a job that already finished or failed (the
                # field is unset on completion).
                current = db["nesting_jobs"].find_one(
                    {"_id": doc.get("_id")}, {"status": 1}
                )
                if not current or current.get("status") != "processing":
                    return
                db["nesting_jobs"].update_one(
                    {"_id": doc.get("_id")},
                    {"$set": {
                        "progress": {
                            "stage": p["stage"],
                            "label": STAGE_LABELS.get(p["stage"], p["stage"]),
                            "done": p["done"],
                            "total": p["total"],
                            "pct": p.get("pct"),
                            "elapsed_sec": int(_time.monotonic() - _job_started),
                            **({"evals": _total_evals()} if _worker_evals else {}),
                        },
                        "update_ts": datetime.now(),
                    }},
                )
            except Exception:
                pass
            _heartbeat_stop.wait(2.0)

    report_progress("preparing", 0, 1)
    _heartbeat_thread = _threading.Thread(target=_progress_heartbeat, daemon=True)
    _heartbeat_thread.start()

    # ------------------------------------------------------------------
    # Mixed stock can share the native walks across two stock cost recipes.
    #   - SPP (single strip = ONE sheet, min used length = max offcut) only
    #     when every requested part plausibly fits on a single sheet;
    #   - otherwise BPP (min sheets over the declared stock) — even with a
    #     single sheet type, since SPP cannot span multiple sheets.
    # The seed is derived from the job payload: runs are reproducible.
    # ------------------------------------------------------------------
    SPP_MAX_AREA_RATIO = float(os.environ.get("NEST_SPP_MAX_AREA_RATIO", "0.80"))
    single_sheet_area = (bin_dims[0][0] * bin_dims[0][1]) if bins else 0.0
    total_stock = (sum(b["stock"] for b in bins) if new_bins is not None
                   else sum(int(s.get("count") or 1) for s in sheets))
    # SPP cannot span sheets. Stock count > 1 is BPP — sauf –X / left seul
    # (l'utilisateur demande une bande, pas un remplissage de stock).
    dirs = params.get("directions") or []
    left_only = isinstance(dirs, (list, tuple)) and list(dirs) == ["left"]
    # Plan 2026-09-05 §1.2a : le choix bande/multi-tôles se fait sur
    # l'aire GONFLÉE par l'espacement (Minkowski) — l'aire nue faisait
    # partir en bande des jobs infaisables à 4 mm (ratio réel 0,92 vu
    # 0,58). Défense en profondeur : le pré-contrôle 422 a déjà refusé
    # en amont ; ici un job « à la limite » part en BPP et livrera une
    # solution partielle propre (unplaced explicite) plutôt qu'une bande
    # hors tôle sans borne (piège #6).
    from core.capacity import (
        capacity_report as _capacity_report,
        inflated_area as _inflated_area,
        sheet_usable_area as _sheet_usable_area,
    )
    cap_parts = [{"coords": it["coords"], "count": it.get("count") or 0,
                  "rotations": it.get("rotations") or default_allowed_orientations}
                 for it in input_items]
    cap_sheets = [{"width": s.get("width"), "height": s.get("height"),
                   "count": int(s["count"] if new_bins is not None else (s.get("count") or 1))}
                  for s in engine_sheets]
    _cap = _capacity_report(cap_parts, cap_sheets, space)
    if _cap and edge_shift == 0:
        # Sortie : l'espacement max suggéré se dit en espacement DEMANDÉ.
        # (À distance au bord réglée, ce levier se calcule à bord fixe : le
        # serveur Nuxt le donne déjà exactement avant l'envoi, on ne le
        # recalcule pas sur la tôle moteur.)
        _cap["maxSpacingForFitMm"], _zero_fits = user_max_spacing(
            _cap["maxSpacingForFitMm"], space - requested_space, zero_margin)
        if _zero_fits:
            _cap["maxSpacingZeroFits"] = True
    # Z2 (vérif 2026-09-05) : défense en profondeur — le 422 de l'API a pu
    # être contourné (job semé directement, une autre route que nest.post).
    # Un job refusé par le pré-contrôle ne part JAMAIS au moteur : statut
    # error + `unfit` structuré (les trois leviers) en < 1 s ; l'exception
    # déclenche le refund côté worker_loop (politique propriétaire :
    # refus pré-contrôle = refund).
    if _cap and _cap.get("refused"):
        _heartbeat_stop.set()
        _unfit = {
            "reason": "capacity",
            "ratio": _cap.get("ratio"),
            "sheetsNeeded": _cap.get("sheetsNeeded"),
            "maxPartsAtSpacing": sum(
                (v or 0) for v in (_cap.get("maxPartsAtSpacing") or {}).values()),
            **({"maxSpacingForFitMm": _cap.get("maxSpacingForFitMm")}
               if edge_shift == 0 else {}),
            **({"maxSpacingZeroFits": True}
               if _cap.get("maxSpacingZeroFits") else {}),
        }
        information = ("This job does not fit the declared sheets at this "
                       "spacing — try adding a sheet, reducing the spacing "
                       "or removing parts.")
        db["nesting_jobs"].update_one(
            {"slug": slug},
            {
                "$set": {
                    "placed": 0,
                    "status": "error",
                    "information": information,
                    "unfit": _unfit,
                    "finishedAt": datetime.now(),
                    "update_ts": datetime.now(),
                },
                "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""},
            },
        )
        logger.info("Job refused by capacity pre-check (deep defense)", extra={
            "slug": slug, "ratio": _unfit["ratio"],
            "sheets_needed": _unfit["sheetsNeeded"]})
        raise Exception(information)
    total_inflated = sum(_inflated_area(it, space) * (it.get("count") or 0)
                          for it in input_items)
    is_spp = (
        len(bins) == 1
        and (new_bins is None or len(sheets) == 1)
        and single_sheet_area > 0
        and total_inflated <= single_sheet_area * SPP_MAX_AREA_RATIO
        and (total_stock == 1 or left_only)
    )

    # Garde #2b, lot J7-a (étude §9.69) : une bande initiale DÉGÉNÉRÉE
    # (aire enveloppe / hauteur ≤ espacement) ne REFUSE plus la tâche —
    # elle la bascule en MULTI-TÔLES (BPP) : le constructif place dans des
    # tôles entières, il n'a pas de bande à initialiser puis déflater de
    # space/2. C'est le cas d'une PIÈCE SEULE petite sur une grande tôle
    # (mesuré : 1 000 × 1 250 au kerf 1,5 ⇒ espacement 4, toute pièce de
    # moins de 5 000 mm² était refusée, et « ajoutez du stock » était sans
    # effet — le mode bande reste bande tant que la direction est gauche
    # seule). Décision de PAYLOAD : moteur, wasm et benchmarks intacts.
    # La bascule se déclenche EXACTEMENT sur la condition qui refusait
    # avant : tout job qui passait garde un payload identique. Miroir
    # exact de localPayloadBuilder.js.
    if is_spp and space > 0 and total_outer_area / bin_dims[0][1] <= space:
        is_spp = False

    problem_type = "spp" if is_spp else "bpp"
    # Distance au bord : le navigateur garde la graine du payload serveur et
    # nomme l'instance 'nest2d' ; le chemin sans bord ne bouge pas d'un bit.
    instance_name = slug if edge_shift == 0 else "nest2d"
    logger.info(
        "Problem type selected",
        extra={
            "problem_type": problem_type,
            "total_part_area": round(total_part_area),
            "total_outer_area": round(total_outer_area),
            "total_inflated_area": round(total_inflated),
            "capacity_ratio": (_cap or {}).get("ratio"),
            "single_sheet_area": single_sheet_area,
            "area_ratio": round(total_part_area / single_sheet_area, 3) if single_sheet_area else None,
        },
    )

    if is_spp:
        instance = build_spp_instance(
            jaguar_items, bin_dims[0][0], bin_dims[0][1], name=instance_name
        )
        max_strip_width = bin_dims[0][0]
    else:
        instance = build_bpp_instance(jaguar_items, bins, name=instance_name)
        max_strip_width = None

    # Distance au bord : repère RÉEL de chaque conteneur moteur (une seule
    # entrée en bande ; sinon un par tôle active, dans l'ordre moteur). Rempli
    # seulement à d != 0 ; une pose moteur (x, y) vaut (x + d, y + d) réel.
    sheet_frames = None
    if edge_shift != 0:
        if is_spp:
            sheet_frames = [sheet_frame_of(sheets[0])]
        else:
            sheet_frames = [sheet_frame_of(sheets[fid])
                            for _eid, fid in sorted(container_map_back.items())]

    # D-MOT-16 : trous d'abord (SPP et BPP, pièces mixtes). Packer générique
    # + repli J-085 (1 hôte + 1 filler, pinwheel 4/4) si le packer lève,
    # dépasse son budget ou score moins bien. Hôtes avec au moins un filler
    # → trous FERMÉS (piège #3b). Ids RÉINDEXÉS 0..n-1 (piège #3b).
    meta = None
    solve_instance = instance
    if has_holes:
        from core.holefill import plan_hole_fills, reduce_for_solve
        packs = plan_hole_fills(input_items, space)
        if packs:
            meta, reduced = reduce_for_solve(input_items, jaguar_items, packs, space)
            if reduced:
                if is_spp:
                    solve_instance = build_spp_instance(
                        reduced, bin_dims[0][0], bin_dims[0][1], name=instance_name
                    )
                else:
                    solve_instance = build_bpp_instance(reduced, bins, name=instance_name)
            else:
                meta = None

    # §19.3 : la garde du moteur indexe par l'id de l'instance RÉSOLUE. Si
    # la réduction J-085 a réindexé (meta.idMap : nouvel id -> id d'origine),
    # les clés suivent — sinon un trou serait gardé sur la mauvaise pièce
    # (piège #3b).
    engine_raw_holes = raw_holes_by_id
    if meta and isinstance(meta.get("idMap"), list):
        # Un hôte PRÉ-REMPLI par la réduction est résolu TROUS FERMÉS
        # (piège #3b : `reduce_for_solve` remplace sa forme par l'anneau
        # externe simple). Il n'a donc pas de canal, et lui attacher des
        # anneaux bruts ferait garder une paroi que le moteur voit déjà
        # comme de la matière. On les exclut.
        closed = {p["hostId"] for p in (packs or []) if p.get("fills")}
        engine_raw_holes = {}
        for new_id, old_id in enumerate(meta["idMap"]):
            if old_id in closed:
                continue
            rings = raw_holes_by_id.get(old_id)
            if rings:
                engine_raw_holes[new_id] = rings

    _seed_payload = {
        "instance": solve_instance,
        "space": space,
        "budget": time_budget_sec,
    }
    # À distance au bord : graine à la convention du navigateur (JSON.stringify,
    # 80 et non 80.0) pour que le même job donne les mêmes poses des deux côtés.
    seed = (deterministic_seed(_seed_payload) if edge_shift == 0
            else js_deterministic_seed(_seed_payload))

    # D-PAY-12 : la recherche BPP fait toujours QUALITY_WALKS (8) walks
    # jusqu'au plateau. vcores = concurrence rayon seulement (Free 1,
    # Unlimited 4, Pro 8) — même résultat, plus lent. SPP garde un
    # multi-start plancher 3 (une classe directionnelle par walk) ; le
    # separator interne reste à 3 threads, borné par RAYON_NUM_THREADS.
    # vcores == 0 : job legacy, le moteur dimensionne sur les CPU hôte.
    QUALITY_WALKS = 8
    search_walks = int(params.get("walks") or params.get("browser_walks") or QUALITY_WALKS)
    rayon_threads = None
    if vcores:
        n_workers = search_walks if not is_spp else max(3, vcores // 3)
        rayon_threads = max(1, int(vcores))
    else:
        n_workers = None
    separator_workers = None
    if params.get("computeLocation") == "local":
        # J-083 (profil navigateur mono-walk, cf. #14c) : wasm n'a AUCUN
        # thread OS — le multi-start et le parallélisme du separator y sont
        # SÉQUENTIELS : chaque walk ajouté multiplie le temps mur sans gain
        # de qualité sur un budget de 13 s. Le solve navigateur = 1 walk,
        # 1 separator, comme le profil démo.
        n_workers = 1
        separator_workers = 1
    # Plateau stop (J-083, adaptatif) : on arrête les walks dès que la
    # recherche converge au lieu de brûler le budget mur. La patience suit la
    # taille de l'instance (sommets placés, trous, pièces) — un job trivial
    # confirme son plateau en 2-4 s, une instance dense garde de la marge
    # pour les améliorations tardives ; le budget mur reste le plafond.
    placed_vertices = sum(
        (len(item.get("coords") or []) + sum(len(h) for h in (item.get("holes") or [])))
        * (item.get("count") or 1)
        for item in input_items
    )
    plateau_patience_sec = adaptive_plateau_patience_sec(
        time_budget_sec, total_requested_count, placed_vertices, has_holes
    )

    # AB1 (L2-bis) : bras A/B de la règle P3 par env worker (sans rebuild).
    # Absent → défauts du moteur (k=3, plancher 30).
    _sa_stop_k = os.environ.get("NEST_SA_STOP_K")
    _sa_stop_floor = os.environ.get("NEST_SA_STOP_FLOOR")
    engine_config = build_engine_config(
        time_budget_sec,
        seed,
        n_alternatives,
        min_separation=space,
        has_holes=has_holes,
        max_strip_width=max_strip_width,
        n_workers=n_workers,
        biases=directions,
        plateau_patience_sec=plateau_patience_sec,
        separator_workers=separator_workers,
        sa_stop_k=int(_sa_stop_k) if _sa_stop_k is not None else None,
        sa_stop_floor=int(_sa_stop_floor) if _sa_stop_floor is not None else None,
        raw_holes=engine_raw_holes,
    )

    # Surface the effective compute profile on the job doc: the frontend
    # animates the vcores at work during the solve.
    try:
        db["nesting_jobs"].update_one(
            {"_id": doc.get("_id")},
            {"$set": {
                "compute": {
                    "vcores": vcores or None,
                    "workers": n_workers,
                    "walks": search_walks,
                    "concurrency": rayon_threads,
                    "directions": directions,
                },
                "update_ts": datetime.now(),
            }},
        )
    except Exception as e:
        logger.warning("Failed to write compute profile", extra={"error": str(e)})

    # Phase 2 (flag-gated local compute): the worker only PREPARES the exact
    # engine payload (same instance building, hole channels, SPP/BPP choice,
    # deterministic seed as a server solve) and stops here — the browser runs
    # the WASM engine on it and POSTs the result back (or reports failure,
    # which refunds the consumed quota). run_engine is never called and no
    # compute-pool token is acquired for a local job.
    if params.get("computeLocation") == "local":
        _heartbeat_stop.set()
        # J-082: the browser builds the colored SVG / report / DXF exports
        # ITSELF (geometry bundle) and must produce byte-identical artifacts
        # to the server path. It therefore needs the SAME per-item data the
        # server finalization uses (parse_result_containers -> transforms +
        # input_items -> geometry): clean coords+holes (the engine instance
        # only carries the channel-opened rings), display color, source file
        # slug and DXF entity handles (exports copy entities BY HANDLE).
        # Input data only (server -> client, already uploaded by the owner):
        # the J-077 claim is about OUTGOING geometry, unchanged.
        payload_parts = [
            {
                "id": item["id"],
                "file_slug": item.get("file_slug"),
                "handles": item.get("handles") or [],
                "color": item.get("color"),
                "coords": item.get("coords"),
                "holes": item.get("holes") or [],
                "count": item.get("count") or 0,
                # D4 (audit 2026-09-03) : rotations de la PART, pas de
                # l'instance réduite — le miroir JS attribuait à un hôte
                # les rotations d'un autre item dès que la classe fan
                # était absorbée (idMap non identité).
                "rotations": item.get("rotations")
                    or default_allowed_orientations or [0.0],
                **({"block": item["block"], "blockParts": item["blockParts"]}
                   if item.get("block") else {}),
            }
            for item in input_items
        ]
        db["nesting_jobs"].update_one(
            {"_id": doc.get("_id")},
            {
                "$set": {
                    "status": "awaiting_local",
                    "localPayload": {
                        "problem": problem_type,
                        "instance": solve_instance,
                        # J-085 : le navigateur résout l'instance réduite puis
                        # rattache les fillers en pinwheel (miroir du serveur).
                        "meta": meta,
                        "engineConfig": engine_config,
                        # Espacement DEMANDÉ (engineConfig porte l'interne) :
                        # le navigateur y juge sa vérification.
                        "requestedSpace": requested_space,
                        "parts": payload_parts,
                        "cutSources": {item["file_slug"]: item["_cutSource"] for item in input_items
                                       if item.get("_cutSource")},
                        # Distance au bord (d != 0 seulement, aucune clé sinon) :
                        # bord DEMANDÉ, décalage moteur d et repère réel de
                        # chaque conteneur moteur.
                        **({"requestedEdge": requested_edge,
                            "edgeShift": edge_shift,
                            "sheetFrames": sheet_frames} if edge_shift != 0 else {}),
                        **({"containerMapBack": list(map(list, container_map_back.items()))}
                           if (edge_shift or new_bins is not None)
                           and list(container_map_back.values()) != list(range(len(sheets))) else {}),
                        **({"stockPriority": {"unlimitedBins": sorted(new_bins)}}
                           if new_bins is not None else {}),
                        # D7 (audit 2026-09-03) : gate de trou identique au
                        # serveur — le navigateur remplissait les trous sur
                        # un payload préparé trous fermés (space > 2,4 :
                        # canneaux scellés) alors que le serveur ne le
                        # fait pas.
                        "hasHoles": bool(has_holes),
                        "fillHoles": bool(fill_holes and not channels_sealed),
                        # J-082: the client's DXF export must match the server
                        # byte-for-byte — same unit headers, same sheet outline
                        # option (both come from the job params server-side).
                        "outputUnit": output_unit,
                        "addOutShape": add_out_shape,
                        # D-PAY-12 : walks = recherche (qualité, identique
                        # pour tous) ; concurrency = vitesse (tier / démo).
                        "walks": int(params.get("browser_walks") or 8),
                        "concurrency": int(params.get("browser_concurrency") or params.get("vcores") or 1),
                    },
                    "update_ts": datetime.now(),
                },
                "$unset": {"progress": ""},
            },
        )
        logger.info("Job routed to local (browser) compute", extra={"slug": slug, "problem_type": problem_type})
        return

    # Live layout snapshots for the visualizer: the engine streams placed
    # item positions ~2Hz per worker; we persist the latest one (throttled)
    # on the job doc, the SSE stream pushes it to the browser.
    # P2 (audit perf 2026-09-05) : la décoration (decorate_live_items →
    # apply_hole_fill, ~0,5 s CPU par frame) et l'écriture Mongo quittent
    # le thread lecteur de stdout du moteur — elles y volaient un demi-cœur
    # aux walks (17 s CPU pour 40 s de solve). Un thread décorateur unique
    # consomme la DERNIÈRE frame déposée (coalescing drop-stale) et écrit
    # au plus 1×/s ; les frames intermédiaires sont abandonnées (vue live
    # de progression, pas un contrat).
    from core.livedeco import LiveDecorator
    _last_live_write = [0.0]

    def _enqueue_live(event):
        _live_decorator.submit(event)

    def _stop_live_decorator():
        _live_decorator.stop(timeout=5.0)

    def report_live_layout(event):
        now = _time.time()
        stage = event.get("stage", "")
        # Stage changes always pass (they mark phase transitions), otherwise
        # one write per 1s max (P2 : la décoration coûte ~0,5 s CPU, 1 Hz
        # suffit à la vue live).
        if stage == _current_progress.get("stage") and now - _last_live_write[0] < 1.0:
            return
        _last_live_write[0] = now
        try:
            items = event.get("items", [])
            if meta and items:
                # J-085 : l'instance résolue est réindexée — la vue live
                # (itemMap, ids d'origine) ne connaît que les ids d'origine.
                id_map = meta["idMap"]
                items = [
                    [id_map[i[0]] if isinstance(i[0], int) and 0 <= i[0] < len(id_map) else i[0], *i[1:]]
                    for i in items
                ]
            sheet_pairs = [[float(s.get("width")), float(s.get("height"))] for s in sheets]
            # Densité : seuls les formats réellement en stock comptent (les
            # formats à 0 tôle sont filtrés du moteur).
            density_pairs = [
                p for s, p in zip(sheets, sheet_pairs)
                if int(s.get("count") or 0) > 0
            ] or sheet_pairs
            live_dims = None
            if new_bins is not None and not is_spp:
                # The second value in a placement is a sheet ordinal, not a format ID.
                # Old binaries cannot identify a mixed-format search frame.
                ids = event.get("container_ids")
                if not isinstance(ids, list) or any(eid not in container_map_back for eid in ids):
                    return
                order = sorted(range(len(ids)), key=lambda rank: ids[rank] in new_bins)
                rank_of = {old: rank for rank, old in enumerate(order)}
                sheet_pairs = [sheet_pairs[container_map_back[ids[old]]] for old in order]
                density_pairs = sheet_pairs
                live_dims = dict(enumerate(sheet_pairs))
                items = [[pi[0], rank_of[pi[1]], *pi[2:]] for pi in items]
            holes_filled = 0
            # Même sans meta ni trous, on repasse par decorate_live_items :
            # il ne fait alors que mesurer la densité (aire des pièces /
            # aire des tôles), le chiffre que montre aussi le résultat. La
            # densité brute du moteur (pièces / bande) ne sort jamais.
            density = None
            if items:
                from core.holefill import decorate_live_items
                # AA4 (vérif L1 2026-09-05) : PAS d'apply_hole_fill en live —
                # chaque frame refaisait tout le remplissage (100 hôtes) pour
                # 0,19 cœur consommé. On ne garde que l'expansion des fans
                # (transform de poses locales, ~10 ms) : la vue live montre
                # les hôtes non remplis, le remplissage apparaît au résultat
                # final. La densité mesurée reste calculée.
                items, live_stats = decorate_live_items(
                    items, input_items, space,
                    meta=meta,
                    apply_fill=False,
                    sheets=density_pairs,
                    bin_dims=live_dims,
                )
                holes_filled = live_stats.get("holesFilled") or 0
                if live_stats.get("density") is not None:
                    density = live_stats["density"]
            live = {
                "stage": stage,
                "worker": event.get("worker"),
                "bias": event.get("bias"),
                "feasible": event.get("feasible"),
                "strip_width": event.get("strip_width"),
                # Phase 2 (frames remappées) : hauteur utilisée dans le
                # repère original — critère secondaire du champion live
                # (miroir du merge SPP), sinon la compaction de hauteur
                # reste invisible de la vue.
                "used_height": event.get("used_height"),
                "density": density,
                # Marque la densité comme MESURÉE (pièces / tôles) : un
                # client récent n'affiche pas une frame d'un ancien worker,
                # dont la densité est celle du moteur (pièces / bande).
                "densityMeasured": True,
                "bins": event.get("bins"),
                "unplaced": event.get("unplaced"),
                "remnant": event.get("remnant"),
                "holesFilled": holes_filled,
                "elapsed_ms": event.get("elapsed_ms"),
                # Sheet frame(s) so the browser can draw the sheet(s).
                "sheets": sheet_pairs,
                "isSpp": is_spp,
                "items": items,
            }
            db["nesting_jobs"].update_one(
                {"_id": doc.get("_id")},
                {"$set": {"liveLayout": live, "update_ts": datetime.now()}},
            )
        except Exception as e:
            logger.warning("Failed to write live layout", extra={"error": str(e)})

    # AA5 (vérif L1 2026-09-05) : mécanique extraite dans core/livedeco.py —
    # arrêt SÛR testé unitairement (drapeau d'abord : une frame en attente à
    # l'arrêt est abandonnée, jamais décorée après finalisation ; l'ancien
    # put_nowait(None) sur file pleine perdait le sentinel → join(5) mort
    # + thread bloqué sur get() = fuite d'un thread par job). Instancié
    # ICI : report_live_layout doit exister (référence directe).
    _live_decorator = LiveDecorator(report_live_layout)

    # Lot E2 : les items dont le gonflement d'import a pris le repli — des
    # pieces dont des traits sont plus fins que l'espacement demande. Le job
    # est livre (c'est tout le lot E0) ; l'utilisateur doit pouvoir le lire.
    thin_items_seen = []

    def _on_engine_event(event):
        etype = event.get("type")
        if etype == "import" and event.get("kind") == "thin_items":
            # Ids RÉDUITS (J-085) -> ids d'origine, comme l'erreur d'item.
            for original in thin_items_original(event.get("items"), meta):
                if original not in thin_items_seen:
                    thin_items_seen.append(original)
            return
        if etype == "layout":
            # P2 : jamais de travail lourd sur le thread lecteur de stdout —
            # dépôt coalescé, le décorateur s'en charge.
            _enqueue_live(event)
        elif etype == "evals":
            _record_worker_evals(event.get("worker"), event.get("evals") or 0)
        elif etype in ("progress", "heartbeat"):
            if etype == "heartbeat" and event.get("iterations") is not None:
                _record_worker_evals(event.get("worker"), event["iterations"])
            stage = event.get("stage", "explore")
            # Real percentage: the engine reports its elapsed seconds and we
            # know the time budget it was given (it stops by itself at 100%).
            elapsed = int(event.get("elapsed_sec") or 0)
            pct = min(99, round(elapsed / max(1, time_budget_sec) * 100))
            report_progress(stage, elapsed, time_budget_sec, pct)

    # Cancellation: the API sets cancelRequested on the job doc when the user
    # aborts. The engine driver polls this (~1s); reads are cached 2s.
    _cancel_state = {"flag": False, "checked": 0.0}

    def should_cancel():
        now = _time.time()
        if now - _cancel_state["checked"] < 2.0:
            return _cancel_state["flag"]
        _cancel_state["checked"] = now
        try:
            current = db["nesting_jobs"].find_one(
                {"_id": doc.get("_id")}, {"cancelRequested": 1}
            )
            # A vanished job doc means the account was deleted mid-run
            # (delete.js removes the job right after flagging it): stop, or
            # the run would finish and write GridFS blobs owned by a gone
            # user (ownerId = local:<email> for e-mail accounts).
            _cancel_state["flag"] = current is None or bool(current.get("cancelRequested"))
        except Exception:
            pass
        return _cancel_state["flag"]

    def _finalize_cancelled():
        """Finalisation d'annulation partagée : solve principal ET pass
        structurel (ses sous-solves de zones lèvent aussi
        EngineCancelled). Statut cancelled + nettoyage des champs
        éphémères ; le refund passe par JobCancelled côté worker_loop."""
        _heartbeat_stop.set()
        db["nesting_jobs"].update_one(
            { "slug": slug },
            {
                "$set": {
                    "status": "cancelled",
                    "information": "Nesting cancelled by user.",
                    "finishedAt": datetime.now(),
                    "update_ts": datetime.now(),
                },
                "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""}
            },
        )

    try:
        _live_decorator.start()
        solve_started = _time.monotonic()

        def solve(inst, config, worker_offset=0):
            elapsed_offset = int(_time.monotonic() - solve_started)

            def on_variant_event(event):
                event = dict(event)
                if event.get("worker") is not None:
                    event["worker"] += worker_offset
                if event.get("elapsed_sec") is not None:
                    event["elapsed_sec"] += elapsed_offset
                if event.get("elapsed_ms") is not None:
                    event["elapsed_ms"] += 1000 * elapsed_offset
                _on_engine_event(event)

            return run_engine(inst, config, problem_type,
                              on_event=on_variant_event if worker_offset else _on_engine_event,
                              should_cancel=should_cancel, rayon_threads=rayon_threads)

        engine_alternatives = ([exact_circles] if exact_circles else
                               solve_stock_variants(solve_instance, engine_config, new_bins, solve))
    except EngineCancelled:
        _finalize_cancelled()
        raise JobCancelled(slug)
    except Exception as e:
        _heartbeat_stop.set()
        # Surface the real failure reason when we have one (geometry rejected
        # at import, engine crash, timeout…) — the generic message tells the
        # user nothing actionable.
        detail = str(e)
        unfit = None
        item_geometry = None
        # Lot E0 : le moteur a refuse la geometrie d'UN item. On nomme le
        # fichier et le rang de la piece — « Nesting failed: item_geometry:7:
        # Simple polygon contains intersecting edges » n'aide personne.
        _item_id = parse_item_geometry(detail)
        # Lot A : meme nommage quand le moteur ne trouve de place pour une
        # piece nulle part (piece a la cote exacte de la tole).
        _unplaceable_id = (parse_item_unplaceable(detail)
                           if _item_id is None else None)
        if _item_id is not None or _unplaceable_id is not None:
            _named_id = _item_id if _item_id is not None else _unplaceable_id
            # Le moteur nomme l'id de l'instance RESOLUE : id reduit si la
            # reduction J-085 a reindexe (meta.idMap), a remettre en id d'origine.
            _named_id = original_item_id(_named_id, meta)
            _target = part_index_by_id.get(_named_id) or {}
            _fname = None
            if _target.get("slug"):
                _fdoc = db["user_dxf_files"].find_one(
                    _source_query(doc, _target["slug"]), {"name": 1}) or {}
                _fname = _fdoc.get("name")
            _message = (item_geometry_message if _item_id is not None
                        else item_unplaceable_message)
            information, item_geometry = _message(_named_id, _target, _fname)
        elif "no feasible solution" in detail:
            # Plan 2026-09-05 §1.2b : infaisabilité moteur → information
            # ACTIONNABLE + champ structuré `unfit` (les trois leviers).
            # best_strip_width quand le moteur bande le fournit.
            import re as _re
            m = _re.search(r"narrowest strip ([\d.]+) exceeds limit ([\d.]+)", detail)
            unfit = {"reason": "strip"}
            if m:
                best_w = float(m.group(1))
                unfit["bestStripWidthMm"] = round(best_w, 1)
                unfit["sheetsNeeded"] = max(
                    2, math.ceil(best_w / max(1.0, bin_dims[0][0])))
            if _cap:
                unfit.update({
                    "ratio": _cap.get("ratio"),
                    "sheetsNeeded": unfit.get("sheetsNeeded")
                        or _cap.get("sheetsNeeded"),
                    "maxPartsAtSpacing": sum(
                        (v or 0) for v in (_cap.get("maxPartsAtSpacing")
                                           or {}).values()),
                    "maxSpacingForFitMm": _cap.get("maxSpacingForFitMm"),
                    **({"maxSpacingZeroFits": True}
                       if _cap.get("maxSpacingZeroFits") else {}),
                })
            information = ("This job does not fit the declared sheets at this "
                           "spacing — try adding a sheet, reducing the spacing "
                           "or removing parts.")
        else:
            information = f"Nesting failed: {detail[:400]}"
        update = {
            "placed": 0,
            "status": "error",
            "finishedAt": datetime.now(),
            "update_ts": datetime.now(),
            "information": information
        }
        if unfit:
            update["unfit"] = unfit
        if item_geometry:
            # Champ ADDITIF (piege #19b) : les anciens jobs n'en ont pas.
            update["itemGeometry"] = item_geometry
        db["nesting_jobs"].update_one(
            { "slug": slug },
            {
                "$set": update,
                "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""}
            },
        )
        raise UserFacingError(information) from e
    finally:
        # P2 : flush de la dernière frame live puis arrêt du décorateur,
        # sur tous les chemins (succès, annulation, erreur).
        _stop_live_decorator()

    # Pass structurel (grille canonique) — SPP mono-tôle : item rectangulaire
    # dominant + petites pièces. Le solveur minimise la largeur et est
    # indifférent à la FORME (piège #14e) : à faible espacement il gagne
    # quelques mm en quinconçant les gros pavés AVEC les petites pièces
    # (52 « colonnes » échelonnées, fans éclatés — mesuré 2026-08-28 sur
    # 100 carrés + 800 fans à 0,1 mm). Ce pass construit la grille canonique
    # (colonnes exactes + zones denses pour les petites pièces) et remplace
    # le rang 0 si elle reste à STRUCT_TOL de la largeur moteur. Tout échec
    # est silencieux : le résultat moteur est livré tel quel.
    if is_spp and engine_alternatives:
        try:
            from core.structure import (
                STRUCT_TOL, build_structural_layout, detect_structural_case,
                layout_used_extent,
            )
            orig_by_id = {it["id"]: it for it in input_items}

            def _geom_of(item_id):
                # Vue ORIGINALE (ids d'input_items) : la détection et les
                # zones travaillent sur les quantités COMPLÈTES — la pré-passe
                # « trous d'abord » (J-085) a pu extraire toute la classe
                # petite (constat 2026-08-29 : instance réduite à 1 classe →
                # la grille ne se déclenchait jamais à demande exacte).
                # P-m.1 : rotations absentes → quarts de tour (rétrocompat),
                # liste VIDE → [0] (normalisée à l'entrée job ; jobs legacy).
                it = orig_by_id.get(item_id) or {}
                rots = it.get("rotations")
                if rots is None:
                    rots = [0.0, 90.0, 180.0, 270.0]
                elif not rots:
                    rots = [0.0]
                geom = {
                    "coords": it.get("coords") or [],
                    "rotations": rots,
                }
                # E4-a : drapeau bloc pour detect_structural_case (§8.1.4).
                if it.get("block"):
                    geom["block"] = it["block"]
                return geom

            orig_items = [{"id": it["id"], "demand": int(it.get("count") or 0)}
                          for it in input_items]
            total_area = sum(
                _Polygon(it.get("coords") or []).area * int(it.get("count") or 0)
                for it in input_items
            )
            case = detect_structural_case(orig_items, _geom_of, total_area)
            if case:
                # Objectif de la grille : −Y NATIF si le job ne demande QUE
                # bottom (la grille doit répondre à la question posée — une
                # grille compactée en X sur un job −Y utilise toute la
                # hauteur, hors-sujet) ; −X sinon (la grille est la version
                # « propre » de la classe left). Mixed SEUL : pas de grille —
                # l'objectif « bras équilibrés » (J-088) n'a pas de layout
                # rectangulaire canonique, la classe moteur Balanced fait
                # ce travail mieux qu'un forçage hors-classe.
                dirs_list = list(directions or [])
                if dirs_list == ["balanced"]:
                    struct_objective = None
                elif dirs_list == ["bottom"]:
                    struct_objective = "y"
                else:
                    struct_objective = "x"

                def _zone_solver(count, strip_h, max_w, budget_sec,
                                 transposed=False):
                    # Sous-solve moteur « petites pièces seules » : la bande
                    # SPP n'a pas de borne dure (piège #6), la largeur
                    # réellement utilisée est re-mesurée par l'appelant.
                    # transposed : coords tournées (x,y)→(y,−x), map-back
                    # chez l'appelant (bande du haut de la grille −Y).
                    small_coords = case["small"]["coords"]
                    if transposed:
                        small_coords = [[y, -x] for x, y in small_coords]
                    zone_item = build_item(
                        0, count, small_coords,
                        case["small"]["rotations"],
                    )
                    zone_inst = build_spp_instance(
                        [zone_item], max_w, strip_h, name=f"{slug}-zone",
                    )
                    zone_cfg = build_engine_config(
                        budget_sec, deterministic_seed({"zone": zone_inst}), 1,
                        min_separation=space, has_holes=True,
                        max_strip_width=max_w, n_workers=3, biases=["left"],
                        plateau_patience_sec=4.0,
                    )
                    zone_cfg["live_events"] = False
                    try:
                        zone_alts = run_engine(
                            zone_inst, zone_cfg, "spp",
                            should_cancel=should_cancel, rayon_threads=3,
                        )
                    except EngineError:
                        # Zone saturée pour ce compte (bande sans borne dure
                        # mais directions mode jette les runs hors largeur) :
                        # None = signal « réduire la demande » pour la boucle
                        # de repli de _zone_solve.
                        return None
                    return zone_alts[0]["solution"]["layouts"][0]["placed_items"]

                # Trous des hôtes (mode « trous d'abord » J-085, meta 1+1) :
                # si le plan remplit tous les trous et absorbe toute la demande,
                # conserver les assemblages. Sinon, remplir A/C, puis les trous
                # et enfin la zone B (silhouette rectangulaire, 2026-08-29).
                hole_plan = None
                if (meta and not meta.get("packs")
                        and isinstance(meta.get("ringRotations"), list)
                        and meta.get("host") == case["rect"]["id"]
                        and meta.get("fill") == case["small"]["id"]):
                    host_item = orig_by_id.get(case["rect"]["id"]) or {}
                    if host_item.get("holes"):
                        hole_plan = {
                            "host_item": host_item,
                            "fill_id": case["small"]["id"],
                            "ring_rotations": meta["ringRotations"],
                            "slots": meta.get("slots"),
                            "host_source": host_item.get("_cutSource"),
                            "requested_space": requested_space,
                        }

                if struct_objective:
                    struct = build_structural_layout(
                        orig_items, _geom_of, bin_dims[0][0], bin_dims[0][1],
                        space, _zone_solver, objective=struct_objective,
                        hole_plan=hole_plan,
                    )
                else:
                    struct = None
                if struct:
                    axis = "y" if struct_objective == "y" else "x"
                    struct_w = layout_used_extent(struct, _geom_of, space,
                                                  axis=axis)
                    best_alt = engine_alternatives[0]
                    # Comparaison sur l'axe de l'objectif : largeur pour −X,
                    # hauteur utilisée (champ moteur) pour −Y.
                    best_w = (
                        best_alt.get("used_height")
                        if axis == "y"
                        else (best_alt["solution"].get("strip_width")
                              or best_alt["metrics"].get("strip_width"))
                    )
                    if best_w and struct_w <= float(best_w) * (1.0 + STRUCT_TOL):
                        # Le layout canonique vit sa PROPRE alternative
                        # (stratégie 'grid', affichée en premier) : le
                        # résultat compact du moteur reste disponible juste
                        # derrière avec son meilleur chiffre — l'utilisateur
                        # compare visuel vs matière dans le modal.
                        # AUTO-SUFFISANT quand un hole_plan a servi : ids
                        # d'origine + trous remplis par le pass — l'expansion
                        # meta et le post-pass hole-fill sont SAUTÉS pour
                        # cette alternative (sinon : ids corrompus par le
                        # remap, fillers doublés, fans des zones téléportées
                        # vers les trous restés vides).
                        cross = (bin_dims[0][0] if axis == "y"
                                 else bin_dims[0][1])
                        # Densité à l'échelle moteur : aire MATÉRIAU (moins
                        # les trous — les fans y vivent, sinon > 1) / bande.
                        def _material_area(it):
                            outer = _Polygon(it.get("coords") or []).area
                            holes = sum(
                                _Polygon(r).area
                                for r in (it.get("holes") or [])
                            )
                            return max(0.0, outer - holes) * int(it.get("count") or 0)
                        material_area = sum(_material_area(it) for it in input_items)
                        struct_density = (
                            material_area / (struct_w * cross)
                            if struct_w > 0 and cross > 0 else None
                        )
                        engine_alternatives.append({
                            "rank": len(engine_alternatives),
                            "seed": None,
                            "bias": None,
                            "structural": True,
                            "self_contained": bool(hole_plan),
                            "raw_clearance": struct["case"].get("raw_clearance", False),
                            "solution": {
                                "layouts": [{
                                    "container_id": 0,
                                    "placed_items": struct["placed_items"],
                                }],
                                "density": struct_density,
                                "cost": 1,
                                "strip_width": (
                                    struct_w if axis == "x" else None
                                ),
                            },
                            "metrics": {
                                "strip_width": struct_w if axis == "x" else None,
                                "density": struct_density,
                                "cost": 1,
                                "layout_count": 1,
                            },
                        })
                        logger.info(
                            "structural grid alternative added",
                            extra={
                                "objective": struct_objective,
                                "engine_extent": round(float(best_w), 2),
                                "struct_extent": round(struct_w, 2),
                                "lines": struct["case"]["lines"],
                                "remainder": struct["case"]["remainder"],
                                "hole_fills": struct["case"].get("holes", 0),
                            },
                        )
        except EngineCancelled:
            # Une annulation pendant un sous-solve de zone (A→C→trous→B)
            # n'est PAS un échec du pass structurel : même finalisation que
            # le solve principal (cancelled + JobCancelled → refund). Un
            # `raise` nu ne suffirait pas — worker_loop ne connaît que
            # JobCancelled et traiterait l'annulation en erreur générique.
            _finalize_cancelled()
            raise JobCancelled(slug)
        except Exception as e:
            logger.warning("structural pass failed, keeping engine result",
                           extra={"error": str(e)})

    # Plan 2026-09-05 §2.2b/§2.2c — BPP multi-tôles : alternative
    # « Grille » HOMOGÈNE construite SANS moteur (tôles pleines au pas
    # `w + s`, dernière tôle en colonnes depuis −X, petites en lattice).
    # Mêmes gardes que le mono (§5 généricité) : uniquement si le motif
    # « rectangle dominant + petite classe » est détecté, silencieux
    # sinon ; tout-ou-rien — le constructeur rend None (erreurs tracées)
    # s'il ne couvre pas la demande. container_id = ids MOTEUR (dimensions
    # résolues via bin_dims_engine, comme les alternatives moteur).
    if not is_spp and engine_alternatives:
        try:
            from core.structure_multi import build_grid_layouts_multi
            _orig_by_id = {it["id"]: it for it in input_items}

            def _geom_of_orig(item_id):
                it = _orig_by_id.get(item_id) or {}
                rots = it.get("rotations")
                if rots is None:
                    rots = [0.0, 90.0, 180.0, 270.0]
                elif not rots:
                    rots = [0.0]
                geom = {"coords": it.get("coords"), "rotations": rots}
                # E4-a : drapeau bloc pour detect_structural_case (§8.1.4).
                if it.get("block"):
                    geom["block"] = it["block"]
                return geom

            engine_sheets = [
                {"width": bin_dims_engine[eid][0],
                 "height": bin_dims_engine[eid][1],
                 "count": bins[eid]["stock"]}
                for eid in container_map_back
            ]
            grid_stats = {}
            grid_layouts = build_grid_layouts_multi(
                input_items, _geom_of_orig, engine_sheets, space,
                stats=grid_stats)
            if grid_layouts:
                def _material_area(it):
                    outer = _Polygon(it.get("coords") or []).area
                    holes = sum(_Polygon(r).area
                                for r in (it.get("holes") or []))
                    return max(0.0, outer - holes) * int(
                        it.get("count", it.get("demand")) or 0)
                material = sum(_material_area(it) for it in input_items)
                used_area = sum(
                    bin_dims_engine[l["container_id"]][0]
                    * bin_dims_engine[l["container_id"]][1]
                    for l in grid_layouts)
                grid_density = material / used_area if used_area > 0 else None
                engine_alternatives.append({
                    "rank": len(engine_alternatives),
                    "seed": None,
                    "bias": None,
                    "structural": True,
                    "self_contained": True,
                    "solution": {
                        "layouts": grid_layouts,
                        "density": grid_density,
                        "cost": len(grid_layouts),
                    },
                    "metrics": {
                        "density": grid_density,
                        "cost": len(grid_layouts),
                        "layout_count": len(grid_layouts),
                    },
                    "postPass": {"profile": "grid"},
                })
                logger.info("grid-multi alternative added", extra={
                    "layouts": len(grid_layouts),
                    "per_sheet": [len(l["placed_items"])
                                  for l in grid_layouts]})
            else:
                logger.info("grid-multi: no alternative", extra={
                    "errors": [e.get("message")
                               for e in grid_stats.get("errors", [])]})
        except Exception as e:
            logger.warning("grid-multi pass failed, keeping engine result",
                           extra={"error": str(e)})

    # P8 (lot 4) : temps CPU par passe — en LOG et au niveau du JOB
    # (hors alternatives/stats : le verrou bit-identique exige des stats
    # sans horloge, piège beltMs L2-ter).
    import time as _pass_t
    _pass_timings = {}
    if new_bins is not None:
        for alt in engine_alternatives:
            sol = alt["solution"]
            layouts = sol["layouts"]
            finish_sheet = (alt.get("finish") or {}).get("sheet")
            if isinstance(finish_sheet, int) and 0 <= finish_sheet < len(layouts):
                layouts[finish_sheet]["_finishedSheet"] = True
            sol["layouts"] = ordered_layouts(layouts, new_bins)

    # X4 (vérif tour 4) : état BRUT par tôle AVANT tout post-pass — la
    # mesure « pire que le moteur ? » du corpus compare pre → final.
    # J-085 / D-MOT-16 : expansion meta — rattache les fillers figés aux
    # hôtes posés par le solve réduit, avant reveal + finalisation.
    if meta:
        from core.holefill import expand_meta, expand_packs, expected_expansion
        id_map = meta["idMap"]
        for engine_alt in engine_alternatives:
            engine_alt["postPass"] = {
                "expandMeta": 0, "holeFillRecovered": 0, "residualMoved": 0,
                "residualRounds": 0, "compactRollback": False, "errors": [],
            }
            # Alternative structurelle : ids d'ORIGINE + trous déjà remplis
            # par le pass grille (self_contained). Le remap ci-dessous
            # CORROMPRait ses ids (un id d'origine indexé comme id réduit) et
            # l'expansion doublerait les fillers — tout est sauté.
            if engine_alt.get("structural"):
                continue
            sol = engine_alt.get("solution") or {}
            if "layouts" not in sol and "layout" in sol:
                sol = {**sol, "layouts": [sol["layout"]]}
                engine_alt["solution"] = sol
            layouts = sol.get("layouts") or []
            # ids réduits → ids d'origine : tout l'aval (expansion, vérifs,
            # métriques, exports) ne connaît que les ids d'input_items.
            for layout in layouts:
                for pi in layout.get("placed_items", []):
                    pid = pi.get("item_id")
                    if isinstance(pid, int) and 0 <= pid < len(id_map):
                        pi["item_id"] = id_map[pid]
            before = sum(len(l.get("placed_items", [])) for l in layouts)
            # AC1 (L2-ter) : snapshot APRÈS remap des ids, AVANT expansion.
            # La solution moteur est mutée EN PLACE par l'expansion puis les
            # passes — sans copie, la « pré-vérification » de l'observabilité
            # mesurait l'état final (attribution toujours « engine »).
            engine_alt["_pre_layouts"] = copy.deepcopy(layouts)
            # A5 : traçabilité du post-pass (additif, jamais muet) + P8 :
            # ventilation perPass et timing (monotonic hors stats).
            _t0 = _pass_t.monotonic()
            # J4-bis : ce que l'expansion DOIT rattacher pour les hôtes
            # réellement posés — mesuré AVANT, sur les layouts du solve.
            _expected = expected_expansion(meta, layouts)
            if meta.get("packs"):
                sol["layouts"] = expand_packs(input_items, meta["packs"], layouts)
            else:
                sol["layouts"] = expand_meta(
                    input_items, meta["host"], meta["fill"], meta["slots"],
                    layouts, meta.get("ringRotations"),
                )
            _delta = sum(len(l.get("placed_items", []))
                         for l in sol.get("layouts") or []) - before
            engine_alt["postPass"]["expandMeta"] = _delta
            # J4-bis (ETUDE-JOB-SHEETCAM §9.28 point 2) : garde anti-perte.
            # La demande des fillers a été RETIRÉE de l'instance moteur ; si
            # l'expansion ne les rattache pas tous, ils ne sont NULLE PART et
            # le job finirait « réussi » à N − k. L'alternative est écartée
            # comme une alternative physiquement invalide (esprit du piège
            # #56b : refuser plutôt que livrer), diagnostic persisté.
            if _delta != _expected:
                engine_alt["_expandLoss"] = {
                    "expected": _expected, "attached": _delta}
                engine_alt["postPass"]["errors"].append(
                    f"expand_loss:{_delta}/{_expected}")
                logger.error(
                    "expansion lost fillers — alternative will be discarded",
                    extra={"slug": slug, "attached": _delta,
                           "expected": _expected,
                           "metaForm": "packs" if meta.get("packs") else "meta"},
                )
            engine_alt["postPass"].setdefault("perPass", {})["expand"] = {
                "moved": _delta}
            _pass_timings[engine_alt.get("bias") or "alt"] = {
                "expandMs": int((_pass_t.monotonic() - _t0) * 1000)}
            # AH1 (relecture A2/A3) : comptes par classe capturés JUSTE
            # après l'expansion, AVANT hole-fill/résiduel — c'est l'état
            # moteur RESTITUÉ (fans comprises). Le X2 calculait cette
            # référence à la finalisation, sur une solution mutée en place
            # par les passes : la garde serveur comparait l'état final à
            # lui-même (miroir du résidu AG1 côté navigateur).
            _ec = {}
            for _l in sol.get("layouts") or []:
                for _pi in _l.get("placed_items", []):
                    _k = _pi["item_id"]
                    _ec[_k] = _ec.get(_k, 0) + 1
            engine_alt["_engine_counts"] = _ec

    # Post-pass hole-fill (SPP et BPP) : AVANT le reveal.
    if has_holes:
        from core.holefill import apply_hole_fill
        for engine_alt in engine_alternatives:
            # Structurelle self-contained : le post-pass téléporterait les
            # fillers des zones vers les trous laissés vides — détruire la
            # silhouette en cascade (constat user 2026-08-29).
            if engine_alt.get("structural") and engine_alt.get("self_contained"):
                continue
            sol = engine_alt.get("solution") or {}
            if "layouts" not in sol and "layout" in sol:
                sol = {**sol, "layouts": [sol["layout"]]}
                engine_alt["solution"] = sol
            _t0 = _pass_t.monotonic()
            n = apply_hole_fill(input_items, sol.get("layouts", []), space)
            if n:
                logger.info("hole-fill post-pass relocated fillers", extra={"n": n})
            _pp = engine_alt.setdefault(
                "postPass",
                {"expandMeta": 0, "holeFillRecovered": 0, "residualMoved": 0,
                 "residualRounds": 0, "compactRollback": False, "errors": []},
            )
            _pp["holeFillRecovered"] = n
            _pp.setdefault("perPass", {})["holeFill"] = {"moved": n}
            _tk = _pass_timings.setdefault(engine_alt.get("bias") or "alt", {})
            _tk["holeFillMs"] = int((_pass_t.monotonic() - _t0) * 1000)

    # Y4 (vérif tour 5) : pre = état APRÈS expansion + hole-fill, AVANT
    # fill_residual_bands — le gain mesuré est celui du post-pass
    # RÉSIDUEL, pas celui de l'expansion des fans nichées (l'ancien
    # snapshot avant-expand gonflait le gain T-A de 400 fans). Miroir JS.
    from core.residual import layout_aabb as _pre_layout_aabb
    _items_by_id = {it["id"]: it for it in input_items}
    for engine_alt in engine_alternatives:
        engine_alt.setdefault("postPass", {})
        _lay = (engine_alt.get("solution") or {}).get("layouts") or []
        _snap = []
        for i, l in enumerate(_lay):
            aabb = _pre_layout_aabb(l, _items_by_id) if l.get("placed_items") else None
            _snap.append({"sheet": i,
                          "count": len(l.get("placed_items") or []),
                          "frontX": round(aabb[2], 1) if aabb else None})
        engine_alt["postPass"]["pre"] = _snap

    # D-MOT-19 (docs/PLAN-bpp-impl.md) : remplissage des bandes résiduelles
    # — BPP multi-tôles uniquement. Le constructif empile les petites
    # pièces libres sur la DERNIÈRE tôle (croissance de bbox minimale) et
    # le recuit ne backfill pas (remnant moyen = optimum local) : ce pass
    # pose au lattice les pièces libres de la tôle la moins remplie dans
    # les bandes vides des tôles plus remplies. Après hole-fill (les trous
    # sont de meilleurs emplacements), avant reveal/artefacts. Miroir JS :
    # localBridge.js → residualClient.js.
    if not is_spp:
        from core.residual import fill_residual_bands
        stock_limits = ({b["id"]: b["stock"] for b in bins if b["id"] not in new_bins}
                        if new_bins is not None else {})
        for engine_alt in engine_alternatives:
            if engine_alt.get("structural"):
                continue
            sol = engine_alt.get("solution") or {}
            if "layouts" not in sol and "layout" in sol:
                sol = {**sol, "layouts": [sol["layout"]]}
                engine_alt["solution"] = sol
            engine_alt.setdefault(
                "postPass",
                {"expandMeta": 0, "holeFillRecovered": 0, "residualMoved": 0,
                 "residualRounds": 0, "compactRollback": False, "errors": []},
            )
            # Plan « dernière tôle » §3.2 : quand le moteur a FINI la tôle
            # partielle dans la direction demandée (`finish.kept == "spp"`),
            # la finition REMPLACE la fusion et la compaction — on ne
            # repasse pas derrière elle. Sinon : remplissage inter-tôles
            # seul (la compaction −X est retirée des deux langues).
            _finish = engine_alt.get("finish") or {}
            _t0 = _pass_t.monotonic()
            new_sheet_used = stock_limits and any(l["container_id"] in new_bins for l in sol["layouts"])
            if _finish.get("kept") == "spp" and not new_sheet_used:
                engine_alt["postPass"]["finishKept"] = "spp"
                n = 0
            else:
                n = fill_residual_bands(sol.get("layouts") or [], input_items,
                                        bin_dims_engine, space,
                                        stats=engine_alt["postPass"], new_bins=new_bins,
                                        stock_limits=stock_limits)
            _tk = _pass_timings.setdefault(engine_alt.get("bias") or "alt", {})
            _tk["residualMs"] = int((_pass_t.monotonic() - _t0) * 1000)
            if n:
                logger.info("residual-band pass moved parts", extra={"n": n})
            if engine_alt["postPass"].get("compactRollback"):
                logger.warning("compaction rolled back (donor sheet restored)",
                               extra={"strategy": engine_alt.get("bias")})
            # A10 : le retrait d'un layout vide doit rafraîchir le coût de
            # l'alternative (alternatives[].cost était périmé).
            sol = engine_alt.get("solution") or {}
            if sol.get("layouts") is not None and "cost" in sol:
                sol["cost"] = len(sol["layouts"])
            # A13 (audit 2026-09-03) : le pass résidiel déplace des libres
            # entre tôles — un trou resté vide sur une tôle SANS libre peut
            # devenir remplissable maintenant que des libres existent
            # ailleurs. Deuxième hole-fill, scopé tôle (piège #52).
            if has_holes:
                n2 = apply_hole_fill(input_items, sol.get("layouts", []), space)
                if n2:
                    logger.info("hole-fill second pass relocated fillers",
                                extra={"n": n2})
                engine_alt["postPass"]["holeFillRecovered"] += n2

    # Strategy-labelled alternatives — the engine already returns its best
    # distinct layouts, ranked. SPP layouts are inherently max-offcut (used
    # length minimized); BPP layouts are inherently min-sheets.
    alternatives = []
    export_plans = []
    stock_scores = {}
    if new_bins is not None:
        for alt in engine_alternatives:
            sol = alt["solution"]
            sol["layouts"] = ordered_layouts(sol["layouts"], new_bins)
            if "sheet" in (alt.get("finish") or {}):
                alt["finish"]["sheet"] = next((i for i, layout in enumerate(sol["layouts"])
                                               if layout.pop("_finishedSheet", False)), None)

    # ------------------------------------------------------------------
    # Final reveal: replay the exported alternatives on the live feed, one
    # at a time, so the visualizer ends exactly on the final results (the
    # search frames are mid-optimization working states — without this the
    # last live frame could lag behind the exported layout).
    # ------------------------------------------------------------------
    REVEAL_STEP_SEC = float(os.environ.get("NEST_REVEAL_STEP_SEC", "1.2"))

    def _alt_to_live(engine_alt, rank):
        solution = engine_alt["solution"]
        if is_spp:
            items = [
                [pi.get("item_id"), pi.get("transformation", {}).get("rotation", 0),
                 pi.get("transformation", {}).get("translation", [0, 0])[0],
                 pi.get("transformation", {}).get("translation", [0, 0])[1]]
                for layout in solution.get("layouts", [])
                for pi in layout.get("placed_items", [])
            ]
        else:
            items = [
                [pi.get("item_id"), li, pi.get("transformation", {}).get("rotation", 0),
                 pi.get("transformation", {}).get("translation", [0, 0])[0],
                 pi.get("transformation", {}).get("translation", [0, 0])[1]]
                for li, layout in enumerate(solution.get("layouts", []))
                for pi in layout.get("placed_items", [])
            ]
        # Densité MESURÉE (aire des pièces / aire des tôles), comme sur les
        # frames de recherche et dans la carte résultat : à ce stade les
        # layouts sont déjà remappés, expansés et remplis. La densité brute
        # du moteur (pièces / bande) ne sort jamais sur le fil live.
        from core.holefill import measured_density
        # Le format de chaque tôle se lit sur la vraie mise en page
        # (container_id moteur -> dimensions du format d'origine).
        _layouts = solution.get("layouts") or []
        _reveal_bin_dims = {}
        for li, layout in enumerate(_layouts):
            dims = bin_dims_engine.get(layout.get("container_id", 0))
            if dims is None:
                _reveal_bin_dims = None
                break
            _reveal_bin_dims[li] = dims
        reveal_density = measured_density(
            items, input_items,
            [[float(s.get("width")), float(s.get("height"))] for s in sheets
             if int(s.get("count") or 0) > 0] or
            [[float(s.get("width")), float(s.get("height"))] for s in sheets],
            bin_dims=None if is_spp else _reveal_bin_dims)
        return {
            "stage": "reveal",
            "worker": rank,
            "feasible": True,
            # V6 : bias de l'alternative — la frame reveal vit dans sa
            # classe (et remplace toutes les classes côté vue).
            "bias": engine_alt.get("bias"),
            "strip_width": engine_alt.get("metrics", {}).get("strip_width"),
            "density": reveal_density,
            "densityMeasured": True,
            # C12 : bins = NOMBRE de tôles (l'ancien champ portait le
            # coût — fausse « quantité » dès que le coût/tôle ≠ 1).
            "bins": len(solution.get("layouts") or []),
            "binCost": engine_alt.get("metrics", {}).get("cost"),
            "elapsed_ms": int((_time.monotonic() - _job_started) * 1000),
            "sheets": ([list(bin_dims_engine[l.get("container_id", 0)]) for l in _layouts]
                       if new_bins is not None else
                       [[float(s.get("width")), float(s.get("height"))] for s in sheets]),
            "isSpp": is_spp,
            "items": items,
        }

    if REVEAL_STEP_SEC > 0 and engine_alternatives:
        report_progress("reveal", 0, len(engine_alternatives), 0)
        for rank, engine_alt in enumerate(engine_alternatives):
            try:
                db["nesting_jobs"].update_one(
                    {"_id": doc.get("_id")},
                    {"$set": {
                        "liveLayout": _alt_to_live(engine_alt, rank),
                        "update_ts": datetime.now(),
                    }},
                )
            except Exception as e:
                logger.warning("Failed to write reveal layout", extra={"error": str(e)})
            report_progress("reveal", rank + 1, len(engine_alternatives),
                            min(99, round((rank + 1) / len(engine_alternatives) * 100)))
            if rank < len(engine_alternatives) - 1:
                _time.sleep(REVEAL_STEP_SEC)

    invalid_alt_count = [0]
    # J4-bis : alternatives écartées parce que l'expansion du pre-pass
    # trous-d'abord n'a pas rattaché toutes les pièces retirées de
    # l'instance (perte de pièce — message d'erreur distinct).
    expand_loss_count = [0]
    # AB2 (L2-bis) : jamais perdre une alternative en silence — chaque
    # écartage au filet laisse un DIAGNOSTIC persisté (job doc, champ
    # additif discardedAlternatives) : stratégie, vérification, paires en
    # chevauchement, étape d'origine (moteur vs post-pass, en re-vérifiant
    # l'état pre).
    discarded_alts = []
    def _verify_alternative(containers, *, reject_outside=False):
        verification = verify_layout(
            containers, input_items, requested_space, space - requested_space)
        try:
            _load_circle_sources({t.item_id for c in containers for t in c.transforms})
        except Exception:
            # Un DXF illisible d'une proposition déjà rejetée ne bloque pas
            # les autres propositions qui n'exportent pas cette pièce.
            if (verification.get("overlapFree") is False or verification.get("duplicatePoses")
                    or (reject_outside and not verification.get("insideSheet"))):
                return verification
            raise
        return verify_circle_clearance(verification, containers, circular_parts, requested_space)

    def _record_discard(engine_alt, result_containers, reason, strategy, rank, verification):
        # AC1 (L2-ter) : attribution par étage — snapshot moteur (pris
        # AVANT expansion, cf. _pre_layouts), expansion seule REJOUÉE sur
        # une copie du snapshot, puis état final.
        def _dirty(v):
            return bool(v) and (v.get("overlapFree") is False or v.get("duplicatePoses"))

        pre, expanded, origin = {}, {}, "unknown"
        snapshot = engine_alt.get("_pre_layouts")
        try:
            if snapshot is not None:
                pre = _verify_alternative(
                    parse_result_containers(
                        {"solution": {"layouts": snapshot}}, input_items, bin_dims_engine
                    )[0],
                )
                snap_copy = copy.deepcopy(snapshot)
                if meta.get("packs"):
                    exp_layouts = expand_packs(input_items, meta["packs"], snap_copy)
                else:
                    exp_layouts = expand_meta(
                        input_items, meta["host"], meta["fill"], meta["slots"],
                        snap_copy, meta.get("ringRotations"),
                    )
                expanded = _verify_alternative(
                    parse_result_containers(
                        {"solution": {"layouts": exp_layouts}}, input_items, bin_dims_engine
                    )[0],
                )
                origin = "engine" if _dirty(pre) else "expand" if _dirty(expanded) else "post_pass"
        except Exception as e:
            logger.warning("origin attribution failed", extra={"error": str(e)})
        # AC2 (L2-ter) : paires par POSE + layouts + postPass, pour rejeu
        # hors ligne.
        overlaps = []
        try:
            from core.metrics import overlapping_pairs
            overlaps = overlapping_pairs(
                result_containers, input_items, space, cap=20)
        except Exception as e:
            logger.warning("overlap pairs unavailable", extra={"error": str(e)})
        poses = []
        svg_files = []
        try:
            for ci, c in enumerate(result_containers):
                poses.append({
                    "sheet": ci,
                    "poses": [
                        [getattr(t, "item_id", None),
                         round(math.degrees(getattr(t, "angle", 0.0) or 0.0), 3),
                         round(getattr(t, "x", 0.0) or 0.0, 3),
                         round(getattr(t, "y", 0.0) or 0.0, 3)]
                        for t in c.transforms
                    ],
                })
                name = f"{slug}_alt{rank}_discarded_sheet{ci + 1}.svg"
                save_svg_result(doc.get("owner"), name, c.transforms,
                                {i["id"]: i for i in input_items}, dek,
                                bin_width=c.bin_width, bin_height=c.bin_height)
                svg_files.append(name)
        except Exception as e:
            logger.warning("discarded layouts/svg unavailable", extra={"error": str(e)})
        # AD3 (L2-quater) : snapshot MOTEUR (avant expansion) persisté en
        # poses compactes — le rejeu pas-à-pas de la passe résiduel
        # (bench/replay_residual.py) devient possible a posteriori.
        pre_poses = []
        if snapshot is not None:
            try:
                for li, l in enumerate(snapshot):
                    pre_poses.append({
                        "sheet": li,
                        "poses": [
                            [pi.get("item_id"),
                             round(float((pi.get("transformation") or {}).get("rotation", 0)), 3),
                             round(float(((pi.get("transformation") or {}).get("translation") or [0, 0])[0]), 3),
                             round(float(((pi.get("transformation") or {}).get("translation") or [0, 0])[1]), 3)]
                            for pi in l.get("placed_items", [])
                        ],
                    })
            except Exception as e:
                logger.warning("pre snapshot poses unavailable", extra={"error": str(e)})
        entry = {
            "reason": reason,
            "strategy": strategy,
            "rank": rank,
            "verification": verification,
            "overlaps": overlaps,
            "originStage": origin,
            "preVerification": pre,
            "expandVerification": expanded,
            "layouts": poses,
            "preLayouts": pre_poses,
            "postPass": engine_alt.get("postPass"),
            "svgFiles": svg_files,
        }
        discarded_alts.append(entry)
        logger.warning(
            "alternative discarded — diagnostic kept",
            extra={"slug": slug, **{k: entry[k] for k in ("reason", "strategy", "originStage")}},
        )

    def _finalize_alternative(engine_alt, strategy, rank):
        # Échappatoire debug (A4) : livrer quand même une alternative
        # mesurée invalide pour inspection.
        allow_invalid_alts = os.environ.get("NEST_ALLOW_INVALID_ALTS") == "1"
        # container_id = rang 1..N de la tôle (noms `_part_{N}` lus par le
        # verrou Free) — jamais un id de format : le map-back du V15 le
        # passait dans container_map_back (clé = id MOTEUR 0-based) et, avec
        # un format vide en tête, dupliquait/décalait les noms. Le format ne
        # sert qu'aux dimensions, déjà résolues par le parse (ids moteur).
        result_containers, placed_count, density, cost = parse_result_containers(
            {"solution": engine_alt["solution"]}, input_items, bin_dims_engine
        )

        # J4-bis : l'expansion n'a pas rattaché tout ce qui avait été retiré
        # de l'instance — les pièces manquantes ne sont sur aucune tôle. On
        # écarte (jamais un « terminé » à N − k) ; si TOUTES les alternatives
        # tombent ici, le job finit en erreur avec un message DISTINCT.
        _loss = engine_alt.get("_expandLoss")
        if _loss:
            expand_loss_count[0] += 1
            logger.error(
                "alternative discarded — hole-fill expansion lost parts",
                extra={"strategy": strategy, **_loss},
            )
            _record_discard(engine_alt, result_containers, "expand_loss",
                            strategy, rank, _loss)
            return

        # X2 : posé MOTEUR par classe — référence des deux gardes (une
        # solution partielle sur stock serré n'est pas une « perte »).
        # AH1 : la référence est la capture post-expansion (l'état moteur
        # restitué) ; le recalcul ci-dessous reste en repli défensif pour
        # un doc qui aurait perdu _engine_counts.
        engine_placed_by_id = dict(engine_alt.get("_engine_counts") or {})
        if not engine_placed_by_id:
            for l in (engine_alt.get("solution") or {}).get("layouts") or []:
                for pi in l.get("placed_items", []):
                    engine_placed_by_id[pi["item_id"]] = (
                        engine_placed_by_id.get(pi["item_id"], 0) + 1)
        unplaced_count = max(0, total_requested_count
                             - sum(engine_placed_by_id.values()))

        # Part-loss guard: the engine only exports complete placements, but
        # never trust a solver blindly — discard anything short.
        n = sum(len(c.transforms) for c in result_containers)
        engine_total = sum(engine_placed_by_id.values()) or total_requested_count
        if n != engine_total:
            logger.error(
                "Alternative lost parts, discarding it",
                extra={"strategy": strategy, "transforms": n,
                       "engine": engine_total},
            )
            _record_discard(engine_alt, result_containers, "lost_parts", strategy, rank,
                            {"transforms": n, "engine": engine_total})
            return

        # A4 : garde par CLASSE — le total seul était aveugle : une pièce
        # posée deux fois + une autre perdue compensée PASSAIENT (191
        # doublons livrés au banc, audit 2026-09-03 §A4). Compte par item_id.
        # X2 (vérif tour 4) : une solution PARTIELLE (moteur n'a pas tout
        # placé, stock serré) compare au posé MOTEUR — l'alternative
        # partielle est livrée avec son compte non placé, pas rejetée.
        reference_by_id = (
            engine_placed_by_id if engine_placed_by_id else requested_by_id)
        if not per_class_counts_match(result_containers, reference_by_id):
            logger.error(
                "Alternative per-class count mismatch, discarding it",
                extra={
                    "strategy": strategy,
                    "placed_by_id": per_class_placed_counts(result_containers),
                    "reference_by_id": reference_by_id,
                },
            )
            _record_discard(engine_alt, result_containers, "class_mismatch", strategy, rank,
                            {"placed_by_id": per_class_placed_counts(result_containers),
                             "reference_by_id": reference_by_id})
            return

        # Measured physical verification — AVANT l'export DXF (P-4 : ne pas
        # payer l'export d'un layout qu'on jette). Filet structurel : le
        # layout grille ne se « répare » pas (piège #41), une alt
        # structurelle hors tôle est JETÉE → repli moteur. Les alternatives
        # MOTEUR gardent leur badge insideSheet (piège #6 : le SPP sparrow
        # n'a pas de borne dure, c'est le contrat moteur).
        verification = _verify_alternative(
            result_containers,
            reject_outside=engine_alt.get("structural") and not engine_alt.get("touchingCircles"),
        )
        if engine_alt.get("touchingCircles"):
            verification = verify_tangent_grid_edges(verification, result_containers, circular_parts)
        if engine_alt.get("raw_clearance"):
            try:
                raw_verification = verify_raw_spacing(result_containers, input_items, requested_space)
            except Exception:
                raw_verification = None
            if raw_verification is None:
                _record_discard(engine_alt, result_containers, "raw_clearance", strategy, rank, verification)
                return
            # Keep all independent checks on the simplified layout.
            verification["smallestGapMm"] = raw_verification["smallestGapMm"]
            verification["spacingOk"] = True
        if engine_alt.get("structural") and not verification.get("insideSheet"):
            logger.warning(
                "structural alternative outside sheet, discarding",
                extra={"strategy": strategy},
            )
            _record_discard(engine_alt, result_containers, "outside_sheet", strategy, rank,
                            verification)
            return
        # A4/U1 : un post-pass qui échoue ne doit plus être livré avec un
        # badge rouge — l'alternative mesurée en chevauchement ou en poses
        # dupliquées est ÉCARTÉE (les autres walks restent). Échappatoire
        # debug uniquement.
        if not allow_invalid_alts and (
            verification.get("overlapFree") is False
            or verification.get("duplicatePoses")
        ):
            invalid_alt_count[0] += 1
            logger.error(
                "alternative physically invalid (overlap/duplicates), discarding",
                extra={
                    "strategy": strategy,
                    "overlapFree": verification.get("overlapFree"),
                    "duplicatePoses": verification.get("duplicatePoses"),
                },
            )
            _record_discard(engine_alt, result_containers, "overlap", strategy, rank,
                            verification)
            return

        alt_slug = f"{slug}_alt{rank}"
        report_progress("building", rank, n_alternatives,
                        min(99, round(rank / max(1, n_alternatives) * 100)))
        sheet_area = sum(
            (c.bin_width or 0) * (c.bin_height or 0) for c in result_containers
        )
        offcut = largest_empty_rectangle(result_containers, input_items)
        # Per-sheet measured material accounting (quoting numbers) — ADDITIVE
        # report fields, legacy jobs without them keep the old UI block.
        sheets_metrics = per_sheet_metrics(result_containers, input_items)
        if new_bins is not None:
            score = tag_and_score(sheets_metrics, engine_alt["solution"]["layouts"], new_bins,
                                  bins, is_spp, unplaced_count)
        # AA1 (vérif L1 2026-09-05) : la densité STOCKÉE de l'alternative
        # moteur devient matière / Σ tôles (mesurée, même définition que la
        # grille) — l'accueil et les listes n'ont plus deux échelles selon
        # l'option. Les frames live (recherche et final) portent la même
        # mesure ; la densité moteur (matière / emprise) ne sort jamais.
        totals = report_totals(sheets_metrics)
        # E4-a : décompte blocs/pièces de l'alternative (« N blocs (M
        # pièces) », §8.1.3) — champ ADDITIF, absent des jobs sans bloc.
        blocks_report = _blocks_report(input_items, result_containers)
        alternatives.append({
            "seed": engine_alt.get("seed"),
            "strategy": strategy,
            # Plan « dernière tôle » : trace de la finition (champ ADDITIF,
            # absent des anciens jobs — l'UI ne l'affiche que s'il existe).
            "finish": engine_alt.get("finish"),
            "density": (totals["densityPct"] / 100.0)
                if totals.get("densityPct") is not None else density,
            # Share of sheet actually consumed (used bbox / sheet area,
            # lower = better): the score that rewards compaction.
            "usedSheetShare": compute_used_sheet_share(result_containers, input_items),
            "offcut": offcut,
            "cost": cost,
            "layoutCount": len(result_containers),
            # Nesting report data (measured verification + engine stats).
            "report": {
                **verification,
                "partsAreaMm2": round(total_part_area, 1),
                "sheetAreaMm2": round(sheet_area, 1),
                "iterations": engine_alt.get("evaluations") or engine_alt.get("iterations"),
                "vcores": vcores or None,
                # Quoting view: per-sheet measured metrics + totals (material
                # to buy) + the enriched offcut (reusable vs scrap).
                "sheets": sheets_metrics,
                "totals": totals,
                "offcut": enrich_offcut(offcut),
                # A5 : observabilité des post-pass (additif — les jobs
                # antérieurs n'ont pas le champ, l'UI l'ignore).
                "postPass": engine_alt.get("postPass"),
                # X2 : solution partielle — compte explicite non placé
                # (badge UI, jamais une erreur produit).
                "unplaced": unplaced_count,
                **blocks_report,
            },
        })

        export_plans.append((alternatives[-1], alt_slug, result_containers))
        if new_bins is not None:
            stock_scores[id(alternatives[-1])] = score

    def _strategy_for(engine_alt, rank):
        # Le layout structurel (grille canonique) porte sa propre classe.
        if engine_alt.get("structural"):
            return "grid"
        # The engine tags each BPP alternative with its directional bias
        # (left / bottom / balanced) — that IS the alternative's identity.
        # Fallbacks: SPP (rank 0 maximizes the offcut) and engines without
        # bias tagging (legacy binaries).
        bias = engine_alt.get("bias")
        if bias:
            return bias
        if rank == 0:
            return "max offcut" if is_spp else "compact"
        return "balanced"

    # P-m.8 (audit 2026-08-31 §P-m.8) : une annulation demandée pendant le
    # reveal (~2-15 s entre la fin du solve et l'écriture finale) doit
    # suivre le flux cancelled + refund, pas finir en done sans refund.
    # Même finalisation que le handler du solve principal.
    if should_cancel():
        _finalize_cancelled()
        raise JobCancelled(slug)

    for rank, engine_alt in enumerate(engine_alternatives):
        _finalize_alternative(engine_alt, _strategy_for(engine_alt, rank), rank)

    # À zéro, les cordes peuvent se frôler dans chaque recherche alors que
    # les CIRCLE exportés se recouvrent. Pour les lots de disques identiques,
    # une grille tangente complète peut encore tenir dans le stock réel.
    if not alternatives and requested_space == 0 and circular_parts and any(
        alt["verification"].get("circleOverlap") for alt in discarded_alts
    ):
        layouts = None
        try:
            _load_circle_sources({it["id"] for it in input_items if (it.get("count") or 0) > 0})
        except Exception as e:
            logger.warning("Circle grid source unavailable", extra={"error": str(e)})
        else:
            stock = [(b["id"], *bin_dims_engine[b["id"]], b["stock"]) for b in bins]
            layouts = touching_circle_layouts(input_items, circular_parts, stock)
        if layouts:
            _finalize_alternative({
                "structural": True,
                "touchingCircles": True,
                "solution": {"layouts": layouts,
                             "cost": sum(bins[layout["container_id"]]["cost"] for layout in layouts)},
            }, "grid", len(engine_alternatives))

    if invalid_alt_count[0]:
        logger.error(
            "physically invalid alternatives discarded",
            extra={"count": invalid_alt_count[0],
                   "kept": len(alternatives)},
        )

    if expand_loss_count[0]:
        logger.error(
            "alternatives discarded for hole-fill expansion loss",
            extra={"count": expand_loss_count[0],
                   "kept": len(alternatives)},
        )

    # Lot E2 : constat « pieces plus fines que l'espacement », nomme. Ecrit
    # sur le job en champ ADDITIF (les anciens jobs n'en ont pas).
    thin = []
    thin_count = 0
    if thin_items_seen:
        names = {}
        # `fslug` et non `slug` : `slug` est celui du JOB, il ne doit pas
        # être écrasé par la boucle (il sert juste après, au journal et à
        # l'écriture finale).
        for fslug in {
            (part_index_by_id.get(int(i)) or {}).get("slug")
            for i in thin_items_seen
            if str(i).lstrip("-").isdigit()
        }:
            if not fslug:
                continue
            source = db["user_dxf_files"].find_one(_source_query(doc, fslug), {"name": 1}) or {}
            if source.get("name"):
                names[fslug] = source["name"]
        thin = thin_parts(thin_items_seen, part_index_by_id, names)
        thin_count = thin_named_count(thin_items_seen, part_index_by_id)
        logger.info("thin parts (inflation fallback)", extra={
            "slug": slug, "count": len(thin)})

    if not alternatives:
        # V8 (vérif 2026-09-04) : distinguer « le moteur n'a pas tout
        # placé » (message historique, VRAI) de « le post-pass a rendu
        # toutes les alternatives physiquement invalides » (message faux
        # qui masquait une régression du post-pass).
        all_invalid = invalid_alt_count[0] > 0
        if expand_loss_count[0] > 0:
            # J4-bis : cause DISTINCTE des deux autres — le pre-pass
            # trous-d'abord a retiré des pièces de l'instance que l'expansion
            # n'a pas rattachées. Dire « le moteur n'a pas tout placé » ici
            # masquerait une perte de pièce.
            information = (
                "Hole-fill expansion lost parts, every alternative was "
                "rejected — please retry"
            )
        elif all_invalid:
            information = (
                "Post-pass validation rejected every alternative "
                "(measured overlaps) — please retry"
            )
        else:
            information = "Not all items could be placed in the nesting job"
        _heartbeat_stop.set()
        db["nesting_jobs"].update_one(
            { "slug": slug },
            {
                "$set": {
                    "placed": 0,
                    "status": "error",
                    "finishedAt": datetime.now(),
                    "update_ts": datetime.now(),
                    "information": information
                },
                "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": ""}
            },
        )
        raise Exception(information)

    # All kept alternatives must be verifiable before any result is downloadable.
    # An unplaced source of a legitimately partial job is never exported.
    cut_drawings = None
    try:
        cut_drawings = _prepare_cut_drawings(input_items, export_plans, source_owner, dek)
        for alt, alt_slug, containers in export_plans:
            alt["dxf_files"], alt["svg_files"] = build_result_dxf_files(
                owner_id, alt_slug, containers, input_items, add_out_shape, requested_space, dek,
                output_unit, cut_drawings=cut_drawings)
    except Exception as exc:
        _heartbeat_stop.set()
        information = "DXF export stopped because the cut geometry could not be verified. Re-import the source drawing and calculate again."
        code = "cut_geometry_unverified"
        if cut_drawings is not None and not isinstance(exc, ExtractionMismatch):
            code = "result_export_failed"
            information = "The result files could not be saved. Please calculate again."
        db["nesting_jobs"].update_one({"_id": doc["_id"]}, {
            "$set": {"status": "error", "placed": 0, "errorCode": code,
                     "information": information, "finishedAt": datetime.now()},
            "$unset": {key: "" for key in ("alternatives", "dxf_files", "svg_files",
                                           "progress", "liveLayout", "itemMap", "compute")},
        })
        _discard_cut_outputs(slug, owner_id)
        raise UserFacingError(information) from exc

    _heartbeat_stop.set()
    # Display order: la grille canonique d'abord (choix visuel par défaut),
    # puis l'ordre canonique des classes (left/bottom/balanced), qualité
    # au sein de chaque classe. Untagged (legacy) : qualité seule.
    _DIRECTION_ORDER = {"grid": -1, "left": 0, "bottom": 1, "balanced": 2}
    if any(alt.get("strategy") in _DIRECTION_ORDER for alt in alternatives):
        alternatives.sort(key=lambda alt: (
            _DIRECTION_ORDER.get(alt.get("strategy"), 99),
            alt.get("layoutCount") or 0,
            alt.get("usedSheetShare") or 1.0,
        ))
    else:
        alternatives.sort(
            key=lambda alt: (alt.get("layoutCount") or 0, alt.get("usedSheetShare") or 1.0)
        )
    if new_bins is not None:
        prioritize_alternatives(alternatives, stock_scores)
    for alt_id, alt in enumerate(alternatives):
        alt["alt_id"] = alt_id

    best = alternatives[0]
    final_set = {
        "alternatives": alternatives,
        # AB2 (L2-bis) : diagnostics des alternatives écartées au filet —
        # additif, jamais une erreur produit ; l'UI le montre replié.
        "discardedAlternatives": discarded_alts,
        # Legacy fields = best alternative (retro-compat readers).
        "dxf_files": best["dxf_files"],
        "svg_files": best["svg_files"],
        # Y3 (vérif tour 5) : pièces RÉELLEMENT posées par la
        # meilleure alternative (une solution partielle affichait
        # la demande : « placed 90 » pour 89 posées). Le report
        # par tôle porte le compte exact post-finalisation.
        "placed": sum(s2.get("partCount") or 0
                      for s2 in (best.get("report", {})
                                 .get("sheets") or [])) or total_requested_count,
        "layoutCount": best["layoutCount"],
        "density": best["density"],
        "usedSheetShare": best["usedSheetShare"],
        # P8 : temps CPU par passe et par alternative — au niveau du JOB,
        # jamais dans stats/alternatives (horloge ≠ bit-identique).
        "postPassTimingsMs": _pass_timings,
        "update_ts": datetime.now()
    }
    # Lot E2 : champ ADDITIF — pieces dont le gonflement d'import a pris le
    # repli (traits plus fins que l'espacement). Les anciens jobs n'en ont
    # pas et s'affichent comme avant.
    if thin:
        final_set["thinParts"] = thin
        # Vrai nombre de pieces nommees (la liste est bornee a 50).
        final_set["thinCount"] = max(thin_count, len(thin))
    # Z3 (vérif 2026-09-05) : une solution partielle UTILE est livrée
    # (done, pas de refund — décision propriétaire) mais avec les leviers
    # structurés : l'utilisateur sait quoi faire des pièces non posées.
    best_unplaced = int((best.get("report") or {}).get("unplaced") or 0)
    if best_unplaced > 0:
        _partial = {"reason": "partial", "unplaced": best_unplaced}
        if _cap:
            _partial.update({
                "ratio": _cap.get("ratio"),
                "sheetsNeeded": _cap.get("sheetsNeeded"),
                "maxPartsAtSpacing": sum(
                    (v or 0) for v in (_cap.get("maxPartsAtSpacing") or {}).values()),
                "maxSpacingForFitMm": _cap.get("maxSpacingForFitMm"),
                **({"maxSpacingZeroFits": True}
                   if _cap.get("maxSpacingZeroFits") else {}),
            })
        final_set["unfit"] = _partial
    db["nesting_jobs"].update_one(
        { "slug": slug },
        {
            "$set": final_set,
            "$unset": {"progress": "", "liveLayout": "", "itemMap": "", "compute": "",
                       "error": "", "errorCode": "", "information": ""}
        }
    )
