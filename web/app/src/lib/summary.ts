// まとめの定型文（D2 §3）に RunResult の数値を差し込む。LLM は使わない。
// 順番は A2 §2-3 のとおり: 結論 → 通行ルールの変化 → 千代田区の道路 → 影響の大きい通り。
// 監査 v4 の指摘で直したこと:
// - 結論は「区内の集計」と「1 本の通りの結果」を分け、通りの結果には通りの名前を主語に付ける（中4）。
// - 件数は実際の件数ではないので、現行法を 100 としたときの値で示す。誤差は「はっきりした差かどうか」の言葉だけで示す（中5・中6）。
// - 通れる場所の変わる改正では、「ルールに反した通行の割合」の変化に良し悪しの向きを付けない（軽4）。
// - 通れる条件が増える改正は「〜のときも通れるようになります」、絞り込みは「〜の場合に限られます」と書く（中3）。
import type { MetricKey, RuleSpec } from "@pls/schema";
import { MOB_LABEL, MOBS, METRICS, SIGN_LABEL, ZONE_LABEL, num, pathJa, type Mob, type ZoneKey } from "../copy.ts";
import type { RunResult, StreetMetric } from "../types.ts";
import { BLOCKER_LABEL, cornerViews } from "./corners.ts";
import sensitivity from "../../../data/calibration/sensitivity.json";

type Cond = { type: string; [k: string]: unknown };

/** 試行回数（サーバ main.ts の通りのシミュレーションは 20 回） */
export const TRIALS = 20;
/** 簡易危険度の変化を「変わる」と数える幅（サーバ city.ts と同じ） */
const RISK_EPS = 0.02;

/** 3 → 「3」、2.5 → 「2.5」 */
const m1 = (v: number) => num(v, Number.isInteger(v) ? 0 : 1);
/** 条件の文に出す自由記述から、内部の言葉を除く（「束に未収録」など） */
const cleanText = (t: string) => pathJa(t.replace(/。?\s*束に未収録/g, "").replace(/（\s*）/g, "")).trim();

/** 条件 1 つを「〜とき」「〜場合」の形に（D2 の用語。内部の type 名は出さない） */
export function condText(c: Cond): string {
  switch (c.type) {
    case "min_width": return `${ZONE_LABEL[(c.zone as ZoneKey) ?? "sidewalk"] ?? "歩道"}の幅が${m1(Number(c.minWidthM))}m以上のとき`;
    case "signage": return `標識「${SIGN_LABEL[String(c.sign)] ?? "通行を認める標識"}」があるとき`;
    case "rider_age": {
      const mn = c.minAge as number | null, mx = c.maxAge as number | null;
      if (mn != null && mx != null) return `運転する人が${mn}歳から${mx}歳までのとき`;
      if (mn != null) return `運転する人が${mn}歳以上のとき`;
      if (mx != null) return `運転する人が${mx}歳以下のとき`;
      return "運転する人の年齢が条文に定める範囲のとき";
    }
    case "vehicle_mode": return c.mode === "sidewalk_6kmh" ? "時速6km以下のモードで走るとき" : "通常のモードで走るとき";
    case "unavoidable": return "やむを得ないとき";
    case "other": return typeof c.text === "string" && c.text.trim() ? `${cleanText(c.text)}の場合` : "条文に定める場合";
    case "all_of": {
      // すべてを同時に満たす組: 「標識があり、歩道の幅が3m以上のとき」
      const parts = ((c.conditions as Cond[] | undefined) ?? []).map((x) => condText(x));
      return parts.length ? [...parts.slice(0, -1).map((x) => x.replace(/(のとき|とき|の場合|場合)$/, "")), parts[parts.length - 1]].join("、かつ") : "条文に定める場合";
    }
    default: return "条文に定める場合";
  }
}
/** conditions は「どれか 1 つを満たせばよい」ので「、または」でつなぐ */
export function condsText(cs: Cond[] | undefined): string {
  const t = [...new Set((cs ?? []).map(condText))];
  if (!t.length) return "条文に定める場合";
  return t.length === 1 ? t[0] : `${t.slice(0, -1).join("、")}、または${t[t.length - 1]}`;
}
/** requirements は「すべて満たす」絞り込みなので「で、」でつなぐ */
const reqsText = (xs: string[]) => xs.join("で、");

const DUTY: Record<string, string> = { none: "定めなし", no_obstruct: "歩行者を妨げない", slow: "徐行", stop_when_obstructing: "妨げるときは一時停止" };
const POSITION: Record<string, string> = { any: "指定なし", roadway_side: "車道寄り", left_edge: "左側端" };
const STATUS: Record<string, string> = { permitted: "そのまま通行可", prohibited: "禁止", notification_required: "届出が必要", permit_required: "許可が必要" };
const HELMET: Record<string, string> = { required: "義務", effort: "努力義務", none: "定めなし" };
const FIELD: Record<string, string> = {
  access: "通行", conditions: "通れる条件", requirements: "通れる場合の絞り込み", speedLimitKmh: "上限の速さ", pedestrianDuty: "歩行者への配慮", position: "通る位置",
  status: "制度上の扱い", vehicleMaxSpeedKmh: "車体の最高速度", minAge: "年齢", helmet: "ヘルメット",
  minLateralClearanceM: "車が追い越すときの間隔", slowWhenClose: "間隔がないときの減速", cornerApproach: "交差点の手前の速さ",
};
const SLOW = "徐行（すぐ止まれる速さ）";

export interface RuleDiff {
  mob: Mob | null; zone: ZoneKey | null; field: string;
  kind: "access" | "condition" | "requirement" | "speed" | "other";
  before: string; after: string; sentence: string;
  /** 表に出す「変わる点」 */
  change: string;
  quote: string | null; articlePath: string | null;
  /** 歩道上の自転車通行部分の同じ差をまとめたか */
  mergedBike?: boolean;
}

const getConds = (spec: RuleSpec, m: string, z: string): Cond[] =>
  ((spec.mobilities as unknown as Record<string, { zones: Record<string, { conditions: Cond[] }> }>)[m]?.zones[z]?.conditions) ?? [];

