"""江戸切絵図（尾張屋版）と現代の道路（PLATEAU）を、同じ範囲・同じ解像度の画像にする。

- 江戸切絵図：国立国会図書館所蔵の『江戸切絵図』を、CODH「江戸マップ」が日本版 Map Warper で
  現代の地図に位置合わせしたタイル（https://mapwarper.h-gis.jp/maps/tile/{id}/{z}/{x}/{y}.png）
- 現代の道路：PLATEAU 文京区 2025 の交通（道路）モデル LOD1 の面

どちらも Web メルカトルのタイル座標で描くので、2 枚の画像はピクセル単位で重なる。

使い方（Pillow が必要：pip install pillow）:
    python3 Tools/build_edo_overlay.py Data/plateau_bunkyo/*_tran_*.gml

出力:
    UnityProject/Assets/EdoMap/Resources/edo_bunkyo.png    江戸切絵図をつないだ画像
    UnityProject/Assets/EdoMap/Resources/roads_bunkyo.png  現代の道路（白、それ以外は透明）
    UnityProject/Assets/EdoMap/Resources/edo_overlay.json  画像の四隅の緯度経度と出典
タイルは Data/edo_tiles/ にキャッシュする。
"""

import argparse
import io
import json
import math
import os
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET

from PIL import Image, ImageDraw

# 文京区にかかる尾張屋版の図。後ろのものほど上に重ねる。
# 各図の余白（題箋や凡例）が隣の図を隠しにくいよう、範囲の広い図を下にしている。
SHEETS = [
    (4934, "20", "本郷湯島絵図"),
    (4941, "28", "根岸谷中辺絵図"),
    (4937, "22", "駒込絵図"),
    (4938, "23", "巣鴨絵図"),
    (4929, "15", "小日向絵図"),
    (4909, "06", "駿河台小川町絵図"),
    (4933, "19", "音羽絵図"),
    (4942, "26", "小石川絵図"),
    (4919, "13", "下谷絵図"),
]
TILE_URL = "https://mapwarper.h-gis.jp/maps/tile/{id}/{z}/{x}/{y}.png"
KML_URL = "https://mapwarper.h-gis.jp/maps/{id}.kml"
GML = "http://www.opengis.net/gml"
TRAN = "http://www.opengis.net/citygml/transportation/2.0"
UA = "plateau-policy-simulator (research use)"

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_DIR = os.path.join(ROOT, "UnityProject", "Assets", "EdoMap", "Resources")
CACHE = os.path.join(ROOT, "Data", "edo_tiles")


def tile_xy(lat, lon, z):
    """緯度経度 → タイル座標（小数）。"""
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def tile_latlon(x, y, z):
    n = 2 ** z
    lon = x / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lat, lon


def fetch(url, path=None):
    if path and os.path.exists(path):
        with open(path, "rb") as f:
            return f.read()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
            break
        except Exception as e:  # noqa: BLE001
            if attempt == 2:
                print(f"  失敗: {url} ({e})", file=sys.stderr)
                return None
            time.sleep(2)
    if path:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
    time.sleep(0.05)  # 公開サーバーに負荷をかけすぎない
    return data


def sheet_bounds(map_id):
    kml = fetch(KML_URL.format(id=map_id), os.path.join(CACHE, f"{map_id}.kml")).decode()
    get = lambda k: float(kml.split(f"<{k}>")[1].split("<")[0])
    return get("north"), get("south"), get("east"), get("west")


