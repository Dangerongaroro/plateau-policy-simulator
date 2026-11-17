"""PLATEAU の建物（bldg）・道路（tran）・都市計画（urf）から、コースの範囲の値を出す。

入力（読むだけ）：plateau-raw/bunkyo/{bldg,tran,urf}/
出力：
  web-edo/public/data/buildings.json  建物ごとの足元の中心・高さ・階数・用途・耐火の種類・足元の面積
  web-edo/public/data/roads.json      道路の面ごとの幅（距離変換で求めた中央値）と、幅の格子の要約
  web-edo/public/data/zoning.json     防火地域・準防火地域・用途地域の多角形（コースの範囲にかかるもの）
  plateau-raw/bunkyo/derived/footprints.json  建物の足元の多角形（段階 2 の集計用。Git に入れない）
  plateau-raw/bunkyo/derived/roadwidth.npz     道路の幅の格子（段階 2 の集計用）

足元：lod0RoofEdge（屋根の外形を地面に投影した面）。PLATEAU の文京区には lod0FootPrint がないため。
道路の幅：LOD1 の道路の面（tran:lod1MultiSurface）を 0.5m の格子に塗り、各画素から道の外までの距離を測る。
  道の面を細線化した中心線の画素で、幅 = 2 × 距離 とする。
  メッシュ 53394650 には LOD2 の車道・歩道の面がないので、4 つのメッシュで同じ方法（LOD1）にそろえた。

使い方：python3 Tools/edo/build_buildings.py
"""

import glob
import json
import math
import os
import sys
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from skimage.morphology import skeletonize

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import COURSE_BBOX, DERIVED, OUT_DIR, RAW_DIR, local_m, write_json  # noqa: E402

NS = {
    "gml": "http://www.opengis.net/gml",
    "bldg": "http://www.opengis.net/citygml/building/2.0",
    "tran": "http://www.opengis.net/citygml/transportation/2.0",
    "urf": "https://www.geospatial.jp/iur/urf/3.2",
    "uro": "https://www.geospatial.jp/iur/uro/3.2",
    "core": "http://www.opengis.net/citygml/2.0",
}
G = "{%s}" % NS["gml"]
ROAD_PX_M = 0.5
LAT0 = (COURSE_BBOX["south"] + COURSE_BBOX["north"]) / 2
LON0 = (COURSE_BBOX["west"] + COURSE_BBOX["east"]) / 2

USAGE = {"401": "業務施設", "402": "商業施設", "403": "宿泊施設", "404": "商業系複合施設", "411": "住宅", "412": "共同住宅",
         "413": "店舗等併用住宅", "414": "店舗等併用共同住宅", "415": "作業所併用住宅", "421": "官公庁施設", "422": "文教厚生施設",
         "431": "運輸倉庫施設", "441": "工場", "451": "農林漁業用施設", "452": "供給処理施設", "453": "防衛施設", "454": "その他", "461": "不明"}
FIREPROOF = {"1001": "耐火", "1002": "準耐火造", "1003": "その他", "1011": "不明"}
ZONE = {"1": "第1種低層住居専用地域", "2": "第2種低層住居専用地域", "3": "第1種中高層住居専用地域", "4": "第2種中高層住居専用地域",
        "5": "第1種住居地域", "6": "第2種住居地域", "7": "準住居地域", "9": "近隣商業地域", "10": "商業地域", "11": "準工業地域",
        "24": "防火地域", "25": "準防火地域"}


def in_bbox(lat, lon, bb=COURSE_BBOX, pad=0.0):
    return bb["south"] - pad <= lat <= bb["north"] + pad and bb["west"] - pad <= lon <= bb["east"] + pad


def ring(poslist):
    v = [float(t) for t in poslist.split()]
    return [(v[i], v[i + 1]) for i in range(0, len(v), 3)]


def area_centroid(r):
    """緯度経度の輪 → 面積 [m2]・中心（緯度, 経度）。"""
    pts = [local_m(la, lo, LAT0, LON0) for la, lo in r]
    a = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(pts, pts[1:] + pts[:1]):
        c = x1 * y2 - x2 * y1
        a += c
        cx += (x1 + x2) * c
        cy += (y1 + y2) * c
    a *= 0.5
    if abs(a) < 1e-9:
        la = sum(p[0] for p in r) / len(r)
        lo = sum(p[1] for p in r) / len(r)
        return 0.0, la, lo
    cx /= 6 * a
    cy /= 6 * a
    ky = math.pi / 180 * 6378137.0
    kx = ky * math.cos(math.radians(LAT0))
    return abs(a), LAT0 + cy / ky, LON0 + cx / kx


