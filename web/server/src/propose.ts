// 結果 → 改正条文案。独立監査（DESIGN-V1-AUDIT-OPUS-001）の必須項目を守る:
// - 提案できるのは条文の改正と道路側の措置だけ。人の行動の仮定（BehaviorAssumptions）や判定閾値は変えられない。
// - 改正後の条文を、提案とは別の呼び出しで解釈し直した derivedSpec でシミュレーションする。intendedSpec との差を出す。
// - 目標の指標に加え、悪化させてはいけない指標（guards）を必ず確かめる。主体の禁止には印をつける。
// - 候補選びと最終評価で乱数シードを分ける。
import {
  METRIC_LABELS, METRIC_LOWER_IS_BETTER, ProposalDraft, pairedDiff, sectionTotalWidth,
  type Amendment, type Goal, type MetricKey, type Proposal, type RoadMeasure, type RoadSection, type RuleSpec, type ScenarioResult,
} from "@pls/schema";
import { z } from "zod";
import { formatArticles, hashOf, type Interpreter } from "./interpret.ts";
import type { LlmProvider } from "./llm/provider.ts";
import { type ArticleInput, walkParams } from "./validate.ts";

export const PROPOSE_PROMPT_VERSION = "propose-v2";

const PROPOSE_SYSTEM = `あなたは交通法令の改正案を起草する担当です。道路 1 区間のシミュレーション結果と目標を読み、目標に近づく改正条文案を出します。
規則:
1. 変えてよいのは条文（amendments）と、条文ではない道路側の措置（roadMeasures）だけ。人の行動の仮定（遵守率など）や判定の基準は変えられないし、変えたことにしてはいけない。
2. amendments は新旧対照表の 1 行ずつ。oldText は入力の条文の文言を一字一句そのまま（新設なら空文字）。docId と articlePath は入力の見出しのものを使う（新設条文なら新しい articlePath を付ける）。
3. 主体を禁止する・消す案は最後の手段。使うなら rationale にその理由と、需要がほかの主体に移ることを書く。
4. 悪化させてはいけない指標（guards）を悪化させない案にする。
5. intendedSpec には、あなたの改正案が通ったときの規則を RuleSpec の形で全部書く（7 主体 × 4 区画）。evidence.quote は改正後の条文の文言から引く。
6. 日本の法令の書き方（「〜しなければならない」「〜することができる」など）で、短く明確に書く。
7. この改正は区内のすべての道路に一律に当たる。歩道の幅など道路の条件で通行の可否を分けたいときは、幅員の条件（例: 「有効幅員○メートル以上の歩道に限り」）を条文に書き、intendedSpec では conditions の min_width で表す。
8. 人の行動の仮定（遵守率・区画の選び方）は固定されている。規則に従う人が通ってよい区画の中からどれを選ぶかは仮定の重みで決まるので、通ってよい区画を増やす・減らすことで流れが変わる。`;

export function applyAmendments(articles: ArticleInput[], amendments: Amendment[]): { articles: ArticleInput[]; errors: string[] } {
  const out = structuredClone(articles);
  const errors: string[] = [];
  for (const a of amendments) {
    // 改正の位置は、取得した単位（条）より細かい位置（項・号・ただし書）を指していてもよい
    const target = out.find((x) => x.docId === a.docId && x.articlePath === a.articlePath)
      ?? out.find((x) => x.docId === a.docId && a.articlePath.startsWith(x.articlePath));
    if (!a.oldText) {
      if (target) target.text = `${target.text}\n${a.newText}`;
      else out.push({ docId: a.docId, lawTitle: "（改正案で新設）", articlePath: a.articlePath, text: a.newText });
      continue;
    }
    if (!target || !target.text.includes(a.oldText)) {
      const anywhere = out.find((x) => x.text.includes(a.oldText));
      if (anywhere) { anywhere.text = anywhere.text.replace(a.oldText, a.newText); errors.push(`${a.articlePath}ではなく${anywhere.articlePath}にあった文言を置き換えました。`); }
      else errors.push(`改正前の文言が条文に見つかりません（${a.articlePath}）：「${a.oldText.slice(0, 30)}」`);
      continue;
    }
    target.text = target.text.replace(a.oldText, a.newText);
  }
  return { articles: out, errors };
}

