#!/usr/bin/env python3
"""Extract Chiyoda-ku (municipality code 13101) rows from the MLIT R3 (2021)
road traffic census 箇所別基本表 for Tokyo (kasyo13.csv, CP932).

Source: 国土交通省 令和3年度 全国道路・街路交通情勢調査 一般交通量調査
https://www.mlit.go.jp/road/census/r3/data/csv/kasyo13.csv (index: https://www.mlit.go.jp/road/census/r3/)
Usage: python3 -I census_chiyoda.py kasyo13.csv OUT.json
"""
import csv, io, json, sys

KEEP = ["交通調査基本区間番号", "路線番号", "路線名", "起点側／路線名等", "終点側／路線名等", "市区町村コード",
        "区間延長（ｋｍ）", "一方通行フラグ", "上り／交通量観測地点地名", "上り／令和３年度調査交通量観測・非観測の別",
        "上り／１２時間・２４時間観測の別", "上り／交通量観測年月日",
        "昼間１２時間自動車類交通量（上下合計）／合計（台）", "２４時間自動車類交通量（上下合計）／合計（台）",
        "昼夜率", "昼間１２時間ピーク比率（％）", "昼間１２時間大型車混入率（％）", "混雑度",
        "昼間１２時間平均旅行速度（時間帯別交通量加重）／上り（ｋｍ／ｈ）", "昼間１２時間平均旅行速度（時間帯別交通量加重）／下り（ｋｍ／ｈ）",
        "車線数", "幅員構成／歩道幅員／上り（ｍ）", "幅員構成／歩道幅員／下り（ｍ）",
        "交通安全施設等／自転車歩行者道設置率（％）", "交通安全施設等／自転車道設置率（％）", "交通安全施設等／自転車レーン設置率（％）",
        "指定最高速度（ｋｍ／ｈ）", "自転車通行可能区分", "交通量／都道府県指定市コード", "交通量／調査単位区間番号"]

def main():
    raw = open(sys.argv[1], "rb").read().decode("cp932", errors="replace")
    rows = list(csv.reader(io.StringIO(raw)))
    head = rows[0]
    idx = {k: head.index(k) for k in KEEP}  # first occurrence (header repeats at the end)
    out = [{k: r[idx[k]] for k in KEEP} for r in rows[1:] if len(r) > idx["市区町村コード"] and r[idx["市区町村コード"]] == "13101"]
    json.dump(out, open(sys.argv[2], "w"), ensure_ascii=False, indent=1)
    print(len(out), "Chiyoda rows", file=sys.stderr)

if __name__ == "__main__":
    main()
