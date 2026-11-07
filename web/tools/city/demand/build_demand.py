#!/usr/bin/env python3
"""千代田区（13101）の PLATEAU 建物（CityGML 2025）から、建物ごとのピーク時の歩行者の発生集中量と配送件数を推計する。

使い方（標準ライブラリのみ）:
  python3 -I build_demand.py --gml-dir <GML を置いたディレクトリ> [--download] [--out-dir web/data/city]

  --download を付けると、データカタログ API から千代田区の bldg の GML（全 21 メッシュ・約 2GB）を
  --gml-dir に落とす（既にあるファイルは飛ばす）。GML はリポジトリに置かないこと。

式・原単位・出典は同じディレクトリの README.md と rates.json を参照。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = "https://api.plateau.reearth.io/datacatalog/citygml/13101"

NS = {
    "gml": "http://www.opengis.net/gml",
    "bldg": "http://www.opengis.net/citygml/building/2.0",
    "core": "http://www.opengis.net/citygml/2.0",
    "gen": "http://www.opengis.net/citygml/generics/2.0",
    "uro": "https://www.geospatial.jp/iur/uro/3.2",
    "xAL": "urn:oasis:names:tc:ciq:xsdschema:xAL:2.0",
}
T_BUILDING = "{%s}Building" % NS["bldg"]

# Building_usage.xml（PLATEAU 2025 千代田区 codelists）の名称
USAGE_NAMES = {
    "401": "業務施設", "402": "商業施設", "403": "宿泊施設", "404": "商業系複合施設",
    "411": "住宅", "412": "共同住宅", "413": "店舗等併用住宅", "414": "店舗等併用共同住宅",
    "415": "作業所併用住宅", "421": "官公庁施設", "422": "文教厚生施設", "431": "運輸倉庫施設",
    "441": "工場", "451": "農林漁業用施設", "452": "供給処理施設", "453": "防衛施設",
    "454": "その他", "461": "不明",
}

STOREY_HEIGHT_M = 3.5   # 階数がないときの階高（推定）
MIN_FLOOR_M2_OUT = 100  # これ未満の延床は JSON に出さない（統計には含める）


def download(gml_dir: str) -> None:
    os.makedirs(gml_dir, exist_ok=True)
    with urllib.request.urlopen(CATALOG) as r:
        files = json.load(r)["cities"][0]["files"]["bldg"]
    for f in files:
        dst = os.path.join(gml_dir, os.path.basename(f["url"]))
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            continue
        print("download", f["url"], file=sys.stderr)
        urllib.request.urlretrieve(f["url"], dst + ".part")
        os.replace(dst + ".part", dst)


def ring_area_centroid(poslist: str) -> tuple[float, float, float]:
    """posList（緯度 経度 高さ の並び、EPSG:6697）を局所平面に投影して 面積[m²]・重心(lon, lat) を返す"""
    v = [float(x) for x in poslist.split()]
    pts = [(v[i + 1], v[i]) for i in range(0, len(v) - 2, 3)]  # (lon, lat)
    if len(pts) < 3:
        return 0.0, pts[0][0] if pts else 0.0, pts[0][1] if pts else 0.0
    lon0, lat0 = pts[0]
    kx = 111320.0 * math.cos(math.radians(lat0))
    ky = 110574.0
    xy = [((lo - lon0) * kx, (la - lat0) * ky) for lo, la in pts]
    a = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(xy, xy[1:] + xy[:1]):
        c = x1 * y2 - x2 * y1
        a += c
        cx += (x1 + x2) * c
        cy += (y1 + y2) * c
    a /= 2.0
    if abs(a) < 1e-9:
        mx = sum(p[0] for p in xy) / len(xy)
        my = sum(p[1] for p in xy) / len(xy)
        return 0.0, lon0 + mx / kx, lat0 + my / ky
    cx /= 6.0 * a
    cy /= 6.0 * a
    return abs(a), lon0 + cx / kx, lat0 + cy / ky


def footprint(b: ET.Element) -> tuple[float, float, float] | None:
    """lod0FootPrint → lod0RoofEdge → lod1Solid の最下面 の順で外周を探し、面積と重心を返す（複数面は合算）"""
    for tag in ("bldg:lod0FootPrint", "bldg:lod0RoofEdge"):
        el = b.find(tag, NS)
        if el is not None:
            rings = [p.text for p in el.iterfind(".//gml:exterior//gml:posList", NS) if p.text]
            if rings:
                return combine([ring_area_centroid(r) for r in rings])
    solid = b.find("bldg:lod1Solid", NS)
    if solid is not None:
        best = None
        for p in solid.iterfind(".//gml:posList", NS):
            v = [float(x) for x in p.text.split()]
            zs = v[2::3]
            if max(zs) - min(zs) < 0.01:  # 水平面
                if best is None or zs[0] < best[0]:
                    best = (zs[0], p.text)
        if best:
            return ring_area_centroid(best[1])
    return None


def combine(parts: list[tuple[float, float, float]]) -> tuple[float, float, float]:
    tot = sum(p[0] for p in parts)
    if tot <= 0:
        return 0.0, parts[0][1], parts[0][2]
    return tot, sum(p[0] * p[1] for p in parts) / tot, sum(p[0] * p[2] for p in parts) / tot


def lod2_shape(b: ET.Element, lon0: float, lat0: float) -> tuple[float, float] | None:
    """LOD2 の境界面（壁・屋根・床）から体積[m³]と高さ方向の広がり[m]を返す（閉じた面の発散定理）。LOD2 がなければ None"""
    kx = 111320.0 * math.cos(math.radians(lat0))
    ky = 110574.0
    vol = 0.0
    zmin, zmax = float("inf"), float("-inf")
    n = 0
    for pl in b.iterfind("bldg:boundedBy/*/bldg:lod2MultiSurface//gml:posList", NS):
        if not pl.text:
            continue
        v = [float(x) for x in pl.text.split()]
        pts = [((v[i + 1] - lon0) * kx, (v[i] - lat0) * ky, v[i + 2]) for i in range(0, len(v) - 2, 3)]
        if len(pts) < 4:
            continue
        n += 1
        for p in pts:
            zmin = min(zmin, p[2]); zmax = max(zmax, p[2])
        x0, y0, z0 = pts[0]
        for (x1, y1, z1), (x2, y2, z2) in zip(pts[1:-1], pts[2:]):
            vol += (x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2)) / 6.0
    if n < 4 or zmax <= zmin:
        return None
    return abs(vol), zmax - zmin


def num(el: ET.Element | None) -> float | None:
    if el is None or el.text is None:
        return None
    try:
        x = float(el.text)
    except ValueError:
        return None
    if x >= 9999 or x < 0:  # PLATEAU の「不明」
        return None
    return x


def parse_building(b: ET.Element) -> dict:
    gen = {}
    for a in b.findall("gen:stringAttribute", NS) + b.findall("gen:doubleAttribute", NS) + b.findall("gen:intAttribute", NS):
        v = a.find("gen:value", NS)
        gen[a.get("name")] = v.text.strip() if v is not None and v.text else None
    usage = b.findtext("bldg:usage", default=None, namespaces=NS)
    det = b.find("uro:buildingDetailAttribute/uro:BuildingDetailAttribute", NS)
    total_floor = num(det.find("uro:totalFloorArea", NS)) if det is not None else None
    roof_edge_area = num(det.find("uro:buildingRoofEdgeArea", NS)) if det is not None else None
    detailed = det.findtext("uro:detailedUsage", default=None, namespaces=NS) if det is not None else None
    kv = {}
    for k in b.findall("uro:bldgKeyValuePairAttribute/uro:KeyValuePairAttribute", NS):
        kv[k.findtext("uro:key", namespaces=NS)] = k.findtext("uro:codeValue", namespaces=NS)
    fp = footprint(b)
    shape = lod2_shape(b, fp[1], fp[2]) if fp else None
    return {
        "city": b.findtext("uro:buildingIDAttribute/uro:BuildingIDAttribute/uro:city", namespaces=NS),
        "lod2": shape,
        "gml_id": b.get("{%s}id" % NS["gml"]),
        "buildingID": b.findtext("uro:buildingIDAttribute/uro:BuildingIDAttribute/uro:buildingID", namespaces=NS),
        "usage": usage.strip() if usage else None,
        "detailedUsage": detailed,
        "height": num(b.find("bldg:measuredHeight", NS)),
        "storeys": num(b.find("bldg:storeysAboveGround", NS)),
        "storeysBelow": num(b.find("bldg:storeysBelowGround", NS)),
        "totalFloorArea": total_floor,
        "roofEdgeArea": roof_edge_area,
        "coef": gen.get("延べ面積換算係数"),
        "district": gen.get("地区計画"),
        "chocho": gen.get("13+区市町村コード+大字・町コード+町・丁目コード"),
        "address": b.findtext("bldg:address//xAL:LocalityName", namespaces=NS),
        "adjustFlag": kv.get("104"),
        "fp": fp,
    }


def iter_buildings(path: str):
    depth = 0
    for ev, el in ET.iterparse(path, events=("start", "end")):
        if el.tag == T_BUILDING:
            if ev == "start":
                depth += 1
            else:
                depth -= 1
                if depth == 0:
                    yield parse_building(el)
                    el.clear()


MIN_STOREY_HEIGHT_M = 3.0  # 階数の上限 = 高さ ÷ 3.0m（分割された建物の低い部分に全体の階数が付く誤りを抑える）


def shape_factor(r: dict, fp_area: float) -> tuple[float, str]:
    """上層の細り（基壇＋塔など）の補正係数 0.3〜1 と、その出どころ"""
    if r["lod2"] and fp_area > 0:
        vol, dz = r["lod2"]
        k = vol / (fp_area * dz)
        if 0.3 <= k <= 1.15:
            return min(1.0, k), "lod2"
    try:
        c = float(r["coef"]) if r["coef"] is not None else None
    except ValueError:
        c = None
    if c is not None and 0 < c <= 1.0:
        return c, "coef"
    return 1.0, "none"


def floor_area(r: dict) -> tuple[float, str, float, str]:
    """延床 [m²]、出どころ、使った建築面積、形状補正の出どころ を返す。

    建築面積は lod0 の外周から計算した面積（uro:buildingRoofEdgeArea は、1 棟が複数の地物に分かれているとき
    全体の値が各地物に繰り返し付いているので使わない。外周がないときだけ使う）。
    """
    fp_area = r["fp"][0] if r["fp"] and r["fp"][0] > 0 else (r["roofEdgeArea"] or 0.0)
    if r["totalFloorArea"]:
        return r["totalFloorArea"], "attribute", fp_area, "none"
    k, ksrc = shape_factor(r, fp_area)
    h = r["height"] or (r["lod2"][1] if r["lod2"] else 0.0)
    if r["storeys"] and r["storeys"] >= 1:
        st = r["storeys"]
        if h > 0:
            st = min(st, max(1, math.floor(h / MIN_STOREY_HEIGHT_M)))
        return fp_area * st * k, "footprint_x_storeys", fp_area, ksrc
    st = max(1, math.floor(h / STOREY_HEIGHT_M)) if h > 0 else 1
    return fp_area * st * k, "footprint_x_height", fp_area, ksrc


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--gml-dir", required=True)
    ap.add_argument("--download", action="store_true")
    ap.add_argument("--out-dir", default=os.path.normpath(os.path.join(HERE, "../../../data/city")))
    ap.add_argument("--rates", default=os.path.join(HERE, "rates.json"))
    args = ap.parse_args()
    if args.download:
        download(args.gml_dir)
    rates = json.load(open(args.rates, encoding="utf-8"))
    ped_share = rates["pedestrianShare"]["value"]
    band = rates["peakBand"]
    use_rates = rates["usage"]

    gmls = sorted(f for f in os.listdir(args.gml_dir) if f.endswith("_bldg_6697_op.gml"))
    if not gmls:
        sys.exit("GML がない: " + args.gml_dir)
    rows = []
    for g in gmls:
        n0 = len(rows)
        for r in iter_buildings(os.path.join(args.gml_dir, g)):
            r["mesh"] = g.split("_")[0]
            rows.append(r)
        print(f"{g}: {len(rows) - n0} 棟", file=sys.stderr)

    # 大字コード → 町名（住所のある建物から多数決で学習）。丸の内・大手町の判定に使う
    oaza_votes: dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        if r["chocho"] and r["address"]:
            town = r["address"].replace("東京都千代田区", "")
            for suf in ("一丁目", "二丁目", "三丁目", "四丁目", "五丁目", "六丁目", "七丁目", "八丁目", "九丁目"):
                if town.endswith(suf):
                    town = town[: -len(suf)]
                    break
            oaza_votes[r["chocho"][:8]][town] += 1
    oaza_name = {k: v.most_common(1)[0][0] for k, v in oaza_votes.items()}

    out, seen = [], set()
    agg = defaultdict(lambda: defaultdict(float))
    stats = {
        "buildings": 0, "excludedNoGeometry": 0, "excludedSmall": {"count": 0, "floorAreaM2": 0.0},
        "floorAreaSource": Counter(), "shapeFactorSource": Counter(), "excludedOtherCity": Counter(), "duplicateIdsDropped": 0,
    }
    areas = {"ward": defaultdict(float), "daimaruyu_district_plan": defaultdict(float), "otemachi_marunouchi": defaultdict(float)}
    for r in rows:
        if r["city"] and r["city"] != "13101":
            stats["excludedOtherCity"][r["city"]] += 1
            continue
        if not r["fp"]:
            stats["excludedNoGeometry"] += 1
            continue
        if r["gml_id"] in seen:
            stats["duplicateIdsDropped"] += 1
            continue
        seen.add(r["gml_id"])
        fa, src, fp_area, ksrc = floor_area(r)
        stats["shapeFactorSource"][ksrc] += 1
        code = r["usage"] if r["usage"] in USAGE_NAMES else "none"
        ur = use_rates.get(code) or use_rates["none"]
        trips_day = ur["tripsPerHaDay"] * fa / 10000.0          # 人TE/日
        peak = trips_day * ur["peakRate"][band]                  # 人TE/時
        ped = peak * ped_share                                    # 徒歩（代表＋端末）人TE/時
        deliv = ur["deliveriesPerHaDay"] * fa / 10000.0          # 件/日
        label = f"{code} {USAGE_NAMES.get(code, '属性なし')}" if code != "none" else "none 属性なし"
        stats["buildings"] += 1
        stats["floorAreaSource"][src] += 1
        a = agg[label]
        a["count"] += 1; a["floorAreaM2"] += fa; a["tripsPerDay"] += trips_day
        a["pedTripsPeakPerHour"] += ped; a["deliveriesPerDay"] += deliv
        town = oaza_name.get((r["chocho"] or "")[:8], "")
        if r["address"]:
            town = r["address"]
        keys = ["ward"]
        if r["district"] and "大手町・丸の内・有楽町" in r["district"]:
            keys.append("daimaruyu_district_plan")
        if "大手町" in town or "丸の内" in town:
            keys.append("otemachi_marunouchi")
        for k in keys:
            s = areas[k]
            s["count"] += 1; s["floorAreaM2"] += fa; s["tripsPerDay"] += trips_day
            s["pedTripsPeakPerHour"] += ped; s["deliveriesPerDay"] += deliv
            s["footprintM2"] += fp_area
            for b2, pr in ur["peakRate"].items():
                s[f"pedTripsPerHour_{b2}"] += trips_day * pr * ped_share
        if fa < MIN_FLOOR_M2_OUT:
            stats["excludedSmall"]["count"] += 1
            stats["excludedSmall"]["floorAreaM2"] += fa
            continue
        out.append({
            "id": r["buildingID"] or r["gml_id"],
            "lon": round(r["fp"][1], 6), "lat": round(r["fp"][2], 6),
            "usage": label,
            "floorAreaM2": round(fa, 1),
            "floorAreaSource": src,
            "pedTripsPeakPerHour": round(ped, 2),
            "deliveriesPerDay": round(deliv, 3),
            "nearestLinkId": None,
        })

    # id 重複（buildingID が gml_id より粗い場合）を避ける
    cnt = Counter(o["id"] for o in out)
    dup = {k for k, v in cnt.items() if v > 1}
    if dup:
        idx = Counter()
        for o in out:
            if o["id"] in dup:
                idx[o["id"]] += 1
                o["id"] = f'{o["id"]}#{idx[o["id"]]}'

    def rnd(d):
        return {k: (round(v, 1) if isinstance(v, float) else v) for k, v in d.items()}

    os.makedirs(args.out_dir, exist_ok=True)
    with open(os.path.join(args.out_dir, "buildings-demand.json"), "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(o, ensure_ascii=False, separators=(",", ":")) for o in out) + "\n]\n")
    st = {
        "source": "3D 都市モデル（Project PLATEAU）千代田区（2025 年度）CityGML bldg 全 21 メッシュ（国土交通省）を加工して作成",
        "generatedBy": "web/tools/city/demand/build_demand.py",
        "peakBand": band,
        "pedestrianShare": ped_share,
        "buildingsParsed": len(rows),
        "buildingsUsed": stats["buildings"],
        "buildingsInJson": len(out),
        "excludedNoGeometry": stats["excludedNoGeometry"],
        "duplicateIdsDropped": stats["duplicateIdsDropped"],
        "excludedSmallFromJson": rnd(stats["excludedSmall"]) | {"rule": f"延床 {MIN_FLOOR_M2_OUT}m² 未満は JSON から除外（下の合計には含む）"},
        "excludedOtherCity": dict(stats["excludedOtherCity"]),
        "floorAreaSource": dict(stats["floorAreaSource"]),
        "shapeFactorSource": dict(stats["shapeFactorSource"]) | {"note": "lod2=LOD2 の体積÷(建築面積×高さ)、coef=gen『延べ面積換算係数』、none=補正なし(1.0)"},
        "byUsage": {k: rnd(v) for k, v in sorted(agg.items())},
        "areas": {k: rnd(v) for k, v in areas.items()},
        "areaDefinitions": {
            "ward": "千代田区の全建物（GML 21 メッシュ）",
            "daimaruyu_district_plan": "gen:stringAttribute『地区計画』= 大手町・丸の内・有楽町地区（大丸有。公表値の 約120ha と同じ範囲の目安）",
            "otemachi_marunouchi": "住所（xAL LocalityName）が大手町・丸の内。住所がない建物は大字コードを住所のある建物から多数決で町名に対応づけて判定",
        },
        "oazaCodeToTown": {k: v for k, v in sorted(oaza_name.items()) if k.startswith("13101")},
    }
    with open(os.path.join(args.out_dir, "buildings-demand.stats.json"), "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: st[k] for k in ("buildingsParsed", "buildingsUsed", "buildingsInJson", "floorAreaSource")}, ensure_ascii=False), file=sys.stderr)


if __name__ == "__main__":
    main()