function valueText(field: string, v: unknown, conds?: Cond[]): string {
  if (field === "speedLimitKmh" && v === "徐行") return SLOW;
  if (v == null) return field === "minAge" ? "制限なし" : field === "speedLimitKmh" || field === "vehicleMaxSpeedKmh" ? "数の定めなし" : "定めなし";
  switch (field) {
    case "access": return v === "allowed" ? "通行可" : v === "prohibited" ? "禁止" : `条件つき（${condsText(conds)}）`;
    case "conditions": return Array.isArray(v) && v.length ? condsText(v as Cond[]) : "条件なし";
    case "requirements": return Array.isArray(v) && v.length ? `${reqsText((v as Cond[]).map(condText))}に限る` : "絞り込みなし";
    case "speedLimitKmh": case "vehicleMaxSpeedKmh": return typeof v === "number" ? `時速${num(v, 0)}km` : String(v);
    case "pedestrianDuty": return DUTY[String(v)] ?? "条文に定めるとおり";
    case "position": return POSITION[String(v)] ?? "条文に定めるとおり";
    case "status": return STATUS[String(v)] ?? "条文に定めるとおり";
    case "helmet": return HELMET[String(v)] ?? "条文に定めるとおり";
    case "minAge": return `${v}歳以上`;
    case "minLateralClearanceM": return `${num(Number(v), 1)}m`;
    case "slowWhenClose": { const o = v as { required: boolean; speedKmh: number | null }; return o.required ? (o.speedKmh ? `時速${o.speedKmh}kmまで減速` : "減速する") : "定めなし"; }
    case "cornerApproach": return approachValueText(v as ApproachValue);
    default: return typeof v === "number" ? num(v, 1) : typeof v === "string" && !/[A-Za-z_]/.test(v) ? v : "条文に定めるとおり";
  }
}

type ApproachValue = { required: boolean; distanceM: number | null; speedKmh: number | null };
/** 交差点の手前の速さ（2026-11-15）:「交差点の手前30m以内は時速4km以下」 */
function approachValueText(o: ApproachValue | null | undefined): string {
  if (!o?.required) return "定めなし";
  const where = o.distanceM != null ? `交差点の手前${m1(o.distanceM)}m以内` : "交差点の手前";
  return o.speedKmh != null ? `${where}は時速${m1(o.speedKmh)}km以下` : `${where}は${SLOW}`;
}

const condSets = (b: unknown, a: unknown) => {
  const bt = new Set(((b as Cond[]) ?? []).map(condText)), at = new Set(((a as Cond[]) ?? []).map(condText));
  return { add: [...at].filter((x) => !bt.has(x)), rem: [...bt].filter((x) => !at.has(x)) };
};

/** 通行ルールの差を、主体・場所ごとの行と文にする（D2 3.3） */
export function ruleDiffs(r: RunResult, changedPaths?: string[]): RuleDiff[] {
  const out: RuleDiff[] = [];
  for (const c of r.summary.ruleChanges) {
    const parts = c.path.split("/").filter(Boolean);
    let mob: Mob | null = null, zone: ZoneKey | null = null;
    const field = parts[parts.length - 1];
    if (parts[0] === "mobilities") { mob = parts[1] as Mob; if (parts[2] === "zones") zone = parts[3] as ZoneKey; }
    const bc = mob && zone ? getConds(r.base.spec, mob, zone) : undefined;
    const ac = mob && zone ? getConds(r.amended.spec, mob, zone) : undefined;
    const kind: RuleDiff["kind"] = field === "access" ? "access" : field === "conditions" ? "condition" : field === "requirements" ? "requirement" : field === "speedLimitKmh" ? "speed" : "other";
    const before = valueText(field, c.before, bc), after = valueText(field, c.after, ac);
    if (before === after) continue;
    const who = mob ? MOB_LABEL[mob] : "車";
    const where = zone ? ZONE_LABEL[zone] : "";
    let s: string;
    let change = `${before}から${after}に`;
    if (kind === "access" && zone) {
      const b = c.before, a = c.after;
      if (a === "allowed" && b === "prohibited") s = `${who}が${where}を通れるようになります。`;
      else if (a === "conditional" && b === "prohibited") s = `${who}が、${condsText(ac)}に限り、${where}を通れるようになります。`;
      else if (a === "prohibited") s = `${who}は${where}を通れなくなります。`;
      else if (a === "conditional" && b === "allowed") s = `${who}が${where}を通れるのは、${condsText(ac)}に限られます。`;
      else if (a === "allowed" && b === "conditional") s = `${who}は、条件なしで${where}を通れるようになります。`;
      else s = `${who}が${where}を通れる条件が、${condsText(bc)}から、${condsText(ac)}に変わります。`;
    } else if (kind === "condition" && zone) {
      // conditions は「どれか 1 つを満たせば通れる」。加われば通れる場合が広がる（緩和）、なくなれば狭まる
      const { add, rem } = condSets(c.before, c.after);
      change = [add.length ? `新たに通れる場合：${add.join("、")}` : "", rem.length ? `通れなくなる場合：${rem.join("、")}` : ""].filter(Boolean).join("。");
      const sAdd = add.length ? `${who}は、${add.join("や、")}も、${where}を通れるようになります。` : "";
      const sRem = rem.length ? `${who}は、${rem.join("や、")}は、${where}を通れなくなります。` : "";
      s = sAdd + sRem;
    } else if (kind === "requirement" && zone) {
      // requirements は「〜に限る」の絞り込み（すべて満たす必要がある）
      const { add, rem } = condSets(c.before, c.after);
      const aft = ((c.after as Cond[]) ?? []).map(condText);
      change = aft.length ? `通れるのは、${reqsText(aft)}に限られる` : "絞り込みがなくなる";
      if (add.length) s = `${who}が${where}を通れるのは、${reqsText(aft)}に限られます。`;
      else if (rem.length && aft.length) s = `${who}が${where}を通れるのは、${reqsText(aft)}に限られるようになります。`;
      else s = `${who}が${where}を通れる場合の絞り込み（${reqsText(rem)}に限る）がなくなります。`;
    } else if (kind === "speed" && zone) {
      const a = c.after, b = c.before;
      if (typeof a === "number") {
        // 「まで」と「以下」が隣の行で混ざらないよう、上限はすべて「以下」で言う（監査 opus3 任-a）
        change = b === "徐行" ? `${SLOW}から、時速${a}km以下に` : b == null ? `速さの数値の上限なし（歩行者がいなければ安全な速さ）から、時速${a}km以下に` : `時速${b}km以下から、時速${a}km以下に`;
        s = b === "徐行" ? `${who}が${where}を通るときの速さは、${SLOW}から、時速${a}km以下になります。`
          : b == null ? `${who}が${where}を通るときの速さの上限が、時速${a}kmになります。`
          : `${who}が${where}を通るときの速さの上限が、時速${b}kmから時速${a}kmになります。`;
      } else {
        s = `${who}が${where}を通るときの速さの上限の定めがなくなります。`;
      }
    } else if (field === "cornerApproach" && zone) {
      // 交差点の手前の速さ（2026-11-15）
      const a = c.after as ApproachValue | null;
      if (a?.required) {
        const where2 = a.distanceM != null ? `交差点の手前${m1(a.distanceM)}m以内` : "交差点の手前";
        s = `${who}が${where}を通るとき、${where2}では、${a.speedKmh != null ? `時速${m1(a.speedKmh)}km以下で徐行します` : "徐行します"}。`;
      } else s = `${who}が${where}を通るときの、交差点の手前の速さの定めがなくなります。`;
    } else {
      s = `${who}の${FIELD[field] ?? "通行ルール"}が変わります。`;
    }
    let quote = c.quote, articlePath = c.articlePath;
    if ((kind === "condition" || kind === "requirement") && mob && zone) {
      // 条件の変化は、改正で書き換えた条（新設の号など）そのものの引用を先にする（監査 v4 中1）
      const ev = (r.amended.spec.mobilities as unknown as Record<string, { zones: Record<string, { access: { evidence: { quote: string; articlePath: string }[] } }> }>)[mob]?.zones[zone]?.access.evidence ?? [];
      const e = ev.find((x) => changedPaths?.includes(x.articlePath));
      if (e) { quote = e.quote; articlePath = e.articlePath; }
    }
    if (!quote && mob && zone) {
      // 条件の変化には引用が付かないので、改正後の通行の根拠（変わった条を指すもの）を使う
      const ev = (r.amended.spec.mobilities as unknown as Record<string, { zones: Record<string, { access: { evidence: { quote: string; articlePath: string }[] } }> }>)[mob]?.zones[zone]?.access.evidence ?? [];
      const e = ev.find((x) => changedPaths?.some((p) => x.articlePath.startsWith(p) || p.startsWith(x.articlePath))) ?? ev[0];
      if (e) { quote = e.quote; articlePath = e.articlePath; }
    }
    out.push({ mob, zone, field, kind, before, after, change, sentence: s, quote, articlePath });
  }
  // 同じ乗り物で、歩道と歩道上の自転車通行部分の差が同じなら 1 つにまとめて「歩道」とする
  const merged: RuleDiff[] = [];
  for (const d of out) {
    if (d.zone === "sidewalk_bike") {
      const twin = out.find((x) => x !== d && x.mob === d.mob && x.zone === "sidewalk" && x.field === d.field && x.change === d.change);
      if (twin) { twin.mergedBike = true; continue; }
    }
    merged.push(d);
  }
  const rank = { access: 0, condition: 1, requirement: 1, speed: 2, other: 3 };
  const order = (d: RuleDiff) => rank[d.kind] * 10 + (d.mob ? MOBS.indexOf(d.mob) : 9);
  return merged.sort((a, b) => order(a) - order(b));
}

