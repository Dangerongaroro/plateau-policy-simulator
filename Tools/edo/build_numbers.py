"""段階 2：切絵図の土地の種類ごとに、今の建物・道・防火の指定を集め、数値の正を作る。

入力：web-edo/public/data/{buildings.json, zoning.json, terrain.bin, terrain.json, edo.json}
      plateau-raw/bunkyo/derived/{landuse.npy, footprints.json, roadwidth.npz}
      docs/edo/classify-check/{points.json, labels.json}
出力：web-edo/public/data/numbers.json（画面が読む）
      web-edo/public/data/narrow_roads.png（幅4m未満の道の中心線。画面の重ね）
      docs/edo/numbers.md（数値の正）・docs/edo/classify-check.md（一致率と取り違えの表）

ずれの強さ：切絵図の種類の格子を、東西南北に 20m・40m ずらして（計 8 通り＋ずらさない）集め直す。
9 通りすべてで「町屋の跡」と「武家地の跡」の大小の向きが同じ指標だけを「違いがある」とする。

使い方：python3 Tools/edo/build_numbers.py
"""

import json
import math
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, DERIVED, OUT_DIR, RAW_DIR, ROOT, local_m, write_json  # noqa: E402
import edo_stats as S  # noqa: E402

DOCS = os.path.join(ROOT, "docs", "edo")
SHIFTS_M = [(0, 0)] + [(dx, dy) for d in (20, 40) for dx, dy in ((d, 0), (-d, 0), (0, d), (0, -d))]
BORDER_M = 20
KEYS = {S.BUKE: "buke", S.MACHI: "machi", S.JISHA: "jisha"}

# 画面と資料の指標（順番は画面の順）
METRICS = [
    ("meanHeightM", "建物の平均の高さ", "m", "建物の計測高さ（measuredHeight）の平均"),
    ("medianStoreys", "建物の階数（中央値）", "階", "地上階数の中央値"),
    ("coverage", "建物の足元が占める割合", "%", "区域の面積に対する、建物の屋根の外形（lod0RoofEdge）の面積の割合"),
    ("notFireproofShare", "耐火でない建物の割合", "%", "耐火の種類が「準耐火造」「その他」の棟数の割合（「不明」は除く）"),
    ("narrowRoadShare", "幅4m未満の道の割合", "%", "道の中心線の延長のうち、幅4m未満の割合（道は近い区域に割り当てる）"),
    ("residentialShare", "住宅の割合", "%", "用途が住宅・共同住宅・併用住宅の棟数の割合（「不明」は除く）"),
    ("fireDistrictShare", "防火地域の割合", "%", "区域の面積のうち、都市計画の防火地域の割合（残りは準防火地域など）"),
    ("meanElevationM", "地面の高さ（標高の平均）", "m", "PLATEAU の地形（dem）の標高の平均"),
]
PCT = {"coverage", "notFireproofShare", "narrowRoadShare", "residentialShare", "fireDistrictShare"}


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
    img = Image.new("L", (grid.w, grid.h), 0)
    d = ImageDraw.Draw(img)
    for ext, holes in rings_list:
        xs, ys = grid.px([p[0] for p in ext], [p[1] for p in ext])
        d.polygon(list(zip(xs.tolist(), ys.tolist())), fill=1)
        for hr in holes:
            xs, ys = grid.px([p[0] for p in hr], [p[1] for p in hr])
            d.polygon(list(zip(xs.tolist(), ys.tolist())), fill=0)
    return np.asarray(img) > 0


def road_on_grid(grid, rw):
    """道の中心線の画素（0.5m）を、landuse の格子の位置に写す。"""
    width = rw["width"]
    pxm = float(rw["pxm"])
    ys, xs = np.nonzero(width > 0)
    b = COURSE_BBOX
    ky = math.pi / 180 * 6378137.0
    kx = ky * math.cos(math.radians(b["north"]))
    lon = b["west"] + (xs + 0.5) * pxm / kx
    lat = b["north"] - (ys + 0.5) * pxm / ky
    gx, gy = grid.px(lat, lon)
    return gx, gy, width[ys, xs]