export function applyRoadMeasures(section: RoadSection, measures: RoadMeasure[]): { section: RoadSection; errors: string[] } {
  const s = structuredClone(section);
  const errors: string[] = [];
  for (const m of measures) {
    switch (m.kind) {
      case "add_bike_lane": {
        const rw = s.zones.find((z) => z.zone === "roadway")!;
        if (s.zones.some((z) => z.zone === "bike_lane")) { errors.push("自転車専用通行帯はすでにある"); break; }
        if (rw.widthM - m.widthM < 3.0 * 1) { errors.push(`車道の残りが 3m 未満になる（${(rw.widthM - m.widthM).toFixed(2)}m）`); break; }
        rw.widthM -= m.widthM;
        s.zones.splice(s.zones.indexOf(rw), 0, { zone: "bike_lane", widthM: m.widthM });
        s.lanes = Math.max(1, Math.min(s.lanes, Math.floor(rw.widthM / 3.0)));
        if (!s.signs.includes("bike_lane_designated")) s.signs.push("bike_lane_designated");
        break;
      }
      case "add_sidewalk_bike_part": {
        const sw = s.zones.find((z) => z.zone === "sidewalk")!;
        if (sw.widthM - m.widthM < 2.0) { errors.push(`歩行者の部分が 2m 未満になる（${(sw.widthM - m.widthM).toFixed(2)}m）`); break; }
        sw.widthM -= m.widthM;
        s.zones.splice(s.zones.indexOf(sw) + 1, 0, { zone: "sidewalk_bike", widthM: m.widthM });
        if (!s.signs.includes("sidewalk_bike_part")) s.signs.push("sidewalk_bike_part");
        break;
      }
      case "add_sign": if (!s.signs.includes(m.sign)) s.signs.push(m.sign); break;
      case "remove_sign": s.signs = s.signs.filter((x) => x !== m.sign); break;
      case "change_speed_limit": s.speedLimitKmh = m.speedLimitKmh; break;
    }
  }
  const before = sectionTotalWidth(section), after = sectionTotalWidth(s);
  if (Math.abs(before - after) > 1e-6) errors.push(`横断面の幅の合計が変わった（${before} → ${after}）`);
  return { section: s, errors };
}

export function intentGap(intended: RuleSpec, derived: RuleSpec) {
  const d = new Map([...walkParams(derived)].map(({ path, p }) => [path, p.value]));
  const gaps: { path: string; intended: unknown; derived: unknown }[] = [];
  for (const { path, p } of walkParams(intended)) {
    if (path.startsWith("/mobilities") && path.includes("/helmet")) continue; // 表示のみの項目
    const dv = d.get(path);
    if (JSON.stringify(dv) !== JSON.stringify(p.value)) gaps.push({ path, intended: p.value, derived: dv });
  }
  return gaps;
}

export function prohibitionFlags(base: RuleSpec, next: RuleSpec): string[] {
  const flags: string[] = [];
  for (const [m, r] of Object.entries(next.mobilities)) {
    const b = (base.mobilities as any)[m];
    if (r.status.value === "prohibited" && b.status.value !== "prohibited") flags.push(`${m} を禁止している（需要は仮定に従ってほかの主体へ移る）`);
    for (const [z, zr] of Object.entries(r.zones)) {
      if (b.zones[z].access.value !== "prohibited" && zr.access.value === "prohibited") flags.push(`${m} の ${z} の通行を禁止している`);
    }
  }
  return flags;
}

export type Evaluate = (spec: RuleSpec, section: RoadSection, seedOffset: number) => Promise<ScenarioResult>;

type Diff = { mean: number; ci95: number; n: number; significant: boolean } | null;
/** reached は平均の比で判定。diff は同じシードどうしの差で、significant が false なら乱数のゆらぎの範囲 */
export interface GoalCheck {
  reached: boolean;
  /** 目標の改善が乱数のゆらぎを超えているか */
  targetSignificant: boolean;
  target: { metric: MetricKey; base: number; value: number; ratio: number; diff: Diff };
  guards: { metric: MetricKey; base: number; value: number; ratio: number; ok: boolean; diff: Diff }[];
}

