"""段階 2：切絵図の区画の色ごとに、今の建物・道・防火の指定を集め、数値の正を作る。

入力：web-edo/public/data/{buildings.json, zoning.json, terrain.bin, terrain.json}
      plateau-raw/bunkyo/derived/{landuse.npy, footprints.json, roadwidth.npz}
      docs/edo/classify-check/{points,labels,holdout,holdout_labels,strata,strata_labels}.json
      web-edo/src/config/course.json（立ち寄り点の位置）
出力：web-edo/public/data/numbers.json（画面が読む）・narrow_roads.png（幅4m未満の道の中心線）
      docs/edo/numbers.md（数値の正）・docs/edo/classify-check.md（当たり具合）

区域の呼び名：切絵図の色で呼ぶ（白・灰色・赤の区画の跡）。凡例では白＝武家地・灰＝町屋・赤＝寺社だが、
灰色の区画には「御中間」「家来屋鋪」と書かれたものもある（監査 1 の中-1）ので、色＝町屋とは断定しない。

ずれの強さ：切絵図の種類の格子を、東西南北に 20m・40m ずらして（計 8 通り＋ずらさない）集め直す。
9 通りすべてで大小の向きが同じ指標だけを「違いがある」とする。比べる組は「灰色と白」「赤と白」。

使い方：python3 Tools/edo/build_numbers.py
"""

import json
import math
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, DERIVED, DOCS_OUT, OUT_DIR, ROOT, local_m, write_json  # noqa: E402
import edo_stats as S  # noqa: E402

DOCS = os.path.join(ROOT, "docs", "edo")
SHIFTS_M = [(0, 0)] + [(dx, dy) for d in (20, 40) for dx, dy in ((d, 0), (-d, 0), (0, d), (0, -d))]
BORDER_M = 20
KEYS = {S.BUKE: "buke", S.MACHI: "machi", S.JISHA: "jisha"}
ZONE_NAMES = {
    S.BUKE: ("白の区画の跡", "凡例では武家地"),
    S.MACHI: ("灰色の区画の跡", "凡例では町屋。町屋でない区画もあり得る（未確認）"),
    S.JISHA: ("赤の区画の跡", "凡例では寺社"),
}
# 灰色の区画のうち、図の字が「…家来屋鋪」「御中間」「同」の 3 つの大きな塊（監査 1 の中-1）。
# 感度を見るために外す。点は塊の中の 1 点（緯度, 経度）。監査の recompute.py の画素 (1150,1100)・(1330,1080)・(1450,1050) と同じ所
GRAY_BLOCKS = [
    ("…家来屋鋪", 35.704415, 139.764346),
    ("御中間", 35.704589, 139.766278),
    ("同", 35.704851, 139.767565),
]

# 画面と資料の指標（キー, 名前, 単位, 求め方, 大きい側の言い方）
METRICS = [
    ("meanHeightM", "建物の平均の高さ", "m", "建物の計測した高さの平均", "高い"),
    ("medianStoreys", "建物の階数（中央値）", "階", "地上の階数の中央値", "多い"),
    ("coverage", "建物が建っている面積の割合", "%", "区域の面積に対する、建物の屋根の外形の面積の割合（地図を細かいます目に分け、ます目の中心が建物の中にあるかで数えた）", "大きい"),
    ("notFireproofShare", "「耐火」でない建物の割合（準耐火造を含む）", "%", "耐火の種類が「準耐火造」「その他」の棟数の割合（「不明」は除く）", "大きい"),
    ("otherStructShare", "耐火・準耐火造のどちらでもない建物の割合", "%", "耐火の種類が「その他」の棟数の割合（「不明」は除く）", "大きい"),
    ("narrowRoadShare", "幅4m未満の道の割合", "%", "道の中心線の延長のうち、幅4m未満の割合（道は近い区域に割り当てる）", "大きい"),
    ("residentialShare", "住宅の割合", "%", "用途が住宅・共同住宅・併用住宅の棟数の割合（「不明」は除く）", "大きい"),
    ("fireDistrictShare", "防火地域の割合", "%", "区域の面積のうち、都市計画の防火地域の割合（残りは準防火地域など）", "大きい"),
    ("meanElevationM", "地面の高さ（標高の平均）", "m", "PLATEAU の地形の標高の平均", "高い"),
]
PCT = {"coverage", "notFireproofShare", "otherStructShare", "narrowRoadShare", "residentialShare", "fireDistrictShare"}
CLASSES = [S.NAMES[k] for k in (S.BUKE, S.JISHA, S.MACHI, S.ROAD, S.WATER, S.GREEN, S.OTHER)]


