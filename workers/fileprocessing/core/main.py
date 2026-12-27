import io
import os
import ezdxf
from bson import ObjectId
from gridfs.errors import NoFile
from pymongo.errors import PyMongoError
from worker_common.logger import setup_logger
from worker_common.mongo import db, get_bucket
from dxf_utils import (
    PAPER_SPACE_ONLY,
    PaperSpaceOnly,
    read_dxf,
    scale_drawing,
)
from ezdxf.document import Drawing
from core.extract_parts import ExtractionMismatch, extract_parts, import_canonical
from core.svg_generator import create_svg_from_doc

from datetime import datetime, timedelta, timezone
import time

from core.import_budget import (
    ImportTooHeavy,
    REASON_ENTITIES,
    max_entity_limit_from_env,
    time_budget_s_from_env,
)
from worker_common.geometry.import_findings import build_findings
from core.format_detect import detect_format
from core.svg_to_drawing import svg_bytes_to_drawing
from core.dwg_convert import (
    DWG_OUTPUT_UNREADABLE,
    DwgConversionError,
    dwg_bytes_to_dxf_bytes,
)
from worker_common.colors import pick_colors
from worker_common.crypto import (
    delete_owned_gridfs,
    encrypt_polygon_parts,
    get_dek,
    read_gridfs,
    resolve_polygon_parts,
    write_gridfs,
)

user_dxf_bucket = get_bucket("userDxf")
valid_dxf_bucket = get_bucket("validDxf")
user_dxf_files_svg_bucket = get_bucket("userDxfFilesSvg")

_drawing_cache = {}


def _drawing_key(doc):
    return doc["ownerId"], doc.get("projectSlug"), doc["slug"]


def _getting_drawing(doc) -> Drawing:
    logger = setup_logger("getting_drawing")
    dxf_file_slug = doc["slug"]
    
    logger.info("Getting drawing", extra={"slug": dxf_file_slug})
    
    key = _drawing_key(doc)
    if key in _drawing_cache:
        return _drawing_cache[key]
    
    if not doc.get("isDxfCopyExist", False):
        raise Exception("Dxf copy not exists")
    
    dek = get_dek(db, doc)
    dxf_bytes = read_gridfs(valid_dxf_bucket, dxf_file_slug, doc["ownerId"], dek)

    # The stored handles are the ones used by nesting and subsequent splits.
    # The upload cleaner rebuilds modelspace and would reassign sparse handles.
    drawing = ezdxf.read(io.StringIO(dxf_bytes.decode("utf-8-sig")))
    # Legacy copies already hold mm coordinates but can declare meters.
    drawing.header["$INSUNITS"] = 4
    _drawing_cache[key] = drawing
    
    return drawing

def _record_import_error(doc, code: str):
    """Cause stable d'un échec DWG, lue par l'UI (champ additif
    `importErrorCode`). Le détail technique reste dans le journal."""
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$set": {"importErrorCode": code}},
    )

def _dwg_to_drawing(doc, dwg_bytes: bytes) -> Drawing:
    logger = setup_logger("dwg_import")
    try:
        dxf_bytes = dwg_bytes_to_dxf_bytes(dwg_bytes)
    except DwgConversionError as exc:
        _record_import_error(doc, exc.code)
        raise

    drawing = read_dxf(io.BytesIO(dxf_bytes))
    if drawing is None:
        logger.error("DWG output is not a readable DXF", extra={"slug": doc["slug"]})
        _record_import_error(doc, DWG_OUTPUT_UNREADABLE)
        raise DwgConversionError(DWG_OUTPUT_UNREADABLE, "dwgread output unreadable as DXF")
    return drawing

