"""切絵図（edo_hongo.png）の色を、土地の種類に分ける。

尾張屋版の凡例の色：武家地＝白、寺社＝赤、町屋＝灰、道＝黄、水＝青、緑地（山林・田畑・土手）＝緑。
文字・線・家紋・余白は「その他」。

手順
1. 画素ごとの色の判定（classify_pixels）。明るさと色味のしきい値で 7 つに分ける。
2. 文字・線を埋める（regions）。各画素の種類を、近く（WIN 画素四方、約 15m）の色の多数決で決める。
   墨（文字・線）から 3 画素以内の画素と、色むらの大きい画素（文字の上）は、にじみで灰色に見えるので数えない。
3. 寺社の名前の白い枠：小さな白い区画で、周りの 6 割以上が赤なら寺社にする。
   家紋：小さな赤い区画で、周りの 8 割以上が白なら武家地にする（大名屋敷の家紋）。
4. 他の図の題や余白が重なる所（図の外の透明な所と、MASKS で手で囲んだ所）は「その他」。

出力：web-edo/public/data/landuse.png（種類の番号を色にした画像。経緯度は edo_hongo と同じ）
      plateau-raw/bunkyo/derived/landuse.npy（種類の番号の格子。段階 2 の集計用）
使い方：python3 Tools/edo/classify_edo.py
"""

import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, DERIVED, OUT_DIR  # noqa: E402

# 種類の番号（画面・集計で共通）
OTHER, BUKE, JISHA, MACHI, ROAD, WATER, GREEN = 0, 1, 2, 3, 4, 5, 6
NAMES = {OTHER: "その他", BUKE: "武家地", JISHA: "寺社", MACHI: "町屋", ROAD: "道", WATER: "水", GREEN: "緑地"}
# 表示の色（RGBA）。切絵図の凡例の色に寄せ、透けるようにする
COLORS = {OTHER: (0, 0, 0, 0), BUKE: (250, 250, 250, 200), JISHA: (214, 50, 40, 200), MACHI: (110, 110, 110, 200),
          ROAD: (235, 190, 40, 170), WATER: (40, 110, 220, 200), GREEN: (40, 140, 70, 200)}
SMALL_PX = 15000     # 小さな区画（1.5 万画素＝約 1.4ha 未満）だけ、周りの色で寺社の枠を直す
RING_RED = 0.6
INK_HALO = 3
WIN = 15
FLAT_STD = 10.0     # 色むらのしきい値（明るさの標準偏差）
CREST_PX = 6000     # 家紋の大きさの上限（約 6,000 画素）
SPECK_PX = 300      # これより小さい灰・白の点は、周りに合わせる
RED_SHARE = 0.3
# 集計から外す所（「その他」にする）。監査 1 の軽-2：西の縁に重なる隣の図の題の札（黄色く、「道」と読まれていた）。
# 頂点は（緯度, 経度）。2026-11-17 に元の画像を見て手で囲んだ
MASKS = [
    ("隣の図の題の札（西の縁）", [(35.70867, 139.75200), (35.70854, 139.75273), (35.70656, 139.75209), (35.70651, 139.75200)]),
]


def classify_pixels(rgb):
    r, g, b = (rgb[..., i].astype(np.int32) for i in range(3))
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    lum = (r * 3 + g * 6 + b) / 10
    sat = mx - mn
    out = np.full(r.shape, OTHER, np.uint8)
    ink = lum < 105
    red = (r - g > 55) & (r > 120) & (r - b > 60)
    yellow = (r > 150) & (g > 115) & (r - b > 95) & ~red & (g - b > 60)
    green = (g >= r - 5) & (g - b > 10) & (lum < 150) & ~ink
    green |= (g > r) & (g - b > 15) & (lum < 170)
    blue = (b > r + 15) & (b > g - 5) & (lum < 200)
    gray = (sat < 60) & (lum >= 105) & (lum < 200) & ~yellow
    white = (lum >= 195) & (r - b < 95) & ~yellow
    out[white] = BUKE
    out[gray] = MACHI
    out[yellow] = ROAD
    out[green] = GREEN
    out[blue] = WATER
    out[red] = JISHA
    out[ink] = OTHER
    return out


def flat_mask(rgb):
    """色むらの小さい画素（5×5 の明るさの標準偏差が FLAT_STD 未満）。文字のにじみを数えないため。"""
    lum = rgb[..., :3].astype(np.float32) @ np.array([0.3, 0.6, 0.1], np.float32)
    m = ndimage.uniform_filter(lum, 5)
    v = ndimage.uniform_filter(lum * lum, 5) - m * m
    return np.sqrt(np.maximum(v, 0)) < FLAT_STD


