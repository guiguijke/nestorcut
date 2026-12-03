"""Analysis of a server-side drawing by the shared Rust geometry kernel."""
import json
import subprocess
from worker_common.cut_sources import ExtractionMismatch, drawing_bytes, extract_cut_parts, run_native
from core.import_budget import ImportTooHeavy, REASON_TIME


def import_canonical(drawing, tolerance, max_entities, budget_s):
    """Polygonize the mm-normalized stored drawing; keep its actual entity handles."""
    budget_ms = max(1, round(1000 * budget_s)) if budget_s > 0 else 0
    try:
        run = run_native(["--import-canonical", str(tolerance), str(max_entities), str(budget_ms)],
                      drawing_bytes(drawing), budget_s)
    except subprocess.TimeoutExpired as exc:
        raise ImportTooHeavy(REASON_TIME, entity_count=len(drawing.modelspace()),
                             elapsed_s=budget_s, budget_s=budget_s) from exc
    run.check_returncode()
    envelope = json.loads(run.stdout)
    if envelope["status"] == "refused":
        refusal = envelope["refusal"]
        raise ImportTooHeavy(refusal["reason"], entity_count=refusal["entities"],
                             max_entities=refusal["maxEntities"],
                             elapsed_s=refusal["elapsedMs"] / 1000, budget_s=budget_s)
    return envelope["result"]


def extract_parts(drawing, parts, tolerance):
    specs = [part if isinstance(part, dict) else part.to_mongo_dict() for part in parts]
    return extract_cut_parts(drawing_bytes(drawing), specs, tolerance)
