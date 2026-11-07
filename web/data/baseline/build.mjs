// 基準線（現行法の正解 RuleSpec）と条文の束を作る。出力: web/data/baseline/current-law.{articles,rulespec}.json
import fs from "node:fs";
import { fileURLToPath } from "node:url";
// 使い方: node data/baseline/build.mjs <law-articles.json のパス>（e-Gov から取得した条文。調査 RESEARCH-LAW-001 の成果物）
const SRC = process.argv[2] ?? "law-articles.json";
const OUT = fileURLToPath(new URL(".", import.meta.url));
const raw = JSON.parse(fs.readFileSync(SRC, "utf8"));

const KAN = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
function kan(n) {
  if (n < 10) return KAN[n];
  if (n < 20) return "十" + (n % 10 ? KAN[n % 10] : "");
  return KAN[Math.floor(n / 10)] + "十" + (n % 10 ? KAN[n % 10] : "");
}
function articlePath(x) {
  let p = x.article;
  if (x.paragraph) p += `第${kan(Number(x.paragraph))}項`;
  if (x.item) {
    const [num, ...rest] = x.item.split("-");
    const [a, b] = num.split("の");
    p += `第${a}号` + (b ? `の${b}` : "") + rest.join("");
  }
  return p;
}

// 選んだ条文（law-articles.json の添字）
const SELECT = [0, 4, 10, 11, 12, 13, 14, 15, 19, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 33, 41, 42, 43, 44, 45, 46, 47, 49, 50, 51, 52, 56, 60, 62, 63, 64, 65, 66, 68, 73, 75];
const articles = SELECT.map((i) => ({
  docId: raw[i].law_id,
  lawTitle: raw[i].law_title,
  articlePath: articlePath(raw[i]),
  text: raw[i].text,
}));
const seen = new Set();
for (const a of articles) {
  const k = a.docId + a.articlePath;
  if (seen.has(k)) throw new Error("dup " + k);
  seen.add(k);
}
fs.writeFileSync(`${OUT}/current-law.articles.json`, JSON.stringify(articles, null, 2) + "\n");
const byIdx = Object.fromEntries(SELECT.map((i, j) => [i, articles[j]]));

// ---- 部品 ----
const E = (i, quote, supports) => ({ docId: byIdx[i].docId, articlePath: byIdx[i].articlePath, quote, supports });
const P = (value, source, evidence = [], note = "", confidence = "high", choiceId = null) => ({ value, source, evidence, note, confidence, choiceId });
const U = (value, note, confidence = "medium") => P(value, "unspecified", [], `条文外の一般的な扱い: ${note}`, confidence, null);
const NA = (value) => U(value, "通行できない区画のため該当なし");

// よく使う根拠
const ev = {
  roadway17: (s) => E(23, "と車道の区別のある道路においては、車道を通行しなければならない", s),
  ped10_2: (s) => E(64, "歩道等と車道の区別のある道路においては、次の各号に掲げる場合を除き、歩道等を通行しなければならない", s),
  ped10_1: (s) => E(63, "歩道又は歩行者等の通行に十分な幅員を有する路側帯（次項及び次条において「歩道等」という。）", s),
  robot4: (s) => E(62, "歩行者若しくは遠隔操作型小型車（遠隔操作により道路を通行しているものに限る。）（次条から第十三条の二までにおいて「歩行者等」という。）", s),
  pedInPart: (s) => E(45, "当該普通自転車通行指定部分を通行し、又は通行しようとする歩行者がないとき", s),
  left18: (s) => E(19, "特定小型原動機付自転車及び軽車両（以下「特定小型原動機付自転車等」という。）にあつては道路の左側端に寄つて", s),
  left18exc: (s) => E(19, "車両通行帯の設けられた道路を通行する場合を除き", s),
  side18_2: (s) => E(50, "歩行者の側方を通過するときは、これとの間に安全な間隔を保ち、又は徐行しなければならない", s),
  speed22sign: (s) => E(25, "道路標識等によりその最高速度が指定されている道路においてはその最高速度を", s),
  speed22gov: (s) => E(25, "その他の道路においては政令で定める最高速度をこえる速度で進行してはならない", s),
  moped30: (s) => E(26, "原動機付自転車にあつては三十キロメートル毎時とする", s),
};

// 歩道を通らない区画の速度・義務・位置の既定（通行不可）
const naZone = (access) => ({ access, conditions: [], speedLimitKmh: NA(null), pedestrianDuty: NA("none"), position: NA("any") });

// 車両が車道・自転車専用通行帯にいるときの歩行者への義務（第18条第2項）
const sidePassDuty = () =>
  P("none", "interpretation", [ev.side18_2("車両は歩行者の側方を通過するとき安全な間隔か徐行が必要。")],
    "第18条第2項は歩行者の側方を通過する場面の義務で、歩行者が原則いない車道・自転車専用通行帯では常時の義務にならないため none とした。", "medium", "ped_side_pass_18_2");