def load():
    cls = np.load(os.path.join(DERIVED, "landuse.npy"))
    with open(os.path.join(OUT_DIR, "buildings.json"), encoding="utf-8") as f:
        blds = json.load(f)["buildings"]
    with open(os.path.join(DERIVED, "footprints.json"), encoding="utf-8") as f:
        fps = json.load(f)
    rw = np.load(os.path.join(DERIVED, "roadwidth.npz"))
    with open(os.path.join(OUT_DIR, "zoning.json"), encoding="utf-8") as f:
        zoning = json.load(f)["features"]
    with open(os.path.join(OUT_DIR, "terrain.json"), encoding="utf-8") as f:
        tj = json.load(f)
    terr = np.fromfile(os.path.join(OUT_DIR, "terrain.bin"), dtype="<i2").reshape(tj["height"], tj["width"]) / 100.0
    return cls, blds, fps, rw, zoning, tj, terr


class Grid:
    """landuse の格子（経緯度で等間隔）と緯度経度の換算。"""

    def __init__(self, shape, bb=COURSE_BBOX):
        self.h, self.w = shape
        self.bb = bb
        wm, _ = local_m(bb["south"], bb["east"], bb["south"], bb["west"])
        _, hm = local_m(bb["north"], bb["west"], bb["south"], bb["west"])
        self.mx = self.w / wm      # 東西 1m あたりの画素
        self.my = self.h / hm
        self.px_area = (wm / self.w) * (hm / self.h)

    def px(self, lat, lon):
        b = self.bb
        return ((np.asarray(lon) - b["west"]) / (b["east"] - b["west"]) * self.w,
                (b["north"] - np.asarray(lat)) / (b["north"] - b["south"]) * self.h)

    def latlon(self):
        b = self.bb
        lons = b["west"] + (np.arange(self.w) + 0.5) / self.w * (b["east"] - b["west"])
        lats = b["north"] - (np.arange(self.h) + 0.5) / self.h * (b["north"] - b["south"])
        return np.meshgrid(lons, lats)


def raster(grid, rings_list):
    """[(外周, [穴]), ...]（緯度経度）を、画素の中心で判定して塗る。"""
    m = np.zeros((grid.h, grid.w), bool)
    for ext, holes in rings_list:
        def conv(r):
            xs, ys = grid.px([p[0] for p in r], [p[1] for p in r])
            return list(zip(xs.tolist(), ys.tolist()))
        m |= S.raster_polygons(m.shape, [conv(ext)], [conv(h) for h in holes])
    return m


def raster_fast(grid, rings):
    """穴のない多角形をまとめて塗る（建物の足元。数が多いので 1 枚の格子に直接塗る）。"""
    from skimage.draw import polygon as skpoly
    m = np.zeros((grid.h, grid.w), bool)
    for r in rings:
        xs, ys = grid.px([p[0] for p in r], [p[1] for p in r])
        rr, cc = skpoly(np.asarray(ys) - 0.5, np.asarray(xs) - 0.5, m.shape)
        m[rr, cc] = True
    return m


