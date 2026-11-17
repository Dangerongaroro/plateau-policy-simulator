"""監査 2 用（recompute.py を、監査 1 のあとに足された指標 otherStructShare と、赤と白の判定 jishaStable に合わせたもの）。
監査用：numbers.json の値を、実装のコード（Tools/edo/edo_stats.py・build_numbers.py）を使わずに計算し直して突き合わせる。

- 土地の種類は、画面に出す landuse.png の色から読み直す（landuse.npy と同じかも確かめる）。
- 建物の足元・防火地域の塗りは skimage.draw.polygon（実装は PIL）で塗る。
- 地形は双一次補間（実装は最近傍）。
- 何も書き換えない。結果は標準出力へ。
使い方：python3 -I docs/edo/audit/recompute2.py（EDO_AUDIT_DROP=1 で灰色の 3 区画を外す）
"""
import json, math, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage
from skimage.draw import polygon as skpoly

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
DATA = os.path.join(ROOT, "web-edo", "public", "data")
RAW = os.environ.get("EDO_RAW_DIR", "/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo")
DER = os.path.join(RAW, "derived")
BB = {"south": 35.703, "north": 35.714, "west": 139.752, "east": 139.768}
J = lambda p: json.load(open(p, encoding="utf-8"))

# 1. 土地の種類（画面の色 → 番号）
PAL = {(250, 250, 250): 1, (214, 50, 40): 2, (110, 110, 110): 3, (235, 190, 40): 4, (40, 110, 220): 5, (40, 140, 70): 6}
lu = np.asarray(Image.open(os.path.join(DATA, "landuse.png")).convert("RGBA"))
cls = np.zeros(lu.shape[:2], np.uint8)
for c, k in PAL.items():
    cls[(lu[..., 0] == c[0]) & (lu[..., 1] == c[1]) & (lu[..., 2] == c[2]) & (lu[..., 3] > 0)] = k
npy = np.load(os.path.join(DER, "landuse.npy"))
print("landuse.png と landuse.npy の一致:", bool((npy == cls).all()))

H, W = cls.shape
# 感度の確かめ：EDO_AUDIT_DROP=1 で、図の字が「家来屋鋪」「御中間」「同」の大きな灰色の区画（町屋と読まれた 3 つの塊）を集計から外す
if os.environ.get("EDO_AUDIT_DROP") == "1":
    lab, _ = ndimage.label(cls == 3)
    drop = set()
    for (x, y) in ((1150, 1100), (1330, 1080), (1450, 1050)):  # 3 つの塊の中の点（画素）
        drop.add(int(lab[y, x]))
    drop.discard(0)
    m = np.isin(lab, list(drop))
    print("外した灰色の区画:", len(drop), "個、", round(float(m.sum()) * 0.938 / 1e4, 2), "ha")
    cls = cls.copy(); cls[m] = 0
NAMES = ["その他", "武家地", "寺社", "町屋", "道", "水", "緑地"]
print("種類の面積の割合:", {NAMES[k]: round(float((cls == k).mean() * 100), 1) for k in range(7)})

# 経緯度（WGS84 楕円体の子午線・卯酉線の曲率で、実装の球の近似とは別に）
a, f = 6378137.0, 1 / 298.257223563
e2 = f * (2 - f)
lat0 = math.radians((BB["south"] + BB["north"]) / 2)
Mr = a * (1 - e2) / (1 - e2 * math.sin(lat0) ** 2) ** 1.5
Nr = a / math.sqrt(1 - e2 * math.sin(lat0) ** 2)
my_deg = Mr * math.pi / 180
mx_deg = Nr * math.cos(lat0) * math.pi / 180
Wm = (BB["east"] - BB["west"]) * mx_deg
Hm = (BB["north"] - BB["south"]) * my_deg
pxA = (Wm / W) * (Hm / H)
print(f"範囲 {Wm:.1f}m × {Hm:.1f}m、1 画素 {Wm / W:.3f}m × {Hm / H:.3f}m")

def topx(lat, lon):
    return ((np.asarray(lon) - BB["west"]) / (BB["east"] - BB["west"]) * W,
            (BB["north"] - np.asarray(lat)) / (BB["north"] - BB["south"]) * H)

# 2. 建物
blds = J(os.path.join(DATA, "buildings.json"))["buildings"]
bx, by = topx([b["lat"] for b in blds], [b["lon"] for b in blds])
ins = (bx >= 0) & (bx < W) & (by >= 0) & (by < H)
blds = [b for b, o in zip(blds, ins) if o]
bx, by = bx[ins].astype(int), by[ins].astype(int)
print("範囲の中の建物:", len(blds))
fps = J(os.path.join(DER, "footprints.json"))
foot = np.zeros((H, W), bool)
for b in blds:
    for r in fps[b["id"]]:
        x, y = topx([p[0] for p in r], [p[1] for p in r])
        rr, cc = skpoly(y, x, (H, W))
        foot[rr, cc] = True