def compute(cls, grid, blds, bpx, bpy, foot, roads, fire, elev, keep_bld=None):
    zone_b = S.lookup(cls, bpx, bpy)
    if keep_bld is not None:
        zone_b = np.where(keep_bld, zone_b, S.OTHER)
    bs = S.building_stats(blds, zone_b)
    cov = S.area_stats(cls, foot)
    firesh = S.area_stats(cls, fire)
    land = S.nearest_land(cls)
    gx, gy, wv = roads
    zr = S.lookup(land, gx, gy)
    narrow = {}
    for k in S.ZONES:
        m = zr == k
        narrow[k] = S.share(int((m & (wv < 4)).sum()), int(m.sum()))
    out = {}
    for k in S.ZONES:
        z = cls == k
        out[k] = dict(bs[k])
        out[k]["coverage"] = cov[k]
        out[k]["fireDistrictShare"] = firesh[k]
        out[k]["narrowRoadShare"] = narrow[k]
        out[k]["meanElevationM"] = float(elev[z].mean()) if z.any() else None
        out[k]["areaM2"] = float(z.sum() * grid.px_area)
        out[k]["roadCenterM"] = float((zr == k).sum() * 0.5)
    return out


def r(v, key):
    if v is None:
        return None
    if key in PCT:
        return round(v * 100, 1)
    if key == "medianStoreys":
        return round(v, 1)
    return round(v, 1)


def git_head():
    try:
        return subprocess.check_output(["git", "-C", ROOT, "rev-parse", "--short", "HEAD"], text=True).strip()
    except Exception:  # noqa: BLE001
        return "?"