// ---- 主体ごと ----
const pedestrian = {
  status: U("permitted", "歩行者の通行を許可・届出の対象とする条文はない"),
  vehicleMaxSpeedKmh: U(null, "歩行者に速度の定めはない"),
  minAge: U(null, "歩行者に年齢の制限はない"),
  helmet: U("none", "歩行者にヘルメットの定めはない"),
  zones: {
    sidewalk: {
      access: P("allowed", "law", [ev.ped10_2("歩道と車道の区別がある道路では歩行者等は歩道等を通行する。"), ev.ped10_1("第十条の「歩道等」は歩道又は十分な幅員の路側帯。")], "第十条第二項各号（例外）は束に含めていない。"),
      conditions: [],
      speedLimitKmh: U(null, "歩行者に速度の定めはない"),
      pedestrianDuty: U("none", "歩行者どうしの義務の定めはない"),
      position: U("any", "歩道内の位置の定めはない（第十条第一項の右側端は歩道のない道路の規定）"),
    },
    sidewalk_bike: {
      access: P("allowed", "law", [
        ev.ped10_2("普通自転車通行指定部分も歩道の一部なので、歩行者等が通行する歩道等に含まれる。"),
        ev.pedInPart("指定部分を歩行者が通行することを前提にした文言で、歩行者は指定部分を通れる。"),
      ], "第十条第三項（歩行者等は普通自転車通行指定部分をできるだけ避ける努力義務）は束に未収録。", "medium"),
      conditions: [],
      speedLimitKmh: U(null, "歩行者に速度の定めはない"),
      pedestrianDuty: U("none", "歩行者どうしの義務の定めはない"),
      position: U("any", "指定部分の中の位置の定めはない"),
    },
    bike_lane: {
      ...naZone(P("prohibited", "interpretation", [ev.ped10_2("歩道等と車道の区別がある道路では歩行者等は歩道等を通る。自転車専用通行帯は車道の一部と読む。")],
        "自転車専用通行帯が車道の一部（車両通行帯）であることは束の条文に書かれていない。", "high", "bike_lane_is_roadway")),
    },
    roadway: {
      ...naZone(P("prohibited", "law", [ev.ped10_2("歩道等と車道の区別がある道路では歩行者等は歩道等を通行しなければならない。")], "横断など第十条第二項各号の例外は束に含めておらず、シミュレーションでも扱わない。")),
    },
  },
};

// 普通自転車の歩道通行の条件（第63条の4第1項第1〜3号・施行令第26条）
const bicycleSidewalkConds = () => [
  { type: "signage", sign: "bicycle_sidewalk_ok" },
  { type: "rider_age", minAge: null, maxAge: 12 },
  { type: "rider_age", minAge: 70, maxAge: null },
  { type: "other", text: "運転者が内閣府令で定める身体の障害を有する者（施行令第二十六条第三号。束に未収録）" },
  { type: "unavoidable" },
];
const bicycleSidewalkEvidence = () => [
  E(41, "第十七条第一項の規定にかかわらず、歩道を通行することができる", "次の各号のいずれかに当たるとき普通自転車は歩道を通行できる（条件つき）。"),
  E(42, "道路標識等により普通自転車が当該歩道を通行することができることとされているとき", "第1号: 普通自転車歩道通行可の標識等 → signage bicycle_sidewalk_ok。"),
  E(43, "児童、幼児その他の普通自転車により車道を通行することが危険であると認められるものとして政令で定める者であるとき", "第2号: 政令で定める者 → rider_age。"),
  E(46, "児童及び幼児", "政令で定める者の第1号。児童・幼児の年齢の定義は束にない（第十四条第三項）。"),
  E(47, "七十歳以上の者", "政令で定める者の第2号 → rider_age minAge 70。"),
  E(44, "当該普通自転車が歩道を通行することがやむを得ないと認められるとき", "第3号: やむを得ないとき → unavoidable。"),
];

