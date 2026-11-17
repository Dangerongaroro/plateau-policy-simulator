"""監査用：buildings.json の値（高さ・階数・用途・耐火の種類）を、元の CityGML から正規表現で読み直して比べる（XML の木は使わない）。
使い方：python3 -I docs/edo/audit/raw_bldg_check.py
"""
import glob, json, os, re
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
RAW = os.environ.get("EDO_RAW_DIR", "/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo")
U = {"401": "業務施設", "402": "商業施設", "403": "宿泊施設", "404": "商業系複合施設", "411": "住宅", "412": "共同住宅", "413": "店舗等併用住宅",
     "414": "店舗等併用共同住宅", "415": "作業所併用住宅", "421": "官公庁施設", "422": "文教厚生施設", "431": "運輸倉庫施設", "441": "工場",
     "451": "農林漁業用施設", "452": "供給処理施設", "453": "防衛施設", "454": "その他", "461": "不明"}
F = {"1001": "耐火", "1002": "準耐火造", "1003": "その他", "1011": "不明"}
mine = {}
for p in sorted(glob.glob(os.path.join(RAW, "bldg", "*_bldg_6697_op.gml"))):
    txt = open(p, encoding="utf-8").read()
    for blk in re.findall(r"<bldg:Building gml:id=.*?</bldg:Building>", txt, re.S):
        bid = re.search(r"<uro:buildingID>([^<]+)</uro:buildingID>", blk)
        if not bid:
            continue
        g = lambda pat: (re.search(pat, blk) or [None, None])[1]
        mine[bid.group(1)] = {"h": g(r"<bldg:measuredHeight[^>]*>([^<]+)<"), "st": g(r"<bldg:storeysAboveGround>([^<]+)<"),
                              "use": U.get(g(r"<bldg:usage[^>]*>([^<]+)<") or ""), "fire": F.get(g(r"<uro:fireproofStructureType[^>]*>([^<]+)<") or "")}
b = json.load(open(os.path.join(ROOT, "web-edo", "public", "data", "buildings.json")))["buildings"]
bad = {"h": 0, "st": 0, "use": 0, "fire": 0}; miss = 0
for x in b:
    m = mine.get(x["id"])
    if m is None:
        miss += 1; continue
    h = float(m["h"]) if m["h"] and float(m["h"]) > 0 else None
    st = int(m["st"]) if m["st"] and 0 < int(m["st"]) < 9999 else None
    bad["h"] += (h is None) != (x["h"] is None) or (h is not None and abs(h - x["h"]) > 1e-6)
    bad["st"] += st != x["st"]; bad["use"] += m["use"] != x["use"]; bad["fire"] += m["fire"] != x["fire"]
print("元の建物（buildingID あり）", len(mine), "／ buildings.json", len(b), "／ 見つからない", miss, "／ 食い違い", bad)
