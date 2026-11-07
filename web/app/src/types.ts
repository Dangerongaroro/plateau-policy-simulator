// サーバ（web/server/src）の応答の型を写したもの。サーバはアプリの依存にしない（Node の型を持ち込まないため）。
// 正は server/src/main.ts・interpret.ts・propose.ts・validate.ts・llm/provider.ts。
import type {
  BehaviorAssumptions, Demand, MetricConfig, MetricKey, Proposal, RoadSection, RuleSpec, RuleSpecMeta, ScenarioResult, SimConfig,
} from "@pls/schema";

export interface ArticleInput { docId: string; lawTitle: string; articlePath: string; text: string; }
export interface Issue { path: string; level: "error" | "warning"; message: string; }

export interface InterpretOutcome {
  doc: { spec: RuleSpec; meta: RuleSpecMeta };
  issues: Issue[];
  stats: Record<string, number>;
  attempts: number;
  cached: boolean;
  filledFromBaseline: string[];
}

/** 同じシードどうしの差（案 − 基準）。significant が false なら乱数のゆらぎの範囲。シードの対がないと null */
export type PairedDiff = { mean: number; ci95: number; n: number; significant: boolean } | null;
/** server/src/propose.ts の GoalCheck。比は「悪くなる向き」にそろえた値（1 未満なら改善） */
export interface GoalCheck {
  reached: boolean;
  /** 目標の改善が乱数のゆらぎを超えているか */
  targetSignificant: boolean;
  target: { metric: MetricKey; base: number; value: number; ratio: number; diff: PairedDiff };
  guards: { metric: MetricKey; base: number; value: number; ratio: number; ok: boolean; diff: PairedDiff }[];
}

export interface ProposalRound {
  round: number;
  proposal?: Proposal;
  articleErrors: string[];
  measureErrors: string[];
  selection?: GoalCheck;
  final?: GoalCheck;
  finalResult?: ScenarioResult;
  error?: string;
}
export interface ProposeResult { baseResult: ScenarioResult; rounds: ProposalRound[]; }

export type ProviderId = "deepseek-opencode" | "claude-cli";
export interface ProviderInfo {
  id: ProviderId; label: string; model: string; isDefault: boolean;
  available: boolean; detail: string; retryAt?: string;
}

export interface Job<T = unknown> {
  id: string; kind: string; state: "running" | "done" | "error"; progress: string[];
  result?: T;
  error?: { message: string; unavailable?: boolean; provider?: string; retryAfterMs?: number };
  startedAt: number;
}

export interface Defaults { demand: Demand; behavior: BehaviorAssumptions; metricConfig: MetricConfig; simConfig: SimConfig; }
export interface Baseline { articles: ArticleInput[]; spec: RuleSpec | null; }
export interface KnownLaw { id: string; title: string; }

/** 画面で扱うシナリオ（規則＋その規則を生んだ条文＋道路側の措置を反映した区間） */
export type ScenarioKind = "baseline" | "llm" | "amendment" | "alternative" | "proposal" | "manual";
export const SCENARIO_KIND_LABELS: Record<ScenarioKind, string> = {
  baseline: "現行法の正解（基準線）",
  llm: "LLM の解釈",
  amendment: "改正案の解釈",
  alternative: "解釈の分かれ目の別案",
  proposal: "LLM の提案",
  manual: "人が修正",
};
export interface Scenario {
  id: string;
  name: string;
  kind: ScenarioKind;
  spec: RuleSpec;
  /** この規則を生んだ条文（提案の入力に使う） */
  articles: ArticleInput[];
  /** 道路側の措置を反映した区間（なければ選択中の区間を使う） */
  sectionOverride?: RoadSection;
  meta?: RuleSpecMeta;
  note?: string;
  /** 人が直した値の場所 */
  editedPaths?: string[];
  createdAt: string;
}

/** 条文の束（現行法・改正案） */
export interface ArticleSet {
  id: string;
  name: string;
  kind: "current" | "amendment";
  articles: ArticleInput[];
  /** 改正案のとき、元にした束 */
  baseId?: string;
}
