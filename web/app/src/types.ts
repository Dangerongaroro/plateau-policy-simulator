// サーバ（web/server/src/main.ts・run.ts）の応答の型を写したもの。サーバはアプリの依存にしない。
// @pls/schema からは型だけを読む（値を読むと zod が最初の JS に入るため）。
import type { Amendment, Demand, MetricKey, RoadSection, RuleSpec } from "@pls/schema";

export interface ArticleInput { docId: string; lawTitle: string; articlePath: string; text: string; }
export interface Issue { path: string; level: "error" | "warning"; message: string; }

export type Stage = "base" | "amend" | "city" | "street" | "summary";

export interface Job<T = unknown> {
  id: string; kind: string; state: "running" | "done" | "error"; progress: string[];
  stage?: string; stages?: string[];
  result?: T;
  error?: { message: string; unavailable?: boolean; provider?: string; retryAfterMs?: number };
  startedAt: number;
}

export interface StreetMetric { before: number; after: number; diff: number; ci95: number; significant: boolean; }

export interface RunSummary {
  ruleChanges: { path: string; label: string; before: unknown; after: unknown; quote: string | null; articlePath: string | null }[];
  city: {
    screened: number; changedLinks: number; changedLengthKm: number; riskUp: number; riskDown: number;
    sidewalkKm: Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>;
    topStreets: { linkId: string; name: string | null; riskBefore: number; riskAfter: number; pedPerHour: number; /** 簡易危険度がいちばん変わった側の歩道の幅 m */ widthM: number }[];
  };
  street: null | {
    linkId: string; name: string | null; side: "left" | "right"; section: RoadSection; pedPerHour: number;
    /** サーバが通りのシミュレーションに使った交通量（配送ロボットを含む） */
    demand?: Demand;
    metrics: Partial<Record<MetricKey, StreetMetric>>;
  };
  assumptions: string[];
  warnings: string[];
  /** 結果の読み方に関わるデータの限界（該当するときだけ） */
  notes?: string[];
}

/** 区内の 1 区間の当てはめ結果（r: 改正後の簡易危険度、b: 改正前、w: 歩道の幅 m（狭い側）、ped: 歩行者 人/時） */
export interface CityRow { id: string; r: number; b: number; changed: boolean; bike: boolean; ped: number; w: number; }

export interface RunResult {
  base: { ok: boolean; cached: boolean; issues: Issue[]; spec: RuleSpec };
  amended: { ok: boolean; cached: boolean; issues: Issue[]; changedPaths: string[]; autoReverted: string[]; spec: RuleSpec };
  city: null | { links: CityRow[]; representatives: { linkId: string; name: string | null; delta: number }[] };
  summary: RunSummary;
  timings: Partial<Record<Stage, number>>;
}

export interface Sample { id: string; title: string; description: string; newArticles: ArticleInput[]; }

export interface DraftResult {
  draft: { title: string; rationale: string; amendments: Amendment[] };
  newArticles: ArticleInput[];
  errors: string[];
  model?: string;
}

export type ProviderId = "deepseek-opencode" | "claude-cli";
export interface ProviderInfo {
  id: ProviderId; label: string; model: string; isDefault: boolean;
  available: boolean; detail: string; retryAt?: string;
}

/** /api/city/links の 1 区間（地図用） */
export interface CityLink {
  id: string; name: string | null; centerline: [number, number][]; lengthM: number; elevated: boolean;
  roadwayWidthM: number; sides: { side: "left" | "right"; w: number; eff: number; ped: number }[];
  pedPerHour: number;
}

export interface KnownLaw { id: string; title: string; }
