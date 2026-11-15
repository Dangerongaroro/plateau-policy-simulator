// 逆向きの仕組み（2026-11-11）その 1: 候補の「つまみ」と、条文への書き起こし。
// つまみ（Knobs）から、
//   1. 新旧対照表の改正案（道路交通法の条文の文体。見本 2 件と同じ書き方）をひな形で作り、
//   2. その条文に対応する RuleSpec を、基準線（現行法）に差分を当てて作る（根拠の引用は、作った条文の文言そのもの）。
//   3. 条文 → RuleSpec の対応を決定的に検査する（validate.ts の引用・数値の検査、幅員の数の検査、条文からのつまみの読み返し）。
// AI は使わない。AI の読み返しは最終候補だけ（scripts/build-inverse.ts）。
import type { Condition, Param, RuleSpec } from "@pls/schema";
import { type ArticleInput, type Issue, numbersIn, parseKanjiNumber, validateRuleSpec, walkParams } from "../validate.ts";

/** 有効幅員の条件 [m]。0 は「幅の条件なし（すべての歩道）」 */
export const WIDTHS = [0, 2, 2.5, 3, 3.5, 4] as const;
export type Width = (typeof WIDTHS)[number];
/** 歩道での速度の上限 [km/h]。null は現行のまま（「徐行」だけで数値の定めなし） */
export const SPEEDS = [null, 8, 6, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * 交差点の手前での速度の上限 [km/h]（2026-11-15 追加）。null は定めなし（今のまま）。
 * 範囲は交差点の手前 30m（APPROACH_M）に固定する。
 */
export const APPROACH_SPEEDS = [null, 6, 4, 2] as const;
export type ApproachSpeed = (typeof APPROACH_SPEEDS)[number];
/** 交差点の手前の範囲 [m]。道路交通法第三十条第三号・第三十八条第三項の「手前の側端から前に三十メートル以内」にそろえた */
export const APPROACH_M = 30;

/** 候補のつまみ。bicycle・scooter が null なら、その乗り物は現行のまま（標識のある歩道だけ） */
export interface Knobs {
  bicycle: Width | null;
  /** 特例特定小型原動機付自転車（電動キックボードの歩道モード） */
  scooter: Width | null;
  speedKmh: Speed;
  /** 交差点の手前 30m での速度の上限 [km/h]（歩道を通る自転車と、キックボードの歩道モード）。省略・null は定めなし */
  approachKmh?: ApproachSpeed;
}

/** 特例特定小型原動機付自転車の車体の上限（施行規則 第五条の六の二第二項）。これより高い上限は書いても効かないので書かない */
const SCOOTER_VEHICLE_MAX = 6;

const DOC = "335AC0000000105";
export const P = {
  b1: "第六十三条の四第一項",
  b1_1: "第六十三条の四第一項第一号",
  b1_1_2: "第六十三条の四第一項第一号の二",
  b1_2: "第六十三条の四第一項第二号",
  b1_3: "第六十三条の四第一項第三号",
  b2: "第六十三条の四第二項",
  b3: "第六十三条の四第三項",
  k1: "第十七条の二第一項",
  k2: "第十七条の二第二項",
  k3: "第十七条の二第三項",
} as const;

// ---- id と名前 ----
const wCode = (w: Width | null) => (w == null ? "xx" : String(Math.round(w * 10)).padStart(2, "0"));
const wDecode = (s: string): Width | null => (s === "xx" ? null : (Number(s) / 10) as Width);
/**
 * 例: b30-kxx-v06（自転車 3m・キックボードは現行・時速 6km）。b00 は幅の条件なし、vsl は徐行のまま。
 * 交差点の手前の上限があれば末尾に -a04 のように付ける（ないときは 2026-11-12 までの id と同じ）
 */
export function knobsId(k: Knobs): string {
  return `b${wCode(k.bicycle)}-k${wCode(k.scooter)}-v${k.speedKmh == null ? "sl" : String(k.speedKmh).padStart(2, "0")}` +
    (k.approachKmh != null ? `-a${String(k.approachKmh).padStart(2, "0")}` : "");
}
export function parseKnobsId(id: string): Knobs | null {
  const m = /^b(xx|\d\d)-k(xx|\d\d)-v(sl|\d\d)(?:-a(\d\d))?$/.exec(id);
  if (!m) return null;
  const k: Knobs = { bicycle: wDecode(m[1]), scooter: wDecode(m[2]), speedKmh: m[3] === "sl" ? null : (Number(m[3]) as Speed) };
  if (m[4]) k.approachKmh = Number(m[4]) as ApproachSpeed;
  if (k.bicycle != null && !WIDTHS.includes(k.bicycle)) return null;
  if (k.scooter != null && !WIDTHS.includes(k.scooter)) return null;
  if (!SPEEDS.includes(k.speedKmh)) return null;
  if (k.approachKmh != null && (!APPROACH_SPEEDS.includes(k.approachKmh) || !approachEffective(k))) return null;
  return k;
}
export const isCurrentLaw = (k: Knobs) => k.bicycle == null && k.scooter == null && k.speedKmh == null && k.approachKmh == null;

/** 歩道での速さ（数値がなければ「徐行」＝時速 10km とみなす。シミュレーションの仮定と同じ） */
const cruiseKmh = (k: Knobs) => k.speedKmh ?? 10;
/** 交差点の手前の上限が、歩道での速さより低い（効き目がある）か。同じか高ければ書いても効かないので候補にしない */
export const approachEffective = (k: Knobs) => k.approachKmh == null || k.approachKmh < cruiseKmh(k);
/** キックボード（歩道モード）にも交差点の手前の上限を書くか（車体の上限 6km/h と、歩道での上限より低いときだけ） */
const scooterApproach = (k: Knobs) => k.approachKmh != null && k.approachKmh < Math.min(SCOOTER_VEHICLE_MAX, k.speedKmh ?? SCOOTER_VEHICLE_MAX);

/** 候補をすべて組み合わせる（現行法と同じになる組と、交差点の手前の上限が効かない組は除く） */
export function enumerateKnobs(): Knobs[] {
  const out: Knobs[] = [];
  const opts: (Width | null)[] = [null, ...WIDTHS];
  for (const approachKmh of APPROACH_SPEEDS) for (const bicycle of opts) for (const scooter of opts) for (const speedKmh of SPEEDS) {
    const k: Knobs = approachKmh == null ? { bicycle, scooter, speedKmh } : { bicycle, scooter, speedKmh, approachKmh };
    if (!isCurrentLaw(k) && approachEffective(k)) out.push(k);
  }
  return out;
}

const fmtW = (w: number) => `${w}m`;
const where = (w: Width) => (w === 0 ? "すべての歩道" : `幅${fmtW(w)}以上の歩道`);

/** 改正案の名前（まとめの見出し。「〜案」で終わる） */
export function planName(k: Knobs): string {
  const sp = k.speedKmh != null ? `時速${k.speedKmh}km` : "";
  let open = "";
  if (k.bicycle != null && k.scooter != null) {
    open = k.bicycle === k.scooter ? `${where(k.bicycle)}で自転車とキックボードを通す` : `自転車は${where(k.bicycle)}・キックボードは${where(k.scooter)}で通す`;
  } else if (k.bicycle != null) open = `${where(k.bicycle)}で自転車を通す`;
  else if (k.scooter != null) open = `${where(k.scooter)}でキックボードを通す`;
  const ap = k.approachKmh != null ? `交差点の手前は時速${k.approachKmh}km` : "";
  const note = [sp, ap].filter(Boolean).join("・");
  if (!open) return sp ? `歩道の自転車を${sp}までとする案${ap ? `（${ap}）` : ""}` : `歩道の自転車を交差点の手前で時速${k.approachKmh}kmまでとする案`;
  return note ? `${open}案（${note}）` : `${open}案`;
}

/** ルールの要点（一般の人向けの短い文） */
export function keyPoints(k: Knobs): string[] {
  const pts: string[] = [];
  const open = (who: string, w: Width) => (w === 0 ? `${who}は、標識がなくても、すべての歩道を通れます。` : `${who}は、標識がなくても、有効幅員${fmtW(w)}以上の歩道を通れます。`);
  if (k.bicycle != null) pts.push(open("自転車", k.bicycle));
  if (k.scooter != null) pts.push(open("電動キックボード（歩道モード）", k.scooter));
  if (k.speedKmh != null) {
    pts.push(`歩道を通る自転車は、時速${k.speedKmh}km以下で徐行します（今は「徐行」とだけ定めていて、数値はありません）。`);
    if (k.speedKmh < SCOOTER_VEHICLE_MAX) pts.push(`電動キックボード（歩道モード）も、歩道では時速${k.speedKmh}km以下で徐行します。`);
  }
  if (k.approachKmh != null) {
    pts.push(`歩道を通る自転車は、交差点の手前${APPROACH_M}mでは、時速${k.approachKmh}km以下で徐行します（今は、交差点の手前の速さに数値の定めがありません）。`);
    if (scooterApproach(k)) pts.push(`電動キックボード（歩道モード）も、交差点の手前${APPROACH_M}mでは、時速${k.approachKmh}km以下で徐行します。`);
  }
  if (k.bicycle == null && k.scooter == null) pts.push("歩道を通れる場所は今と同じです（標識のある歩道など）。");
  return pts;
}

// ---- 条文の書き起こし ----
const KANJI = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 数を漢数字にする（法令の書き方。小数は「二・五」） */
export function kanjiNum(n: number): string {
  const [ip, fp] = String(n).split(".");
  const i = Number(ip);
  let s = "";
  if (i >= 10) s = (i >= 20 ? KANJI[Math.floor(i / 10)] : "") + "十" + (i % 10 ? KANJI[i % 10] : "");
  else s = KANJI[i];
  return fp ? `${s}・${[...fp].map((c) => KANJI[Number(c)]).join("")}` : s;
}

const key = (a: { docId: string; articlePath: string }) => `${a.docId}|${a.articlePath}`;

/** 新旧対照表の 1 行（新設は after に、どの条の後ろに置くかを書く） */
export interface DraftRow { docId: string; lawTitle: string; articlePath: string; oldText: string; newText: string; after?: string }

/** つまみから改正後の条文の束を作る（基準の束は変えない） */
export function draftArticles(base: ArticleInput[], k: Knobs): { newArticles: ArticleInput[]; rows: DraftRow[] } {
  const out = structuredClone(base);
  const find = (path: string) => {
    const a = out.find((x) => x.docId === DOC && x.articlePath === path);
    if (!a) throw new Error(`基準の条文の束に ${path} がない`);
    return a;
  };
  const replace = (path: string, from: string, to: string) => {
    const a = find(path);
    if (!a.text.includes(from)) throw new Error(`${path} に「${from}」がない`);
    a.text = a.text.replace(from, to);
  };
  // 自転車（第六十三条の四）
  if (k.bicycle === 0) {
    // 幅の条件なし: 柱書から「次に掲げるときは」を外し、各号を削る
    replace(P.b1, "普通自転車は、次に掲げるときは、第十七条第一項の規定にかかわらず、", "普通自転車は、第十七条第一項の規定にかかわらず、");
    for (const p of [P.b1_1, P.b1_2, P.b1_3]) out.splice(out.indexOf(find(p)), 1);
  } else if (k.bicycle != null) {
    // 見本と同じ書き方: 第一号の次に号を加える
    const i = out.indexOf(find(P.b1_1));
    out.splice(i + 1, 0, { ...out[i], articlePath: P.b1_1_2, text: `当該歩道の有効幅員が${kanjiNum(k.bicycle)}メートル以上であるとき。` });
  }
  if (k.speedKmh != null) replace(P.b2, "を徐行しなければならず", `を時速${kanjiNum(k.speedKmh)}キロメートル以下で徐行しなければならず`);
  // 特例特定小型原動機付自転車（第十七条の二）
  const SIGN = "道路標識等により特例特定小型原動機付自転車が歩道を通行することができることとされているときは、当該歩道を通行することができる";
  if (k.scooter === 0) replace(P.k1, SIGN, "歩道を通行することができる");
  else if (k.scooter != null) replace(P.k1, "されているときは、当該歩道", `されているとき、又は歩道の有効幅員が${kanjiNum(k.scooter)}メートル以上であるときは、当該歩道`);
  if (k.speedKmh != null && k.speedKmh < SCOOTER_VEHICLE_MAX) replace(P.k2, "を徐行しなければならず", `を時速${kanjiNum(k.speedKmh)}キロメートル以下で徐行しなければならず`);
  // 交差点の手前（2026-11-15）: 第六十三条の四・第十七条の二に第三項を加える。
  // 書き方は道路交通法第三十条第三号・第三十八条第三項の「交差点の手前の側端から前に三十メートル以内」にそろえた
  if (k.approachKmh != null) {
    const add = (after: string, path: string, text: string) => { const i = out.indexOf(find(after)); out.splice(i + 1, 0, { ...out[i], articlePath: path, text }); };
    add(P.b2, P.b3, `第一項の場合において、普通自転車は、${approachClause(k.approachKmh)}。`);
    if (scooterApproach(k)) add(P.k2, P.k3, `第一項の場合において、特例特定小型原動機付自転車は、${approachClause(k.approachKmh)}。`);
  }
  return { newArticles: out, rows: draftRows(base, out) };
}

/** 交差点の手前の規定の文言（引用にもそのまま使う） */
const approachClause = (kmh: number) =>
  `交差点の手前の側端から前に${kanjiNum(APPROACH_M)}メートル以内の歩道の部分においては、時速${kanjiNum(kmh)}キロメートル以下で徐行しなければならない`;

/** 新旧対照表の行（変わった条・新設・削除）。新設の行には、直前の条の位置を after に入れる */
export function draftRows(base: ArticleInput[], next: ArticleInput[]): DraftRow[] {
  const rows: DraftRow[] = [];
  const nb = new Map(next.map((a) => [key(a), a]));
  for (const a of base) {
    const b = nb.get(key(a));
    if (!b) rows.push({ docId: a.docId, lawTitle: a.lawTitle, articlePath: a.articlePath, oldText: a.text, newText: "" });
    else if (b.text !== a.text) rows.push({ docId: a.docId, lawTitle: a.lawTitle, articlePath: a.articlePath, oldText: a.text, newText: b.text });
  }
  const ob = new Set(base.map(key));
  next.forEach((b, i) => { if (!ob.has(key(b))) rows.push({ docId: b.docId, lawTitle: b.lawTitle, articlePath: b.articlePath, oldText: "", newText: b.text, after: i > 0 ? key(next[i - 1]) : undefined }); });
  return rows;
}

/** 新旧対照表の行を基準の束に当てる（app/src/lib/inverse.ts の applyDraft と同じ規則） */
export function applyDraftRows(base: ArticleInput[], rows: DraftRow[]): ArticleInput[] {
  let out = structuredClone(base);
  for (const r of rows) {
    if (r.oldText && r.newText) { const a = out.find((x) => key(x) === key(r)); if (a) a.text = r.newText; }
    else if (r.oldText) out = out.filter((x) => key(x) !== key(r));
  }
  for (const r of rows) if (!r.oldText) {
    const i = r.after ? out.findIndex((x) => key(x) === r.after) : -1;
    out.splice(i + 1, 0, { docId: r.docId, lawTitle: r.lawTitle, articlePath: r.articlePath, text: r.newText });
  }
  return out;
}

/** 条文の束を、条の位置ごとの本文にする（並びの違いを無視して比べるため） */
export function articleMap(a: ArticleInput[]): string {
  return JSON.stringify([...a].map((x) => [key(x), x.text]).sort((p, q) => p[0].localeCompare(q[0])));
}

// ---- RuleSpec への対応 ----
type Ev = { articlePath: string; quote: string; supports: string };
const ev = (articlePath: string, quote: string, supports: string) => ({ docId: DOC, articlePath, quote, supports });
function setParam<T>(p: Param<T>, value: T, source: "law" | "interpretation", evs: Ev[], note: string) {
  Object.assign(p, { value, source, evidence: evs.map((e) => ev(e.articlePath, e.quote, e.supports)), note, confidence: "high", choiceId: null });
}
const minWidth = (w: number): Condition => ({ type: "min_width", zone: "sidewalk", minWidthM: w });

/**
 * つまみから、改正後の RuleSpec を作る（基準線に差分を当てる）。根拠の引用は draftArticles が作った条文の文言そのもの。
 * 条件の並びは見本 1（AI の読み取り）と同じにする（標識の次に幅員）。
 */
export function draftSpec(baseline: RuleSpec, k: Knobs): RuleSpec {
  const s = structuredClone(baseline);
  const bike = s.mobilities.bicycle.zones, sc = s.mobilities.escooter_sidewalk.zones;
  if (k.bicycle === 0) {
    const q = "普通自転車は、第十七条第一項の規定にかかわらず、歩道を通行することができる";
    for (const z of [bike.sidewalk, bike.sidewalk_bike]) {
      setParam(z.access, "allowed", "law", [{ articlePath: P.b1, quote: q, supports: "標識や幅の条件なしに、普通自転車は歩道を通れると読んだ。" }], "改正で各号を削り、条件なしに歩道を通れるようにした。");
      z.conditions = [];
    }
  } else if (k.bicycle != null) {
    const q = `当該歩道の有効幅員が${kanjiNum(k.bicycle)}メートル以上であるとき。`;
    const evs = [
      { articlePath: P.b1_1_2, quote: q, supports: `歩道の有効幅員が${k.bicycle}メートル以上なら普通自転車が歩道を通れる条件が加わったと読んだ。` },
      { articlePath: P.b1, quote: "第十七条第一項の規定にかかわらず、歩道を通行することができる", supports: "各号のどれかに当たるときだけ歩道を通れるので、条件つきのまま。" },
    ];
    setParam(bike.sidewalk.access, "conditional", "law", evs, `条件に有効幅員${k.bicycle}m以上を加えた。`);
    bike.sidewalk.conditions.splice(1, 0, minWidth(k.bicycle));
    setParam(bike.sidewalk_bike.access, "conditional", "law", evs, `条件に有効幅員${k.bicycle}m以上を加えた（歩道全体の有効幅員で判断）。`);
    bike.sidewalk_bike.conditions.splice(2, 0, minWidth(k.bicycle));
  }
  if (k.speedKmh != null) {
    const n = kanjiNum(k.speedKmh);
    setParam(bike.sidewalk.speedLimitKmh, k.speedKmh, "law", [{ articlePath: P.b2, quote: `を時速${n}キロメートル以下で徐行しなければならず`, supports: `歩道を通る普通自転車は時速${k.speedKmh}キロメートル以下で徐行する。` }], "改正で速度の上限が明記された。");
    setParam(bike.sidewalk.pedestrianDuty, "slow", "law", [{ articlePath: P.b2, quote: `時速${n}キロメートル以下で徐行しなければならず、また、普通自転車の進行が歩行者の通行を妨げることとなるときは、一時停止しなければならない`, supports: "歩道では徐行し、歩行者の通行を妨げるときは一時停止する。" }], "値は変わらない。根拠の文言が改正されたので言い直した。");
    setParam(bike.sidewalk_bike.speedLimitKmh, k.speedKmh, "interpretation", [
      { articlePath: P.b2, quote: `当該普通自転車通行指定部分）を時速${n}キロメートル以下で徐行しなければならず`, supports: `普通自転車通行指定部分でも、原則は時速${k.speedKmh}キロメートル以下で徐行する。` },
      { articlePath: P.b2, quote: "歩道の状況に応じた安全な速度と方法で進行することができる", supports: "ただし書きにより、歩行者がいないときは上限が外れる。" },
    ], `ただし書きがあるので上限は歩行者がいるときだけかかる。固定の上限で表すときは${k.speedKmh}を採る（見本2と同じ扱い）。`);
  }
  if (k.scooter === 0) {
    for (const z of [sc.sidewalk, sc.sidewalk_bike]) {
      setParam(z.access, "allowed", "law", [{ articlePath: P.k1, quote: "前条第一項の規定にかかわらず、歩道を通行することができる", supports: "標識の条件を外し、特例特定小型原動機付自転車は歩道を通れると読んだ。" }], "改正で標識の条件を外した。");
      z.conditions = [];
    }
  } else if (k.scooter != null) {
    const q = `又は歩道の有効幅員が${kanjiNum(k.scooter)}メートル以上であるときは、当該歩道を通行することができる`;
    const evs = [
      { articlePath: P.k1, quote: q, supports: `標識がなくても、有効幅員${k.scooter}メートル以上の歩道は通れると読んだ。` },
      { articlePath: P.k1, quote: "道路標識等により特例特定小型原動機付自転車が歩道を通行することができることとされているとき", supports: "標識のある歩道も、今までどおり通れる。" },
    ];
    setParam(sc.sidewalk.access, "conditional", "law", evs, `条件に有効幅員${k.scooter}m以上を加えた。`);
    sc.sidewalk.conditions.push(minWidth(k.scooter));
    setParam(sc.sidewalk_bike.access, "conditional", "law", evs, `条件に有効幅員${k.scooter}m以上を加えた（歩道全体の有効幅員で判断）。`);
    sc.sidewalk_bike.conditions.push(minWidth(k.scooter));
  }
  if (k.speedKmh != null && k.speedKmh < SCOOTER_VEHICLE_MAX) {
    const n = kanjiNum(k.speedKmh);
    setParam(sc.sidewalk.speedLimitKmh, k.speedKmh, "law", [{ articlePath: P.k2, quote: `を時速${n}キロメートル以下で徐行しなければならず`, supports: `歩道を通る特例特定小型原動機付自転車は時速${k.speedKmh}キロメートル以下で徐行する。` }], "改正で速度の上限が明記された。");
    setParam(sc.sidewalk_bike.speedLimitKmh, k.speedKmh, "interpretation", [
      { articlePath: P.k2, quote: `当該普通自転車通行指定部分）を時速${n}キロメートル以下で徐行しなければならず`, supports: `普通自転車通行指定部分でも、原則は時速${k.speedKmh}キロメートル以下で徐行する。` },
      { articlePath: P.k2, quote: "歩道の状況に応じた安全な速度と方法で進行することができる", supports: "ただし書きにより、歩行者がいないときは上限が外れる。" },
    ], `ただし書きがあるので上限は歩行者がいるときだけかかる。固定の上限で表すときは${k.speedKmh}を採る。`);
  }
  if (k.approachKmh != null) {
    const v = { required: true, distanceM: APPROACH_M, speedKmh: k.approachKmh };
    const q = approachClause(k.approachKmh);
    const targets: { zones: typeof bike; path: string; who: string }[] = [{ zones: bike, path: P.b3, who: "普通自転車" }];
    if (scooterApproach(k)) targets.push({ zones: sc, path: P.k3, who: "特例特定小型原動機付自転車" });
    for (const { zones, path, who } of targets) {
      setParam(zones.sidewalk.cornerApproach, v, "law", [{ articlePath: path, quote: q, supports: `歩道を通る${who}は、交差点の手前${APPROACH_M}メートル以内では時速${k.approachKmh}キロメートル以下で徐行する。` }], "改正で交差点の手前の速さの上限が加わった。");
      setParam(zones.sidewalk_bike.cornerApproach, v, "law", [{ articlePath: path, quote: q, supports: `普通自転車通行指定部分も歩道の部分なので、交差点の手前${APPROACH_M}メートル以内では時速${k.approachKmh}キロメートル以下で徐行する。` }], "改正で交差点の手前の速さの上限が加わった（歩道の部分として指定部分にもかかる）。");
    }
  }
  repairQuotes(s, k);
  s.title = planName(k);
  s.summary = keyPoints(k).join("");
  const refs = new Set(s.lawRefs);
  for (const { p } of walkParams(s)) for (const e of p.evidence) if (p.source === "law" || p.source === "interpretation") refs.add(e.articlePath);
  s.lawRefs = [...refs];
  return s;
}

/** 改正で書き換えた文言（条の位置ごと）。draftArticles の置き換えと同じ */
function substitutions(k: Knobs): { path: string; from: string; to: string }[] {
  const out: { path: string; from: string; to: string }[] = [];
  if (k.speedKmh != null) out.push({ path: P.b2, from: "を徐行しなければならず", to: `を時速${kanjiNum(k.speedKmh)}キロメートル以下で徐行しなければならず` });
  if (k.speedKmh != null && k.speedKmh < SCOOTER_VEHICLE_MAX) out.push({ path: P.k2, from: "を徐行しなければならず", to: `を時速${kanjiNum(k.speedKmh)}キロメートル以下で徐行しなければならず` });
  if (k.scooter != null && k.scooter > 0) out.push({ path: P.k1, from: "されているときは、当該歩道", to: `されているとき、又は歩道の有効幅員が${kanjiNum(k.scooter)}メートル以上であるときは、当該歩道` });
  return out;
}

/**
 * 値は変えないが、根拠の引用が改正で書き換わった文言にかかる値は、引用を改正後の文言に言い直す
 * （例: 「を徐行しなければならず」→「を時速六キロメートル以下で徐行しなければならず」）。
 */
function repairQuotes(s: RuleSpec, k: Knobs) {
  for (const { p } of walkParams(s)) for (const e of p.evidence) {
    for (const sub of substitutions(k)) {
      if (!pathMatches(sub.path, e.articlePath) || !e.quote.includes(sub.from)) continue;
      e.quote = e.quote.replace(sub.from, sub.to);
    }
  }
}

/** 引用の条の位置が、条文の束の条の位置に当たるか（validate.ts と同じく、細かい位置・「第一項」の有無の違いは許す） */
function pathMatches(articlePath: string, evPath: string) {
  const ap = articlePath.replace(/\s+/g, "").replace(/第一項$/, ""), ep = evPath.replace(/\s+/g, "");
  return ep.startsWith(ap) || ap.startsWith(ep.replace(/第一項$/, ""));
}

/** 基準線から変わった値の場所（値か根拠が変わったもの） */
export function changedPathsOf(baseline: RuleSpec, spec: RuleSpec): string[] {
  const b = new Map([...walkParams(baseline)].map(({ path, p }) => [path, JSON.stringify([p.value, p.evidence])]));
  return [...walkParams(spec)].filter(({ path, p }) => b.get(path) !== JSON.stringify([p.value, p.evidence])).map((x) => x.path);
}

// ---- 決定的な検査 ----
/** 条文の文言だけから、つまみを読み返す（正規表現。AI は使わない） */
export function readBackKnobs(articles: ArticleInput[]): Knobs & { scooterSpeedKmh: number | null; approachDistanceM: number | null; scooterApproachKmh: number | null } {
  const text = (p: string) => articles.find((a) => a.docId === DOC && a.articlePath === p)?.text ?? null;
  const num = (s: string | null, re: RegExp) => { const m = s ? re.exec(s) : null; return m ? parseKanjiNumber(m[1]) : null; };
  const b1 = text(P.b1) ?? "";
  const bicycle = !b1.includes("次に掲げるとき") && b1.includes("歩道を通行することができる") ? 0 : num(text(P.b1_1_2), /有効幅員が([〇一二三四五六七八九十・]+)メートル以上/);
  const k1 = text(P.k1) ?? "";
  const scooter = k1.includes("前条第一項の規定にかかわらず、歩道を通行することができる") ? 0 : num(k1, /有効幅員が([〇一二三四五六七八九十・]+)メートル以上/);
  const approach = /交差点の手前の側端から前に([〇一二三四五六七八九十]+)メートル以内の歩道の部分においては、時速([〇一二三四五六七八九十]+)キロメートル以下で徐行/;
  const ap = (s: string | null) => { const m = s ? approach.exec(s) : null; return m ? { distanceM: parseKanjiNumber(m[1]), speedKmh: parseKanjiNumber(m[2]) } : null; };
  const b3 = ap(text(P.b3)), k3 = ap(text(P.k3));
  return {
    bicycle: bicycle as Width | null, scooter: scooter as Width | null,
    speedKmh: num(text(P.b2), /時速([〇一二三四五六七八九十]+)キロメートル以下で徐行/) as Speed,
    scooterSpeedKmh: num(text(P.k2), /時速([〇一二三四五六七八九十]+)キロメートル以下で徐行/),
    ...(b3 ? { approachKmh: b3.speedKmh as ApproachSpeed } : {}),
    approachDistanceM: b3?.distanceM ?? null,
    scooterApproachKmh: k3?.speedKmh ?? null,
  };
}

export interface DraftCheck {
  ok: boolean;
  /** validate.ts の検査（引用が条文にあるか・数値が引用から読めるか）。変わった値だけ */
  validate: { ok: boolean; errors: number; warnings: number; quotes: number };
  /** 根拠の引用が改正後の条文にすべて残っているか（変わっていない値も含めて） */
  staleQuotes: string[];
  /** 幅員の条件の数が、改正した条文に単位つきで書かれているか */
  widthNumbers: { ok: boolean; missing: number[] };
  /** 条文の文言から読み返したつまみが、元のつまみと一致するか */
  readBack: { ok: boolean; got: ReturnType<typeof readBackKnobs> };
  issues: Issue[];
}

export function checkDraft(base: ArticleInput[], baseline: RuleSpec, k: Knobs, d = draftArticles(base, k), spec = draftSpec(baseline, k)): DraftCheck {
  const changed = changedPathsOf(baseline, spec);
  const v = validateRuleSpec(spec, d.newArticles, { onlyPaths: new Set(changed) });
  // 引用は、引用元の条（条の位置が当たる条）の本文にあること
  const inOwn = (e: { docId: string; articlePath: string; quote: string }) =>
    d.newArticles.some((a) => a.docId === e.docId && pathMatches(a.articlePath, e.articlePath) && a.text.replace(/\s+/g, "").includes(e.quote.replace(/\s+/g, "")));
  const staleQuotes = [...walkParams(spec)].flatMap(({ path, p }) => p.evidence.filter((e) => !inOwn(e)).map((e) => `${path}: ${e.articlePath}「${e.quote}」`));
  const changedNums = new Set(d.rows.flatMap((r) => (r.newText ? numbersIn(r.newText) : [])));
  const flat = (cs: Condition[]): Condition[] => cs.flatMap((c) => (c.type === "all_of" ? flat(c.conditions) : [c]));
  const missing: number[] = [];
  for (const m of ["bicycle", "escooter_sidewalk"] as const) for (const z of Object.values(spec.mobilities[m].zones))
    for (const c of flat([...z.conditions, ...(z.requirements ?? [])])) if (c.type === "min_width" && !changedNums.has(c.minWidthM) && !numbersIn(base.map((a) => a.text).join("\n")).includes(c.minWidthM)) missing.push(c.minWidthM);
  const got = readBackKnobs(d.newArticles);
  const expScooterSpeed = k.speedKmh != null && k.speedKmh < SCOOTER_VEHICLE_MAX ? k.speedKmh : null;
  const rbOk = got.bicycle === k.bicycle && got.scooter === k.scooter && got.speedKmh === k.speedKmh && got.scooterSpeedKmh === expScooterSpeed &&
    (got.approachKmh ?? null) === (k.approachKmh ?? null) && got.approachDistanceM === (k.approachKmh != null ? APPROACH_M : null) &&
    got.scooterApproachKmh === (scooterApproach(k) ? k.approachKmh : null);
  const errors = v.issues.filter((i) => i.level === "error").length;
  return {
    ok: v.ok && staleQuotes.length === 0 && missing.length === 0 && rbOk,
    validate: { ok: v.ok, errors, warnings: v.issues.length - errors, quotes: v.stats.quotes ?? 0 },
    staleQuotes, widthNumbers: { ok: missing.length === 0, missing: [...new Set(missing)] }, readBack: { ok: rbOk, got }, issues: v.issues,
  };
}
