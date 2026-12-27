"""nesting_process avec un VRAI disque (statistiques d'écart remplies, aucun
bouchon de convert_files_to_input_items) : la configuration du moteur reçoit
l'espacement INTERNE, verify_layout reçoit le DEMANDÉ et la marge."""
import io
import math
import sys
import types
from pathlib import Path

import ezdxf
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent.parent / "common"))

sys.modules.setdefault(
    "worker_common.mongo",
    types.SimpleNamespace(db=None, get_bucket=lambda name: None),
)

import core.main as m
from worker_common.geometry.dxf_parser import flatten_entity


def _disc(r, n=160):
    pts = [[r * math.cos(2 * math.pi * i / n), r * math.sin(2 * math.pi * i / n)] for i in range(n)]
    return pts + [pts[0]]


class _Coll:
    def __init__(self, docs=None):
        self.docs = list(docs or [])

    def update_one(self, flt, update, *a, **kw):
        doc = next((d for d in self.docs
                    if d.get("_id") == flt.get("_id") or d.get("slug") == flt.get("slug")),
                   self.docs[0] if self.docs else None)
        if doc is None:
            return
        for k, v in update.get("$set", {}).items():
            t = doc
            parts = k.split(".")
            for p in parts[:-1]:
                t = t.setdefault(p, {})
            t[parts[-1]] = v
        for k in update.get("$unset", {}):
            doc.pop(k, None)

    def find_one(self, flt, *a, **kw):
        return next((d for d in self.docs
                     if all(d.get(k) == v for k, v in flt.items())), {"slug": flt.get("slug")})

    def insert_one(self, *a, **kw):
        return None


class _Db(dict):
    def __getitem__(self, name):
        if name not in self:
            self[name] = _Coll()
        return dict.__getitem__(self, name)


def test_engine_gets_internal_and_verify_layout_gets_requested(monkeypatch):
    monkeypatch.setenv("NEST_REVEAL_STEP_SEC", "0")
    ring = _disc(50)
    doc = {
        "_id": "job-sp", "slug": "sp-1", "projectSlug": "p1", "ownerId": "u1",
        "status": "processing",
        "files": [{"slug": "disc", "count": 2, "rotations": [0.0]}],
        "params": {"sheets": [{"width": 1000.0, "height": 1000.0, "count": 1}],
                   "space": 2.0, "fillHoles": True, "timeBudgetSec": 3,
                   "alternativesCount": 1, "directions": ["left"], "vcores": 1},
    }
    jobs = _Coll([doc])
    monkeypatch.setattr(m, "db", _Db(nesting_jobs=jobs))
    monkeypatch.setattr(m, "get_dek", lambda db, owner: None)
    # Seule la lecture des polygones est remplacée : la conversion, la
    # simplification et les statistiques d'écart sont les VRAIES.
    monkeypatch.setattr(m, "resolve_polygon_parts", lambda db_, d, dek: [
        {"coordinates": ring, "holes": [], "handles": ["A"], "color": None}])

    seen = {}

    def fake_run_engine(instance, config, problem_type, on_event=None,
                        should_cancel=None, **kw):
        seen["config"] = config
        return [{
            "rank": 0, "seed": 1, "bias": "left", "iterations": 1,
            "evaluations": 1, "used_height": 100.0, "finish": None,
            "solution": {"layouts": [{"container_id": 0, "placed_items": [
                {"item_id": 0, "transformation": {"rotation": 0.0, "translation": [100.0, 100.0]}},
                {"item_id": 0, "transformation": {"rotation": 0.0, "translation": [300.0, 100.0]}},
            ]}], "density": 0.1, "cost": 1, "strip_width": 400.0},
            "metrics": {"density": 0.1, "cost": 1, "strip_width": 400.0, "layout_count": 1},
        }]

    monkeypatch.setattr(m, "run_engine", fake_run_engine)

    calls = []
    real_verify = m.verify_layout

    def spy_verify(containers, input_items, space=0.0, margin=0.0):
        calls.append((space, margin))
        return real_verify(containers, input_items, space, margin)

    monkeypatch.setattr(m, "verify_layout", spy_verify)

    try:
        m.nesting_process(doc)
    except Exception:
        # La suite (export, enregistrement) n'est pas l'objet du test ; ce
        # qui compte est ce que le moteur et la vérification ont reçu.
        pass

    internal = seen["config"]["min_item_separation"]
    margin = internal - 2.0
    assert 0 < margin <= 0.12
    assert calls, "verify_layout n'a pas été appelé"
    for space, m_ in calls:
        assert space == 2.0  # le DEMANDÉ, jamais l'interne
        assert m_ == pytest.approx(margin, abs=1e-9)


@pytest.mark.parametrize(('unit', 'scale', 'insunits', 'project', 'source_owner'),
                         [('mm', 1, 4, 'p1', 'u1'), ('inch', 25.4, 1, 'p1', 'u1'),
                          ('mm', 1, 4, 'demo', 'demo')])
