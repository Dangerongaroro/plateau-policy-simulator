# tools/city/attrs — 道路属性と較正用の実測値

PLATEAU の道路モデルにない属性（規制速度・一方通行・自転車関係）と、交通量の実測値を公開データから作る。Python 標準ライブラリだけで動く。

| スクリプト | 入力 | 出力 |
|---|---|---|
| `fetch_osm.py OUT.json` | Overpass API（千代田区付近の範囲 35.67–35.70N, 139.73–139.78E の `highway` way） | Overpass JSON |
| `build_road_attrs.py OSM.json ../../../data/sections/marunouchi.json ../../../data/city/road-attrs.json [MATCH.json]` | 上の JSON と区間定義 | `data/city/road-attrs.json`（配列）と、4 区間に重なる OSM way の一覧 |
| `build_jartic_attrs.py typeD_tokyo.zip ../../../data/city/road-attrs-jartic.json` | JARTIC「交通規制情報」東京都（警視庁）の zip（約 39MB、ログイン不要） | `data/city/road-attrs-jartic.json`（規制ごとの線。約 0.8MB） |
| `census_chiyoda.py kasyo13.csv OUT.json` | 道路交通センサス R3 箇所別基本表（東京都・CP932） | 千代田区（13101）の行 |
| `build_targets.py kasyo13.csv zkntrf13.csv ../../../data/sections/marunouchi.json ../../../data/calibration/targets.json` | 箇所別基本表と時間帯別交通量表 | `data/calibration/targets.json`（自動車はセンサスから、歩行者・自転車・特定小型原付は PDF から手で書き写した値） |

ダウンロードしたファイルは一時ディレクトリに置き、`python3 -I` で実行する。

```sh
T=/private/tmp/…/city-attrs   # 一時ディレクトリ
python3 -I fetch_osm.py $T/osm.json
curl -A "Mozilla/5.0" -o $T/kasyo13.csv  https://www.mlit.go.jp/road/census/r3/data/csv/kasyo13.csv
curl -A "Mozilla/5.0" -o $T/zkntrf13.csv https://www.mlit.go.jp/road/census/r3/data/csv/zkntrf13.csv
python3 -I build_road_attrs.py $T/osm.json ../../../data/sections/marunouchi.json ../../../data/city/road-attrs.json $T/match.json
python3 -I build_targets.py $T/kasyo13.csv $T/zkntrf13.csv ../../../data/sections/marunouchi.json ../../../data/calibration/targets.json
```

## OSM タグから属性への変換
- `maxspeedKmh`: `maxspeed` の数値。タグがなければ null（法定速度で埋めることはしない）。
- `oneway`: `oneway=yes|1|-1` なら true（`-1` は `onewayReversed: true`）、`no` なら false。motorway と roundabout は OSM の慣習で true。**注意: 上下線が分かれた道路（日比谷通りなど）では、それぞれの車線が `oneway=yes` になる。これは一方通行の規制ではない。**
- `bicycleOnSidewalk`: footway/path の `bicycle`、道路の `sidewalk:*:bicycle`。designated / yes(permissive) / no(dismount) / null。
- `bikeLane`: `cycleway*=lane` なら "lane"（普通自転車専用通行帯）、`shared_lane` なら "sharrow"（日本では自転車ナビマーク・ナビライン（矢羽根）。`cycleway:lane=pictogram` が付くことが多い）、`track` または `highway=cycleway` なら "track"。
- 歩道（footway/path/pedestrian）と service は、自転車関係か規制速度のタグがあるときだけ残す。
- 追加の項目: `onewayBicycle`, `conditional`（`*:conditional`。仲通りの時間帯による車両通行止めなど）, `maxspeedType`, `ref`, `footway`。

## JARTIC の交通規制情報（2026-11-15）
- 入手: https://www.jartic.or.jp/service/opendata/ の「交通規制情報」。一覧は `https://www.jartic.or.jp/d/opendata/opendata.json`、東京都は
  `https://www.jartic.or.jp/d/opendata/<公開日時>/typeD_tokyo.zip`（2026-11-01 公開・2026 年 9 月分は `202611010000`）。毎月月初に更新され、古い月は取れなくなる。
  ```sh
  curl -A "Mozilla/5.0" -o $T/typeD_tokyo.zip https://www.jartic.or.jp/d/opendata/202611010000/typeD_tokyo.zip
  python3 -I build_jartic_attrs.py $T/typeD_tokyo.zip ../../../data/city/road-attrs-jartic.json
  ```
- 中身: CSV（CP932・拡張版標準フォーマット k_2.1・57 万行）。線の規制は「規制場所の経度緯度」が経度 緯度 の列（; 区切り）。
- 使う規制: 81 普通自転車歩道通行可・82 普通自転車の歩道通行部分 → `bicycleOnSidewalk: "yes"`、111 普通自転車専用通行帯 → `bikeLane: "lane"`、
  11 一方通行（終日のもの）→ `oneway: true`、112 最高速度 → `maxspeedKmh`（「自動車道」は首都高なので `highway: "motorway"`）。
  使わない: ゾーン 30 などの面の規制（114）、時間を限った一方通行、点の規制（横断歩道・停止線・一時停止など）。
- 区の付近（35.67–35.70N, 139.73–139.78E）で使った線: 一方通行 771・最高速度 313・普通自転車歩道通行可 18・同 歩道通行部分 4・専用通行帯 15（向きが 20 度より大きく曲がる点で分けた後の本数は 1,535）。
- 区間への重ね方（`packages/city/src/join.ts` の `attachAttrs`）: OSM と同じ条件（向きの差 20 度以内・平均距離 15m 以内）に合う線を**すべて**採る。
  規制速度・一方通行は OSM より優先、標識は OSM と合わせる。JARTIC に規制がない区間は OSM の値のまま。分離帯のある区間には一方通行を付けない。
- 利用規約: https://www.jartic.or.jp/d/opendata/riyou_kiyaku.pdf 。出典の記載が必要（加工したら加工したことも）。CC BY 4.0 と互換。

## 出典表示（必須）
- OSM: © OpenStreetMap contributors, ODbL 1.0 — https://www.openstreetmap.org/copyright 。road-attrs.json は OSM の派生データベースなので、配布するときは ODbL に従い、出典を表示する。
- JARTIC: 「交通規制情報」（公益財団法人日本道路交通情報センター）https://www.jartic.or.jp/service/opendata/ を加工して作成
- 道路交通センサス: 国土交通省「令和3年度 全国道路・街路交通情勢調査 一般交通量調査」 https://www.mlit.go.jp/road/census/r3/
