# plateau-policy-simulator
PLATEAUを活用した法制度・都市政策シミュレーションの検討

## 自転車の通行空間 政策シミュレーション（プロトタイプ）

道路の片側（200m 区間）を対象に、自転車の通行ルールや通行空間が変わったときに、歩行者・自転車・車の流れと安全性がどう変わるかを比べる。

| シナリオ | 内容 |
|---|---|
| A 現状 | 自転車の通行空間なし。自転車は歩道と車道端を行き来する |
| B 自転車専用通行帯 | 車道の左端 1.5m を自転車専用通行帯にする |
| C 歩道上の通行指定部分 | 歩道の車道側 1.5m を自転車の通行指定部分にする |
| D 専用通行帯＋取り締まり強化 | B に加えて、歩道走行の取り締まりで遵守率が上がる |

### 対象地点（`Data/sites.csv`）
| 地点 | 歩道 | 片側の車道 | 出典 |
|---|---:|---:|---|
| 標準断面（仮想） | 3.5m | 6.5m（2車線） | 仮の値 |
| 文京区 都道437号 | 3.59m | 8.29m（2車線） | PLATEAU 文京区 2025 交通（道路）モデル |
| 文京区 都道305号 | 3.99m | 12.8m（3車線） | 同上 |
| 文京区 都道453号 | 2.71m | 3.79m（1車線） | 同上 |

文京区の幅は、PLATEAU の交通（道路）モデル LOD2 の「車道部」「歩道部」の面から `Tools/extract_road_widths.py` で推定した（細長い面の幅を 2×面積÷周長 で近似。歩道は両側の平均、車道は全幅の半分）。
道路ごとの推定値の一覧は `Data/bunkyo_road_widths.csv`。原データ（CityGML、約 90MB）は Git に入れていないので、作り直すときは次のようにダウンロードする。
```
base=https://assets.cms.plateau.reearth.io/assets/4b/ac4a9f-1bdf-4978-bbfa-8ba8a80d12a0/13105_bunkyo-ku_pref_2025_citygml_1_op/udx/tran
mkdir -p Data/plateau_bunkyo
for m in 53394577 53394578 53394631 53394641 53394651; do curl -s -o Data/plateau_bunkyo/${m}_tran_6697_op.gml $base/${m}_tran_6697_op.gml; done
python3 Tools/extract_road_widths.py Data/plateau_bunkyo/*.gml > Data/bunkyo_road_widths.csv
```

### モデル
- 歩行者・自転車：ソーシャルフォースモデル（周りの人や壁から受ける反発力で動く）
- 車：IDM（前の車・自転車との距離で加減速する追従モデル）。自転車の横を通るときは車線内で右に寄り、近ければ減速する
- 指標：歩行者×自転車のヒヤリハット、車が自転車の横 1m 未満を通過した回数、自転車の歩道⇔車道の行き来、各速度、歩道の密度

### 準備
- Unity **6000.3.28f1**（PLATEAU SDK v4.3.0 が動作確認している 6000.3 系。6000.6 では SDK がコンパイルエラーになる）
- PLATEAU SDK for Unity v4.3.0 の tgz（761MB、Git には入れていない）を `LocalPackages/` に置く
  ```
  gh release download v4.3.0 -R Project-PLATEAU/PLATEAU-SDK-for-Unity -p 'PLATEAU-SDK-for-Unity-v4.3.0.0.tgz' -D LocalPackages
  ```
  `UnityProject/Packages/manifest.json` がこのファイルを参照している

### 動かし方
- 画面で見る：`UnityProject` を Unity Hub で開き、`Assets/PolicySim/Scenes/BikeLaneDemo.unity` を再生。左上のボタンで地点とシナリオを切り替える
- 全シナリオを比較：メニュー「PolicySim > 全シナリオを実行して結果を出力」、またはコマンドラインで
  ```
  Unity -batchmode -quit -projectPath UnityProject -executeMethod PolicySim.Editor.BatchRunner.RunAll
  ```
  結果は `Results/summary.md`・`summary.csv`・`runs.csv` に出る

