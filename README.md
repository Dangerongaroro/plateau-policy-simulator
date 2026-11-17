# plateau-policy-simulator
PLATEAUを活用した法制度・都市政策シミュレーションの検討

## 自転車の通行空間 政策シミュレーション（プロトタイプ）

東京の幹線道路の片側（歩道 3.5m＋車道 6.5m、200m 区間）を対象に、自転車の通行ルールや通行空間が変わったときに、歩行者・自転車・車の流れと安全性がどう変わるかを比べる。

| シナリオ | 内容 |
|---|---|
| A 現状 | 自転車の通行空間なし。自転車は歩道と車道端を行き来する |
| B 自転車専用通行帯 | 車道の左端 1.5m を自転車専用通行帯にする |
| C 歩道上の通行指定部分 | 歩道の車道側 1.5m を自転車の通行指定部分にする |
| D 専用通行帯＋取り締まり強化 | B に加えて、歩道走行の取り締まりで遵守率が上がる |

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
- 画面で見る：`UnityProject` を Unity Hub で開き、`Assets/PolicySim/Scenes/BikeLaneDemo.unity` を再生。左上のボタンでシナリオを切り替える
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
- 道路の幅は固定値。次は PLATEAU SDK で道路モデルを読み込み、SDK の「道路調整 > 生成」で作る道路ネットワーク（`PLATEAURnStructureModel`）の歩道・車線の幅から `Scenario` を作る
  - 都市モデルの読み込み：メニュー「PLATEAU > PLATEAU SDK」の「インポート」でサーバーから東京都のデータセットを選び、範囲を選ぶ
