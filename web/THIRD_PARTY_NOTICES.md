# 第三者のソフトウェアとデータ

道の条文ラボ（web/app）が使っている、他の人が作ったソフトウェアとデータの一覧です。
道の条文ラボは、政府の提供するサービスではありません。

## ソフトウェア

### デジタル庁デザインシステム HTML 版のコード（design-system-example-components-html）
- 使い方: 部品の CSS（ボタン・フォーム・手順・通知バナー・表・開閉・ドロワーなど）を web/app/src/vendor/dads/ に写し、青の直書きの色をキーカラーに置き換えて使っています。
- 版: commit caa50d7（2026-10-21）
- 出典: https://github.com/digital-go-jp/design-system-example-components-html
- ライセンス: MIT License（全文は web/app/src/vendor/dads/LICENSE）

```
MIT License

Copyright (c) 2025 デジタル庁

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### @digital-go-jp/design-tokens 2.1.0
- 使い方: 色・文字・角丸・影のトークン（dist/tokens.css）
- 出典: https://github.com/digital-go-jp/design-tokens
- ライセンス: MIT License（Copyright (c) デジタル庁。全文は node_modules/@digital-go-jp/design-tokens/LICENSE）

### CesiumJS 1.146.0
- 使い方: 通りの 3D 表示（「3Dで見る」を押したときだけ読み込みます）
- 出典: https://cesium.com/platform/cesiumjs/
- ライセンス: Apache License 2.0（Copyright 2011-2026 CesiumJS Contributors。全文は node_modules/cesium/LICENSE.md。Cesium が含む第三者のコードは node_modules/cesium/ThirdParty.json）

### Leaflet 1.9.4
- 使い方: まとめの 2D 地図
- 出典: https://leafletjs.com/
- ライセンス: BSD 2-Clause License（Copyright (c) 2010-2023, Volodymyr Agafonkin; Copyright (c) 2010-2011, CloudMade。全文は node_modules/leaflet/LICENSE）

### React 18.3.1・React DOM 18.3.1
- 出典: https://react.dev/
- ライセンス: MIT License（Copyright (c) Meta Platforms, Inc. and affiliates.）

### zod
- 使い方: 型の定義（packages/schema）。シミュレーションの塊でだけ読み込みます。
- ライセンス: MIT License（Copyright (c) 2025 Colin McDonnell）

### Hono 4.13.17
- 使い方: ローカル版のサーバ（server/）
- 出典: https://hono.dev/
- ライセンス: MIT License（Copyright (c) 2021 - present, Yusuke Wada and Hono contributors。全文は node_modules/hono/LICENSE）

### Vite 7.3.7
- 使い方: 画面の開発サーバとビルド（公開版の静的ファイルもこれで作る）
- 出典: https://vite.dev/
- ライセンス: MIT License（全文と、Vite が同梱する依存の一覧は node_modules/vite/LICENSE.md）

## フォント

### Noto Sans JP
- 配信: Google Fonts
- ライセンス: SIL Open Font License 1.1

## データ

- 3D都市モデル（Project PLATEAU）千代田区（2025年度）（国土交通省）を加工して作成 — https://www.geospatial.jp/ckan/dataset/plateau-13101-chiyoda-ku-2025
- 地理院タイル（淡色地図）（国土地理院） — https://maps.gsi.go.jp/development/ichiran.html
- 道路の属性: © OpenStreetMap contributors（Open Database License） — https://www.openstreetmap.org/copyright
- 交通規制（普通自転車歩道通行可・普通自転車専用通行帯・一方通行・最高速度）: 「交通規制情報」（公益財団法人日本道路交通情報センター）（https://www.jartic.or.jp/service/opendata/ 、2026年9月分・2026年11月1日公開を 2026年11月15日に利用）を加工して作成。東京都（警視庁）の CSV から千代田区付近の線の規制を選び、道路の区間に重ねました。利用規約: https://www.jartic.or.jp/d/opendata/riyou_kiyaku.pdf （出典の記載が必要。クリエイティブ・コモンズ 表示 4.0 国際と互換）。加工した情報は、同センターや国が作ったものではありません。
- 法令: e-Gov法令検索の法令データ — https://laws.e-gov.go.jp/ 。画面に表示する改正案は試案で、法的な効力はありません。