/**
 * 目標と悪化させない指標の判定。比は「悪くなる向き」にそろえる:
 * 小さいほど良い指標は 案÷基準、大きいほど良い指標（歩行者の速度・通れた需要）は 基準÷案。
 * どちらも 1 未満なら改善、targetRatio 以下なら目標達成、maxRatio 以下なら許容。
 */
export function badnessRatio(k: MetricKey, base: number, value: number): number {
  const [num, den] = METRIC_LOWER_IS_BETTER[k] ? [value, base] : [base, value];
  return den === 0 ? (num === 0 ? 1 : Infinity) : num / den;
}

export function checkGoal(goal: Goal, base: ScenarioResult, r: ScenarioResult): GoalCheck {
  const ratio = (k: MetricKey) => badnessRatio(k, base.metrics[k].mean, r.metrics[k].mean);
  const tr = ratio(goal.metric);
  const guards = goal.guards.map((g) => ({ metric: g.metric, base: base.metrics[g.metric].mean, value: r.metrics[g.metric].mean, ratio: ratio(g.metric), ok: ratio(g.metric) <= g.maxRatio, diff: pairedDiff(base, r, g.metric) }));
  const diff = pairedDiff(base, r, goal.metric);
  return {
    // 平均で目標に届き、悪化させない指標を守り、かつ改善が乱数のゆらぎを超えているときだけ到達とする（監査 S-4）
    reached: tr <= goal.targetRatio && guards.every((g) => g.ok) && !!diff?.significant && tr < 1,
    targetSignificant: !!diff?.significant && tr < 1,
    target: { metric: goal.metric, base: base.metrics[goal.metric].mean, value: r.metrics[goal.metric].mean, ratio: tr, diff },
    guards,
  };
}

export interface ProposalRound {
  round: number;
  proposal?: Proposal;
  articleErrors: string[];
  measureErrors: string[];
  selection?: GoalCheck;   // 候補選び用のシード
  final?: GoalCheck;       // 最終評価用の別シード
  finalResult?: ScenarioResult;
  /** 道路側の措置を当てた後の区間と、改正後の条文の束（画面・レポート用） */
  sectionAfter?: RoadSection;
  articlesAfter?: ArticleInput[];
  error?: string;
}

function summarize(r: ScenarioResult): string {
  return (Object.keys(r.metrics) as MetricKey[]).map((k) => `- ${METRIC_LABELS[k]}: ${r.metrics[k].mean.toFixed(3)}`).join("\n");
}

export interface ProposeOutcome {
  /** 比較の基準。改正前の条文を、改正案と同じ LLM・同じプロンプトで解釈したもの（監査 S-2: 解釈の差を政策の効果と取り違えないため） */
  baseSpec: RuleSpec;
  baseInterpretation: { ok: boolean; issues: number; cached: boolean };
  baseResult: ScenarioResult;
  rounds: ProposalRound[];
}