def _fix_small(cls, target, area_max, ring_cls, share, iters, exclude=()):
    """target の小さな塊のうち、周りの輪で ring_cls が share 以上のものを ring_cls にする。"""
    lab, n = ndimage.label(cls == target)
    if n == 0:
        return cls
    area = np.bincount(lab.ravel(), minlength=n + 1)
    objs = ndimage.find_objects(lab)
    out = cls.copy()
    for i in range(1, n + 1):
        if area[i] >= area_max or objs[i - 1] is None:
            continue
        sl = objs[i - 1]
        y0, y1 = max(sl[0].start - iters, 0), min(sl[0].stop + iters, cls.shape[0])
        x0, x1 = max(sl[1].start - iters, 0), min(sl[1].stop + iters, cls.shape[1])
        m = lab[y0:y1, x0:x1] == i
        ring = ndimage.binary_dilation(m, iterations=iters) & ~m
        rc = cls[y0:y1, x0:x1][ring]
        rc = rc[~np.isin(rc, (OTHER,) + tuple(exclude))]
        if rc.size and (rc == ring_cls).mean() >= share:
            out[y0:y1, x0:x1][m] = ring_cls
    return out


def regions(px, alpha, flat):
    """近く（WIN 画素四方）の色の多数決で、文字・線を周りの色で埋める。"""
    near_ink = ndimage.distance_transform_edt(px != OTHER) <= INK_HALO
    # 白・灰は文字のにじみと紛れるので、墨の近くと色むらの大きい所を数えない。
    # 赤・黄・青・緑は細い帯（寺社の枠・細い道・堀）が多く、両側に墨の線があるので、そのまま数える
    # 道（黄）は文字の周りの黄ばみと紛れるので、墨から 1 画素より離れた所だけ数える
    ink_d = ndimage.distance_transform_edt(px != OTHER)
    vivid = np.isin(px, (JISHA, WATER, GREEN)) | ((px == ROAD) & (ink_d > 1))
    valid = (alpha > 0) & (vivid | (np.isin(px, (BUKE, MACHI)) & ~near_ink & flat))
    dens = np.stack([ndimage.uniform_filter(((px == k) & valid).astype(np.float32), WIN) for k in range(7)])
    dens[OTHER] = 0
    cls = dens.argmax(axis=0).astype(np.uint8)
    tot = dens.sum(axis=0)
    cls[tot <= 0] = OTHER
    # 寺社の赤は細い枠のことが多いので、近くの 3 割が赤なら寺社にする
    cls[(dens[JISHA] >= RED_SHARE * tot) & (tot > 0)] = JISHA
    # 道は細い線も多いので、画素の判定を優先する
    cls[(px == ROAD) & (ink_d > 1)] = ROAD
    # 残った「その他」（太い文字の真ん中など）は、いちばん近い種類で埋める
    hole = (cls == OTHER) & (alpha > 0)
    if hole.any():
        idx = ndimage.distance_transform_edt(hole, return_distances=False, return_indices=True)
        cls = cls[tuple(idx)]
    # 寺社の名前の白い枠 → 寺社。家紋（白に囲まれた小さな赤）→ 武家地
    cls = _fix_small(cls, BUKE, SMALL_PX, JISHA, RING_RED, 6, exclude=(ROAD,))
    cls = _fix_small(cls, JISHA, CREST_PX, BUKE, 0.8, 8)
    # 文字の間に残った小さな灰色の点 → 周りの種類
    for k in (MACHI, BUKE):
        other = BUKE if k == MACHI else MACHI
        cls = _fix_small(cls, k, SPECK_PX, other, 0.5, 3, exclude=(ROAD,))
    cls[alpha == 0] = OTHER
    return cls


def mask_polygons(shape):
    """MASKS（隣の図の題の札など）を画素の真偽にする。画素の中心で判定する。"""
    from skimage.draw import polygon as skpoly
    h, w = shape
    b = COURSE_BBOX
    m = np.zeros(shape, bool)
    for _, ring in MASKS:
        xs = [(lo - b["west"]) / (b["east"] - b["west"]) * w - 0.5 for _, lo in ring]
        ys = [(b["north"] - la) / (b["north"] - b["south"]) * h - 0.5 for la, _ in ring]
        rr, cc = skpoly(ys, xs, shape)
        m[rr, cc] = True
    return m


def classify(rgba):
    rgb, alpha = rgba[..., :3], rgba[..., 3]
    px = classify_pixels(rgb)
    px[alpha == 0] = OTHER
    cls = regions(px, alpha, flat_mask(rgb))
    cls[mask_polygons(cls.shape)] = OTHER
    return cls


def main():
    rgba = np.asarray(Image.open(os.path.join(DERIVED, "edo_hongo.png")).convert("RGBA"))
    cls = classify(rgba)
    os.makedirs(DERIVED, exist_ok=True)
    np.save(os.path.join(DERIVED, "landuse.npy"), cls)
    pal = np.zeros((7, 4), np.uint8)
    for k, c in COLORS.items():
        pal[k] = c
    Image.fromarray(pal[cls], "RGBA").save(os.path.join(OUT_DIR, "landuse.png"), optimize=True)
    tot = cls.size
    for k, v in NAMES.items():
        print(f"{v}: {(cls == k).sum() / tot * 100:.1f}%")


if __name__ == "__main__":
    main()
