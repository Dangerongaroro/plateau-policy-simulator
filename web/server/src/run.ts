// 「シミュレーション実行」の 1 本の流れ（2026-11-08 作り直し）。
// 改正前の条文と改正後の条文を受け取り、
//   1. 改正前の条文を解釈（キャッシュ・見本ならすぐ）
//   2. 改正の差分だけを解釈（変わる値だけ）
//   3. 区内のすべての道路に、改正前と改正後の規則を当てる
//   4. 影響の大きい通りを選び、改正前と改正後を同じ乱数でシミュレーション
//   5. まとめに差し込む数値をそろえる
// まとめの文章は画面が定型文で作る（LLM には書かせない）。比較の基準は、改正前の条文を同じ方法で読んだ規則（監査 S-2）。
import { pairedDiff, type BehaviorAssumptions, type Demand, type MetricKey, type RoadSection, type RuleSpec, type ScenarioResult } from "@pls/schema";
import { robotFlowPerHour } from "@pls/city";
import type { CityModel } from "./city.ts";
import { citySection, screenCity } from "./city.ts";
import type { AmendOutcome, InterpretOutcome, Interpreter } from "./interpret.ts";
import type { LlmProvider } from "./llm/provider.ts";
import type { ArticleInput } from "./validate.ts";
import { numbersIn, walkParams } from "./validate.ts";

export type Stage = "base" | "amend" | "city" | "street" | "summary";
export const STAGE_LABELS: Record<Stage, string> = {
  base: "改正前の条文を読み取っています",
  amend: "改正した条文を読み取っています",
  city: "千代田区のすべての道路に当てはめています",
  street: "影響の大きい通りでシミュレーションしています",
  summary: "結果をまとめています",
};

export interface RunSummary {
  /** 改正で変わった規則（主体・区画・前→後・根拠の文言） */
  ruleChanges: { path: string; label: string; before: unknown; after: unknown; quote: string | null; articlePath: string | null }[];
  city: {
    screened: number;
    changedLinks: number;
    changedLengthKm: number;
    riskUp: number;
    riskDown: number;
    /** 主体ごとの、歩道を通れる道路の延長 [km]（改正前・後） */
    sidewalkKm: Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>;
    topStreets: { linkId: string; name: string | null; riskBefore: number; riskAfter: number; pedPerHour: number; widthM: number }[];
  };
  street: null | {
    linkId: string; name: string | null; side: "left" | "right"; section: RoadSection; pedPerHour: number; demand: Demand;
    metrics: Partial<Record<MetricKey, { before: number; after: number; diff: number; ci95: number; significant: boolean }>>;
  };
  assumptions: string[];
  warnings: string[];
  /** 結果の読み方に関わるデータの限界（該当するときだけ） */
  notes: string[];
}

/** 改正の中身に応じて、結果の読み方に関わるデータの限界を添える */
function dataNotes(changes: RunSummary["ruleChanges"]): string[] {
  const notes: string[] = [];
  const text = JSON.stringify(changes);
  if (/bicycle_sidewalk_ok|通れる条件|bicycle/.test(text))
    notes.push("「自転車通行可」の標識は、地図データ（OpenStreetMap）で確認できた一部の区間にしか反映していません。そのため、改正前に自転車が歩道を通れる道路の長さは、実際より短く表示されます。");
  if (/requirements|絞り込み/.test(text))
    notes.push("「〜に限る」という絞り込みは、その場所を通れるすべての場合にかかるものとして計算しています。");
  return notes;
}

export interface RunResult {
  base: Pick<InterpretOutcome, "ok" | "cached" | "issues"> & { spec: RuleSpec };
  amended: Pick<AmendOutcome, "ok" | "cached" | "issues" | "changedPaths" | "autoReverted"> & { spec: RuleSpec };
  /** 地図の色分け用に軽くした区内の結果（区間ごとに 1 行） */
  city: null | { links: { id: string; r: number; b: number; changed: boolean; bike: boolean; ped: number; w: number }[]; representatives: ReturnType<typeof screenCity>["representatives"] };
  summary: RunSummary;
  timings: Partial<Record<Stage, number>>;
}