def road_on_grid(grid, rw):
    """道の中心線の画素（0.5m）を、landuse の格子の位置に写す。切れ端（spur）の印も返す。"""
    width = rw["width"]
    pxm = float(rw["pxm"])
    spur = S.spur_mask(width, pxm)
    ys, xs = np.nonzero(width > 0)
    b = COURSE_BBOX
    ky = math.pi / 180 * 6378137.0
    kx = ky * math.cos(math.radians(b["north"]))
    lon = b["west"] + (xs + 0.5) * pxm / kx
    lat = b["north"] - (ys + 0.5) * pxm / ky
    gx, gy = grid.px(lat, lon)
    return gx, gy, width[ys, xs], spur[ys, xs], lat, lon


def compute(cls, grid, blds, bpx, bpy, foot, roads, fire, elev, keep_bld=None):
    zone_b = S.lookup(cls, bpx, bpy)
    if keep_bld is not None:
        zone_b = np.where(keep_bld, zone_b, S.OTHER)
    bs = S.building_stats(blds, zone_b)
    cov = S.area_stats(cls, foot)
    firesh = S.area_stats(cls, fire)
    land = S.nearest_land(cls)
    gx, gy, wv, spur, _, _ = roads
    zr = S.lookup(land, gx, gy)
    out = {}
    for k in S.ZONES:
        z = cls == k
        m = zr == k
        ns = m & ~spur
        out[k] = dict(bs[k])
        out[k]["coverage"] = cov[k]
        out[k]["fireDistrictShare"] = firesh[k]
        out[k]["narrowRoadShare"] = S.share(int((m & (wv < 4)).sum()), int(m.sum()))
        out[k]["narrowRoadShareNoSpur"] = S.share(int((ns & (wv < 4)).sum()), int(ns.sum()))
        out[k]["meanElevationM"] = float(elev[z].mean()) if z.any() else None
        out[k]["areaM2"] = float(z.sum() * grid.px_area)
        out[k]["roadCenterM"] = float(m.sum() * 0.5)
    out["onRoad"] = int((zone_b == S.ROAD).sum())
    out["otherZone"] = int(np.isin(zone_b, (S.OTHER, S.WATER, S.GREEN)).sum())
    return out


def r(v, key):
    if v is None:
        return None
    return round(v * 100, 1) if key in PCT else round(v, 1)


def gray_block_mask(cls, grid):
    lab, _ = ndimage.label(cls == S.MACHI)
    ids = set()
    for _, la, lo in GRAY_BLOCKS:
        x, y = grid.px(la, lo)
        ids.add(int(lab[int(y), int(x)]))
    ids.discard(0)
    return np.isin(lab, list(ids)), len(ids)


def direction_summary(results, key, a, b):
    """9 通りの向き。a が大きい（+1）・b が大きい（-1）・変わる（0）"""
    dirs = {S.direction(res[a][key], res[b][key]) for res in results}
    stable = len(dirs) == 1 and 0 not in dirs
    return stable, (dirs.pop() if stable else 0)


def load_labels(stem):
    p, lab = os.path.join(DOCS, "classify-check", f"{stem}.json"), os.path.join(DOCS, "classify-check", f"{stem}_labels.json" if stem != "points" else "labels.json")
    if not (os.path.exists(p) and os.path.exists(lab)):
        return None, None
    with open(p, encoding="utf-8") as f:
        pts = json.load(f)["points"]
    with open(lab, encoding="utf-8") as f:
        labels = json.load(f)["labels"]
    return pts, labels


def evaluate(cls, stem):
    pts, labels = load_labels(stem)
    if pts is None:
        return None
    truth = [labels[str(p["no"])] for p in pts]
    pred = [S.NAMES[int(cls[p["y"], p["x"]])] for p in pts]
    acc, table = S.accuracy(truth, pred, CLASSES)
    hit = sum(t == p for t, p in zip(truth, pred))
    lo, hi = S.wilson(hit, len(pts))
    per_label = {c: S.share(sum(1 for t, p in zip(truth, pred) if t == c and p == c), sum(1 for t in truth if t == c)) for c in CLASSES}
    per_pred = {c: S.precision(truth, pred, c) for c in CLASSES}
    return {"n": len(pts), "hit": hit, "acc": acc, "ci": (lo, hi), "table": table, "truth": truth, "pred": pred, "pts": pts,
            "perLabel": per_label, "perPred": per_pred}


