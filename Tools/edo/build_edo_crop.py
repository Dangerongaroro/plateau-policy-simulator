"""切絵図の画像（edo_bunkyo.png、Web メルカトル）を、コースの範囲で切り抜いて WebP にする。

- edo_hongo.webp：コースの範囲。緯度方向を等間隔（経緯度の矩形）に並べ直すので、
  Cesium の SingleTileImageryProvider に四隅の経緯度を渡すだけで、元のタイルと同じ位置に重なる。
- edo_bunkyo_small.webp・roads_bunkyo_small.webp：文京区全体（導入の 2D の場面）。4 分の 1 に縮める。

入力（読むだけ）：UnityProject/Assets/EdoMap/Resources/edo_bunkyo.png・roads_bunkyo.png・edo_overlay.json
使い方：python3 Tools/edo/build_edo_crop.py
"""

import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, DERIVED, EDO_DIR, OUT_DIR, ZOOM, edo_meta, tile_xy, write_json  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
WEBP_Q = 82


def to_px(lat, lon, meta):
    """緯度経度 → edo_bunkyo.png の画素座標（小数）。"""
    x0, y0 = tile_xy(meta["north"], meta["west"], ZOOM)
    x, y = tile_xy(lat, lon, ZOOM)
    return (x - x0) * 256, (y - y0) * 256


def crop_equirect(img, bbox, meta):
    """bbox を、経緯度で等間隔の画素に並べ直して切り抜く（最近傍。画素の色を混ぜない）。"""
    xa, yn = to_px(bbox["north"], bbox["west"], meta)
    xb, ys = to_px(bbox["south"], bbox["east"], meta)
    w = int(round(xb - xa))
    h = int(round(ys - yn))
    # 各行の中心の緯度 → 元画像の行
    lats = bbox["north"] - (np.arange(h) + 0.5) * (bbox["north"] - bbox["south"]) / h
    rows = np.array([to_px(la, bbox["west"], meta)[1] for la in lats])
    lons = bbox["west"] + (np.arange(w) + 0.5) * (bbox["east"] - bbox["west"]) / w
    cols = np.array([to_px(bbox["north"], lo, meta)[0] for lo in lons])
    a = np.asarray(img)
    ri = np.clip(np.floor(rows).astype(int), 0, a.shape[0] - 1)
    ci = np.clip(np.floor(cols).astype(int), 0, a.shape[1] - 1)
    return Image.fromarray(a[ri][:, ci]), w, h


def main():
    meta = edo_meta()
    edo = Image.open(os.path.join(EDO_DIR, "edo_bunkyo.png")).convert("RGBA")
    assert edo.size == (meta["width"], meta["height"]), "edo_overlay.json と画像の大きさが合いません"

    crop, w, h = crop_equirect(edo, COURSE_BBOX, meta)
    os.makedirs(OUT_DIR, exist_ok=True)
    crop.save(os.path.join(OUT_DIR, "edo_hongo.webp"), "WEBP", quality=WEBP_Q, method=6)
    # 段階 2 の色の読み取りは、圧縮で色が変わらない PNG を使う（plateau-raw/bunkyo/derived/ に置く。画面には出さない）
    os.makedirs(DERIVED, exist_ok=True)
    crop.save(os.path.join(DERIVED, "edo_hongo.png"), optimize=True)

    small = edo.resize((meta["width"] // 4, meta["height"] // 4), Image.LANCZOS)
    small.save(os.path.join(OUT_DIR, "edo_bunkyo_small.webp"), "WEBP", quality=75, method=6)
    roads = Image.open(os.path.join(EDO_DIR, "roads_bunkyo.png")).convert("RGBA")
    roads.resize((meta["width"] // 4, meta["height"] // 4), Image.LANCZOS).save(
        os.path.join(OUT_DIR, "roads_bunkyo_small.webp"), "WEBP", quality=80, method=6)

    write_json(os.path.join(OUT_DIR, "edo.json"), {
        "hongo": {**COURSE_BBOX, "width": w, "height": h, "file": "edo_hongo.webp",
                  "note": "経緯度で等間隔に並べ直した切り抜き（最近傍）"},
        "bunkyo": {k: meta[k] for k in ("north", "south", "east", "west")} | {
            "width": meta["width"] // 4, "height": meta["height"] // 4,
            "file": "edo_bunkyo_small.webp", "roads": "roads_bunkyo_small.webp",
            "projection": "Web メルカトル（ズーム 17 のタイルを縮小）"},
        "source": meta["edo_source"],
        "sheets": meta["edo_sheets"],
        "roads_source": meta["roads_source"],
    })
    print(f"edo_hongo: {w}x{h}px")


if __name__ == "__main__":
    main()