// ---- 指標 ----

/** neutral: 向きを付けない（通れる場所が変わって、違反の数え方そのものが変わる指標） */
export type Dir = "better" | "worse" | "same" | "neutral";
export interface MetricView {
  key: MetricKey; m: StreetMetric; dir: Dir;
  /** 値の向き（はっきりした差がなければ same） */
  move: "up" | "down" | "same";
  /** 現行法を 100 としたときの改正案の値（件数の指標で、現行法が 0 でないとき） */
  idx: number | null;
  /** 向きを付けない理由 */
  neutralNote?: string;
}

/** 現行法の値がこれより小さい件数の指標は「ほぼ0」とみなし、現行法を100とした値を出さない（母数が小さいと 100→1,000 のように大きく見えるため。監査 opus3 任-g）。単位は 100m・1時間あたり */
export const NEAR_ZERO = 1;

/** 通れる場所・条件が変わる改正か（違反の数え方が変わる） */
const accessChanges = (r: RunResult) => r.summary.ruleChanges.some((c) => /\/(access|conditions|requirements)$/.test(c.path));
export const VIOLATION_NOTE = "歩道を通れるようになったため、違反から外れた分も含みます。";

export function metricViews(r: RunResult): MetricView[] {
  const ms = r.summary.street?.metrics ?? {};
  const acc = accessChanges(r);
  return (Object.entries(ms) as [MetricKey, StreetMetric][]).map(([key, m]) => {
    const def = METRICS[key];
    const move: MetricView["move"] = !m.significant || m.diff === 0 ? "same" : m.diff < 0 ? "down" : "up";
    const better = def.lowerIsBetter ? m.diff < 0 : m.diff > 0;
    let dir: Dir = move === "same" ? "same" : better ? "better" : "worse";
    let neutralNote: string | undefined;
    if (key === "violation_share" && acc && move !== "same") {
      dir = "neutral";
      neutralNote = m.diff < 0 ? VIOLATION_NOTE : "通れる場所が変わったため、違反に数える範囲も変わっています。";
    }
    const idx = def.kind === "count" && m.before >= NEAR_ZERO ? (m.after / m.before) * 100 : null;
    return { key, m, dir, move, idx, neutralNote };
  });
}
/** 比べる大きさ（割合の指標は % の差、件数は現行法を 100 としたときの差） */
const size = (v: MetricView) => (METRICS[v.key].kind === "ratio" ? Math.abs(v.m.diff) * 100 : v.idx != null ? Math.abs(v.idx - 100) : 100);

/** 悪化を見出しにするときの優先（小さいほど先） */
const WORSE_FIRST: MetricKey[] = ["ped_conflict_near_miss", "corner_conflict"];
const worsePriority = (v: MetricView) => { const i = WORSE_FIRST.indexOf(v.key); return i < 0 ? WORSE_FIRST.length : i; };

