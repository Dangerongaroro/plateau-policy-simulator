"""監査 2 用：画面・スライド・字幕の日本語を、計画書 1.5 の決まりで機械的に洗う（目安。最後は人が読む）。
- 60 字を超える文、漢字で書く決まりの語（全て・他・時・事・出来）、AI っぽい言い回し、「の」の 3 回以上の連続、説明のない英字の略語。
使い方：python3 -I docs/edo/audit/text_lint.py <SRT のパス>
"""
import re, sys, os, html
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
def jstrings(path):
    s = open(path, encoding="utf-8").read()
    return [m for m in re.findall(r'["`]([^"`\n]*[ぁ-んァ-ヶ一-龠][^"`\n]*)["`]', s)]
def slides(path):
    s = open(path, encoding="utf-8").read()
    s = re.sub(r"<style.*?</style>|<script.*?</script>", "", s, flags=re.S)
    s = re.sub(r"<br\s*/?>", "", s)
    return [html.unescape(t).strip() for t in re.split(r"<[^>]+>", s) if re.search(r"[ぁ-んァ-ヶ一-龠]", t)]
src = {}
for f in ("stops.ts", "copy.ts", "cards.ts", "App.tsx", "map/EdoMap.tsx"):
    src["app:" + f] = jstrings(os.path.join(ROOT, "web-edo", "src", f))
src["slides"] = slides(os.path.join(ROOT, "docs", "edo", "slides-src", "slides.html"))
if len(sys.argv) > 1:
    b = open(sys.argv[1], encoding="utf-8").read().strip().split("\n\n")
    src["srt"] = ["".join(x.split("\n")[2:]) for x in b]
KANJI = ["全て", "他の", "その他の", "出来", "事が", "事は", "時に", "時は"]
AI = ["実現", "シームレス", "多角的", "において", "に関して", "土台"]
ABBR = re.compile(r"\b[A-Z][A-Za-z0-9\-]{1,}\b")
OK_ABBR = {"PLATEAU", "LOD1", "LOD2", "LOD", "AI", "CC", "BY-SA", "Web", "CODH", "Map", "Warper", "URL", "Project", "Tiles", "D", "PC"}
for k, xs in src.items():
    for t in xs:
        for sent in re.split(r"(?<=[。！？])", t):
            n = len(re.sub(r"\$\{[^}]*\}", "00.0", sent.strip()))
            if n > 60: print(f"[60字超 {n}] {k}: {sent.strip()[:90]}")
        for w in KANJI:
            if w in t: print(f"[漢字] {k}: {w} … {t[:60]}")
        for w in AI:
            if w in t: print(f"[言い回し] {k}: {w} … {t[:60]}")
        if re.search(r"の[^の、。]{1,6}の[^の、。]{1,6}の[^の、。]{1,6}の", t): print(f"[「の」の連続] {k}: {t[:80]}")
        for a in set(ABBR.findall(t)) - OK_ABBR:
            print(f"[英字] {k}: {a} … {t[:60]}")