def road_polygons(paths):
    """LOD1 の道路面を（外周, [穴]）の緯度経度リストで返す。"""
    for path in paths:
        for _, el in ET.iterparse(path):
            if el.tag != f"{{{GML}}}Polygon":
                continue
            rings = []
            for tag in ("exterior", "interior"):
                for ring in el.iter(f"{{{GML}}}{tag}"):
                    pl = ring.find(f".//{{{GML}}}posList")
                    if pl is None:
                        continue
                    v = [float(t) for t in pl.text.split()]
                    rings.append((tag, [(v[i], v[i + 1]) for i in range(0, len(v), 3)]))
            el.clear()
            ext = [r for t, r in rings if t == "exterior"]
            if ext:
                yield ext[0], [r for t, r in rings if t == "interior"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("gml", nargs="+", help="PLATEAU 交通（道路）モデルの GML")
    ap.add_argument("--zoom", type=int, default=17)
    args = ap.parse_args()
    z = args.zoom

    print("道路を読み込み中…")
    polys = [p for p in road_polygons(args.gml) if p[0]]
    lats = [la for ext, _ in polys for la, _ in ext]
    lons = [lo for ext, _ in polys for _, lo in ext]
    print(f"  道路の面 {len(polys)} 個")

    # 範囲は道路データ全体（少し余白をとる）をタイル境界に合わせる
    x0, y0 = tile_xy(max(lats) + 0.001, min(lons) - 0.001, z)
    x1, y1 = tile_xy(min(lats) - 0.001, max(lons) + 0.001, z)
    tx0, ty0, tx1, ty1 = int(x0), int(y0), int(x1) + 1, int(y1) + 1
    W, H = (tx1 - tx0) * 256, (ty1 - ty0) * 256
    print(f"  画像 {W}x{H} px（タイル {tx1 - tx0}x{ty1 - ty0}、ズーム {z}）")

    # 江戸切絵図
    edo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for map_id, no, name in SHEETS:
        n, s, e, w = sheet_bounds(map_id)
        sx0, sy0 = tile_xy(n, w, z)
        sx1, sy1 = tile_xy(s, e, z)
        xs = range(max(tx0, int(sx0)), min(tx1, int(sx1) + 1))
        ys = range(max(ty0, int(sy0)), min(ty1, int(sy1) + 1))
        print(f"{no} {name}: タイル {len(xs) * len(ys)} 枚")
        for ty in ys:
            for tx in xs:
                data = fetch(TILE_URL.format(id=map_id, z=z, x=tx, y=ty),
                             os.path.join(CACHE, str(map_id), str(z), f"{tx}_{ty}.png"))
                if not data:
                    continue
                try:
                    tile = Image.open(io.BytesIO(data)).convert("RGBA")
                except Exception:  # noqa: BLE001
                    continue
                edo.alpha_composite(tile, ((tx - tx0) * 256, (ty - ty0) * 256))

    # 現代の道路
    roads = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(roads)

    def px(ring):
        out = []
        for la, lo in ring:
            x, y = tile_xy(la, lo, z)
            out.append(((x - tx0) * 256, (y - ty0) * 256))
        return out

    for ext, holes in polys:
        draw.polygon(px(ext), fill=255)
        for h in holes:
            draw.polygon(px(h), fill=0)
    road_img = Image.new("RGBA", (W, H), (255, 255, 255, 0))
    road_img.putalpha(roads)

    os.makedirs(OUT_DIR, exist_ok=True)
    edo.save(os.path.join(OUT_DIR, "edo_bunkyo.png"), optimize=True)
    road_img.save(os.path.join(OUT_DIR, "roads_bunkyo.png"), optimize=True)

    north, west = tile_latlon(tx0, ty0, z)
    south, east = tile_latlon(tx1, ty1, z)
    meta = {
        "north": north, "south": south, "east": east, "west": west,
        "zoom": z, "width": W, "height": H,
        "edo_source": "国立国会図書館『江戸切絵図』（尾張屋版）／位置合わせ：CODH 江戸マップ・日本版 Map Warper",
        "edo_sheets": [f"{no} {name}" for _, no, name in SHEETS],
        "roads_source": "PLATEAU 文京区 2025 交通（道路）モデル LOD1",
    }
    with open(os.path.join(OUT_DIR, "edo_overlay.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print("出力:", OUT_DIR)


if __name__ == "__main__":
    main()
