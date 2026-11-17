"""PLATEAU の地形（dem、TIN）を、コースの範囲（＋余白）で約 2m 間隔の格子にする。

入力：plateau-raw/bunkyo/dem/533946_dem_6697_op.gml（読むだけ）
出力：web-edo/public/data/terrain.bin（Int16、リトルエンディアン、cm 単位の標高、北の行から）
      web-edo/public/data/terrain.json（格子の範囲・大きさ・ジオイド高）

高さの扱い
- dem の高さは標高（東京湾平均海面を 0 とする正標高、EPSG:6697 の高さ）。
- Cesium の地形は楕円体高が要るので、画面ではジオイド高 GEOID_N_M を足す。
  GEOID_N_M は国土地理院のジオイド高計算サービス（https://vldb.gsi.go.jp/sokuchi/surveycalc/geoid/calcgh/）で
  北緯 35.7085・東経 139.7600 について 2026-11-17 に求めた値。コースの範囲（約 1.5km）では一定とみなす。
- 三角形の頂点を Delaunay で張り直し、線形に内挿する（元の TIN とほぼ同じ面になる）。

使い方：python3 Tools/edo/build_terrain.py
"""

import os
import re
import struct
import sys

import numpy as np
from scipy.interpolate import LinearNDInterpolator

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, OUT_DIR, RAW_DIR, write_json  # noqa: E402

DEM = os.path.join(RAW_DIR, "dem", "533946_dem_6697_op.gml")
MARGIN_DEG = 0.002          # 約 200m の余白（コースの外の縁が切り立たないように）
STEP_M = 2.0
GEOID_N_M = 36.9846
POS = re.compile(r"<gml:posList>([^<]+)</gml:posList>")


def terrain_bbox():
    b = COURSE_BBOX
    return {"south": b["south"] - MARGIN_DEG, "north": b["north"] + MARGIN_DEG,
            "west": b["west"] - MARGIN_DEG, "east": b["east"] + MARGIN_DEG}


def read_vertices(path, bb):
    pts = {}
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            m = POS.search(line)
            if not m:
                continue
            v = m.group(1).split()
            for i in range(0, 9, 3):
                la, lo = float(v[i]), float(v[i + 1])
                if bb["south"] - 1e-4 <= la <= bb["north"] + 1e-4 and bb["west"] - 1e-4 <= lo <= bb["east"] + 1e-4:
                    pts[(v[i], v[i + 1])] = float(v[i + 2])
    keys = sorted(pts)
    arr = np.array([[float(a), float(b), pts[(a, b)]] for a, b in keys])
    return arr


def main():
    bb = terrain_bbox()
    v = read_vertices(DEM, bb)
    print(f"頂点 {len(v)} 個")
    lat0 = (bb["south"] + bb["north"]) / 2
    dlat = STEP_M / 110950.0
    dlon = STEP_M / (111320.0 * np.cos(np.radians(lat0)))
    nx = int(np.ceil((bb["east"] - bb["west"]) / dlon)) + 1
    ny = int(np.ceil((bb["north"] - bb["south"]) / dlat)) + 1
    lons = np.linspace(bb["west"], bb["east"], nx)
    lats = np.linspace(bb["north"], bb["south"], ny)
    f = LinearNDInterpolator(v[:, 1::-1], v[:, 2])  # (lon, lat)
    LON, LAT = np.meshgrid(lons, lats)
    h = f(LON, LAT)
    missing = int(np.isnan(h).sum())
    if missing:
        # TIN の外（範囲の端）は、いちばん近い値で埋める
        from scipy.ndimage import distance_transform_edt
        idx = distance_transform_edt(np.isnan(h), return_distances=False, return_indices=True)
        h = h[tuple(idx)]
    cm = np.round(h * 100).astype("<i2")
    with open(os.path.join(OUT_DIR, "terrain.bin"), "wb") as fo:
        fo.write(cm.tobytes())
    write_json(os.path.join(OUT_DIR, "terrain.json"), {
        **{k: round(val, 6) for k, val in bb.items()},
        "width": nx, "height": ny, "stepM": STEP_M,
        "format": "Int16 little-endian, cm, row 0 = north, col 0 = west",
        "heightRef": "標高（東京湾平均海面）。楕円体高にするには geoidM を足す",
        "geoidM": GEOID_N_M,
        "minM": round(float(h.min()), 2), "maxM": round(float(h.max()), 2),
        "filledCells": missing,
        "source": "3D都市モデル（Project PLATEAU）文京区（2025年度）地形（dem）",
    })
    print(f"格子 {nx}x{ny}、標高 {h.min():.2f}〜{h.max():.2f}m、埋めた格子 {missing}")


if __name__ == "__main__":
    main()
