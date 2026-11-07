// LLM のモック（?mock=1 のときだけ使う）。画面の確認用で、本番コードからは api.ts 経由でしか読まない。
// 解釈: 現行法の基準線を元に、LLM がしそうな読み違いを数か所入れた RuleSpec を返す。
// 提案: 固定の改正案を返し、シミュレーションだけは本物のサーバ（/api/simulate）で回す。
import { METRIC_LOWER_IS_BETTER, pairedDiff, type Goal, type MetricKey, type Param, type Proposal, type RoadSection, type RuleSpec, type ScenarioResult } from "@pls/schema";
import { applyRoadMeasures } from "@pls/sim";
import { api, runSimulate } from "../api.ts";
import { applyAmendments } from "../lib/amend.ts";
import { getAt, walkParams } from "../lib/spec.ts";
import type { ArticleInput, GoalCheck, InterpretOutcome, ProposeResult, ProposalRound, ProviderId, ProviderInfo } from "../types.ts";

export const mockProviders: ProviderInfo[] = [
  { id: "deepseek-opencode", label: "DeepSeek（OpenCode 無料）", model: "opencode/deepseek-v4.1-flash-free（モック）", isDefault: true, available: false, detail: "モック: 無料枠の上限に達した想定", retryAt: new Date(Date.now() + 3 * 3600_000).toISOString() },
  { id: "claude-cli", label: "Opus 5.5（claude CLI）", model: "claude-opus-5-5（モック）", isDefault: false, available: true, detail: "モック" },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function baseSpec(): Promise<RuleSpec> {
  const b = await api.baseline();
  if (!b.spec) throw new Error("モックの解釈には現行法の基準線が要る");
  return structuredClone(b.spec);
}

function quoteFrom(articles: ArticleInput[], word: string): { docId: string; articlePath: string; quote: string } | null {
  for (const a of articles) {
    const i = a.text.indexOf(word);
    if (i >= 0) return { docId: a.docId, articlePath: a.articlePath, quote: a.text.slice(i, Math.min(a.text.length, i + Math.max(word.length, 18))) };
  }
  return null;
}

export async function mockInterpret(articles: ArticleInput[], provider: ProviderId, onProgress?: (l: string[]) => void): Promise<InterpretOutcome> {
  const log: string[] = [];
  const p = (m: string) => { log.push(`${new Date().toLocaleTimeString("ja-JP")} ${m}`); onProgress?.([...log]); };
  p("（モック）解釈を開始"); await sleep(1200); p("（モック）検査を通過");
  const spec = await baseSpec();
  spec.title = "（モック）LLM による現行法の解釈";
  // 読み違い 1: キックボードの車道の上限速度を、車体の上限 20km/h と取り違える
  const sp = getAt(spec, "/mobilities/escooter/zones/roadway/speedLimitKmh") as Param<unknown>;
  const q20 = quoteFrom(articles, "二十キロメートル");
  sp.value = 20; sp.source = "interpretation"; sp.choiceId = "mock_escooter_speed"; sp.confidence = "low";
  sp.note = "（モック）車体の最高速度を区画の上限と読んだ"; if (q20) sp.evidence = [{ ...q20, supports: "（モック）20km/h と読んだ" }];
  // 読み違い 2: 自転車の歩道を「禁止」と読む
  const acc = getAt(spec, "/mobilities/bicycle/zones/sidewalk/access") as Param<unknown>;
  acc.value = "prohibited"; acc.source = "law"; acc.note = "（モック）第十七条第一項の原則だけを読んだ";
  const q17 = quoteFrom(articles, "車道を通行しなければならない");
  if (q17) acc.evidence = [{ ...q17, supports: "（モック）車両は車道を通る" }];
  spec.interpretationChoices = [
    ...spec.interpretationChoices,
    { id: "mock_escooter_speed", question: "（モック）キックボードの車道での上限は、車体の 20km/h か、原付の法定 30km/h か", chosen: "車体の 20km/h",
      alternatives: [{ label: "原付の法定速度 30km/h を上限とする", changes: [{ path: "/mobilities/escooter/zones/roadway/speedLimitKmh/value", value: 30 }] }] },
  ];
  const stats: Record<string, number> = { params: 0, law: 0, interpretation: 0, unspecified: 0, baseline: 0, quotes: 0, quotesFound: 0 };
  for (const { p: x } of walkParams(spec)) { stats.params++; stats[x.source]++; stats.quotes += x.evidence.length; stats.quotesFound += x.evidence.length; }
  return {
    doc: { spec, meta: { specVersion: 2, promptVersion: "mock", provider, model: "mock", inputHash: "mock", basis: "current", createdAt: new Date().toISOString() } },
    issues: [{ path: "/mobilities/escooter/zones/roadway/speedLimitKmh", level: "warning", message: "（モック）引用は条文にあるが、条の位置が違う" }],
    stats, attempts: 1, cached: false, filledFromBaseline: [],
  };
}

// server/src/propose.ts の checkGoal と同じ規則（比は「悪くなる向き」にそろえる・差は同じシードどうし）
function ratio(base: ScenarioResult, r: ScenarioResult, k: MetricKey) {
  const b = base.metrics[k].mean, v = r.metrics[k].mean;
  const [num, den] = METRIC_LOWER_IS_BETTER[k] ? [v, b] : [b, v];
  return den === 0 ? (num === 0 ? 1 : Infinity) : num / den;
}
function checkGoal(goal: Goal, base: ScenarioResult, r: ScenarioResult): GoalCheck {
  const guards = goal.guards.map((g) => ({ metric: g.metric, base: base.metrics[g.metric].mean, value: r.metrics[g.metric].mean, ratio: ratio(base, r, g.metric), ok: ratio(base, r, g.metric) <= g.maxRatio, diff: pairedDiff(base, r, g.metric) }));
  const tr = ratio(base, r, goal.metric);
  const diff = pairedDiff(base, r, goal.metric);
  return { reached: tr <= goal.targetRatio && guards.every((g) => g.ok), targetSignificant: !!diff?.significant && tr < 1, target: { metric: goal.metric, base: base.metrics[goal.metric].mean, value: r.metrics[goal.metric].mean, ratio: tr, diff }, guards };
}

export async function mockPropose(args: { articles: ArticleInput[]; baseSpec: RuleSpec; section: RoadSection; goal: Goal }, onProgress?: (l: string[]) => void): Promise<ProposeResult> {
  const log: string[] = [];
  const p = (m: string) => { log.push(`${new Date().toLocaleTimeString("ja-JP")} ${m}`); onProgress?.([...log]); };
  const fast = { seeds: 3, durationS: 200, warmUpS: 30 };
  p("（モック）基準のシミュレーション中（本物のサーバで回す）");
  const baseResult = await runSimulate({ spec: args.baseSpec, section: args.section, seedOffset: 1, simConfig: fast });
  p("（モック）第 1 案を起草（固定の案）");
  const target = args.articles.find((a) => a.text.includes("当該歩道の中央から車道寄りの部分")) ?? args.articles[0];
  const oldText = target.text.includes("当該歩道の中央から車道寄りの部分") ? "当該歩道の中央から車道寄りの部分" : target.text.slice(0, 12);
  const amendments = [{ docId: target.docId, articlePath: target.articlePath, oldText, newText: "普通自転車通行指定部分", reason: "（モック）歩道モードの通行を、歩行者と分けた部分に限る" }];
  const roadMeasures = [{ kind: "add_sidewalk_bike_part" as const, widthM: 2.0, takeFrom: "sidewalk" as const }];
  const derived = structuredClone(args.baseSpec);
  derived.title = "（モック）改正案の解釈";
  const zs = derived.mobilities.escooter_sidewalk.zones;
  zs.sidewalk.access.value = "prohibited"; zs.sidewalk.access.source = "law";
  zs.sidewalk_bike.access.value = "allowed"; zs.sidewalk_bike.access.source = "law";
  const intended = structuredClone(derived);
  intended.mobilities.bicycle.zones.sidewalk.access.value = "prohibited";
  const proposal: Proposal = {
    title: "（モック）キックボードの歩道モードを自転車通行部分に限る", rationale: "（モック）歩道の歩行者部分から車両系を分ければ、歩行者との接近が減ると考えた。",
    amendments, roadMeasures, intendedSpec: intended, baseSpecHash: "mock", derivedSpec: derived,
    intentGap: [{ path: "/mobilities/bicycle/zones/sidewalk/access", intended: "prohibited", derived: args.baseSpec.mobilities.bicycle.zones.sidewalk.access.value }],
    flags: ["escooter_sidewalk の sidewalk の通行を禁止している"],
  };
  const measured = applyRoadMeasures(args.section, roadMeasures);
  void applyAmendments(args.articles, amendments);
  p("（モック）第 1 案をシミュレーション中（候補選びのシード）");
  const sel = await runSimulate({ spec: derived, section: measured.section, seedOffset: 1, simConfig: fast });
  p("（モック）最終評価（別シード 1001〜）");
  const baseFinal = await runSimulate({ spec: args.baseSpec, section: args.section, seedOffset: 1001, simConfig: fast });
  const fin = await runSimulate({ spec: derived, section: measured.section, seedOffset: 1001, simConfig: fast });
  const round: ProposalRound = {
    round: 1, proposal, articleErrors: [], measureErrors: measured.warnings,
    selection: checkGoal(args.goal, baseResult, sel), final: checkGoal(args.goal, baseFinal, fin), finalResult: fin,
  };
  p("（モック）終わり");
  return { baseResult, rounds: [round] };
}
