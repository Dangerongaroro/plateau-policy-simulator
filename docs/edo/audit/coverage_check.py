"""監査用：「建物の足元が占める割合」を、細かい格子（4 倍・8 倍）で塗り直して真の値に近づける。
実装（build_numbers.py の raster）は PIL の ImageDraw.polygon で約 1m の格子に塗る。PIL は多角形の縁の画素も塗るので、
小さな建物ほど面積が大きく出る。ここでは画素の中心が多角形の中にあるかで塗り（skimage）、格子を細かくして値の収まりを見る。
使い方：python3 -I docs/edo/audit/coverage_check.py
"""
import json, os
import numpy as np
from PIL import Image, ImageDraw
from skimage.draw import polygon as skpoly

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
DATA = os.path.join(ROOT, "web-edo", "public", "data")
DER = os.path.join(os.environ.get("EDO_RAW_DIR", "/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo"), "derived")
BB = {"south": 35.703, "north": 35.714, "west": 139.752, "east": 139.768}
cls = np.load(os.path.join(DER, "landuse.npy"))
H, W = cls.shape
blds = json.load(open(os.path.join(DATA, "buildings.json")))["buildings"]
fps = json.load(open(os.path.join(DER, "footprints.json")))
def topx(lat, lon, s):
    return ((np.asarray(lon) - BB["west"]) / (BB["east"] - BB["west"]) * W * s,
            (BB["north"] - np.asarray(lat)) / (BB["north"] - BB["south"]) * H * s)
bx, by = topx([b["lat"] for b in blds], [b["lon"] for b in blds], 1)
blds = [b for b, x, y in zip(blds, bx, by) if 0 <= x < W and 0 <= y < H]
for s in (1, 4, 8):
    m = np.zeros((H * s, W * s), bool)
    for b in blds:
        for r in fps[b["id"]]:
            x, y = topx([p[0] for p in r], [p[1] for p in r], s)
            rr, cc = skpoly(y, x, m.shape); m[rr, cc] = True
    z = np.kron(cls, np.ones((s, s), np.uint8)) if s > 1 else cls
    out = {nm: round(float((m & (z == k)).sum() / (z == k).sum() * 100), 1) for k, nm in ((1, "武家地の跡"), (3, "町屋の跡"), (2, "寺社の跡"))}
    print(f"skimage {s} 倍の格子：", out, "コース全体", round(float(m.mean() * 100), 1))
# 実装と同じ PIL の塗り（1 倍）
img = Image.new("L", (W, H), 0); d = ImageDraw.Draw(img)
for b in blds:
    for r in fps[b["id"]]:
        x, y = topx([p[0] for p in r], [p[1] for p in r], 1)
        d.polygon(list(zip(x.tolist(), y.tolist())), fill=1)
m = np.asarray(img) > 0
print("PIL 1 倍（実装と同じ）：", {nm: round(float((m & (cls == k)).sum() / (cls == k).sum() * 100), 1) for k, nm in ((1, "武家地の跡"), (3, "町屋の跡"), (2, "寺社の跡"))}, "コース全体", round(float(m.mean() * 100), 1))
# 参考：足元の面積の合計（重なりを引かない）÷ 範囲の面積
print("参考：範囲の中の建物の足元の面積の合計 ÷ 範囲の面積 =", round(sum(b["area"] for b in blds) / (1447.9 * 1220.5) * 100, 1), "%")