def main():
    cls, blds, fps, rw, zoning, tj, terr = load()
    grid = Grid(cls.shape)
    lat = np.array([b["lat"] for b in blds])
    lon = np.array([b["lon"] for b in blds])
    bpx, bpy = grid.px(lat, lon)
    inside = (bpx >= 0) & (bpx < grid.w) & (bpy >= 0) & (bpy < grid.h)
    blds = [b for b, ok in zip(blds, inside) if ok]
    bpx, bpy = bpx[inside], bpy[inside]
    foot = raster_fast(grid, [r_ for b in blds for r_ in fps[b["id"]]])
    fire = raster(grid, [(p["ext"], p["holes"]) for f in zoning if f["kind"] == "fire" and f["code"] == "24" for p in f["polys"]])
    roads = road_on_grid(grid, rw)
    LON, LAT = grid.latlon()
    ty = ((tj["north"] - LAT) / (tj["north"] - tj["south"]) * (tj["height"] - 1)).round().astype(int)
    tx = ((LON - tj["west"]) / (tj["east"] - tj["west"]) * (tj["width"] - 1)).round().astype(int)
    elev = terr[ty, tx]

    def run(c_):
        res = []
        for dxm, dym in SHIFTS_M:
            c = S.shift_grid(c_, int(round(dxm * grid.mx)), int(round(dym * grid.my)))
            res.append(compute(c, grid, blds, bpx, bpy, foot, roads, fire, elev))
        return res

    results = run(cls)
    base = results[0]
    bm = S.border_mask(cls, BORDER_M * grid.mx)
    keep = ~S.lookup(bm.astype(np.uint8), bpx, bpy).astype(bool)
    border = compute(cls, grid, blds, bpx, bpy, foot, roads, fire, elev, keep_bld=keep)
    gmask, gn = gray_block_mask(cls, grid)
    cls_g = cls.copy()
    cls_g[gmask] = S.OTHER
    results_g = run(cls_g)
    gray_ha = float(gmask.sum() * grid.px_area / 1e4)

    metrics = []
    for key, label, unit, how, word in METRICS:
        vals = {KEYS[k]: r(base[k][key], key) for k in S.ZONES}
        rng = {}
        for k in S.ZONES:
            vs = [res[k][key] for res in results if res[k][key] is not None]
            rng[KEYS[k]] = [r(min(vs), key), r(max(vs), key)] if vs else None
        st_m, d_m = direction_summary(results, key, S.MACHI, S.BUKE)
        st_j, d_j = direction_summary(results, key, S.JISHA, S.BUKE)
        st_g, d_g = direction_summary(results_g, key, S.MACHI, S.BUKE)
        metrics.append({
            "key": key, "label": label, "unit": unit, "how": how, "word": word,
            "values": vals, "range": rng,
            "stable": st_m, "machiVsBuke": d_m,
            "jishaStable": st_j, "jishaVsBuke": d_j,
            "grayExcluded": {"machi": r(results_g[0][S.MACHI][key], key), "stable": st_g, "machiVsBuke": d_g},
            "borderExcluded": {KEYS[k]: r(border[k][key], key) for k in S.ZONES},
            "noSpur": {KEYS[k]: r(base[k]["narrowRoadShareNoSpur"], key) for k in S.ZONES} if key == "narrowRoadShare" else None,
        })

    zones = {KEYS[k]: {"name": ZONE_NAMES[k][0], "legend": ZONE_NAMES[k][1], "count": base[k]["count"],
                       "areaM2": round(base[k]["areaM2"]), "roadCenterM": round(base[k]["roadCenterM"])} for k in S.ZONES}

    # 立ち寄り点の周り（半径 radiusM）
    with open(os.path.join(ROOT, "web-edo", "src", "config", "course.json"), encoding="utf-8") as f:
        course = json.load(f)
    rad = course["radiusM"]
    gx, gy, wv, spur, rlat, rlon = roads
    places = []
    for pl in course["places"]:
        dx_, dy_ = local_m(LAT, LON, pl["lat"], pl["lon"])
        disk = np.hypot(dx_, dy_) <= rad
        rx, ry = local_m(rlat, rlon, pl["lat"], pl["lon"])
        rin = np.hypot(rx, ry) <= rad
        rns = rin & ~spur
        px_, py_ = grid.px(pl["lat"], pl["lon"])
        places.append({
            "id": pl["id"], "name": pl["name"],
            "elevationM": round(float(elev[int(py_), int(px_)]), 1),
            "elevMinM": round(float(elev[disk].min()), 1), "elevMaxM": round(float(elev[disk].max()), 1),
            "narrowRoadShare": round(float((wv[rin] < 4).mean()) * 100, 1) if rin.any() else None,
            "narrowRoadShareNoSpur": round(float((wv[rns] < 4).mean()) * 100, 1) if rns.any() else None,
            "coverage": round(float(foot[disk].mean()) * 100, 1),
            "zoneShare": {KEYS[k]: round(float((cls[disk] == k).mean()) * 100, 1) for k in S.ZONES},
        })
    course_tot = {
        "narrowRoadShare": round(float((wv < 4).mean()) * 100, 1),
        "narrowRoadShareNoSpur": round(float((wv[~spur] < 4).mean()) * 100, 1),
        "coverage": round(float(foot.mean()) * 100, 1),
        "elevMinM": round(float(elev.min()), 1), "elevMaxM": round(float(elev.max()), 1),
    }

    ev = {s: evaluate(cls, s) for s in ("points", "holdout", "strata")}
    h, p2 = ev["holdout"], ev["points"]
    st = ev["strata"]
    classify = {
        "n": p2["n"], "accuracy": round(p2["acc"] * 100, 1),
        "holdoutN": h["n"], "holdoutAccuracy": round(h["acc"] * 100, 1),
        "holdoutCi": [round(h["ci"][0] * 100, 1), round(h["ci"][1] * 100, 1)],
        "perClass": {c: (None if v is None else round(v * 100, 1)) for c, v in p2["perLabel"].items()},
        "labeler": "実装担当（AI）が元の切絵図を目で見て付けた。人による確認はしていない",
    }
    if st:
        for c, key in (("町屋", "machi"), ("寺社", "jisha")):
            pr, n = st["perPred"][c]
            k = sum(1 for t, p in zip(st["truth"], st["pred"]) if p == c and t == c)
            lo, hi = S.wilson(k, n)
            classify[f"precision_{key}"] = {"n": n, "hit": k, "value": round(pr * 100, 1), "ci": [round(lo * 100, 1), round(hi * 100, 1)]}

    numbers = {
        "generatedFrom": "Tools/edo/build_numbers.py",
        "course": COURSE_BBOX,
        "zones": zones,
        "metrics": metrics,
        "classify": classify,
        "shiftsM": [list(s_) for s_ in SHIFTS_M],
        "borderM": BORDER_M,
        "buildingsTotal": len(blds),
        "buildingsZoned": sum(base[k]["count"] for k in S.ZONES),
        "buildingsOnEdoRoad": base["onRoad"],
        "buildingsOther": base["otherZone"],
        "grayExcludedHa": round(gray_ha, 1), "grayExcludedBlocks": gn,
        "places": places, "placeRadiusM": rad, "courseTotal": course_tot,
    }
    write_json(os.path.join(OUT_DIR, "numbers.json"), numbers)

    # 細い道の画像（画面の重ね）：幅4m未満の中心線を太らせて赤に
    img = np.zeros((grid.h, grid.w), bool)
    m = wv < 4
    img[np.clip(gy[m].astype(int), 0, grid.h - 1), np.clip(gx[m].astype(int), 0, grid.w - 1)] = True
    img = ndimage.binary_dilation(img, iterations=2)
    rgba = np.zeros((grid.h, grid.w, 4), np.uint8)
    rgba[img] = (206, 0, 0, 230)
    Image.fromarray(rgba, "RGBA").save(os.path.join(OUT_DIR, "narrow_roads.png"), optimize=True)

    os.makedirs(DOCS_OUT, exist_ok=True)
    write_numbers_md(numbers)
    write_classify_md(numbers, ev)
    print(json.dumps({"holdout": classify["holdoutAccuracy"], "coverage": [m_["values"] for m_ in metrics if m_["key"] == "coverage"],
                      "stable": [m_["label"] for m_ in metrics if m_["stable"]],
                      "jishaStable": [m_["label"] for m_ in metrics if m_["jishaStable"]]}, ensure_ascii=False))