const LABEL: Record<string, string> = {
  pedestrian: "歩行者", bicycle: "自転車", escooter: "電動キックボード（車道）", escooter_sidewalk: "電動キックボード（歩道）",
  delivery_robot: "配送ロボット", car: "自動車", av_l4: "自動運転車",
  sidewalk: "歩道", sidewalk_bike: "歩道の自転車通行部分", bike_lane: "自転車専用通行帯", roadway: "車道",
  access: "通行", speedLimitKmh: "上限速度", pedestrianDuty: "歩行者への配慮", position: "通る位置",
  status: "制度上の扱い", vehicleMaxSpeedKmh: "車体の最高速度", minAge: "年齢", helmet: "ヘルメット",
  minLateralClearanceM: "側方の間隔", slowWhenClose: "近いときの減速",
};
export function pathLabel(path: string): string {
  return path.split("/").filter(Boolean).filter((k) => !["mobilities", "zones", "carPassing"].includes(k)).map((k) => LABEL[k] ?? k).join("・");
}

const getAt = (o: any, path: string) => path.split("/").filter(Boolean).reduce((x, k) => x?.[k], o);

export async function runAmendment(args: {
  provider: LlmProvider; interpreter: Interpreter; city: CityModel;
  baseArticles: ArticleInput[]; newArticles: ArticleInput[];
  behavior: BehaviorAssumptions; baseDemand: Demand;
  simulate: (spec: RuleSpec, section: RoadSection, demand: Demand) => Promise<ScenarioResult>;
  onStage: (s: Stage, detail?: string) => void;
  /** 見本など、読み取り結果が決まっているとき（LLM を呼ばない） */
  fixed?: { base: RuleSpec; amended: RuleSpec; changedPaths: string[] };
}): Promise<RunResult> {
  const t = (s: Stage, f: () => Promise<any> | any) => { const t0 = Date.now(); args.onStage(s); return Promise.resolve(f()).then((r) => { timings[s] = (Date.now() - t0) / 1000; return r; }); };
  const timings: RunResult["timings"] = {};
  let base: RunResult["base"], amended: RunResult["amended"];
  if (args.fixed) {
    base = { ok: true, cached: true, issues: [], spec: args.fixed.base };
    amended = { ok: true, cached: true, issues: [], changedPaths: args.fixed.changedPaths, autoReverted: [], spec: args.fixed.amended };
  } else {
    // 改正前が現行法の条文のままなら、人が確認した基準線を比べる基準にする（AI で読み直さない。監査 v4 重大 1）
    const gold = args.interpreter.baselineSpec;
    const same = gold && args.interpreter.baselineArticles && JSON.stringify(args.baseArticles) === JSON.stringify(args.interpreter.baselineArticles);
    if (same) {
      base = { ok: true, cached: true, issues: [], spec: gold! };
    } else {
      const b: InterpretOutcome = await t("base", () => args.interpreter.interpret(args.provider, args.baseArticles, "current"));
      if (!b.ok) throw new Error("改正前の条文をうまく読み取れませんでした。条文の内容を確かめて、もう一度実行してください。");
      base = { ok: b.ok, cached: b.cached, issues: b.issues, spec: b.doc.spec };
    }
    const a: AmendOutcome = await t("amend", () => args.interpreter.interpretAmendment(args.provider, args.baseArticles, args.newArticles));
    if (!a.ok) throw new Error("改正した条文をうまく読み取れませんでした。文言が条文の書き方になっているか確かめて、もう一度実行してください。");
    amended = { ok: a.ok, cached: a.cached, issues: a.issues, changedPaths: a.changedPaths, autoReverted: a.autoReverted, spec: a.doc.spec };
  }

  // 規則の変化（まとめの「何が変わるか」）
  const ruleChanges: RunSummary["ruleChanges"] = [];
  const baseTexts = new Map(args.baseArticles.map((a) => [`${a.docId}|${a.articlePath}`, a.text]));
  const changedArticleTexts = args.newArticles.filter((a) => baseTexts.get(`${a.docId}|${a.articlePath}`) !== a.text).map((a) => a.text.replace(/\s+/g, ""));
  for (const { path, p } of walkParams(amended.spec)) {
    const before = getAt(base.spec, path);
    if (!before || JSON.stringify(before.value) === JSON.stringify(p.value)) continue;
    // 根拠の引用は、改正で変わった条文のものを優先する
    const inChanged = p.evidence.filter((e) => changedArticleTexts.some((t) => t.includes(e.quote.replace(/\s+/g, ""))));
    // 数値の変化なら、その数を含む引用を優先する
    const withNum = typeof p.value === "number" ? inChanged.find((e) => numbersIn(e.quote).includes(p.value as number)) : undefined;
    const ev = withNum ?? inChanged[0] ?? p.evidence[0];
    let beforeValue: unknown = before.value;
    // 上限速度に数値の定めがなくても「徐行」の義務がある場合は、それを改正前の値として示す
    if (path.endsWith("/speedLimitKmh") && before.value === null) {
      const duty = getAt(base.spec, path.replace(/speedLimitKmh$/, "pedestrianDuty"))?.value;
      if (duty === "slow") beforeValue = "徐行";
    }
    ruleChanges.push({ path, label: pathLabel(path), before: beforeValue, after: p.value, quote: ev?.quote ?? null, articlePath: ev?.articlePath ?? null });
  }
  for (const [m, rule] of Object.entries(amended.spec.mobilities)) for (const [z, zr] of Object.entries(rule.zones)) {
    const b = (base.spec.mobilities as any)[m].zones[z].conditions;
    const ev = zr.access.evidence[0];
    if (JSON.stringify(b) !== JSON.stringify(zr.conditions) && !ruleChanges.some((r) => r.path === `/mobilities/${m}/zones/${z}/access`))
      ruleChanges.push({ path: `/mobilities/${m}/zones/${z}/conditions`, label: `${LABEL[m]}・${LABEL[z]}・通れる条件`, before: b, after: zr.conditions, quote: ev?.quote ?? null, articlePath: ev?.articlePath ?? null });
    const br = (base.spec.mobilities as any)[m].zones[z].requirements ?? [];
    if (JSON.stringify(br) !== JSON.stringify(zr.requirements ?? []))
      ruleChanges.push({ path: `/mobilities/${m}/zones/${z}/requirements`, label: `${LABEL[m]}・${LABEL[z]}・通れる場合の絞り込み`, before: br, after: zr.requirements ?? [], quote: ev?.quote ?? null, articlePath: ev?.articlePath ?? null });
  }

  // 区内のすべての道路
  let cityRes: ReturnType<typeof screenCity> | null = null;
  const summaryCity: RunSummary["city"] = {
    screened: 0, changedLinks: 0, changedLengthKm: 0, riskUp: 0, riskDown: 0,
    sidewalkKm: { bicycle: { before: 0, after: 0 }, escooter_sidewalk: { before: 0, after: 0 }, delivery_robot: { before: 0, after: 0 } }, topStreets: [],
  };
  if (args.city.ready) {
    const cr: ReturnType<typeof screenCity> = await t("city", () => screenCity(args.city, amended.spec, base.spec, args.behavior));
    cityRes = cr;
    const before = screenCity(args.city, base.spec, base.spec, args.behavior); // 基準の当てはめはキャッシュ済み
    const lenOf = new Map(args.city.links.map((l) => [l.id, l.lengthM]));
    const km = (rows: typeof cr.links, key: "bicycleSidewalk" | "escooterSidewalk" | "robotSidewalk") =>
      +(rows.filter((r) => r[key]).reduce((s, r) => s + (lenOf.get(r.linkId) ?? 0), 0) / 1000).toFixed(1);
    Object.assign(summaryCity, {
      screened: cr.summary.screened, changedLinks: cr.summary.changedLinks, changedLengthKm: cr.summary.changedLengthKm,
      riskUp: cr.summary.riskUp, riskDown: cr.summary.riskDown,
      sidewalkKm: {
        bicycle: { before: km(before.links, "bicycleSidewalk"), after: km(cr.links, "bicycleSidewalk") },
        escooter_sidewalk: { before: km(before.links, "escooterSidewalk"), after: km(cr.links, "escooterSidewalk") },
        delivery_robot: { before: km(before.links, "robotSidewalk"), after: km(cr.links, "robotSidewalk") },
      },
      // 差の大きい順。同じなら歩行者の多い順、それも同じなら区間の名前の順（毎回同じ通りを選ぶ）
      topStreets: [...cr.links].sort((a, b) => (Math.abs(b.riskIndex - b.baseRiskIndex) - Math.abs(a.riskIndex - a.baseRiskIndex)) || (b.pedPerHour - a.pedPerHour) || a.linkId.localeCompare(b.linkId))
        // 簡易危険度の差が小さくても、通行のルールが変わる区間は候補にする（速さの上限などで差が打ち消し合う場合も通りで確かめる）
        .filter((r) => Math.abs(r.riskIndex - r.baseRiskIndex) > 0.02 || r.accessChanged).slice(0, 5).map((r) => ({
          linkId: r.linkId, name: args.city.links.find((l) => l.id === r.linkId)?.name ?? null,
          riskBefore: +r.baseRiskIndex.toFixed(2), riskAfter: +r.riskIndex.toFixed(2), pedPerHour: r.pedPerHour, widthM: +r.riskSideWidthM.toFixed(1),
        })),
    });
  }

  // 影響の大きい通り 1 本を、改正前と改正後で同じ乱数でシミュレーション
  let street: RunSummary["street"] = null;
  const top = summaryCity.topStreets[0];
  if (top) {
    await t("street", async () => {
      const link = args.city.links.find((l) => l.id === top.linkId)!;
      const d = args.city.demand.get(link.id);
      // 歩行者の多い側を選ぶ
      const side: "left" | "right" = (d?.pedRight ?? 0) > (d?.pedLeft ?? 0) && link.sides.some((s) => s.side === "right") ? "right" : "left";
      const section = citySection(args.city, link.id, side) ?? citySection(args.city, link.id, side === "left" ? "right" : "left");
      if (!section) return;
      const ped = ((side === "right" ? d?.pedRight : d?.pedLeft) ?? 0) * args.city.assumptions.pedScale;
      const flows = structuredClone(args.baseDemand.flows);
      const k = ped / (args.baseDemand.flows.pedestrian?.flowPerHour ?? 2800);
      for (const m of ["pedestrian", "bicycle", "escooter"] as const) flows[m] = { ...flows[m]!, flowPerHour: (flows[m]?.flowPerHour ?? 0) * k };
      flows.delivery_robot = { flowPerHour: robotFlowPerHour(d, link, args.city.assumptions), forwardShare: 1 };
      const demand = { flows };
      const [rb, ra] = await Promise.all([args.simulate(base.spec, section, demand), args.simulate(amended.spec, section, demand)]);
      const keys: MetricKey[] = ["ped_conflict_near_miss", "ped_conflict_severe", "micro_car_near_miss", "micro_car_close_pass_same", "violation_share", "ped_speed_ratio", "served_demand_ratio"];
      const metrics: NonNullable<RunSummary["street"]>["metrics"] = {};
      for (const key of keys) {
        const pd = pairedDiff(rb, ra, key);
        metrics[key] = { before: rb.metrics[key].mean, after: ra.metrics[key].mean, diff: pd?.mean ?? ra.metrics[key].mean - rb.metrics[key].mean, ci95: pd?.ci95 ?? 0, significant: !!pd?.significant };
      }
      street = { linkId: link.id, name: link.name ?? null, side, section, pedPerHour: Math.round(ped), demand, metrics };
    });
  }

  args.onStage("summary");
  const summary: RunSummary = {
    ruleChanges, city: summaryCity, street,
    assumptions: [
      "人の行動（規則を守る人の割合、通る場所の選び方）は仮の値で、改正の前後で同じにしています。",
      "交通量は建物の用途と床面積から推計した値で、実測による補正はしていません。数値は比べるための目安です。",
      "交差点、逆走、時間帯による違いは扱っていません。",
    ],
    warnings: [...base.issues, ...amended.issues].filter((i) => i.level === "warning").map((i) => i.message).slice(0, 5),
    notes: dataNotes(ruleChanges),
  };
  const cityOut: RunResult["city"] = cityRes ? {
    links: cityRes.links.map((x) => ({ id: x.linkId, r: +x.riskIndex.toFixed(3), b: +x.baseRiskIndex.toFixed(3), changed: x.changed.length > 0, bike: x.bicycleSidewalk, ped: x.pedPerHour, w: +x.minEffectiveSidewalkM.toFixed(1) })),
    representatives: cityRes.representatives,
  } : null;
  return { base, amended, city: cityOut, summary, timings };
}