def _make_dxf_copy(doc) -> Drawing:
    logger = setup_logger("dxf_copy_maker")
    dxf_file_slug = doc["slug"]

    if doc.get("isDxfCopyExist", False):
        logger.info("Dxf copy already exists", extra={"dxf_file_slug": dxf_file_slug})
        return

    user_id = doc["ownerId"]

    logger.info("Making dxf copy", extra={"dxf_file_slug": dxf_file_slug})

    dek = get_dek(db, doc)
    dxf_bytes = read_gridfs(user_dxf_bucket, dxf_file_slug, user_id, dek)

    # SVG and DWG uploads are normalized at this boundary: whatever the
    # source, the canonical copy written to validDxf is ALWAYS a DXF in mm,
    # so polygonization/colors/previews/nesting never see the difference.
    source_format = detect_format(dxf_bytes)
    try:
        if source_format == "svg":
            logger.info("SVG source detected, converting", extra={"slug": dxf_file_slug})
            dxf_copy = svg_bytes_to_drawing(dxf_bytes)
        elif source_format == "dwg":
            logger.info("DWG source detected, converting", extra={"slug": dxf_file_slug})
            dxf_copy = _dwg_to_drawing(doc, dxf_bytes)
        else:
            dxf_copy = read_dxf(io.BytesIO(dxf_bytes))
    except PaperSpaceOnly:
        logger.warning("Drawing entirely in paper space", extra={"slug": dxf_file_slug})
        _record_import_error(doc, PAPER_SPACE_ONLY)
        raise

    if dxf_copy is None:
        # read_dxf returns None on IOError/DXFStructureError (recover a
        # échoué). Un crash brut "'NoneType' object has no attribute
        # 'modelspace'" n'aide personne — échouer proprement avec un
        # message actionnable.
        raise Exception(
            "The uploaded file could not be read as a DXF. "
            "Check that the file is a valid DXF/DWG export."
        )

    logger.info("Make a copy Drawing info", extra={"entity_count": len(dxf_copy.modelspace())})
    
    dxf_copy_text_stream = io.StringIO()
    dxf_copy.write(dxf_copy_text_stream)
    dxf_copy_text = dxf_copy_text_stream.getvalue()
    dxf_copy_text_stream.close()
    
    dxf_copy_bytes = dxf_copy_text.encode('utf-8')
 
    try:
        delete_owned_gridfs(valid_dxf_bucket, dxf_file_slug, user_id)
    except Exception as e:
        logger.info("Error deleting dxf file", extra={"error": e})
        
    write_gridfs(valid_dxf_bucket, dxf_file_slug, dxf_copy_bytes, user_id, dek)
    # La copie relue ensuite n'a plus d'espace papier : le constat voyage avec le
    # document fichier jusqu'à l'assemblage (_close_polygon_from_dxf).
    paper_space_skipped = (getattr(dxf_copy, "import_stats", None) or {}).get("paperSpaceSkipped", 0)
    # Idem pour les entités retirées à la lecture (TEXT, MTEXT, IMAGE, SOLID) : la copie
    # n'en contient plus, la relecture ne peut plus les compter.
    read_skipped = dict((getattr(dxf_copy, "import_stats", None) or {}).get("skipped") or {})
    
    source_stats = getattr(dxf_copy, "import_stats", None) or {}
    # Persist only facts lost when the input is normalized to mm/flat modelspace.
    read_findings = build_findings({k: source_stats[k] for k in (
        "insunits", "unitFactor", "unitUnknown", "blocksFlattened", "skipped", "paperSpaceSkipped"
    ) if k in source_stats})
    doc["importReadFindings"] = read_findings
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$set": {
            "isDxfCopyExist": True,
            "importReadFindings": read_findings,
            "paperSpaceSkipped": paper_space_skipped,
            "importSkipped": read_skipped,
            # Declared drawing units of the SOURCE file ($INSUNITS code,
            # 0 = unitless). Geometry is normalized to mm at import; this is
            # pure traceability for support/debugging.
            "sourceUnits": getattr(dxf_copy, "source_insunits", 0),
        }}
    )
    doc["isDxfCopyExist"] = True
    doc["paperSpaceSkipped"] = paper_space_skipped
    doc["importSkipped"] = read_skipped
    
    logger.info("Dxf copy made", extra={"dxf_file_slug": dxf_file_slug})