const isRatio = (v: MetricView) => METRICS[v.key].kind === "ratio";
const verb = (v: MetricView) => (isRatio(v) ? (v.move === "down" ? "下がります" : "上がります") : v.move === "down" ? "減ります" : "増えます");
/** 連用形（「減り、」「増え、」） */
const verbRen = (v: MetricView) => (isRatio(v) ? (v.move === "down" ? "下がり" : "上がり") : v.move === "down" ? "減り" : "増え");
const nameOf = (v: MetricView) => METRICS[v.key].sentence;

/** 「現行法を100とすると197」の 197 */
export const idxText = (idx: number) => num(idx, idx < 10 ? 1 : 0);
/** 何倍か（1.5 倍以上・2/3 以下のときだけ） */
export function timesText(idx: number | null): string | null {
  if (idx == null) return null;
  const k = idx / 100;
  if (k >= 1.5) return `約${num(k, k >= 10 ? 0 : 1)}倍`;
  if (k < 0.1) return "10分の1未満";
  if (k <= 2 / 3) return `約${num(k, 1)}倍`;
  return null;
}

/** 指標の述語（「{名前}は{…}」の「…」）。件数は現行法を 100 とした値で言う */
function predicate(v: MetricView, short = false): string {
  if (isRatio(v)) { const [b, a] = ratioPair(v.m.before, v.m.after); return `${b}%から${a}%に${verb(v)}`; }
  if (v.idx == null) return `現行法ではほぼ0でしたが、改正案では${verb(v)}`;
  return `${short ? "" : "現行法を100とすると"}${idxText(v.idx)}に${verb(v)}`;
}

/** 割合の組（整数で同じになるときは小数 1 桁） */
export function ratioPair(b: number, a: number): [string, string] {
  const d = num(b * 100) === num(a * 100) ? 1 : 0;
  return [num(b * 100, d), num(a * 100, d)];
}

/** 名前のない通りの呼び方は「名前のない道路」にそろえる（地図・通りの表と同じ。監査 final-app 推-2） */
export const UNNAMED_ROAD = "名前のない道路";
export const streetName = (r: RunResult) => r.summary.street?.name ?? UNNAMED_ROAD;
/** 結論と段落の主語。名前がないときは、どの通りの話かが分かるように「シミュレーションした通り」と言う */
export const streetSubject = (r: RunResult) => r.summary.street?.name ?? `シミュレーションした通り（${UNNAMED_ROAD}）`;

export interface Card { label: string; value: string; dir: Dir; delta: string; notes: string[]; }

export interface Built {
  /** 結論（区内の集計の文と、通りの結果の文。通りの結果には通りの名前を主語に付ける） */
  lead: string[];
  /** 段落ごとの文（1: 通行ルールと区内の道路、2: 通りの数値） */
  paras: string[][];
  diffs: RuleDiff[]; cards: Card[]; improved: MetricView[]; worsened: MetricView[];
}

/** 通りの結果の述部（「{通り}で確かめると、…」の「…」。句点なし） */
function streetClause(improved: MetricView[], worsened: MetricView[]): string {
  if (improved.length && worsened.length) return `${nameOf(improved[0])}は${verbRen(improved[0])}、${nameOf(worsened[0])}は${verb(worsened[0])}`;
  if (improved.length) return `${nameOf(improved[0])}が${verbRen(improved[0])}、悪くなる指標はありません`;
  if (worsened.length) return `${nameOf(worsened[0])}が${verbRen(worsened[0])}、良くなる指標はありません`;
  return "現行法とのはっきりした差は出ませんでした";
}

export function buildSummary(r: RunResult, planName: string, changedPaths?: string[]): Built {
  const diffs = ruleDiffs(r, changedPaths);
  const views = metricViews(r);
  const improved = views.filter((v) => v.dir === "better").sort((a, b) => size(b) - size(a));
  // 悪化の代表は、歩行者のヒヤリハットと角での出会い頭を先にする（目標から探す画面と同じ指標を見出しにする。監査 opus2 推-12）
  const worsened = views.filter((v) => v.dir === "worse").sort((a, b) => worsePriority(a) - worsePriority(b) || size(b) - size(a));
  const c = r.summary.city;
  const st = r.summary.street;
  const sname = streetSubject(r);
  const P = `「${planName}」では、`;

  // 結論（3.6 を、区内の集計と通りの結果に分けた形）
  const lead: string[] = [];
  if (!diffs.length) lead.push(`${P}通行ルールが変わらないため、結果も現行法のままです。`);
  else {
    const sc = st ? `${sname}で確かめると、${streetClause(improved, worsened)}。` : "";
    // 止まりきれない角（PLATEAU の建物から出す指標）の増減は、簡易危険度と向きが違っても結論で言う（監査 opus3 推-E）
    const cl = cornerLead(r);
    if (c.screened > 0) {
      if (c.riskUp && c.riskDown) lead.push(`${P}千代田区内の簡易危険度は、${num(c.riskUp)}区間で上がり、${num(c.riskDown)}区間で下がります。`, cl, sc);
      else if (c.riskUp) lead.push(`${P}千代田区内の${num(c.riskUp)}区間で簡易危険度が上がり、下がる区間はありません。`, cl, sc);
      else if (c.riskDown) lead.push(`${P}千代田区内の${num(c.riskDown)}区間で簡易危険度が下がり、上がる区間はありません。`, cl, sc);
      else if (st) lead.push(`${P}千代田区内の簡易危険度はほとんど変わりません。`, cl, sc);
      else lead.push(`${P}千代田区内の簡易危険度はほとんど変わりません。`, cl);
    } else if (st) lead.push(`「${planName}」を${sc}`);
    else lead.push(`${P}通行ルールが${diffs.length}か所変わります。`);
  }

  const paras: string[][] = [];
  if (diffs.length) {
    // 1 段落目: 千代田区の道路（何区間・何km が変わり、止まりきれない角が何か所から何か所に）。
    // 通行ルールの言い直しは右の表と、坂の文は角のカードと重なるので入れない（監査 opus2 推-10・削る3）
    const p1: string[] = [];
    if (c.screened > 0) {
      p1.push(c.changedLinks === 0
        ? `千代田区で歩道のある${num(c.screened)}区間のうち、通行ルールが変わる区間はありません。`
        : `千代田区で歩道のある${num(c.screened)}区間のうち、通行ルールが変わるのは${num(c.changedLinks)}区間（合計${num(c.changedLengthKm, 1)}km）です。`);
      p1.push(...cornerSentences(r));
    } else {
      p1.push(...diffs.slice(0, 2).map((d) => d.sentence));
    }
    paras.push(p1);
    // 2 段落目: 通りの数値（3.4 を通りの名前で言う形に）
    if (st) {
      const p2: string[] = [];
      // 「〜が、〜でしたが、」と崩れないよう、良くなる指標と悪くなる指標は 2 つの文に分ける（監査 opus2 必-4）
      if (improved.length && worsened.length) p2.push(`${sname}では、${nameOf(improved[0])}は${predicate(improved[0])}。`, `一方、${nameOf(worsened[0])}は、${predicate(worsened[0])}。`);
      else if (improved.length) p2.push(`${sname}では、${nameOf(improved[0])}は、${predicate(improved[0])}。`);
      else if (worsened.length) p2.push(`${sname}では、${nameOf(worsened[0])}は、${predicate(worsened[0])}。`);
      if (improved.length >= 2) p2.push(`ほかに${improved.length - 1}つの指標が良くなります。`);
      if (worsened.length >= 2) p2.push(`ほかに${worsened.length - 1}つの指標が悪くなります。`);
      p2.push(...streetCornerSentences(r, views, improved[0], worsened[0]));
      const pl = pinnedCornerLimits(r, views);
      for (const x of [pl.reason, pl.reaction]) if (x) p2.push(x);
      if (p2.some((x) => /現行法を100とすると/.test(x))) p2.push("件数は現行法を100としたときの値で比べています。");
      if (p2.length) paras.push(p2);
    }
  }

  return { lead: lead.filter(Boolean), paras, diffs, cards: buildCards(r, improved, worsened, views), improved, worsened };
}

