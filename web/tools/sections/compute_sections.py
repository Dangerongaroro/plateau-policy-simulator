#!/usr/bin/env python3
"""PLATEAU の道路モデル（CityGML tran）から、道路区間の片側の横断面（RoadSection v2）を計算する。

Python 3.9 以上の標準ライブラリだけで動く。使い方は README.md。

  python3 -I compute_sections.py --config sections.config.json \
      --out ../../data/sections/marunouchi.json \
      --stats ../../data/sections/marunouchi.stats.json \
      [--gml-dir DIR] [--cache-dir DIR] [--no-download]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import statistics
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field

NS = {
    "gml": "http://www.opengis.net/gml",
    "tran": "http://www.opengis.net/citygml/transportation/2.0",
    "uro": "https://www.geospatial.jp/iur/uro/3.2",
}
G = "{%s}" % NS["gml"]
T = "{%s}" % NS["tran"]
U = "{%s}" % NS["uro"]

# 区画の種類（TrafficArea は T + function、AuxiliaryTrafficArea は A + function）
SIDEWALK = "T2000"      # 歩道部
ROADWAY = "T1000"       # 車道部
JUNCTION = "T1020"      # 車道交差部
ISLAND = "A3000"        # 島（中央分離帯・交通島）
KIND_LABEL = {SIDEWALK: "歩道部", ROADWAY: "車道部", JUNCTION: "車道交差部", ISLAND: "島"}
# 断面で重なったときの優先順位（大きいほど優先）
PRIORITY = {JUNCTION: 5, ISLAND: 4, SIDEWALK: 3, ROADWAY: 2}

GAP_M = 0.5          # これ未満の隙間は連続とみなす
HALF_CUT_M = 60.0    # 断面線の半分の長さ
MARCH_STEP_M = 5.0   # 交差点探しの刻み
MARCH_MAX_M = 400.0
LANE_W_MIN, LANE_W_MAX = 3.0, 3.25
MIN_SIDEWALK_M = 1.0   # これより細い歩道部・車道部があれば断面を捨てる（隅切り・メッシュ端の切れ端）
MIN_ROADWAY_M = 2.5
END_TRIM_M = 3.0       # 直線部の端（1m 単位で探した最後の正常断面）から外す長さ

# GRS80
A_ = 6378137.0
F_ = 1 / 298.257222101
E2 = F_ * (2 - F_)


# ---------------------------------------------------------------- 座標
class LocalProj:
    """原点まわりの局所平面（m）。原点での子午線曲率半径・卯酉線曲率半径を使う（範囲 2km で誤差 1cm 未満）。"""

    def __init__(self, lat0: float, lon0: float):
        self.lat0, self.lon0 = lat0, lon0
        p = math.radians(lat0)
        w = math.sqrt(1 - E2 * math.sin(p) ** 2)
        self.M = A_ * (1 - E2) / w ** 3
        self.N = A_ / w
        self.kx = math.radians(1) * self.N * math.cos(p)
        self.ky = math.radians(1) * self.M

    def xy(self, lat: float, lon: float):
        return ((lon - self.lon0) * self.kx, (lat - self.lat0) * self.ky)

    def ll(self, x: float, y: float):
        return (self.lat0 + y / self.ky, self.lon0 + x / self.kx)


# ---------------------------------------------------------------- データ
@dataclass
class Poly:
    kind: str
    road_name: str
    gid: str
    ext: list
    holes: list
    bbox: tuple


@dataclass
class Model:
    polys: list = field(default_factory=list)
    excluded: dict = field(default_factory=dict)  # 理由 -> 件数


def is_elevated(name: str, road_fn: str, sec_types: list) -> str | None:
    if "首都高速" in name:
        return "名称に首都高速"
    if road_fn == "5":
        return "Road function 5 都市高速道路"
    if any(s in ("2", "7") for s in sec_types):
        return "sectionType 2 高架橋 / 7 橋・高架"
    return None


def load_model(paths: list, lod: int, proj: LocalProj) -> Model:
    m = Model()
    ms_tag = T + "lod%dMultiSurface" % lod
    for path in paths:
        for _, el in ET.iterparse(path, events=("end",)):
            if el.tag != T + "Road":
                continue
            name = el.findtext(G + "name") or ""
            road_fn = el.findtext(T + "function") or ""
            sec = [s.text for s in el.iter(U + "sectionType") if s.text]
            why = is_elevated(name, road_fn, sec)
            for tag, k in ((T + "TrafficArea", "T"), (T + "AuxiliaryTrafficArea", "A")):
                for ta in el.iter(tag):
                    kind = k + (ta.findtext(T + "function") or "")
                    ms = ta.find(ms_tag)
                    if ms is None:
                        continue
                    for pg in ms.iter(G + "Polygon"):
                        if why:
                            m.excluded[why] = m.excluded.get(why, 0) + 1
                            continue
                        rings = []
                        for part in ("exterior", "interior"):
                            for b in pg.findall(G + part):
                                pl = b.find(".//" + G + "posList")
                                v = list(map(float, pl.text.split()))
                                rings.append((part, [proj.xy(v[i], v[i + 1]) for i in range(0, len(v), 3)]))
                        ext = [r for p, r in rings if p == "exterior"]
                        if not ext:
                            continue
                        e = ext[0]
                        xs = [p[0] for p in e]
                        ys = [p[1] for p in e]
                        m.polys.append(Poly(kind, name, ta.get(G + "id") or "", e,
                                            [r for p, r in rings if p == "interior"],
                                            (min(xs), min(ys), max(xs), max(ys))))
            el.clear()
    return m


# ---------------------------------------------------------------- 幾何
def in_ring(p, r) -> bool:
    c = False
    x, y = p
    n = len(r)
    for i in range(n - 1):
        x1, y1 = r[i]
        x2, y2 = r[i + 1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


def in_poly(p, pg: Poly) -> bool:
    return in_ring(p, pg.ext) and not any(in_ring(p, h) for h in pg.holes)


def line_intervals(A, B, pg: Poly):
    """線分 AB のうちポリゴン内にある区間を、AB 上のパラメータ t（0..1）で返す。"""
    dx, dy = B[0] - A[0], B[1] - A[1]
    ts = [0.0, 1.0]
    for r in [pg.ext] + pg.holes:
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
        if b - a > 1e-7:
            mid = (A[0] + dx * (a + b) / 2, A[1] + dy * (a + b) / 2)
            if in_poly(mid, pg):
                out.append((a, b))
    return out


def cut(center, perp, polys, half=HALF_CUT_M):
    """center を通り perp 方向の断面。[(u0, u1, kind)]（u は center からの距離 m、perp 向きが正）を重なり解消して返す。"""
    A = (center[0] - perp[0] * half, center[1] - perp[1] * half)
    B = (center[0] + perp[0] * half, center[1] + perp[1] * half)
    bx0, bx1 = min(A[0], B[0]), max(A[0], B[0])
    by0, by1 = min(A[1], B[1]), max(A[1], B[1])
    raw = []
    for pg in polys:
        x0, y0, x1, y1 = pg.bbox
        if x1 < bx0 or x0 > bx1 or y1 < by0 or y0 > by1:
            continue
        for a, b in line_intervals(A, B, pg):
            raw.append((a * 2 * half - half, b * 2 * half - half, pg.kind))
    # 重なり解消（素区間ごとに優先度の高い種類を採る）
    bps = sorted({v for a, b, _ in raw for v in (a, b)})
    segs = []
    for a, b in zip(bps, bps[1:]):
        if b - a < 1e-6:
            continue
        mid = (a + b) / 2
        ks = [k for s, e, k in raw if s <= mid <= e]
        if not ks:
            continue
        k = max(ks, key=lambda k: PRIORITY.get(k, 1))
        if segs and segs[-1][2] == k and a - segs[-1][1] < GAP_M:
            segs[-1] = (segs[-1][0], b, k)
        else:
            segs.append((a, b, k))
    return segs


def band_at(segs, max_shift=8.0):
    """u=0 付近の車道部から、隙間 GAP_M 未満で連続する範囲を返す。"""
    idx = None
    best = None
    for i, (a, b, k) in enumerate(segs):
        if k != ROADWAY:
            continue
        d = 0.0 if a <= 0 <= b else min(abs(a), abs(b))
        if d <= max_shift and (best is None or d < best):
            best, idx = d, i
    if idx is None:
        return None, None
    lo = hi = idx
    while lo > 0 and segs[lo][0] - segs[lo - 1][1] < GAP_M:
        lo -= 1
    while hi < len(segs) - 1 and segs[hi + 1][0] - segs[hi][1] < GAP_M:
        hi += 1
    return segs[lo:hi + 1], segs[idx]


@dataclass
class CutResult:
    ok: bool
    reason: str = ""
    pattern: str = ""
    sidewalk: float = 0.0
    roadway_side: float = 0.0
    roadway_carriage: float = 0.0  # 片側の横断面が属する車道（分離帯まで、または全幅）
    island: float = 0.0
    total: float = 0.0
    edge_u: float = 0.0            # 建物側の端の u
    lane_center_u: float = 0.0     # 片側の車道の中心の u
    rule: str = ""                 # "island" | "half"


def analyze(segs, side_sign: int, allow_open_far: bool) -> CutResult:
    band, _ = band_at(segs)
    if band is None:
        return CutResult(False, "u=0 付近に車道部がない")
    if any(k == JUNCTION for _, _, k in band):
        return CutResult(False, "車道交差部を含む")
    odd = [k for _, _, k in band if k not in (SIDEWALK, ROADWAY, ISLAND)]
    if odd:
        return CutResult(False, "想定外の区分 %s" % odd)
    # 建物側の端から内側へ並べる
    seq = sorted(band, key=lambda s: -side_sign * (s[0] + s[1]) / 2)
    pat = " ".join({SIDEWALK: "S", ROADWAY: "R", ISLAND: "I"}[k] for _, _, k in seq)
    w = [b - a for a, b, _ in seq]
    total = band[-1][1] - band[0][0]
    edge_u = band[-1][1] if side_sign > 0 else band[0][0]
    inward = -side_sign

    def lane_center(offset_from_edge):
        return edge_u + inward * offset_from_edge

    if any(k == SIDEWALK and b - a < MIN_SIDEWALK_M for a, b, k in seq) or \
            any(k == ROADWAY and b - a < MIN_ROADWAY_M for a, b, k in seq):
        return CutResult(False, "細すぎる区画がある（%s）" % " ".join("%.1f" % x for x in w), pat)
    if pat == "S R S":
        rs = w[1] / 2
        return CutResult(True, "", pat, w[0], rs, w[1], 0.0, total, edge_u,
                         lane_center(w[0] + rs / 2), "half")
    if pat == "S R I R S":
        return CutResult(True, "", pat, w[0], w[1], w[1], w[2], total, edge_u,
                         lane_center(w[0] + w[1] / 2), "island")
    if pat == "S R" and allow_open_far:
        rs = w[1] / 2
        return CutResult(True, "", pat, w[0], rs, w[1], 0.0, total, edge_u,
                         lane_center(w[0] + rs / 2), "half")
    return CutResult(False, "並びが想定外（%s）" % pat, pat)


def find_axis(center, polys):
    """中心点を含む車道部の幅が最小になる向き＝道路に垂直な向き。道路の進行方向（単位ベクトル）を返す。"""
    def width(deg):
        r = math.radians(deg)
        perp = (math.cos(r), math.sin(r))
        segs = cut(center, perp, polys, half=40.0)
        for a, b, k in segs:
            if k == ROADWAY and a <= 0 <= b:
                return b - a
        return float("inf")

    best = min((width(d), d) for d in range(0, 180, 2))
    lo = best[1] - 2
    best = min((width(lo + i * 0.1), lo + i * 0.1) for i in range(41))
    r = math.radians(best[1])
    perp = (math.cos(r), math.sin(r))
    axis = (-perp[1], perp[0])
    return axis, perp, best[0]


SIDE_VEC = {"east": (1, 0), "west": (-1, 0), "north": (0, 1), "south": (0, -1)}


def bearing_deg(v):
    return (math.degrees(math.atan2(v[0], v[1])) + 360) % 360


def summary(vals):
    if not vals:
        return None
    return {"min": round(min(vals), 2), "median": round(statistics.median(vals), 2),
            "max": round(max(vals), 2), "n": len(vals)}


# ---------------------------------------------------------------- 1 区間
def compute_section(cfg, conf, models, proj):
    m2 = models[2]
    lat, lon = cfg["anchor"]
    c0 = proj.xy(lat, lon)
    axis, perp, w0 = find_axis(c0, m2.polys)
    sv = SIDE_VEC[cfg["side"]]
    side_sign = 1 if perp[0] * sv[0] + perp[1] * sv[1] > 0 else -1
    allow_open = bool(cfg.get("allowOpenFarSide"))

    def at(s, polys):
        c = (c0[0] + axis[0] * s, c0[1] + axis[1] * s)
        return c, analyze(cut(c, perp, polys), side_sign, allow_open)

    # 交差点（または並びの変化）まで両方向に進む
    ends = {}
    stop_reason = {}
    for d in (1, -1):
        s = 0.0
        last = 0.0
        while abs(s) <= MARCH_MAX_M:
            _, r = at(s, m2.polys)
            if not r.ok:
                # 最後の正常断面と異常断面の間を 1m 刻みで詰める
                for k in range(1, int(MARCH_STEP_M)):
                    s2 = last + d * k
                    if not at(s2, m2.polys)[1].ok:
                        s = s2
                        break
                    last = s2
                stop_reason[d] = "%+.0fm で %s" % (s, at(s, m2.polys)[1].reason)
                break
            last = s
            s += d * MARCH_STEP_M
        ends[d] = last
    run_lo, run_hi = ends[-1] + END_TRIM_M, ends[1] - END_TRIM_M
    run_len = run_hi - run_lo
    step = conf["stepM"]
    L = min(conf["maxLengthM"], math.floor(run_len / step) * step)
    if L < conf["minLengthM"]:
        raise RuntimeError("%s: 交差点を含まない直線部が %.0fm しかない（%s / %s）"
                           % (cfg["id"], run_len, stop_reason.get(-1), stop_reason.get(1)))
    # 窓は基準点を中心に置き、直線部の中に収める
    start = min(max(-L / 2, run_lo), run_hi - L)
    stations = [start + i * step for i in range(int(round(L / step)) + 1)]

    cuts2 = [(s,) + at(s, m2.polys) for s in stations]
    # 分離帯の有無は多数派にそろえる（少数派の断面は捨てる）
    ok_rules = [r.rule for _, _, r in cuts2 if r.ok]
    major = max(set(ok_rules), key=ok_rules.count) if ok_rules else ""
    for _, _, r in cuts2:
        if r.ok and r.rule != major:
            r.ok, r.reason = False, "分離帯の有無が他の断面と違う（%s）" % r.pattern
    good = [(s, c, r) for s, c, r in cuts2 if r.ok]
    if len(good) < len(stations) * 0.6:
        raise RuntimeError("%s: 有効な断面が少ない（%d/%d）" % (cfg["id"], len(good), len(stations)))
    rules = {major}
    sw = [r.sidewalk for _, _, r in good]
    rs = [r.roadway_side for _, _, r in good]
    rc = [r.roadway_carriage for _, _, r in good]
    isl = [r.island for _, _, r in good if r.island > 0]
    tot = [r.total for _, _, r in good]

    # LOD3 で同じ断面を引いて照合
    lod3 = None
    if 3 in models:
        g3 = [r for s in stations for r in [at(s, models[3].polys)[1]] if r.ok and r.rule == major]
        lod3 = {"validCuts": len(g3), "sidewalkM": summary([r.sidewalk for r in g3]),
                "roadwaySideM": summary([r.roadway_side for r in g3]),
                "totalM": summary([r.total for r in g3])}

    # 片側の車道の中心線。建物側（y=0）が進行方向の左になる向きに並べる
    med_lc = statistics.median(r.lane_center_u for _, _, r in good)
    lc_by_s = {s: r.lane_center_u for s, _, r in good}
    bdir = (perp[0] * side_sign, perp[1] * side_sign)
    tdir = (bdir[1], -bdir[0])
    fwd = 1 if axis[0] * tdir[0] + axis[1] * tdir[1] > 0 else -1
    pts = []
    for s in sorted(stations, key=lambda s: fwd * s):
        u = lc_by_s.get(s, med_lc)
        x = c0[0] + axis[0] * s + perp[0] * u
        y = c0[1] + axis[1] * s + perp[1] * u
        la, lo = proj.ll(x, y)
        pts.append([round(lo, 7), round(la, 7)])

    sw_m = round(statistics.median(sw), 2)
    rs_m = round(statistics.median(rs), 2)
    rc_m = round(statistics.median(rc), 2)
    lanes = max(1, min(4, math.floor(rs_m / LANE_W_MAX)))
    travel_brg = bearing_deg((axis[0] * fwd, axis[1] * fwd))
    road_names = sorted({pg.road_name or "（名称なし）" for pg in m2.polys
                         if pg.kind == ROADWAY and in_poly(c0, pg)})

    if major == "island":
        rule_txt = ("車道は島（中央分離帯）までの片側 %.2fm（%.2f〜%.2f）。島 %.2fm（%.2f〜%.2f）は zones に含めない。"
                    % (rs_m, min(rs), max(rs), statistics.median(isl), min(isl), max(isl)))
    else:
        rule_txt = ("中央線の位置がデータにないため、車道全幅 %.2fm（%.2f〜%.2f）の半分 %.2fm を片側の車道とした。"
                    % (rc_m, min(rc), max(rc), rs_m))
    n_drop = len(stations) - len(good)
    source = (
        "3D 都市モデル（Project PLATEAU）千代田区（2025 年度）CityGML tran（メッシュ %s）を加工して作成。"
        "LOD2 の TrafficArea（歩道部 2000・車道部 1000）と AuxiliaryTrafficArea（島 3000）に、道路の主軸に垂直な断面を "
        "%dm おきに %d 本引き（有効 %d 本%s）、各幅の中央値を採った。首都高（名称・都市高速・高架橋）の面は除外。"
        "区間は交差点（車道交差部・交差する車道・歩道の途切れ）を含まない直線部 %.0fm の中に置いた。"
        "データ上の道路名: %s。横断面は%sの歩道から。"
        "歩道 %.2fm（%.2f〜%.2f）。%s断面全幅 %.2f〜%.2fm。"
        "%s"
        "車線数は片側の車道幅 ÷ 3.0〜3.25m（%.1f〜%.1f 本）から推定し、3.25m で割った整数部 %d とした（データに車線の区分はない）。"
        "centerline は%s歩道に接する片側の車道の中心線で、進行方位 %.0f°（建物側が進行方向の左）。"
        "規制速度は未確認・仮（40km/h）。標識・標示は未確認（空）。"
        % (
            "・".join(conf["meshes"]), step, len(stations), len(good),
            ("・分離帯の有無が違う %d 本を除外" % n_drop if n_drop else ""), run_len, "・".join(road_names),
            cfg["sideLabel"], sw_m, min(sw), max(sw), rule_txt, min(tot), max(tot),
            ("LOD3 で同じ断面を引くと歩道 %.2fm・片側の車道 %.2fm（有効 %d 本）。"
             % (lod3["sidewalkM"]["median"], lod3["roadwaySideM"]["median"], lod3["validCuts"])
             if lod3 and lod3["validCuts"] else ""),
            rs_m / LANE_W_MAX, rs_m / LANE_W_MIN, lanes, cfg["sideLabel"], travel_brg,
        )
    )
    section = {
        "id": cfg["id"],
        "name": cfg["name"],
        "lengthM": L,
        "zones": [{"zone": "sidewalk", "widthM": sw_m}, {"zone": "roadway", "widthM": rs_m}],
        "lanes": lanes,
        "signs": [],
        "speedLimitKmh": 40,
        "centerline": pts,
        "source": source,
    }
    stats = {
        "id": cfg["id"],
        "anchor": cfg["anchor"],
        "roadNames": road_names,
        "roadBearingDeg": round(bearing_deg(axis) % 180, 1),
        "travelBearingDeg": round(travel_brg, 1),
        "side": cfg["side"],
        "straightRunM": round(run_len, 1),
        "runStops": {"backward": stop_reason.get(-1), "forward": stop_reason.get(1)},
        "lengthM": L,
        "cuts": len(stations),
        "validCuts": len(good),
        "invalidCuts": [{"s": round(s, 1), "reason": r.reason} for s, _, r in cuts2 if not r.ok],
        "patterns": sorted({r.pattern for _, _, r in good}),
        "roadwayRule": sorted(rules),
        "lod2": {
            "sidewalkM": summary(sw), "roadwaySideM": summary(rs), "roadwayCarriageM": summary(rc),
            "islandM": summary(isl), "totalM": summary(tot),
        },
        "lod3": lod3,
        "lanesRange": [round(rs_m / LANE_W_MAX, 2), round(rs_m / LANE_W_MIN, 2)],
    }
    return section, stats


# ---------------------------------------------------------------- 入出力
def gml_path(mesh, gml_dir, cache_dir, base_url, download):
    names = ["%s_tran_6697_op.gml" % mesh, "%s_tran.gml" % mesh]
    for d in list(gml_dir) + [cache_dir]:
        for n in names:
            p = os.path.join(d, n)
            if os.path.exists(p):
                return p
    if not download:
        raise FileNotFoundError("メッシュ %s の GML がない（--gml-dir を指定するか --no-download を外す）" % mesh)
    os.makedirs(cache_dir, exist_ok=True)
    url = base_url + names[0]
    dst = os.path.join(cache_dir, names[0])
    print("download", url, file=sys.stderr)
    req = urllib.request.Request(url, headers={"User-Agent": "plateau-policy-simulator/sections"})
    with urllib.request.urlopen(req, timeout=300) as r, open(dst + ".part", "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    os.replace(dst + ".part", dst)
    return dst


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default=os.path.join(here, "sections.config.json"))
    ap.add_argument("--out", default=os.path.join(here, "..", "..", "data", "sections", "marunouchi.json"))
    ap.add_argument("--stats", default=os.path.join(here, "..", "..", "data", "sections", "marunouchi.stats.json"))
    ap.add_argument("--gml-dir", action="append", default=[], help="GML を置いたディレクトリ（あれば優先・複数可）")
    ap.add_argument("--cache-dir", default=os.path.join(tempfile.gettempdir(), "plateau-sections-cache"))
    ap.add_argument("--no-download", action="store_true")
    ap.add_argument("--no-lod3", action="store_true", help="LOD3 での照合を省く")
    args = ap.parse_args()

    with open(args.config, encoding="utf-8") as f:
        conf = json.load(f)
    paths = [gml_path(m, args.gml_dir, args.cache_dir, conf["baseUrl"], not args.no_download)
             for m in conf["meshes"]]
    proj = LocalProj(35.684, 139.765)
    models = {2: load_model(paths, 2, proj)}
    if not args.no_lod3:
        models[3] = load_model(paths, 3, proj)
    print("LOD2 polygons:", len(models[2].polys), "excluded:", models[2].excluded, file=sys.stderr)

    sections, stats = [], []
    for cfg in conf["sections"]:
        s, st = compute_section(cfg, conf, models, proj)
        sections.append(s)
        stats.append(st)
        z = s["zones"]
        print("%-22s L=%3dm 歩道 %.2f / 車道(片側) %.2f / 車線 %d / 有効断面 %d/%d / %s"
              % (s["id"], s["lengthM"], z[0]["widthM"], z[1]["widthM"], s["lanes"],
                 st["validCuts"], st["cuts"], st["patterns"]), file=sys.stderr)

    meta = {"generatedBy": "web/tools/sections/compute_sections.py", "dataset": conf["dataset"],
            "meshes": conf["meshes"], "lods": sorted(models), "excludedPolygonsLod2": models[2].excluded,
            "sections": stats}
    for p, obj in ((args.out, sections), (args.stats, meta)):
        os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            txt = json.dumps(obj, ensure_ascii=False, indent=2)
            # [経度, 緯度] の組は 1 行にまとめる
            txt = re.sub(r"\[\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]", r"[\1, \2]", txt)
            f.write(txt + "\n")
    print("wrote", args.out, args.stats, file=sys.stderr)


if __name__ == "__main__":
    main()