def _make_svg_file(doc):
    logger = setup_logger("svg_file_maker")
    #if doc.get("isSvgFileExist", False):
    #    logger.info("Svg file already exists", extra={"slug": doc["slug"]})
    #    return
    
    drawing = _getting_drawing(doc)

    slug = doc["slug"]
    owner_id = doc["ownerId"]
    dek = get_dek(db, doc)
    closed_parts = resolve_polygon_parts(db, doc, dek)
    # Strip the source extension whatever the upload format (.dxf/.svg/.dwg).
    svg_slug = slug.rsplit(".", 1)[0] + "-origin.svg"

    svg_string = create_svg_from_doc(drawing, closed_parts)
    svg_bytes = svg_string.encode("utf-8")

    write_gridfs(user_dxf_files_svg_bucket, svg_slug, svg_bytes, owner_id, dek)
    
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$set": {
            "isSvgFileExist": True,
            "svgFileSlug": svg_slug
        }}
    )
    doc["isSvgFileExist"] = True
    doc["svgFileSlug"] = svg_slug
    
def _check_handle_coverage(drawing, polygon_parts, logger, slug):
    """
    Compare how many drawing handles ended up in the saved polygonParts.

    Every entity should be attached to the part that contains it. A handle
    present in the drawing but missing from the saved parts means an entity
    was dropped (e.g. it fell outside every part contour, or its type is not
    convertible). Logged as a warning — not raised — because some entities
    can legitimately sit outside all parts; the warning surfaces real
    coverage gaps for inspection.
    """
    origin_handles = {entity.dxf.handle for entity in drawing.modelspace()}

    saved_handles = set()
    for part in polygon_parts:
        saved_handles.update(part.get("handles", []))

    missing = origin_handles - saved_handles

    logger.info(
        "handle_coverage_check",
        extra={
            "slug": slug,
            "origin_handles": len(origin_handles),
            "saved_handles": len(saved_handles),
            "missing_handles": len(missing),
        },
    )

    if missing:
        logger.warning(
            "handle_coverage_incomplete",
            extra={
                "slug": slug,
                "missing_count": len(missing),
                "missing_handles": sorted(missing),
            },
        )


def _parts_extent(parts):
    """Etendue du DESSIN COMPLET (bbox de toutes les pieces), en mm — miroir
    de `drawingExtent` du navigateur."""
    if not parts:
        return {"width": 0.0, "height": 0.0}
    minx = miny = float("inf")
    maxx = maxy = float("-inf")
    for part in parts:
        if isinstance(part, dict):
            xs, ys = zip(*part["coordinates"])
            x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
        else:
            x0, y0, x1, y1 = part.geometry.bounds
        minx = min(minx, x0)
        miny = min(miny, y0)
        maxx = max(maxx, x1)
        maxy = max(maxy, y1)
    return {"width": maxx - minx, "height": maxy - miny}


def resolve_import_scale(doc, parts) -> float:
    """Facteur d'echelle demande a la depose (lot E2) — miroir EXACT de
    `resolveScale` du navigateur.

    Soit un facteur donne (`importScale`), soit une cible en millimetres
    (`importScaleTarget`) resolue sur l'etendue MESUREE du dessin : on ne
    connait la taille d'un dessin qu'apres l'avoir lu. Rend 1.0 quand la
    demande n'a pas de sens — on ne multiplie jamais une geometrie par
    l'infini.
    """
    if doc.get("importScaleApplied"):
        # Le worker peut reprendre un fichier (reprise de file, relance) : un
        # facteur deja applique ne se rejoue pas, sinon le dessin double de
        # taille a chaque passage.
        return 1.0
    target = doc.get("importScaleTarget") or None
    if isinstance(target, dict):
        try:
            mm = float(target.get("mm"))
        except (TypeError, ValueError):
            return 1.0
        extent = _parts_extent(parts)
        span = extent["height"] if target.get("mode") == "height" else extent["width"]
        if mm <= 0 or span <= 1e-9:
            return 1.0
        return mm / span
    try:
        factor = float(doc.get("importScale") or 1.0)
    except (TypeError, ValueError):
        return 1.0
    return factor if factor > 0 else 1.0