/** 主体ごとの増減のうち、いちばん大きく変わった主体 */
function mainMobOf(by: Partial<Record<Mob, { before: number; after: number }>>): Mob | null {
  const e = (Object.entries(by) as [Mob, { before: number; after: number }][]).filter(([, v]) => v.after !== v.before)
    .sort((a, b) => Math.abs(b[1].after - b[1].before) - Math.abs(a[1].after - a[1].before));
  return e[0]?.[0] ?? null;
}

/** 止まりきれない角が増える主体と減る主体が両方あるとき、「自転車では192か所から199か所に増え、電動キックボード（歩道モード）では111か所から37か所に減ります」の形。混じらなければ null */
function mixedMobText(cs: { byMobility: Partial<Record<Mob, { before: number; after: number }>> }): string | null {
  const e = (Object.entries(cs.byMobility) as [Mob, { before: number; after: number }][]).filter(([, x]) => x.after !== x.before);
  const ups = e.filter(([, x]) => x.after > x.before), downs = e.filter(([, x]) => x.after < x.before);
  if (!ups.length || !downs.length) return null;
  const part = ([k, x]: [Mob, { before: number; after: number }], last: boolean) => `${MOB_LABEL[k]}では${num(x.before)}か所から${num(x.after)}か所に${x.after > x.before ? (last ? "増えます" : "増え") : (last ? "減ります" : "減り")}`;
  const xs = [...ups, ...downs];
  return xs.map((x, i) => part(x, i === xs.length - 1)).join("、");
}

/** 現行法で止まりきれない角になっている主体（主な主体を除く）の名前 */
function othersBefore(by: Partial<Record<Mob, { before: number; after: number }>>, main: Mob | null): string[] {
  return (Object.entries(by) as [Mob, { before: number; after: number }][]).filter(([k, v]) => k !== main && v.before > 0).map(([k]) => MOB_LABEL[k]);
}

/** 結論に入れる角の文。簡易危険度と向きが逆なら「一方、」でつなぐ */
export function cornerLead(r: RunResult): string {
  const c = r.summary.city, cs = c.corners;
  if (!cs || cs.dangerAfter === cs.dangerBefore) return "";
  const up = cs.dangerAfter > cs.dangerBefore;
  // 簡易危険度が良くなる（下がるだけ・変わらない）のに角が増える、またはその逆のとき
  const riskBetter = !c.riskUp;
  const head = up === riskBetter ? "一方、" : "また、";
  // 新たに止まりきれなくなる角と解消する角が両方あるときは、差し引きの数だと分かるように書く（監査 final-app 推-1・final-tech 4）
  const both = cs.newlyDanger > 0 && cs.resolved > 0
    ? `、新たに${num(cs.newlyDanger)}か所で生じ、${num(cs.resolved)}か所で解消して、合計では`
    : "";
  return `${head}建物などで見通しの悪い角のうち、止まりきれない角は${both}${num(cs.dangerBefore)}か所から${num(cs.dangerAfter)}か所に${up ? "増えます" : "減ります"}。`;
}

/** 簡易危険度が下がる区間があるのに角が増える案への注記（「仮定と限界」に出す。監査 opus3 推-E） */
export function riskCornerNote(r: RunResult): string | null {
  const c = r.summary.city, cs = c.corners;
  return cs && cs.dangerAfter > cs.dangerBefore && c.riskDown > 0
    ? "簡易危険度には区間の途中の混み具合も含まれます。そのため、速さを下げる案では、止まりきれない角が増えても、区間の値は下がることがあります。"
    : null;
}