def text(el, path):
    e = el.find(path, NS)
    return e.text.strip() if e is not None and e.text else None


def parse_buildings():
    out, fps = [], {}
    for path in sorted(glob.glob(os.path.join(RAW_DIR, "bldg", "*_bldg_6697_op.gml"))):
        mesh = os.path.basename(path).split("_")[0]
        for _, el in ET.iterparse(path):
            if el.tag != "{%s}Building" % NS["bldg"]:
                continue
            gid = el.get(G + "id")
            rings = [ring(p.text) for p in el.findall("bldg:lod0RoofEdge//gml:exterior//gml:posList", NS)]
            area = 0.0
            wsum_la = wsum_lo = 0.0
            for r in rings:
                a, la, lo = area_centroid(r)
                area += a
                wsum_la += a * la
                wsum_lo += a * lo
            if not rings or area <= 0:
                el.clear()
                continue
            clat, clon = wsum_la / area, wsum_lo / area
            if in_bbox(clat, clon, pad=0.0005):
                h = text(el, "bldg:measuredHeight")
                st = text(el, "bldg:storeysAboveGround")
                b = {
                    "id": text(el, "uro:buildingIDAttribute/uro:BuildingIDAttribute/uro:buildingID") or gid,
                    "lat": round(clat, 7), "lon": round(clon, 7),
                    "h": float(h) if h and float(h) > 0 else None,
                    "st": int(st) if st and int(st) > 0 and int(st) < 9999 else None,
                    "use": USAGE.get(text(el, "bldg:usage") or "", None),
                    "fire": FIREPROOF.get(text(el, ".//uro:fireproofStructureType") or "", None),
                    "area": round(area, 1),
                    "lod2": el.find("bldg:lod2Solid", NS) is not None,
                    "mesh": mesh,
                }
                out.append(b)
                fps[b["id"]] = [[[round(la, 7), round(lo, 7)] for la, lo in r] for r in rings]
            el.clear()
    out.sort(key=lambda b: b["id"])
    return out, fps


def parse_roads():
    polys = []
    for path in sorted(glob.glob(os.path.join(RAW_DIR, "tran", "*_tran_6697_op.gml"))):
        for _, el in ET.iterparse(path):
            if el.tag != "{%s}Road" % NS["tran"]:
                continue
            for poly in el.findall("tran:lod1MultiSurface//gml:Polygon", NS):
                ext = poly.find("gml:exterior//gml:posList", NS)
                holes = [ring(p.text) for p in poly.findall("gml:interior//gml:posList", NS)]
                if ext is not None:
                    polys.append({"id": el.get(G + "id"), "ext": ring(ext.text), "holes": holes})
            el.clear()
    return polys


def road_grid(polys):
    """道路の面を 0.5m の格子に塗り、中心線の画素での幅 [m] を返す。"""
    bb = COURSE_BBOX
    w_m, _ = local_m(bb["south"], bb["east"], bb["south"], bb["west"])
    _, h_m = local_m(bb["north"], bb["west"], bb["south"], bb["west"])
    W, H = int(math.ceil(w_m / ROAD_PX_M)), int(math.ceil(h_m / ROAD_PX_M))
    pad = 40  # 範囲の外の道も塗る（縁で幅が小さく出ないように）
    img = Image.new("L", (W + 2 * pad, H + 2 * pad), 0)
    lab = Image.new("I", (W + 2 * pad, H + 2 * pad), 0)
    d, dl = ImageDraw.Draw(img), ImageDraw.Draw(lab)

    def px(r):
        o = []
        for la, lo in r:
            x, y = local_m(la, lo, bb["north"], bb["west"])
            o.append((x / ROAD_PX_M + pad, -y / ROAD_PX_M + pad))
        return o

    for i, p in enumerate(polys, start=1):
        d.polygon(px(p["ext"]), fill=255)
        dl.polygon(px(p["ext"]), fill=i)
        for hr in p["holes"]:
            d.polygon(px(hr), fill=0)
            dl.polygon(px(hr), fill=0)
    road = np.asarray(img) > 0
    labels = np.asarray(lab)
    dist = ndimage.distance_transform_edt(road) * ROAD_PX_M
    # 中心線：道の面を細線化した画素（skimage の skeletonize）
    ridge = skeletonize(road)
    width = np.where(ridge, 2 * dist, 0.0).astype(np.float32)
    sl = (slice(pad, pad + H), slice(pad, pad + W))
    return road[sl], width[sl], labels[sl], W, H