def _rewrite_scaled_copy(doc, drawing, factor, logger):
    """Met la copie canonique a l'echelle et la REECRIT dans validDxf.

    Miroir du navigateur : c'est le DXF canonique qui est mis a l'echelle,
    puis relu par l'import ordinaire — l'aval (polygonisation, apercu, export
    par handle) ne voit qu'un dessin comme un autre.

    Lot E4-b : a la PREMIERE application d'echelle, les octets d'origine sont
    gardes sous `<slug>.orig` — c'est ce que « Reinitialiser l'echelle »
    restaure (bit-identique). Les applications suivantes ne le regardent
    plus : l'original du dessin ne change pas, seule sa copie courante.
    """
    if not doc.get("importScaleApplied"):
        try:
            dek_keep = get_dek(db, doc)
            orig_bytes = read_gridfs(valid_dxf_bucket, doc["slug"], doc["ownerId"], dek_keep)
            write_gridfs(
                valid_dxf_bucket, f"{doc['slug']}.orig", orig_bytes, doc["ownerId"], dek_keep
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "scale: keeping original copy failed",
                extra={"slug": doc["slug"], "error": str(exc)[:120]},
            )
    refused = scale_drawing(drawing, factor)
    stream = io.StringIO()
    drawing.write(stream)
    scaled_bytes = stream.getvalue().encode("utf-8")
    stream.close()
    dek = get_dek(db, doc)
    try:
        delete_owned_gridfs(valid_dxf_bucket, doc["slug"], doc["ownerId"])
    except Exception as exc:  # noqa: BLE001
        logger.info("scaled copy: delete failed", extra={"error": str(exc)[:120]})
    write_gridfs(valid_dxf_bucket, doc["slug"], scaled_bytes, doc["ownerId"], dek)
    # Le cache de lecture porte l'ANCIEN document : le vider, sinon la
    # relecture rendrait le dessin non mis a l'echelle.
    _drawing_cache.pop(_drawing_key(doc), None)
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$set": {
            "importScale": round(float(factor), 6),
            "importScaleApplied": True,
        }},
    )
    doc["importScale"] = round(float(factor), 6)
    doc["importScaleApplied"] = True
    logger.info("scaled canonical copy", extra={
        "slug": doc["slug"], "factor": factor, "entities_refused": refused})
    return refused


def _restore_original_copy(doc, logger):
    """Lot E4-b : REPLACE la copie canonique par l'originale.

    `<slug>.orig` a ete garde a la premiere application d'echelle
    (`_rewrite_scaled_copy`) ; la restaurer rend au fichier les octets de son
    import d'origine — le reste du passage est alors l'import ordinaire, et
    le retour est bit-identique. La route PATCH /scale a deja retire les
    champs d'echelle du document : aucun facteur ne se rejoue.
    """
    dek = get_dek(db, doc)
    orig_bytes = read_gridfs(valid_dxf_bucket, f"{doc['slug']}.orig", doc["ownerId"], dek)
    try:
        delete_owned_gridfs(valid_dxf_bucket, doc["slug"], doc["ownerId"])
    except Exception as exc:  # noqa: BLE001
        logger.info("scale reset: delete failed", extra={"error": str(exc)[:120]})
    write_gridfs(valid_dxf_bucket, doc["slug"], orig_bytes, doc["ownerId"], dek)
    # La copie d'origine ne sert plus : la prochaine mise a l'echelle en
    # gardera une neuve (identique — les octets restaures SONT l'original).
    try:
        delete_owned_gridfs(valid_dxf_bucket, f"{doc['slug']}.orig", doc["ownerId"])
    except Exception as exc:  # noqa: BLE001
        logger.info("scale reset: orig delete failed", extra={"error": str(exc)[:120]})
    _drawing_cache.pop(_drawing_key(doc), None)
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$unset": {"importScaleReset": ""}},
    )
    doc.pop("importScaleReset", None)
    logger.info("scale reset: original copy restored", extra={"slug": doc["slug"]})


