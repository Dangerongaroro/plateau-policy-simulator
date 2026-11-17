#!/usr/bin/env python3
"""千代田区の交差点（intersections.json）を PLATEAU の道路モデル（tran LOD2 の車道交差部）と
roads.json の区間の端、建物モデル（bldg LOD2 / LOD1）から作る。

  python3 -I build_intersections.py [--cache-dir DIR] [--roads ../../../data/city/roads.json]
                                    [--out ../../../data/city/intersections.json]
                                    [--stats ../../../data/city/intersections.stats.json] [--workers 8]

GML は build_roads.py と同じ一時領域（既定 $TMPDIR/plateau-city-roads-cache/{tran,bldg}/）から読む。
ダウンロードはしない（先に build_roads.py と、bldg の取得を済ませる。README.md）。方法と限界は README.md。
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing as mp
import os
import re
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict

import numpy as np
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "roads"))  # 自分のリポジトリのスクリプト（GML の置き場所ではない）
import build_roads as R  # noqa: E402

G = "{http://www.opengis.net/gml}"
B = "{http://www.opengis.net/citygml/building/2.0}"
FRN = "{http://www.opengis.net/citygml/cityfurniture/2.0}"
VEG = "{http://www.opengis.net/citygml/vegetation/2.0}"

RES = 0.5                 # 画素 [m]
MIN_JUNCTION_M2 = 10.0    # これ未満の車道交差部の塊は交差点にしない
END_MAX_M = 12.0          # 区間の端から車道交差部までがこれ以内なら、その交差点につながるとみなす
CORNER_MIN_DEG = 30.0     # 隣り合う枝のなす角がこの範囲なら「角」とする（それ以外はまっすぐ続く側など）
CORNER_MAX_DEG = 160.0
CORNER_SW_M = 10.0        # 角の歩道のたまり: 車道交差部からこの距離以内の歩道部
EYE_M = (1.0, 1.5)        # 目の高さ
SIGHT_MAX_M = 40.0        # 見通しを調べる最大の距離
SIGHT_STEP_M = 0.5
DIR_M = 10.0              # 枝の向きを取る長さ
EDGE_WALK_M = 0.75        # 歩道がない側の通り道: 車道の端からこの距離だけ内側
# 都市設備（frn）・植生（veg）を、見通しをさえぎる物に足す（README.md「見通しをさえぎる物」）
MIN_BLOCK_WIDTH_M = 0.5   # 目の高さで切った形の差し渡しがこれ未満の物（電柱・標識の柱・細い幹）は入れない。人の肩幅（約 0.45m）を隠せない
COVER_CELL_M = 50.0       # 都市設備・植生のデータがある範囲を数える升の大きさ
HIDE_MARGIN_M = 0.2       # 目の高さ h で切るとき、物の上端が h + これ以上ある物だけを入れる（相手の頭まで隠れる）
MIN_OWN_HEIGHT_M = 0.3    # 物そのものの高さ（最も高い点 − 最も低い点）がこれ未満なら、平らな物として入れない
GROUND_K = 8              # 地面の高さ: 近くの地上の道路の面（tran LOD2）の頂点をこの数だけ取り、その中央値
GROUND_MAX_M = 25.0       # これより遠い頂点しかないときは、物の最も低い点を地面とする


# ---------------------------------------------------------------- 建物: 目の高さでの水平断面（壁の線）
def slice_ring(pts, z0):
    """3 次元の多角形を z = z0 の水平面で切った線分（平面の座標）。"""
    cross = []
    for (x1, y1, z1), (x2, y2, z2) in zip(pts, pts[1:]):
        a, b = z1 - z0, z2 - z0
        if (a < 0) != (b < 0):
            t = a / (a - b)
            cross.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))
    if len(cross) < 2:
        return []
    xs = [c[0] for c in cross]
    ys = [c[1] for c in cross]
    key = 0 if (max(xs) - min(xs)) >= (max(ys) - min(ys)) else 1
    cross.sort(key=lambda c: (c[key], c[1 - key]))
    return [(cross[i], cross[i + 1]) for i in range(0, len(cross) - 1, 2)]


def _ring3(text):
    v = list(map(float, text.split()))
    return [R.PROJ.xy(v[i], v[i + 1]) + (v[i + 2],) for i in range(0, len(v) - 2, 3)]


def load_bldg(path):
    """1 メッシュの建物を、目の高さ（建物の最も低い点からの高さ）で水平に切った壁の線分。
    LOD2 の壁（WallSurface）があればそれ、なければ LOD1 の立体の面を使う。"""
    segs = {h: [] for h in EYE_M}
    gpts = []   # 地面の高さの手がかり: LOD2 の GroundSurface の頂点、LOD1 の立体の最も低い頂点
    n = Counter()
    for _, el in ET.iterparse(path, events=("end",)):
        if el.tag != B + "Building":
            continue
        walls, allz = [], []
        for ws in el.iter(B + "WallSurface"):
            for pl in ws.iter(G + "posList"):
                if pl.text:
                    walls.append(_ring3(pl.text))
        if walls:
            for tag in ("GroundSurface", "RoofSurface"):
                for s in el.iter(B + tag):
                    for pl in s.iter(G + "posList"):
                        if pl.text:
                            allz.extend(float(z) for z in pl.text.split()[2::3])
            src = "lod2"
        else:
            solid = el.find(B + "lod1Solid")
            if solid is not None:
                walls = [_ring3(pl.text) for pl in solid.iter(G + "posList") if pl.text]
            src = "lod1" if walls else "none"
        n[src] += 1
        if walls:
            allz.extend(p[2] for w in walls for p in w)
            z_ground = min(allz)
            for h in EYE_M:
                for w in walls:
                    segs[h].extend(slice_ring(w, z_ground + h))
            if src == "lod2":
                for gs in el.iter(B + "GroundSurface"):
                    for pl in gs.iter(G + "posList"):
                        if pl.text:
                            gpts.extend(_ring3(pl.text)[::3])
            else:
                gpts.extend(p for w in walls for p in w[::3] if p[2] < z_ground + 0.05)
        el.clear()
    return {h: np.array(v, dtype=float).reshape(-1, 4) for h, v in segs.items()}, n, np.array(gpts, dtype=float).reshape(-1, 3)


def gml_paths(kind, cache_dir, gml_dir=None):
    """GML の一覧。gml_dir（または cache_dir/udx/kind、cache_dir/kind）に *.gml があればそれ、なければカタログ API の一覧（build_roads.fetch）。
    gml_dir と cache_dir/udx は、配布の zip（udx/<kind>/*.gml）をそのまま展開した形でもよい。"""
    for d in [gml_dir, os.path.join(cache_dir, "udx", kind), os.path.join(cache_dir, kind)]:
        if d and os.path.isdir(d):
            ps = sorted(os.path.join(d, f) for f in os.listdir(d) if f.endswith(".gml") and "_%s_" % kind in f)
            if ps:
                return ps
    return R.fetch(kind, gml_dir, cache_dir, True)[0]


# ---------------------------------------------------------------- 都市設備・植生: 目の高さでの水平断面
def _code(el, tag):
    t = el.findtext(tag)
    return t.strip() if t else ""


def _num(el, tag):
    t = el.findtext(tag)
    try:
        v = float(t)
    except (TypeError, ValueError):
        return None
    return None if v <= -9998 else v


def _lod_rings(el, ns):
    """lod1 / lod3 の形（gml:Solid・MultiSurface・MultiSolid のどれでも）の多角形の輪（3 次元）。"""
    out = {}
    for lod in ("lod1", "lod2", "lod3"):
        rings = []
        for child in el:
            if child.tag.startswith(ns + lod):
                for pl in child.iter(G + "posList"):
                    if pl.text:
                        r = _ring3(pl.text)
                        if len(r) >= 3:
                            rings.append(r)
        if rings:
            out[lod] = rings
    return out


def load_street_objects(path):
    """1 メッシュの都市設備（CityFurniture）・単独木（SolitaryVegetationObject）・植被（PlantCover）。"""
    objs = []
    for _, el in ET.iterparse(path, events=("end",)):
        if el.tag == FRN + "CityFurniture":
            cat, ns = "furniture", FRN
            attr = {"class": _code(el, FRN + "class"), "function": _code(el, FRN + "function")}
        elif el.tag == VEG + "SolitaryVegetationObject":
            cat, ns = "tree", VEG
            attr = {"class": _code(el, VEG + "class"), "height": _num(el, VEG + "height"),
                    "crownDiameter": _num(el, VEG + "crownDiameter"), "trunkDiameter": _num(el, VEG + "trunkDiameter")}
        elif el.tag == VEG + "PlantCover":
            cat, ns = "planting", VEG
            attr = {"class": _code(el, VEG + "class"), "averageHeight": _num(el, VEG + "averageHeight")}
        else:
            continue
        geoms = _lod_rings(el, ns)
        if geoms:
            objs.append({"gid": el.get(G + "id") or "", "cat": cat, "attr": attr, "geoms": geoms,
                         "mesh": os.path.basename(path)[:8]})
        el.clear()
    return objs


# 路面にある都市設備（道路標示・区画線・横断歩道・停止線・マンホール・点字ブロックなど）。その頂点は地面の高さの手がかりになる
GROUND_FRN = {"1000", "1010", "1020", "1030", "1040", "1100", "1110", "1120", "1200", "5600", "5610", "5620", "8150"}


class GroundZ:
    """地面の高さ。千代田区の tran LOD2 の面は高さが 0 なので使えない。代わりに
    道路 LOD3 の地上の三角形の頂点・建物の地面の頂点（GroundSurface、LOD1 の底）・路面の都市設備の頂点の、
    近い GROUND_K 点の下から 25% の値とする（高架の上の路面標示が混ざっても、下の地面を取るため）。"""
    def __init__(self, pts):
        from scipy.spatial import cKDTree
        pts = np.asarray(pts, dtype=float).reshape(-1, 3)
        self.tree = cKDTree(pts[:, :2])
        self.z = pts[:, 2]

    def at(self, x, y):
        d, i = self.tree.query((x, y), k=GROUND_K)
        ok = d <= GROUND_MAX_M
        return float(np.percentile(self.z[i[ok]], 25)) if ok.any() else None


def ground_points(tran_loaded, bldg_loaded, objs):
    """GroundZ に渡す点（x, y, z）。"""
    parts = []
    for _, l in tran_loaded:
        t = l.get("tri3")
        if t is not None and len(t):
            parts.append(t.reshape(-1, 3)[::2])
    for b in bldg_loaded:
        if len(b[2]):
            parts.append(b[2])
    mk = [p for o in objs if o["cat"] == "furniture" and o["attr"]["function"] in GROUND_FRN
          for rs in o["geoms"].values() for r in rs for p in r[::2]]
    if mk:
        parts.append(np.array(mk, dtype=float))
    return np.concatenate(parts) if parts else np.zeros((0, 3))


FRN_FUNCTION = {
    "2000": "柵・壁", "3000": "道路標識", "3110": "案内標識", "3120": "警戒標識", "3130": "規制標識", "3140": "指示標識", "3150": "補助標識",
    "4000": "建造物", "4010": "上屋", "4020": "地下出入口", "4030": "アーケード", "4100": "視線誘導標", "4120": "道路反射鏡", "4200": "照明施設",
    "4300": "道路情報管理施設", "4600": "道路情報板", "4800": "柱", "4810": "路側", "4820": "片持", "4830": "門型", "4840": "電柱", "4900": "交通信号機",
    "5000": "階段", "5010": "通路", "5020": "エレベータ", "5030": "エスカレータ", "5100": "管理用地上施設", "5200": "電線共同溝", "5300": "CAB",
    "5400": "情報BOX", "5600": "管理用開口部", "5610": "マンホール", "5620": "ハンドホール", "6000": "距離標", "7000": "排水施設", "7100": "集水桝",
    "7300": "側溝", "8010": "停留所", "8020": "消火栓", "8030": "郵便ポスト", "8040": "電話ボックス", "8080": "自動販売機", "8140": "掲示板",
    "8150": "点字ブロック", "8160": "ベンチ", "8170": "テーブル", "9000": "その他", "9001": "看板（自立式）", "9002": "水飲み",
    "1000": "道路標示", "1010": "区画線", "1020": "車道中央線", "1030": "車線境界線", "1040": "車道外側線", "1100": "指示標示", "1110": "横断歩道",
    "1120": "停止線", "1200": "規制標示", "4205": "灯ろう", "4202": "記念碑", "4203": "立像",
}
VEG_CLASS = {"1": "高木（3m以上）", "2": "中木（1〜3m）", "3": "低木（1m未満）", "4": "地被植物", "5": "草花", "0": "不明"}


def _diameter(pts):
    """点の集まりの差し渡し（最も離れた 2 点の距離）。"""
    if len(pts) < 2:
        return 0.0
    a = np.array(pts)
    if len(a) > 400:
        a = a[np.linspace(0, len(a) - 1, 400).astype(int)]
    d = a[:, None, :] - a[None, :, :]
    return float(np.sqrt((d ** 2).sum(-1)).max())


def pieces(segs, tol=0.02):
    """目の高さで切った線分を、端がつながる塊（1 本の柱・1 つの植え込みの輪など）に分ける。"""
    parent = list(range(len(segs)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    seen = {}
    for i, (a, b) in enumerate(segs):
        for q in (a, b):
            k = (round(q[0] / tol), round(q[1] / tol))
            if k in seen:
                ra, rb = find(i), find(seen[k])
                if ra != rb:
                    parent[ra] = rb
            else:
                seen[k] = i
    groups = defaultdict(list)
    for i in range(len(segs)):
        groups[find(i)].append(segs[i])
    return list(groups.values())


def classify_object(o, gz):
    """物の地面の高さ・LOD ごとの形の高さと幅・目の高さで切った線分を求め、見通しをさえぎる物に入れるか決める。
    使う形は LOD3 があれば LOD3、なければ LOD1（LOD2 しかなければ LOD2）。"""
    pts = [p for rs in o["geoms"].values() for r in rs for p in r]
    cx = float(np.mean([p[0] for p in pts]))
    cy = float(np.mean([p[1] for p in pts]))
    zmin = min(p[2] for p in pts)
    g = gz.at(cx, cy) if gz is not None else None
    # 物の最も低い点が推定の地面より下なら、その点を地面とする（坂の下側に立つ物）。上なら推定の地面のまま（宙に浮く標識板・樹冠など）
    ground = min(g, zmin) if g is not None else zmin
    o["xy"] = (cx, cy)
    o["groundZ"] = ground
    o["groundFrom"] = "near" if g is not None else "self"
    o["lods"] = sorted(o["geoms"])
    if o["cat"] == "furniture":
        o["label"] = FRN_FUNCTION.get(o["attr"]["function"], "コード" + (o["attr"]["function"] or "なし"))
    else:
        o["label"] = VEG_CLASS.get(o["attr"]["class"], "不明")
    o["geomStats"] = {}
    for lod, rings in o["geoms"].items():
        zs = [p[2] for r in rings for p in r]
        xy = [(p[0], p[1]) for r in rings for p in r]
        widths, segs = {}, {}
        top = max(zs) - ground
        for h in EYE_M:
            ss = [s for r in rings for s in slice_ring(r + [r[0]] if r[0] != r[-1] else r, ground + h)]
            # 塊ごとの差し渡しで幅を見る（2 本の細い柱を、1 つの幅のある物と数えないため）。
            # 物の上端が目の高さ + HIDE_MARGIN_M に届かないときは、その高さでは入れない（頭が見える。パイプの柵の上の横棒など）
            ps = [(_diameter([q for s_ in pc for q in s_]), pc) for pc in pieces(ss)] if top >= h + HIDE_MARGIN_M else []
            widths[h] = max((w for w, _ in ps), default=0.0)
            segs[h] = [s_ for w, pc in ps if w >= MIN_BLOCK_WIDTH_M for s_ in pc]
        o["geomStats"][lod] = {"topAboveGround": round(max(zs) - ground, 2), "baseAboveGround": round(min(zs) - ground, 2),
                               "planWidthM": round(_diameter(xy), 2), "eyeWidthM": round(max(widths.values()), 2),
                               "_segs": segs, "_w": widths}
    use_lod = "lod3" if "lod3" in o["geoms"] else "lod1" if "lod1" in o["geoms"] else "lod2"
    st = o["geomStats"][use_lod]
    o["useLod"] = use_lod
    if o["cat"] == "furniture" and o["attr"]["function"] in GROUND_FRN:
        o["use"] = "路面の物（標示・マンホールなど）"
        o["segs"] = {h: [] for h in EYE_M}
    elif st["topAboveGround"] - st["baseAboveGround"] < MIN_OWN_HEIGHT_M:
        # 物そのものの高さが低い（板・線）。坂や高架の下で地面の推定が低すぎると、目の高さに入って見えることがあるので除く
        o["use"] = "平らな物（高さ %.1fm 未満）" % MIN_OWN_HEIGHT_M
        o["segs"] = {h: [] for h in EYE_M}
    elif st["eyeWidthM"] <= 0:
        o["use"] = ("目の高さに届かない" if st["topAboveGround"] < EYE_M[0] + HIDE_MARGIN_M
                    else "目の高さより上だけ" if st["baseAboveGround"] > EYE_M[0] else "細い（%.1fm 未満）" % MIN_BLOCK_WIDTH_M)
        o["segs"] = {h: [] for h in EYE_M}
    elif st["eyeWidthM"] < MIN_BLOCK_WIDTH_M:
        o["use"] = "細い（%.1fm 未満）" % MIN_BLOCK_WIDTH_M
        o["segs"] = {h: [] for h in EYE_M}
    else:
        o["use"] = "さえぎる物に入れる"
        # 目の高さごとに、その高さで幅が足りる塊だけ入れる（1.0m では植え込み、1.5m では細い幹は入れない、など）
        o["segs"] = st["_segs"]
    for v in o["geomStats"].values():
        v.pop("_segs")
        v.pop("_w")
    return o


class SegIndex:
    def __init__(self, segs, cell=10.0, ids=None):
        self.s = segs
        self.ids = ids
        self.cell = cell
        self.g = defaultdict(list)
        for i, (x1, y1, x2, y2) in enumerate(segs):
            for a in range(int(min(x1, x2) // cell), int(max(x1, x2) // cell) + 1):
                for b in range(int(min(y1, y2) // cell), int(max(y1, y2) // cell) + 1):
                    self.g[(a, b)].append(i)

    def near(self, x0, y0, x1, y1):
        c = self.cell
        ids = set()
        for a in range(int(x0 // c), int(x1 // c) + 1):
            for b in range(int(y0 // c), int(y1 // c) + 1):
                ids.update(self.g.get((a, b), ()))
        return self.s[sorted(ids)] if ids else np.zeros((0, 4))

    def near_ids(self, x0, y0, x1, y1):
        """near と同じ線分と、その線分の種類（ids）。"""
        c = self.cell
        ids = set()
        for a in range(int(x0 // c), int(x1 // c) + 1):
            for b in range(int(y0 // c), int(y1 // c) + 1):
                ids.update(self.g.get((a, b), ()))
        k = sorted(ids)
        return (self.s[k], self.ids[k]) if k else (np.zeros((0, 4)), np.zeros(0, dtype=int))


def blocked(P, Q, segs):
    """線分 PQ が壁の線分のどれかと交わるか。"""
    if not len(segs):
        return False
    px, py = P
    rx, ry = Q[0] - px, Q[1] - py
    ax, ay = segs[:, 0], segs[:, 1]
    sx, sy = segs[:, 2] - ax, segs[:, 3] - ay
    den = rx * sy - ry * sx
    ok = np.abs(den) > 1e-12
    with np.errstate(divide="ignore", invalid="ignore"):
        t = ((ax - px) * sy - (ay - py) * sx) / den
        u = ((ax - px) * ry - (ay - py) * rx) / den
    return bool(np.any(ok & (t >= 0) & (t <= 1) & (u >= 0) & (u <= 1)))


def hits(P, Q, segs):
    """線分 PQ と交わる壁の線分の番号と、PQ の上の交わる位置 t（0〜1）。"""
    if not len(segs):
        return np.zeros(0, dtype=int), np.zeros(0)
    px, py = P
    rx, ry = Q[0] - px, Q[1] - py
    ax, ay = segs[:, 0], segs[:, 1]
    sx, sy = segs[:, 2] - ax, segs[:, 3] - ay
    den = rx * sy - ry * sx
    ok = np.abs(den) > 1e-12
    with np.errstate(divide="ignore", invalid="ignore"):
        t = ((ax - px) * sy - (ay - py) * sx) / den
        u = ((ax - px) * ry - (ay - py) * rx) / den
    m = ok & (t >= 0) & (t <= 1) & (u >= 0) & (u <= 1)
    return np.nonzero(m)[0], t[m]


# ---------------------------------------------------------------- 幾何
def unit(v):
    L = math.hypot(*v) or 1e-9
    return (v[0] / L, v[1] / L)


def line_x(p, d, q, e):
    """直線 p + t d と q + s e の交点。"""
    den = d[0] * e[1] - d[1] * e[0]
    if abs(den) < 1e-9:
        return None
    t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den
    return (p[0] + d[0] * t, p[1] + d[1] * t)


def approach_dir(cl_xy, at_start):
    """区間の端から区間の中へ向かう単位ベクトル（交差点から外向き）。端の点も返す。"""
    pts = cl_xy if at_start else cl_xy[::-1]
    cs = R.cumlen(pts)
    q = R.at_s(pts, cs, min(DIR_M, cs[-1]))
    return pts[0], unit((q[0] - pts[0][0], q[1] - pts[0][1]))


def ang(v):
    return math.degrees(math.atan2(v[1], v[0])) % 360.0


def sight(corner_pt, a, b, sidx, h):
    """角の見通し: 2 本の歩道の通り道の交点 X から、それぞれ外向きに同じ距離 d の 2 人が、
    目の高さ h の壁の線にさえぎられずに見える最大の d（SIGHT_STEP_M 刻み、SIGHT_MAX_M で打ち切り）。"""
    X = corner_pt
    far_a = (X[0] + a[0] * SIGHT_MAX_M, X[1] + a[1] * SIGHT_MAX_M)
    far_b = (X[0] + b[0] * SIGHT_MAX_M, X[1] + b[1] * SIGHT_MAX_M)
    xs = [X[0], far_a[0], far_b[0]]
    ys = [X[1], far_a[1], far_b[1]]
    segs = sidx[h].near(min(xs), min(ys), max(xs), max(ys))
    d = SIGHT_STEP_M
    last = 0.0
    while d <= SIGHT_MAX_M + 1e-9:
        P = (X[0] + a[0] * d, X[1] + a[1] * d)
        Q = (X[0] + b[0] * d, X[1] + b[1] * d)
        if blocked(P, Q, segs):
            return last, False
        last = d
        d += SIGHT_STEP_M
    return SIGHT_MAX_M, True


def sight_all(corner_pt, a, b, sidx, oidx, h):
    """建物に、都市設備・植生（oidx。ids は objs の番号）を足した見通し。sight と同じ探し方で、最初にさえぎられた d の線の上で
    さえぎった物と所も返す（線の真ん中に最も近い交わり。角の奥にある物）。
    返り値: (d, capped, 物の番号（建物は -1、さえぎる物なしは None）, 所 (x, y))。"""
    X = corner_pt
    far_a = (X[0] + a[0] * SIGHT_MAX_M, X[1] + a[1] * SIGHT_MAX_M)
    far_b = (X[0] + b[0] * SIGHT_MAX_M, X[1] + b[1] * SIGHT_MAX_M)
    xs = [X[0], far_a[0], far_b[0]]
    ys = [X[1], far_a[1], far_b[1]]
    box = (min(xs), min(ys), max(xs), max(ys))
    segs_b = sidx[h].near(*box)
    segs_o, cat_o = oidx[h].near_ids(*box) if oidx else (np.zeros((0, 4)), np.zeros(0, dtype=int))
    d = SIGHT_STEP_M
    last = 0.0
    while d <= SIGHT_MAX_M + 1e-9:
        P = (X[0] + a[0] * d, X[1] + a[1] * d)
        Q = (X[0] + b[0] * d, X[1] + b[1] * d)
        ib, tb = hits(P, Q, segs_b)
        io, to = hits(P, Q, segs_o)
        if len(ib) or len(io):
            cand = [(abs(t - 0.5), -1, t) for t in tb] + [(abs(t - 0.5), int(cat_o[i]), t) for i, t in zip(io, to)]
            _, kind, t = min(cand)
            return last, False, kind, (P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t)
        last = d
        d += SIGHT_STEP_M
    return SIGHT_MAX_M, True, None, None


# ---------------------------------------------------------------- 本体
def main():
    t_start = time.time()
    data = os.path.join(HERE, "..", "..", "..", "data", "city")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache-dir", default=os.path.join(tempfile.gettempdir(), "plateau-city-roads-cache"))
    ap.add_argument("--roads", default=os.path.join(data, "roads.json"))
    ap.add_argument("--out", default=os.path.join(data, "intersections.json"))
    ap.add_argument("--stats", default=os.path.join(data, "intersections.stats.json"))
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 2))
    ap.add_argument("--frn-dir", help="都市設備モデル（frn）の GML を置いたディレクトリ（既定: cache-dir/udx/frn・cache-dir/frn）")
    ap.add_argument("--veg-dir", help="植生モデル（veg）の GML を置いたディレクトリ（既定: cache-dir/udx/veg・cache-dir/veg）")
    ap.add_argument("--buildings-only", action="store_true", help="都市設備・植生を入れない（2026-11-11 の版と同じ見通し）")
    args = ap.parse_args()

    tran_paths = gml_paths("tran", args.cache_dir)
    bldg_paths = gml_paths("bldg", args.cache_dir)
    obj_paths = [] if args.buildings_only else gml_paths("frn", args.cache_dir, args.frn_dir) + gml_paths("veg", args.cache_dir, args.veg_dir)
    ctx = mp.get_context("fork")
    with ctx.Pool(args.workers) as pool:
        loaded = pool.map(R.load_tran, tran_paths)
        bl = pool.map(load_bldg, bldg_paths)
        objs = [o for os_ in pool.map(load_street_objects, obj_paths) for o in os_]
    polys = [p for ps, _ in loaded for p in ps]
    R.classify_elevated(polys)
    for p in polys:
        R.finalize(p)
    ground = [p for p in polys if not p["elev"]]
    bcount = Counter()
    for _, c, _ in bl:
        bcount.update(c)
    occ = {h: np.concatenate([s[h] for s, _, _ in bl]) for h in EYE_M}
    sidx = {h: SegIndex(occ[h]) for h in EYE_M}
    # 都市設備・植生: 目の高さに届き、幅のある物だけを、さえぎる物に入れる（classify_object。README.md）
    oidx = None
    obj_stats = {}
    if objs:
        gz = GroundZ(ground_points(loaded, bl, objs))
        for o in objs:
            classify_object(o, gz)
        oseg = {h: [] for h in EYE_M}
        ocat = {h: [] for h in EYE_M}
        for k, o in enumerate(objs):
            for h in EYE_M:
                oseg[h].extend(o["segs"][h])
                ocat[h].extend([k] * len(o["segs"][h]))
        oarr = {h: np.array(oseg[h], dtype=float).reshape(-1, 4) for h in EYE_M}
        oidx = {h: SegIndex(oarr[h], ids=np.array(ocat[h], dtype=int)) for h in EYE_M}
        for o in objs:
            k = "%s/%s" % (o["cat"], o["label"])
            row = obj_stats.setdefault(k, {"n": 0, "used": 0, "why": Counter()})
            row["n"] += 1
            row["used"] += o["use"] == "さえぎる物に入れる"
            row["why"][o["use"]] += 1
        # データのある範囲: 都市設備・植生が 1 つでもある 50m の升（frn・veg は区の一部にしかない）
        cover_cells = {(int(o["xy"][0] // COVER_CELL_M), int(o["xy"][1] // COVER_CELL_M)) for o in objs}
        obj_stats = {k: {"n": v["n"], "used": v["used"], "why": dict(v["why"])}
                     for k, v in sorted(obj_stats.items(), key=lambda kv: (kv[0].split("/")[0], -kv[1]["n"]))}
    print("loaded tran %d polys, bldg %s, wall segments %s, street objects %d (used %d) / %.0fs"
          % (len(polys), dict(bcount), {h: len(v) for h, v in occ.items()}, len(objs),
             sum(o.get("use") == "さえぎる物に入れる" for o in objs), time.time() - t_start), file=sys.stderr)

    xs = [p["bbox"][0] for p in polys] + [p["bbox"][2] for p in polys]
    ys = [p["bbox"][1] for p in polys] + [p["bbox"][3] for p in polys]
    bounds = (min(xs) - 5, min(ys) - 5, max(xs) + 5, max(ys) + 5)
    x0, y0, x1, y1 = bounds
    junc = R.rasterize(ground, bounds, RES, {R.JUNCTION})
    junc = ndi.binary_closing(junc, structure=np.ones((3, 3)), iterations=1)
    lbl, nl = ndi.label(junc, structure=np.ones((3, 3)))
    sizes = ndi.sum(np.ones_like(lbl), lbl, index=np.arange(1, nl + 1)) * RES * RES
    keep = {i + 1 for i, a in enumerate(sizes) if a >= MIN_JUNCTION_M2}
    cents = ndi.center_of_mass(np.ones_like(lbl), lbl, index=np.arange(1, nl + 1))
    sw = R.rasterize(ground, bounds, RES, R.WALK)
    dist, (ir, ic) = ndi.distance_transform_edt(lbl == 0, return_indices=True)
    dist = dist * RES

    def to_rc(x, y):
        return int(round((y1 - y) / RES - 0.5)), int(round((x - x0) / RES - 0.5))

    def to_xy(r, c):
        return (x0 + (c + 0.5) * RES, y1 - (r + 0.5) * RES)

    # ---- 区間の端 → 交差点
    roads = json.load(open(args.roads, encoding="utf-8"))
    links = {l["id"]: l for l in roads if not l["elevated"]}
    appr = defaultdict(list)
    ends_total = ends_unattached = 0
    for lid, l in links.items():
        cl = [R.PROJ.xy(la, lo) for lo, la in l["centerline"]]
        for at_start in (True, False):
            ends_total += 1
            (ex, ey), d = approach_dir(cl, at_start)
            r, c = to_rc(ex, ey)
            if not (0 <= r < lbl.shape[0] and 0 <= c < lbl.shape[1]) or dist[r, c] > END_MAX_M:
                ends_unattached += 1
                continue
            j = int(lbl[ir[r, c], ic[r, c]])
            if j not in keep:
                ends_unattached += 1
                continue
            appr[j].append({"linkId": lid, "end": "start" if at_start else "end", "pt": (ex, ey), "dir": d,
                            "distM": round(float(dist[r, c]), 1)})

    # ---- 角の歩道のたまり: 交差点から CORNER_SW_M 以内の歩道部の画素を、最も近い交差点と角の向きで分ける
    near_sw = sw & (dist <= CORNER_SW_M)
    rr, cc = np.nonzero(near_sw)
    owner = lbl[ir[rr, cc], ic[rr, cc]]
    sw_pix = defaultdict(list)
    for r, c, o in zip(rr.tolist(), cc.tolist(), owner.tolist()):
        if o in keep:
            sw_pix[o].append((r, c))

    out = []
    corner_stats = []
    sight_change = []   # (見通し, 建物だけの見通し, さえぎった物)
    corners_covered = 0
    for j in sorted(keep):
        cy_, cx_ = cents[j - 1]
        center = to_xy(cy_, cx_)
        A = sorted(appr.get(j, []), key=lambda a: (ang(a["dir"]), a["linkId"], a["end"]))
        # 同じ区間の両端が同じ交差点に付くこと（短い環状の道）もある。そのまま残す
        approaches = []
        for a in A:
            l = links[a["linkId"]]
            approaches.append({"linkId": a["linkId"], "end": a["end"], "bearingDeg": round((90 - ang(a["dir"])) % 360, 1),
                               "gapM": a["distM"], "roadwayWidthM": l["roadwayWidthM"],
                               "crossingLengthMEstimated": l["roadwayWidthM"]})
        corners = []
        pix = sw_pix.get(j, [])
        pix_ang = [ang((to_xy(r, c)[0] - center[0], to_xy(r, c)[1] - center[1])) for r, c in pix]
        n = len(A)
        for k in range(n if n >= 2 else 0):
            a, b = A[k], A[(k + 1) % n]
            th_a, th_b = ang(a["dir"]), ang(b["dir"])
            gap = (th_b - th_a) % 360.0
            if n == 2 and k == 1 and gap == 0:
                continue
            # 角の歩道の面積（中心から見て a と b の間の向きにある画素）
            area = sum(1 for t in pix_ang if 0 < (t - th_a) % 360.0 < gap) * RES * RES
            la, lb = links[a["linkId"]], links[b["linkId"]]
            # 角は a の外向きの左、b の外向きの右。区間の始点側なら外向き＝進行方向
            side_a = "left" if a["end"] == "start" else "right"
            side_b = "right" if b["end"] == "start" else "left"
            sa = next(s for s in la["sides"] if s["side"] == side_a)
            sb = next(s for s in lb["sides"] if s["side"] == side_b)
            corner = {"between": [a["linkId"], b["linkId"]], "angleDeg": round(gap, 1),
                      "sides": [{"linkId": a["linkId"], "side": side_a, "effectiveSidewalkWidthM": sa["effectiveSidewalkWidthM"]},
                                {"linkId": b["linkId"], "side": side_b, "effectiveSidewalkWidthM": sb["effectiveSidewalkWidthM"]}],
                      "sidewalkAreaM2": round(area, 1)}
            if not (CORNER_MIN_DEG <= gap <= CORNER_MAX_DEG):
                corner["sight"] = None
                corner["sightNote"] = "角でない（なす角 %.0f°）" % gap
            else:
                # 通り道: 歩道があれば中心線から（車道の半幅 + 歩道の幅の半分）だけ角の側にずらした線。
                # 歩道がない側（0.5m 未満）は、車道の端から EDGE_WALK_M 内側を歩くとみなす
                def offset(l, sd):
                    if sd["sidewalkWidthM"] >= 0.5:
                        return l["roadwayWidthM"] / 2 + sd["sidewalkWidthM"] / 2, "sidewalk"
                    return max(0.0, l["roadwayWidthM"] / 2 - EDGE_WALK_M), "roadway_edge"
                oa, path_a = offset(la, sa)
                ob, path_b = offset(lb, sb)
                da, db = a["dir"], b["dir"]
                na = (-da[1], da[0])      # a の外向きの左
                nb = (db[1], -db[0])      # b の外向きの右
                pa = (a["pt"][0] + na[0] * oa, a["pt"][1] + na[1] * oa)
                pb = (b["pt"][0] + nb[0] * ob, b["pt"][1] + nb[1] * ob)
                X = line_x(pa, da, pb, db)
                if X is None or math.hypot(X[0] - center[0], X[1] - center[1]) > 60:
                    corner["sight"] = None
                    corner["sightNote"] = "通り道の交点が求まらない"
                else:
                    res = {h: sight_all(X, da, db, sidx, oidx, h) for h in EYE_M}
                    dmin = min(v[0] for v in res.values())
                    lo, la_ = R.PROJ.ll(*X)[1], R.PROJ.ll(*X)[0]
                    corner["sight"] = {
                        "distanceM": dmin,
                        "paths": [path_a, path_b],
                        "byEyeHeightM": {"%.1f" % h: v[0] for h, v in res.items()},
                        "capped": all(v[1] for v in res.values()),
                        "conflictPoint": [round(lo, 6), round(la_, 6)],
                    }
                    # さえぎった物: 見通しが短い方の目の高さ（同じなら 1.0m）で、最初にさえぎった物
                    hmin = min(EYE_M, key=lambda h: (res[h][0], h))
                    oi, bp = res[hmin][2], res[hmin][3]
                    kind = None if oi is None else "building" if oi < 0 else objs[oi]["cat"]
                    corner["sight"]["blockedBy"] = kind
                    if oi is not None and oi >= 0:
                        corner["sight"]["blockerId"] = objs[oi]["gid"]
                        corner["sight"]["blockerLabel"] = objs[oi]["label"]
                    if bp is not None:
                        blat, blon = R.PROJ.ll(*bp)
                        corner["sight"]["blockPoint"] = [round(blon, 6), round(blat, 6)]
                    if oidx is not None:
                        bonly = min(sight(X, da, db, sidx, h)[0] for h in EYE_M)
                        corner["sight"]["buildingOnlyM"] = bonly
                    else:
                        bonly = dmin
                    corner_stats.append((dmin, path_a == path_b == "sidewalk"))
                    sight_change.append((dmin, bonly, kind if oi is None or oi < 0 else "%s/%s" % (kind, objs[oi]["label"])))
                    if objs and (int(X[0] // COVER_CELL_M), int(X[1] // COVER_CELL_M)) in cover_cells:
                        corners_covered += 1
            corners.append(corner)
        lat, lon = R.PROJ.ll(*center)
        out.append({"center": [round(lon, 6), round(lat, 6)], "areaM2": round(float(sizes[j - 1]), 1),
                    "approaches": approaches, "corners": corners, "_c": center})
    out.sort(key=lambda o: (-round(o["_c"][1] / 50), o["_c"][0]))
    for i, o in enumerate(out, start=1):
        o.pop("_c")
        o["id"] = "chiyoda-x%05d" % i
    out = [{"id": o["id"], **{k: v for k, v in o.items() if k != "id"}} for o in out]

    # ---- 統計
    hist_edges = [0, 5, 10, 15, 20, 30, SIGHT_MAX_M]
    sh = []
    for a, b in zip(hist_edges, hist_edges[1:] + [None]):
        sh.append({"from": a, "to": b, "corners": sum(1 for v, _ in corner_stats if v >= a and (b is None or v < b)),
                   "cornersBothSidewalk": sum(1 for v, both in corner_stats if both and v >= a and (b is None or v < b))})
    deg = Counter(len(o["approaches"]) for o in out)
    cs = sorted(v for v, _ in corner_stats)
    cs_sw = sorted(v for v, both in corner_stats if both)
    cs_edge = sorted(v for v, both in corner_stats if not both)

    def qd(v):
        return {"n": len(v), "min": v[0], "p10": v[len(v) // 10], "median": v[len(v) // 2],
                "p90": v[len(v) * 9 // 10], "max": v[-1]} if v else None
    stats = {
        "generatedBy": "web/tools/city/intersections/build_intersections.py",
        "dataset": R.DATASET + " tran（LOD2 の車道交差部・歩道部）・bldg（LOD2 の壁、なければ LOD1）"
                   + ("・frn・veg（目の高さに届く都市設備・植生。LOD3、なければ LOD1）" if objs else ""),
        "roads": os.path.basename(args.roads),
        "intersections": len(out),
        "junctionComponents": {"all": int(nl), "kept": len(keep), "minAreaM2": MIN_JUNCTION_M2},
        "approachesPerIntersection": dict(sorted(deg.items())),
        "linkEnds": {"total": ends_total, "attached": ends_total - ends_unattached, "unattached": ends_unattached,
                     "maxGapM": END_MAX_M},
        "corners": {"total": sum(len(o["corners"]) for o in out), "withSight": len(cs),
                    "noSightReasons": dict(Counter(c.get("sightNote", "").split("（")[0] for o in out for c in o["corners"] if c["sight"] is None))},
        "sightDistanceM": {"note": "角ごとの見通し距離（目の高さ 1.0m と 1.5m の小さい方）。%gm で打ち切り" % SIGHT_MAX_M,
                           "quantiles": {"min": cs[0], "p10": cs[len(cs) // 10], "median": cs[len(cs) // 2],
                                         "p90": cs[len(cs) * 9 // 10], "max": cs[-1]} if cs else None,
                           "bothSidewalk": qd(cs_sw), "atLeastOneRoadwayEdge": qd(cs_edge),
                           "hist": sh,
                           "eyeHeightDiffers": sum(1 for o in out for c in o["corners"] if c["sight"] and
                                                   len(set(c["sight"]["byEyeHeightM"].values())) > 1)},
        "streetObjects": None if not objs else {
            "note": "都市設備（frn）・植生（veg）のうち、目の高さ（地面から 1.0m・1.5m）に届き、そこで切った形の差し渡しが %.1fm 以上の物を、見通しをさえぎる物に入れた（LOD3 があれば LOD3、なければ LOD1）" % MIN_BLOCK_WIDTH_M,
            "files": [os.path.basename(p) for p in obj_paths],
            "byKind": obj_stats,
        },
        "sightChange": None if not objs else {
            "note": "建物だけの見通し（前の版）と比べた変化。都市設備・植生を足すと、見通しは同じか短くなる",
            "cornersInCoverage": corners_covered,
            "coverageNote": "都市設備・植生が 1 つでもある %gm の升（%d 升）の中に交点がある角の数。ほかの角には frn・veg のデータがない" % (COVER_CELL_M, len(cover_cells)),
            "shorter": sum(1 for d, b, _ in sight_change if d < b),
            "same": sum(1 for d, b, _ in sight_change if d == b),
            "shorterBy": dict(Counter(k.split("/")[0] for d, b, k in sight_change if d < b)),
            "shorterByLabel": dict(Counter(k for d, b, k in sight_change if d < b).most_common()),
            "shorterMeanM": round(float(np.mean([b - d for d, b, _ in sight_change if d < b])), 2) if any(d < b for d, b, _ in sight_change) else 0,
            "blockedBy": dict(Counter((k or "none").split("/")[0] for _, _, k in sight_change)),
        },
        "buildings": dict(bcount),
        "wallSegments": {"%.1f" % h: int(len(v)) for h, v in occ.items()},
        "seconds": round(time.time() - t_start, 1),
    }
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(o, ensure_ascii=False, separators=(",", ":")) for o in out) + "\n]\n")
    with open(args.stats, "w", encoding="utf-8") as f:
        txt = json.dumps(stats, ensure_ascii=False, indent=1)
        txt = re.sub(r"\[\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]", r"[\1, \2]", txt)
        f.write(txt + "\n")
    print("intersections %d / corners with sight %d / %.0fs" % (len(out), len(cs), time.time() - t_start), file=sys.stderr)
    print("wrote", args.out, "%.1fMB" % (os.path.getsize(args.out) / 1e6), file=sys.stderr)


if __name__ == "__main__":
    main()