const bicycle = {
  status: U("permitted", "自転車の運転に免許・届出はいらない（束にこれを定める条文はない）"),
  vehicleMaxSpeedKmh: U(null, "自転車の車体に構造上の上限速度の定めはない。電動アシストの補助が 24km/h 以上で切れる基準（施行規則第一条の三）は速度の上限ではないので束から除外した"),
  minAge: U(null, "自転車の運転に年齢の制限はない（第百二十五条第二項第四号の十六歳は反則制度の対象年齢で、運転の可否ではない）"),
  helmet: P("effort", "law", [E(49, "自転車の運転者は、乗車用ヘルメットをかぶるよう努めなければならない", "努めなければならない＝努力義務。")]),
  zones: {
    sidewalk: {
      access: P("conditional", "law", bicycleSidewalkEvidence(),
        "児童の上限年齢 12 歳（13 歳未満）と身体障害者の条件は束の外の条文による。警察官等が通行してはならない旨を指示したときは通れない（第六十三条の四第一項ただし書。シミュレーションでは扱わない）。", "high", "bicycle_child_age"),
      conditions: bicycleSidewalkConds(),
      speedLimitKmh: U(null, "歩道での速度の数値の定めはない。徐行義務は pedestrianDuty で表す"),
      pedestrianDuty: P("slow", "interpretation", [E(45, "徐行しなければならず、また、普通自転車の進行が歩行者の通行を妨げることとなるときは、一時停止しなければならない", "常に徐行、歩行者を妨げるときは一時停止。")],
        "徐行と一時停止の両方の義務がある。enum では 1 つしか選べないため、徐行の速度上限と歩行者への譲りの両方がシミュレーションに効く slow を採った。", "medium", "duty_enum_mapping"),
      position: P("roadway_side", "law", [E(45, "当該歩道の中央から車道寄りの部分", "歩道の中央から車道寄りを通る。")]),
    },
    sidewalk_bike: {
      access: P("conditional", "interpretation", [
        ...bicycleSidewalkEvidence(),
        E(45, "があるときは、当該普通自転車通行指定部分）を徐行しなければならず", "歩道を通れるとき、指定部分があればそこを通る。"),
      ], "指定部分は歩道通行が認められる場合に通る部分。指定部分の標示そのものが歩道通行可の標識等（第1号）に当たるかは束から決まらないので、sidewalk_bike_part も条件に入れた。", "medium", "sidewalk_bike_part_sign"),
      conditions: [{ type: "signage", sign: "sidewalk_bike_part" }, ...bicycleSidewalkConds()],
      speedLimitKmh: U(null, "指定部分での速度の数値の定めはない"),
      pedestrianDuty: P("stop_when_obstructing", "interpretation", [
        E(45, "徐行しなければならず、また、普通自転車の進行が歩行者の通行を妨げることとなるときは、一時停止しなければならない", "原則は徐行と一時停止。"),
        E(45, "歩道の状況に応じた安全な速度と方法で進行することができる", "指定部分は歩行者がいなければ徐行しなくてよい（ただし書）。"),
      ], "ただし書で歩行者がいないときは徐行不要になるため、常時の速度上限がかかる slow ではなく stop_when_obstructing とした。", "medium", "duty_enum_mapping"),
      position: P("any", "law", [E(45, "があるときは、当該普通自転車通行指定部分）を徐行しなければならず", "指定部分そのものを通る。指定部分の中の位置の定めはない。")], "", "medium"),
    },
    bike_lane: {
      access: P("allowed", "interpretation", [ev.roadway17("自転車は車両として車道を通る。自転車専用通行帯は車道の一部と読む。")],
        "自転車専用通行帯の通行区分の条文（専用通行帯の規定）は束に未収録。", "high", "bike_lane_is_roadway"),
      conditions: [],
      speedLimitKmh: P(null, "law", [ev.speed22sign("標識の最高速度は車両である自転車にも及ぶ。"), ev.speed22gov("政令の法定最高速度（施行令第十一条）は自動車・原付だけで自転車の欄はない。")],
        "値は区間の規制速度（RoadSection.speedLimitKmh）に従う。補助標識で対象が自動車等に限られる場合は自転車に及ばない（束にない）。", "medium"),
      pedestrianDuty: sidePassDuty(),
      position: P("any", "interpretation", [ev.left18exc("車両通行帯のある道路では左側端に寄る規定が外れる。")],
        "自転車専用通行帯は車両通行帯なので第十八条第一項の左側端の規定は外れると読み、帯の中の位置は指定なしとした。", "medium", "left_edge_with_lanes"),
    },
    roadway: {
      access: P("allowed", "law", [ev.roadway17("歩道と車道の区別がある道路では車両は車道を通る。")],
        "自転車が車両であること（第二条第一項第八号・第十一号）は束に未収録。自転車専用通行帯がある区間で車道の他の部分を通れるかは interpretationChoices bicycle_must_use_bike_lane。", "high", "bicycle_must_use_bike_lane"),
      conditions: [],
      speedLimitKmh: P(null, "law", [ev.speed22sign("標識の最高速度は車両である自転車にも及ぶ。"), ev.speed22gov("政令の法定最高速度は自転車にはない。")], "値は区間の規制速度に従う。", "medium"),
      pedestrianDuty: sidePassDuty(),
      position: P("left_edge", "interpretation", [ev.left18("特定小型原動機付自転車等（軽車両＝自転車を含む）は道路の左側端に寄る。"), ev.left18exc("車両通行帯のある道路では除かれる。")],
        "車両通行帯のある道路では第十八条第一項が外れ、通行帯の規定（第二十条、束に未収録）で一番左の通行帯を通る。シミュレーションの横断面では左側端として扱う。", "medium", "left_edge_with_lanes"),
    },
  },
};