def _combine_findings(*groups):
    """Combine source-reader and polygonizer diagnostics without dropping either count."""
    merged = {}
    for group in groups:
        for finding in group:
            code = finding["code"]
            if code not in merged:
                merged[code] = finding.copy()
            else:
                target = merged[code]
                target["count"] += finding["count"]
                if "types" in finding:
                    target["types"] = list(dict.fromkeys(target.get("types", []) + finding["types"]))
    return sorted(merged.values(), key=lambda f: (f["level"] != "attention", -f["count"]))


def _close_polygon_from_dxf(doc, logger_tag: str):
    logger = setup_logger(logger_tag)

    if doc.get("polygonParts") or doc.get("encPolygonParts"):
        logger.info("polygon_parts_already_exist", extra={"slug": doc["slug"]})

    tolerance = doc["flattening"]

    start_time = time.time()
    drawing = _getting_drawing(doc)
    # Lot E4-b : RETOUR A L'ECHELLE D'ORIGINE — replacer la copie canonique
    # par l'originale AVANT tout travail de geometrie : le reste du passage
    # est l'import ordinaire du dessin d'origine (bit-identique).
    if doc.get("importScaleReset"):
        _restore_original_copy(doc, logger)
        drawing = _getting_drawing(doc)
    imported = import_canonical(drawing, tolerance, max_entity_limit, import_time_budget_s)
    closed_parts = imported["parts"]

    # Lot E2 : ECHELLE demandee a la depose. Miroir du navigateur — mesurer
    # (l'import qu'on vient de faire), mettre le DXF canonique a l'echelle,
    # RELIRE. Une seule chaine de code : aucune branche « geometrie mise a
    # l'echelle a la main ».
    factor = resolve_import_scale(doc, closed_parts)
    if factor != 1.0 and closed_parts:
        _rewrite_scaled_copy(doc, drawing, factor, logger)
        drawing = _getting_drawing(doc)
        imported = import_canonical(drawing, tolerance, max_entity_limit, import_time_budget_s)
        closed_parts = imported["parts"]

    # Rust has already normalized, cleaned, filtered and attached source
    # entities. Re-emitting through Shapely would polygonize a second time.
    polygon_parts = [dict(part, color=color) for part, color in zip(closed_parts, pick_colors(len(closed_parts)))]
    _check_handle_coverage(drawing, polygon_parts, logger, doc["slug"])

    # Champ ADDITIF `importReport` (lot 2c) : les constats de cet import, avec
    # leur niveau et leur compte. Les fichiers déjà en base n'en ont pas et
    # continuent de s'afficher sans (même discipline que le rapport de
    # nesting, piège #19b). Une liste VIDE veut dire « rien à signaler ».
    read_findings = doc.get("importReadFindings")
    if read_findings is None:
        # Legacy canonical copies predate source-stage finding persistence.
        read_findings = build_findings({"skipped": doc.get("importSkipped") or {},
                                       "paperSpaceSkipped": doc.get("paperSpaceSkipped") or 0})
    scale = doc.get("importScale") if doc.get("importScaleApplied") else 1.0
    findings = _combine_findings(read_findings, imported["findings"], build_findings({"scaleApplied": scale}))
    logger.info("import findings", extra={"findings": findings})
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$set": {"importReport": {"findings": findings}}},
    )

    # Tous les corps ont ete ecartes a l'emission (cote sous 0,1 mm, anneau
    # reduit a moins de 3 sommets, largeur minimale sous 0,1 mm = regle W) :
    # il ne reste AUCUNE piece. Meme issue que
    # « Closed parts is 0 » plus haut (fiche en erreur) et que l'appareil, dont
    # l'import rend `parts: []` et refuse le fichier (« localImport.noParts »).
    # Stocker une fiche « terminee » sans piece donnerait une carte vide, sans
    # raison. Le constat `import.partsDropped` est deja ecrit ci-dessus.
    if len(polygon_parts) == 0:
        _record_import_error(doc, "no_closed_part")
        raise Exception("Closed parts is 0 after emission (every part dropped)")
    
    dek = get_dek(db, doc)
    if dek is not None:
        # Vault enabled: geometry is stored encrypted; the plaintext parts
        # only live in memory for the rest of this processing run.
        db["user_dxf_files"].update_one(
            {"_id": doc["_id"]},
            {
                "$set": {
                    "encPolygonParts": encrypt_polygon_parts(dek, doc["slug"], doc["ownerId"], polygon_parts)
                },
                "$unset": {"polygonParts": ""}
            }
        )
    else:
        db["user_dxf_files"].update_one(
            {"_id": doc["_id"]},
            {
                "$set": {
                    "polygonParts": polygon_parts
                }
            }
        )

    doc["polygonParts"] = polygon_parts

    end_time = time.time()
    logger.info("time taken", extra={"time": end_time - start_time})
    # Le dessin (mis a l'echelle le cas echeant) et ses pieces : l'eclatement
    # du lot E2 a besoin des handles, connus d'ici seulement.
    # Seuls les corps EMIS : un corps ecarte a l'emission n'a pas de fiche
    # fille (l'appareil n'eclate que les pieces emises).
    return drawing, closed_parts

