#!/usr/bin/env python3
"""JARTIC（公益財団法人日本道路交通情報センター）の「交通規制情報」オープンデータ（東京都・警視庁）から、
千代田区付近の規制を road-attrs と同じ形（RoadAttr）にして web/data/city/road-attrs-jartic.json に書く。

Usage: python3 -I build_jartic_attrs.py typeD_tokyo.zip OUT.json [--bbox S,W,N,E]
Stdlib only. 出典: 「交通規制情報」（公益財団法人日本道路交通情報センター）https://www.jartic.or.jp/service/opendata/ を加工して作成。

使う規制（共通規制種別コード。拡張版標準フォーマット k_2.1）:
  81 普通自転車歩道通行可 / 82 普通自転車の歩道通行部分 → bicycleOnSidewalk: "yes"（標識 bicycle_sidewalk_ok）
  111 普通自転車専用通行帯（県別規制種別名称が「普通自転車専用通行帯」のもの） → bikeLane: "lane"
  11 一方通行（県別規制種別名称が「一方通行」で、終日（規制時間なし、または 0〜2400）のもの） → oneway: true
  112 最高速度（線） → maxspeedKmh（「自動車道」は首都高などなので highway: "motorway" を付け、高架の区間にだけ当てる）
使わない規制: 114 最高速度（区域。ゾーン 30 などの面）、時間を限った一方通行、駐停車・転回・横断歩道などの点の規制。
"""
import argparse, csv, io, json, math, sys, zipfile
from collections import Counter

ATTRIB = "「交通規制情報」（公益財団法人日本道路交通情報センター）https://www.jartic.or.jp/service/opendata/ を加工して作成"
LICENSE = "JARTIC オープンデータ利用規約（CC BY 4.0 互換）"
TURN_DEG = 20.0   # 折れ線をこの角度より大きく曲がる点で分ける（区間との照合は向きで行うため）


def xy(lon, lat, lat0=35.68):
    return (lon * 111320 * math.cos(math.radians(lat0)), lat * 110574)


def split_turns(pts):
    """向きが TURN_DEG を超えて変わる点で折れ線を分ける（2 点以上の部分の列）。"""
    out, cur = [], [pts[0]]
    for i in range(1, len(pts)):
        cur.append(pts[i])
        if i + 1 < len(pts):
            a, b, c = xy(*pts[i - 1]), xy(*pts[i]), xy(*pts[i + 1])
            h1 = math.degrees(math.atan2(b[0] - a[0], b[1] - a[1]))
            h2 = math.degrees(math.atan2(c[0] - b[0], c[1] - b[1]))
            d = abs((h2 - h1 + 180) % 360 - 180)
            if d > TURN_DEG:
                out.append(cur)
                cur = [pts[i]]
    if len(cur) >= 2:
        out.append(cur)
    return [p for p in out if len(p) >= 2]


def all_day(r):
    s, e = r.get("規制時間1_開始", ""), r.get("規制時間1_終了", "")
    return (not s and not e) or (s == "0" and e == "2400")


def classify(r):
    """1 行を RoadAttr の属性に直す。使わない行は None。"""
    code, name = r["共通規制種別コード"], r["県別規制種別名称"]
    if r["点・線・面コード"] != "2":
        return None
    if code in ("81", "82"):
        return {"bicycleOnSidewalk": "yes"}
    if code == "111" and name == "普通自転車専用通行帯":
        return {"bikeLane": "lane"}
    if code == "11" and name == "一方通行":
        return {"oneway": True} if all_day(r) else None
    if code == "112" and r.get("速度", "").isdigit():
        out = {"maxspeedKmh": int(r["速度"])}
        if "自動車道" in name:
            out["highway"] = "motorway"
        return out
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("zip")
    ap.add_argument("out")
    ap.add_argument("--bbox", default="35.67,139.73,35.70,139.78")
    a = ap.parse_args()
    S, W, N, E = map(float, a.bbox.split(","))
    z = zipfile.ZipFile(a.zip)
    name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
    used, skipped, bad = Counter(), Counter(), 0
    out = []
    month = None
    with z.open(name) as f:
        rd = csv.DictReader(io.TextIOWrapper(f, encoding="cp932", errors="replace", newline=""))
        for r in rd:
            g = (r.get("規制場所の経度緯度") or "").strip()
            if not g:
                continue
            try:
                pts = [tuple(map(float, p.split()[:2])) for p in g.split(";") if p.strip()]
            except ValueError:
                bad += 1
                continue
            if not any(W <= x <= E and S <= y <= N for x, y in pts):
                continue
            key = r["ユニークキー"]
            month = month or key[2:8]
            attr = classify(r)
            label = "%s %s" % (r["共通規制種別コード"], r["県別規制種別名称"])
            if not attr:
                skipped[label] += 1
                continue
            used[label] += 1
            for k, part in enumerate(split_turns(pts)):
                rec = {"id": "jartic-%s-%d" % (key, k), "source": "jartic",
                       "geometry": [[round(x, 7), round(y, 7)] for x, y in part],
                       "name": None, "maxspeedKmh": None, "oneway": None, "bicycleOnSidewalk": None, "bikeLane": None,
                       "sourceId": "ユニークキー %s" % key, "license": LICENSE,
                       "regulation": r["県別規制種別名称"], "decidedOn": r.get("意思決定改正日") or r.get("意思決定日(新規)") or None}
                rec.update(attr)
                out.append(rec)
    out.sort(key=lambda x: x["id"])
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("%d records (%s); data month %s; bad coords %d" % (len(out), name, month, bad), file=sys.stderr)
    print("used:", dict(used), file=sys.stderr)
    print("skipped (top):", dict(skipped.most_common(12)), file=sys.stderr)
    print(ATTRIB, file=sys.stderr)


if __name__ == "__main__":
    main()
