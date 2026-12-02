"""Engine bins and delivered sheet supply. Mirrors app/utils/sheetStock.js."""
from functools import cmp_to_key
import time

from core.edge import js_round
from core.engine import EngineError
from core.nesting_input_builder import build_bin


# Same technical ceiling as shared/constants/payment.constants.js.
MAX_SHEETS_PER_JOB = 1000


def effective_sheets(sheets):
    open_formats = sum(row.get("unlimited") is True for row in sheets)
    if not open_formats:
        return sheets
    finite = sum(max(0, int(row["count"])) for row in sheets
                 if row.get("unlimited") is not True)
    quantity = max(1, (MAX_SHEETS_PER_JOB - finite) // open_formats)
    return [dict(row, count=quantity) if row.get("unlimited") is True else row
            for row in sheets]


def sheet_bins(sheets, engine_sheets, edge_shift):
    """Return bins, format IDs, and new-sheet bin IDs (None for legacy jobs)."""
    active = [i for i, row in enumerate(sheets) if int(row["count"]) > 0]
    stock = [i for i in active if sheets[i].get("unlimited") is not True]
    opened = [i for i in active if sheets[i].get("unlimited") is True]
    areas = [float(row["width"]) * float(row["height"]) for row in engine_sheets]
    bins = []
    formats = {}

    def add(i, count, cost):
        eid = len(bins)
        formats[eid] = i
        row = engine_sheets[i]
        bins.append(dict(build_bin(eid, count, float(row["width"]), float(row["height"])),
                         cost=cost))

    if stock and opened:
        remaining = 0
        for i in stock:
            add(i, 1, 0)
            extra = int(sheets[i]["count"]) - 1
            if extra:
                add(i, extra, 1)
                remaining += extra
        minimum = min(areas[i] for i in opened)
        for i in opened:
            add(i, int(sheets[i]["count"]), (remaining + 1) * max(1, js_round(areas[i] / minimum * 100)))
    elif active:
        minimum = min(areas[i] for i in active)
        round_cost = js_round if edge_shift or opened else round
        for i in active:
            add(i, int(sheets[i]["count"]), max(1, round_cost(areas[i] / minimum * 100)))
    new_bins = {eid for eid, i in formats.items() if sheets[i].get("unlimited") is True}
    return bins, formats, new_bins if opened else None


def ordered_layouts(layouts, new_bins):
    """Empty structural placeholders consume neither a sheet nor an export rank."""
    return sorted((layout for layout in layouts if layout.get("placed_items")),
                  key=lambda layout: layout.get("container_id", 0) in new_bins)


def tag_and_score(metrics, layouts, new_bins, bins, is_spp, unplaced):
    new_cost = stock_area = stock_sheets = 0
    for row, layout in zip(metrics, layouts, strict=True):
        eid = 0 if is_spp else layout.get("container_id", 0)
        row["supply"] = "new" if eid in new_bins else "stock"
        if row["partCount"] > 0:
            if eid in new_bins:
                new_cost += 1 if is_spp else bins[eid]["cost"]
            else:
                stock_area += row["partsAreaMm2"]
                stock_sheets += 1
    return unplaced, new_cost, stock_area, stock_sheets


def _compare_scores(a, b):
    ua, ca, aa, sa = a
    ub, cb, ab, sb = b
    return ua - ub or ca - cb or (ab - aa if abs(ab - aa) > 1 else 0) or sa - sb


def prioritize_alternatives(alternatives, scores):
    alternatives.sort(key=cmp_to_key(lambda a, b: _compare_scores(scores[id(a)], scores[id(b)])))


def solve_stock_variants(instance, config, new_bins, solve):
    """Split the existing walks between both stock cost recipes, as in the browser."""
    bins = instance.get("bins") or []
    walks = config.get("n_workers", 1)
    budget = config["time_budget_sec"]
    classes = len(config.get("biases") or ["left", "bottom", "balanced"])
    if (new_bins is None or walks < 2 * classes or budget < 2
            or not any(b["id"] not in new_bins and b["cost"] > 0 for b in bins)):
        return solve(instance, config)

    start = time.monotonic()
    first_walks = (walks + 1) // 2
    try:
        first = solve(instance, dict(config, n_workers=first_walks, time_budget_sec=budget // 2))
    except EngineError as exc:
        if exc.kind or time.monotonic() - start + 1 >= budget:
            raise
        first = []
    remaining = int(budget - (time.monotonic() - start))
    if remaining < 1:
        return first
    free = dict(instance, bins=[b if b["id"] in new_bins else dict(b, cost=0) for b in bins])
    try:
        second = solve(free, dict(config, n_workers=walks - first_walks, time_budget_sec=remaining,
                                  prng_seed=(config["prng_seed"] + first_walks) % (1 << 64)), first_walks)
    except EngineError:
        # The first recipe already produced a feasible solution. Cancellation propagates.
        if first:
            return first
        raise

    from core.structure import _shoelace
    areas = {}
    for item in instance["items"]:
        data = item["shape"]["data"]
        areas[item["id"]] = _shoelace(data["outer"] if isinstance(data, dict) else data)
    best = {}
    for alt in first + second:
        layouts = alt["solution"]["layouts"]
        metrics = [{"partCount": len(layout["placed_items"]),
                    "partsAreaMm2": sum(areas[pi["item_id"]] for pi in layout["placed_items"])}
                   for layout in layouts]
        # Demand is constant. Maximizing placed count minimizes missing count.
        score = tag_and_score(metrics, layouts, new_bins, bins, False,
                              -sum(row["partCount"] for row in metrics))
        bias = alt.get("bias")
        if bias not in best or _compare_scores(score, best[bias][0]) < 0:
            best[bias] = (score, alt)
    return [alt for score, alt in best.values()]