def _exploded_names(name, total):
    """Noms des fiches d'un dessin eclate — miroir EXACT du navigateur :
    « nom (k/N).dxf », l'extension en fin de nom."""
    dot = name.rfind(".")
    base = name[:dot] if dot >= 0 else name
    suffix = name[dot:] if dot >= 0 else ""
    return [f"{base} ({k + 1}/{total}){suffix}" for k in range(total)]


def _finish_split(doc, ids, published):
    """Release a complete batch or remove only its staged rows and GridFS chunks."""
    files = db["user_dxf_files"]
    staged = {"_id": {"$in": ids}, "processingStatus": "split_staged"}
    if published:
        files.update_many(staged, {"$set": {"processingStatus": "pending"}})
    else:
        # Fence a late commit from an interrupted attempt before deleting
        # any bytes. Every new attempt reserves different object IDs.
        abort = files.update_one(
            {"_id": doc["_id"], "splitStaging": ids, "explodedInto": {"$exists": False}},
            {"$set": {"splitAborting": True}},
        )
        if not abort.matched_count:
            current = files.find_one({"_id": doc["_id"]}, {"explodedInto": 1})
            if current and current.get("explodedInto") == [f"f-{i}.dxf" for i in ids]:
                doc["explodedInto"] = current["explodedInto"]
                _finish_split(doc, ids, True)
                return
        for file_id in ids:
            try:
                user_dxf_bucket.delete(file_id)
            except NoFile:
                pass  # GridFS.delete also removes orphan chunks for this exact id.
        files.delete_many(staged)
    files.update_one({"_id": doc["_id"], "splitStaging": ids}, {"$unset": {"splitStaging": "", "splitAborting": ""}})
    doc.pop("splitStaging", None)


