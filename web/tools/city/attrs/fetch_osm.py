#!/usr/bin/env python3
"""Fetch OSM highway ways for Chiyoda-ku bbox via Overpass mirrors (stdlib only).

Usage: python3 fetch_osm.py OUT.json [--bbox S,W,N,E]
Data: (c) OpenStreetMap contributors, ODbL 1.0.
"""
import argparse, json, sys, urllib.parse, urllib.request

MIRRORS = [
    "https://overpass.private.coffee/api/interpreter",  # worked 2026-11-07
    "https://overpass.kumi.systems/api/interpreter",    # 504 on 2026-11-07
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",  # timed out
    "https://overpass-api.de/api/interpreter",          # 406 on 2026-11-07
]
UA = "Mozilla/5.0 (compatible; osm-research-script)"

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--bbox", default="35.67,139.73,35.70,139.78")
    a = ap.parse_args()
    q = f'[out:json][timeout:120];way["highway"]({a.bbox});out tags geom;'
    body = urllib.parse.urlencode({"data": q}).encode()
    for url in MIRRORS:
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=180) as r:
                raw = r.read()
            d = json.loads(raw)
            print(f"{url}: {len(d['elements'])} ways, base {d['osm3s'].get('timestamp_osm_base')}", file=sys.stderr)
            open(a.out, "wb").write(raw)
            return
        except Exception as e:
            print(f"{url}: failed {e}", file=sys.stderr)
    sys.exit("all mirrors failed; fall back to Geofabrik kanto extract (~524 MB, 2026-11-05)")

if __name__ == "__main__":
    main()
