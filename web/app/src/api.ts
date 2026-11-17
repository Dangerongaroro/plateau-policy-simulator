// サーバ API の呼び出し。長い処理はジョブにして、500ms おきに進み具合を見に行く（C2 §3-4）。
import type { ArticleInput, CityLink, DraftResult, Job, KnownLaw, ProviderId, ProviderInfo, RunResult, Sample } from "./types.ts";
import type { RuleSpec } from "@pls/schema";
import { applyDraft, expandInverse, INV_PREFIX, sameArticles, type InverseData } from "./lib/inverse.ts";

export class ApiError extends Error {
  constructor(message: string, public kind: "server" | "ai" | "bad" | "static" | "other" = "other", public provider?: string, public retryAfterMs?: number) { super(message); }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try { r = await fetch(url, init); } catch { throw new ApiError("サーバに接続できません", "server"); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (body as { error?: string }).error ?? `${r.status}`;
    if (r.status === 400) throw new ApiError(serverMessage(msg), "bad");
    if (r.status >= 502) throw new ApiError("サーバに接続できません", "server");
    throw new ApiError(serverMessage(msg));
  }
  return body as T;
}
const getJson = <T>(url: string) => req<T>(url);
const postJson = <T>(url: string, body: unknown) =>
  req<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** サーバの短い文を、画面の文に直す（D2 (4) エラー） */
function serverMessage(m: string): string {
  if (m === "入力が不正") return "入力した値の形式が正しくありません。";
  if (m === "JSON が読めない") return "送った内容を読み取れません。";
  if (m.startsWith("都市データがまだない")) return "千代田区の道路データがありません。";
  if (m.startsWith("区間が見つからないか")) return "この区間は見つからないか、歩道がありません。";
  return m;
}

const liveApi = {
  baseline: () => getJson<{ articles: ArticleInput[]; spec: RuleSpec | null }>("/api/baseline"),
  samples: () => getJson<Sample[]>("/api/samples"),
  providers: () => getJson<ProviderInfo[]>("/api/llm/providers"),
  knownLaws: () => getJson<KnownLaw[]>("/api/egov/known"),
  article: (lawId: string, article: string, paragraph?: number, item?: number, asof?: string) => {
    const q = new URLSearchParams({ lawId, article });
    if (paragraph) q.set("paragraph", String(paragraph));
    if (item) q.set("item", String(item));
    if (asof) q.set("asof", asof);
    return getJson<ArticleInput>(`/api/egov/article?${q}`);
  },
  cityLinks: () => getJson<CityLink[]>("/api/city/links"),
  defaults: () => getJson<{ demand: { flows: Record<string, { flowPerHour: number; forwardShare: number }> } }>("/api/defaults"),
  run: (body: { baseArticles: ArticleInput[]; newArticles: ArticleInput[]; provider: ProviderId; sampleId?: string }) =>
    postJson<{ jobId: string; fixed: boolean }>("/api/run", body),
  draft: (body: { articles: ArticleInput[]; goal: string; provider: ProviderId }) => postJson<{ jobId: string }>("/api/draft", body),
  job: <T>(id: string) => getJson<Job<T>>(`/api/jobs/${id}`),
  inverse: () => getJson<InverseData>("/api/inverse").then(expandInverse),
};

/** 公開版（静的配信、VITE_STATIC=1 で build）。サーバを持たず、デモの結果を前もって作った JSON から返す。
 *  条文を書き換えた案・AI の文案・e-Gov の取り込みはローカル版だけで使える。 */