/** 区内の角の文（PLATEAU の建物 LOD2 で計算した見通しから） */
export function cornerSentences(r: RunResult): string[] {
  const out: string[] = [];
  const cs = r.summary.city.corners;
  if (cs && cs.dangerAfter !== cs.dangerBefore) {
    const m = mainMobOf(cs.byMobility);
    const v = m ? cs.byMobility[m]! : { before: cs.dangerBefore, after: cs.dangerAfter };
    const who = m ? `歩道を走る${MOB_LABEL[m]}` : "歩道を走る車両";
    const mixed = mixedMobText(cs);
    if (mixed) {
      // 増える主体と減る主体が混じるとき（デモ 3 など）は、両方を書く。減った主体だけが主語に見えないようにする（監査 final-app 推-1・final-tech 4）
      const same = (Object.entries(cs.byMobility) as [Mob, { before: number; after: number }][]).filter(([, x]) => x.after === x.before).map(([k]) => MOB_LABEL[k]);
      out.push(`建物などで見通しが悪く、歩道を走る車両が人に気づいてから止まりきれない角は、${mixed}。${same.length ? `${same.join("・")}も含めた合計は` : "合計は"}${num(cs.dangerBefore)}か所から${num(cs.dangerAfter)}か所です。`);
      const ap = (r.amended.spec.mobilities.bicycle.zones.sidewalk.cornerApproach?.value ?? null) as ApproachValue | null;
      if (ap?.required) out.push(`止まるまでの距離は、改正案の上限（${approachValueText(ap)}）の速さで計算しています。`);
      return out;
    }
    const others = Object.keys(cs.byMobility).filter((k) => k !== m).map((k) => MOB_LABEL[k as Mob]);
    let tail = "。";
    if (others.length && m) {
      // 主な主体の角が、ほかの主体の角をすべて含むとき（合計が変わらない）は、足し算に見えない書き方にする（監査 opus2 必-5）。
      // 長い括弧にせず、2 つの文に分ける（監査 opus3 任-b）
      const ob = othersBefore(cs.byMobility, m);
      tail = v.after === cs.dangerAfter
        ? (ob.length && cs.dangerBefore > v.before ? `。現行法の${num(cs.dangerBefore)}か所（${ob.join("・")}の角）もこの中に含まれます。` : "。")
        : `（${others.join("・")}も含めると、${num(cs.dangerBefore)}か所から${num(cs.dangerAfter)}か所）。`;
    }
    out.push(`建物などで見通しが悪く、${who}が人に気づいてから止まりきれない角は、${num(v.before)}か所から${num(v.after)}か所に${v.after > v.before ? "増えます" : "減ります"}${tail}`);
    // 交差点の手前の速さの規定があれば、止まるまでの距離をその速さで計算したことを書く（2026-11-15）
    const ap = (r.amended.spec.mobilities.bicycle.zones.sidewalk.cornerApproach?.value ?? null) as ApproachValue | null;
    if (ap?.required) out.push(`止まるまでの距離は、改正案の上限（${approachValueText(ap)}）の速さで計算しています。`);
  }
  return out;
}

/** 区内の坂の文（道路 LOD3 の勾配から）。角のカードの注記に出す */
export function slopeSentences(r: RunResult): string[] {
  const out: string[] = [];
  const sl = r.summary.city.slope;
  if (sl && sl.links > 0 && (sl.riskUp || sl.riskDown)) {
    const head = `坂道（勾配${num(sl.thresholdPct)}%以上の${num(sl.links)}区間）`;
    if (sl.riskUp && sl.riskDown) out.push(`${head}では、${num(sl.riskUp)}区間で簡易危険度が上がり、${num(sl.riskDown)}区間で下がります。`);
    else if (sl.riskUp) out.push(`${head}のうち、${num(sl.riskUp)}区間で簡易危険度が上がります。`);
    else out.push(`${head}のうち、${num(sl.riskDown)}区間で簡易危険度が下がります。`);
    if (sl.dangerCornersAfter !== sl.dangerCornersBefore) out.push(`坂道の端で止まりきれない角は、${num(sl.dangerCornersBefore)}か所から${num(sl.dangerCornersAfter)}か所に${sl.dangerCornersAfter > sl.dangerCornersBefore ? "増えます" : "減ります"}（下り坂では、止まるまでの距離が延びます）。`);
  }
  return out;
}

/** 通りのシミュレーションをした通りと、その理由（完了の帯に出す。監査 opus2 推-11） */
export function streetReason(r: RunResult): string {
  const st = r.summary.street;
  if (!st) return "";
  const cv = cornerViews(st.ends).find((x) => x.ahead);
  // 「変化の大きい名前のない道路」は読みにくいので、名前がないときは「通り（名前のない道路）」と言う（監査 final-recheck 任-5）
  const name = st.name ?? `通り（${UNNAMED_ROAD}）`;
  // デモの定義で通りを決めたとき（デモ 3 はデモ 1 と同じ通りで比べる。2026-11-15）
  if (st.pinned) return st.pinned.reason ? `通りのシミュレーションは${st.pinned.reason}ため、${name}で行いました。` : `通りのシミュレーションは${name}で行いました。`;
  return cv && cv.dangerAfter !== cv.dangerBefore
    ? `通りのシミュレーションは、改正によって先の角で${cv.dangerAfter ? "止まりきれなくなる" : "止まれるようになる"}通りのうち、変化の大きい${name}で行いました。`
    : `通りのシミュレーションは、簡易危険度の変化が大きい${name}で行いました。`;
}

/** 通りの先の角の文（見通し・停止距離・角での出会い頭） */
function streetCornerSentences(r: RunResult, views: MetricView[], imp?: MetricView, wor?: MetricView): string[] {
  const out: string[] = [];
  const st = r.summary.street;
  const cv = cornerViews(st?.ends).find((x) => x.ahead);
  if (st && cv && cv.mob && cv.stopAfter != null) {
    const sight = cv.capped ? `${num(cv.sightM, 0)}m以上` : `${m1(cv.sightM)}m`;
    const who = `歩道を走る${MOB_LABEL[cv.mob as Mob]}`;
    if (cv.dangerAfter) out.push(`この通りの先の角は、${BLOCKER_LABEL[cv.blockedBy ?? "building"]}で見通しが${sight}しかありません。改正案では、${who}が止まるまでの距離が約${num(cv.stopAfter, 1)}mあるので、人が見えてからでは止まりきれません。`);
    else out.push(`この通りの先の角は、見通しが${sight}あります。改正案では、${who}が止まるまでの距離は約${num(cv.stopAfter, 1)}mなので、人が見えてからでも間に合います。`);
  }
  const v = views.find((x) => x.key === "corner_conflict");
  if (v && v !== imp && v !== wor) {
    if (v.move === "same") { if (cv) out.push("角での出会い頭の数には、はっきりした差が出ませんでした。"); }
    else out.push(`${nameOf(v)}は、${predicate(v)}。`);
  }
  return out;
}

