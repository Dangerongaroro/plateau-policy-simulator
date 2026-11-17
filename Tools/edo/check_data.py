"""段階 1・2 の出力を確かめる。

1. 件数・範囲・欠けの有無・四隅の座標の一致（edo.json・terrain.json・roads.json と COURSE_BBOX）
2. 作り直して同じになるか（--rebuild：一時フォルダーにスクリプトを走らせ、本物の出力・文書とハッシュを比べる。本物は上書きしない）
3. 地形と切絵図を重ねた確認画像（--image <path>）

使い方：
    python3 Tools/edo/check_data.py
    python3 Tools/edo/check_data.py --rebuild
    python3 Tools/edo/check_data.py --image /path/to/overlay.png
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, DERIVED, OUT_DIR, ROOT  # noqa: E402

FILES = ["edo.json", "edo_hongo.webp", "edo_bunkyo_small.webp", "roads_bunkyo_small.webp",
         "terrain.bin", "terrain.json", "buildings.json", "roads.json", "zoning.json", "landuse.png",
         "numbers.json", "narrow_roads.png"]
SCRIPTS = ["build_edo_crop.py", "build_terrain.py", "build_buildings.py", "classify_edo.py", "build_numbers.py"]
errors = []


def check(cond, msg):
    print(("OK   " if cond else "NG   ") + msg)
    if not cond:
        errors.append(msg)


def load(name):
    with open(os.path.join(OUT_DIR, name), encoding="utf-8") as f:
        return json.load(f)


def basic():
    for f in FILES:
        check(os.path.exists(os.path.join(OUT_DIR, f)), f"ファイルがある：{f}")
    edo = load("edo.json")["hongo"]
    for k in ("north", "south", "east", "west"):
        check(abs(edo[k] - COURSE_BBOX[k]) < 1e-9, f"edo_hongo の四隅がコースの範囲と同じ：{k}")
    im = Image.open(os.path.join(OUT_DIR, "edo_hongo.webp"))
    check(im.size == (edo["width"], edo["height"]), f"edo_hongo.webp の大きさ {im.size} が edo.json と同じ")
    lu = Image.open(os.path.join(OUT_DIR, "landuse.png"))
    check(lu.size == im.size, "landuse.png の大きさが edo_hongo と同じ")
    t = load("terrain.json")
    check(t["south"] <= COURSE_BBOX["south"] and t["north"] >= COURSE_BBOX["north"]
          and t["west"] <= COURSE_BBOX["west"] and t["east"] >= COURSE_BBOX["east"], "地形の格子がコースの範囲を含む")
    a = np.fromfile(os.path.join(OUT_DIR, "terrain.bin"), dtype="<i2")
    check(a.size == t["width"] * t["height"], f"terrain.bin の個数 {a.size} = {t['width']}×{t['height']}")
    check(-500 <= a.min() and a.max() <= 4000, f"標高が -5〜40m に収まる（{a.min() / 100}〜{a.max() / 100}m）")
    b = load("buildings.json")
    check(b["count"] == len(b["buildings"]) and b["count"] > 3000, f"建物 {b['count']} 棟")
    nh = sum(1 for x in b["buildings"] if x["h"] is None)
    print(f"     高さのない建物 {nh} 棟、用途「不明」{sum(1 for x in b['buildings'] if x['use'] == '不明')} 棟")
    pad = 0.0006
    check(all(COURSE_BBOX["south"] - pad <= x["lat"] <= COURSE_BBOX["north"] + pad
              and COURSE_BBOX["west"] - pad <= x["lon"] <= COURSE_BBOX["east"] + pad for x in b["buildings"]),
          "建物の中心がコースの範囲（＋約 50m）に収まる")
    meshes = sorted({x["mesh"] for x in b["buildings"]})
    check(meshes == ["53394640", "53394641", "53394650", "53394651"], f"4 つのメッシュの建物がある：{meshes}")
    r = load("roads.json")
    check(r["count"] > 500 and 0 < r["under4mM"] < r["centerlineM"], f"道路 {r['count']} 区間、中心線 {r['centerlineM']}m")
    z = load("zoning.json")["features"]
    check(any(f["kind"] == "fire" and f["code"] == "24" for f in z), "防火地域がある")
    check(any(f["kind"] == "fire" and f["code"] == "25" for f in z), "準防火地域がある")
    n = load("numbers.json")
    check(all(m["values"]["buke"] is not None and m["values"]["machi"] is not None for m in n["metrics"]), "数のカードの値に欠けがない")
    total = sum(os.path.getsize(os.path.join(OUT_DIR, f)) for f in os.listdir(OUT_DIR))
    check(total <= 15e6, f"出力の合計 {total / 1e6:.1f}MB（15MB 以下）")


DOC_FILES = ["numbers.md", "classify-check.md"]


def digest(out_dir, docs_dir):
    d = {f: hashlib.sha256(open(os.path.join(out_dir, f), "rb").read()).hexdigest() for f in FILES}
    d.update({f: hashlib.sha256(open(os.path.join(docs_dir, f), "rb").read()).hexdigest() for f in DOC_FILES})
    return d


def rebuild():
    """一時フォルダーに中間データ・出力・文書を作り直し、本物と比べる（本物は上書きしない。監査 1 の軽-10）。"""
    import tempfile
    tmp = tempfile.mkdtemp(prefix="edo-rebuild-")
    env = dict(os.environ, EDO_OUT_DIR=os.path.join(tmp, "data"), EDO_DERIVED_DIR=os.path.join(tmp, "derived"),
               EDO_DOCS_OUT=os.path.join(tmp, "docs"))
    for d in ("data", "derived", "docs"):
        os.makedirs(os.path.join(tmp, d))
    for s in SCRIPTS:
        subprocess.run([sys.executable, os.path.join(ROOT, "Tools", "edo", s)], check=True, stdout=subprocess.DEVNULL, env=env)
    real = digest(OUT_DIR, os.path.join(ROOT, "docs", "edo"))
    new = digest(env["EDO_OUT_DIR"], env["EDO_DOCS_OUT"])
    for f in FILES + DOC_FILES:
        check(real[f] == new[f], f"作り直して同じ：{f}")
    print(f"     一時フォルダー：{tmp}")


def overlay_image(path):
    """地形の陰影と等高線（1m）に、切絵図を半分透かして重ねる。"""
    t = load("terrain.json")
    h = np.fromfile(os.path.join(OUT_DIR, "terrain.bin"), dtype="<i2").reshape(t["height"], t["width"]) / 100.0
    edo = Image.open(os.path.join(DERIVED, "edo_hongo.png")).convert("RGB")
    W, H = edo.size
    xs = (COURSE_BBOX["west"] - t["west"]) / (t["east"] - t["west"]) * (t["width"] - 1)
    xe = (COURSE_BBOX["east"] - t["west"]) / (t["east"] - t["west"]) * (t["width"] - 1)
    ys = (t["north"] - COURSE_BBOX["north"]) / (t["north"] - t["south"]) * (t["height"] - 1)
    ye = (t["north"] - COURSE_BBOX["south"]) / (t["north"] - t["south"]) * (t["height"] - 1)
    gx = np.linspace(xs, xe, W).round().astype(int)
    gy = np.linspace(ys, ye, H).round().astype(int)
    hh = h[gy][:, gx]
    dy, dx = np.gradient(hh)
    shade = np.clip(0.6 + (dx - dy) * 0.25, 0, 1)
    norm = (hh - hh.min()) / (hh.max() - hh.min())
    base = np.stack([shade * (0.3 + 0.7 * norm), shade * (0.5 + 0.3 * norm), shade * (0.9 - 0.6 * norm)], -1)
    contour = (np.floor(hh) != np.floor(np.roll(hh, 1, 0))) | (np.floor(hh) != np.floor(np.roll(hh, 1, 1)))
    base[contour] = 0
    terr = Image.fromarray((base * 255).astype(np.uint8))
    Image.blend(terr, edo, 0.45).save(path)
    print("確認画像：", path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rebuild", action="store_true")
    ap.add_argument("--image")
    a = ap.parse_args()
    basic()
    if a.rebuild:
        rebuild()
    if a.image:
        overlay_image(a.image)
    if errors:
        print(f"NG {len(errors)} 件")
        sys.exit(1)
    print("すべて OK")


if __name__ == "__main__":
    main()