const escooterCommon = () => ({
  minAge: P(16, "law", [E(21, "十六歳未満の者は、特定小型原動機付自転車を運転してはならない", "十六歳未満は運転禁止 → 16 歳以上なら運転できる。")]),
  helmet: P("effort", "law", [E(22, "特定小型原動機付自転車の運転者は、乗車用ヘルメットをかぶるよう努めなければならない", "努力義務。")]),
});
const escooterRoadwayZones = (mob) => ({
  bike_lane: {
    access: P("allowed", "interpretation", [ev.roadway17("特定小型原付は車両として車道を通る。"), ev.left18("特定小型原付は左側端に寄る。")],
      "特定小型原付が自転車専用通行帯を通れるかは束の条文から決まらない（専用通行帯の規定・標識の対象は束に未収録）。一般には通行できるとされる。", "medium", "escooter_bike_lane"),
    conditions: [],
    speedLimitKmh: P(30, "law", [ev.moped30("原動機付自転車の一般道路の法定最高速度は 30km/h。特定小型原付も原動機付自転車。")],
      `標識でより低い最高速度が指定された区間はそちら（第二十二条）。車体の上限は ${mob === "escooter" ? 20 : 6}km/h なので実際にはそちらで決まる。`, "medium", "escooter_roadway_speed"),
    pedestrianDuty: sidePassDuty(),
    position: P("any", "interpretation", [ev.left18exc("車両通行帯のある道路では左側端の規定が外れる。")], "自転車と同じ扱い。", "medium", "left_edge_with_lanes"),
  },
  roadway: {
    access: P("allowed", "law", [ev.roadway17("歩道と車道の区別がある道路では車両は車道を通る。")],
      mob === "escooter_sidewalk" ? "第十七条の二は歩道通行を加えるだけで、車道を通ることは妨げない。歩道モードのまま車道を走る扱いはシミュレーション上の簡略化。" : "", "high"),
    conditions: [],
    speedLimitKmh: P(30, "law", [ev.moped30("原動機付自転車の一般道路の法定最高速度は 30km/h。")],
      "標識でより低い最高速度が指定された区間はそちら（第二十二条）。", "medium", "escooter_roadway_speed"),
    pedestrianDuty: sidePassDuty(),
    position: P("left_edge", "interpretation", [ev.left18("特定小型原動機付自転車等は道路の左側端に寄る。"), ev.left18exc("車両通行帯のある道路では除かれる。")],
      "車両通行帯のある道路では一番左の通行帯（第二十条、束に未収録）。横断面では左側端として扱う。", "medium", "left_edge_with_lanes"),
  },
});

const escooter = {
  status: U("permitted", "特定小型原付は運転免許なしで運転できる（第八十四条等は束に未収録）。自賠責・標識（ナンバー）は別の法令"),
  vehicleMaxSpeedKmh: P(20, "law", [E(4, "二十キロメートル毎時を超える速度を出すことができないこと", "車体の構造上 20km/h を超えられない。")]),
  ...escooterCommon(),
  zones: {
    sidewalk: naZone(P("prohibited", "law", [
      ev.roadway17("車両は車道を通る。特定小型原付は通常モードでは歩道を通れない。"),
      E(12, "車体の構造上、歩道等における歩行者の通行を妨げるおそれのない速度として内閣府令で定める速度を超える速度を出すことができないものであること", "歩道を通れるのは 6km/h のモードで表示しているもの（特例）だけ。"),
    ])),
    sidewalk_bike: naZone(P("prohibited", "law", [ev.roadway17("指定部分も歩道の一部。通常モードの特定小型原付は通れない。")])),
    ...escooterRoadwayZones("escooter"),
  },
};

const tokureiSidewalkEvidence = () => [
  E(10, "道路標識等により特例特定小型原動機付自転車が歩道を通行することができることとされているときは、当該歩道を通行することができる", "標識等で認められた歩道だけ通れる。"),
  E(11, "歩道等を通行することができるものであることを内閣府令で定める方法により表示していること", "歩道モードの表示（最高速度表示灯の点滅）が要件。"),
  E(14, "最高速度表示灯を点滅させることにより表示する方法とする", "表示の方法。"),
];
const escooter_sidewalk = {
  status: U("permitted", "特定小型原付と同じ"),
  vehicleMaxSpeedKmh: P(6, "law", [
    E(12, "車体の構造上、歩道等における歩行者の通行を妨げるおそれのない速度として内閣府令で定める速度を超える速度を出すことができないものであること", "表示中は内閣府令の速度を超えられない構造。"),
    E(15, "法第十七条の二第一項第二号の内閣府令で定める速度は、六キロメートル毎時とする", "その速度は 6km/h。"),
  ]),
  ...escooterCommon(),
  zones: {
    sidewalk: {
      access: P("conditional", "interpretation", tokureiSidewalkEvidence(),
        "特例特定小型原付の歩道通行を認める標識を、普通自転車歩道通行可（bicycle_sidewalk_ok）と同じ標識と読んだ。標識の様式（標識令）は束に未収録。自転車と違い、年齢・やむを得ないときの条件はない。警察官等の指示による禁止（ただし書）は扱わない。", "medium", "escooter_sidewalk_sign"),
      conditions: [{ type: "signage", sign: "bicycle_sidewalk_ok" }],
      speedLimitKmh: P(null, "interpretation", [E(15, "法第十七条の二第一項第二号の内閣府令で定める速度は、六キロメートル毎時とする", "6km/h は車体の構造の要件。")],
        "6km/h は区画の速度制限ではなく車体の構造の要件なので vehicleMaxSpeedKmh に入れ、ここは null。徐行は pedestrianDuty。", "medium", "sidewalk_6kmh_as_zone_limit"),
      pedestrianDuty: P("slow", "interpretation", [E(13, "特例特定小型原動機付自転車の進行が歩行者の通行を妨げることとなるときは、一時停止しなければならない", "歩行者を妨げるときは一時停止。"), E(13, "当該歩道の中央から車道寄りの部分（普通自転車通行指定部分があるときは、当該普通自転車通行指定部分）を徐行しなければならず", "徐行。")],
        "自転車の歩道と同じく、徐行＋一時停止を slow で表した。", "medium", "duty_enum_mapping"),
      position: P("roadway_side", "law", [E(13, "当該歩道の中央から車道寄りの部分（普通自転車通行指定部分があるときは、当該普通自転車通行指定部分）を徐行しなければならず", "歩道の中央から車道寄りを通る。")]),
    },
    sidewalk_bike: {
      access: P("conditional", "interpretation", [...tokureiSidewalkEvidence(), E(13, "当該歩道の中央から車道寄りの部分（普通自転車通行指定部分があるときは、当該普通自転車通行指定部分）を徐行しなければならず", "指定部分があればそこを通る。")],
        "自転車と同じく、指定部分の標示も条件に入れた。", "medium", "sidewalk_bike_part_sign"),
      conditions: [{ type: "signage", sign: "bicycle_sidewalk_ok" }, { type: "signage", sign: "sidewalk_bike_part" }],
      speedLimitKmh: P(null, "interpretation", [E(15, "法第十七条の二第一項第二号の内閣府令で定める速度は、六キロメートル毎時とする", "6km/h は車体の構造の要件。")], "歩道と同じ。", "medium", "sidewalk_6kmh_as_zone_limit"),
      pedestrianDuty: P("stop_when_obstructing", "interpretation", [E(13, "特例特定小型原動機付自転車の進行が歩行者の通行を妨げることとなるときは、一時停止しなければならない", "一時停止。"), E(13, "歩道の状況に応じた安全な速度と方法で進行することができる", "歩行者がいなければ徐行不要（ただし書）。")],
        "自転車の指定部分と同じ。", "medium", "duty_enum_mapping"),
      position: P("any", "law", [E(13, "普通自転車通行指定部分があるときは、当該普通自転車通行指定部分", "指定部分そのものを通る。")], "", "medium"),
    },
    ...escooterRoadwayZones("escooter_sidewalk"),
  },
};

