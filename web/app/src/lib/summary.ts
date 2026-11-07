// まとめの定型文（D2 §3）に RunResult の数値を差し込む。LLM は使わない。
// 順番は A2 §2-3 のとおり: 結論 → 通行ルールの変化 → 千代田区の道路 → 影響の大きい通り。
import type { MetricKey, RuleSpec } from "@pls/schema";
import { MOB_LABEL, MOBS, METRICS, SIGN_LABEL, ZONE_LABEL, num, pctAbs, pctSigned, type Mob, type ZoneKey } from "../copy.ts";
import type { RunResult, StreetMetric } from "../types.ts";

type Cond = { type: string; [k: string]: unknown };

export function condText(c: Cond): string {
  switch (c.type) {
    case "min_width": return `${ZONE_LABEL[(c.zone as ZoneKey) ?? "sidewalk"] ?? "歩道"}の幅が${num(Number(c.minWidthM), 1)}m以上のところ`;
    case "signage": return `標識「${SIGN_LABEL[String(c.sign)] ?? String(c.sign)}」があるところ`;
    case "rider_age": {
      const mn = c.minAge as number | null, mx = c.maxAge as number | null;
      if (mn != null && mx != null) return `${mn}歳から${mx}歳までの人`;
      if (mn != null) return `${mn}歳以上の人`;
      if (mx != null) return `${mx}歳以下の人`;
      return "条文に定める年齢の人";
    }
    case "vehicle_mode": return c.mode === "sidewalk_6kmh" ? "時速6km以下のモードで走るとき" : "通常のモードで走るとき";
    default: return "条文に定める場合";
  }
}
export function condsText(cs: Cond[] | undefined): string {
  const t = [...new Set((cs ?? []).map(condText))];
  return t.length ? t.join("、または") : "条文に定める場合";
}

const DUTY: Record<string, string> = { none: "定めなし", no_obstruct: "歩行者を妨げない", slow: "徐行", stop_when_obstructing: "妨げるときは一時停止" };
const POSITION: Record<string, string> = { any: "指定なし", roadway_side: "車道寄り", left_edge: "左側端" };
const STATUS: Record<string, string> = { permitted: "そのまま通行可", prohibited: "禁止", notification_required: "届出が必要", permit_required: "許可が必要" };
const HELMET: Record<string, string> = { required: "義務", effort: "努力義務", none: "定めなし" };
const FIELD: Record<string, string> = {
  access: "通行", conditions: "通れる条件", speedLimitKmh: "上限の速さ", pedestrianDuty: "歩行者への配慮", position: "通る位置",
  status: "制度上の扱い", vehicleMaxSpeedKmh: "車体の最高速度", minAge: "年齢", helmet: "ヘルメット",
  minLateralClearanceM: "車が追い越すときの間隔", slowWhenClose: "間隔がないときの減速",
};