zon = J(os.path.join(DATA, "zoning.json"))["features"]
fire = np.zeros((H, W), bool)
for ft in zon:
    if ft["kind"] == "fire" and ft["code"] == "24":
        for p in ft["polys"]:
            x, y = topx([q[0] for q in p["ext"]], [q[1] for q in p["ext"]])
            rr, cc = skpoly(y, x, (H, W)); fire[rr, cc] = True
            for hr in p["holes"]:
                x, y = topx([q[0] for q in hr], [q[1] for q in hr])
                rr, cc = skpoly(y, x, (H, W)); fire[rr, cc] = False
# 地形（双一次）
tj = J(os.path.join(DATA, "terrain.json"))
T = np.fromfile(os.path.join(DATA, "terrain.bin"), "<i2").reshape(tj["height"], tj["width"]) / 100.0
lons = BB["west"] + (np.arange(W) + .5) / W * (BB["east"] - BB["west"])
lats = BB["north"] - (np.arange(H) + .5) / H * (BB["north"] - BB["south"])
fx = (lons - tj["west"]) / (tj["east"] - tj["west"]) * (tj["width"] - 1)
fy = (tj["north"] - lats) / (tj["north"] - tj["south"]) * (tj["height"] - 1)
FY, FX = np.meshgrid(fy, fx, indexing="ij")
elev = ndimage.map_coordinates(T, [FY, FX], order=1)
# 道（中心線の画素 0.5m）
rw = np.load(os.path.join(DER, "roadwidth.npz"))
wid = rw["width"]; pxm = float(rw["pxm"])
ry, rx = np.nonzero(wid > 0)
rlon = BB["west"] + (rx + .5) * pxm / mx_deg
rlat = BB["north"] - (ry + .5) * pxm / my_deg
rgx, rgy = topx(rlat, rlon)
rgx = np.clip(rgx.astype(int), 0, W - 1); rgy = np.clip(rgy.astype(int), 0, H - 1)
rwv = wid[ry, rx]
print(f"道の中心線 {len(rwv) * pxm:.1f}m、幅4m未満 {(rwv < 4).sum() * pxm:.1f}m（{(rwv < 4).mean() * 100:.1f}%）")

RES = {"住宅", "共同住宅", "店舗等併用住宅", "店舗等併用共同住宅", "作業所併用住宅"}
def stats(c):
    out = {}
    hole = np.isin(c, (0, 4))
    idx = ndimage.distance_transform_edt(hole, return_distances=False, return_indices=True)
    land = c[tuple(idx)]
    zr = land[rgy, rgx]
    zb = c[by, bx]
    for k, nm in ((1, "buke"), (3, "machi"), (2, "jisha")):
        sel = [b for b, z in zip(blds, zb) if z == k]
        hs = [b["h"] for b in sel if b["h"] is not None]
        st = [b["st"] for b in sel if b["st"] is not None]
        us = [b["use"] for b in sel if b["use"] not in (None, "不明")]
        fr = [b["fire"] for b in sel if b["fire"] not in (None, "不明")]
        z = c == k
        out[nm] = {
            "count": len(sel), "areaM2": z.sum() * pxA,
            "meanHeightM": np.mean(hs), "medianStoreys": float(np.median(st)),
            "coverage": (foot & z).sum() / z.sum() * 100,
            "notFireproofShare": sum(x in ("準耐火造", "その他") for x in fr) / len(fr) * 100,
            "narrowRoadShare": (rwv[zr == k] < 4).mean() * 100,
            "residentialShare": sum(x in RES for x in us) / len(us) * 100,
            "fireDistrictShare": (fire & z).sum() / z.sum() * 100,
            "meanElevationM": elev[z].mean(),
            # 参考：耐火だけを「耐火」、準耐火造も耐火側に入れたとき
            "otherStructShare": sum(x == "その他" for x in fr) / len(fr) * 100,
            "notFireproof_excl_semi": sum(x == "その他" for x in fr) / len(fr) * 100,
            "nFire": len(fr), "nUse": len(us), "nH": len(hs),
        }
    return out

base = stats(cls)
n = J(os.path.join(DATA, "numbers.json"))
print("\n指標  区域  numbers.json  監査の再計算  差")
for m in n["metrics"]:
    for z in ("buke", "machi", "jisha"):
        mine = base[z][m["key"]]
        print(f"{m['key']:18s} {z:6s} {m['values'][z]:>7} {mine:8.2f} {mine - m['values'][z]:+.2f}")