def _explode_into_parts(doc, drawing, parts, logger):
    """Eclatement SERVEUR (lot E2) : une fiche fichier par piece.

    Miroir du navigateur (`localImport.importLocalFiles`) : un DXF canonique
    par piece, ecrit depuis SES handles, puis repasse par l'import
    ORDINAIRE — ce sont des fiches normales (quantite, rotations, couleur,
    apercu, suppression, export par handle), pas un affichage decoupe.

    Ici, « repasser par l'import ordinaire » veut dire : deposer les octets
    du sous-ensemble comme un fichier depose, et laisser la boucle du worker
    le traiter. Aucune branche de polygonisation parallele.

    Le dessin d'origine reste en base, marque `explodedInto` — la liste du
    projet l'ecarte (il n'a jamais ete une fiche cote navigateur non plus) et
    la purge 24 h emporte ses octets comme ceux de n'importe quel fichier.

    Rend la liste des slugs crees ; vide quand il n'y a rien a eclater.
    """
    if doc.get("splitStaging"):
        _finish_split(doc, doc["splitStaging"], bool(doc.get("explodedInto")))
    if doc.get("explodedInto"):
        return doc["explodedInto"]
    total = len(parts)
    if total < 2:
        # Un seul contour : rien a eclater, la fiche unique garde son nom.
        logger.info("explode: single part, nothing to do", extra={"slug": doc["slug"]})
        return []

    dek = get_dek(db, doc)
    names = _exploded_names(str(doc.get("name") or "part.dxf"), total)
    # `uploadAt` porte l'ordre d'affichage (la liste du projet trie dessus) :
    # une milliseconde par piece, sinon dix-sept fiches ecrites dans la meme
    # milliseconde s'affichent dans un ordre arbitraire.
    base_time = doc.get("uploadAt") or datetime.now(timezone.utc)
    children = []
    records = []
    try:
        payloads = extract_parts(drawing, parts, doc.get("flattening", 0.01))
    except ExtractionMismatch:
        db["user_dxf_files"].update_one(
            {"_id": doc["_id"]},
            {"$unset": {"explodeRequested": ""},
             "$addToSet": {"importReport.findings": {"code": "files.explodeGeometryMismatch", "level": "refusal", "count": 1}}},
        )
        logger.warning("Split refused: source contours could not be preserved")
        return []
    for k in range(len(payloads)):
        file_id = ObjectId()
        child_slug = f"f-{file_id}.dxf"
        records.append({
            "_id": file_id,
            "slug": child_slug,
            "name": names[k],
            "processingStatus": "split_staged",
            "projectSlug": doc.get("projectSlug"),
            "ownerId": doc["ownerId"],
            "uploadAt": base_time + timedelta(milliseconds=k + 1),
            "flattening": doc.get("flattening", 0.01),
            "worker_tag": doc.get("worker_tag", "normal"),
            # Provenance (champs ADDITIFS) : d'ou vient cette fiche.
            "explodedFrom": doc.get("name"),
            "explodedIndex": k + 1,
            # Lot E4-c : le parent PAR SLUG — l'UI herite la quantite de la
            # fiche eclatee vers ses filles (le nom n'est pas unique).
            "explodedFromSlug": doc.get("slug"),
            # Le facteur est DEJA dans ses octets (le sous-ensemble sort du
            # dessin mis a l'echelle) : le marquer applique, sinon le worker
            # le rejouerait sur la fille.
            **({"importScale": doc["importScale"], "importScaleApplied": True}
               if doc.get("importScaleApplied") else {}),
        })
        children.append(child_slug)

    if not records:
        logger.warning("explode: no part could be written", extra={"slug": doc["slug"]})
        return []

    files = db["user_dxf_files"]
    ids = [r["_id"] for r in records]
    reserved = files.update_one(
        {"_id": doc["_id"], "splitStaging": {"$exists": False}, "explodedInto": {"$exists": False}},
        {"$set": {"splitStaging": ids}},
    )
    if not reserved.matched_count:
        raise RuntimeError("Split already in progress or file no longer available")
    doc["splitStaging"] = ids
    try:
        files.insert_many(records)
        for record, payload in zip(records, payloads):
            write_gridfs(user_dxf_bucket, record["slug"], payload, doc["ownerId"], dek, file_id=record["_id"])
        committed = files.update_one(
            {"_id": doc["_id"], "splitStaging": ids, "splitAborting": {"$exists": False}},
            {"$set": {"explodedInto": children, "explodedParts": len(children)}},
        )
        if not committed.matched_count:
            raise RuntimeError("Source file changed during split")
    except Exception:
        # A lost acknowledgement can follow a successful publication. Never
        # remove its children. If Mongo is unavailable the journal survives.
        parent = files.find_one({"_id": doc["_id"]}, {"explodedInto": 1})
        if not parent or parent.get("explodedInto") != children:
            _finish_split(doc, ids, False)
            if doc.get("explodedInto"):
                return doc["explodedInto"]
            if not parent:
                raise
            files.update_one({"_id": doc["_id"], "splitStaging": {"$exists": False}, "explodedInto": {"$exists": False}}, {
                "$unset": {"explodeRequested": ""},
                "$addToSet": {"importReport.findings": {"code": "files.explodeSaveFailed", "level": "refusal", "count": 1}},
            })
            logger.warning("Split storage failed; original drawing retained")
            return []
    doc["explodedInto"] = children
    _finish_split(doc, ids, True)
    logger.info("explode: parts created", extra={
        "slug": doc["slug"], "parts": len(children), "requested": total})
    return children


