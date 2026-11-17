"""監査用：「幅4m未満の道」の中心線に、広い道の細線化のひげ（角へ伸びる枝）が混ざっていないかを確かめる。
roadwidth.npz（0.5m 格子、中心線の画素に幅）を読み、幅4m未満の画素の塊（8 近傍）ごとに、長さと、隣の中心線の幅を見る。
「ひげ」の目安：長さ 10m 未満で、幅 6m 以上の中心線に接する塊。
使い方：python3 -I docs/edo/audit/spur_check.py [確認画像の出力先.png]
"""
import os, sys
import numpy as np
from scipy import ndimage
from PIL import Image

DER = os.path.join(os.environ.get("EDO_RAW_DIR", "/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo"), "derived")
z = np.load(os.path.join(DER, "roadwidth.npz"))
w, road, pxm = z["width"], z["road"], float(z["pxm"])
c = w > 0
nar = c & (w < 4)
lab, n = ndimage.label(nar, structure=np.ones((3, 3)))
size = np.bincount(lab.ravel())[1:]
# 各塊の周り（1 画素広げた所）の、幅 4m 以上の中心線の最大幅
grow = ndimage.grey_dilation(np.where(c & (w >= 4), w, 0), size=(3, 3))
adj = ndimage.maximum(grow, lab, index=np.arange(1, n + 1))
L = size * pxm
spur = (L < 10) & (adj >= 6)
short_any = (L < 10) & (adj >= 4)
iso = adj == 0
tot = nar.sum() * pxm
print(f"幅4m未満の中心線 {tot:.0f}m（塊 {n} 個）。中心線の全長 {c.sum() * pxm:.0f}m")
print(f"  長さ10m未満で幅6m以上の道に接する塊（ひげの目安）：{spur.sum()} 個、{L[spur].sum():.0f}m（{L[spur].sum() / tot * 100:.1f}%）")
print(f"  長さ10m未満で幅4m以上の道に接する塊：{short_any.sum()} 個、{L[short_any].sum():.0f}m（{L[short_any].sum() / tot * 100:.1f}%）")
print(f"  幅4m以上の道に接しない塊（独立した細い道）：{iso.sum()} 個、{L[iso].sum():.0f}m（{L[iso].sum() / tot * 100:.1f}%）")
for th in (10, 20):
    s = (L < th) & (adj >= 4)
    print(f"  長さ{th}m未満・幅4m以上に接する塊を除いた幅4m未満の割合：{(tot - L[s].sum()) / (c.sum() * pxm - L[s].sum()) * 100:.1f}%（元 {tot / (c.sum() * pxm) * 100:.1f}%）")
if len(sys.argv) > 1:
    # 菊坂のあたり（北緯 35.7095・東経 139.7563）の 300m 四方を、道の面（灰）・幅4m以上（青）・4m未満（赤）・ひげ（黄）で描く
    BB = {"north": 35.714, "west": 139.752}
    ky = np.pi / 180 * 6378137.0; kx = ky * np.cos(np.radians(BB["north"]))
    cx = int((139.7563 - BB["west"]) * kx / pxm); cy = int((BB["north"] - 35.7095) * ky / pxm)
    sl = (slice(cy - 300, cy + 300), slice(cx - 300, cx + 300))
    rgb = np.full(w[sl].shape + (3,), 255, np.uint8)
    rgb[road[sl]] = (210, 210, 210)
    wide = ndimage.binary_dilation(c[sl] & (w[sl] >= 4)); rgb[wide] = (40, 90, 220)
    nn = ndimage.binary_dilation(nar[sl]); rgb[nn] = (220, 0, 0)
    sp = ndimage.binary_dilation(np.isin(lab[sl], np.nonzero(spur)[0] + 1)); rgb[sp] = (240, 180, 0)
    Image.fromarray(rgb).save(sys.argv[1])
    print("確認画像：", sys.argv[1])
