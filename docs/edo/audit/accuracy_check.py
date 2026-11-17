"""監査用：色の読み取りの一致率を、ラベルと landuse.npy から計算し直す。種類ごとの「読み取りの正しさ」（読み取りがその種類だった点のうち、
ラベルも同じだった割合）と、一致率の 95% の幅（Wilson）も出す。
使い方：python3 -I docs/edo/audit/accuracy_check.py
"""
import json, math, os
import numpy as np
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
CC = os.path.join(ROOT, "docs", "edo", "classify-check")
cls = np.load(os.path.join(os.environ.get("EDO_RAW_DIR", "/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo"), "derived", "landuse.npy"))
N = ["その他", "武家地", "寺社", "町屋", "道", "水", "緑地"]
def wilson(k, n, z=1.96):
    p = k / n; c = (p + z * z / (2 * n)) / (1 + z * z / n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return round((c - h) * 100, 1), round((c + h) * 100, 1)
for pf, lf in (("points.json", "labels.json"), ("holdout.json", "holdout_labels.json")):
    pts = json.load(open(os.path.join(CC, pf)))["points"]; lab = json.load(open(os.path.join(CC, lf)))["labels"]
    t = [lab[str(p["no"])] for p in pts]; q = [N[cls[p["y"], p["x"]]] for p in pts]
    k = sum(a == b for a, b in zip(t, q)); n = len(t)
    print(f"{pf}: {k}/{n} = {k / n * 100:.1f}%  95%の幅 {wilson(k, n)}")
    for c in ("武家地", "町屋", "寺社", "道"):
        tp = sum(a == c and b == c for a, b in zip(t, q)); pp = sum(b == c for b in q); ll = sum(a == c for a in t)
        print(f"   {c}: ラベル {ll} 点のうち当たり {tp}（{tp / ll * 100 if ll else 0:.0f}%）／ 読み取り {pp} 点のうち正しい {tp}（{tp / pp * 100 if pp else 0:.0f}%）")
    # 灰色（町屋）と読んだ点の周りの図の字は確かめられないので、件数だけ
    print("   点が画像の縁から 20 画素以内：", sum(p["x"] < 20 or p["y"] < 20 or p["x"] > cls.shape[1] - 21 or p["y"] > cls.shape[0] - 21 for p in pts))