def main():
    cls, blds, fps, rw, zoning, tj, terr = load()
    grid = Grid(cls.shape)
    lat = np.array([b["lat"] for b in blds])
    lon = np.array([b["lon"] for b in blds])
    bpx, bpy = grid.px(lat, lon)
    inside = (bpx >= 0) & (bpx < grid.w) & (bpy >= 0) & (bpy < grid.h)
    blds = [b for b, ok in zip(blds, inside) if ok]
    bpx, bpy = bpx[inside], bpy[inside]
    foot = raster(grid, [(r_, []) for b in blds for r_ in fps[b["id"]]])
    fire = raster(grid, [(p["ext"], p["holes"]) for f in zoning if f["kind"] == "fire" and f["code"] == "24" for p in f["polys"]])
    roads = road_on_grid(grid, rw)
    # 地形を landuse の格子に写す
    LON, LAT = grid.latlon()
    ty = ((tj["north"] - LAT) / (tj["north"] - tj["south"]) * (tj["height"] - 1)).round().astype(int)
    tx = ((LON - tj["west"]) / (tj["east"] - tj["west"]) * (tj["width"] - 1)).round().astype(int)
    elev = terr[ty, tx]

    results = []
    for dxm, dym in SHIFTS_M:
        c = S.shift_grid(cls, int(round(dxm * grid.mx)), int(round(dym * grid.my)))
        results.append(compute(c, grid, blds, bpx, bpy, foot, roads, fire, elev))
    base = results[0]
    bm = S.border_mask(cls, BORDER_M * grid.mx)
    keep = ~S.lookup(bm.astype(np.uint8), bpx, bpy).astype(bool)
    border = compute(cls, grid, blds, bpx, bpy, foot, roads, fire, elev, keep_bld=keep)

    # 一致率
    with open(os.path.join(DOCS, "classify-check", "points.json"), encoding="utf-8") as f:
        pts = json.load(f)["points"]
    with open(os.path.join(DOCS, "classify-check", "labels.json"), encoding="utf-8") as f:
        labels = json.load(f)["labels"]
    truth = [labels[str(p["no"])] for p in pts]
    pred = [S.NAMES[int(cls[p["y"], p["x"]])] for p in pts]
    classes = [S.NAMES[k] for k in (S.BUKE, S.JISHA, S.MACHI, S.ROAD, S.WATER, S.GREEN, S.OTHER)]
    acc, table = S.accuracy(truth, pred, classes)
    # 式を決めたあとに作った、調整に使っていない 100 点（holdout）
    with open(os.path.join(DOCS, "classify-check", "holdout.json"), encoding="utf-8") as f:
        hpts = json.load(f)["points"]
    with open(os.path.join(DOCS, "classify-check", "holdout_labels.json"), encoding="utf-8") as f:
        hlab = json.load(f)["labels"]
    htruth = [hlab[str(p["no"])] for p in hpts]
    hpred = [S.NAMES[int(cls[p["y"], p["x"]])] for p in hpts]
    hacc, htable = S.accuracy(htruth, hpred, classes)
    per_class = {c: S.share(sum(1 for t, p in zip(truth, pred) if t == c and p == c), sum(1 for t in truth if t == c)) for c in classes}

    metrics = []
    for key, label, unit, how in METRICS:
        vals = {KEYS[k]: r(base[k][key], key) for k in S.ZONES}
        rng = {}
        dirs = set()
        for k in S.ZONES:
            vs = [res[k][key] for res in results if res[k][key] is not None]
            rng[KEYS[k]] = [r(min(vs), key), r(max(vs), key)] if vs else None
        for res in results:
            dirs.add(S.direction(res[S.MACHI][key], res[S.BUKE][key]))
        stable = len(dirs) == 1 and 0 not in dirs
        d = dirs.pop() if stable else 0
        metrics.append({"key": key, "label": label, "unit": unit, "how": how, "values": vals, "range": rng,
                        "stable": stable, "machiVsBuke": {1: "町屋の跡が大きい", -1: "武家地の跡が大きい", 0: "はっきりしない"}[d],
                        "borderExcluded": {KEYS[k]: r(border[k][key], key) for k in S.ZONES}})

    zones = {KEYS[k]: {"name": S.NAMES[k] + "の跡", "count": base[k]["count"], "areaM2": round(base[k]["areaM2"]),
                       "roadCenterM": round(base[k]["roadCenterM"])} for k in S.ZONES}
    # 立ち寄り点の周り（半径 radiusM）の値。位置は web-edo/src/config/course.json
    with open(os.path.join(ROOT, "web-edo", "src", "config", "course.json"), encoding="utf-8") as f:
        course = json.load(f)
    rad = course["radiusM"]
    LONg, LATg = LON, LAT
    gx, gy, wv = roads
    places = []
    for pl in course["places"]:
        dx_, dy_ = local_m(LATg, LONg, pl["lat"], pl["lon"])
        disk = np.hypot(dx_, dy_) <= rad
        rx, ry = local_m(np.interp(gy, [0, grid.h], [COURSE_BBOX["north"], COURSE_BBOX["south"]]),
                         np.interp(gx, [0, grid.w], [COURSE_BBOX["west"], COURSE_BBOX["east"]]), pl["lat"], pl["lon"])
        rin = np.hypot(rx, ry) <= rad
        zc = {KEYS[k]: round(float((cls[disk] == k).mean()) * 100, 1) for k in S.ZONES}
        places.append({
            "id": pl["id"], "name": pl["name"],
            "elevationM": round(float(elev[int(round(grid.px(pl["lat"], pl["lon"])[1])), int(round(grid.px(pl["lat"], pl["lon"])[0]))]), 1),
            "elevMinM": round(float(elev[disk].min()), 1), "elevMaxM": round(float(elev[disk].max()), 1),
            "narrowRoadShare": round(float((wv[rin] < 4).mean()) * 100, 1) if rin.any() else None,
            "coverage": round(float(foot[disk].mean()) * 100, 1),
            "zoneShare": zc,
        })
    allc = wv
    course_tot = {"narrowRoadShare": round(float((allc < 4).mean()) * 100, 1),
                  "coverage": round(float(foot.mean()) * 100, 1)}

    numbers = {
        "generatedFrom": "Tools/edo/build_numbers.py",
        "commit": git_head(),
        "course": COURSE_BBOX,
        "zones": zones,
        "metrics": metrics,
        "classify": {"n": len(pts), "accuracy": round(acc * 100, 1),
                     "holdoutN": len(hpts), "holdoutAccuracy": round(hacc * 100, 1),
                     "perClass": {c: (None if v is None else round(v * 100, 1)) for c, v in per_class.items()},
                     "labeler": "実装担当（AI）が元の切絵図を目で見て付けた"},
        "shiftsM": [list(s) for s in SHIFTS_M],
        "borderM": BORDER_M,
        "buildingsTotal": len(blds),
        "places": places, "placeRadiusM": rad, "courseTotal": course_tot,
    }
    numbers.pop("commit")  # 作り直しで差が出ないよう、コミットの番号は入れない
    write_json(os.path.join(OUT_DIR, "numbers.json"), numbers)

    # 細い道の画像（画面の重ね）：幅4m未満の中心線を太らせて赤に
    gx, gy, wv = roads
    img = np.zeros((grid.h, grid.w), bool)
    m = (wv < 4)
    xi = np.clip(gx[m].astype(int), 0, grid.w - 1)
    yi = np.clip(gy[m].astype(int), 0, grid.h - 1)
    img[yi, xi] = True
    img = ndimage.binary_dilation(img, iterations=2)
    rgba = np.zeros((grid.h, grid.w, 4), np.uint8)
    rgba[img] = (206, 0, 0, 230)
    Image.fromarray(rgba, "RGBA").save(os.path.join(OUT_DIR, "narrow_roads.png"), optimize=True)

    write_docs(numbers, table, classes, truth, pred, pts, (htable, htruth, hpred))
    print(json.dumps({"accuracy": numbers["classify"]["accuracy"],
                      "stable": [m_["label"] for m_ in metrics if m_["stable"]]}, ensure_ascii=False))