export interface RuleDiff {
  mob: Mob | null; zone: ZoneKey | null; field: string;
  kind: "access" | "condition" | "speed" | "other";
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
  if (v == null) return field === "minAge" ? "制限なし" : "定めなし";
  switch (field) {
    case "access": return v === "allowed" ? "通行可" : v === "prohibited" ? "禁止" : `条件つき（${condsText(conds)}）`;
    case "conditions": return Array.isArray(v) && v.length ? condsText(v as Cond[]) : "条件なし";
    case "speedLimitKmh": case "vehicleMaxSpeedKmh": return `時速${num(Number(v), 0)}km`;
    case "pedestrianDuty": return DUTY[String(v)] ?? String(v);
    case "position": return POSITION[String(v)] ?? String(v);
    case "status": return STATUS[String(v)] ?? String(v);
    case "helmet": return HELMET[String(v)] ?? String(v);
    case "minAge": return `${v}歳以上`;
    case "minLateralClearanceM": return `${num(Number(v), 1)}m`;
    case "slowWhenClose": { const o = v as { required: boolean; speedKmh: number | null }; return o.required ? (o.speedKmh ? `時速${o.speedKmh}kmまで減速` : "減速する") : "定めなし"; }
    default: return typeof v === "object" ? JSON.stringify(v) : String(v);
  }
}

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
    const kind: RuleDiff["kind"] = field === "access" ? "access" : field === "conditions" ? "condition" : field === "speedLimitKmh" ? "speed" : "other";
    const before = valueText(field, c.before, bc), after = valueText(field, c.after, ac);
    if (before === after) continue;
    const who = mob ? MOB_LABEL[mob] : "車";
    const where = zone ? ZONE_LABEL[zone] : "";
    let s: string;
    let change = `${before}から${after}に`;
    if (kind === "access" && zone) {
      const b = c.before, a = c.after;
      if (a === "allowed" && b === "prohibited") s = `${who}が${where}を通れるようになります。`;
      else if (a === "conditional" && b === "prohibited") s = `${who}が、${condsText(ac)}に限り${where}を通れるようになります。`;
      else if (a === "prohibited") s = `${who}は${where}を通れなくなります。`;
      else if (a === "conditional" && b === "allowed") s = `${who}が${where}を通れるのは、${condsText(ac)}に限られます。`;
      else if (a === "allowed" && b === "conditional") s = `${who}は、条件なしで${where}を通れるようになります。`;
      else s = `${who}が${where}を通れる条件が、${condsText(bc)}から${condsText(ac)}に変わります。`;
    } else if (kind === "condition" && zone) {
      const bt = new Set(((c.before as Cond[]) ?? []).map(condText)), at = new Set(((c.after as Cond[]) ?? []).map(condText));
      const add = [...at].filter((x) => !bt.has(x)), rem = [...bt].filter((x) => !at.has(x));
      change = [add.length ? `加わる条件：${add.join("、")}` : "", rem.length ? `なくなる条件：${rem.join("、")}` : ""].filter(Boolean).join("。");
      if (add.length && !rem.length) s = `${who}が${where}を通れる条件に、「${add.join("」「")}」が加わります。`;
      else if (!add.length && rem.length) s = `${who}が${where}を通れる条件から、「${rem.join("」「")}」がなくなります。`;
      else s = `${who}が${where}を通れる条件に「${add.join("」「")}」が加わり、「${rem.join("」「")}」がなくなります。`;
    } else if (kind === "speed" && zone) {
      if (c.before != null && c.after != null) s = `${who}が${where}を通るときの上限が、時速${c.before}kmから時速${c.after}kmになります。`;
      else if (c.after != null) s = `${who}が${where}を通るときの上限が、時速${c.after}kmになります。`;
      else s = `${who}が${where}を通るときの上限の定めがなくなります。`;
    } else {
      s = `${who}の${FIELD[field] ?? field}が変わります。`;
    }
    let quote = c.quote, articlePath = c.articlePath;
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
  const order = (d: RuleDiff) => (d.kind === "access" ? 0 : d.kind === "condition" ? 1 : d.kind === "speed" ? 2 : 3) * 10 + (d.mob ? MOBS.indexOf(d.mob) : 9);
  return merged.sort((a, b) => order(a) - order(b));
}

export type Dir = "better" | "worse" | "same";
export interface MetricView { key: MetricKey; m: StreetMetric; dir: Dir; pct: number | null; lo: number | null; hi: number | null; }

export function metricViews(r: RunResult): MetricView[] {
  const ms = r.summary.street?.metrics ?? {};
  return (Object.entries(ms) as [MetricKey, StreetMetric][]).map(([key, m]) => {
    const def = METRICS[key];
    const better = def.lowerIsBetter ? m.diff < 0 : m.diff > 0;
    const dir: Dir = !m.significant || m.diff === 0 ? "same" : better ? "better" : "worse";
    const pct = m.before !== 0 ? (m.diff / m.before) * 100 : null;
    const lo = m.before !== 0 ? ((m.diff - m.ci95) / m.before) * 100 : null;
    const hi = m.before !== 0 ? ((m.diff + m.ci95) / m.before) * 100 : null;
    return { key, m, dir, pct, lo, hi };
  });
}
/** 比べる大きさ（割合の指標は % の差、件数は変化率） */
const size = (v: MetricView) => (METRICS[v.key].kind === "ratio" ? Math.abs(v.m.diff) * 100 : Math.abs(v.pct ?? (v.m.after ? 100 : 0)));

/** 指標の述語（「{名前}{が/は}{…}」の「…」） */
function predicate(v: MetricView): string {
  const def = METRICS[v.key];
  if (def.kind === "ratio") { const [b, a] = ratioPair(v.m.before, v.m.after); return `${b}%から${a}%に${v.m.diff < 0 ? "下がります" : "上がります"}`; }
  if (v.pct == null) return `0件から${num(v.m.after, 2)}件になります`;
  return `${pctAbs(v.pct)}%${v.m.diff < 0 ? "減ります" : "増えます"}`;
}