const delivery_robot = {
  status: P("notification_required", "law", [E(68, "の使用者は、内閣府令で定めるところにより", "使用者は届け出る。"), E(68, "公安委員会に届け出なければならない", "届出制（許可ではない）。")]),
  vehicleMaxSpeedKmh: P(6, "law", [E(60, "六キロメートル毎時を超える速度を出すことができないこと", "構造上 6km/h を超えられない。")]),
  minAge: U(null, "遠隔操作を行う者の年齢の定めは束にない"),
  helmet: U("none", "ロボットにヘルメットの定めはない"),
  zones: {
    sidewalk: {
      access: P("allowed", "law", [ev.robot4("遠隔操作中の遠隔操作型小型車は歩行者等に含まれる。"), ev.ped10_2("歩行者等は歩道等を通行する。")]),
      conditions: [],
      speedLimitKmh: U(null, "歩道での速度の数値の定めはない（6km/h は車体の要件で vehicleMaxSpeedKmh）"),
      pedestrianDuty: P("no_obstruct", "interpretation", [E(65, "歩行者の通行を妨げることとなるときは、当該歩行者に進路を譲らなければならない", "歩行者を妨げるときは進路を譲る。"), E(66, "他人に危害を及ぼさないような速度と方法で通行させなければならない", "遠隔操作者の義務。")],
        "「進路を譲る」を enum の no_obstruct（妨げてはならない）に対応させた。一時停止までは書かれていない。", "medium", "robot_yield_enum"),
      position: U("any", "歩道内の位置の定めはない"),
    },
    sidewalk_bike: {
      access: P("allowed", "law", [ev.robot4("遠隔操作中の遠隔操作型小型車は歩行者等。"), ev.ped10_2("歩行者等は歩道等を通行する。指定部分も歩道の一部。")],
        "第十条第三項（歩行者等は指定部分をできるだけ避ける努力義務）は束に未収録。", "medium"),
      conditions: [],
      speedLimitKmh: U(null, "速度の数値の定めはない"),
      pedestrianDuty: P("no_obstruct", "interpretation", [E(65, "歩行者の通行を妨げることとなるときは、当該歩行者に進路を譲らなければならない", "進路を譲る。")], "歩道と同じ。", "medium", "robot_yield_enum"),
      position: U("any", "位置の定めはない"),
    },
    bike_lane: naZone(P("prohibited", "interpretation", [ev.robot4("遠隔操作型小型車は歩行者等。"), ev.ped10_2("歩行者等は歩道等を通る。自転車専用通行帯は車道の一部と読む。")], "歩行者と同じ。", "high", "bike_lane_is_roadway")),
    roadway: naZone(P("prohibited", "law", [ev.robot4("遠隔操作型小型車は歩行者等。"), ev.ped10_2("歩行者等は歩道等を通行しなければならない。")], "第十条第二項各号の例外は束に含めていない。")),
  },
};

