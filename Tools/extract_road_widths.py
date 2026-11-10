"""PLATEAU 交通（道路）モデルの CityGML から、道路ごとの車道部・歩道部の幅を推定する。

LOD2 の TrafficArea（車道部 1000 / 歩道部 2000 など）の面を平面直角に近い局所座標に変換し、
細長い面の幅を「2 × 面積 ÷ 周長」で近似する。

使い方:
    python3 Tools/extract_road_widths.py Data/plateau_bunkyo/*.gml > Data/bunkyo_road_widths.csv
"""

import csv
import math
import re
import sys
import xml.etree.ElementTree as ET

NS = {
    "gml": "http://www.opengis.net/gml",
    "tran": "http://www.opengis.net/citygml/transportation/2.0",
}

# TrafficArea_function.xml / AuxiliaryTrafficArea_function.xml
ROADWAY = {"1000", "1010", "1130"}           # 車道部・車線・副道
INTERSECTION = {"1020"}                       # 車道交差部
SIDEWALK = {"2000", "2010", "2020"}           # 歩道部・自転車歩行者道・歩道
BIKEWAY = {"2030"}                            # 自転車道
ROAD_FUNCTION = {"1": "高速自動車国道", "2": "一般国道", "3": "都道府県道", "4": "市町村道", "5": "都市高速道路"}

M_PER_DEG_LAT = 110_950.0


def ring_metrics(pos_list, lat0, lon0):
    """posList（緯度 経度 高さ の並び）を局所平面[m]に変換し、面積・周長・重心を返す。"""
    v = [float(t) for t in pos_list.split()]
    m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(lat0))
    pts = [((v[i + 1] - lon0) * m_per_deg_lon, (v[i] - lat0) * M_PER_DEG_LAT) for i in range(0, len(v), 3)]
    area = perim = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(pts, pts[1:] + pts[:1]):
        cross = x1 * y2 - x2 * y1
        area += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
        perim += math.hypot(x2 - x1, y2 - y1)
    area *= 0.5
    if abs(area) < 1e-9:
        return 0.0, perim, (0.0, 0.0)
    return abs(area), perim, (cx / (6 * area), cy / (6 * area))


def strip_width(area, perim):
    """細長い四角形とみなしたときの幅。2W+2L=P, WL=A を W について解く。"""
    disc = perim * perim / 4 - 4 * area
    if disc < 0:
        return math.sqrt(area)
    return (perim / 2 - math.sqrt(disc)) / 2


def parse(path):
    tree = ET.parse(path)
    for road in tree.getroot().iter(f"{{{NS['tran']}}}Road"):
        name = road.findtext("gml:name", default="", namespaces=NS)
        func = road.findtext("tran:function", default="", namespaces=NS)
        parts = {"roadway": [], "intersection": [], "sidewalk": [], "bikeway": []}
        lat0 = lon0 = None

        for ta in road.iter():
            tag = ta.tag.split("}")[-1]
            if tag not in ("TrafficArea", "AuxiliaryTrafficArea"):
                continue
            f = ta.findtext("tran:function", default="", namespaces=NS)
            ms = ta.find("tran:lod2MultiSurface", NS)
            if ms is None:
                continue
            kind = ("roadway" if f in ROADWAY else "intersection" if f in INTERSECTION
                    else "sidewalk" if f in SIDEWALK else "bikeway" if f in BIKEWAY else None)
            if kind is None:
                continue
            for pl in ms.iter(f"{{{NS['gml']}}}posList"):
                if lat0 is None:
                    first = pl.text.split()
                    lat0, lon0 = float(first[0]), float(first[1])
                area, perim, c = ring_metrics(pl.text, lat0, lon0)
                if area > 1:
                    parts[kind].append((area, perim, c))

        if not parts["roadway"] or not parts["sidewalk"]:
            continue

        rw_area = sum(a for a, _, _ in parts["roadway"])
        rw_perim = sum(p for _, p, _ in parts["roadway"])
        roadway_w = strip_width(rw_area, rw_perim)
        length = rw_area / roadway_w if roadway_w > 0 else 0
        sw_widths = sorted(strip_width(a, p) for a, p, _ in parts["sidewalk"] if a > 20)
        cx = sum(a * c[0] for a, _, c in parts["roadway"]) / rw_area
        cy = sum(a * c[1] for a, _, c in parts["roadway"]) / rw_area
        lat = lat0 + cy / M_PER_DEG_LAT
        lon = lon0 + cx / (M_PER_DEG_LAT * math.cos(math.radians(lat0)))

        yield {
            "mesh": re.search(r"(\d{8})_tran", path).group(1),
            "gml_id": road.get(f"{{{NS['gml']}}}id"),
            "name": name,
            "road_type": ROAD_FUNCTION.get(func, func),
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "length_m": round(length, 1),
            "roadway_width_m": round(roadway_w, 2),
            "sidewalk_count": len(sw_widths),
            "sidewalk_widths_m": " ".join(f"{w:.2f}" for w in sw_widths),
            "sidewalk_median_m": round(sw_widths[len(sw_widths) // 2], 2) if sw_widths else "",
            "bikeway": "yes" if parts["bikeway"] else "",
        }


def main():
    rows = [r for path in sys.argv[1:] for r in parse(path)]
    if not rows:
        sys.exit("車道部と歩道部の両方を持つ道路が見つかりませんでした")
    w = csv.DictWriter(sys.stdout, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)


if __name__ == "__main__":
    main()