/**
 * デモ 3（デモ 1 と同じ通りに指定し、交差点の手前の速さを定めた案）で、角での出会い頭が増えるときの読み方と限界（監査 final-tech 2・5）。
 * 反応時間を変えたときの値は感度分析（data/calibration/sensitivity.json）の同じ通りの行から出す。デモ 1 との対の比較は監査の計算（20 回）による。
 */
export function pinnedCornerLimits(r: RunResult, views: MetricView[]): { reason: string | null; reaction: string | null } {
  const none = { reason: null, reaction: null };
  const st = r.summary.street;
  const ap = r.amended.spec.mobilities.bicycle.zones.sidewalk.cornerApproach?.value as ApproachValue | null | undefined;
  const v = views.find((x) => x.key === "corner_conflict");
  if (!st?.pinned || !ap?.required || !v || v.dir !== "worse") return none;
  // デモ 3 − デモ 1 は ＋6.3±10.0（20 回）で、言えるのは「差ははっきりしない」まで。「ためではありません」と言い切らない（監査 final-recheck 推-2）
  const reason = "角での出会い頭が現行法より多い主な理由は、歩道を開いたことで、歩道から角に来る自転車が増えたことです。交差点の手前を遅くしたことによる差は、はっきりしません（手前の定めがないデモ1と同じ乱数で比べた結果です）。";
  const rows = (sensitivity.rows as { sample: number; cond: { reactionS?: number }; street?: { linkId?: string; side?: string; corner_conflict?: StreetMetric } | null }[])
    .filter((x) => x.sample === 3 && x.cond.reactionS != null && x.cond.reactionS < 2 && x.street?.linkId === st.linkId && x.street?.side === st.side && x.street.corner_conflict)
    .sort((a, b) => a.cond.reactionS! - b.cond.reactionS!);
  const idx = rows.map((x) => { const m = x.street!.corner_conflict!; return m.before >= NEAR_ZERO ? Math.round((m.after / m.before) * 100) : null; });
  const reaction = rows.length && idx.every((x) => x != null && x <= 100) && rows.every((x) => !x.street!.corner_conflict!.significant)
    ? `反応時間を${rows.map((x) => num(x.cond.reactionS!, 1)).join("・")}秒にすると、この角でも止まれるようになり、出会い頭は増えなくなります（現行法を100として${idx.join("・")}。はっきりした差なし）。`
    : null;
  return { reason, reaction };
}

export function topUpNames(r: RunResult): string[] {
  const names: string[] = [];
  for (const t of r.summary.city.topStreets) if (t.riskAfter - t.riskBefore > RISK_EPS && t.name && !names.includes(t.name)) names.push(t.name);
  return names.slice(0, 3);
}
/** 一覧の通りの簡易危険度の向き */
export const riskMove = (t: { riskBefore: number; riskAfter: number }): "up" | "down" | "same" =>
  t.riskAfter - t.riskBefore > RISK_EPS ? "up" : t.riskBefore - t.riskAfter > RISK_EPS ? "down" : "same";

function metricCard(r: RunResult, pick: MetricView | undefined, fallback: MetricKey): Card {
  const key = pick?.key ?? fallback;
  const def = METRICS[key];
  // 名前のない道路は表に何行もあるので、どの道路か分かるよう「シミュレーションした通り（名前のない道路）」と言う（監査 final-recheck 任-5）
  const sname = streetSubject(r);
  if (!pick) return { label: def.table, value: "—", dir: "same", delta: "通りのシミュレーションはしていません", notes: ["影響の大きい通りがないためです。"] };
  if (pick.move === "same") {
    return { label: def.table, value: "はっきりした差なし", dir: "same", delta: "", notes: ["差が試行ごとのばらつきの範囲に収まっています。", `${sname}での値です。`] };
  }
  const arrow = pick.move === "down" ? "▼" : "▲";
  const word = pick.dir === "better" ? "改善" : pick.dir === "worse" ? "悪化" : "";
  const moveWord = isRatio(pick) ? (pick.move === "down" ? "下がる" : "上がる") : pick.move === "down" ? "減る" : "増える";
  const rp = ratioPair(pick.m.before, pick.m.after);
  let value: string, notes: string[];
  if (def.kind === "ratio") { value = `${rp[0]}%→${rp[1]}%`; notes = []; }
  else if (pick.idx == null) { value = "ほぼ0から増加"; notes = ["現行法ではほぼ起きていません。"]; }
  else { const t = timesText(pick.idx); value = `100→${idxText(pick.idx)}`; notes = [`現行法を100としたときの値${t ? `（${t}）` : ""}です。`]; }
  if (pick.neutralNote) notes.push(pick.neutralNote);
  notes.push(`${sname}での値です。`);
  return { label: def.table, value, dir: pick.dir, delta: `${arrow} ${moveWord}${word ? `（${word}）` : ""}`, notes };
}

