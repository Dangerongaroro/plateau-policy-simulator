"""監査用：実装担当のラベル（200 点＋100 点）から、監査の乱数で 40 点を選び、ラベルも読み取りも見せずに切り出す。
監査担当が目でラベルを付け直し、実装担当のラベル・読み取りと比べるため。docs/ の点のファイルは書き換えない。
使い方：python3 -I docs/edo/audit/label_sheets.py <出力先のフォルダ>  → sheet_a.png・sheet_b.png・picked.json
"""
import json, os, sys
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
CC = os.path.join(ROOT, "docs", "edo", "classify-check")
DER = os.path.join(os.environ.get("EDO_RAW_DIR", "/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo"), "derived")
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
pts = [("p", p) for p in json.load(open(os.path.join(CC, "points.json")))["points"]] + \
      [("h", p) for p in json.load(open(os.path.join(CC, "holdout.json")))["points"]]
rng = np.random.default_rng(424242)
pick = [pts[i] for i in rng.choice(len(pts), 40, replace=False)]
img = Image.open(os.path.join(DER, "edo_hongo.png")).convert("RGB")
CTX, CELL = 120, 240
pad = Image.new("RGB", (img.width + CTX, img.height + CTX), (40, 40, 40)); pad.paste(img, (CTX // 2, CTX // 2))
for s, name in ((0, "a"), (20, "b")):
    sh = Image.new("RGB", (CELL * 5, CELL * 4 + 4 * 20), "white"); d = ImageDraw.Draw(sh)
    for k, (_, p) in enumerate(pick[s:s + 20]):
        c = pad.crop((p["x"], p["y"], p["x"] + CTX, p["y"] + CTX)).resize((CELL - 8, CELL - 8), Image.NEAREST)
        ox, oy = (k % 5) * CELL + 4, (k // 5) * (CELL + 20) + 20
        sh.paste(c, (ox, oy)); cx, cy = ox + (CELL - 8) // 2, oy + (CELL - 8) // 2
        for a, b in (((cx - 22, cy), (cx - 6, cy)), ((cx + 6, cy), (cx + 22, cy)), ((cx, cy - 22), (cx, cy - 6)), ((cx, cy + 6), (cx, cy + 22))):
            d.line([a, b], fill=(0, 200, 255), width=3)
        d.text((ox, oy - 16), f"{s + k + 1}", fill=(0, 0, 0))
    sh.save(os.path.join(out, f"sheet_{name}.png"))
json.dump([{"i": i + 1, "set": t, "no": p["no"], "x": p["x"], "y": p["y"]} for i, (t, p) in enumerate(pick)], open(os.path.join(out, "picked.json"), "w"))
print("40 点")
