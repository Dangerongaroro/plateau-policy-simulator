# 段階 6・7：スライドと動画（報告）

- 2026-11-17、スライドと動画の担当（Claude Opus 5.5）。「確かめた」はコマンド・画像で確かめたこと。

## できたもの（Git の外。1MB を超えるので入れない）
| ファイル | 中身 |
|---|---|
| `edo-demo/edo-chiwari-slides.pdf`（リポジトリと同じ階層） | スライド 11 枚、1920×1080、4.4MB |
| `edo-demo/edo-chiwari-demo.mp4` | 178.6 秒、1920×1080・30fps・H.264（High）・無音の AAC・字幕焼き込み、28MB |
| `edo-demo/edo-chiwari-demo.srt` | 字幕 31 個（動画と同じ時刻） |
| `edo-demo/stills/` | 場面の静止画 8 枚（字幕なし） |
| `edo-demo/video-work/` | 中間ファイル（フレーム・録画・切り出し・字幕の画像・印）。消してよい。下の手順で作り直せる |

## Git に入れたもの
- スライドの元：`docs/edo/slides-src/slides.html`・`build-pdf.mjs`・`make-img.sh`・`img/`（JPEG 9 枚、いちばん大きいもので 0.32MB）。
- 動画の元：`docs/edo/video/cues.json`（字幕）・`docs/edo/video/scripts/`（lib・timing・cards・record・sync・edit・stills）。
- `docs/edo/narration.md`（台本）、`docs/edo/facts-check.md`（数値の照合表）、`docs/edo/facts_check.py`（機械の照合）、`docs/edo/.gitignore`（mp4・pdf などを入れない）。

## 作り直す手順
```sh
cd web-edo && npm run build && npm run preview          # 静的版 http://127.0.0.1:5192/ を出しておく
cd docs/edo/video/scripts
node timing.mjs                # 1. 字幕の表示時間（1 字 0.13 秒＋0.8 秒、最短 2.4 秒）→ edo-demo/video-work/audio/timing.json
node cards.mjs                 # 2. 字幕・タイトル・エンドカードの画像（2 行を超える・はみ出すと警告）
GPU=1 node record.mjs          # 3. 画面を操作して録る（CDP の screencast。約 3 分）
node sync.mjs main             # 4. フレームを 30fps の動画にし、印を動画の時刻に直す
node edit.mjs                  # 5. 切り出し・字幕・省略の注記・カードをつなぐ → edo-demo/edo-chiwari-demo.mp4・.srt
node stills.mjs                # 6. 静止画 → edo-demo/stills/
cd ../../slides-src && ./make-img.sh && node build-pdf.mjs   # スライドの画像と PDF（はみ出し・改行の検査つき）
python3 -I ../facts_check.py   # スライドと字幕の数を numbers.json に照らす
```
- Playwright は `web-edo/node_modules/playwright`（1.64.1）、ffmpeg は `/opt/homebrew/bin/ffmpeg`（9.0.1。シェルの `which ffmpeg` が指す `~/.local/ffmpeg` は libass がなく動かなかった）。置き場所は環境変数 `EDO_DEMO_DIR`・`APP_URL`・`FFMPEG`・`PLAYWRIGHT_DIR` で変えられる。
- 道の条文ラボ（`plateau-demo/v8/scripts/`・`submission/slides-src/build-pdf.mjs`）を写して直した。元は書き換えていない。

## 作り方の要点
- 録画は画面の CSS 1280×720・倍率 1.5（出力 1920×1080）。説明欄の文字（15px）を動画で読める大きさにするため。道の条文ラボは 1920×1080・倍率 1 だった。
- 字幕は地図の側（左 1320px）の下に置き、右の説明欄を隠さない。
- 地図の読み込みの待ち（2〜16 秒）は切り、切れ目から 3.2 秒「⏩ 地図の読み込みの待ち時間 約N秒を省略」を出す（N は録画ごとに測る）。
- 場面 5 は、字幕が言う数のカード（足元 → 防火地域 → 幅4m未満の道）が、その字幕の間に画面に出るよう切り出しを並べた（edit.mjs の EDL）。
- 場面 1 の最初は録画を 0.29 倍の速さで伸ばした（地図は止まっているので見た目は変わらない。カーソルの動きだけが遅い）。