def parse_zoning():
    path = os.path.join(RAW_DIR, "urf", "533946_urf_6697_08_op.gml")
    feats = []
    for _, el in ET.iterparse(path):
        tag = el.tag.split("}")[-1]
        if tag not in ("FirePreventionDistrict", "UseDistrict"):
            continue
        fn = text(el, "urf:function")
        polys = []
        for poly in el.findall(".//gml:Polygon", NS):
            ext = poly.find("gml:exterior//gml:posList", NS)
            if ext is None:
                continue
            r = ring(ext.text)
            if any(in_bbox(la, lo, pad=0.003) for la, lo in r):
                polys.append({"ext": [[round(la, 7), round(lo, 7)] for la, lo in r],
                              "holes": [[[round(la, 7), round(lo, 7)] for la, lo in ring(p.text)]
                                        for p in poly.findall("gml:interior//gml:posList", NS)]})
        if polys:
            feats.append({"kind": "fire" if tag == "FirePreventionDistrict" else "use",
                          "code": fn, "name": ZONE.get(fn or "", fn),
                          "city": text(el, "urf:city"), "polys": polys})
        el.clear()
    feats.sort(key=lambda f: (f["kind"], f["code"] or "", json.dumps(f["polys"][0]["ext"][0])))
    return feats


def main():
    os.makedirs(DERIVED, exist_ok=True)
    blds, fps = parse_buildings()
    write_json(os.path.join(OUT_DIR, "buildings.json"), {
        "source": "3D都市モデル（Project PLATEAU）文京区（2025年度）建築物（bldg）",
        "fields": "id・lat・lon（足元の中心）・h（計測高さ m）・st（地上階数）・use（用途）・fire（耐火の種類）・area（足元の面積 m2）・lod2（LOD2 の形があるか）",
        "count": len(blds), "buildings": blds})
    write_json(os.path.join(DERIVED, "footprints.json"), fps)
    print(f"建物 {len(blds)} 棟")

    polys = parse_roads()
    road, width, labels, W, H = road_grid(polys)
    np.savez_compressed(os.path.join(DERIVED, "roadwidth.npz"), road=road, width=width, pxm=ROAD_PX_M)
    per = []
    for i, p in enumerate(polys, start=1):
        m = (labels == i) & (width > 0)
        if m.sum() < 4:
            continue
        _, la, lo = area_centroid(p["ext"])
        per.append({"id": p["id"], "lat": round(la, 7), "lon": round(lo, 7),
                    "widthM": round(float(np.median(width[m])), 2), "centerPx": int(m.sum())})
    rid = width > 0
    write_json(os.path.join(OUT_DIR, "roads.json"), {
        "source": "3D都市モデル（Project PLATEAU）文京区（2025年度）道路（tran）LOD1",
        "method": "LOD1 の道路の面を 0.5m の格子に塗り、道の外までの距離（距離変換）から中心線の画素の幅 = 2 × 距離 を求めた。区間の幅は、その区間の中心線の画素の幅の中央値",
        "pxM": ROAD_PX_M, "grid": {"width": W, "height": H, **COURSE_BBOX},
        "centerlineM": round(float(rid.sum() * ROAD_PX_M), 1),
        "under4mM": round(float(((width > 0) & (width < 4)).sum() * ROAD_PX_M), 1),
        "count": len(per), "roads": per})
    print(f"道路の面 {len(polys)}、幅を出せた区間 {len(per)}")

    write_json(os.path.join(OUT_DIR, "zoning.json"), {
        "source": "3D都市モデル（Project PLATEAU）文京区（2025年度）都市計画決定情報（urf）",
        "features": parse_zoning()})


if __name__ == "__main__":
    main()