/** 割合の組（整数で同じになるときは小数 1 桁） */
export function ratioPair(b: number, a: number): [string, string] {
  const d = num(b * 100) === num(a * 100) ? 1 : 0;
  return [num(b * 100, d), num(a * 100, d)];
}

export const streetName = (r: RunResult) => r.summary.street?.name ?? "影響が最も大きい通り";

export interface Card { label: string; value: string; dir: Dir | "neutral"; delta: string; notes: string[]; }

export interface Built { lead: string; body: string[]; diffs: RuleDiff[]; cards: Card[]; improved: MetricView[]; worsened: MetricView[]; }

export function buildSummary(r: RunResult, planName: string, changedPaths?: string[]): Built {
  const diffs = ruleDiffs(r, changedPaths);
  const views = metricViews(r);
  const improved = views.filter((v) => v.dir === "better").sort((a, b) => size(b) - size(a));
  const worsened = views.filter((v) => v.dir === "worse").sort((a, b) => size(b) - size(a));
  const c = r.summary.city;
  const st = r.summary.street;
  const sname = streetName(r);

  // 結論の行（3.6）
  let lead: string;
  if (!diffs.length) lead = `「${planName}」では、通行ルールが変わらないため、結果も現行法と同じです。`;
  else if (improved.length && !worsened.length) lead = `「${planName}」では、安全と通りやすさの指標が良くなります。`;
  else if (!improved.length && worsened.length) lead = `「${planName}」では、安全と通りやすさの指標が悪くなります。`;
  else if (improved.length && worsened.length) lead = `「${planName}」では、良くなる指標と悪くなる指標の両方があります。`;
  else lead = `「${planName}」では、現行法とはっきりした差は出ませんでした。`;

  const body: string[] = [];
  if (diffs.length) {
    // 1 文目（3.3）
    if (diffs.length >= 3) body.push(`「${planName}」では、通行ルールが${diffs.length}か所変わります。`);
    body.push(...diffs.slice(0, 2).map((d) => d.sentence));
    // 千代田区の道路（3.5）
    if (c.screened > 0) {
      body.push(c.changedLinks === 0
        ? `千代田区で歩道のある${num(c.screened)}区間のうち、通行ルールが変わる区間はありません。`
        : `千代田区で歩道のある${num(c.screened)}区間のうち、通行ルールが変わるのは${num(c.changedLinks)}区間（合計${num(c.changedLengthKm, 1)}km）です。`);
      if (c.riskUp && c.riskDown) body.push(`簡易危険度は${num(c.riskUp)}区間で上がり、${num(c.riskDown)}区間で下がります。`);
      else if (c.riskUp) body.push(`簡易危険度が上がるのは${num(c.riskUp)}区間で、下がる区間はありません。`);
      else if (c.riskDown) body.push(`簡易危険度が下がるのは${num(c.riskDown)}区間で、上がる区間はありません。`);
      else body.push("簡易危険度が大きく変わる区間はありません。");
      const ups = topUpNames(r);
      if (ups.length) body.push(`最も上がるのは${ups.join("、")}です。`);
      const sk = (Object.entries(c.sidewalkKm) as [Mob, { before: number; after: number }][]).filter(([, v]) => Math.abs(v.after - v.before) >= 0.1).slice(0, 2);
      for (const [m, v] of sk) body.push(`${MOB_LABEL[m]}が歩道を通れる道路は、${num(v.before, 1)}kmから${num(v.after, 1)}kmになります。`);
    }
    // 通りのシミュレーション（3.4 を通りの名前で言う形に）
    if (st) {
      const pre = `${sname}では、現行法と比べて、`;
      if (improved.length && !worsened.length) body.push(`${pre}${METRICS[improved[0].key].sentence}が${predicate(improved[0])}。悪くなる指標はありません。`);
      else if (!improved.length && worsened.length) body.push(`${pre}${METRICS[worsened[0].key].sentence}が${predicate(worsened[0])}。良くなる指標はありません。`);
      else if (improved.length && worsened.length) body.push(`${sname}では、${METRICS[improved[0].key].sentence}は${predicate(improved[0])}が、${METRICS[worsened[0].key].sentence}は${predicate(worsened[0])}。`);
      else body.push(`${sname}では、はっきりした差は出ませんでした。`);
    }
  }
  const fixed = body.slice(0, 8);

  return { lead, body: fixed, diffs, cards: buildCards(r, improved, worsened), improved, worsened };
}