@pytest.mark.parametrize('case', ['tangent', 'tangent_partial', 'tangent_bad_source', 'fallback', 'fallback_unplaced'])
def test_circle_overlap_is_discarded_before_real_export(monkeypatch, unit, scale, insunits, project, source_owner, case):
    engine_has_tangent = case.startswith('tangent')
    monkeypatch.setenv('NEST_REVEAL_STEP_SEC', '0')
    source = ezdxf.new()
    # Ancien validDxf : le dessin est déjà en mm malgré cet en-tête.
    source.header['$INSUNITS'] = 6
    origin = (2.3, -1.7)
    radius = 8.5
    circle = source.modelspace().add_circle(origin, radius)
    points, handle = flatten_entity(circle, 0.01)
    ring = [(p.x, p.y) for p in points]
    if not engine_has_tangent:
        # L'arrondi historique peut faire dépasser l'échantillon du vrai cercle.
        ring[0] = ring[-1] = (ring[0][0] + 0.00005, ring[0][1])
    simplified, _ = m._simplify_part(ring, [])
    (x0, y0), (x1, y1) = simplified[:2]
    normal = math.atan2(y0 + y1 - 2 * origin[1], x0 + x1 - 2 * origin[0])
    drawing = io.StringIO()
    source.write(drawing)

    job = {
        '_id': 'job-circles', 'slug': 'circles', 'projectSlug': project, 'ownerId': 'u1',
        'status': 'processing', 'files': [{'slug': 'disc', 'count': 2, 'rotations': [0.0, 180.0]}],
        'params': {'sheets': [{'width': 100 if engine_has_tangent else 18,
                               'height': 51 if case == 'fallback_unplaced' else (100 if engine_has_tangent else 34),
                               'count': 1}], 'space': 0,
                   'alternativesCount': 2, 'directions': ['left', 'bottom'], 'vcores': 1,
                   'outputUnit': unit},
    }
    if case in ('tangent_partial', 'tangent_bad_source'):
        job['files'].append({'slug': 'unused', 'count': 1})
    elif case == 'fallback_unplaced':
        job['files'].append({'slug': 'unplaced-disc', 'count': 1})
    monkeypatch.setattr(m, 'db', _Db(nesting_jobs=_Coll([job])))
    monkeypatch.setattr(m, 'get_dek', lambda db, owner: None)
    monkeypatch.setattr(m, 'resolve_polygon_parts', lambda db_, d, dek: [
        {'coordinates': ring, 'holes': [], 'handles': [handle]},
    ])

    def read_source(_bucket, slug, owner, *_):
        assert owner == source_owner
        if slug == 'unused' and case == 'tangent_bad_source':
            raise OSError('unreadable DXF')
        assert slug == 'disc' or (slug == 'unplaced-disc' and case == 'fallback_unplaced')
        return drawing.getvalue().encode('ascii')

    monkeypatch.setattr(m, 'read_gridfs', read_source)
    exported = {}

    def save_dxf(owner, name, doc, _dek):
        assert owner == job['ownerId']
        stream = io.StringIO()
        doc.write(stream)
        exported[name] = ezdxf.read(io.StringIO(stream.getvalue()))

    monkeypatch.setattr(m, 'save_dxf_result', save_dxf)
    monkeypatch.setattr(m, 'save_svg_result', lambda *args, **kwargs: None)

    def alt(rank, bias, gap):
        distance = 2 * radius + gap
        x = 35 + distance * math.cos(normal)
        y = 35 + distance * math.sin(normal)
        placed = [
            {'item_id': 0, 'transformation': {'rotation': 0, 'translation': [35 - origin[0], 35 - origin[1]]}},
            {'item_id': 0, 'transformation': {'rotation': 180, 'translation': [x + origin[0], y + origin[1]]}},
        ]
        return {'rank': rank, 'seed': rank, 'bias': bias, 'iterations': 1, 'used_height': 55,
                'solution': {'layouts': [{'container_id': 0, 'placed_items': placed}], 'cost': 1,
                             'strip_width': 55, 'density': 0.1},
                'metrics': {'density': 0.1, 'strip_width': 55, 'layout_count': 1}}

    candidates = [alt(0, 'left', -0.02)]
    if case == 'tangent_bad_source':
        placements = candidates[0]['solution']['layouts'][0]['placed_items']
        placements[1] = {**placements[0], 'item_id': 1}
    if engine_has_tangent:
        candidates.append(alt(1, 'bottom', 0))
    monkeypatch.setattr(m, 'run_engine', lambda *args, **kwargs: candidates)
    m.nesting_process(job)

    assert [a['strategy'] for a in job['alternatives']] == ['bottom' if engine_has_tangent else 'grid']
    discarded = job['discardedAlternatives'][0]['verification']
    if case == 'tangent_bad_source':
        assert discarded['duplicatePoses'] == 1
    else:
        assert discarded['circleOverlap']['gapMm'] == pytest.approx(-0.02)
    assert len(exported) == 1
    output = next(iter(exported.values()))
    assert output.header['$INSUNITS'] == insunits
    discs = list(output.modelspace().query('CIRCLE'))
    assert len(discs) == (3 if case == 'fallback_unplaced' else 2)
    centers = [tuple(e.ocs().to_wcs(e.dxf.center))[:2] for e in discs]
    start = 35 if engine_has_tangent else radius
    assert centers[0] == pytest.approx((start / scale, start / scale))
    for first, second in zip(centers, centers[1:]):
        assert math.dist(first, second) == pytest.approx(2 * radius / scale, abs=1e-12)
    assert [e.dxf.radius for e in discs] == pytest.approx([radius / scale] * len(discs))
    verify = job['alternatives'][0]['report']
    assert verify['overlapFree'] is True
    assert verify['spacingOk'] is True
    assert verify['smallestGapMm'] == 0
    assert verify['unplaced'] == (1 if case in ('tangent_partial', 'tangent_bad_source') else 0)
