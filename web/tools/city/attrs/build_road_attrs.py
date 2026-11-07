#!/usr/bin/env python3
"""Convert Overpass JSON (fetch_osm.py) into web/data/city/road-attrs.json and
match OSM ways against the centerlines in web/data/sections/marunouchi.json.

Usage: python3 -I build_road_attrs.py OSM.json SECTIONS.json OUT.json [MATCH_OUT.json]
Stdlib only. Data (c) OpenStreetMap contributors, ODbL 1.0.
"""
import json, math, sys

LICENSE = "ODbL-1.0 (c) OpenStreetMap contributors"
ATTRIB = "© OpenStreetMap contributors (ODbL 1.0) https://www.openstreetmap.org/copyright"
SKIP = {"steps", "corridor", "elevator", "platform", "proposed", "construction"}
SIDEWALKISH = {"footway", "path", "pedestrian", "cycleway"}

def speed(t):
    v = t.get("maxspeed")
    if not v: return None
    try: return int(v.split()[0])
    except ValueError: return None

def oneway(t):
    v = t.get("oneway")
    if v in ("yes", "1", "true", "-1"): return True
    if v in ("no", "0", "false"): return False
    if t.get("highway") in ("motorway", "motorway_link") or t.get("junction") == "roundabout":
        return True  # implied by OSM convention
    return None

def bike_sidewalk(t):
    hw = t.get("highway")
    vals = []
    if hw in SIDEWALKISH and hw != "cycleway":
        vals.append(t.get("bicycle"))
    for k in ("sidewalk:bicycle", "sidewalk:both:bicycle", "sidewalk:left:bicycle", "sidewalk:right:bicycle"):
        vals.append(t.get(k))
    vals = [v for v in vals if v]
    if "designated" in vals: return "designated"
    if "yes" in vals or "permissive" in vals: return "yes"
    if "no" in vals or "dismount" in vals: return "no"
    return None

def bike_lane(t):
    if t.get("highway") == "cycleway": return "track"
    vals = [t.get(k) for k in ("cycleway", "cycleway:both", "cycleway:left", "cycleway:right")]
    if "track" in vals: return "track"
    if "lane" in vals: return "lane"      # JP: 自転車専用通行帯 (blue lane)
    if "shared_lane" in vals: return "sharrow"  # JP: 自転車ナビマーク/ナビライン (矢羽根)
    return None

def convert(osm):
    out = []
    for e in osm["elements"]:
        t = e.get("tags", {}); hw = t.get("highway")
        if e["type"] != "way" or hw in SKIP or "geometry" not in e: continue
        rec = {
            "id": f"osm-w{e['id']}", "source": "osm",
            "geometry": [[round(p["lon"], 7), round(p["lat"], 7)] for p in e["geometry"]],
            "name": t.get("name"), "maxspeedKmh": speed(t), "oneway": oneway(t),
            "bicycleOnSidewalk": bike_sidewalk(t), "bikeLane": bike_lane(t),
            "highway": hw, "sourceId": f"way/{e['id']}", "license": LICENSE,
        }
        if t.get("oneway") == "-1": rec["onewayReversed"] = True
        if t.get("oneway:bicycle"): rec["onewayBicycle"] = t["oneway:bicycle"]
        cond = {k: v for k, v in t.items() if k.endswith(":conditional")}
        if cond: rec["conditional"] = cond
        if t.get("maxspeed:type"): rec["maxspeedType"] = t["maxspeed:type"]
        if t.get("ref"): rec["ref"] = t["ref"]
        if t.get("footway"): rec["footway"] = t["footway"]
        # footways without any bicycle info carry no attribute value; keep only informative ones
        if hw in ("footway", "path", "pedestrian", "service") and not any(
                rec[k] is not None for k in ("maxspeedKmh", "bicycleOnSidewalk", "bikeLane")):
            continue
        out.append(rec)
    return out

def xy(lon, lat, lat0=35.68):
    return (lon * 111320 * math.cos(math.radians(lat0)), lat * 110574)

def seg_dist(p, a, b):
    ax, ay = a; bx, by = b; px, py = p
    dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
    u = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
    return math.hypot(px - ax - u * dx, py - ay - u * dy)

def poly_dist(p, line):
    return min(seg_dist(p, line[i], line[i + 1]) for i in range(len(line) - 1))

def match(osm, sections, tol=25.0):
    ways = [e for e in osm["elements"] if e.get("geometry") and e["tags"].get("highway") not in SKIP | {"footway", "path", "service"}]
    res = []
    for s in sections:
        cl = [xy(*p) for p in s["centerline"]]
        hits = []
        for e in ways:
            g = [xy(p["lon"], p["lat"]) for p in e["geometry"]]
            if len(g) < 2: continue
            d = [poly_dist(p, g) for p in cl]
            cover = sum(1 for x in d if x < tol) / len(d)
            if cover >= 0.3:
                t = e["tags"]
                hits.append({"way": e["id"], "cover": round(cover, 2), "meanDistM": round(sum(x for x in d if x < tol) / max(1, sum(1 for x in d if x < tol)), 1),
                             "tags": {k: v for k, v in t.items() if k in ("highway", "name", "ref", "maxspeed", "maxspeed:type", "oneway", "oneway:bicycle", "lanes", "sidewalk") or "cycleway" in k or "bicycle" in k or "conditional" in k}})
        hits.sort(key=lambda h: -h["cover"])
        res.append({"section": s["id"], "name": s["name"], "currentSpeedLimitKmh": s.get("speedLimitKmh"), "currentSigns": s.get("signs"), "osm": hits})
    return res

if __name__ == "__main__":
    osm = json.load(open(sys.argv[1])); secs = json.load(open(sys.argv[2]))
    recs = convert(osm)
    # Plain array as specified; every record carries `license` (ODbL attribution).
    json.dump(recs, open(sys.argv[3], "w"), ensure_ascii=False, separators=(",", ":"))
    print(len(recs), "records; OSM base", osm.get("osm3s", {}).get("timestamp_osm_base"), "|", ATTRIB, file=sys.stderr)
    if len(sys.argv) > 4:
        json.dump(match(osm, secs), open(sys.argv[4], "w"), ensure_ascii=False, indent=1)