def _set_valid_entity_count(doc):
    drawing = _getting_drawing(doc)
    entity_count = len(drawing.modelspace())
    
    if entity_count == 0:
        raise Exception("Entity count is 0")
    
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {
            "$set": {
                "validEntityCount": entity_count
            }
        }
    )
    
    return entity_count

# Lot 2a (docs/PLAN-IMPORT-2026-09-09.md §9.2) : plafond d'entités relevé à
# 10 000 (999 refusait 11 fichiers réels que ce worker lit) et budget de temps
# de 20 s par fichier, contrôlé PENDANT le travail. Miroirs navigateur :
# geometryClient.IMPORT_MAX_ENTITIES / IMPORT_TIME_BUDGET_MS.
max_entity_limit = max_entity_limit_from_env()
import_time_budget_s = time_budget_s_from_env()

settings_logger = setup_logger('settings_logger')
settings_logger.info("Max entity limit set", extra={"max_entity_limit": max_entity_limit})
settings_logger.info("Import time budget set", extra={"import_time_budget_s": import_time_budget_s})


def _park_too_heavy(doc, heavy, logger):
    """Fichier refusé par une borne d'import : le tag de reroute reste
    INCHANGÉ (`1k_entity_count`, connu de la file et de l'UI) et le détail
    chiffré part dans un champ ADDITIF (piège #19b)."""
    logger.warning("Import refused: too heavy", extra=heavy.as_dict())
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {"$set": {
            "worker_tag": "1k_entity_count",
            "importRefusal": heavy.as_dict(),
        }}
    )

def process_file(doc):
    _drawing_cache.clear()
    
    start_time = time.time()
    logger = setup_logger("core_fileprocessing")
    logger.info("Processing file", extra={"doc": doc["slug"]})

    if doc.get("explodedInto"):
        if doc.get("splitStaging"):
            try:
                _finish_split(doc, doc["splitStaging"], True)
            except PyMongoError:
                return False
        return True

    _make_dxf_copy(doc)
    entity_count = _set_valid_entity_count(doc)
    
    if entity_count > max_entity_limit:
        _park_too_heavy(
            doc,
            ImportTooHeavy(
                REASON_ENTITIES,
                entity_count=entity_count,
                max_entities=max_entity_limit,
            ),
            logger,
        )
        return False
    
    try:
        stored_parts = None
        if doc.get("explodeRequested") and not doc.get("importScaleReset") and (doc.get("polygonParts") or doc.get("encPolygonParts")):
            # A stored drawing must be checked against the shapes its owner
            # actually saw, including shapes saved by earlier importers.
            candidate = resolve_polygon_parts(db, doc, get_dek(db, doc))
            if resolve_import_scale(doc, candidate) == 1.0:
                stored_parts = candidate
        if stored_parts is not None:
            drawing = _getting_drawing(doc)
            closed_parts = stored_parts
        else:
            drawing, closed_parts = _close_polygon_from_dxf(doc, "dxf_polygonizer")
    except ImportTooHeavy as heavy:
        _park_too_heavy(doc, heavy, logger)
        return False

    # Lot E2 : ECLATEMENT demande a la depose. Les fiches filles repartent
    # dans la file comme des fichiers deposes ; le dessin d'origine est
    # marque et disparait de la liste du projet — inutile donc de lui
    # fabriquer un apercu.
    exploded = doc.get("explodedInto") or []
    if doc.get("splitStaging") or (doc.get("explodeRequested") and not exploded):
        try:
            exploded = _explode_into_parts(doc, drawing, closed_parts, logger)
        except PyMongoError:
            # Defer journal recovery through the worker's bounded retry.
            return False
    if not exploded and not (stored_parts is not None and doc.get("isSvgFileExist")):
        _make_svg_file(doc)
    
    end_time = time.time()
    logger.info("time taken", extra={"time": end_time - start_time})
    
    original_processing_time = doc.get("processingTime", 0)
    
    db["user_dxf_files"].update_one(
        {"_id": doc["_id"]},
        {
            "$set": {
                "processingTime": original_processing_time + (end_time - start_time),
            }
        }
    )
    
    return True
