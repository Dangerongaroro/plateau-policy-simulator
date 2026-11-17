"""色の読み取りの当たり具合を確かめるための、くじで選んだ 200 点の見本の画像を作る。

- 点はコースの範囲（edo_hongo.png）から、乱数の種 SEED で選ぶ（何度走らせても同じ点）。
- 見本は元の切絵図だけを切り出す（読み取りの結果は見せない。ラベルを付ける人が結果に引きずられないため）。
- 1 枚に 25 点（5×5）。各点の周り 160 画素（約 155m）を切り出し、中心に水色の十字を描く。
出力：docs/edo/classify-check/points.json（EDO_CHECK_STRATA=1 で、読み取りが灰色・赤の画素から 30 点ずつ。環境変数 EDO_CHECK_SEED・EDO_CHECK_N・EDO_CHECK_NAME で、別の組を作れる）（点の番号と画素の位置）、sheets/sheet_XX.png（Git に入れない作業用）
使い方：python3 Tools/edo/make_check_sheets.py <出力先のフォルダ>
"""

import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import DERIVED, OUT_DIR, ROOT  # noqa: E402

SEED = int(os.environ.get("EDO_CHECK_SEED", 20261117))
N = int(os.environ.get("EDO_CHECK_N", 200))
NAME = os.environ.get("EDO_CHECK_NAME", "points")
CTX = 160
CELL = 200
PER = 25


def strata_points():
    """読み取りが町屋（灰色）・寺社（赤）の画素から 30 点ずつ（監査 1 の中-3：読み取りの正しさを測る）。"""
    cls = np.load(os.path.join(DERIVED, "landuse.npy"))
    rng = np.random.default_rng(SEED)
    out = []
    for k in (3, 2):  # 町屋・寺社（classify_edo.py の番号）
        ys, xs = np.nonzero(cls == k)
        idx = rng.choice(len(xs), 30, replace=False)
        out += [(int(xs[i]), int(ys[i])) for i in idx]
    order = rng.permutation(len(out))  # ラベルを付ける人に種類の順が分からないよう混ぜる
    return [{"no": j + 1, "x": out[i][0], "y": out[i][1]} for j, i in enumerate(order)]


def points(w, h):
    if os.environ.get("EDO_CHECK_STRATA") == "1":
        return strata_points()
    rng = np.random.default_rng(SEED)
    xs = rng.integers(0, w, N)
    ys = rng.integers(0, h, N)
    return [{"no": i + 1, "x": int(x), "y": int(y)} for i, (x, y) in enumerate(zip(xs, ys))]


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    img = Image.open(os.path.join(DERIVED, "edo_hongo.png")).convert("RGB")
    w, h = img.size
    pts = points(w, h)
    pdir = os.path.join(ROOT, "docs", "edo", "classify-check")
    os.makedirs(pdir, exist_ok=True)
    with open(os.path.join(pdir, f"{NAME}.json"), "w", encoding="utf-8") as f:
        json.dump({"seed": SEED, "width": w, "height": h, "points": pts}, f, ensure_ascii=False, indent=1)
    pad = Image.new("RGB", (w + CTX, h + CTX), (40, 40, 40))
    pad.paste(img, (CTX // 2, CTX // 2))
    for s in range(0, N, PER):
        sheet = Image.new("RGB", (CELL * 5, CELL * 5 + 0), (255, 255, 255))
        d = ImageDraw.Draw(sheet)
        for k, p in enumerate(pts[s:s + PER]):
            c = pad.crop((p["x"], p["y"], p["x"] + CTX, p["y"] + CTX)).resize((CELL - 8, CELL - 24), Image.LANCZOS)
            ox, oy = (k % 5) * CELL + 4, (k // 5) * CELL + 20
            sheet.paste(c, (ox, oy))
            cx, cy = ox + (CELL - 8) // 2, oy + (CELL - 24) // 2
            for a, b in (((cx - 18, cy), (cx - 5, cy)), ((cx + 5, cy), (cx + 18, cy)),
                         ((cx, cy - 18), (cx, cy - 5)), ((cx, cy + 5), (cx, cy + 18))):
                d.line([a, b], fill=(0, 200, 255), width=3)
            d.text((ox, oy - 17), f"#{p['no']}", fill=(0, 0, 0))
        sheet.save(os.path.join(out, f"sheet_{s // PER + 1:02d}.png"))
    print(f"{N} 点、{(N + PER - 1) // PER} 枚")


if __name__ == "__main__":
    main()