def fmt(v, unit):
    if v is None:
        return "—"
    return f"{v}{unit}"


def dir_text(d, word, a, b):
    return {1: f"{a}が{word}", -1: f"{b}が{word}", 0: "はっきりしない"}[d]


def write_numbers_md(n):
    z = n["zones"]
    cmd = "python3 Tools/edo/classify_edo.py && python3 Tools/edo/build_numbers.py"
    L = ["# 数値の正（江戸の地割り）", "",
         "- この表だけを正とする。画面（`web-edo/public/data/numbers.json`）・スライド・字幕は、ここから数値を取る。",
         f"- 作り方：`{cmd}`（入力は段階 1 の出力。`docs/edo/data.md`）。`python3 Tools/edo/check_data.py --rebuild` で、作り直して同じになることを確かめる。",
         "- 区域：切絵図の色を読み取った区画。**色で呼ぶ**（白・灰色・赤の区画の跡）。凡例では白＝武家地・灰＝町屋・赤＝寺社だが、灰色の区画には「御中間」「家来屋鋪」と書かれたものもあり、すべてが町人の町とは限らない。",
         "- 建物は足元の中心がどの区域にあるかで分けた。道は、中心線を近い区域に割り当てた。",
         f"- コースの範囲：北緯 {COURSE_BBOX['south']}〜{COURSE_BBOX['north']}、東経 {COURSE_BBOX['west']}〜{COURSE_BBOX['east']}。建物 {n['buildingsTotal']:,} 棟のうち、{n['buildingsZoned']:,} 棟を 3 つの区域に数えた（江戸の道の上 {n['buildingsOnEdoRoad']:,} 棟、水・緑地・その他 {n['buildingsOther']:,} 棟は数えない）。",
         "- 2026-11-17 の監査 1 を受けて直した：足元の割合の塗り方（画素の中心で判定）、区域の呼び名、寺社の跡との比べ、灰色の区画を外した感度、細線化の切れ端を除いた感度、隣の図の題の札を外した。",
         "", "## 区域", "", "| 区域 | 凡例 | 面積 | 建物の棟数 | 道の中心線の延長 |", "|---|---|---:|---:|---:|"]
    for k in ("buke", "machi", "jisha"):
        L.append(f"| {z[k]['name']} | {z[k]['legend']} | {z[k]['areaM2']:,}m2 | {z[k]['count']:,} 棟 | {z[k]['roadCenterM']:,}m |")
    L += ["", "## 指標", "",
          "- 「幅」は、切絵図を東西南北に 20m・40m ずらした 9 通り（ずらさないものを含む）の最小〜最大。",
          "- 「向き」は 9 通りすべてで同じときだけ書く。「はっきりしない」の指標は、画面と資料で「違いがある」と書かない。",
          f"- 「灰色を外す」：灰色の区画のうち図の字が「…家来屋鋪」「御中間」「同」の大きな塊 {n['grayExcludedBlocks']} つ（{n['grayExcludedHa']}ha）を外した値と、そのときの 9 通りの向き。",
          f"- 「境を除く」：区域の境（道に面した縁は除く）から {n['borderM']}m 以内の建物を外した値（ずらさない場合）。",
          "", "| 指標 | 白 | 灰色 | 赤 | 白の幅 | 灰色の幅 | 赤の幅 | 灰色と白（9 通り） | 赤と白（9 通り） | 灰色を外す：値・向き | 境を除く（白・灰色） |",
          "|---|---:|---:|---:|---|---|---|---|---|---|---|"]
    for m in n["metrics"]:
        u = m["unit"]
        v, rg, be, g = m["values"], m["range"], m["borderExcluded"], m["grayExcluded"]
        L.append(f"| {m['label']} | {fmt(v['buke'], u)} | {fmt(v['machi'], u)} | {fmt(v['jisha'], u)} | "
                 f"{fmt(rg['buke'][0], u)}〜{fmt(rg['buke'][1], u)} | {fmt(rg['machi'][0], u)}〜{fmt(rg['machi'][1], u)} | {fmt(rg['jisha'][0], u)}〜{fmt(rg['jisha'][1], u)} | "
                 f"{dir_text(m['machiVsBuke'], m['word'], '灰色', '白')} | {dir_text(m['jishaVsBuke'], m['word'], '赤', '白')} | "
                 f"{fmt(g['machi'], u)}・{dir_text(g['machiVsBuke'], m['word'], '灰色', '白')} | {fmt(be['buke'], u)}・{fmt(be['machi'], u)} |")
    nr = next(m for m in n["metrics"] if m["key"] == "narrowRoadShare")["noSpur"]
    L += ["", "- 求め方：", *[f"  - {m['label']}：{m['how']}" for m in n["metrics"]],
          f"- 幅4m未満の道から細線化の切れ端（長さ10m未満で幅4m以上の道に接する塊）を除くと：白 {nr['buke']}%・灰色 {nr['machi']}%・赤 {nr['jisha']}%。"]
    c, ct = n["classify"], n["courseTotal"]
    L += ["", f"## 立ち寄り点の周り（半径 {n['placeRadiusM']}m）", "",
          "- 位置は `web-edo/src/config/course.json`（「あたり」の推定）。区域の割合ではなく、場所の様子を示す値。",
          f"- コース全体：幅4m未満の道の割合 {ct['narrowRoadShare']}%（切れ端を除くと {ct['narrowRoadShareNoSpur']}%）、建物が建っている面積の割合 {ct['coverage']}%、地面の標高 {ct['elevMinM']}〜{ct['elevMaxM']}m。",
          "", "| 立ち寄り点 | 標高（点） | 標高の幅 | 幅4m未満の道の割合（切れ端を除く） | 建物が建っている面積の割合 | 白・灰色・赤の区画の跡の割合 |", "|---|---:|---|---:|---:|---|"]
    for p in n["places"]:
        zz = p["zoneShare"]
        L.append(f"| {p['name']} | {p['elevationM']}m | {p['elevMinM']}〜{p['elevMaxM']}m | {p['narrowRoadShare']}%（{p['narrowRoadShareNoSpur']}%） | {p['coverage']}% | {zz['buke']}%・{zz['machi']}%・{zz['jisha']}% |")
    L += ["", "## 色の読み取りの当たり具合（詳しくは `docs/edo/classify-check.md`）", "",
          f"- 調整に使っていない {c['holdoutN']} 点の一致：**{c['holdoutAccuracy']}%**（95% の幅 {c['holdoutCi'][0]}〜{c['holdoutCi'][1]}%）。",
          f"- 式の調整にも使った {c['n']} 点の一致：{c['accuracy']}%（甘めの値）。"]
    for key, nm in (("machi", "灰色"), ("jisha", "赤")):
        if f"precision_{key}" in c:
            p = c[f"precision_{key}"]
            L.append(f"- {nm}と読んだ所からくじで選んだ {p['n']} 点のうち、本当に{nm}の区画だった割合：{p['value']}%（95% の幅 {p['ci'][0]}〜{p['ci'][1]}%）。")
    L += ["- ラベルは実装担当（AI）が元の切絵図を拡大して目で見て付けた。人による確認はしていない。ラベルは色（凡例）を見たもので、その土地が実際に何だったかは測っていない。",
          "", "## 出どころ", "",
          "- 建物：3D都市モデル（Project PLATEAU）文京区（2025年度）建築物（bldg）。高さ＝measuredHeight、階数＝storeysAboveGround、用途＝usage、耐火の種類＝uro:fireproofStructureType、足元＝lod0RoofEdge。",
          "- 道：同 道路（tran）LOD1 の面。幅は距離変換で求めた（`docs/edo/data.md`）。",
          "- 防火地域：同 都市計画決定情報（urf）FirePreventionDistrict（function 24）。",
          "- 地面の高さ：同 地形（dem）。",
          "- 区域：国立国会図書館デジタルコレクション『〔江戸切絵図〕. 本郷湯島絵図』ほか（CODH 江戸マップ・日本版 Map Warper の位置合わせ）。", ""]
    with open(os.path.join(DOCS_OUT, "numbers.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(L))


def write_classify_md(n, ev):
    c = n["classify"]
    C = ["# 色の読み取りの当たり具合", "",
         "- ラベルは実装担当（AI）が、元の切絵図だけを拡大して見て付けた。人による確認はしていない。",
         "- ラベルは「その点の色（凡例の種類）」を付けたもので、その土地が実際に何だったか（例：灰色の区画が町人の町か組屋敷か）は測っていない。",
         "- 見本の画像は `python3 Tools/edo/make_check_sheets.py <フォルダ>`（環境変数で組を選ぶ）で作り直せる。",
         "- 式を決めた順番：200 点の組で式を 3 回直した → 式を決めた → 100 点の組（holdout）を作ってラベルを付けた（Git には 1 コミットで入ったので、順番は記録で確かめられない）。監査 1 のあと、隣の図の題の札を「その他」にした（MASKS）。灰色・赤の 30 点ずつ（strata）は、点をコミットしてからラベルを付けた。",
         ""]
    for stem, title, note in (("holdout", "調整に使っていない 100 点（holdout、乱数の種 20261118）", "画面と資料ではこの値を使う。"),
                              ("points", "式の調整にも使った 200 点（乱数の種 20261117）", "式をこの組で直したので、甘めの値。"),
                              ("strata", "灰色・赤と読んだ所から 30 点ずつ（strata、乱数の種 20261119）", "「灰色の区画の跡」「赤の区画の跡」の中に、本当にその色の区画がどれだけあるか（読み取りの正しさ）を見る。")):
        e = ev[stem]
        if e is None:
            continue
        C += [f"## {title}", "", f"- {note}",
              f"- 一致：**{round(e['acc'] * 100, 1)}%**（{e['hit']}/{e['n']}、95% の幅 {round(e['ci'][0] * 100, 1)}〜{round(e['ci'][1] * 100, 1)}%）。", "",
              "| 種類 | ラベルの点の数 | ラベルのうち読み取りも同じ | 読み取りの点の数 | 読み取りのうちラベルも同じ |", "|---|---:|---:|---:|---:|"]
        for k in CLASSES:
            nl = sum(1 for t in e["truth"] if t == k)
            pr, np_ = e["perPred"][k]
            if nl or np_:
                pl = e["perLabel"][k]
                C.append(f"| {k} | {nl} | {'—' if pl is None else round(pl * 100, 1)}% | {np_} | {'—' if pr is None else round(pr * 100, 1)}% |")
        C += ["", "| ラベル＼読み取り | " + " | ".join(CLASSES) + " |", "|---|" + "---:|" * len(CLASSES)]
        for t in CLASSES:
            C.append(f"| {t} | " + " | ".join(str(e["table"][t][p]) for p in CLASSES) + " |")
        miss = [(p["no"], t, q) for p, t, q in zip(e["pts"], e["truth"], e["pred"]) if t != q]
        if miss:
            C += ["", "外れた点：" + "、".join(f"{no}（{t}→{q}）" for no, t, q in miss)]
        C.append("")
    with open(os.path.join(DOCS_OUT, "classify-check.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(C))


if __name__ == "__main__":
    main()