const carZones = (isAv) => ({
  sidewalk: naZone(P("prohibited", "law", [ev.roadway17("車両は車道を通る。")], "道路外に出入りするための横断・駐停車のための通行（第十七条第一項ただし書）は扱わない。")),
  sidewalk_bike: naZone(P("prohibited", "law", [ev.roadway17("指定部分も歩道の一部。車両は車道を通る。")])),
  bike_lane: naZone(U("prohibited", "自転車専用通行帯は普通自転車の専用通行帯で、自動車は左折等の場合を除いて通れない。専用通行帯の規定は束に未収録", "medium")),
  roadway: {
    access: P("allowed", "law", isAv
      ? [ev.roadway17("車両は車道を通る。"), E(73, "当該自動運行装置に係る使用条件で使用して当該自動運行装置を備えている自動車を運行すること", "特定自動運行は自動車の運行の一形態なので車両の規定が及ぶ。")]
      : [ev.roadway17("車両は車道を通る。")],
      isAv ? "許可された特定自動運行計画の経路・時間帯（第七十五条の十二）の中に限る。" : ""),
    conditions: [],
    speedLimitKmh: P(null, "law", [
      ev.speed22sign("標識で指定された最高速度に従う。"),
      ev.speed22gov("標識がなければ政令の法定最高速度。"),
      E(27, "次に掲げる一般道路　六十キロメートル毎時", "中央線・車両通行帯等がある一般道路は 60km/h。"),
      E(30, "前号に掲げる一般道路以外の一般道路　三十キロメートル毎時", "それ以外の一般道路は 30km/h。"),
    ], "道路の種類と標識で決まるため値は null とし、区間の規制速度（RoadSection.speedLimitKmh）に従う。施行令第十一条の区分は 2026-09-01 施行。"),
    pedestrianDuty: sidePassDuty(),
    position: P("any", "law", [E(19, "自動車及び一般原動機付自転車（原動機付自転車のうち第二条第一項第十号イに該当するものをいう。以下同じ。）にあつては道路の左側に寄つて", "自動車は左側に寄る（左側端ではない）。"), E(24, "から左の部分（以下「左側部分」という。）を通行しなければならない", "左側部分を通る。")],
      "左側部分＝横断面の片側。「左側に寄って」は左側端（left_edge）ではないので any とした。", "medium"),
  },
});

const car = {
  status: U("permitted", "運転免許を受けた者が運転できる（免許の規定は束に未収録）"),
  vehicleMaxSpeedKmh: U(null, "自動車の車体の上限速度は扱わない"),
  minAge: U(18, "普通自動車の運転免許は 18 歳以上（第八十八条、束に未収録）。シミュレーションには効かない", "low"),
  helmet: U("none", "四輪の自動車にヘルメットの定めはない"),
  zones: carZones(false),
};
const av_l4 = {
  status: P("permit_required", "law", [E(75, "特定自動運行を行おうとする場所を管轄する公安委員会の許可を受けなければならない", "特定自動運行は公安委員会の許可制。")]),
  vehicleMaxSpeedKmh: U(null, "車体の上限速度の定めはない（使用条件で国土交通大臣が付す条件は束の外）"),
  minAge: U(null, "運転者がいないため年齢の定めは当たらない"),
  helmet: U("none", "定めはない"),
  zones: carZones(true),
};

