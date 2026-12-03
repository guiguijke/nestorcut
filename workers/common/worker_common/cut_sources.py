"""Native DXF import/extraction transport shared by both Python workers."""
import io
import json
import os
import subprocess

MAX_ENTITY_LIMIT_DEFAULT = 10000
TIME_BUDGET_S_DEFAULT = 60.0


def max_entity_limit_from_env():
    return int(os.environ.get("MAX_ENTITY_LIMIT", str(MAX_ENTITY_LIMIT_DEFAULT)))


def time_budget_s_from_env():
    return float(os.environ.get("IMPORT_TIME_BUDGET_S", str(TIME_BUDGET_S_DEFAULT)))


class ExtractionMismatch(ValueError):
    """The requested source selection could not be verified against its stored contour."""


def drawing_bytes(drawing):
    stream = io.StringIO()
    drawing.write(stream)
    return stream.getvalue().encode("utf-8")


def run_native(args, request, timeout):
    return subprocess.run(
        [os.environ.get("NEST_IMPORT_BIN", "nest-import-cli"), *args],
        input=request, capture_output=True, timeout=timeout if timeout > 0 else None,
    )


def extract_cut_parts(source_bytes, specs, tolerance, *, pose_handles=None):
    if any(part is None for part in specs):
        raise ExtractionMismatch("part_extraction_mismatch")
    budget = time_budget_s_from_env()
    header = json.dumps({"parts": specs, "tol": tolerance, "sourceHandles": True,
                         **({"poseHandles": list(pose_handles)} if pose_handles is not None else {}),
                         "limits": [max_entity_limit_from_env(), max(0, round(budget * 1000))]},
                        separators=(",", ":"), allow_nan=False)
    request = header.encode("utf-8") + b"\n" + source_bytes
    result = run_native(["--extract-parts"], request, budget)
    if result.returncode == 3:
        raise ExtractionMismatch("part_extraction_mismatch")
    result.check_returncode()
    output = io.BytesIO(result.stdout)
    children = []
    while frame := output.read(4):
        if len(frame) != 4 or len(children) >= len(specs):
            raise RuntimeError("Unexpected DXF extraction frame")
        size = int.from_bytes(frame, "little")
        child = output.read(size)
        if not size or len(child) != size:
            raise RuntimeError("Incomplete DXF extraction")
        children.append(child)
    if not children or (pose_handles is None and len(children) != len(specs)):
        raise RuntimeError("Missing DXF extraction frames")
    return children