export async function propose(args: {
  provider: LlmProvider; interpreter: Interpreter;
  articles: ArticleInput[]; section: RoadSection; goal: Goal;
  evaluate: Evaluate; maxRounds?: number;
  onProgress?: (msg: string) => void;
}): Promise<ProposeOutcome> {
  const { provider, interpreter, articles, section, goal, evaluate } = args;
  const rounds: ProposalRound[] = [];
  args.onProgress?.("改正前の条文を、改正案と同じ方法で解釈中（比較の基準をそろえるため）");
  const baseInterp = await interpreter.interpret(provider, articles, "current");
  if (!baseInterp.ok) throw new Error("改正前の条文の解釈が検査に通らなかったため、提案を始められない");
  const baseSpec = baseInterp.doc.spec;
  args.onProgress?.("基準のシミュレーション中");
  const baseResult = await evaluate(baseSpec, section, 1);
  const schema = z.toJSONSchema(ProposalDraft, { target: "draft-7", reused: "ref" }) as Record<string, unknown>;
  let feedback = "";
  let baseFinal: ScenarioResult | null = null; // 最終評価用シードでの基準
  for (let round = 1; round <= (args.maxRounds ?? 3); round++) {
    const rec: ProposalRound = { round, articleErrors: [], measureErrors: [] };
    rounds.push(rec);
    try {
      args.onProgress?.(`第 ${round} 案を起草中`);
      const user = [
        `## 目標\n${goal.text}\n（${METRIC_LABELS[goal.metric]} を基準の ${goal.targetRatio} 倍以下に。悪化させてはいけない: ${goal.guards.map((g) => `${METRIC_LABELS[g.metric]} は ${g.maxRatio} 倍まで`).join("、") || "なし"}）`,
        `## 道路区間\n${section.name}: ${section.zones.map((z) => `${z.zone} ${z.widthM}m`).join(" / ")}、片側 ${section.lanes} 車線、標識 ${section.signs.join(",") || "なし"}、規制速度 ${section.speedLimitKmh}km/h`,
        `## 現在の規則の要約\n${baseSpec.summary}`,
        `## 現在の結果（1時間・100mあたり）\n${summarize(baseResult)}`,
        feedback ? `## 前の案の結果\n${feedback}` : "",
        `## 現行の条文\n${formatArticles(articles)}`,
      ].filter(Boolean).join("\n\n");
      const r = await provider.generate({ system: PROPOSE_SYSTEM, user, schema, label: "propose", timeoutMs: 300000 });
      const draft = ProposalDraft.parse(r.json);
      const applied = applyAmendments(articles, draft.amendments);
      rec.articleErrors = applied.errors;
      const measured = applyRoadMeasures(section, draft.roadMeasures);
      rec.measureErrors = measured.errors;
      rec.sectionAfter = measured.section;
      rec.articlesAfter = applied.articles;
      args.onProgress?.(`第 ${round} 案の条文を、別の呼び出しで解釈し直し中`);
      const derived = await interpreter.interpret(provider, applied.articles, "proposal");
      if (!derived.ok) {
        rec.error = `改正案の条文を解釈し直した結果が検査に通らなかった（${derived.issues.filter((i) => i.level === "error").length} 件）。この案は評価しない`;
        feedback = `第 ${round} 案「${draft.title}」は、改正後の条文から規則を読み取れなかった（引用や数値が条文と合わない）。条文をより明確に書くこと。`;
        continue;
      }
      const proposal: Proposal = {
        ...draft,
        baseSpecHash: hashOf(JSON.stringify(baseSpec)),
        derivedSpec: derived.doc.spec,
        intentGap: intentGap(draft.intendedSpec, derived.doc.spec),
        flags: prohibitionFlags(baseSpec, derived.doc.spec),
      };
      rec.proposal = proposal;
      args.onProgress?.(`第 ${round} 案をシミュレーション中`);
      const sel = await evaluate(derived.doc.spec, measured.section, 1);
      rec.selection = checkGoal(goal, baseResult, sel);
      baseFinal ??= await evaluate(baseSpec, section, 1001);
      const fin = await evaluate(derived.doc.spec, measured.section, 1001);
      rec.final = checkGoal(goal, baseFinal, fin);
      rec.finalResult = fin;
      if (rec.selection.reached) break;
      feedback = `第 ${round} 案「${draft.title}」: 目標の指標は基準の ${rec.selection.target.ratio.toFixed(2)} 倍。` +
        rec.selection.guards.map((g) => `${METRIC_LABELS[g.metric]} ${g.ratio.toFixed(2)} 倍${g.ok ? "" : "（悪化しすぎ）"}`).join("、") +
        (proposal.intentGap.length ? `。条文の文言から読める規則が、意図と ${proposal.intentGap.length} か所ずれていた（例: ${proposal.intentGap.slice(0, 3).map((g) => g.path).join(", ")}）` : "");
    } catch (e) {
      rec.error = (e as Error).message;
      break;
    }
  }
  return { baseSpec, baseInterpretation: { ok: baseInterp.ok, issues: baseInterp.issues.length, cached: baseInterp.cached }, baseResult, rounds };
}
