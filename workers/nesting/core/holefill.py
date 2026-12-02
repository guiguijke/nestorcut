"""J-085 / D-MOT-16 — trou-filling à l'échelle (partagée serveur + client).

Ordre de solve : (1) remplir les trous en maximisant la surface, (2) nicher
les méta-pièces (hôtes fermés) + pièces restantes. Deux passes :

- **pre-pass** (`plan_hole_fills` / `expand_packs`) : packer générique
  (pinwheel même type + glouton aire-d'abord). Repli automatique sur le
  pinwheel J-085 historique (1 hôte + 1 filler, 4/4) si le packer lève,
  dépasse son budget, ou score moins bien. Hôtes avec au moins un filler
  → trous FERMÉS dans l'instance de solve (piège #3b).
- **post-pass** (`apply_hole_fill`) : après le solve, recomplète les trous
  restés vides avec le même packer (repli pinwheel 4).

Validation d'ajustement (piège #3) : l'inflation jagua ±space/2 des DEUX
côtés impose filler ⊆ trou ⊖ space et distance ≥ space entre fillers. Toute
validation érode donc le trou de `space` en entier (pas space/2 : le
candidat est testé non-inflaté).

La convention de transform est celle de parse_result_containers :
monde = R(rot)·local + translation, appliquée AS-IS au repère d'origine —
le secteur a son centre d'arc en (0,0), donc translation = centre du trou.

Miroir navigateur : app/composables/localBridge.js (applyHoleFill/expandMeta).
"""
import math
import time

from shapely.geometry import Polygon
from shapely.affinity import rotate, translate

PINWHEEL = (0.0, 90.0, 180.0, 270.0)
CAPACITY = 4
# Bruit de mesure overlap (mm²) — en dessous c'est du contact, pas un
# chevauchement (aligné sur metrics.OVERLAP_EPS_MM2).
OVERLAP_EPS = 0.01
# Budget du glouton (repli pinwheel si dépassé — D-MOT-16 fallback perfs).
PACK_BUDGET_SEC = 0.4
PACK_GRID = 8
# Contact exact (dist == space) permis, comme l'inflation jagua.
_SPACE_EPS = 1e-6


# §17.3 : tolérance de la validation du post-pass, ALIGNÉE sur celle de la
# vérification aval (`verify_layout` : `spacingOk = écart >= space - 0,01`).
# Le post-pass et la vérification doivent dire la même chose du même layout.
PAIR_SLACK_MM = 0.01


def _placed(item, rot_deg, tx, ty):
    return translate(rotate(Polygon(item["coords"]), rot_deg, origin=(0, 0)), tx, ty)


def _placed_material(item, rot_deg, tx, ty):
    """Polygone POSÉ avec ses TROUS SOUSTRAITS — la matière réelle.

    Piège #4 : la matière d'un hôte s'arrête au bord de ses trous. Un filler
    niché dans un trou est légal ; le comparer à l'anneau EXTERNE de son
    hôte le déclarerait en conflit et interdirait tout remplissage (miroir
    exact de `_placedMaterial` côté JS)."""
    holes = item.get("holes") or []
    return translate(
        rotate(Polygon(item["coords"], holes), rot_deg, origin=(0, 0)),
        tx, ty,
    )


