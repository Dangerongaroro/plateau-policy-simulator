# tools/city/attrs — 道路属性と較正用の実測値

PLATEAU の道路モデルにない属性（規制速度・一方通行・自転車関係）と、交通量の実測値を公開データから作る。Python 標準ライブラリだけで動く。

| スクリプト | 入力 | 出力 |
|---|---|---|
| `fetch_osm.py OUT.json` | Overpass API（千代田区付近の範囲 35.67–35.70N, 139.73–139.78E の `highway` way） | Overpass JSON |
| `build_road_attrs.py OSM.json ../../../data/sections/marunouchi.json ../../../data/city/road-attrs.json [MATCH.json]` | 上の JSON と区間定義 | `data/city/road-attrs.json`（配列）と、4 区間に重なる OSM way の一覧 |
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

## 出典表示（必須）
- OSM: © OpenStreetMap contributors, ODbL 1.0 — https://www.openstreetmap.org/copyright 。road-attrs.json は OSM の派生データベースなので、配布するときは ODbL に従い、出典を表示する。
- 道路交通センサス: 国土交通省「令和3年度 全国道路・街路交通情勢調査 一般交通量調査」 https://www.mlit.go.jp/road/census/r3/
