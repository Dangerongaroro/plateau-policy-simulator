# 現行法の基準線（正解 RuleSpec）

2026-11-07 時点の現行法を、条文本文を根拠に手で RuleSpec v2 にしたもの。用途は 2 つ。

1. **答え合わせ**: 同じ条文の束（`current-law.articles.json`）を LLM に渡して出た RuleSpec を、項目ごとにこのファイルと照合する。
2. **基準線**: LLM が `unspecified` とした値を、このファイルの値（`source: "baseline"` として）で埋める。

| ファイル | 中身 |
|---|---|
| `current-law.articles.json` | LLM に入力する条文の束。`[{docId, lawTitle, articlePath, text}]` 41 件。text は e-Gov 法令 API v2 の本文そのまま（改変なし） |
| `current-law.rulespec.json` | 正解の RuleSpec v2（7 主体 × 4 区画すべて） |
| `check.ts` | 検査。`node --experimental-strip-types web/data/baseline/check.ts`（リポジトリ直下から） |
| `build.mjs` | 初版を作った手順の記録（条文の選び方・値・根拠）。入力は案件フォルダの `work/law-articles.json`。**人が JSON を直したあとは JSON が正**で、build.mjs で上書きしない |

## 作り方

- 条文は `work/law-articles.json`（2026-11-07 に e-Gov API v2 から取得、93 件）から、4 モビリティと区画・速度・歩行者との関係に効くものだけ 41 件を選んだ。除外したものは下の表。
- `articlePath` は「条＋第N項＋第M号＋イロハ」で機械的に作った。項が一つしかない条も「第一項」を付けている（例: 施行令 `第二十六条第一項第一号`。慣用では「第二十六条第一号」）。
- 値はすべて束の条文から読んだ。束にない条文に頼った値は `unspecified` か `interpretation` にし、note に何が束にないかを書いた。記憶だけで `law` にした値はない。

### source の判断基準

| source | 付けた場合 | evidence |
|---|---|---|
| `law` | 引用した文言からその値が直接読める（enum への対応づけが一意なものを含む） | 1 件以上。quote は同じ docId・articlePath の text に一字一句含まれる |
| `interpretation` | 根拠の条文はあるが、束にない条文の補い・enum の選び方・区画の読み替えなど解釈を含む | 1 件以上＋ `choiceId`。別解は `interpretationChoices` に JSON ポインタつきで |
| `unspecified` | どの条文にも定めがない。value には一般的な扱いを入れ、note は「条文外の一般的な扱い: …」で始める | 空 |
| `baseline` | 使わない（このファイル自体が基準線） | — |

通行できない区画（access が prohibited）の速度・義務・位置は `unspecified`（「該当なし」）にした。

件数: law 44・interpretation 30・unspecified 96（値の総数 170）、quote 120 件、interpretationChoices 12 件。

### 交差点の手前の速さ（cornerApproach、2026-11-15 追加）

「交差点の手前○メートル以内では時速○キロメートル以下（徐行）」を表す値を、7 主体 × 4 区画のすべてに足した（28 個。上の unspecified 96 のうち 28）。現行法では**すべて「定めなし」（unspecified、required: false）**にした。調べた条文（e-Gov 法令 API v2 で 2026-11-15 に取得。条文の束には入れていない）:

| 条文 | 内容 | 扱い |
|---|---|---|
| 第四十二条第一号 | 左右の見とおしがきかない交差点に入ろうとするときは徐行（交通整理が行なわれている場合・優先道路を通行している場合を除く） | 数値も距離もない。歩道では第六十三条の四第二項・第十七条の二第二項で歩道の全体がすでに徐行なので、入れても速さは変わらない |
| 第三十六条第三項 | 優先道路・明らかに広い道路に入ろうとするときは徐行 | 同上。車道の角はシミュレーションで扱わない |
| 第三十六条第四項 | 交差点では「できる限り安全な速度と方法」 | 数値がない |
| 第二条第一項第二十号 | 徐行＝「直ちに停止することができるような速度」 | 数値がない（シミュレーションでは時速 10km とみなす。今までと同じ） |
| 第三十条第三号・第三十八条第三項 | 「手前の側端から前に三十メートル以内」 | 距離の書き方の例。逆向きの仕組みのひな形と、範囲の数値がないときの仮定（30m）に使った |

条文の束（`current-law.articles.json`）に第四十二条などを足さなかったのは、束を変えると、目標から探した案の AI の読み返し（`data/inverse/ai-readback.json`。条文の束のハッシュで使い回す）とデモの条文がすべて作り直しになるため。値が「定めなし」なので、束に入れなくても計算は変わらない。

## 検査（check.ts）

| | 内容 | 結果（2026-11-07） |
|---|---|---|
| 自己テスト | 漢数字の読み取り（二十・百九十・〇・六〇・一万二千 など 12 例） | OK |
| (a) | zod の RuleSpec v2 で parse | OK |
| (b) | すべての quote が articles.json の同じ docId・articlePath の text に含まれる（なければ同じ法令のどこにあるかを表示） | OK（120 件） |
| (c) | law / interpretation に evidence 1 件以上、unspecified は 0 件で note に「条文外の一般的な扱い」、baseline なし | OK |
| (d) | law の数値（9 件）が quote の漢数字・算用数字から読める | OK |
| 付加 | interpretation に choiceId がある、choiceId が interpretationChoices にある、changes の path が実在し値が今と違う、別解を当てても schema を満たす | OK |

壊した版で NG になることも確かめた（値 20→25、quote の改変、evidence なしの law でそれぞれ NG）。

(b) は「文言が存在するか」だけを見る。引用がその値を本当に支えているか（ただし書きで覆っていないか等）は機械では見ていないので、下の一覧で人が確認する。