// ---- 解釈の分かれ目 ----
const M = ["bicycle", "escooter", "escooter_sidewalk", "car", "av_l4"];
const interpretationChoices = [
  {
    id: "bike_lane_is_roadway",
    question: "自転車専用通行帯は車道の一部（車両通行帯）か。束には専用通行帯の通行区分を定める条文がない。",
    chosen: "車道の一部として扱う。歩行者・遠隔操作型小型車は第十条第二項で通れず、自転車は第十七条第一項で通れる。",
    alternatives: [{
      label: "束の条文からは決められないとして unspecified にする",
      changes: [
        { path: "/mobilities/pedestrian/zones/bike_lane/access/source", value: "unspecified" },
        { path: "/mobilities/delivery_robot/zones/bike_lane/access/source", value: "unspecified" },
        { path: "/mobilities/bicycle/zones/bike_lane/access/source", value: "unspecified" },
      ],
    }],
  },
  {
    id: "escooter_bike_lane",
    question: "特定小型原付（通常・歩道モード）は自転車専用通行帯を通れるか。",
    chosen: "通れる（車道の一部であり、特定小型原付は自転車と同じく左側端を通る車両として扱う）。",
    alternatives: [{
      label: "専用通行帯は普通自転車専用で、特定小型原付は通れない",
      changes: [
        { path: "/mobilities/escooter/zones/bike_lane/access/value", value: "prohibited" },
        { path: "/mobilities/escooter_sidewalk/zones/bike_lane/access/value", value: "prohibited" },
      ],
    }],
  },
  {
    id: "bicycle_must_use_bike_lane",
    question: "自転車専用通行帯がある区間で、自転車・特定小型原付は車道の他の部分（自動車の車線）を通れるか。",
    chosen: "roadway も allowed のまま（専用通行帯の通行義務の条文は束にない）。",
    alternatives: [{
      label: "専用通行帯がある区間では専用通行帯を通らなければならない（roadway を通れない）",
      changes: [
        { path: "/mobilities/bicycle/zones/roadway/access/value", value: "prohibited" },
      ],
    }],
  },
  {
    id: "bicycle_child_age",
    question: "第六十三条の四第一項第二号・施行令第二十六条第一号の「児童及び幼児」は何歳までか。また rider_age の maxAge は「以下」か「未満」か。",
    chosen: "児童・幼児を 13 歳未満（第十四条第三項。束に未収録）とし、maxAge を「以下」と読んで 12 とした。",
    alternatives: [{
      label: "maxAge を「未満」と読む（13）",
      changes: [
        { path: "/mobilities/bicycle/zones/sidewalk/conditions/1/maxAge", value: 13 },
        { path: "/mobilities/bicycle/zones/sidewalk_bike/conditions/2/maxAge", value: 13 },
      ],
    }],
  },
  {
    id: "sidewalk_bike_part_sign",
    question: "普通自転車通行指定部分の標示があるだけで、歩道通行の条件（第六十三条の四第一項第一号の標識等）を満たすか。",
    chosen: "満たすとして sidewalk_bike_part を条件に加えた（指定部分は歩道通行可の場所に設けられる）。",
    alternatives: [{
      label: "指定部分の標示だけでは足りず、歩道通行可の標識が要る",
      changes: [
        { path: "/mobilities/bicycle/zones/sidewalk_bike/conditions/0/sign", value: "bicycle_sidewalk_ok" },
        { path: "/mobilities/escooter_sidewalk/zones/sidewalk_bike/conditions/1/sign", value: "bicycle_sidewalk_ok" },
      ],
    }],
  },
  {
    id: "duty_enum_mapping",
    question: "「徐行し、歩行者を妨げるときは一時停止」を pedestrianDuty の enum のどれにするか。指定部分ではただし書で歩行者がいなければ徐行不要。",
    chosen: "歩道は slow（徐行の上限と譲りの両方がシミュレーションに効く）、指定部分は stop_when_obstructing（常時の徐行上限なし・譲りあり）。",
    alternatives: [
      {
        label: "歩道も stop_when_obstructing（条文の語に合わせる）",
        changes: [
          { path: "/mobilities/bicycle/zones/sidewalk/pedestrianDuty/value", value: "stop_when_obstructing" },
          { path: "/mobilities/escooter_sidewalk/zones/sidewalk/pedestrianDuty/value", value: "stop_when_obstructing" },
        ],
      },
      {
        label: "指定部分も slow（ただし書を無視して常に徐行）",
        changes: [
          { path: "/mobilities/bicycle/zones/sidewalk_bike/pedestrianDuty/value", value: "slow" },
          { path: "/mobilities/escooter_sidewalk/zones/sidewalk_bike/pedestrianDuty/value", value: "slow" },
        ],
      },
    ],
  },
  {
    id: "escooter_sidewalk_sign",
    question: "特例特定小型原付の歩道通行を認める「道路標識等」は普通自転車歩道通行可の標識と同じか。",
    chosen: "同じ標識（bicycle_sidewalk_ok）で認められると読んだ。",
    alternatives: [{
      label: "別の標識なので、bicycle_sidewalk_ok だけの区間では通れない",
      changes: [
        { path: "/mobilities/escooter_sidewalk/zones/sidewalk/access/value", value: "prohibited" },
        { path: "/mobilities/escooter_sidewalk/zones/sidewalk_bike/access/value", value: "prohibited" },
      ],
    }],
  },
  {
    id: "sidewalk_6kmh_as_zone_limit",
    question: "施行規則第五条の六の二第二項の 6km/h は区画（歩道）の速度上限か、車体の構造の要件か。",
    chosen: "車体の構造の要件（vehicleMaxSpeedKmh = 6）。歩道の speedLimitKmh は null。",
    alternatives: [{
      label: "歩道の速度上限としても 6 を入れる",
      changes: [
        { path: "/mobilities/escooter_sidewalk/zones/sidewalk/speedLimitKmh/value", value: 6 },
        { path: "/mobilities/escooter_sidewalk/zones/sidewalk_bike/speedLimitKmh/value", value: 6 },
      ],
    }],
  },
  {
    id: "robot_yield_enum",
    question: "遠隔操作型小型車の「歩行者に進路を譲らなければならない」を enum のどれにするか。",
    chosen: "no_obstruct",
    alternatives: [{
      label: "stop_when_obstructing（譲るために止まる）",
      changes: [
        { path: "/mobilities/delivery_robot/zones/sidewalk/pedestrianDuty/value", value: "stop_when_obstructing" },
        { path: "/mobilities/delivery_robot/zones/sidewalk_bike/pedestrianDuty/value", value: "stop_when_obstructing" },
      ],
    }],
  },
  {
    id: "left_edge_with_lanes",
    question: "第十八条第一項の「左側端に寄って」は「車両通行帯の設けられた道路を通行する場合を除き」とされる。車両通行帯のある道路（丸の内の多く）や自転車専用通行帯の中での位置をどうするか。",
    chosen: "車道では left_edge（通行帯の規定でも一番左を通るため）、自転車専用通行帯の中では any。",
    alternatives: [{
      label: "車両通行帯のある道路では位置の定めなし（roadway も any）",
      changes: [
        { path: "/mobilities/bicycle/zones/roadway/position/value", value: "any" },
        { path: "/mobilities/escooter/zones/roadway/position/value", value: "any" },
        { path: "/mobilities/escooter_sidewalk/zones/roadway/position/value", value: "any" },
      ],
    }, {
      label: "自転車専用通行帯の中でも左側端",
      changes: [
        { path: "/mobilities/bicycle/zones/bike_lane/position/value", value: "left_edge" },
        { path: "/mobilities/escooter/zones/bike_lane/position/value", value: "left_edge" },
        { path: "/mobilities/escooter_sidewalk/zones/bike_lane/position/value", value: "left_edge" },
      ],
    }],
  },
  {
    id: "ped_side_pass_18_2",
    question: "第十八条第二項（歩行者の側方を通過するときは安全な間隔か徐行）を車道・自転車専用通行帯の pedestrianDuty に入れるか。",
    chosen: "none（歩行者は原則その区画にいないため常時の義務にしない）。",
    alternatives: [{
      label: "slow（側方通過の義務を徐行として常にかける）",
      changes: M.flatMap((m) => [
        ...(m === "car" || m === "av_l4" ? [] : [{ path: `/mobilities/${m}/zones/bike_lane/pedestrianDuty/value`, value: "slow" }]),
        { path: `/mobilities/${m}/zones/roadway/pedestrianDuty/value`, value: "slow" },
      ]),
    }],
  },
  {
    id: "escooter_roadway_speed",
    question: "特定小型原付の車道・自転車専用通行帯の速度上限を、施行令第十一条の原付 30km/h とするか、自動車と同じく区間の規制速度（null）とするか。",
    chosen: "30（条文から直接読める。標識でより低い区間はそちら）。",
    alternatives: [{
      label: "null（区間の規制速度に従う）",
      changes: ["escooter", "escooter_sidewalk"].flatMap((m) => [
        { path: `/mobilities/${m}/zones/roadway/speedLimitKmh/value`, value: null },
        { path: `/mobilities/${m}/zones/bike_lane/speedLimitKmh/value`, value: null },
      ]),
    }],
  },
];