def _centroid(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (sum(xs) / len(xs), sum(ys) / len(ys))


def _violates_spacing(cand, placed, space):
    """True si cand est à moins de `space` d'un placement (ou le chevauche
    quand space == 0 — le contact y est permis)."""
    for q in placed:
        if space > 0:
            if cand.buffer(space / 2).intersects(q.buffer(space / 2)):
                return True
        elif cand.intersection(q).area > OVERLAP_EPS:
            return True
    return False


def _conflicts_with_sheet(cand_mat, row, self_entry, space):
    """§17.3 — la pose est-elle en conflit avec la TÔLE ?

    Portée TÔLE et non trou : comparée à tous les occupants sauf l'entrée
    qu'on déplace, dans leur état COURANT (les pièces déjà relocalisées par
    la même passe comptent — c'est ainsi que deux pièces envoyées au même
    emplacement se voient). Seuil `space - 0,01`, celui du rapport."""
    lim = max(0.0, float(space) - PAIR_SLACK_MM)
    for e in row:
        if e is self_entry:
            continue
        other = e[5]
        if other is None:
            continue
        d = cand_mat.distance(other)
        if (d < lim) if space > 0 else (cand_mat.intersection(other).area > OVERLAP_EPS):
            return True
    return False


def _sheet_violations(row, space):
    """(paires sous le seuil, poses dupliquées) d'une tôle — la mesure qui
    arme la ceinture du §17.3."""
    lim = max(0.0, float(space) - PAIR_SLACK_MM)
    under = 0
    duplicates = 0
    for i in range(len(row)):
        for j in range(i + 1, len(row)):
            a, b = row[i], row[j]
            if a[5] is None or b[5] is None:
                continue
            d = a[5].distance(b[5])
            bad = (d < lim) if space > 0 else (a[5].intersection(b[5]).area > OVERLAP_EPS)
            if not bad:
                continue
            under += 1
            if (a[0]["id"] == b[0]["id"]
                    and abs(a[1] - b[1]) < 1e-6
                    and abs(a[2] - b[2]) < 1e-6
                    and abs(a[3] - b[3]) < 1e-6):
                duplicates += 1
    return under, duplicates


def _ring_key(coords):
    """Clé de mémoïsation (hashable) d'un anneau — coordonnées float."""
    return tuple((float(x), float(y)) for x, y in coords)


# P2 (audit perf 2026-09-05) : la capacité pinwheel est réinterrogée pour
# chaque instance d'hôte et chaque frame de décoration live avec les MÊMES
# coordonnées LOCALES (la validité est invariante par la transform de
# l'hôte posé, cf. docstring). Mémoïsation par (trou, filler, space,
# rotations) — les hôtes d'une même classe partagent l'entrée.
from functools import lru_cache


@lru_cache(maxsize=4096)
def _pinwheel_capacity_cached(hole_key, filler_key, space, rots):
    hole = Polygon(hole_key)
    inner = hole.buffer(-float(space)) if space > 0 else hole
    if inner.is_empty:
        return ()
    cx, cy = _centroid(hole_key)
    filler = Polygon(filler_key)
    valid, placed = [], []
    for rot in rots:
        cand = translate(rotate(filler, rot, origin=(0, 0)), cx, cy)
        if not inner.contains(cand):
            continue
        if _violates_spacing(cand, placed, space):
            continue
        valid.append(rot)
        placed.append(cand)
    return tuple(valid)


def pinwheel_capacity(hole_ring, filler_coords, space, allowed=None):
    """Rotations du pinwheel VALIDÉES pour un filler dans un trou, calculées
    une fois en coords LOCALES (la validité est invariante par la transform
    de l'hôte posé). Sémantique exacte du moteur : trou érodé de `space`,
    espacement ≥ `space` entre fillers (piège #3). `allowed` restreint aux
    orientations permises de l'item (défaut : les 4). Ordre pinwheel
    conservé ; [] si aucune rotation ne valide (trou trop petit, forme
    inadaptée) — l'appelant doit alors renoncer au pre-pass meta.
    Mémoïsée (P2) : résultat identique, la liste renvoyée est une copie."""
    rots = [r for r in PINWHEEL if allowed is None or r in allowed]
    return list(_pinwheel_capacity_cached(
        _ring_key(hole_ring), _ring_key(filler_coords), float(space), tuple(rots)
    ))


def _violates_spacing_loose(cand, placed, space):
    """True si dist < space (le contact exact est permis — sémantique jagua)."""
    for q in placed:
        if space > 0:
            if cand.distance(q) + _SPACE_EPS < space:
                return True
        elif cand.intersection(q).area > OVERLAP_EPS:
            return True
    return False


def pack_hole(hole_ring, candidates, space, deadline=None):
    """Place le maximum d'aire de fillers dans un trou.

    `candidates` : [{id, coords, rotations, remaining, area}]. Ne mute pas
    le stock. Deux stratégies, on garde la meilleure : pinwheel même type
    (existant) puis glouton plus grande aire + grille. Budget `deadline`
    (time.monotonic) : au-delà on renvoie le pinwheel déjà calculé.
    """
    space = float(space or 0)
    hole = Polygon(hole_ring)
    inner = hole.buffer(-space) if space > 0 else hole
    if inner.is_empty:
        return []
    cx, cy = _centroid(hole_ring)

    def timed_out():
        return deadline is not None and time.monotonic() > deadline

    def try_pose(coords, rot, tx, ty, placed_polys):
        cand = translate(rotate(Polygon(coords), rot, origin=(0, 0)), tx, ty)
        if not inner.contains(cand):
            return None
        if _violates_spacing_loose(cand, placed_polys, space):
            return None
        return cand

    # --- stratégie 1 : meilleur pinwheel mono-type ---
    best, best_area = [], 0.0
    for cand in candidates:
        if cand.get("remaining", 0) <= 0:
            continue
        allowed = cand.get("rotations")
        allowed_set = set(allowed) if allowed else None
        rots = pinwheel_capacity(hole_ring, cand["coords"], space, allowed=allowed_set)
        n = min(len(rots), int(cand["remaining"]))
        if n <= 0:
            continue
        area = n * float(cand["area"])
        if area > best_area:
            best_area = area
            best = [
                {"fillId": cand["id"], "rot": float(rots[i]), "lx": cx, "ly": cy, "area": float(cand["area"])}
                for i in range(n)
            ]

    if timed_out():
        return best
    active_types = [c for c in candidates if int(c.get("remaining") or 0) > 0]
    if len(active_types) <= 1 and best:
        return best

    # --- stratégie 2 : glouton aire-d'abord + grille ---
    stock = {c["id"]: int(c.get("remaining") or 0) for c in candidates}
    order = sorted(candidates, key=lambda c: -float(c.get("area") or 0))
    greedy, greedy_polys = [], []
    minx, miny, maxx, maxy = inner.bounds

    def positions():
        yield cx, cy
        if maxx > minx and maxy > miny:
            for i in range(PACK_GRID):
                for j in range(PACK_GRID):
                    tx = minx + (i + 0.5) * (maxx - minx) / PACK_GRID
                    ty = miny + (j + 0.5) * (maxy - miny) / PACK_GRID
                    yield tx, ty

    progressed = True
    while progressed and not timed_out():
        progressed = False
        for cand in order:
            if stock.get(cand["id"], 0) <= 0:
                continue
            rots = cand.get("rotations") or list(PINWHEEL)
            placed_one = False
            for rot in rots:
                for tx, ty in positions():
                    poly = try_pose(cand["coords"], rot, tx, ty, greedy_polys)
                    if poly is None:
                        continue
                    greedy.append({
                        "fillId": cand["id"],
                        "rot": float(rot),
                        "lx": float(tx),
                        "ly": float(ty),
                        "area": float(cand["area"]),
                    })
                    greedy_polys.append(poly)
                    stock[cand["id"]] -= 1
                    placed_one = True
                    progressed = True
                    break
                if placed_one or timed_out():
                    break
            if timed_out():
                break

    greedy_area = sum(p["area"] for p in greedy)
    if greedy_area > best_area + 1e-9:
        return greedy
    return best


def _fill_candidates(fill_items, stock):
    out = []
    for it in fill_items:
        rem = int(stock.get(it["id"], 0))
        if rem <= 0:
            continue
        coords = it.get("coords") or it.get("coordinates") or []
        out.append({
            "id": it["id"],
            "coords": coords,
            "rotations": it.get("rotations") or list(PINWHEEL),
            "remaining": rem,
            "area": _part_area(it),
        })
    return out


def _plan_legacy_full_pinwheel(input_items, space):
    """Repli J-085 : 1 hôte + 1 filler, pinwheel 4/4 seulement."""
    # E4-a : un bloc (item `block`) n'est ni hôte ni candidat (§8.1.4).
    hosts = [i for i in input_items if i.get("holes")]
    fills = [i for i in input_items if not i.get("holes") and not i.get("block")]
    if len(hosts) != 1 or len(fills) != 1:
        return None
    host, fill = hosts[0], fills[0]
    fill_rotations = set(fill.get("rotations") or PINWHEEL)
    allowed = [r for r in PINWHEEL if r in fill_rotations]
    ring_rotations = [
        pinwheel_capacity(ring, fill["coords"], space, allowed=fill_rotations)
        for ring in (host.get("holes") or [])
    ]
    capacity = sum(len(rr) for rr in ring_rotations)
    full = bool(ring_rotations) and all(len(rr) == len(allowed) for rr in ring_rotations)
    if not (capacity and full):
        return None
    slots, _remaining = meta_slots(input_items, host["id"], fill["id"], capacity)
    area = _part_area(fill)
    packs = []
    for k in slots:
        poses = []
        left = k
        for ring, rots in zip(host.get("holes") or [], ring_rotations):
            if left <= 0:
                break
            cx, cy = _centroid(ring)
            for rot in rots:
                if left <= 0:
                    break
                poses.append({"fillId": fill["id"], "rot": float(rot), "lx": cx, "ly": cy, "area": area})
                left -= 1
        packs.append({"hostId": host["id"], "fills": poses})
    return packs if any(p["fills"] for p in packs) else None


def _plan_generic(input_items, space, deadline):
    # E4-a : les blocs ne sont ni hôtes (aucun trou) ni fillers (§8.1.4).
    hosts = [i for i in input_items if i.get("holes")]
    fills = [i for i in input_items if not i.get("holes") and not i.get("block")]
    if not hosts or not fills:
        return None
    stock = {i["id"]: int(i.get("count") or 0) for i in fills}
    packs = []
    for host in hosts:
        for _ in range(int(host.get("count") or 0)):
            poses = []
            for ring in (host.get("holes") or []):
                if deadline is not None and time.monotonic() > deadline:
                    break
                cands = _fill_candidates(fills, stock)
                if not cands:
                    break
                for pose in pack_hole(ring, cands, space, deadline=deadline):
                    fid = pose["fillId"]
                    if stock.get(fid, 0) <= 0:
                        continue
                    stock[fid] -= 1
                    poses.append(pose)
            packs.append({"hostId": host["id"], "fills": poses})
    return packs if any(p["fills"] for p in packs) else None


def _packs_area(packs):
    return sum(float(f.get("area") or 0) for p in (packs or []) for f in p.get("fills") or [])


def plan_hole_fills(input_items, space, budget_sec=PACK_BUDGET_SEC):
    """Plan de remplissage (packs) ou None. Jamais d'exception vers l'appelant.

    Compare packer générique et repli J-085 ; on garde le plus d'aire. Si le
    générique lève ou dépasse `budget_sec`, le repli seul est utilisé.
    """
    if not input_items:
        return None
    deadline = time.monotonic() + max(0.05, float(budget_sec))
    generic = None
    try:
        generic = _plan_generic(input_items, space, deadline)
    except Exception:
        generic = None
    try:
        legacy = _plan_legacy_full_pinwheel(input_items, space)
    except Exception:
        legacy = None
    g_area = _packs_area(generic)
    l_area = _packs_area(legacy)
    if l_area > g_area + 1e-9:
        return legacy
    return generic or legacy


# Tolérance de comparaison des poses (mm et degrés). Les poses du moulinet
# centré viennent du MÊME `_centroid(ring)` des deux côtés : l'égalité est
# exacte, l'epsilon ne sert qu'à ne pas dépendre de l'ordre des additions.
_POSE_EPS = 1e-6


def _meta_replay_poses(hole_rings, fill_id, ring_rotations, budget):
    """Rejeu EXACT de ce que `expand_meta` produirait pour UN hôte, en
    coordonnées locales : centroïde de chaque anneau, rotations validées
    dans l'ordre, budget (`slots[h]`) consommé anneau par anneau."""
    poses = []
    for ring, rots in zip(hole_rings, ring_rotations):
        if budget <= 0:
            break
        cx, cy = _centroid(ring)
        for rot in rots:
            if budget <= 0:
                break
            poses.append((fill_id, float(rot), cx, cy))
            budget -= 1
    return poses


def _meta_carries_plan(packs, host, fill_id, ring_rotations, slots):
    """La forme compressée `{host, fill, slots, ringRotations}` peut-elle
    PORTER le plan ?

    Elle ne sait décrire qu'un moulinet CENTRÉ sur le centroïde de chaque
    trou. Dès qu'une pose du plan s'en écarte — trou non symétrique (un L,
    un C, un trou mordu par une réserve) où `pack_hole` trouve une pose hors
    centre — l'expansion rattache MOINS de pièces que le plan, voire aucune,
    alors que la demande a déjà été RETIRÉE de l'instance moteur : les pièces
    ne sont nulle part et le job se termine « réussi » à N − k (mesuré au lot
    J4, ETUDE-JOB-SHEETCAM §9.25 : 1 hôte + 1 éventail ⇒ 1 posée sur 2).

    Le critère se vérifie tout seul : on rejoue l'expansion depuis la forme
    compressée et on la compare aux poses réelles du plan. Égalité ⇒ forme
    compressée (comportement historique, bit-identique) ; sinon ⇒ forme
    `{packs}`, que `expand_packs` rejoue telle quelle. Couvre au passage le
    cas `slots[h]` > Σ `ringRotations[r]` (budget non distribuable)."""
    hole_rings = host.get("holes") or []
    for pack, budget in zip(packs, slots):
        replayed = _meta_replay_poses(
            hole_rings, fill_id, ring_rotations, int(budget))
        real = [
            (f.get("fillId"), float(f.get("rot") or 0.0),
             float(f.get("lx") or 0.0), float(f.get("ly") or 0.0))
            for f in (pack.get("fills") or [])
        ]
        if len(replayed) != len(real):
            return False
        for a, b in zip(replayed, real):
            if a[0] != b[0]:
                return False
            if (abs(a[1] - b[1]) > _POSE_EPS
                    or abs(a[2] - b[2]) > _POSE_EPS
                    or abs(a[3] - b[3]) > _POSE_EPS):
                return False
    return True


def expected_expansion(meta, layouts):
    """Nombre de fillers que l'expansion DOIT rattacher, hôtes réellement
    posés compris (garde anti-perte, §9.28 point 2).

    Ce n'est pas « le nombre retiré de l'instance » tout court : le moteur
    peut n'avoir pas posé tous les hôtes (solution partielle, stock serré) —
    les packs de ces hôtes-là ne sont légitimement pas rattachés. On compte
    donc ce que la consommation d'`expand_packs` / `expand_meta` doit rendre
    pour les hôtes effectivement présents dans les layouts. L'écart avec le
    rattaché réel est une PERTE de pièce, jamais un cas normal."""
    placed = []
    for layout in layouts or []:
        for pi in layout.get("placed_items", []):
            placed.append(pi.get("item_id"))
    if meta.get("packs"):
        # `expand_packs` consomme, pour chaque hôte posé, le premier pack
        # encore libre qui porte son id (même ordre que la boucle réelle).
        unused = list(meta["packs"])
        total = 0
        for pid in placed:
            idx = next((i for i, p in enumerate(unused)
                        if p.get("hostId") == pid), None)
            if idx is None:
                continue
            total += len(unused.pop(idx).get("fills") or [])
        return total
    # Forme compressée : `expand_meta` distribue slots[hi] au hi-ème hôte
    # posé, dans l'ordre de parcours des layouts.
    slots = meta.get("slots") or []
    n_hosts = sum(1 for pid in placed if pid == meta.get("host"))
    return sum(int(s) for s in slots[:n_hosts])


def reduce_for_solve(input_items, jaguar_items, packs, space=0):
    """Instance réduite + meta {packs, idMap} (+ clés legacy si 1+1)."""
    used = {}
    closed = set()
    for pack in packs or []:
        if pack.get("fills"):
            closed.add(pack["hostId"])
        for f in pack.get("fills") or []:
            used[f["fillId"]] = used.get(f["fillId"], 0) + 1
    reduced, id_map = [], []
    for it, ji in zip(input_items, jaguar_items):
        d = int(ji.get("demand") or 0) - int(used.get(it["id"], 0))
        if d <= 0:
            continue
        entry = {**ji, "demand": d, "id": len(reduced)}
        if it["id"] in closed:
            entry["shape"] = {"type": "simple_polygon", "data": it["coords"]}
        reduced.append(entry)
        id_map.append(it["id"])
    hosts = {p["hostId"] for p in packs or []}
    fills = {f["fillId"] for p in packs or [] for f in p.get("fills") or []}
    meta = {"packs": packs, "idMap": id_map}
    if len(hosts) == 1 and len(fills) == 1:
        hid, fid = next(iter(hosts)), next(iter(fills))
        host = next(i for i in input_items if i["id"] == hid)
        fill = next(i for i in input_items if i["id"] == fid)
        allowed = set(fill.get("rotations") or PINWHEEL)
        ring_rotations = [
            pinwheel_capacity(ring, fill.get("coords") or fill.get("coordinates") or [], space, allowed=allowed)
            for ring in (host.get("holes") or [])
        ]
        slots = [len(p.get("fills") or []) for p in packs]
        # La forme compressée n'est prise que si elle PORTE le plan (moulinet
        # centré) — sinon la demande serait réduite sans que l'expansion
        # rattache quoi que ce soit (perte silencieuse, cf. docstring de
        # `_meta_carries_plan`).
        if _meta_carries_plan(packs, host, fid, ring_rotations, slots):
            meta = {
                "host": hid,
                "fill": fid,
                "slots": slots,
                "ringRotations": ring_rotations,
                "idMap": id_map,
            }
    return meta, reduced


def expand_packs(items, packs, layouts):
    """Rattache les poses planifiées aux hôtes posés (ordre de conso par hostId)."""
    unused = [p for p in (packs or [])]
    out_layouts = []
    for layout in layouts:
        new_items = list(layout.get("placed_items", []))
        for pi in layout.get("placed_items", []):
            hid = pi["item_id"]
            idx = next((i for i, p in enumerate(unused) if p.get("hostId") == hid), None)
            if idx is None:
                continue
            pack = unused.pop(idx)
            tr = pi["transformation"]
            hrot = tr["rotation"]
            hx, hy = tr["translation"][0], tr["translation"][1]
            r = math.radians(hrot)
            cos_r, sin_r = math.cos(r), math.sin(r)
            for f in pack.get("fills") or []:
                lx, ly = float(f["lx"]), float(f["ly"])
                wx = cos_r * lx - sin_r * ly + hx
                wy = sin_r * lx + cos_r * ly + hy
                new_items.append({
                    "item_id": f["fillId"],
                    "transformation": {
                        "rotation": hrot + float(f["rot"]),
                        "translation": [wx, wy],
                    },
                })
        out_layouts.append({**layout, "placed_items": new_items})
    return out_layouts


def apply_hole_fill(input_items, layouts, space, post_pass=None):
    """Rewrite in-place les transforms des fillers libres replacés en
    pinwheel dans un trou ayant de la place. Renvoie le nb de fillers
    relocalisés. Déterministe : ordre de parcours des layouts/placements.
    Validation exacte : trou érodé de `space`, spacing ≥ `space`.

    BPP : tout est scopé PAR TÔLE (2026-09-01). Les layouts BPP partagent
    le repère de coordonnées — pooler les trous/libres à travers les tôles
    laissait `nested_hole` classer un fan d'une tôle comme occupant du trou
    coïncidant d'une AUTRE tôle, et le repli pinwheel posait alors deux
    jeux de poses canoniques au même point (paires « jumeaux » à pose
    identique) tout en téléportant des fans entre tôles (le placement reste
    dans la liste de SA tôle). SPP (un layout) : comportement inchangé."""
    by_id = {i["id"]: i for i in input_items}
    space = float(space or 0)
    placed = []  # [layout][k] = (item, rot, tx, ty, poly)
    for layout in layouts:
        row = []
        for pi in layout.get("placed_items", []):
            it = by_id[pi["item_id"]]
            tr = pi["transformation"]
            row.append([
                it, tr["rotation"], tr["translation"][0], tr["translation"][1],
                _placed(it, tr["rotation"], tr["translation"][0], tr["translation"][1]),
                # §17.3 : matière (trous soustraits) pour la validation de
                # portée tôle — l'anneau externe (index 4) reste utilisé par
                # `nested_hole` et la capacité, inchangé.
                _placed_material(it, tr["rotation"], tr["translation"][0], tr["translation"][1]),
            ])
        placed.append(row)

    deadline = time.monotonic() + PACK_BUDGET_SEC
    recovered = 0
    rollbacks = []
    for idx, row in enumerate(placed):
        # §17.3 point 3 — CEINTURE PAR TÔLE. Cliché AVANT la première
        # mutation (piège #58), mesure exacte après la passe : une paire sous
        # le seuil ou une pose dupliquée annule la passe SUR CETTE TÔLE. Le
        # layout moteur, mesuré conforme, vaut mieux qu'une alternative
        # écartée en aval (côté navigateur : un job remboursé).
        snapshot = [(e[1], e[2], e[3]) for e in row]
        got = _fill_one_sheet_holes(row, by_id, space, deadline)
        if not got:
            continue
        under, duplicates = _sheet_violations(row, space)
        if under or duplicates:
            for e, (rot, tx, ty) in zip(row, snapshot):
                e[1], e[2], e[3] = rot, tx, ty
                e[4] = _placed(e[0], rot, tx, ty)
                e[5] = _placed_material(e[0], rot, tx, ty)
            rollbacks.append({
                "sheet": idx,
                "moved": got,
                "pairsUnderThreshold": under,
                "duplicatePoses": duplicates,
            })
            continue
        recovered += got
    if recovered:
        _write_back(layouts, placed)
    if rollbacks and post_pass is not None:
        post_pass["holeFillRollback"] = rollbacks
    return recovered


def _fill_one_sheet_holes(row, by_id, space, deadline):
    """apply_hole_fill d'UNE tôle : trous, libres et membres ne mélangent
    jamais les layouts (voir apply_hole_fill). Retourne le nb relocalisés."""

    def holes_world(entry):
        it, rot, tx, ty = entry[0], entry[1], entry[2], entry[3]
        out = []
        for h in (it["holes"] or []):
            out.append(translate(rotate(Polygon(h), rot, origin=(0, 0)), tx, ty))
        return out

    hosts = [e for e in row if e[0]["holes"]]
    holes = [(h_entry, hw) for h_entry in hosts for hw in holes_world(h_entry)]

    def nested_hole(poly):
        c = poly.centroid
        for idx, (_, hw) in enumerate(holes):
            if hw.contains(c):
                return idx
        return None

    free = []
    hole_members = {hi: [] for hi in range(len(holes))}
    for e in row:
        # E4-a : un bloc n'est jamais filler (§8.1.4) — il reste en place.
        if e[0]["holes"] or e[0].get("block"):
            continue
        hi = nested_hole(e[4])
        if hi is None:
            free.append(e)
        else:
            hole_members[hi].append(e)

    recovered = 0

    def hole_capacity(ring, fill_item):
        """Capacité pinwheel VALIDÉE du trou pour ce type de filler, à
        l'espacement courant (jamais la capacité théorique)."""
        allowed = set(fill_item.get("rotations") or PINWHEEL)
        coords = fill_item.get("coords") or fill_item.get("coordinates") or []
        return len(pinwheel_capacity(ring, coords, space, allowed=allowed))

    def drop_occupied(hi, poses):
        """§17.3 — écarte les poses en conflit avec la TÔLE, pas seulement
        avec les fillers déjà dans le trou visé. `pack_hole` valide contre un
        trou VIDE : sans ce filtre il retéléporte sur des poses occupées
        (double-remplissage, cas trou600 : 200 jumeaux au µm près), et la
        version « trou seulement » laissait passer une pose posée sur une
        pièce de la tôle (constat navigateur du 10/09)."""
        kept = []
        for pose in poses:
            cand = _placed_material(by_id[pose["fillId"]], pose["rot"], pose["lx"], pose["ly"])
            if not _conflicts_with_sheet(cand, row, None, space):
                kept.append(pose)
        return kept

    def _apply_poses(hi, hw, poses):
        nonlocal recovered
        by_free = {}
        for e in free:
            by_free.setdefault(e[0]["id"], []).append(e)
        for pose in poses:
            pool = by_free.get(pose["fillId"]) or []
            if not pool:
                continue
            e = pool[0]
            cand_mat = _placed_material(e[0], pose["rot"], pose["lx"], pose["ly"])
            # §17.3 : re-validée MAINTENANT, contre l'état courant de la
            # tôle. Les poses d'un même trou sont calculées ensemble contre
            # un trou vide : deux d'entre elles peuvent être compatibles avec
            # le trou et incompatibles entre elles dès que la première est
            # posée.
            if _conflicts_with_sheet(cand_mat, row, e, space):
                continue
            pool.pop(0)
            e[1], e[2], e[3] = pose["rot"], pose["lx"], pose["ly"]
            e[4] = _placed(e[0], pose["rot"], pose["lx"], pose["ly"])
            e[5] = cand_mat
            # A11 (audit 2026-09-03) : retrait par IDENTITÉ — list.remove
            # compare par VALEUR et les jumeaux (fans identiques à poses
            # égales) retiraient la MAUVAISE entrée, recovered faux (même
            # famille que _remove_by_identity, audit 2026-09-02).
            for k in range(len(free)):
                if free[k] is e:
                    del free[k]
                    hole_members[hi].append(e)
                    recovered += 1
                    break

    for hi, (_, hw) in enumerate(holes):
        if not free:
            break
        ring = list(hw.exterior.coords)
        # Trou déjà à capacité validée (fillers pré-nichés) : no-op —
        # re-packer dupliquerait les occupants (trou600).
        cur = hole_members[hi]
        if cur and len(cur) >= max(hole_capacity(ring, e[0]) for e in cur):
            continue
        stock = {}
        for e in free:
            stock[e[0]["id"]] = stock.get(e[0]["id"], 0) + 1
        cands = _fill_candidates([e[0] for e in free], stock)
        # dédupliquer par id (plusieurs entries du même type)
        seen, uniq = set(), []
        for c in cands:
            if c["id"] in seen:
                continue
            seen.add(c["id"])
            uniq.append(c)
        poses = pack_hole(ring, uniq, space, deadline=deadline) if uniq else []
        if poses:
            poses = drop_occupied(hi, poses)
            if poses:
                _apply_poses(hi, hw, poses)
                continue
        # Repli pinwheel historique (4 pièces, tout-ou-rien).
        cur = hole_members[hi]
        if len(cur) >= CAPACITY or len(free) < CAPACITY - len(cur):
            continue
        inner = hw.buffer(-space) if space > 0 else hw
        if inner.is_empty:
            continue
        cx, cy = hw.centroid.x, hw.centroid.y
        pool = cur + free[: CAPACITY - len(cur)]
        new_polys = []
        ok = True
        others = [e for e in row if e not in pool]
        for rot, e in zip(PINWHEEL, pool):
            cand = _placed(e[0], rot, cx, cy)
            if not inner.contains(cand):
                ok = False
                break
            if _violates_spacing(cand, new_polys, space):
                ok = False
                break
            # §17.3 : et contre la TÔLE — les membres du pool sont exclus,
            # ce sont ceux qu'on déplace.
            if _conflicts_with_sheet(
                    _placed_material(e[0], rot, cx, cy), others, None, space):
                ok = False
                break
            new_polys.append(cand)
        if not ok:
            continue
        for rot, e, cand in zip(PINWHEEL, pool, new_polys):
            e[1], e[2], e[3] = rot, cx, cy
            e[4] = cand
            e[5] = _placed_material(e[0], rot, cx, cy)
            for k in range(len(free)):
                if free[k] is e:
                    del free[k]
                    recovered += 1
                    break
    return recovered


def meta_slots(input_items, host_id, fill_id, capacity=CAPACITY):
    """Répartition des fillers en meta-pièces : chaque hôte reçoit jusqu'à
    `capacity` fillers figés dans son trou — la capacité VALIDÉE
    (pinwheel_capacity), jamais la capacité théorique. Renvoie (liste des k
    par position d'hôte, fillers restants) — liste pour être
    BSON/JSON-serialisable."""
    host_qty = next(i["count"] for i in input_items if i["id"] == host_id)
    fill_qty = next(i["count"] for i in input_items if i["id"] == fill_id)
    per = []
    remaining = fill_qty
    for _h in range(host_qty):
        k = min(capacity, remaining)
        per.append(k)
        remaining -= k
    return per, remaining


def expand_meta(items, host_id, fill_id, slots, layouts, ring_rotations=None):
    """Attache les fillers figés (pinwheel validé) aux hôtes posés.
    Convention AS-IS : monde = R(rot)·local + t. La rotation/translation de
    l'hôte entraîne les fillers : world_f = R(hrot+frot)·x + (R(hrot)·C + ht).
    `ring_rotations[r]` = rotations validées pour l'anneau r
    (pinwheel_capacity) ; None = pinwheel plein (legacy/tests). Les slots
    d'un hôte sont distribués anneau par anneau dans l'ordre. Déterministe."""
    by_id = {i["id"]: i for i in items}
    host = by_id[host_id]
    hole_rings = host["holes"] or []
    if ring_rotations is None:
        ring_rotations = [list(PINWHEEL) for _ in hole_rings]
    out_layouts = []
    hi = 0
    for layout in layouts:
        new_items = list(layout.get("placed_items", []))
        for pi in layout.get("placed_items", []):
            if pi["item_id"] != host_id:
                continue
            tr = pi["transformation"]
            hrot, hx, hy = tr["rotation"], tr["translation"][0], tr["translation"][1]
            budget = slots[hi] if hi < len(slots) else 0
            hi += 1
            r = math.radians(hrot)
            cos_r, sin_r = math.cos(r), math.sin(r)
            for ring, rots in zip(hole_rings, ring_rotations):
                if budget <= 0:
                    break
                c = _centroid(ring)
                # R(hrot)·C + (hx,hy) — centre du trou en monde
                rx = cos_r * c[0] - sin_r * c[1] + hx
                ry = sin_r * c[0] + cos_r * c[1] + hy
                for frot in rots:
                    if budget <= 0:
                        break
                    new_items.append({
                        "item_id": fill_id,
                        "transformation": {"rotation": hrot + frot, "translation": [rx, ry]},
                    })
                    budget -= 1
        out_layouts.append({**layout, "placed_items": new_items})
    return out_layouts


def _write_back(layouts, placed):
    for layout, row in zip(layouts, placed):
        for pi, e in zip(layout.get("placed_items", []), row):
            pi["transformation"]["rotation"] = e[1]
            pi["transformation"]["translation"] = [e[2], e[3]]


def _ring_area(ring):
    if not ring or len(ring) < 3:
        return 0.0
    a = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def _part_area(item):
    # E4-a : un bloc pèse la SOMME des aires nettes de ses pièces (§8.1.3)
    # — l'enveloppe convexe n'est que la forme de collision.
    if item.get("blockParts"):
        return sum(_part_area(bp) for bp in item["blockParts"])
    coords = item.get("coords") or item.get("coordinates") or []
    holes = item.get("holes") or []
    return _ring_area(coords) - sum(_ring_area(h) for h in holes)


def _same_dims(sheets):
    first = (float(sheets[0][0]), float(sheets[0][1]))
    return all((float(s[0]), float(s[1])) == first for s in sheets)


def measured_density(items, input_items, sheets, bin_dims=None):
    """Densité MESURÉE d'une liste d'items live : aire des pièces posées /
    aire des tôles utilisées (le chiffre que montre aussi le résultat).
    Jamais la densité brute du moteur (pièces / bande). None sans tôle.

    Une frame ne dit pas quel FORMAT porte chaque tôle utilisée : son indice
    de tôle est un rang de mise en page, pas un format. Avec plusieurs formats
    différents déclarés, l'aire des tôles n'est donc connue que si l'appelant
    donne `bin_dims` ({indice de tôle: (largeur, hauteur)}, lu sur les vraies
    mises en page) ; sinon aucun chiffre plutôt qu'un chiffre faux."""
    if not items or not input_items or not sheets:
        return None
    is_bpp = any(isinstance(raw, (list, tuple)) and len(raw) >= 5 for raw in items)
    by_id = {i["id"]: i for i in input_items}
    parts_area = 0.0
    bins = set()
    for raw in items:
        it = by_id.get(raw[0])
        if it:
            parts_area += _part_area(it)
        if is_bpp and len(raw) >= 2:
            bins.add(raw[1])
    if not is_bpp:
        # SPP : la bande est l'unique tôle.
        sheet_area = float(sheets[0][0]) * float(sheets[0][1])
    elif bin_dims is not None:
        sheet_area = 0.0
        for b in (bins or {0}):
            dims = bin_dims.get(b)
            if not dims:
                return None
            sheet_area += float(dims[0]) * float(dims[1])
    elif _same_dims(sheets):
        sheet_area = float(sheets[0][0]) * float(sheets[0][1]) * max(1, len(bins))
    else:
        return None
    return parts_area / sheet_area if sheet_area > 0 else None


def decorate_live_items(items, input_items, space, meta=None, apply_fill=True, sheets=None,
                        bin_dims=None):
    """Clone a live item list, attach J-085 fillers, then optional post-pass.

    Returns (items, stats) with holesFilled and measured density so the
    live view matches the result modal (expand + hole-fill). Never mutates
    the engine snapshot. Failures fall back to the original items.
    """
    if not items or not input_items:
        return items, {"holesFilled": 0, "density": None}
    is_bpp = any(isinstance(raw, (list, tuple)) and len(raw) >= 5 for raw in items)
    by_bin = {}
    for raw in items:
        raw = list(raw)
        if len(raw) >= 5:
            pid, bin_i, rot, x, y = raw[0], raw[1], raw[2], raw[3], raw[4]
        else:
            pid, rot, x, y = raw[0], raw[1], raw[2], raw[3]
            bin_i = 0
        if bin_i not in by_bin:
            by_bin[bin_i] = {"placed_items": []}
        by_bin[bin_i]["placed_items"].append({
            "item_id": pid,
            "transformation": {
                "rotation": rot,
                "translation": [x, y],
            },
        })
    layouts = [by_bin[b] for b in sorted(by_bin)]
    added = 0
    if meta:
        before = sum(len(layout["placed_items"]) for layout in layouts)
        if meta.get("packs"):
            layouts = expand_packs(input_items, meta["packs"], layouts)
        else:
            layouts = expand_meta(
                input_items,
                meta["host"],
                meta["fill"],
                meta["slots"],
                layouts,
                meta.get("ringRotations"),
            )
        added = sum(len(layout["placed_items"]) for layout in layouts) - before
        for bin_i, layout in zip(sorted(by_bin), layouts):
            by_bin[bin_i] = layout
    recovered = 0
    if apply_fill:
        try:
            recovered = apply_hole_fill(input_items, layouts, space) or 0
        except Exception:
            recovered = 0
    out = []
    for bin_i in sorted(by_bin):
        for pi in by_bin[bin_i]["placed_items"]:
            t = pi.get("transformation") or {}
            tr = t.get("translation") or [0, 0]
            rot = t.get("rotation", 0)
            if is_bpp:
                out.append([pi.get("item_id"), bin_i, rot, tr[0], tr[1]])
            else:
                out.append([pi.get("item_id"), rot, tr[0], tr[1]])
    density = measured_density(out, input_items, sheets, bin_dims=bin_dims)
    return out, {"holesFilled": added + recovered, "density": density}
