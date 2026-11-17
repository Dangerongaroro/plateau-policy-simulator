# 江戸の地割り：起動方法と検証結果（実装の段階 1〜3）

- 作成：2026-11-17、実装担当（Claude Opus 5.5）。後の担当（監査・スライド・動画）向け。
- 「確かめた」はコマンド・ブラウザで確かめた事実。「推測」は確かめていない。
- 段階ごとの報告：`docs/edo/reports/data.md`・`numbers.md`・`impl.md`。数値の正：`docs/edo/numbers.md`。用語：`docs/edo/glossary.md`。利用条件：`docs/edo/license.md`。

## 1. 起動
```
cd web-edo && npm install && npm run build && npm run preview     # 静的版 http://127.0.0.1:5192/
cd web-edo && npm run dev                                         # 開発用 http://127.0.0.1:5191/
```
- 先にデータが要る：`web-edo/public/data/terrain.bin` は Git に入れていない（1.5MB）。ないときは `python3 Tools/edo/build_terrain.py`（PLATEAU の dem が要る。`python3 Tools/edo/fetch_bunkyo.py` で落とす）。手順の全体は `docs/edo/data.md` の 7 節。
- 静的版は `web-edo/dist/` をそのまま置けば動く（相対パス）。建物 3D Tiles と地理院タイルは実行時にインターネットから読む。
- 作品名・副題・コース・立ち寄る場所は `web-edo/src/config/course.json` の 1 か所で変える（`build_numbers.py` も場所をここから読む。場所を変えたら `python3 Tools/edo/build_numbers.py` を走らせ直す）。

## 2. 検査
```
cd web-edo && npm run typecheck && npm test                       # 型・カードと文の値（Node 8 件）・集計の式（Python 13 件）
python3 Tools/edo/check_data.py --rebuild                         # データの件数・範囲・一時フォルダーに作り直して同じか（本物は上書きしない）
node web-edo/scripts/walkthrough.mjs <写真の出力先> http://127.0.0.1:5192/ 1440x900 768x1024 375x812
```
- walkthrough は devDependencies の Playwright 1.64.1 を使う（ブラウザーがなければ `npx playwright install chromium`）。全 8 場面を「次へ」で通し、地図の読み込み（`html[data-map=ready]`）を待って写真を撮る。カードの値と numbers.json の一致、出典の画面、横スクロールの有無、コンソールのエラーを見る。GPU=1 で画面のあるブラウザを使う。

## 3. 検証の結果（2026-11-17、確かめた）
- `npm run typecheck`：エラーなし。`npm test`：Node 5 件・Python 9 件とも合格。
- `check_data.py --rebuild`：すべて OK（13 ファイルが作り直して同じ）。
- 静的版を 5192 で配り、Playwright 1.64.1（Chromium ヘッドレス＋SwiftShader）で、PC 1440×900・タブレット 768×1024・スマホ 375×812 の 3 つで全 8 場面を通した。
  - 全場面で地図の読み込みが終わった（待ち時間 2.6〜18.0 秒）。
  - 数で比べる：カード 7 枚の値が numbers.json と一致。
  - 出典とライセンスの画面に、国立国会図書館・CODH・PLATEAU・地理院がある。
  - 横スクロールなし。コンソールのエラー 0 件。
- 写真：`/Users/okatomo/Desktop/コンペ/開発/edo-demo/shots-impl/`（`<幅>x<高さ>_<場面>.png` 24 枚＋出典の画面 3 枚＋report.json）。
- 静的版の大きさ：18MB（Cesium 8.8MB、データ 5.1MB、JS・CSS 4.2MB）。

## 4. 確かめていないこと
- 画面のあるブラウザ（GPU=1）と、実機のタブレット・スマホ。
- 建物の浮き沈みの細かい量（3D Tiles の最低の高さと地形が 0.1m 以内で合うことだけ確かめた。data.md 5 節）。
- 立ち寄る場所の正確な位置（赤門・炭団坂・鐙坂は推定で「あたり」と書いた）。
- 色の読み取りのラベルを人が確かめること（AI が付けた）。
- CODH の位置合わせの画像に限った利用条件（license.md）。

## 5. 計画から変えた点（理由は各報告）
1. 建物の 3D は LOD1（LOD2 はコースの 3.4% の棟だけ）。
2. 道の幅は LOD1 の道路の面と距離変換で求めた（メッシュ 53394650 に LOD2 がない）。
3. 土地利用（luse の MVT）は使わなかった。
4. 色の読み取りの当たり具合は、調整に使った 200 点に加え、調整に使っていない 100 点で示した。
5. 区域で比べると「幅4m未満の道」に違いがはっきりしなかった。筋書きの「町屋の跡の谷は道が細い」はやめ、「谷には細い道が多いが、江戸の土地の種類だけでは説明できない」とした。
6. 建物を出す場面は、高さの強調を 1 倍にした（Cesium では建物の高さも強調されるため）。
7. 立ち寄り点は 8 場面（場所 4 か所＋全体・カード・限界）。

## 6. 録画の担当へ
- 待つ印：`html[data-map="ready"]`（場面ごとに loading → ready）、`html[data-stop]`（場面の id）、`html[data-tiles="loaded"]`（建物を読み終えた）、`.app[data-stop-index]`。
- 次へのボタン：`[data-next]`。キーボードの → ← でも進める。
- 場面の id：bunkyo・terrain・landuse・buildings・cards・kikuzaka・tandan・limits。
- 2 場面目（台地と谷）と 8 場面目は、地形のタイルの読み込みに 15〜18 秒かかった（ヘッドレス）。録画では切って「省略」の札を出す（(A) と同じ）。

## 7. 監査 1 のあとの検証（2026-11-17、確かめた）
- 対応の一覧：`docs/edo/AUDIT-1-RESPONSE.md`。
- `npm run typecheck`：エラーなし。`npm test`：Node 8 件・Python 13 件とも合格。
- `check_data.py --rebuild`（一時フォルダーに作り直し）：13 の出力と numbers.md・classify-check.md が本物と同じ。
- 監査の `docs/edo/audit/coverage_check.py` の値（白 41.0%・灰色 45.0%・赤 40.3%・全体 41.7%）と、numbers.json の値が一致。
- 静的版を 5192 で配り、PC 1440×900・タブレット 768×1024・スマホ 375×812 で全 8 場面を通した。全場面で地図の読み込みが終わり、カード 8 枚の値が numbers.json と一致。出典の画面あり、横スクロールなし、コンソールのエラー 0 件。
- スマホ：出典欄を畳んだとき地図に重なるのは 32px（8.2%）。ボタンで全文が開く（`375x812_credits-open.png`）。スライダーにフォーカスして → を押しても場面は進まない。
- 写真：`/Users/okatomo/Desktop/コンペ/開発/edo-demo/shots-impl/`（撮り直した）。