const spec = {
  title: "現行法（2026年11月7日時点）",
  summary: "自転車と特定小型原付は車道の左側端が原則で、自転車は標識・年齢（児童・幼児・70歳以上）・やむを得ないときに、特定小型原付は 6km/h の歩道モードで標識があるときに、歩道の車道寄りを徐行できる。自動配送ロボットは歩行者と同じく歩道を通り（届出制・6km/h 以下）、歩行者に道を譲る。自動車は車道を区間の規制速度で走り、自転車等の右側を通過するとき十分な間隔がなければ間隔に応じた安全な速度に落とす（間隔の数値の定めはない）。",
  lawRefs: articles.map((a) => `${a.lawTitle} ${a.articlePath}`),
  mobilities: { pedestrian, bicycle, escooter, escooter_sidewalk, delivery_robot, car, av_l4 },
  carPassing: {
    appliesTo: ["bicycle", "escooter", "escooter_sidewalk"],
    minLateralClearanceM: P(null, "law", [E(51, "十分な間隔がないときは", "間隔は「十分な間隔」とだけあり数値はない。")], "第十八条第三項（2026-04-01 施行）。1m・1.5m などの目安は条文にない。"),
    slowWhenClose: P({ required: true, speedKmh: null }, "law", [
      E(51, "間隔に応じた安全な速度で進行しなければならない", "十分な間隔がないとき減速する義務。速度の数値はない。"),
      E(51, "車両（特定小型原動機付自転車等を除く。）は、当該車両と同一の方向に進行している特定小型原動機付自転車等（歩道又は自転車道を通行しているものを除く。）の右側を通過する場合", "対象は同方向の特定小型原付・軽車両（自転車）で、歩道・自転車道を通るものは除く。義務を負うのは自動車など。"),
    ], "追い越す場合は除かれる（括弧書き）。通過される側はできる限り左側端に寄る（第十八条第四項）。"),
  },
  interpretationChoices,
  outOfScope: [
    "罰則・反則金（道路交通法第百二十五条、施行令第四十五条・別表第六）",
    "自転車道（道路交通法第十七条第三項・第六十三条の三）。区画に自転車道がないため",
    "路側帯の通行（道路交通法第十七条の三）。区画に路側帯がないため",
    "交差点での右折方法（道路交通法第三十四条第三項）",
    "並進（道路交通法第六十三条の五）",
    "車体の大きさの基準（施行規則第一条の二の二第一号・第九条の二の二・第一条の六第一号、保安基準）",
    "遠隔操作型小型車の届出事項・標識・非常停止装置、特定自動運行の許可申請事項・主任者・遵守事項",
    "道路の設計（施行令第一条の二の路側帯・車両通行帯の幅員）",
    "警察官等の指示で歩道通行が禁止される場合（第十七条の二第一項・第六十三条の四第一項のただし書）",
  ],
  openQuestions: [
    "第十条第三項（歩行者等は普通自転車通行指定部分をできるだけ避ける努力義務）が束にない。歩行者・ロボットの sidewalk_bike を allowed としたが、避ける行動は表せない。",
    "自転車専用通行帯の通行区分（誰が通れ、誰が通らなければならないか）を定める条文と、特例特定小型原付・普通自転車の歩道通行の標識の様式（標識令）が束にない。",
    "最高速度の標識に「自動車・原付」などの補助標識があるとき自転車に及ぶかは区間ごとの確認が要る。",
    "普通自転車通行指定部分がある歩道で、自転車が指定部分以外（歩行者用部分）を通れないことは、区画ごとの許可では表せない（sidewalk は条件つきのまま）。",
    "特例特定小型原付の要件（第十七条の二第一項第三号）は束に収録されていない（law-articles.json にない）。",
  ],
};
fs.writeFileSync(`${OUT}/current-law.rulespec.json`, JSON.stringify(spec, null, 2) + "\n");
console.log("articles", articles.length, "choices", interpretationChoices.length);
