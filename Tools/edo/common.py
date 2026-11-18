"""Tools/edo の共通の定数と座標の計算。"""

import json
import math
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RAW_DIR = os.environ.get("EDO_RAW_DIR", os.path.join(ROOT, "..", "plateau-raw", "bunkyo"))  # 既定はリポジトリと同じ階層の plateau-raw/bunkyo
# 出力先は環境変数で一時フォルダーに変えられる（check_data.py --rebuild が本物を上書きしないため）
OUT_DIR = os.environ.get("EDO_OUT_DIR", os.path.join(ROOT, "web-edo", "public", "data"))
EDO_DIR = os.path.join(ROOT, "UnityProject", "Assets", "EdoMap", "Resources")  # 読むだけ
DERIVED = os.environ.get("EDO_DERIVED_DIR", os.path.join(RAW_DIR, "derived"))  # 中間データ（Git に入れない）
DOCS_OUT = os.environ.get("EDO_DOCS_OUT", os.path.join(ROOT, "docs", "edo"))  # numbers.md・classify-check.md の出力先

# コースの範囲（計画書 5.2：北緯 35.703〜35.714、東経 139.752〜139.768）。
# 切絵図の切り抜き・地形の格子・建物の集計は、すべてこの範囲で行う。
COURSE_BBOX = {"south": 35.703, "north": 35.714, "west": 139.752, "east": 139.768}

ZOOM = 17
R_EARTH = 6378137.0


def tile_xy(lat, lon, z=ZOOM):
    """緯度経度 → Web メルカトルのタイル座標（小数）。"""
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def tile_latlon(x, y, z=ZOOM):
    n = 2 ** z
    lon = x / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lat, lon


def local_m(lat, lon, lat0, lon0):
    """基準点からの東西・南北の距離 [m]（狭い範囲の近似）。"""
    ky = math.pi / 180 * R_EARTH
    kx = ky * math.cos(math.radians(lat0))
    return (lon - lon0) * kx, (lat - lat0) * ky


def edo_meta():
    with open(os.path.join(EDO_DIR, "edo_overlay.json"), encoding="utf-8") as f:
        return json.load(f)


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        f.write("\n")