### コード
- `UnityProject/Assets/PolicySim/Scripts/Sim/`：シミュレーション本体（Unity に依存しない）
  - `Scenario.cs`：道路の区画割り・シナリオ・需要の設定
  - `Simulation.cs`：歩行者・自転車・車の動きと指標の計測
  - `Metrics.cs`：指標の集計
- `UnityProject/Assets/PolicySim/Scripts/SimulationView.cs`：画面表示
- `UnityProject/Assets/PolicySim/Editor/BatchRunner.cs`：一括実行とデモシーン作成

### 今の限界と次の一歩
- 遵守率（自転車が歩道を走る割合など）と交通量は仮の値。人流オープンデータや交通量調査で調整が必要
- 数値はシナリオ間の比較用で、件数の絶対値はまだ現実と合わせていない
- 自転車は片方向だけ。歩道を逆向きに走る自転車、交差点、バス停はまだない
- 歩行者・自転車の人数は地点によらず同じ（仮の値）。地点ごとの実際の人流・交通量はまだ反映していない
- 幅は面の形からの近似値で、現地での確認はしていない
- 道路の形はまっすぐな区間として扱い、交差点やカーブは再現していない。次は PLATEAU SDK で道路モデルを読み込み、SDK の「道路調整 > 生成」で作る道路ネットワーク（`PLATEAURnStructureModel`）の歩道・車線の幅から `Scenario` を作る
  - 都市モデルの読み込み：メニュー「PLATEAU > PLATEAU SDK」の「インポート」でサーバーから東京都のデータセットを選び、範囲を選ぶ

## 江戸と現代の文京区を重ねた地図

江戸時代の古地図（尾張屋版『江戸切絵図』）の上に、PLATEAU の現代の道路を重ねて表示する Unity のシーン。

![江戸切絵図と現代の道路](Results/edo_closeup.png)

- 古地図：国立国会図書館所蔵『江戸切絵図』（尾張屋版。全体は 1849〜1862 年に刊行）のうち、文京区にかかる 9 枚（1850〜1856 年ごろの刊）。人文学オープンデータ共同利用センター（CODH）「[江戸マップ](https://codh.rois.ac.jp/edo-maps/)」が[日本版 Map Warper](https://mapwarper.h-gis.jp/) で現代の地図に位置合わせしたものを使う
- 現代の道路：PLATEAU 文京区 2025 の交通（道路）モデル（赤）
- 青い印は自転車シミュレーションの地点（`Data/sites.csv`）

### Web のデモ「江戸の地割り」（仮）
切絵図の区画の色を読み取り、PLATEAU の地形と今の建物・道に重ねた Web の地図（`web-edo/`）。街歩きのガイドが、地図を見せながら街の成り立ちを話す場面を想定したデモ版で、本番の運用はしていない。
- 起動方法と確かめた結果：`docs/edo/IMPLEMENTATION.md`
- 数値の正：`docs/edo/numbers.md`。用語：`docs/edo/glossary.md`。利用条件：`docs/edo/license.md`
- スライドと動画の作り直し：`docs/edo/reports/slides-video.md`

### 動かし方（Unity のシーン）
1. Unity で `Assets/EdoMap/Scenes/EdoOverlay.unity` を開いて再生する
2. 左上のスライダーで古地図と道路の濃さを変える。左ドラッグ・WASD で移動、右ドラッグで回転と傾き、ホイールで拡大

### 画像を作り直す
画像（`UnityProject/Assets/EdoMap/Resources/`）は次の手順で作る。タイルは `Data/edo_tiles/` にキャッシュされる（Git には入れない）。

```bash
pip install pillow
# 文京区の交通（道路）モデル 22 ファイルを Data/plateau_bunkyo/ に置いてから
python3 Tools/build_edo_overlay.py Data/plateau_bunkyo/*_tran_*.gml
```

### 注意
- 古地図は手描きなので、位置合わせをしても数十 m ずれる場所がある。図の境目では、隣の図の余白（題や凡例）が重なって見える
- 切絵図には当時の表記がそのまま含まれる
- 文京区の北西部など、9 枚に入っていない場所がある（道路だけが表示される）
