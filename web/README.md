# 道の条文ラボ（PLATEAU 法令シミュレーター）

道路交通法の条文を書き換えると、**AI が変わった条文だけを読み取り**、千代田区の**すべての道路（PLATEAU の道路モデル）**に当てはめ、影響の大きい通りで歩行者・自転車・キックボード・配送ロボット・車の動きを**シミュレーション**して、結果を**まとめ**ます。手順は 3 つ（① 条文 ② シミュレーション ③ まとめ）。見本の改正案は AI を呼ばずに数秒で結果が出ます。

- 画面はデジタル庁デザインシステムの公式トークンと部品（MIT）を基にしています。**政府の提供するサービスではありません。**
- まとめの文章は定型文に数値を差し込んで作ります（AI には書かせません）。
- 速さの目安: 見本 約 3〜10 秒、自分で書いた改正の読み取り 約 25〜40 秒（変わった条だけ）、区内の全道路への当てはめ 約 0.3 秒、通りのシミュレーション（20 回）約 3〜6 秒。
- 作り直しの仕様は [docs/REDESIGN.md](docs/REDESIGN.md)、以前の設計は [docs/DESIGN.md](docs/DESIGN.md)。

## 構成
| 場所 | 内容 |
|---|---|
| `packages/schema` | 型（RuleSpec・RoadSection・都市の型）。zod が正。LLM へ渡す JSON Schema もここから作る |
| `packages/sim` | シミュレーション本体（社会力モデル＋IDM、7 主体）。DOM に依存しない |
| `packages/city` | 条文を区内の全道路に当てるスクリーニング、建物の需要の配分、OSM 属性の重ね合わせ |
| `server` | ローカルサーバ（Hono）。/api/run（読み取り → 区内 → 通り → まとめ）、/api/draft（AI の文案、1 回）、引用と数値の検査、e-Gov 中継。シミュレーションはシードごとに別スレッドで並列 |
| `app` | 画面（Vite + React、デジタル庁デザインシステム、Leaflet の 2D 地図、3D は CesiumJS を遅延読み込み）。条文・シミュレーション・まとめ |
| `data/baseline` | 現行法（2026-11-07 時点）の条文の束と、正解の RuleSpec（**人の最終確認は未了**、確認箇所は README） |
| `data/sections` | 丸の内・大手町の 4 区間（PLATEAU 道路モデルから計測） |
| `data/calibration` | 較正用の実測データ（自動車・自転車。地上の歩行者の実測はまだない） |
| `data/eval` | LLM の解釈の測定結果（eval-fast: 現行法の全体、eval-amend: 改正の差分） |
| `data/samples` | 見本の改正案と、その読み取り結果（`server/scripts/build-samples.ts` で作る） |
| `tools/` | PLATEAU・OSM のデータを作り直すスクリプト |

## 準備
```bash
cd web
npm install
```

### 大きい都市データ（Git に入れていない）
`data/city/roads.json`・`buildings-demand.json`・`road-attrs.json`・`intersections.json` は 1MB を超えるため、コミットしていない。無くても他の機能は動く（都市タブだけ使えない）。作り直す手順:
- `tools/city/roads/README.md`（PLATEAU 道路モデル tran、約 320MB をダウンロードして約 90 秒）
- `tools/city/demand/README.md`（PLATEAU 建物モデル bldg、約 2GB をダウンロード）
- `tools/city/attrs/README.md`（OpenStreetMap、Overpass API）
- `tools/city/intersections/README.md`（交差点と角の見通し。tran と bldg の GML、roads.json から約 50 秒）

生データは作業用の一時フォルダに置き、リポジトリに入れない。

### アプリ内の LLM
- 既定は **DeepSeek（OpenCode の無料モデル `opencode/deepseek-v4.1-flash-free`）**。OpenCode（`/Applications/OpenCode.app`）が必要。無料枠が切れていたら画面に理由と再開予定が出る。**自動で有料や他のモデルに切り替えない。**
- 利用者が画面で選んだときだけ **Claude Opus 5.5（`claude` CLI 経由）** を使う。追加の API 課金はない（各自の Claude の利用枠）。
- どちらもツールは一切与えない。解釈は 1 回 1〜7 分かかるので、結果は `data/cache/`（Git に入れない）にキャッシュする。

## 起動
```bash
npm run start -w @pls/server   # http://127.0.0.1:8787
npm run dev -w @pls/app        # http://127.0.0.1:5173
```

## 公開版（見本だけ動く静的版）
サーバと AI を使わず、見本の改正案 2 件のシミュレーション・まとめ・PLATEAU の 3D 表示を試せる版。審査や紹介で URL を渡すために使う。
```bash
npm run start -w @pls/server                                  # 見本の結果を作るために一度だけ起動
node --experimental-strip-types tools/demo/build-static-data.ts  # app/demo-public/demo/*.json を作る
npm run build:static -w @pls/app                              # app/dist-static/ に出る（相対パスなので下位パスに置ける）
```
- `app/dist-static/` と `app/demo-public/` は都市データ（約 1.8MB）を含むので **Git に入れない**（.gitignore 済み）。置き場所は、ファイルをそのまま上げられる静的ホスティング（Cloudflare Pages・Netlify のドラッグ＆ドロップなど）を使う。GitHub Pages に置く場合は gh-pages ブランチへのコミットになるので避ける。
- 公開版で条文を書き換えると「公開版では見本だけを試せます」と出る。AI の文案と e-Gov からの取り込みも使えない。

## テスト
```bash
npm test -w @pls/sim
npm test -w @pls/server
npm test -w @pls/city
node --experimental-strip-types data/baseline/check.ts
node --experimental-strip-types data/sections/check.ts
```

## 射程と限界（レポートにも明記）
- シミュレーションは道路 1 区間の横断面。交差点・逆走は扱わない。件数は較正しておらず、**案どうしの比較のための相対値**。
- 遵守率・区画の選び方などの人の行動は**仮定**（提案では変えられない）。
- 地上の歩行者の実測による較正はまだない（大丸有の人流オープンデータは G 空間情報センターへの登録が必要）。
- 歩道の幅は道路モデルの歩道部の面の幅で、条文の「有効幅員」の近似。千代田区の道路モデルには植樹帯の区分がないため植樹帯を含み、植生モデルで植栽が分かる一部（10,806 側のうち 6 側）だけ差し引いている。LOD3 のある区間（地上の延長の 23%）は LOD3 の面で測り直したが、千代田区の LOD3 は lodType 3.0（植栽・縁石を区分しない）なので、値はほとんど変わらない（`tools/city/roads/README.md`）。
- 勾配（LOD3 の標高から 2,274 区間）・交差点（4,324）・角の見通し（建物の壁を目の高さで切って計算）のデータはあるが、シミュレーションとスクリーニングにはまだ入れていない。縁石の段差は取れない（LOD3 3.0 に段差がなく、LOD2 は標高がすべて 0）。
- 千代田区の西側（番町・麹町など）は PLATEAU の道路モデルが LOD1 のみで歩道と車道を分けられず、都市スクリーニングに入っていない。

## 出典
- 3D都市モデル（Project PLATEAU）千代田区（2025年度）（国土交通省）を加工して作成
- 地理院タイル（国土地理院）
- 法令: e-Gov 法令検索の法令 API（デジタル庁）
- © OpenStreetMap contributors（ODbL）
- 画面はデジタル庁デザインシステムを参考にしている（デジタル庁の公式なサービスではない）
