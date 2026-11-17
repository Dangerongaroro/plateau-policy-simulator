#!/usr/bin/env python3
"""Build web/data/calibration/targets.json.

Car targets come from the MLIT R3 (2021) road traffic census CSVs (kasyo13.csv
+ zkntrf13.csv, CP932). Pedestrian / bicycle / e-scooter targets are transcribed
by hand from public PDFs (page / figure numbers in each record's `method`).

Usage: python3 -I build_targets.py kasyo13.csv zkntrf13.csv SECTIONS.json OUT.json
"""
import csv, io, json, sys

CENSUS_URL = "https://www.mlit.go.jp/road/census/r3/data/csv/kasyo13.csv"
HOURLY_URL = "https://www.mlit.go.jp/road/census/r3/data/csv/zkntrf13.csv"
CENSUS_TITLE = "国土交通省 令和3年度 全国道路・街路交通情勢調査 一般交通量調査 箇所別基本表・時間帯別交通量表（東京都）"

def read(path):
    return list(csv.reader(io.StringIO(open(path, "rb").read().decode("cp932", errors="replace"))))

def mid(line):
    p = line[len(line) // 2]; return round(p[0], 6), round(p[1], 6)

def main():
    kasyo, hourly, secs = read(sys.argv[1]), read(sys.argv[2]), json.load(open(sys.argv[3]))
    H = kasyo[0]; col = lambda r, name: r[H.index(name)]
    by_id = {r[0]: r for r in kasyo[1:] if r}
    sec = {s["id"]: s for s in secs}
    # (census basic-section id, target id, place label, lon/lat source, section id for matching)
    picks = [
        ("13300010080", "car-r1-hibiyadori-otemachi", "日比谷通り（国道1号）大手町湯島線〜皇居前東京停車場線（大手町〜行幸通り）", mid(sec["otemachi-route1-ns"]["centerline"]), "otemachi-route1-ns"),
        ("13604060030", "car-r406-marunouchi", "都道406号 皇居前鍛冶橋線（OSM名: 鍛冶橋通り）錦町有楽町線〜丸の内室町線", mid(sec["marunouchi-route406"]["centerline"]), "marunouchi-route406"),
        ("13604020060", "car-r402-marunouchi", "都道402号 錦町有楽町線（OSM名: 大名小路）皇居前東京停車場線〜皇居前鍛冶橋線", mid(sec["marunouchi-route402"]["centerline"]), "marunouchi-route402"),
        ("13604040020", "car-r404-gyokodori", "都道404号 皇居前東京停車場線（行幸通り）一般国道1号〜錦町有楽町線", (139.7633, 35.6818), None),
        ("13300010110", "car-r1-hibiya", "国道1号 日比谷豊洲埠頭東雲町線〜白山祝田田町線（日比谷公園付近）", (139.7595, 35.6751), None),
        ("13403010100", "car-r301-uchibori", "都道301号 白山祝田田町線（内堀通り）大手町湯島線〜皇居前東京停車場線", (139.7600, 35.6829), None),
    ]
    out = []
    for cid, tid, place, (lon, lat), sid in picks:
        r = by_id[cid]
        observed = col(r, "上り／令和３年度調査交通量観測・非観測の別") == "1"
        date = col(r, "上り／交通量観測年月日")
        key = (col(r, "交通量／都道府県指定市コード"), col(r, "交通量／調査単位区間番号"))
        hrs = [0] * 24  # index 0 = 7時台 ... 23 = 6時台 (census order)
        for h in hourly[1:]:
            if h and (h[0], h[1]) == key and h[10] in ("1", "2"):  # 車種区分 1 小型, 2 大型
                for i in range(24):
                    hrs[i] += int(h[11 + i].strip() or 0)
        peak = max(hrs[:12]); peak_hour = 7 + hrs[:12].index(peak)
        common = dict(place=place, lon=lon, lat=lat, mobility="car",
                      method=("道路交通センサス 一般交通量調査（" + ("観測" if observed else "非観測区間の推定値") + "）。CSV 列: 昼間１２時間自動車類交通量（上下合計）／合計、２４時間…、昼間１２時間ピーク比率。時間帯別は zkntrf13.csv の 小型+大型・上下合計"),
                      sourceTitle=CENSUS_TITLE, sourceUrl=CENSUS_URL,
                      reliability="measured" if observed else "estimated", census={"basicSectionId": cid, "unitSection": "-".join(key), "observationPoint": col(r, "上り／交通量観測地点地名").strip() or None,
                      "lanes": col(r, "車線数"), "designatedMaxSpeedKmh": col(r, "指定最高速度（ｋｍ／ｈ）"), "bicycleOnSidewalkCode": col(r, "自転車通行可能区分"),
                      "largeVehicleSharePct": col(r, "昼間１２時間大型車混入率（％）"), "dayNightRatio": col(r, "昼夜率"), "congestionDegree": col(r, "混雑度"),
                      "travelSpeedKmh": [col(r, "昼間１２時間平均旅行速度（時間帯別交通量加重）／上り（ｋｍ／ｈ）"), col(r, "昼間１２時間平均旅行速度（時間帯別交通量加重）／下り（ｋｍ／ｈ）")]},
                      sectionId=sid)
        per = (f"2021-{date[4:6]}-{date[6:]}（平日）" if date else "2021年秋（非観測区間・推定）")
        out.append(dict(id=tid + "-12h", quantity=int(col(r, "昼間１２時間自動車類交通量（上下合計）／合計（台）")), unit="台/12h（7〜19時・上下合計）", period=per + " 7:00〜19:00",
                        note="ピーク比率 " + col(r, "昼間１２時間ピーク比率（％）") + "%。同じ調査単位区間の他の基本区間と同値", **common))
        out.append(dict(id=tid + "-24h", quantity=int(col(r, "２４時間自動車類交通量（上下合計）／合計（台）")), unit="台/24h（上下合計）", period=per + " 24時間（12時間観測区間は昼夜率で換算）",
                        note="昼夜率 " + col(r, "昼夜率"), **common))
        out.append(dict(id=tid + "-peak", quantity=peak, unit="台/h（上下合計・ピーク時）", period=per + f" {peak_hour}時台",
                        note="時間帯別交通量表から計算（7〜18時台の最大）。hourly は 7時台からの12時間（上下・小型+大型の合計）", hourly7to18=hrs[:12], **common))
    for t in out:  # flag representative values whose observation point lies outside the section
        op = t["census"]["observationPoint"]
        if op and "千代田区" not in op:
            t["note"] += f"。観測地点は {op}（同じ調査単位区間の代表値で、この区間で測った値ではない）"
        if t["reliability"] == "measured":
            t["note"] += "。2021-09-28 は緊急事態宣言下（9/30 まで）の平日"
    out += MANUAL
    json.dump({"generatedBy": "web/tools/city/attrs/build_targets.py", "count": len(out), "targets": out,
               "notCollected": NOT_COLLECTED}, open(sys.argv[4], "w"), ensure_ascii=False, indent=1)
    print(len(out), "targets", file=sys.stderr)

KYOGI = "https://www.city.chiyoda.lg.jp/documents/31924/kyogikai2-shiryo2.pdf"
MANUAL = [
    dict(id="bike-chiyoda-4pts-2h", place="千代田区内4交差点（外神田5丁目・駿河台下・（仮称）飯田橋駅前交番東・一番町）合計", lon=None, lat=None,
         mobility="bicycle", quantity=1356, unit="台/2h×4箇所の合計（各箇所 約100〜630台/2h）",
         period="2024-11-26（火）箇所②③④ 7〜9時、箇所① 13〜15時",
         method="ビデオ観測（千代田区）。資料 PDF 18 枚目（資料内頁 17）「6 交通量調査」図 走行位置別割合（4箇所合計）",
         sourceTitle="千代田区 自転車活用推進計画 協議会 第2回 資料2（各種調査結果）", sourceUrl=KYOGI, reliability="measured",
         note="走行位置: 歩道 42%(566)・車道順走 57%(770)・車道逆走 1%(20)。ヘルメット着用 12%。丸の内・大手町の地点ではない。箇所別の台数は本文に範囲のみ"),
    dict(id="escooter-chiyoda-4pts-2h", place="千代田区内4交差点 合計（同上）", lon=None, lat=None, mobility="e-scooter", quantity=15,
         unit="台/2h×4箇所の合計（特定小型原付）", period="2024-11-26（火）同上",
         method="同上 図 走行位置別割合（4箇所合計）の 特定小型原付 n=15",
         sourceTitle="千代田区 自転車活用推進計画 協議会 第2回 資料2（各種調査結果）", sourceUrl=KYOGI, reliability="measured",
         note="自転車 1356 に対し 15（約1.1%）。走行位置: 歩道 0%・車道順走 87%(13)・逆走 13%(2)。電動キックボード以外の特定小型原付も含む可能性"),
    dict(id="ped-nakadori-stay-weekday", place="丸の内仲通り 車道上の仮設広場（アーバンテラス社会実験・可動イス48脚）", lon=139.7627, lat=35.6787, mobility="pedestrian",
         quantity=71, unit="人（着座滞留者・2時間）", period="2016-11-15（火）12:00〜14:00",
         method="目視観察＋ビデオ（研究者）。芸術工学会誌 No.82 p.15–16 表1・表2",
         sourceTitle="都市の中心部の広場空間における滞留行為に関する考察－丸の内仲通りの社会実験で見られた滞留行為の多様性（芸術工学会誌 No.82, 2021）",
         sourceUrl="https://www.jstage.jst.go.jp/article/designresearch/82/0/82_14/_pdf", reliability="measured",
         note="通行量ではなく滞留者数。平均滞留 19 分。位置は仲通りの調査地点（論文図3）を区間中点で近似。可動イスの数に依存"),
    dict(id="ped-nakadori-stay-holiday", place="丸の内仲通り 車道上の仮設広場（同上）", lon=139.7627, lat=35.6787, mobility="pedestrian",
         quantity=117, unit="人（着座滞留者・2時間）", period="2016-11-13（日）12:00〜14:00",
         method="同上 表2", sourceTitle="同上", sourceUrl="https://www.jstage.jst.go.jp/article/designresearch/82/0/82_14/_pdf", reliability="measured",
         note="平均滞留 27.2 分。通行量ではない"),
    dict(id="ped-marubiru-b1-am-peak", place="丸ビル 行幸通り側 地下1階通路（丸ビル方向 in1）", lon=139.7640, lat=35.6815, mobility="pedestrian",
         quantity=380, unit="人/h（概算・片方向）", period="2021-01-15〜02-14 の平日平均 8時台",
         method="論文 表2「平日平均流量」8時台 in1=18.96（3分間観測人数の平均）×20 で 1時間に換算（表1 の Q=16.73q^1.063 でも約380）。元データは国交省 大丸有人流オープンデータ（ログイン要のため未取得）",
         sourceTitle="短時間人流観測による都市施設滞在人数推定－丸ビル周辺人流データを用いたケーススタディ－（都市開発研究所 2025）",
         sourceUrl="https://udri.or.jp/repository/2025/report2025-paper1.pdf", reliability="secondary",
         note="地下通路で地上の歩道ではない。コロナ禍（緊急事態宣言下）の計測で通常より少ないとみられる。昼 12時台 in1=18.74→約375人/h、18時台 in2=15.66→約313人/h"),
]

# 面積あたりの較正（2026-11-15）。地上の歩道の地点の実測（人/時）が手に入らないため、地区全体の駅の乗降者数から
# 地区の発生集中量（全手段）を逆算し、建物から推計した値（buildings-demand.stats.json の areas）と比べる。
PT_SHARE_URL = "https://www.toshiseibi.metro.tokyo.lg.jp/bunyabetsu/kotsu_butsuryu/pdf/chiiki_koutsu_kentoukai02_5-2.pdf"
MANUAL.append(dict(
    id="ped-daimaruyu-station-ridership", place="大手町・丸の内・有楽町地区（約120ha）の 13 駅", lon=None, lat=None, mobility="pedestrian",
    kind="area_station_ridership", area="daimaruyu_district_plan",
    quantity=1170000, unit="人/日（13駅の乗降者数の合計）", period="協議会 2020 の公表値（調べた年度は資料に書かれていない）",
    method="資料 p.2 の地区の基礎データ（エリア面積 約120ha・就業者数 約280,000人・28路線13駅・乗降者数117万人/日）を書き写した",
    sourceTitle="大丸有まちづくり協議会 スマートシティ推進委員会「大手町・丸の内・有楽町地区におけるエリアマネジメント型スマートシティの取組について」2021-02-08（東京都 都市整備局サイト掲載 資料8）",
    sourceUrl="https://www.toshiseibi.metro.tokyo.lg.jp/bunyabetsu/machizukuri/pdf/digital03_8.pdf", reliability="secondary",
    railShare=0.801, railShareRange=[0.573, 0.801],
    railShareSource="東京都 地域公共交通検討会 第2回 参考資料2 p.参2-4「発着施設別交通手段分担率」中枢広域拠点域・事務所・会社・銀行の鉄道 80.1%（全目的では 57.3%、p.参2-1）。平成30年 第6回 東京都市圏PT調査を基に東京都作成",
    railShareUrl=PT_SHARE_URL,
    note="地区全体の較正に使う。駅の乗降者数 ÷ 鉄道分担率 = 地区の発生集中量（全手段）の目安。乗り換えや地区の外（八重洲・銀座など）へ向かう人も含むので、地区の値としては大きめ（この点では係数は上振れ）。一方、分担率に事務所の 80.1% を使ったことは下振れの向きに働く（大丸有には商業も混ざるので、地区全体の分担率は 80.1% より低いはず。全目的の 57.3% なら係数は 0.738）。大丸有は延床の大半が業務なので事務所の分担率 80.1% を中心にした"))

NOT_COLLECTED = [
    {"item": "丸の内仲通り・大丸有の地上歩道の歩行者通行量（人/時）", "reason": "国交省「大手町・丸の内・有楽町エリアにおける人流オープンデータ」（2021-01/02, 丸ビル仲通り側地上・地下, 1時間単位あり）は G空間情報センターでユーザ登録・ログインが必要なため取得しない（依頼の禁止事項）。Marunouchi Street Park の計測（三菱地所・大丸有協議会）は報道資料に人数の数値なし", "url": "https://www.geospatial.jp/ckan/dataset/human-flow-marunouchi"},
    {"item": "全国の人流オープンデータ（1kmメッシュ滞在人口）", "reason": "ログイン必須（2026-11-15 に再確認: データセットのページに『ユーザ登録の後、ログイン状態で』とある）。また通行量でなく滞在人口（月平均）", "url": "https://www.geospatial.jp/ckan/dataset/mlit-1km-fromto"},
    {"item": "千代田区の歩行者通行量（地点別の人数）", "reason": "千代田区 自転車活用推進計画 協議会の交通量調査（2024-11-26、4交差点）は歩行者も数えているが、資料には『総交通量の約6〜9割』という割合しかなく人数がない。区・都の歩行者通行量調査の公開値は見つけられなかった", "url": KYOGI},
    {"item": "東京都市圏パーソントリップ調査のゾーン別集計表", "reason": "tokyo-pt.jp は TLS 証明書の検証が通らない（検証を外した取得はしない）。区部・地域区分の分担率は東京都の資料（参考資料2）から使った", "url": "https://www.tokyo-pt.jp/"},
    {"item": "丸の内・大手町の自転車通行量（地点別）", "reason": "千代田区の調査4地点は神田・飯田橋・一番町で丸の内にない。同資料の『自転車交通量データ有り 6地点』は地図のみで数値なし。東京都・警視庁の路線別自転車交通量の公開データは見つからず", "url": KYOGI},
    {"item": "道路交通センサスの歩行者・自転車類交通量", "reason": "R3・H27・H22 の箇所別基本表 CSV に歩行者・自転車の列なし（R3 説明書では混雑度計算にのみ自転車類が出る）", "url": "https://www.mlit.go.jp/road/census/r3/"},
    {"item": "電動キックボードのシェア利用統計（千代田区・丸の内）", "reason": "Luup 等の区別・ポート別の利用回数は公表を見つけられず（未公表）。代わりに千代田区調査の特定小型原付 n=15 を採用", "url": None},
    {"item": "配送ロボットの通行量", "reason": "未公表。丸の内仲通り・行幸通りでのパナソニック『ハコボ』無人販売実証（2022-12〜2023-02）の報道はあるが走行回数・距離の数値なし", "url": "https://news.panasonic.com/jp/press/jn221130-1"},
    {"item": "丸の内仲通り（区道）の自動車交通量", "reason": "センサス対象外の区道。アーバンテラスの車両規制に係る交通量調査は実施の記載のみ（森記念財団講演資料 2017 p.28）で数値非公開", "url": "https://mori-m-foundation.or.jp/pdf/lecture4_20171012.pdf"},
]

if __name__ == "__main__":
    main()