function buildCards(r: RunResult, improved: MetricView[], worsened: MetricView[], views: MetricView[]): Card[] {
  const c = r.summary.city;
  const cards: Card[] = [];
  // 1: 歩道を通れる道路
  const sk = (Object.entries(c.sidewalkKm) as [Mob, { before: number; after: number }][])
    .filter(([, v]) => Math.abs(v.after - v.before) >= 0.1).sort((a, b) => Math.abs(b[1].after - b[1].before) - Math.abs(a[1].after - a[1].before))[0];
  if (sk) {
    const [m, v] = sk, d = v.after - v.before;
    // 通れる道が延びるのは便利さの改善（目標から探す画面と同じく、緑と「（改善）」にそろえる。監査 opus2 推-2）。
    // 標識の数え方の注記は「仮定と限界」と重なるので、カードには出さない（削る4）
    const notes = [`${num(v.before, 1)}kmから${num(v.after, 1)}kmになります。`];
    cards.push({ label: `歩道を通れる道路（${MOB_LABEL[m]}）`, value: `${d < 0 ? "−" : "＋"}${num(Math.abs(d), 1)}km`, dir: d < 0 ? "worse" : "better",
      delta: d < 0 ? "▼ 短くなる（悪化）" : "▲ 長くなる（改善）", notes });
  } else {
    cards.push({ label: "通行ルールが変わる区間", value: `${num(c.changedLinks)}区間`, dir: "neutral", delta: c.changedLinks ? `合計${num(c.changedLengthKm, 1)}km` : "変わる区間はありません", notes: [] });
  }
  // 2・3: 通りのシミュレーション（同じ指標を 2 枚に出さない）
  const third = worsened[0];
  const thirdKey: MetricKey = third?.key ?? "micro_car_close_pass_same";
  const second = improved[0];
  const secondKey: MetricKey = second?.key ?? (thirdKey !== "ped_conflict_severe" ? "ped_conflict_severe" : "ped_conflict_near_miss");
  const find = (k: MetricKey) => views.find((x) => x.key === k);
  cards.push(metricCard(r, second ?? find(secondKey), secondKey));
  cards.push(metricCard(r, third ?? (thirdKey !== secondKey ? find(thirdKey) : undefined), thirdKey));
  // 4: 簡易危険度が上がる区間
  const ups = topUpNames(r);
  // 上がる区間がなく下がる区間があるのは改善（灰色に埋もれさせない。監査 opus2 推-2）
  cards.push({ label: "簡易危険度が上がる区間", value: `${num(c.riskUp)}区間`, dir: c.riskUp ? "worse" : c.riskDown ? "better" : "same",
    delta: c.riskUp ? "▲ 上がる（悪化）" : c.riskDown ? `▼ ${num(c.riskDown)}区間で下がる（改善）` : "上がる区間はありません",
    notes: [ups.length ? `最も上がるのは${ups[0]}です。` : "", c.riskDown && c.riskUp ? `下がるのは${num(c.riskDown)}区間です。` : c.riskUp || c.riskDown ? "" : "下がる区間もありません。"].filter(Boolean) });
  // 5: 出会い頭の危険な角（PLATEAU の建物で見通しを計算した角）
  const cs = c.corners;
  if (cs) {
    const d = cs.dangerAfter - cs.dangerBefore;
    const m = mainMobOf(cs.byMobility);
    cards.push({
      label: "止まりきれない角", value: `${num(cs.dangerAfter)}か所`, dir: d > 0 ? "worse" : d < 0 ? "better" : "same",
      // 新たに生じる角と解消する角が両方あるときは、差し引きの数だと見出しでも分かるように「合計」を付ける（スライドの「合計は5か所減」とそろえる。監査 final-recheck 任-1）
      delta: (() => { const sum = cs.newlyDanger > 0 && cs.resolved > 0 ? "合計" : ""; return d > 0 ? `▲ ${sum}${num(d)}か所増える（悪化）` : d < 0 ? `▼ ${sum}${num(-d)}か所減る（改善）` : "変わりません"; })(),
      notes: [
        (() => { const ob = othersBefore(cs.byMobility, m); return `現行法では${num(cs.dangerBefore)}か所です${ob.length && m && cs.byMobility[m]!.before === 0 ? `（すべて${ob.join("・")}の角）` : ""}。`; })(),
        // 新たに生じる角と解消する角が両方あるときは、差し引きの数だと書く（監査 final-app 推-1）
        ...(cs.newlyDanger > 0 && cs.resolved > 0 ? [`新たに止まりきれなくなる${num(cs.newlyDanger)}か所と、解消する${num(cs.resolved)}か所の差し引きです。`] : []),
        ...(mixedMobText(cs) ? [`${mixedMobText(cs)}。`]
          : m && Object.keys(cs.byMobility).length > 1 ? [`うち${MOB_LABEL[m]}は${num(cs.byMobility[m]!.before)}か所から${num(cs.byMobility[m]!.after)}か所になります。`] : []),
        `建物などで見通しが悪く、歩道を走る自転車などが人に気づいてから止まりきれない角です（歩道に面した${num(cs.assessed)}か所の角のうち）。`,
        ...slopeSentences(r)],
    });
  }
  return cards;
}

/** 「▼ 91区間で下がる（改善）」を、括弧の前と括弧に分ける（括弧の中で行が割れないよう、画面で括弧を 1 つの塊にする。監査 opus3 推-C） */
export function splitParen(t: string): { text: string; paren: boolean }[] {
  return t.split(/(（[^（）]*）)/).filter(Boolean).map((x) => ({ text: x, paren: /^（[^（）]*）$/.test(x) }));
}

/** サーバの検査の文（validate.ts・interpret.ts）を画面の文に（D2 (4) 検査の文）。直せないもの（英語・内部の語を含むもの）は null */
export function issueText(m: string): string | null {
  const rules: [RegExp, (x: RegExpMatchArray) => string][] = [
    [/LLM は baseline を使えない/, () => "AIが「基準線」の根拠を使っています。この根拠はAIには使えません。"],
    [/source が (\S+) なのに根拠の引用がない/, (x) => `根拠が「${x[1] === "law" ? "条文" : "解釈"}」なのに、引用がありません。`],
    [/choiceId (\S+) が interpretationChoices にない/, (x) => `解釈が分かれる点の番号「${x[1]}」が見つかりません。`],
    [/引用は条文にあるが、条の位置（(.+?)）が違う/, (x) => `引用した文は${pathJa(x[1])}ではなく別の条にあります。`],
    [/引用が入力の条文に見つからない: ?「(.+)」/, (x) => `引用した文が条文に見つかりません：「${x[1]}」`],
    [/値 (\S+) が引用の中の数（(.*?)）と一致しない/, (x) => `値「${x[1]}」が引用の中の数（${x[2]}）と合いません。`],
    [/交差点の手前の(距離|速さ) (\S+) が引用の中の数（(.*?)）と一致しない/, (x) => `交差点の手前の${x[1]}「${x[2]}」が引用の中の数（${x[3]}）と合いません。`],
    [/conditional なのに条件がない/, () => "条件つきの通行なのに、条件が書かれていません。"],
  ];
  for (const [re, f] of rules) { const x = m.match(re); if (x) return f(x); }
  // 内部の語・英語・JSON の場所を含む文は出さない
  if (/[A-Za-z_]{2,}|\/mobilities|束|基準線|キャッシュ/.test(m)) return null;
  return m;
}