for z in ("buke", "machi", "jisha"):
    print(z, "棟数", n["zones"][z]["count"], base[z]["count"], "面積", n["zones"][z]["areaM2"], round(base[z]["areaM2"]),
          "母数（耐火・用途・高さ）", base[z]["nFire"], base[z]["nUse"], base[z]["nH"],
          "準耐火造を除いた『その他』だけの割合", round(base[z]["notFireproof_excl_semi"], 1))
print("区域の中心に入った建物の合計:", sum(base[z]["count"] for z in base), "/", len(blds))
zb = cls[by, bx]
print("建物の中心の種類:", {NAMES[k]: int((zb == k).sum()) for k in range(7)})

# 3. ずらし（9 通り）
def shift(c, dx, dy):
    o = np.zeros_like(c)
    ys = slice(max(0, dy), H + min(0, dy)); xs = slice(max(0, dx), W + min(0, dx))
    ys0 = slice(max(0, -dy), H + min(0, -dy)); xs0 = slice(max(0, -dx), W + min(0, -dx))
    o[ys, xs] = c[ys0, xs0]
    return o
sh = [(0, 0)] + [(dx, dy) for d in (20, 40) for dx, dy in ((d, 0), (-d, 0), (0, d), (0, -d))]
res = [stats(shift(cls, round(dx / (Wm / W)), round(dy / (Hm / H)))) for dx, dy in sh]
print("\nずらし：指標  町屋−武家の符号（9 通り）  実装の判定")
for m in n["metrics"]:
    k = m["key"]
    sg = [np.sign(round(r["machi"][k] - r["buke"][k], 6)) for r in res]
    rngb = (min(r["buke"][k] for r in res), max(r["buke"][k] for r in res))
    rngm = (min(r["machi"][k] for r in res), max(r["machi"][k] for r in res))
    print(f"{k:18s} {''.join('+' if s > 0 else '-' if s < 0 else '0' for s in sg)}  stable={m['stable']}  "
          f"武家 {rngb[0]:.1f}〜{rngb[1]:.1f}（{m['range']['buke']}）町屋 {rngm[0]:.1f}〜{rngm[1]:.1f}（{m['range']['machi']}）"
          f"  差の最小 {min(abs(r['machi'][k] - r['buke'][k]) for r in res):.2f}")

print("\n参考：寺社の跡−武家地の跡の符号（9 通り）")
for m in n["metrics"]:
    k = m["key"]
    sg = [np.sign(round(r["jisha"][k] - r["buke"][k], 6)) for r in res]
    print(f"{k:18s} {''.join('+' if s > 0 else '-' if s < 0 else '0' for s in sg)}  jishaStable={m.get('jishaStable')} 実装の幅 {m['range']['jisha']}  寺社 {min(r['jisha'][k] for r in res):.1f}〜{max(r['jisha'][k] for r in res):.1f}")

# 4. 立ち寄り点の周り
course = J(os.path.join(ROOT, "web-edo", "src", "config", "course.json"))
LON, LAT = np.meshgrid(lons, lats)
print("\n立ち寄り点  numbers.json → 再計算")
tot_narrow = (rwv < 4).mean() * 100
print("コース全体 幅4m未満", n["courseTotal"]["narrowRoadShare"], round(tot_narrow, 1), "足元", n["courseTotal"]["coverage"], round(foot.mean() * 100, 1),
      "（地図の外＝その他を除いた足元）", round(foot[cls != 0].mean() * 100, 1))
for p in course["places"]:
    d = np.hypot((LON - p["lon"]) * mx_deg, (LAT - p["lat"]) * my_deg) <= course["radiusM"]
    rd = np.hypot((rlon - p["lon"]) * mx_deg, (rlat - p["lat"]) * my_deg) <= course["radiusM"]
    q = next(x for x in n["places"] if x["id"] == p["id"])
    px_, py_ = topx(p["lat"], p["lon"])
    pe = ndimage.map_coordinates(elev, [[py_ - .5], [px_ - .5]], order=1)[0]
    print(p["name"], "標高", q["elevationM"], round(float(pe), 1), "幅", q["elevMinM"], q["elevMaxM"], round(elev[d].min(), 1), round(elev[d].max(), 1),
          "幅4m未満", q["narrowRoadShare"], round((rwv[rd] < 4).mean() * 100, 1), f"（中心線 {rd.sum() * pxm:.0f}m）",
          "足元", q["coverage"], round(foot[d].mean() * 100, 1),
          "区域", q["zoneShare"], {nm: round(float((cls[d] == k).mean() * 100), 1) for k, nm in ((1, "buke"), (3, "machi"), (2, "jisha"))})
