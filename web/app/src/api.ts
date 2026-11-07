// サーバ API の呼び出し。長い処理（解釈・シミュレーション・提案）はジョブを 2 秒おきに見に行く。
// ?mock=1 のときは LLM を使う処理（解釈・提案・LLM の状態）だけモックを返す（モックは src/mocks/ に分けてある）。
import type { BehaviorAssumptions, Demand, Goal, RoadSection, RuleSpec, ScenarioResult, SimConfig } from "@pls/schema";
import type { ArticleInput, Baseline, Defaults, InterpretOutcome, Job, KnownLaw, ProposeResult, ProviderId, ProviderInfo } from "./types.ts";

export const MOCK_LLM = new URLSearchParams(location.search).get("mock") === "1";

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `${r.status} ${url}`);
  return body as T;
}
async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string; message?: string }).error ?? (j as { message?: string }).message ?? `${r.status} ${url}`);
  return j as T;
}

export const api = {
  health: () => getJson<{ ok: boolean }>("/api/health"),
  providers: async (): Promise<ProviderInfo[]> => {
    if (MOCK_LLM) return (await import("./mocks/llm.ts")).mockProviders;
    return getJson<ProviderInfo[]>("/api/llm/providers");
  },
  defaults: () => getJson<Defaults>("/api/defaults"),
  sections: () => getJson<RoadSection[]>("/api/sections"),
  baseline: () => getJson<Baseline>("/api/baseline"),
  knownLaws: () => getJson<KnownLaw[]>("/api/egov/known"),
  article: (lawId: string, article: string, paragraph?: number, item?: number, asof?: string) => {
    const q = new URLSearchParams({ lawId, article });
    if (paragraph) q.set("paragraph", String(paragraph));
    if (item) q.set("item", String(item));
    if (asof) q.set("asof", asof);
    return getJson<ArticleInput>(`/api/egov/article?${q}`);
  },
  /** 区内の全区間に条文を当てた結果（スクリーニング。シミュレーションではない） */
  cityScreen: (spec: RuleSpec) => postJson<CityScreen>("/api/city/screen", { spec }),
  /** 区内の道路区間（約 7MB。lib/city.ts の getCityIndex で一度だけ取る） */
  cityLinks: () => getJson<import("./lib/city.ts").CityLink[]>("/api/city/links"),
  citySummary: () => getJson<import("./lib/city.ts").CitySummary>("/api/city/summary"),
  job: <T>(id: string) => getJson<Job<T>>(`/api/jobs/${id}`),
};

/** /api/city/screen の 1 区間（server/src/city.ts の CityScreenResult） */
export interface CityScreenLink {
  linkId: string; riskIndex: number; baseRiskIndex: number; changed: string[];
  bicycleSidewalk: boolean; escooterSidewalk: boolean; robotSidewalk: boolean;
  pedPerHour: number; minEffectiveSidewalkM: number;
}
export interface CityScreen {
  links: CityScreenLink[];
  representatives: { linkId: string; name: string | null; delta: number }[];
  summary: { screened: number; changedLinks: number; changedLengthKm: number; riskUp: number; riskDown: number; note?: string };
}

export class JobError extends Error {
  constructor(message: string, public unavailable?: boolean, public provider?: string, public retryAfterMs?: number) { super(message); }
}

/** ジョブを 2 秒おきに見に行き、終わったら結果を返す */
export async function waitJob<T>(jobId: string, onProgress?: (lines: string[]) => void, signal?: AbortSignal): Promise<T> {
  for (;;) {
    if (signal?.aborted) throw new Error("中止した");
    const j = await api.job<T>(jobId);
    onProgress?.(j.progress);
    if (j.state === "done") return j.result as T;
    if (j.state === "error") throw new JobError(j.error?.message ?? "失敗", j.error?.unavailable, j.error?.provider, j.error?.retryAfterMs);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export async function runInterpret(args: { articles: ArticleInput[]; provider: ProviderId; basis: "current" | "proposal" | "user"; noCache?: boolean },
  onProgress?: (lines: string[]) => void): Promise<InterpretOutcome> {
  if (MOCK_LLM) return (await import("./mocks/llm.ts")).mockInterpret(args.articles, args.provider, onProgress);
  const { jobId } = await postJson<{ jobId: string }>("/api/interpret", args);
  return waitJob<InterpretOutcome>(jobId, onProgress);
}

export async function runSimulate(args: { spec: RuleSpec; section: RoadSection; seedOffset?: number; simConfig?: Partial<SimConfig>; behavior?: BehaviorAssumptions },
  onProgress?: (lines: string[]) => void): Promise<ScenarioResult> {
  const { jobId } = await postJson<{ jobId: string }>("/api/simulate", args);
  return waitJob<ScenarioResult>(jobId, onProgress);
}

/** 区内の道路区間の片側を、沿道の建物から推計した交通量でシミュレーションする（LLM は使わない） */
export interface CitySimOut { section: RoadSection; demand: Demand; result: ScenarioResult; }
export async function runCitySimulate(args: { spec: RuleSpec; linkId: string; side: "left" | "right"; seedOffset?: number; simConfig?: Partial<SimConfig> },
  onProgress?: (lines: string[]) => void): Promise<CitySimOut> {
  const { jobId } = await postJson<{ jobId: string }>("/api/city/simulate", args);
  return waitJob<CitySimOut>(jobId, onProgress);
}

export async function runPropose(args: { articles: ArticleInput[]; baseSpec: RuleSpec; section: RoadSection; goal: Goal; provider: ProviderId; maxRounds?: number },
  onProgress?: (lines: string[]) => void): Promise<ProposeResult> {
  if (MOCK_LLM) return (await import("./mocks/llm.ts")).mockPropose(args, onProgress);
  const { jobId } = await postJson<{ jobId: string }>("/api/propose", args);
  return waitJob<ProposeResult>(jobId, onProgress);
}