export const IS_STATIC = import.meta.env.VITE_STATIC === "1";
const STATIC_ONLY = "公開版では、デモ用の改正案だけを試せます。条文を書き換えて試すには、ローカル版を使ってください。";
const demo = <T>(name: string) => req<T>(`${import.meta.env.BASE_URL}demo/${name}.json`);
const staticJobs = new Map<string, { sampleId: string; startedAt: number }>();
const STATIC_STAGES = ["city", "street", "summary"];
const STATIC_LABELS: Record<string, string> = { city: "千代田区の道路に当てはめています", street: "通りのシミュレーションをしています", summary: "まとめを作っています" };
const staticApi: typeof liveApi = {
  baseline: () => demo("baseline"),
  samples: () => demo("samples"),
  providers: async () => [],
  knownLaws: async () => [{ id: "335AC0000000105", title: "道路交通法" }],
  article: async () => { throw new ApiError("公開版では、e-Govから条を取り込めません。ローカル版を使ってください。", "static"); },
  cityLinks: () => demo("city-links"),
  defaults: () => demo("defaults"),
  run: async (body) => {
    if (body.sampleId?.startsWith(INV_PREFIX)) {
      // 目標から探した案: 通りのシミュレーションまで確かめた案だけ、前もって作った結果がある
      const [inv, b] = await Promise.all([demo<InverseData>("inverse").then(expandInverse), demo<{ articles: ArticleInput[] }>("baseline")]);
      const id = body.sampleId.slice(INV_PREFIX.length);
      const c = inv.candidates.find((x) => x.id === id);
      if (!c?.draft || !sameArticles(applyDraft(b.articles, c.draft.rows), body.newArticles)) throw new ApiError(STATIC_ONLY, "static");
      if (!inv.verified.includes(id)) throw new ApiError("公開版では、目標から提案した案のうち「通りで確認済み」の案だけを試せます。ほかの案はローカル版で試せます。", "static");
      const jid = `static-inv-${id}-${Date.now()}`;
      staticJobs.set(jid, { sampleId: `inv-${id}`, startedAt: Date.now() });
      return { jobId: jid, fixed: true };
    }
    const samples = await demo<Sample[]>("samples");
    const s = samples.find((x) => x.id === body.sampleId);
    if (!s || JSON.stringify(s.newArticles) !== JSON.stringify(body.newArticles)) throw new ApiError(STATIC_ONLY, "static");
    const id = `static-${s.id}-${Date.now()}`;
    staticJobs.set(id, { sampleId: s.id, startedAt: Date.now() });
    return { jobId: id, fixed: true };
  },
  draft: async () => { throw new ApiError("公開版では、AIの文案は使えません。ローカル版を使ってください。", "static"); },
  inverse: () => demo<InverseData>("inverse").then(expandInverse),
  job: async <T>(id: string): Promise<Job<T>> => {
    const j = staticJobs.get(id);
    if (!j) throw new ApiError("途中で処理が止まりました。");
    // デモは結果を前もって作ってあるので、段階の表示だけ短く見せる
    const k = Math.min(STATIC_STAGES.length, Math.floor((Date.now() - j.startedAt) / 450));
    const base = { id, kind: "run", startedAt: j.startedAt, stages: STATIC_STAGES, progress: STATIC_STAGES.slice(0, Math.min(k + 1, 3)).map((x) => STATIC_LABELS[x]!) };
    if (k < STATIC_STAGES.length) return { ...base, state: "running", stage: STATIC_STAGES[k] };
    const result = await demo<T>(`run-${j.sampleId}`);
    return { ...base, state: "done", stage: "summary", result };
  },
};
export const api = IS_STATIC ? staticApi : liveApi;

/** ジョブを 500ms おきに見に行き、終わったら結果を返す */
export async function waitJob<T>(jobId: string, onUpdate?: (j: Job<T>) => void, signal?: AbortSignal): Promise<T> {
  for (;;) {
    if (signal?.aborted) throw new DOMException("中止", "AbortError");
    const j = await api.job<T>(jobId);
    onUpdate?.(j);
    if (j.state === "done") return j.result as T;
    if (j.state === "error") {
      const e = j.error;
      throw new ApiError(e?.message ?? "途中で処理が止まりました。", e?.unavailable ? "ai" : "other", e?.provider, e?.retryAfterMs);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

let linksP: Promise<CityLink[]> | null = null;
/** 地図用の道路（gzip 約 0.2MB）。一度だけ取る */
export function getCityLinks(): Promise<CityLink[]> {
  linksP ??= api.cityLinks().catch((e) => { linksP = null; throw e; });
  return linksP;
}

export type { RunResult, DraftResult };