## 確かめたこと
- PDF：build-pdf.mjs の検査（はみ出し・箱からの文字のはみ出し・改行の位置）で警告なし。11 ページすべてを画像にして目で見た（はみ出し・重なり・誤字なし）。
- 動画：ffprobe で 176.43 秒・1920×1080・30fps・H.264 High・AAC 48kHz。字幕 30 個それぞれの中央のコマとタイトル・エンドカードを画像にして目で見た。字幕が数を言うとき、その数が説明欄かカードに出ている（facts-check.md の表）。
- 数：`facts_check.py` で、スライドと字幕の数がすべて numbers.json の値か計画で決めた数だった。表で 1 つずつ照らした（facts-check.md）。
- 日本語：道の条文ラボの jtools の yomiyasu（3.1.0）と textlint を、写した場所（scratchpad）でスライドと字幕にかけた。字幕は 0 件。スライドは「土台」（AI 頻出語）・間だけの読点・「の比べ」を直した。「― 違いははっきりしない」はアプリの画面と同じ言い方なので残した。

## 計画から変えた点
1. スライドは 11 枚（計画は 10〜12 枚）。「弱いところ」は「場所で見る」として、谷と坂の周りの幅4m未満の道の割合を示した。監査 1 のあとの結論（灰色と白では違いがはっきりしない）を並べて書いた。
2. 動画は計画 3.4 の筋書きの 8 段ではなく、アプリの 8 場面の順にした（監査 1 で筋書きが変わったため）。長さ 176.4 秒。
3. 声は入れず字幕だけ（計画と道の条文ラボのとおり。音声合成は使っていない）。
4. 録画の画面の大きさを 1280×720・倍率 1.5 にした（上の理由）。
5. スライドの画面写真は、別の撮影スクリプト（shots.mjs）を作らず、録画から切り出した（make-img.sh）。同じ画面を二度撮らないため。スマホの幅の写真だけ、実装の写真（`edo-demo/shots-impl/375x812_03.png`）を使った。
6. アプリのコードとデータは変えていない。

## 残った問題・確かめていないこと
- 使い手の需要は仮説のまま（ガイドの方に聞いていない）。スライド 2・9・10 と字幕 2 に書いた。
- 色の読み取りのラベルは AI。灰色＝町屋か組屋敷かは、歴史に詳しい人の確認がない。立ち寄り点の位置は推定。
- CODH の位置合わせ画像の利用条件（施主の判断）。動画・PDF を公開する前に要る。
- 録画は GPU=1（ヘッドレスの Chromium、Metal）で撮った。画面の滑らかさは平均 14.5fps（30fps の動画にするとき前のコマをくり返す）。
- スライドは Google Fonts の Noto Sans JP を読む（ネットにつながっていないと別のフォントになる）。
- 最終監査（計画 6.8）はまだ。

## 監査 2 のあとの作り直し（2026-11-18）
- 監査 2 の直し（`docs/edo/AUDIT-2-RESPONSE.md`）のあと、同じ手順で静的版・動画・スライドを作り直した。
- 動画：178.6 秒・字幕 31 個（字幕 23 を 2 つに分けた）。エンドカード 8 秒（利用条件の行を足した）。字幕 31 個の中央のコマとエンドカードを画像にして見た。
- スライド：11 枚・4.4MB。build-pdf.mjs の検査で警告なし。直したページ（3・6・8・9・10・11）を画像にして見た。
- 置き場所の既定値は、個人のフォルダー名を書かず、リポジトリと同じ階層の `edo-demo/` にした（環境変数 `EDO_DEMO_DIR` で変えられる）。

## 日本語の推敲のあとの作り直し（2026-11-18）
- 推敲（`docs/edo/reports/proofreading.md`）で画面・スライド・字幕の文を直したあと、同じ手順で静的版・動画・スライドを作り直した。
- 動画：178.9 秒・字幕 31 個。字幕 31 個の中央のコマとエンドカードを見た。スライド：11 枚・4.4MB、警告なし、11 ページすべてを見た。
