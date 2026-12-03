"""Run the browser's Rust geometry kernel on the server's canonical DXF stream."""
import io
import json
import os
import subprocess

from core.import_budget import ImportTooHeavy, REASON_TIME, max_entity_limit_from_env, time_budget_s_from_env


class ExtractionMismatch(ValueError):
    """The source cannot be split into independently faithful cut files."""


def _drawing_bytes(drawing):
    stream = io.StringIO()
    drawing.write(stream)
    return stream.getvalue().encode("utf-8")


def _native(args, request, timeout):
    return subprocess.run(
        [os.environ.get("NEST_IMPORT_BIN", "nest-import-cli"), *args],
        input=request, capture_output=True, timeout=timeout if timeout > 0 else None,
    )


def import_canonical(drawing, tolerance, max_entities, budget_s):
    """Polygonize the mm-normalized stored drawing; keep its actual entity handles."""
    budget_ms = max(1, round(1000 * budget_s)) if budget_s > 0 else 0
    try:
        run = _native(["--import-canonical", str(tolerance), str(max_entities), str(budget_ms)],
                      _drawing_bytes(drawing), budget_s)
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
    if any(part is None for part in specs):
        raise ExtractionMismatch("part_extraction_mismatch")
    budget = time_budget_s_from_env()
    header = json.dumps({"parts": specs, "tol": tolerance, "sourceHandles": True,
                         "limits": [max_entity_limit_from_env(), max(0, round(budget * 1000))]},
                        separators=(",", ":"), allow_nan=False)
    request = header.encode("utf-8") + b"\n" + _drawing_bytes(drawing)
    result = _native(["--extract-parts"], request, budget)
    if result.returncode == 3:
        raise ExtractionMismatch("part_extraction_mismatch")
    result.check_returncode()
    output = io.BytesIO(result.stdout)
    children = []
    for _ in parts:
        size = int.from_bytes(output.read(4), "little")
        child = output.read(size)
        if not size or len(child) != size:
            raise RuntimeError("Incomplete DXF extraction")
        children.append(child)
    if output.read(1):
        raise RuntimeError("Unexpected trailing DXF data")
    return children