export function topUpNames(r: RunResult): string[] {
  const names: string[] = [];
  for (const t of r.summary.city.topStreets) if (t.riskAfter > t.riskBefore && t.name && !names.includes(t.name)) names.push(t.name);
  return names.slice(0, 3);
}

function metricCard(r: RunResult, v: MetricView | undefined, fallback: MetricKey, views: MetricView[]): Card {
  const pick = v ?? views.find((x) => x.key === fallback);
  const key = pick?.key ?? fallback;
  const def = METRICS[key];
  const sname = streetName(r);
  if (!pick) return { label: def.table, value: "—", dir: "same", delta: "通りのシミュレーションはしていません", notes: ["影響の大きい通りがないためです。"] };
  if (pick.dir === "same") {
    return { label: def.table, value: "はっきりした差なし", dir: "same", delta: "はっきりした差なし", notes: [ciNote(pick), sname].filter(Boolean) as string[] };
  }
  const arrow = pick.m.diff < 0 ? "▼" : "▲";
  const word = pick.dir === "better" ? "改善" : "悪化";
  const rp = ratioPair(pick.m.before, pick.m.after);
  const value = def.kind === "ratio" ? `${rp[1]}%` : pick.pct == null ? `${num(pick.m.after, 2)}件` : pctSigned(pick.pct);
  const notes = [def.kind === "ratio" ? `現行法では${rp[0]}%` : ciNote(pick), sname].filter(Boolean) as string[];
  return { label: def.table, value, dir: pick.dir, delta: `${arrow} ${word}`, notes };
}
function ciNote(v: MetricView): string | null {
  if (v.lo == null || v.hi == null || METRICS[v.key].kind !== "count") return null;
  const f = (p: number) => `${p < 0 ? "−" : p > 0 ? "＋" : ""}${pctAbs(p)}%`;
  return `誤差を含めて${f(v.lo)}〜${f(v.hi)}`;
}

function buildCards(r: RunResult, improved: MetricView[], worsened: MetricView[]): Card[] {
  const c = r.summary.city;
  const views = metricViews(r);
  const cards: Card[] = [];
  // 1: 歩道を通れる道路
  const sk = (Object.entries(c.sidewalkKm) as [Mob, { before: number; after: number }][])
    .filter(([, v]) => Math.abs(v.after - v.before) >= 0.1).sort((a, b) => Math.abs(b[1].after - b[1].before) - Math.abs(a[1].after - a[1].before))[0];
  if (sk) {
    const [m, v] = sk, d = v.after - v.before;
    cards.push({ label: `歩道を通れる道路（${MOB_LABEL[m]}）`, value: `${d < 0 ? "−" : "＋"}${num(Math.abs(d), 1)}km`, dir: "neutral",
      delta: d < 0 ? "▼ 短くなります" : "▲ 長くなります", notes: [`${num(v.before, 1)}kmから${num(v.after, 1)}kmに`] });
  } else {
    cards.push({ label: "通行ルールが変わる区間", value: `${num(c.changedLinks)}区間`, dir: "neutral", delta: c.changedLinks ? `合計${num(c.changedLengthKm, 1)}km` : "変わる区間はありません", notes: [] });
  }
  // 2・3: 通りのシミュレーション
  cards.push(metricCard(r, improved[0], "ped_conflict_near_miss", views));
  cards.push(metricCard(r, worsened[0] && worsened[0].key !== improved[0]?.key ? worsened[0] : undefined, "micro_car_close_pass_same", views));
  // 4: 簡易危険度が上がる区間
  const ups = topUpNames(r);
  cards.push({ label: "簡易危険度が上がる区間", value: `${num(c.riskUp)}区間`, dir: c.riskUp ? "worse" : "same",
    delta: c.riskUp ? "▲ 悪化" : "上がる区間はありません",
    notes: [ups.length ? `最も上がるのは${ups[0]}です。` : "", c.riskDown ? `下がるのは${num(c.riskDown)}区間です。` : ""].filter(Boolean) });
  return cards;
}