def fmt(v, unit):
    if v is None:
        return "—"
    return f"{v}{'%' if unit == '%' else unit}"


def write_docs(n, table, classes, truth, pred, pts, hold):
    cmd = "python3 Tools/edo/classify_edo.py && python3 Tools/edo/build_numbers.py"
    L = ["# 数値の正（江戸の地割り）", "",
         "- この表だけを正とする。画面（`web-edo/public/data/numbers.json`）・スライド・字幕は、ここから数値を取る。",
         f"- 作り方：`{cmd}`（入力は段階 1 の出力。`docs/edo/data.md`）。",
         "- 同じ入力から作り直すと、同じ値になる（`python3 Tools/edo/check_data.py` で確かめる）。",
         "- 区域：切絵図（尾張屋版）の色を読み取った土地の種類。「武家地の跡」＝今その場所が、切絵図で武家地（白）だった所。",
         "- 建物は足元の中心がどの区域にあるかで分けた。道は、中心線を近い区域に割り当てた。",
         f"- コースの範囲：北緯 {COURSE_BBOX['south']}〜{COURSE_BBOX['north']}、東経 {COURSE_BBOX['west']}〜{COURSE_BBOX['east']}。建物 {n['buildingsTotal']} 棟。",
         "", "## 区域", "", "| 区域 | 面積 | 建物の棟数 | 道の中心線の延長 |", "|---|---:|---:|---:|"]
    for k in ("buke", "machi", "jisha"):
        z = n["zones"][k]
        L.append(f"| {z['name']} | {z['areaM2']:,}m2 | {z['count']:,} 棟 | {z['roadCenterM']:,}m |")
    L += ["", "## 指標", "",
          "- 「幅」は、切絵図を東西南北に 20m・40m ずらした 9 通り（ずらさないものを含む）の最小〜最大。",
          "- 「向き」が「はっきりしない」の指標は、画面と資料で「違いがある」と書かない。",
          f"- 「境を除く」は、区域の境（道に面した縁は除く）から {n['borderM']}m 以内の建物を外した値（ずらさない場合）。",
          "", "| 指標 | 武家地の跡 | 町屋の跡 | 寺社の跡 | 武家地の跡の幅 | 町屋の跡の幅 | 向き（9 通りで同じか） | 境を除く（武家・町屋） | 求め方 |",
          "|---|---:|---:|---:|---|---|---|---|---|"]
    for m in n["metrics"]:
        u = m["unit"]
        v, rg, be = m["values"], m["range"], m["borderExcluded"]
        L.append(f"| {m['label']} | {fmt(v['buke'], u)} | {fmt(v['machi'], u)} | {fmt(v['jisha'], u)} | "
                 f"{fmt(rg['buke'][0], u)}〜{fmt(rg['buke'][1], u)} | {fmt(rg['machi'][0], u)}〜{fmt(rg['machi'][1], u)} | "
                 f"{m['machiVsBuke']}{'（同じ）' if m['stable'] else ''} | {fmt(be['buke'], u)}・{fmt(be['machi'], u)} | {m['how']} |")
    L += ["", f"## 立ち寄り点の周り（半径 {n['placeRadiusM']}m）", "",
          "- 位置は `web-edo/src/config/course.json`（「あたり」の推定）。区域の割合ではなく、場所の様子を示す値。",
          f"- コース全体：幅4m未満の道の割合 {n['courseTotal']['narrowRoadShare']}%、建物の足元が占める割合 {n['courseTotal']['coverage']}%。",
          "", "| 立ち寄り点 | 標高（点） | 標高の幅 | 幅4m未満の道の割合 | 建物の足元が占める割合 | 武家地・町屋・寺社の跡の割合 |", "|---|---:|---|---:|---:|---|"]
    for p in n["places"]:
        z = p["zoneShare"]
        L.append(f"| {p['name']} | {p['elevationM']}m | {p['elevMinM']}〜{p['elevMaxM']}m | {p['narrowRoadShare']}% | {p['coverage']}% | {z['buke']}%・{z['machi']}%・{z['jisha']}% |")
    c = n["classify"]
    L += ["", "## 色の読み取りの当たり具合", "",
          f"- くじで選んだ {c['n']} 点の一致率：{c['accuracy']}%。この 200 点は読み取りの式の調整にも使ったので、甘めの値。",
          f"- 式を決めたあとに別にくじで選んだ {c['holdoutN']} 点の一致率：**{c['holdoutAccuracy']}%**（画面と資料ではこちらを使う。表は `docs/edo/classify-check.md`）。",
          "- ラベルは実装担当（AI）が元の切絵図を拡大して目で見て付けた。人による確認はしていない。",
          "", "## 出どころ", "",
          "- 建物：3D都市モデル（Project PLATEAU）文京区（2025年度）建築物（bldg）。高さ＝measuredHeight、階数＝storeysAboveGround、用途＝usage、耐火の種類＝uro:fireproofStructureType、足元＝lod0RoofEdge。",
          "- 道：同 道路（tran）LOD1 の面。幅は距離変換で求めた（`docs/edo/data.md`）。",
          "- 防火地域：同 都市計画決定情報（urf）FirePreventionDistrict（function 24）。",
          "- 地面の高さ：同 地形（dem）。",
          "- 区域：国立国会図書館デジタルコレクション『〔江戸切絵図〕. 本郷湯島絵図』ほか（CODH 江戸マップ・日本版 Map Warper の位置合わせ）。",
          ""]
    with open(os.path.join(DOCS, "numbers.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(L))

    C = ["# 色の読み取りの当たり具合", "",
         "- 点：`docs/edo/classify-check/points.json`（乱数の種 20261117、コースの範囲の画像からくじで 200 点）。",
         "- ラベル：`docs/edo/classify-check/labels.json`。実装担当（AI）が、元の切絵図だけを拡大して見て付けた（読み取りの結果は見ずに付けた）。人による確認はしていない。",
         "- 見本の画像は `python3 Tools/edo/make_check_sheets.py <フォルダ>` で作り直せる。",
         f"- 一致率：**{c['accuracy']}%**（{sum(t == p for t, p in zip(truth, pred))}/{c['n']}）。",
         "", "## 種類ごとの当たり（目で見たラベルのうち、読み取りが同じだった割合）", ""]
    for k, v in c["perClass"].items():
        cnt = sum(1 for t in truth if t == k)
        if cnt:
            C.append(f"- {k}：{v}%（{cnt} 点）")
    C += ["", "## 取り違えの表（行＝目で見たラベル、列＝読み取り）", "",
          "| ラベル＼読み取り | " + " | ".join(classes) + " |", "|---|" + "---:|" * len(classes)]
    for t in classes:
        C.append(f"| {t} | " + " | ".join(str(table[t][p]) for p in classes) + " |")
    htable, htruth, hpred = hold
    C += ["", "## 調整に使っていない 100 点（holdout）", "",
          "- 点：`docs/edo/classify-check/holdout.json`（乱数の種 20261118）。ラベル：`holdout_labels.json`。",
          "- 読み取りの式を決めたあとに作り、式の調整には使っていない。",
          f"- 一致率：**{c['holdoutAccuracy']}%**（{sum(t == p for t, p in zip(htruth, hpred))}/{c['holdoutN']}）。", ""]
    for k in classes:
        cnt = sum(1 for t in htruth if t == k)
        if cnt:
            hit = sum(1 for t, p in zip(htruth, hpred) if t == k and p == k)
            C.append(f"- {k}：{round(hit / cnt * 100, 1)}%（{cnt} 点）")
    C += ["", "| ラベル＼読み取り | " + " | ".join(classes) + " |", "|---|" + "---:|" * len(classes)]
    for t in classes:
        C.append(f"| {t} | " + " | ".join(str(htable[t][p]) for p in classes) + " |")
    C += ["", "## 外れた点（200 点の組）", "", "| 番号 | ラベル | 読み取り |", "|---:|---|---|"]
    for p, t, q in zip(pts, truth, pred):
        if t != q:
            C.append(f"| {p['no']} | {t} | {q} |")
    C.append("")
    with open(os.path.join(DOCS, "classify-check.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(C))


if __name__ == "__main__":
    main()
