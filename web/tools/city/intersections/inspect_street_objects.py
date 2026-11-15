#!/usr/bin/env python3
"""都市設備（frn）と植生（veg）の CityGML の中身を数える（見通しに足す前の調査）。

  python3 -I inspect_street_objects.py --frn-dir DIR --veg-dir DIR [--cache-dir DIR] [--out stats.json]

種類（function）ごとの件数、LOD ごとの高さ・幅、目の高さ（地面から 1.0m・1.5m）で切ったときの幅を出す。
地面の高さは、近くの地上の道路（tran LOD2）の面の高さ（build_intersections.py と同じ。README.md）。
"""
from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import sys
import tempfile
from collections import Counter, defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_intersections as X  # noqa: E402

R = X.R


def q(v):
    v = sorted(v)
    if not v:
        return None
    return {"n": len(v), "p10": round(v[len(v) // 10], 2), "median": round(v[len(v) // 2], 2), "p90": round(v[len(v) * 9 // 10], 2), "max": round(v[-1], 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frn-dir", required=True)
    ap.add_argument("--veg-dir", required=True)
    ap.add_argument("--cache-dir", default=os.path.join(tempfile.gettempdir(), "plateau-city-roads-cache"))
    ap.add_argument("--out")
    args = ap.parse_args()
    tran_paths = X.gml_paths("tran", args.cache_dir)
    frn = sorted(os.path.join(args.frn_dir, f) for f in os.listdir(args.frn_dir) if f.endswith(".gml"))
    veg = sorted(os.path.join(args.veg_dir, f) for f in os.listdir(args.veg_dir) if f.endswith(".gml"))
    bldg_paths = X.gml_paths("bldg", args.cache_dir)
    with mp.get_context("fork").Pool(max(1, (os.cpu_count() or 2) - 2)) as pool:
        loaded = pool.map(R.load_tran, tran_paths)
        bl = pool.map(X.load_bldg, bldg_paths)
        objs = [o for os_ in pool.map(X.load_street_objects, frn + veg) for o in os_]
    gz = X.GroundZ(X.ground_points(loaded, bl, objs))
    by = defaultdict(list)
    for o in objs:
        X.classify_object(o, gz)
        by[(o["cat"], o["label"])].append(o)
    out = {}
    for (cat, label), os_ in sorted(by.items(), key=lambda kv: (kv[0][0], -len(kv[1]))):
        row = {"cat": cat, "label": label, "n": len(os_), "lods": dict(Counter("+".join(o["lods"]) for o in os_)),
               "groundFrom": dict(Counter(o["groundFrom"] for o in os_)),
               "use": dict(Counter(o["use"] for o in os_))}
        for lod in ("lod1", "lod3"):
            hs = [o["geomStats"][lod]["topAboveGround"] for o in os_ if lod in o["geomStats"] and o["geomStats"][lod]["topAboveGround"] is not None]
            bs = [o["geomStats"][lod]["baseAboveGround"] for o in os_ if lod in o["geomStats"] and o["geomStats"][lod]["baseAboveGround"] is not None]
            ws = [o["geomStats"][lod]["planWidthM"] for o in os_ if lod in o["geomStats"]]
            ew = [o["geomStats"][lod]["eyeWidthM"] for o in os_ if lod in o["geomStats"]]
            if hs or ws:
                row[lod] = {"topAboveGroundM": q(hs), "baseAboveGroundM": q(bs), "planWidthM": q(ws), "eyeWidthM（目の高さで切った幅の大きい方）": q(ew)}
        if cat == "tree":
            row["attr"] = {k: q([o["attr"][k] for o in os_ if o["attr"].get(k) is not None]) for k in ("height", "crownDiameter", "trunkDiameter")}
        if cat == "planting":
            row["attr"] = {"averageHeight": q([o["attr"]["averageHeight"] for o in os_ if o["attr"].get("averageHeight") is not None])}
        out["%s/%s" % (cat, label)] = row
    txt = json.dumps(out, ensure_ascii=False, indent=1)
    if args.out:
        open(args.out, "w", encoding="utf-8").write(txt + "\n")
    print(txt)


if __name__ == "__main__":
    main()
