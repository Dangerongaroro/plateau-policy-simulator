# データ（段階 1）

- 作成：2026-11-17、実装担当。作り直しのコマンドは最後の節。
- 「確かめた」は、ファイル・コマンドで確かめた事実。「推測」は確かめていない。

## 1. 落としたもの（`Tools/edo/fetch_bunkyo.py`）
- 保存先：`/Users/okatomo/Desktop/コンペ/開発/plateau-raw/bunkyo/`（Git に入れない）。合計 547.7MB（確かめた）。
- tran（4 メッシュ）19.1MB、bldg（4 メッシュ）227.6MB、dem（533946）286.4MB、urf（533946）13.9MB、codelists.zip 0.8MB。
- 落とさなかったもの：D5 土地利用 luse（MVT）。理由は「4. 計画から変えた点」。
- npm：`web-edo/node_modules/` は 239MB（ディスク上）。施主の許可は合計約 700MB。PLATEAU と合わせて約 800MB（ディスク上）になった。転送量は gzip のため少ない（推測）。

## 2. 属性の有無（確かめた）
- 建物（bldg）：計測高さ・地上階数・用途（usage）・**耐火の種類**（uro:fireproofStructureType：耐火／準耐火造／その他／不明）・屋根の外形の面積・用途地域の種類がある。
- 建物：**建築年はない**（yearOfConstruction は 0 件）。構造の種類（木造など）は、耐火の種類だけ。
- 建物の足元：lod0FootPrint はなく、lod0RoofEdge（屋根の外形を地面に投影した面）がある。足元の面積はこれで測った。
- LOD2 の形があるのは、コースの範囲の 5,386 棟のうち 184 棟（3.4%）。メッシュ 53394650 は LOD2 が 0 棟。
- 道路（tran）：メッシュ 53394650 には LOD2 の車道・歩道の面（TrafficArea）がない。4 メッシュとも LOD1 の道路の面はある。
- 都市計画（urf）：防火地域（30 面）・準防火地域（37 面）・用途地域（110 面）がコースの範囲にかかる。

## 3. 出力（`web-edo/public/data/`）
| ファイル | 中身 | 件数・範囲 | Git |
|---|---|---|---|
| edo.json | 切絵図の画像の四隅・出典 | 本郷：北緯 35.703〜35.714、東経 139.752〜139.768 | 入れる |
| edo_hongo.webp | コースの範囲の切絵図（経緯度で等間隔に並べ直した） | 1491×1263 画素（約 1m/画素） | 入れる |
| edo_bunkyo_small.webp・roads_bunkyo_small.webp | 文京区全体の切絵図と今の道（4 分の 1） | 1536×1600 画素 | 入れる |
| terrain.bin・terrain.json | 地形の格子（標高 cm、Int16） | 905×834、2m 間隔、コース＋約 200m。標高 -0.62〜29.18m | bin は入れない（1.5MB） |
| buildings.json | 建物ごとの値 | 5,386 棟（コースの範囲＋約 50m）。高さなし 179 棟 | 入れる |
| roads.json | 道路の区間の幅 | 1,463 区間。中心線 40,297.5m、うち幅4m未満 6,688.0m | 入れる |
| zoning.json | 防火・準防火・用途地域の多角形 | 177 件 | 入れる |
| landuse.png | 切絵図の土地の種類（段階 2） | 1491×1263 | 入れる |
| narrow_roads.png | 幅4m未満の道の中心線（段階 2） | 1491×1263 | 入れる |
| numbers.json | 数値の正（段階 2） | — | 入れる |

- 合計 4.4MB（`edo_hongo.png` を除いた後。確かめた）。
- 中間データ：`plateau-raw/bunkyo/derived/`（edo_hongo.png・landuse.npy・footprints.json・roadwidth.npz）。Git に入れない。
- 計画の `course.json` は、作品名・コースと合わせて `web-edo/src/config/course.json` に 1 か所でまとめた（手で書く設定のため）。

## 4. 計画から変えた点
- **道の幅**：計画は既存の CSV と同じ方法（LOD2 の車道・歩道）を想定。メッシュ 53394650 に LOD2 がないので、4 メッシュとも LOD1 の道路の面を 0.5m の格子に塗り、細線化した中心線の画素で「幅＝2×道の外までの距離」とした（`build_buildings.py`）。区間の幅は中心線の画素の幅の中央値。1 画素 0.5m なので、幅の誤差は ±0.5m 程度（推測）。延長は中心線の画素数×0.5m で、斜めの道は短めに出る（推測）。
- **土地利用（D5、MVT）**：使わなかった。数のカードに要らず、MVT を読む道具（mapbox_vector_tile）が手元にないため。施主の許可の範囲内なので、後で足せる。
- **3D の建物**：計画は LOD2。コースの範囲の LOD2 は 3.4% の棟だけなので、すべての棟がある **LOD1 の 3D Tiles** を使った。
- **地形の高さ**：dem の頂点を Delaunay で張り直し、線形に内挿した。元の TIN とほぼ同じ面になる（推測）。

## 5. 高さの扱い（ジオイド）
- dem の高さは標高（東京湾平均海面）。Cesium の地形は楕円体高が要るので、画面でジオイド高 36.9846m を足す。
- この値は国土地理院のジオイド高計算サービスで、北緯 35.7085・東経 139.7600 について 2026-11-17 に求めた。コースの範囲（約 1.5km）では一定とみなした。
- 確かめた：PLATEAU の建物 3D Tiles（文京区 LOD1）の根の範囲の最低の高さは 37.61m（楕円体高）。文京区の低い所の標高（約 0.6m）に 36.98m を足した値と、0.1m 以内で合う。建物が大きく浮く・沈むことはないと考えられる（推測。画面の写真でも目立つ浮き沈みは見えなかった）。

## 6. 確認（`Tools/edo/check_data.py`）
- `python3 Tools/edo/check_data.py --rebuild`：件数・範囲・欠け・四隅の一致を見て、5 本のスクリプトを走らせ直し、出力のハッシュが前後で同じことを確かめる。2026-11-17 に「すべて OK」（確かめた）。
- `--image <path>`：地形の陰影・1m の等高線に切絵図を重ねた確認画像を作る。
- 目で見た結果（確かめた範囲）：本郷通りの通る中央が高く（標高約 20〜24m）、西の菊坂のあたり（約 10〜13m）とさらに西（約 6m）、東の湯島・上野側が低い。切絵図の「菊坂臺町」の西側に等高線が込み合う所（台地の縁の坂）がある。坂の名前と位置の 1 本ずつの対応は確かめていない。

## 7. 作り直し
```
python3 Tools/edo/fetch_bunkyo.py        # 落としたものは落とし直さない
python3 Tools/edo/build_edo_crop.py
python3 Tools/edo/build_terrain.py
python3 Tools/edo/build_buildings.py
python3 Tools/edo/classify_edo.py        # 段階 2
python3 Tools/edo/build_numbers.py       # 段階 2
python3 Tools/edo/check_data.py --rebuild
```
- 必要なもの：Python 3（numpy・scipy・Pillow・scikit-image）。2026-11-17 は numpy 1.26.4・scipy 1.11.4・Pillow 10.2.0・scikit-image 0.22.0 で動いた。
