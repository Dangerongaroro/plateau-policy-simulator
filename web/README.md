# PLATEAU 法令シミュレーター（Web）

新しいモビリティ（電動キックボード＝特定小型原付、自転車、自動配送ロボット＝遠隔操作型小型車、自動運転レベル4）の**条文を LLM が解釈して数値の規則（RuleSpec）にし、PLATEAU の実在の道路でシミュレーション**する。結果から**改正条文案（新旧対照表）を提案**させ、それも回す。条文を**千代田区のすべての道路**に当てて、どの通りがどう影響を受けるかを地図で示す。設計は [docs/DESIGN.md](docs/DESIGN.md)。

## 構成
| 場所 | 内容 |
|---|---|
| `packages/schema` | 型（RuleSpec・RoadSection・都市の型）。zod が正。LLM へ渡す JSON Schema もここから作る |
| `packages/sim` | シミュレーション本体（社会力モデル＋IDM、7 主体）。DOM に依存しない |
| `packages/city` | 条文を区内の全道路に当てるスクリーニング、建物の需要の配分、OSM 属性の重ね合わせ |
| `server` | ローカルサーバ（Hono）。LLM の呼び出しと検査、e-Gov 中継、提案の自動ループ、都市 API。シミュレーションは別スレッド |
| `app` | 画面（Vite + React + CesiumJS）。地図・条文・解釈・比較・都市・提案・レポート |
| `data/baseline` | 現行法（2026-11-07 時点）の条文の束と、正解の RuleSpec（**人の最終確認は未了**、確認箇所は README） |
| `data/sections` | 丸の内・大手町の 4 区間（PLATEAU 道路モデルから計測） |
| `data/calibration` | 較正用の実測データ（自動車・自転車。地上の歩行者の実測はまだない） |
| `data/eval` | LLM の解釈精度の測定結果 |
| `tools/` | PLATEAU・OSM のデータを作り直すスクリプト |

## 準備
```bash
cd web
npm install
```

### 大きい都市データ（Git に入れていない）
`data/city/roads.json`・`buildings-demand.json`・`road-attrs.json` は 1MB を超えるため、コミットしていない。無くても他の機能は動く（都市タブだけ使えない）。作り直す手順:
- `tools/city/roads/README.md`（PLATEAU 道路モデル tran、約 320MB をダウンロードして約 90 秒）
- `tools/city/demand/README.md`（PLATEAU 建物モデル bldg、約 2GB をダウンロード）
- `tools/city/attrs/README.md`（OpenStreetMap、Overpass API）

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
- 千代田区の西側（番町・麹町など）は PLATEAU の道路モデルが LOD1 のみで歩道と車道を分けられず、都市スクリーニングに入っていない。

## 出典
- 3D都市モデル（Project PLATEAU）千代田区（2025年度）（国土交通省）を加工して作成
- 地理院タイル（国土地理院）
- 法令: e-Gov 法令検索の法令 API（デジタル庁）
- © OpenStreetMap contributors（ODbL）
- 画面はデジタル庁デザインシステムを参考にしている（デジタル庁の公式なサービスではない）
