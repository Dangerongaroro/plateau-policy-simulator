"""スライド（docs/edo/slides-src/slides.html）と字幕（docs/edo/video/cues.json）に出る数を、
web-edo/public/data/numbers.json（＝docs/edo/numbers.md）の値と、計画で決めた数（20m・40m など）に照らす。
使い方：python3 -I docs/edo/facts_check.py  → 照らせない数があれば一覧を出し、終了コード 1。"""
import json, re, sys, html
from pathlib import Path
R = Path(__file__).resolve().parents[2]
n = json.loads((R / "web-edo/public/data/numbers.json").read_text())
ok = set()
def add(v):
    if v is None: return
    if isinstance(v, (int, float)):
        ok.add(f"{v:.1f}"); ok.add(str(v)); ok.add(f"{v:,}")
def walk(x):
    if isinstance(x, dict): [walk(v) for v in x.values()]
    elif isinstance(x, list): [walk(v) for v in x]
    else: add(x)
walk(n)
for k, z in n["zones"].items(): ok.add(str(round(z["areaM2"] / 10000)))  # 約104ha など（画面の zoneSummary と同じ丸め）
ok.add(f"{n['grayExcludedHa']}")
# 計画・画面で決めた数（numbers.json の外）：ずらす距離、9 通り、半径、強調の倍率、幅4m、刊年、枚数、点の数、LOD、年度、95%、URL の中の数、場面の数
FIXED = {"20", "40", "9", "150", "2", "4", "1849", "1862", "1850", "1856", "100", "30", "1", "8", "2025", "95", "3", "13105", "1286676", "375", "4.0", "5", "6", "7", "122"}  # 5〜7 は場面の番号（と「約5割」）、4.0 は CC BY-SA 4.0、122 は菊坂の谷と炭団坂・鐙坂のあたりの距離（course.json の位置から計算した 122.2m）、1850・1856 は使った 9 枚の刊年の幅（CODH 江戸マップの一覧。reports/proofreading.md 8 節）
LOD2_SHARE = "3.4"  # docs/edo/data.md・impl.md の「LOD2 はコースの 3.4% の棟」（numbers.json の外）
ok |= FIXED | {LOD2_SHARE}
def nums(text):
    text = re.sub(r"https?://\S+", " ", text)
    return re.findall(r"\d[\d,]*(?:\.\d+)?", text)
def check(name, text):
    bad = [x for x in nums(text) if x not in ok and x.replace(",", "") not in ok]
    return bad
slides = (R / "docs/edo/slides-src/slides.html").read_text()
body = re.sub(r"<style.*?</style>|<!--.*?-->|<head>.*?</head>", " ", slides, flags=re.S)
body = re.sub(r"<[^>]+>", " ", body); body = html.unescape(body)
cues = json.loads((R / "docs/edo/video/cues.json").read_text())
cue_text = "\n".join(c["sub"] for s in cues["scenes"] for c in s["cues"])
res = {"slides": check("slides", body), "cues": check("cues", cue_text)}
for k, v in res.items(): print(k, "照らせない数：", sorted(set(v)) or "なし")
sys.exit(1 if any(res.values()) else 0)
