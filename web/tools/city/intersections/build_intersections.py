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
        el.clear()
    return {h: np.array(v, dtype=float).reshape(-1, 4) for h, v in segs.items()}, n


class SegIndex:
    def __init__(self, segs, cell=10.0):
        self.s = segs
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
    args = ap.parse_args()

    tran_paths, _ = R.fetch("tran", None, args.cache_dir, True)
    bldg_paths, _ = R.fetch("bldg", None, args.cache_dir, True)
    ctx = mp.get_context("fork")
    with ctx.Pool(args.workers) as pool:
        loaded = pool.map(R.load_tran, tran_paths)
        bl = pool.map(load_bldg, bldg_paths)
    polys = [p for ps, _ in loaded for p in ps]
    R.classify_elevated(polys)
    for p in polys:
        R.finalize(p)
    ground = [p for p in polys if not p["elev"]]
    bcount = Counter()
    for _, c in bl:
        bcount.update(c)
    occ = {h: np.concatenate([s[h] for s, _ in bl]) for h in EYE_M}
    sidx = {h: SegIndex(occ[h]) for h in EYE_M}
    print("loaded tran %d polys, bldg %s, wall segments %s / %.0fs"
          % (len(polys), dict(bcount), {h: len(v) for h, v in occ.items()}, time.time() - t_start), file=sys.stderr)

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
                    res = {h: sight(X, da, db, sidx, h) for h in EYE_M}
                    dmin = min(v[0] for v in res.values())
                    lo, la_ = R.PROJ.ll(*X)[1], R.PROJ.ll(*X)[0]
                    corner["sight"] = {
                        "distanceM": dmin,
                        "paths": [path_a, path_b],
                        "byEyeHeightM": {"%.1f" % h: v[0] for h, v in res.items()},
                        "capped": all(v[1] for v in res.values()),
                        "conflictPoint": [round(lo, 6), round(la_, 6)],
                    }
                    corner_stats.append((dmin, path_a == path_b == "sidewalk"))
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
        "dataset": R.DATASET + " tran（LOD2 の車道交差部・歩道部）・bldg（LOD2 の壁、なければ LOD1）",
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
