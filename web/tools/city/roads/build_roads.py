#!/usr/bin/env python3
"""千代田区の PLATEAU 道路モデル（CityGML tran LOD2）から、区内のすべての道路区間（RoadLink[]）を作る。

  python3 -I build_roads.py [--gml-dir DIR] [--veg-dir DIR] [--cache-dir DIR] [--no-download]
                            [--out ../../../data/city/roads.json] [--stats ../../../data/city/roads.stats.json]
                            [--res 0.5] [--workers 8] [--debug-png FILE]

必要なもの: Python 3.9+、numpy・scipy・scikit-image・Pillow（Anaconda に同梱）。方法と限界は README.md。
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing as mp
import os
import re
import statistics
import sys
import tempfile
import time
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from skimage.morphology import remove_small_holes, remove_small_objects, skeletonize

CATALOG_URL = "https://api.plateau.reearth.io/datacatalog/citygml/13101"
DATASET = "3D 都市モデル（Project PLATEAU）千代田区（2025 年度）CityGML"

G = "{http://www.opengis.net/gml}"
T = "{http://www.opengis.net/citygml/transportation/2.0}"
U = "{https://www.geospatial.jp/iur/uro/3.2}"
V = "{http://www.opengis.net/citygml/vegetation/2.0}"

# ---------------------------------------------------------------- 区分（T = TrafficArea、A = AuxiliaryTrafficArea の function）
ROADWAY = "T1000"    # 車道部
JUNCTION = "T1020"   # 車道交差部
ISLAND = {"A3000", "A3010", "A3020", "A1080"}   # 島・交通島・分離帯・中央帯
CARRIAGE = {ROADWAY, "T1010", "T1030", "T1130", "A1000", "A1090", "A1100", "A1110", "A1060", "A1120"}  # 車道として幅に数える
WALK = {"T2000", "T2010", "T2020"}               # 歩道部・自転車歩行者道・歩道（歩ける）
# 歩道に接して歩行に使えない区分（コードリストにはあるが、千代田区 2025 年度の LOD2 では 0 件）
OBSTRUCTION = {
    "A5000": "植栽", "A5010": "植樹帯", "A5020": "植樹ます",
    "A4000": "路面電車停車所", "A6000": "自転車駐車場", "A7000": "自動車駐車場",
    "T6000": "自転車駐車場", "T7000": "自動車駐車場", "T2030": "自転車道",
}
VEG = "V"            # 植生モデル（veg:PlantCover）の植栽の足元。歩道部と重なる部分を歩行に使えないとみなす
LABEL = {"T1000": "車道部", "T1020": "車道交差部", "T2000": "歩道部", "A3000": "島"}


def priority(k):
    if k == JUNCTION:
        return 6
    if k in OBSTRUCTION:
        return 5
    if k in ISLAND:
        return 4
    if k in WALK:
        return 3
    if k in CARRIAGE:
        return 2
    return 1


GAP_M = 0.5            # これ未満の隙間は連続とみなす
HALF_CUT_M = 50.0      # 断面線の半分の長さ
STEP_M = 10.0          # 断面の間隔
MIN_LINK_M = 20.0
MAX_LINK_M = 200.0
LANE_W = 3.25
MIN_CARRIAGE_M = 2.0
MIN_SIDEWALK_M = 0.5   # これ未満の歩道部の切れ端は歩道なしとみなす
ELEV_DZ_M = 6.0        # 周りの歩道部より これ以上高い車道部は高架とみなす

A_ = 6378137.0
F_ = 1 / 298.257222101
E2 = F_ * (2 - F_)


class LocalProj:
    """原点まわりの局所平面（m）。原点での曲率半径を使う（区の範囲 ±3km で幅の誤差 0.02% 未満）。"""

    def __init__(self, lat0, lon0):
        self.lat0, self.lon0 = lat0, lon0
        p = math.radians(lat0)
        w = math.sqrt(1 - E2 * math.sin(p) ** 2)
        self.kx = math.radians(1) * (A_ / w) * math.cos(p)
        self.ky = math.radians(1) * (A_ * (1 - E2) / w ** 3)

    def xy(self, lat, lon):
        return ((lon - self.lon0) * self.kx, (lat - self.lat0) * self.ky)

    def ll(self, x, y):
        return (self.lat0 + y / self.ky, self.lon0 + x / self.kx)


PROJ = LocalProj(35.6895, 139.7575)


# ---------------------------------------------------------------- 読み込み（メッシュごとに並列）
def _rings(pg):
    out = []
    zs = []
    for part in ("exterior", "interior"):
        for b in pg.findall(G + part):
            pl = b.find(".//" + G + "posList")
            if pl is None or not pl.text:
                continue
            v = list(map(float, pl.text.split()))
            out.append((part, [PROJ.xy(v[i], v[i + 1]) for i in range(0, len(v), 3)]))
            zs.extend(v[2::3])
    return out, zs


def load_tran(path):
    """1 メッシュの GML から LOD2 の面と、LOD2 のない道路（LOD1 だけ）の件数・面積を返す。"""
    polys = []
    lod1_only = {"roads": 0, "areaM2": 0.0}
    lod1_polys = []
    for _, el in ET.iterparse(path, events=("end",)):
        if el.tag != T + "Road":
            continue
        name = el.findtext(G + "name") or ""
        road_fn = el.findtext(T + "function") or ""
        sec = sorted({s.text for s in el.iter(U + "sectionType") if s.text})
        n2 = 0
        for tag, k in ((T + "TrafficArea", "T"), (T + "AuxiliaryTrafficArea", "A")):
            for ta in el.iter(tag):
                kind = k + (ta.findtext(T + "function") or "")
                ms = ta.find(T + "lod2MultiSurface")
                if ms is None:
                    continue
                for pg in ms.iter(G + "Polygon"):
                    rings, zs = _rings(pg)
                    ext = [r for p, r in rings if p == "exterior"]
                    if not ext or len(ext[0]) < 4:
                        continue
                    n2 += 1
                    polys.append({"kind": kind, "name": name, "fn": road_fn, "sec": sec,
                                  "gid": ta.get(G + "id") or "", "ext": ext[0],
                                  "holes": [r for p, r in rings if p == "interior"],
                                  "z": statistics.median(zs) if zs else 0.0,
                                  "mesh": os.path.basename(path)[:8]})
        if n2 == 0:
            ms = el.find(T + "lod1MultiSurface")
            if ms is not None:
                lod1_only["roads"] += 1
                for pg in ms.iter(G + "Polygon"):
                    rings, _ = _rings(pg)
                    for p, r in rings:
                        a = abs(ring_area(r))
                        lod1_only["areaM2"] += a if p == "exterior" else -a
                    ext = [r for p, r in rings if p == "exterior"]
                    if ext and len(ext[0]) >= 4:
                        lod1_polys.append({"kind": "L1", "ext": ext[0], "holes": [r for p, r in rings if p == "interior"]})
        el.clear()
    lod1_only["polys"] = lod1_polys
    return polys, lod1_only


def load_veg(path):
    """植生モデルの PlantCover（植栽）の足元の面（LOD3 / LOD1 の面を平面に投影）。"""
    out = []
    for _, el in ET.iterparse(path, events=("end",)):
        if el.tag != V + "PlantCover":
            continue
        for lod in ("lod3MultiSurface", "lod2MultiSurface", "lod1MultiSurface", "lod1MultiSolid"):
            ms = el.find(V + lod)
            if ms is None:
                continue
            for pg in ms.iter(G + "Polygon"):
                rings, _ = _rings(pg)
                ext = [r for p, r in rings if p == "exterior"]
                if ext and len(ext[0]) >= 4 and abs(ring_area(ext[0])) > 0.05:
                    out.append({"kind": VEG, "name": "", "fn": "", "sec": [], "gid": el.get(G + "id") or "",
                                "ext": ext[0], "holes": [], "z": 0.0, "mesh": os.path.basename(path)[:8]})
            break
        el.clear()
    return out


def ring_area(r):
    s = 0.0
    for i in range(len(r) - 1):
        s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]
    return s / 2


# ---------------------------------------------------------------- 高架の判定
def classify_elevated(polys):
    """属性（名称・道路の種別・構造種別）と高さで、地上でない面に印を付ける。理由ごとの件数を返す。"""
    why = Counter()
    for p in polys:
        p["elev"] = None
        if "首都高速" in p["name"]:
            p["elev"] = "名称に首都高速"
        elif p["fn"] == "5":
            p["elev"] = "道路の種別 5 都市高速道路"
        elif "2" in p["sec"] or "7" in p["sec"]:
            p["elev"] = "構造種別 2 高架橋 / 7 橋・高架"
        elif "6" in p["sec"] or "5" in p["sec"]:
            p["elev"] = "構造種別 6 トンネル / 5 アンダーパス"
    # 高さ: 地上の歩道部の標高（50m 格子の中央値）より ELEV_DZ_M 以上高い車道部
    grid = defaultdict(list)
    for p in polys:
        if p["elev"] is None and p["kind"] in WALK:
            cx, cy = p["ext"][0]
            grid[(int(cx // 50), int(cy // 50))].append(p["z"])
    gmed = {k: statistics.median(v) for k, v in grid.items()}
    for p in polys:
        if p["elev"] is not None or p["kind"] not in CARRIAGE | {JUNCTION}:
            continue
        cx, cy = p["ext"][0]
        i, j = int(cx // 50), int(cy // 50)
        near = [gmed[(i + a, j + b)] for a in (-1, 0, 1) for b in (-1, 0, 1) if (i + a, j + b) in gmed]
        if len(near) >= 3 and p["z"] - max(near) > ELEV_DZ_M:
            p["elev"] = "高さ（周りの歩道部より %.0fm 以上高い）" % ELEV_DZ_M
    for p in polys:
        if p["elev"]:
            why[p["elev"]] += 1
    return why


# ---------------------------------------------------------------- 幾何
def finalize(p):
    xs = [q[0] for q in p["ext"]]
    ys = [q[1] for q in p["ext"]]
    p["bbox"] = (min(xs), min(ys), max(xs), max(ys))
    return p


def in_ring(pt, r):
    c = False
    x, y = pt
    for i in range(len(r) - 1):
        x1, y1 = r[i]
        x2, y2 = r[i + 1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


def in_poly(pt, p):
    return in_ring(pt, p["ext"]) and not any(in_ring(pt, h) for h in p["holes"])


def line_intervals(A, B, p):
    dx, dy = B[0] - A[0], B[1] - A[1]
    ts = [0.0, 1.0]
    for r in [p["ext"]] + p["holes"]:
        for i in range(len(r) - 1):
            px, py = r[i]
            qx, qy = r[i + 1]
            sx, sy = qx - px, qy - py
            den = dx * sy - dy * sx
            if abs(den) < 1e-12:
                continue
            t = ((px - A[0]) * sy - (py - A[1]) * sx) / den
            u = ((px - A[0]) * dy - (py - A[1]) * dx) / den
            if 0 <= t <= 1 and 0 <= u <= 1:
                ts.append(t)
    ts.sort()
    out = []
    for a, b in zip(ts, ts[1:]):
        if b - a > 1e-7 and in_poly((A[0] + dx * (a + b) / 2, A[1] + dy * (a + b) / 2), p):
            out.append((a, b))
    return out


class Index:
    """面の格子索引（25m）。"""

    def __init__(self, polys, cell=25.0):
        self.polys, self.cell = polys, cell
        self.g = defaultdict(list)
        for i, p in enumerate(polys):
            x0, y0, x1, y1 = p["bbox"]
            for a in range(int(x0 // cell), int(x1 // cell) + 1):
                for b in range(int(y0 // cell), int(y1 // cell) + 1):
                    self.g[(a, b)].append(i)

    def along(self, A, B):
        c = self.cell
        n = max(2, int(math.hypot(B[0] - A[0], B[1] - A[1]) / (c / 2)) + 1)
        seen = set()
        for k in range(n + 1):
            x = A[0] + (B[0] - A[0]) * k / n
            y = A[1] + (B[1] - A[1]) * k / n
            for a in (-1, 0, 1):
                for b in (-1, 0, 1):
                    seen.update(self.g.get((int(x // c) + a, int(y // c) + b), ()))
        return [self.polys[i] for i in seen]


def cut(center, perp, index, half=HALF_CUT_M):
    """center を通り perp 向きの断面線。[(u0, u1, kind, name)]（u は center から perp 向きの距離）を重なり解消して返す。
    植生の区間は別に返す。"""
    A = (center[0] - perp[0] * half, center[1] - perp[1] * half)
    B = (center[0] + perp[0] * half, center[1] + perp[1] * half)
    bx0, bx1 = min(A[0], B[0]), max(A[0], B[0])
    by0, by1 = min(A[1], B[1]), max(A[1], B[1])
    raw, veg = [], []
    for p in index.along(A, B):
        x0, y0, x1, y1 = p["bbox"]
        if x1 < bx0 or x0 > bx1 or y1 < by0 or y0 > by1:
            continue
        for a, b in line_intervals(A, B, p):
            iv = (a * 2 * half - half, b * 2 * half - half, p["kind"], p["name"])
            (veg if p["kind"] == VEG else raw).append(iv)
    bps = sorted({v for a, b, _, _ in raw for v in (a, b)})
    segs = []
    for a, b in zip(bps, bps[1:]):
        if b - a < 1e-6:
            continue
        mid = (a + b) / 2
        ks = [(k, n) for s, e, k, n in raw if s <= mid <= e]
        if not ks:
            continue
        k, n = max(ks, key=lambda kn: (priority(kn[0]), bool(kn[1])))
        if segs and segs[-1][2] == k and a - segs[-1][1] < GAP_M:
            segs[-1] = (segs[-1][0], b, k, segs[-1][3] or n)
        else:
            segs.append((a, b, k, n))
    return segs, veg


def measure(segs, veg, half=HALF_CUT_M):
    """1 本の断面から 車道幅・分離帯・左右の歩道を測る。u>0 が左（進行方向の左）。"""
    i0, best = None, None
    for i, (a, b, k, _) in enumerate(segs):
        if k in CARRIAGE or k in ISLAND or k == JUNCTION:
            d = 0.0 if a <= 0 <= b else min(abs(a), abs(b))
            if d <= 3.0 and (best is None or d < best):
                best, i0 = d, i
    if i0 is None:
        return {"ok": False, "reason": "中心線が車道部の上にない"}
    carr = set(CARRIAGE) | ISLAND | {JUNCTION}
    lo = hi = i0
    while lo > 0 and segs[lo - 1][2] in carr and segs[lo][0] - segs[lo - 1][1] < GAP_M:
        lo -= 1
    while hi < len(segs) - 1 and segs[hi + 1][2] in carr and segs[hi + 1][0] - segs[hi][1] < GAP_M:
        hi += 1
    band = segs[lo:hi + 1]
    if any(k == JUNCTION for _, _, k, _ in band):
        return {"ok": False, "reason": "車道交差部にかかる"}
    if band[0][0] <= -half + 0.01 or band[-1][1] >= half - 0.01:
        return {"ok": False, "reason": "車道が断面線の端まで続く"}
    rw = sum(b - a for a, b, k, _ in band if k in CARRIAGE)
    if rw < MIN_CARRIAGE_M:
        return {"ok": False, "reason": "車道幅が %.1fm 未満" % MIN_CARRIAGE_M}
    ci = [j for j, s in enumerate(band) if s[2] in CARRIAGE]
    median = any(band[j][2] in ISLAND for j in range(ci[0] + 1, ci[-1]))
    island_w = sum(b - a for j, (a, b, k, _) in enumerate(band) if k in ISLAND and ci[0] < j < ci[-1])
    names = Counter(n for a, b, k, n in band if k in CARRIAGE and n)
    res = {"ok": True, "roadway": rw, "median": median, "island": island_w,
           "name": names.most_common(1)[0][0] if names else "", "sides": {}}
    for side, start, step in (("left", hi + 1, 1), ("right", lo - 1, -1)):
        edge = band[-1][1] if step > 0 else band[0][0]
        prev_edge = edge
        j = start
        run = []
        while 0 <= j < len(segs):
            a, b, k, _ = segs[j]
            gap = (a - prev_edge) if step > 0 else (prev_edge - b)
            if gap >= GAP_M or not (k in WALK or k in OBSTRUCTION):
                break
            run.append((a, b, k))
            prev_edge = b if step > 0 else a
            j += step
        if run and sum(b - a for a, b, _ in run) < MIN_SIDEWALK_M:
            run = []  # 隅切りなどの切れ端は歩道とみなさない
        if not run:
            res["sides"][side] = {"sw": 0.0, "obst": 0.0, "open": False}
            continue
        r0 = min(a for a, _, _ in run)
        r1 = max(b for _, b, _ in run)
        sw = sum(b - a for a, b, _ in run)
        # 歩行に使えない部分: tran の区分（OBSTRUCTION）と植生の植栽（veg）の和集合のうち、歩道の範囲にある長さ
        ivs = [(a, b) for a, b, k in run if k in OBSTRUCTION]
        ivs += [(max(a, r0), min(b, r1)) for a, b, _, _ in veg if b > r0 and a < r1]
        ivs.sort()
        ob, cur = 0.0, None
        for a, b in ivs:
            if cur and a <= cur[1]:
                cur = (cur[0], max(cur[1], b))
            else:
                if cur:
                    ob += cur[1] - cur[0]
                cur = (a, b)
        if cur:
            ob += cur[1] - cur[0]
        res["sides"][side] = {"sw": sw, "obst": min(ob, sw), "open": r0 <= -half + 0.01 or r1 >= half - 0.01,
                              "vegHit": any(True for a, b, _, _ in veg if b > r0 and a < r1)}
    return res


# ---------------------------------------------------------------- 骨格線（中心線）の網
def rasterize(polys, bounds, res, kinds):
    x0, y0, x1, y1 = bounds
    W, H = int(math.ceil((x1 - x0) / res)), int(math.ceil((y1 - y0) / res))
    img = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(img)

    def tp(r):
        return [((x - x0) / res, (y1 - y) / res) for x, y in r]

    for stage in (0, 1):  # 先に車道（穴あり）、次に島で穴を埋める
        for p in polys:
            if p["kind"] not in kinds:
                continue
            if (p["kind"] in ISLAND) != (stage == 1):
                continue
            d.polygon(tp(p["ext"]), fill=1, outline=1)
            for h in p["holes"]:
                d.polygon(tp(h), fill=0)
    return np.asarray(img, dtype=bool)


def skeleton_graph(mask):
    """骨格の画素から、節点（端点・分岐）と枝（画素の列）を作る。"""
    sk = skeletonize(mask)
    k = np.ones((3, 3), dtype=np.uint8)
    k[1, 1] = 0
    nb = ndi.convolve(sk.astype(np.uint8), k, mode="constant") * sk
    node = sk & (nb != 2)
    nlbl, nn = ndi.label(node, structure=np.ones((3, 3)))
    edge = sk & ~node
    elbl, ne = ndi.label(edge, structure=np.ones((3, 3)))
    H, W = mask.shape
    nodes = {}
    for i, sl in enumerate(ndi.find_objects(nlbl), start=1):
        rr, cc = np.nonzero(nlbl[sl] == i)
        nodes[i] = (float(rr.mean() + sl[0].start), float(cc.mean() + sl[1].start))
    edges = []
    for i, sl in enumerate(ndi.find_objects(elbl), start=1):
        rr, cc = np.nonzero(elbl[sl] == i)
        pix = set(zip((rr + sl[0].start).tolist(), (cc + sl[1].start).tolist()))

        def nbrs(p):
            r, c = p
            return [(r + a, c + b) for a in (-1, 0, 1) for b in (-1, 0, 1) if (a or b) and (r + a, c + b) in pix]

        ends = [p for p in pix if len(nbrs(p)) <= 1]
        start = ends[0] if ends else next(iter(pix))
        path = [start]
        seen = {start}
        while True:
            nx = [q for q in nbrs(path[-1]) if q not in seen]
            if not nx:
                break
            # 4 近傍を優先（斜めの近道を避ける）
            nx.sort(key=lambda q: abs(q[0] - path[-1][0]) + abs(q[1] - path[-1][1]))
            path.append(nx[0])
            seen.add(nx[0])

        def touch(p):
            r, c = p
            s = set()
            for a in (-1, 0, 1):
                for b in (-1, 0, 1):
                    rr_, cc_ = r + a, c + b
                    if 0 <= rr_ < H and 0 <= cc_ < W and nlbl[rr_, cc_]:
                        s.add(int(nlbl[rr_, cc_]))
            return s

        ta, tb = touch(path[0]), touch(path[-1])
        na = min(ta) if ta else None
        nb_ = min(tb - {na}) if (tb - {na}) else (min(tb) if tb else None)
        edges.append({"a": na, "b": nb_, "pix": path})
    # 節点どうしが直接つながる場合（枝の画素なし）
    return nodes, edges


def prune(nodes, edges, dist, res, rounds=4):
    """短いひげ（端点に向かう短い枝）を落とし、次数 2 の節点で枝をつなぐ。"""
    def length(e):
        return len(e["pix"]) * res

    for _ in range(rounds):
        deg = Counter()
        for e in edges:
            for n in (e["a"], e["b"]):
                if n is not None:
                    deg[n] += 1
        keep = []
        removed = 0
        for e in edges:
            a, b = e["a"], e["b"]
            ends = [n for n in (a, b) if n is not None]
            leaf = [n for n in ends if deg[n] == 1]
            hub = [n for n in ends if deg[n] >= 3]
            if leaf and hub:
                r, c = nodes[hub[0]]
                w = dist[int(r), int(c)]
                if length(e) < max(12.0, 2.5 * w):
                    removed += 1
                    continue
            keep.append(e)
        edges = keep
        # 次数 2 の節点で連結
        deg = Counter()
        inc = defaultdict(list)
        for idx, e in enumerate(edges):
            for n in (e["a"], e["b"]):
                if n is not None:
                    deg[n] += 1
                    inc[n].append(idx)
        alive = [True] * len(edges)
        for n, lst in inc.items():
            lst = [i for i in lst if alive[i]]
            if deg[n] != 2 or len(lst) != 2 or lst[0] == lst[1]:
                continue
            e1, e2 = edges[lst[0]], edges[lst[1]]
            p1 = e1["pix"] if e1["b"] == n else e1["pix"][::-1]
            a1 = e1["a"] if e1["b"] == n else e1["b"]
            p2 = e2["pix"] if e2["a"] == n else e2["pix"][::-1]
            b2 = e2["b"] if e2["a"] == n else e2["a"]
            r, c = nodes[n]
            merged = {"a": a1, "b": b2, "pix": p1 + [(int(round(r)), int(round(c)))] + p2}
            edges[lst[0]] = merged
            alive[lst[1]] = False
            for m in (a1, b2):
                if m is not None:
                    inc[m] = [lst[0] if i == lst[1] else i for i in inc[m]]
            inc[n] = []
        edges = [e for e, al in zip(edges, alive) if al]
        if removed == 0:
            break
    return edges


def lod1_length(polys, bounds, res):
    """LOD1 だけの道路の中心線の延長（骨格の長さ）の目安 [m]。"""
    if not polys:
        return 0.0
    mask = rasterize(polys, bounds, res, {"L1"})
    mask = ndi.binary_closing(mask, structure=np.ones((3, 3)), iterations=1)
    mask = remove_small_holes(mask, area_threshold=int(80 / res ** 2))
    dist = ndi.distance_transform_edt(mask) * res
    nodes, edges = skeleton_graph(mask)
    edges = prune(nodes, edges, dist, res)
    return sum(len(e["pix"]) for e in edges) * res * 1.06  # 斜めの画素の分を概算で足す


def smooth(pts, w=3):
    if len(pts) <= 2 * w + 1:
        return pts
    out = []
    n = len(pts)
    for i in range(n):
        a, b = max(0, i - w), min(n, i + w + 1)
        if i < w or i >= n - w:
            out.append(pts[i])
        else:
            xs = [p[0] for p in pts[a:b]]
            ys = [p[1] for p in pts[a:b]]
            out.append((sum(xs) / len(xs), sum(ys) / len(ys)))
    return out


def cumlen(pts):
    s = [0.0]
    for p, q in zip(pts, pts[1:]):
        s.append(s[-1] + math.hypot(q[0] - p[0], q[1] - p[1]))
    return s


def dp_simplify(pts, tol):
    if len(pts) < 3:
        return pts
    stack = [(0, len(pts) - 1)]
    keep = {0, len(pts) - 1}
    while stack:
        i, j = stack.pop()
        ax, ay = pts[i]
        bx, by = pts[j]
        L = math.hypot(bx - ax, by - ay) or 1e-9
        best, bi = 0.0, None
        for k in range(i + 1, j):
            d = abs((bx - ax) * (ay - pts[k][1]) - (ax - pts[k][0]) * (by - ay)) / L
            if d > best:
                best, bi = d, k
        if bi is not None and best > tol:
            keep.add(bi)
            stack += [(i, bi), (bi, j)]
    return [pts[k] for k in sorted(keep)]


def at_s(pts, cs, s):
    """弧長 s の位置。"""
    s = min(max(s, 0.0), cs[-1])
    lo, hi = 0, len(cs) - 1
    while hi - lo > 1:
        m = (lo + hi) // 2
        if cs[m] <= s:
            lo = m
        else:
            hi = m
    seg = cs[hi] - cs[lo] or 1e-9
    t = (s - cs[lo]) / seg
    return (pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t, pts[lo][1] + (pts[hi][1] - pts[lo][1]) * t)


def network(polys, bounds, res, label):
    """車道部（＋車道交差部・島）の面を画像にして骨格を取り、交差点で切った中心線の区間を返す。"""
    t0 = time.time()
    kinds = set(CARRIAGE) | ISLAND | {JUNCTION}
    mask = rasterize(polys, bounds, res, kinds)
    mask = ndi.binary_closing(mask, structure=np.ones((3, 3)), iterations=1)
    mask = remove_small_holes(mask, area_threshold=int(80 / res ** 2))
    mask = remove_small_objects(mask, min_size=int(40 / res ** 2))
    junc = rasterize(polys, bounds, res, {JUNCTION})
    dist = ndi.distance_transform_edt(mask) * res
    nodes, edges = skeleton_graph(mask)
    n_raw = len(edges)
    edges = prune(nodes, edges, dist, res)
    x0, y0, x1, y1 = bounds
    deg = Counter()
    for e in edges:
        for n in (e["a"], e["b"]):
            if n is not None:
                deg[n] += 1

    def xy(rc):
        return (x0 + (rc[1] + 0.5) * res, y1 - (rc[0] + 0.5) * res)

    # 枝ごとの半幅（中ほどの距離変換の中央値）と、両端での向き
    inc = defaultdict(list)
    for ei, e in enumerate(edges):
        pix = e["pix"]
        mid = pix[len(pix) // 4: max(len(pix) // 4 + 1, 3 * len(pix) // 4)]
        e["hw"] = float(np.median([dist[r, c] for r, c in mid]))
        k = min(len(pix) - 1, int(10 / res))
        for n, a, b in ((e["a"], pix[0], pix[k]), (e["b"], pix[-1], pix[-1 - k])):
            if n is not None:
                v = (b[1] - a[1], -(b[0] - a[0]))
                vl = math.hypot(*v) or 1.0
                inc[n].append((ei, (v[0] / vl, v[1] / vl)))

    def trim_len(ei, n):
        """分岐点 n で枝 ei から外す長さ: 交わる道路（まっすぐ続く枝を除く）の半幅 + 1m。"""
        mine = [v for j, v in inc[n] if j == ei]
        if not mine:
            return 0.0
        v0 = mine[0]
        others = [(j, v) for j, v in inc[n] if j != ei]
        # まっすぐ続く枝（なす角 150° 以上）は交わる道路ではない
        straight = [(j, v) for j, v in others if v0[0] * v[0] + v0[1] * v[1] < -0.866]
        if straight:
            sj = min(straight, key=lambda jv: v0[0] * jv[1][0] + v0[1] * jv[1][1])[0]
            others = [(j, v) for j, v in others if j != sj]
        if not others:
            return 0.0
        r, c = nodes[n]
        return min(max(edges[j]["hw"] for j, _ in others), float(dist[int(r), int(c)])) + 1.0

    pieces = []
    dropped = {"n": 0, "lengthM": 0.0}
    for ei, e in enumerate(edges):
        pix = list(e["pix"])
        if e["a"] is not None:
            r, c = nodes[e["a"]]
            pix = [(int(round(r)), int(round(c)))] + pix
        if e["b"] is not None:
            r, c = nodes[e["b"]]
            pix = pix + [(int(round(r)), int(round(c)))]
        pts = smooth([xy(p) for p in pix], w=max(2, int(2.0 / res)))
        cs = cumlen(pts)
        L = cs[-1]
        bad = [bool(junc[p[0], p[1]]) for p in pix]
        # 分岐点（次数 3 以上）の近くは交差点として外す（車道交差部の面がない交差もあるため）
        for n, end in ((e["a"], 0), (e["b"], 1)):
            if n is None or deg[n] < 3:
                continue
            trim = trim_len(ei, n)
            for k in range(len(pts)):
                s = cs[k] if end == 0 else L - cs[k]
                if s < trim:
                    bad[k] = True
        runs, cur = [], []
        for k in range(len(pts)):
            if bad[k]:
                if len(cur) >= 2:
                    runs.append(cur)
                cur = []
            else:
                cur.append(pts[k])
        if len(cur) >= 2:
            runs.append(cur)
        for run in runs:
            rc_ = cumlen(run)
            Lr = rc_[-1]
            if Lr < MIN_LINK_M:
                dropped["n"] += 1
                dropped["lengthM"] += Lr
                continue
            n = max(1, math.ceil(Lr / MAX_LINK_M))
            for k in range(n):
                s0, s1 = Lr * k / n, Lr * (k + 1) / n
                sub = [at_s(run, rc_, s0)] + [p for p, s in zip(run, rc_) if s0 < s < s1] + [at_s(run, rc_, s1)]
                pieces.append({"pts": sub, "ctx": run, "ctxS": (s0, s1), "net": label})
    info = {"label": label, "rasterPx": list(mask.shape), "resM": res, "skeletonEdgesRaw": n_raw,
            "edgesAfterPrune": len(edges), "pieces": len(pieces), "droppedShort": dropped,
            "seconds": round(time.time() - t0, 1)}
    return pieces, info, mask


# ---------------------------------------------------------------- 断面（並列）
_IDX = {}


def _init(idx):
    global _IDX
    _IDX = idx


def section_piece(piece):
    index = _IDX[piece["net"]]
    run = piece["ctx"]
    cs = cumlen(run)
    s0, s1 = piece["ctxS"]
    L = s1 - s0
    n = max(1, int(L // STEP_M))
    first = s0 + (L - (n - 1) * STEP_M) / 2 if n > 1 else s0 + L / 2
    cuts = []
    for k in range(n):
        s = first + k * STEP_M
        a = at_s(run, cs, s - 6.0)
        b = at_s(run, cs, s + 6.0)
        tx, ty = b[0] - a[0], b[1] - a[1]
        tl = math.hypot(tx, ty) or 1e-9
        tx, ty = tx / tl, ty / tl
        perp = (-ty, tx)  # 進行方向の左
        c = at_s(run, cs, s)
        segs, veg = cut(c, perp, index)
        m = measure(segs, veg)
        m["s"] = round(s - s0, 1)
        cuts.append(m)
    return cuts


# ---------------------------------------------------------------- 出力
def med(v):
    return round(statistics.median(v), 2) if v else 0.0


def summarize_link(piece, cuts, lid, mesh_names):
    good = [c for c in cuts if c["ok"]]
    pts = dp_simplify(piece["pts"], 0.3)
    ll = [PROJ.ll(x, y) for x, y in pts]
    centerline = [[round(lo, 6), round(la, 6)] for la, lo in ll]
    # 丸めで点が重なったら除く
    cl = [centerline[0]]
    for p in centerline[1:]:
        if p != cl[-1]:
            cl.append(p)
    if len(cl) < 2:
        cl = [centerline[0], centerline[-1]]
    length = cumlen(pts)[-1]
    elevated = piece["net"] == "elevated"
    if not good:
        return None, {"id": lid, "lengthM": round(length, 1), "elevated": elevated,
                      "reasons": dict(Counter(c["reason"] for c in cuts)), "cuts": len(cuts),
                      "midpoint": cl[len(cl) // 2]}
    rw = med([c["roadway"] for c in good])
    has_median = sum(c["median"] for c in good) * 2 > len(good)
    sides = []
    side_src = []
    for side in ("left", "right"):
        vals = [c["sides"][side] for c in good if not c["sides"][side]["open"]] or [c["sides"][side] for c in good]
        sw = med([v["sw"] for v in vals])
        ob = med([v["obst"] for v in vals]) if sw > 0 else 0.0
        ob = min(ob, sw)
        sides.append({"side": side, "sidewalkWidthM": sw, "effectiveSidewalkWidthM": round(sw - ob, 2),
                      "obstructionWidthM": ob})
        if any(v.get("vegHit") for v in vals):
            side_src.append(side)
    names = Counter(c["name"] for c in good if c["name"])
    name = names.most_common(1)[0][0] if names else None
    n_cut = len(cuts)
    link = {
        "id": lid,
        **({"name": name} if name else {}),
        "centerline": cl,
        "lengthM": round(length, 1),
        "roadwayWidthM": rw,
        "hasMedian": has_median,
        "lanesEstimated": max(1, int(math.floor(rw / LANE_W + 0.5))),
        "oneWay": None,
        "speedLimitKmh": None,
        "signs": [],
        "sides": sides,
        "elevated": elevated,
        "source": {
            "centerline": "PLATEAU tran LOD2 の車道部・車道交差部・島の面を %.1fm 画素にして骨格を取り、交差点（車道交差部の面・分岐点）で切った中心線" % RES_M,
            "widths": "中心線に垂直な断面を %dm おきに %d 本引き（有効 %d 本）、PLATEAU tran LOD2 の TrafficArea / AuxiliaryTrafficArea の function で区分した幅の中央値" % (int(STEP_M), n_cut, len(good)),
            "obstruction": ("PLATEAU veg の植栽（PlantCover）が歩道部に重なる幅（%s）。tran に植樹帯などの区分はない" % "・".join(side_src))
                           if side_src else "PLATEAU tran に植樹帯・植樹ますなどの区分がない（千代田区 2025 年度は 0 件）ため 0",
            "lanesEstimated": "推定: 車道幅 ÷ 3.25m を四捨五入",
            "name": "PLATEAU tran:Road の gml:name" if name else "名称なし（区道など）",
            "elevated": "PLATEAU tran の名称・道路の種別・構造種別・高さ" if elevated else "地上（PLATEAU tran の属性と高さで判定）",
            "oneWay": "未取得（null）", "speedLimitKmh": "未取得（null）", "signs": "未取得（空）",
            "meshes": "・".join(sorted(mesh_names)),
        },
    }
    return link, None


def mesh_of(piece, index):
    out = set()
    run = piece["pts"]
    mid = run[len(run) // 2]
    for p in index.along(mid, mid):
        if p["kind"] in CARRIAGE and in_poly(mid, p):
            out.add(p["mesh"])
    return out


def download(url, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "plateau-policy-simulator/city-roads"})
    with urllib.request.urlopen(req, timeout=600) as r, open(dst + ".part", "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    os.replace(dst + ".part", dst)


def fetch(kind, gml_dir, cache_dir, no_download):
    """カタログ API でメッシュの一覧を取り、手元になければダウンロードする。"""
    cat_path = os.path.join(cache_dir, "catalog-13101.json")
    if not os.path.exists(cat_path):
        if no_download:
            raise FileNotFoundError(cat_path)
        download(CATALOG_URL, cat_path)
    with open(cat_path, encoding="utf-8") as f:
        files = json.load(f)["cities"][0]["files"].get(kind, [])
    paths = []
    jobs = []
    for x in files:
        name = x["url"].rsplit("/", 1)[1]
        p = None
        for d in [gml_dir, os.path.join(cache_dir, kind)]:
            if d and os.path.exists(os.path.join(d, name)):
                p = os.path.join(d, name)
                break
        if p is None:
            if no_download:
                raise FileNotFoundError(name)
            p = os.path.join(cache_dir, kind, name)
            jobs.append((x["url"], p))
        paths.append(p)
    if jobs:
        print("download %d files" % len(jobs), file=sys.stderr)
        with mp.get_context("fork").Pool(6) as pool:
            pool.starmap(download, jobs)
    return paths, files


def hist(vals, edges):
    out = []
    for a, b in zip(edges, edges[1:] + [None]):
        n = sum(1 for v, w in vals if v >= a and (b is None or v < b))
        L = sum(w for v, w in vals if v >= a and (b is None or v < b))
        out.append({"from": a, "to": b, "links": n, "lengthM": round(L)})
    return out


RES_M = 0.5


def main():
    global RES_M
    t_start = time.time()
    here = os.path.dirname(os.path.abspath(__file__))
    data = os.path.join(here, "..", "..", "..", "data", "city")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--gml-dir", help="tran の GML を置いたディレクトリ（あれば優先）")
    ap.add_argument("--veg-dir", help="veg の GML を置いたディレクトリ（あれば優先）")
    ap.add_argument("--cache-dir", default=os.path.join(tempfile.gettempdir(), "plateau-city-roads-cache"))
    ap.add_argument("--no-download", action="store_true")
    ap.add_argument("--no-veg", action="store_true", help="植生モデル（veg）を使わない")
    ap.add_argument("--out", default=os.path.join(data, "roads.json"))
    ap.add_argument("--stats", default=os.path.join(data, "roads.stats.json"))
    ap.add_argument("--res", type=float, default=0.5, help="骨格を取る画素の大きさ [m]")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 2))
    ap.add_argument("--debug-png", help="骨格と区間の確認用の画像を書く")
    args = ap.parse_args()
    RES_M = args.res

    tran_paths, tran_files = fetch("tran", args.gml_dir, args.cache_dir, args.no_download)
    veg_paths = [] if args.no_veg else fetch("veg", args.veg_dir, args.cache_dir, args.no_download)[0]
    ctx = mp.get_context("fork")
    t0 = time.time()
    with ctx.Pool(args.workers) as pool:
        loaded = pool.map(load_tran, tran_paths)
        vegs = pool.map(load_veg, veg_paths) if veg_paths else []
    polys = [p for ps, _ in loaded for p in ps]
    lod1_polys = [p for _, l in loaded for p in l.pop("polys")]
    lod1_only = {"note": "LOD2（歩道部・車道部の区分）がなく LOD1（道路全体の面）しかない道路。区間にしていない",
                 "roads": sum(l["roads"] for _, l in loaded), "areaM2": round(sum(l["areaM2"] for _, l in loaded)),
                 "byMesh": {os.path.basename(pa)[:8]: l["roads"] for pa, (_, l) in zip(tran_paths, loaded) if l["roads"]}}
    veg = [finalize(p) for vs in vegs for p in vs]
    t_load = time.time() - t0
    kinds = Counter(p["kind"] for p in polys)
    print("LOD2 polygons %d %s / veg %d / %.1fs" % (len(polys), dict(kinds), len(veg), t_load), file=sys.stderr)
    elev_why = classify_elevated(polys)
    for p in polys:
        finalize(p)
    ground = [p for p in polys if not p["elev"]]
    elevated = [p for p in polys if p["elev"]]
    xs = [p["bbox"][0] for p in polys] + [p["bbox"][2] for p in polys]
    ys = [p["bbox"][1] for p in polys] + [p["bbox"][3] for p in polys]
    bounds = (min(xs) - 5, min(ys) - 5, max(xs) + 5, max(ys) + 5)

    pieces_g, info_g, mask_g = network(ground, bounds, args.res, "ground")
    lod1_only["centerlineLengthMEstimated"] = round(lod1_length(lod1_polys, bounds, args.res))
    pieces_e, info_e, _ = network(elevated, bounds, args.res, "elevated")
    print("network ground", info_g, file=sys.stderr)
    print("network elevated", info_e, file=sys.stderr)

    idx = {"ground": Index(ground + veg), "elevated": Index(elevated)}
    pieces = pieces_g + pieces_e
    # 並びを安定させる（地上→高架、中点の北→南、西→東）
    pieces.sort(key=lambda p: (p["net"] != "ground", -round(p["pts"][len(p["pts"]) // 2][1] / 50),
                               p["pts"][len(p["pts"]) // 2][0]))
    t0 = time.time()
    with ctx.Pool(args.workers, initializer=_init, initargs=(idx,)) as pool:
        allcuts = pool.map(section_piece, pieces, chunksize=16)
    t_cut = time.time() - t0
    print("sections %.1fs" % t_cut, file=sys.stderr)

    links, failed = [], []
    ng = ne = 0
    for piece, cuts in zip(pieces, allcuts):
        if piece["net"] == "ground":
            ng += 1
            lid = "chiyoda-g%05d" % ng
        else:
            ne += 1
            lid = "chiyoda-e%04d" % ne
        link, fail = summarize_link(piece, cuts, lid, mesh_of(piece, idx[piece["net"]]))
        if link:
            links.append(link)
        else:
            failed.append(fail)

    # ---------------------------------------------------------- 統計
    gl = [l for l in links if not l["elevated"]]
    sw_side = [(s["sidewalkWidthM"], l["lengthM"]) for l in gl for s in l["sides"]]
    ef_side = [(s["effectiveSidewalkWidthM"], l["lengthM"]) for l in gl for s in l["sides"]]
    rw = [(l["roadwayWidthM"], l["lengthM"]) for l in gl]
    no_sw_both = [l for l in gl if all(s["sidewalkWidthM"] == 0 for s in l["sides"])]
    no_sw_one = [l for l in gl if sum(s["sidewalkWidthM"] == 0 for s in l["sides"]) == 1]
    tot_g = sum(l["lengthM"] for l in gl)
    edges_w = [0, 0.01, 1, 2, 3, 4, 5, 6, 8, 10, 15]

    def q(vals):
        v = sorted(x for x, _ in vals)
        if not v:
            return None
        return {"min": v[0], "p10": v[len(v) // 10], "median": v[len(v) // 2], "p90": v[len(v) * 9 // 10], "max": v[-1]}

    stats = {
        "generatedBy": "web/tools/city/roads/build_roads.py",
        "dataset": DATASET + " tran（LOD2）" + ("・veg" if veg_paths else ""),
        "catalog": CATALOG_URL,
        "meshes": [f["code"] for f in tran_files],
        "polygonsLod2": dict(sorted(kinds.items())),
        "vegPlantCoverPolygons": len(veg),
        "functionCodesUsed": {k: LABEL.get(k, k) for k in sorted(kinds)},
        "obstructionCodes": OBSTRUCTION,
        "obstructionCodesFound": {k: kinds[k] for k in OBSTRUCTION if kinds.get(k)},
        "elevatedPolygons": dict(elev_why),
        "lod1OnlyRoads": lod1_only,
        "network": {"ground": info_g, "elevated": info_e},
        "links": {"total": len(links), "ground": len(gl), "elevated": len(links) - len(gl)},
        "lengthM": {"ground": round(tot_g), "elevated": round(sum(l["lengthM"] for l in links if l["elevated"]))},
        "linkLengthM": q([(l["lengthM"], 1) for l in gl]),
        "roadwayWidthM": {"quantiles": q(rw), "hist": hist(rw, [0, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30])},
        "sidewalkWidthM": {"note": "地上の区間の左右それぞれ（1 区間 2 側）。lengthM は区間長の合計",
                            "quantiles": q(sw_side), "hist": hist(sw_side, edges_w)},
        "effectiveSidewalkWidthM": {"quantiles": q(ef_side), "hist": hist(ef_side, edges_w)},
        "obstructionNonZeroSides": sum(1 for l in gl for s in l["sides"] if s["obstructionWidthM"] > 0),
        "noSidewalk": {
            "bothSides": {"links": len(no_sw_both), "lengthM": round(sum(l["lengthM"] for l in no_sw_both)),
                          "shareOfLength": round(sum(l["lengthM"] for l in no_sw_both) / tot_g, 3) if tot_g else 0},
            "oneSide": {"links": len(no_sw_one), "lengthM": round(sum(l["lengthM"] for l in no_sw_one)),
                        "shareOfLength": round(sum(l["lengthM"] for l in no_sw_one) / tot_g, 3) if tot_g else 0},
        },
        "hasMedian": {"links": sum(l["hasMedian"] for l in gl)},
        "named": {"links": sum(1 for l in gl if l.get("name"))},
        "lanesEstimated": dict(sorted(Counter(l["lanesEstimated"] for l in gl).items())),
        "failedLinks": {"n": len(failed), "lengthM": round(sum(f["lengthM"] for f in failed)),
                        "reasons": dict(Counter(r for f in failed for r in f["reasons"])), "items": failed},
        "cuts": {"total": sum(len(c) for c in allcuts), "valid": sum(1 for cs in allcuts for c in cs if c["ok"]),
                 "invalidReasons": dict(Counter(c["reason"] for cs in allcuts for c in cs if not c["ok"]))},
        "seconds": {"load": round(t_load, 1), "network": round(info_g["seconds"] + info_e["seconds"], 1),
                    "sections": round(t_cut, 1), "total": round(time.time() - t_start, 1)},
        "workers": args.workers,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(l, ensure_ascii=False, separators=(",", ":")) for l in links) + "\n]\n")
    with open(args.stats, "w", encoding="utf-8") as f:
        txt = json.dumps(stats, ensure_ascii=False, indent=1)
        txt = re.sub(r"\[\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]", r"[\1, \2]", txt)
        f.write(txt + "\n")
    print("links %d (ground %d, elevated %d) / failed %d / ground %.1f km / %.0fs"
          % (len(links), len(gl), len(links) - len(gl), len(failed), tot_g / 1000, time.time() - t_start), file=sys.stderr)
    print("wrote", args.out, "%.1fMB" % (os.path.getsize(args.out) / 1e6), args.stats, file=sys.stderr)

    if args.debug_png:
        debug_png(args.debug_png, mask_g, bounds, args.res, links)


def debug_png(path, mask, bounds, res, links, scale=4):
    x0, y0, x1, y1 = bounds
    small = mask[::scale, ::scale]
    img = Image.fromarray((small * 60 + 30).astype(np.uint8)).convert("RGB")
    d = ImageDraw.Draw(img)
    for l in links:
        pts = []
        for lo, la in l["centerline"]:
            x, y = PROJ.xy(la, lo)
            pts.append(((x - x0) / res / scale, (y1 - y) / res / scale))
        sw = min(s["sidewalkWidthM"] for s in l["sides"])
        col = (255, 60, 60) if l["elevated"] else ((80, 160, 255) if sw == 0 else (255, 220, 0))
        d.line(pts, fill=col, width=2)
    img.save(path)


if __name__ == "__main__":
    main()