## 束から除外した条文（law-articles.json の添字）

| 添字 | 条文 | 理由 |
|---|---|---|
| 1, 2, 7, 35–37, 57–59 | 施行規則 第1条の2の2第1号・第9条の2の2・第1条の6第1号、保安基準 第1条第1項第13号の6 | 車体の大きさ。RuleSpec に欄がない |
| 3, 5, 6, 8, 9 | 施行規則 第1条の2の2第2号イ・ハ・ホ、保安基準 第66条の17 | 出力・速度設定・表示灯の装備。区画・速度に効かない |
| 16, 17 | 道交法 第17条の3 | 路側帯の通行。区画に路側帯がない |
| 18, 34 | 道交法 第17条第3項・第63条の3 | 自転車道。区画に自転車道がない |
| 20 | 道交法 第34条第3項 | 交差点の右折 |
| 31, 32 | 施行令 第1条の2 | 道路の設計（路側帯・通行帯の幅員） |
| 38–40 | 施行規則 第1条の3 | 電動アシストの補助の基準。速度の上限ではない |
| 48 | 道交法 第63条の5 | 並進 |
| 53–55, 86–92 | 道交法 第125条、施行令 第45条・別表第六 | 反則制度・反則金 |
| 61, 67 | 施行規則 第1条の7、道交法 第14条の4 | 非常停止装置・標識の表示 |
| 69, 70 | 道交法 第15条の3第1項第2・3号 | 届出事項の細部 |
| 71, 72 | 道交法 第2条第1項第11号の3、施行規則 第1条の4 | 移動用小型車（主体にない） |
| 74 | 道路運送車両法 第41条第2項 | 自動運行装置の定義（定義は道交法第2条第1項第17号の2 で足りる） |
| 76–85 | 道交法 第75条の12第2項〜第75条の21 | 特定自動運行の申請事項・許可基準・主任者・遵守事項 |

## 人が確認すべき箇所の一覧

最終確認はユーザーが行う前提。上から順に重要。

1. **自転車の歩道の条件**（`/mobilities/bicycle/zones/sidewalk`）: 標識・児童幼児（maxAge 12）・70 歳以上・身体障害（other）・やむを得ないとき（unavoidable）。児童＝13 歳未満は第14条第3項（束にない）による。maxAge を「以下」と読んだ（choice `bicycle_child_age`）。
2. **自転車専用通行帯を誰が通れるか**（各主体の `zones/bike_lane/access`）: 専用通行帯の通行区分の条文が束にない。自転車 allowed（interpretation）、特定小型原付 allowed（interpretation、choice `escooter_bike_lane`）、歩行者・ロボット prohibited（interpretation）、自動車・L4 prohibited（unspecified）。
3. **普通自転車通行指定部分**（`zones/sidewalk_bike`）: 自転車・特例原付は条件つき（指定部分の標示を条件に含めた、choice `sidewalk_bike_part_sign`）、歩行者・ロボット allowed。第10条第3項（指定部分を避ける努力義務）が束にない。
4. **特例特定小型原付の歩道の標識**（`/mobilities/escooter_sidewalk/zones/sidewalk/conditions`）: 普通自転車歩道通行可と同じ標識と読んだ（choice `escooter_sidewalk_sign`）。年齢・やむを得ないときの条件は付けていない（第17条の2 にない）。第17条の2第1項第3号は law-articles.json に収録されていない。
5. **pedestrianDuty の enum の選び方**（choice `duty_enum_mapping`・`robot_yield_enum`）: 歩道は slow、指定部分は stop_when_obstructing、ロボットは no_obstruct。下の「シミュレーションへの影響」も参照。
6. **6km/h の置き場所**（choice `sidewalk_6kmh_as_zone_limit`）: 特例原付・ロボットとも vehicleMaxSpeedKmh = 6、区画の speedLimitKmh は null。
7. **特定小型原付の車道の速度**（choice `escooter_roadway_speed`）: 施行令第11条の原付 30km/h を入れた（自動車は null＝区間の規制速度）。
8. **左側端**（choice `left_edge_with_lanes`）: 第18条第1項は車両通行帯のある道路を除く。丸の内の多くの道路は車両通行帯があるので、厳密には第20条（束にない）の領分。
9. **側方通過**（`carPassing`）: appliesTo = 自転車・特定小型原付（両モード）、間隔 null、slowWhenClose required true・speedKmh null。歩行者の側方通過（第18条第2項）は pedestrianDuty に入れず none とした（choice `ped_side_pass_18_2`）。
10. **unspecified の一般的な扱い**: 特に `/mobilities/car/minAge` = 18（普通免許、第88条・束にない、confidence low）と、自動車・L4 の bike_lane prohibited。

## シミュレーションへの影響（packages/sim/src/rules.ts を読んで気づいた点。このフォルダの外なので直していない）

- `rider_age` の条件は、シミュレーション（packages/sim/src/rules.ts）では利用者を全員 30 歳とみなして判定する（13 歳未満・70 歳以上の条件は満たさない）。2026-11-07 に修正済み（以前は常に true で、標識のない歩道を全員が通れてしまっていた）。
- 第十八条第三項の「十分な間隔」は数値の定めがないため null。シミュレーションでは仮定として 1.0m とみなし、解釈の分かれ目 `side_pass_clearance` で 1.5m も回せる（2026-11-07 追加、独立監査 D-1(a)）。
- `pedestrianDuty` が `stop_when_obstructing` / `no_obstruct` のときは譲りだけで徐行の上限はかからない（slow のときだけ上限）。歩道を slow にしたのはこのため。
- `SLOW_PASS_DEFAULT_MS`（20km/h）の根拠は条文にない（コメントどおり要確認）。
