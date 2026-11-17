// ローカルサーバ。LLM（DeepSeek/OpenCode を既定、Opus 5.5/claude CLI は手動で選んだときだけ）、e-Gov 中継、
// シミュレーション（@pls/sim を Node で実行）、提案の自動ループを提供する。ローカル実行専用。
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { compress } from "hono/compress";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BehaviorAssumptions, Demand, Goal, RoadSection, RuleSpec, SimConfig, type ScenarioResult } from "@pls/schema";
import { z } from "zod";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "./defaults.ts";
import { EGovClient, KNOWN_LAWS } from "./egov.ts";
import { formatArticles, Interpreter } from "./interpret.ts";
import { ClaudeCliProvider } from "./llm/claudeCli.ts";
import { DeepSeekOpenCodeProvider } from "./llm/deepseekOpenCode.ts";
import { type LlmProvider, type ProviderId, ProviderUnavailableError } from "./llm/provider.ts";
import { applyAmendments, propose } from "./propose.ts";
import { runAmendment, STAGE_LABELS, type Stage } from "./run.ts";
import { Amendment } from "@pls/schema";
import { citySection, cityLinksForMap, loadCity, screenCity } from "./city.ts";
import { robotFlowPerHour } from "@pls/city";
import { SimPool } from "./simPool.ts";
import { articleMap, changedPathsOf, draftArticles, draftSpec, parseKnobsId, planName } from "./inverse/draft.ts";
import { aggregate, seedFor, withDefaults } from "@pls/sim";

const simPool = new SimPool();
import type { ArticleInput } from "./validate.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = join(WEB, "data");
const readJson = (p: string) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);

const baselineSpec = readJson(join(DATA, "baseline", "current-law.rulespec.json"));
const baseline: RuleSpec | null = baselineSpec ? RuleSpec.parse(baselineSpec) : null;
const interpreter = new Interpreter(join(DATA, "cache", "interpret"), baseline);
interpreter.baselineArticles = readJson(join(DATA, "baseline", "current-law.articles.json"));
const egov = new EGovClient(join(DATA, "cache", "egov"));
const providers: Record<ProviderId, LlmProvider> = {
  "deepseek-opencode": new DeepSeekOpenCodeProvider(join(DATA, "cache", "deepseek-state.json")),
  "claude-cli": new ClaudeCliProvider(),
};
export const DEFAULT_PROVIDER: ProviderId = "deepseek-opencode";
let city = loadCity(DATA);
// 起動時に、現行法の当てはめを区内の全道路で作っておく（最初の実行を速くするため）
if (city.ready && baseline) setTimeout(() => { try { screenCity(city, baseline, baseline, DEFAULT_BEHAVIOR); } catch { /* 失敗しても実行時に作り直す */ } }, 0);

/** behavior / demand の上書きは感度分析のためだけに受け付ける（提案の API からは渡さない） */
async function simulate(spec: RuleSpec, section: RoadSection, seedOffset: number, cfg?: Partial<SimConfig>,
  over?: { behavior?: BehaviorAssumptions; demand?: Demand }): Promise<ScenarioResult> {
  const simCfg = withDefaults(SimConfig.parse({ ...cfg, seedOffset }));
  // シードごとに別スレッドで回し、集計は 1 か所で（直列と同じ数値になる）
  const seeds = Array.from({ length: simCfg.seeds }, (_, i) => seedFor(i, simCfg.seedOffset));
  const runs = await Promise.all(seeds.map((seed) => simPool.run({
    rules: spec, section, demand: over?.demand ?? DEFAULT_DEMAND, behavior: over?.behavior ?? DEFAULT_BEHAVIOR,
    metricCfg: DEFAULT_METRIC_CONFIG, simCfg, seed,
  })));
  return aggregate(runs, simCfg, seeds) as ScenarioResult;
}

// ---- 長い処理はジョブにして、画面は進み具合を取りに来る ----
interface Job { id: string; kind: string; state: "running" | "done" | "error"; progress: string[]; stage?: string; stages?: string[]; result?: unknown; error?: { message: string; unavailable?: boolean; provider?: string; retryAfterMs?: number }; startedAt: number; }
const jobs = new Map<string, Job>();
function startJob(kind: string, fn: (log: (m: string) => void, job: Job) => Promise<unknown>, init?: Partial<Job>): Job {
  const job: Job = { id: crypto.randomUUID(), kind, state: "running", progress: [], startedAt: Date.now(), ...init };
  jobs.set(job.id, job);
  fn((m) => job.progress.push(`${new Date().toLocaleTimeString("ja-JP")} ${m}`), job)
    .then((r) => { job.result = r; job.state = "done"; })
    .catch((e) => {
      job.state = "error";
      job.error = e instanceof ProviderUnavailableError
        ? { message: e.message, unavailable: true, provider: e.provider, retryAfterMs: e.retryAfterMs }
        : { message: (e as Error).message };
    });
  return job;
}

const app = new Hono();
app.onError((e, c) => {
  if (e instanceof z.ZodError) return c.json({ error: "入力が不正", issues: e.issues.slice(0, 10) }, 400);
  if (e instanceof SyntaxError) return c.json({ error: "JSON が読めない" }, 400);
  console.error(e);
  return c.json({ error: (e as Error).message }, 500);
});
app.use("/api/*", compress());
app.use("/api/*", cors({ origin: (o) => (o && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : null) }));

app.get("/api/health", (c) => c.json({ ok: true, sim: simPool.stats }));

app.get("/api/llm/providers", async (c) => {
  const list = await Promise.all(Object.values(providers).map(async (p) => ({ id: p.id, label: p.label, model: p.model, isDefault: p.id === DEFAULT_PROVIDER, ...(await p.status()) })));
  return c.json(list);
});

app.get("/api/defaults", (c) => c.json({ demand: DEFAULT_DEMAND, behavior: DEFAULT_BEHAVIOR, metricConfig: DEFAULT_METRIC_CONFIG, simConfig: SimConfig.parse({}) }));
app.get("/api/sections", (c) => c.json(readJson(join(DATA, "sections", "marunouchi.json")) ?? []));
app.get("/api/baseline", (c) => c.json({
  articles: readJson(join(DATA, "baseline", "current-law.articles.json")) ?? [],
  spec: baseline,
}));

app.get("/api/egov/known", (c) => c.json(KNOWN_LAWS));
app.get("/api/egov/laws", async (c) => c.json(await egov.searchLaws(c.req.query("title") ?? "")));
app.get("/api/egov/article", async (c) => {
  const q = c.req.query();
  try {
    return c.json(await egov.getArticle(q.lawId, q.article, q.paragraph ? Number(q.paragraph) : undefined, q.item ? Number(q.item) : undefined, q.asof));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

const ArticleInputs = z.array(z.object({ docId: z.string(), lawTitle: z.string(), articlePath: z.string(), text: z.string().min(1) })).min(1);
const pickProvider = (id?: string) => providers[(id as ProviderId) ?? DEFAULT_PROVIDER] ?? providers[DEFAULT_PROVIDER];

app.post("/api/interpret", async (c) => {
  const body = await c.req.json();
  const articles = ArticleInputs.parse(body.articles) as ArticleInput[];
  const provider = pickProvider(body.provider);
  const job = startJob("interpret", async (log) => {
    log(`${provider.label} で解釈を開始（1 回 1〜2 分）`);
    const out = await interpreter.interpret(provider, articles, body.basis ?? "user", { noCache: !!body.noCache });
    log(out.cached ? "キャッシュから読み込んだ" : `解釈が終わった（${out.attempts} 回目で検査を通過）`);
    return out;
  });
  return c.json({ jobId: job.id });
});

app.post("/api/simulate", async (c) => {
  const body = await c.req.json();
  const spec = RuleSpec.parse(body.spec);
  const section = RoadSection.parse(body.section);
  SimConfig.parse({ ...body.simConfig, seedOffset: body.seedOffset ?? 1 }); // 不正な設定はここで 400 にする
  const job = startJob("simulate", async (log) => {
    const over = {
      behavior: body.behavior ? BehaviorAssumptions.parse(body.behavior) : undefined,
      demand: body.demand ? Demand.parse(body.demand) : undefined,
    };
    log(over.behavior || over.demand ? "シミュレーション中（仮定を変えた感度分析）" : "シミュレーション中");
    return simulate(spec, section, body.seedOffset ?? 1, body.simConfig, over);
  });
  return c.json({ jobId: job.id });
});

/** 悪化させてはいけない指標の既定（利用者が指定しなくても必ず確かめる。監査 S-4） */
const DEFAULT_GUARDS: Goal["guards"] = [
  { metric: "ped_speed_ratio", maxRatio: 1.1 },
  { metric: "served_demand_ratio", maxRatio: 1.1 },
  { metric: "micro_car_near_miss", maxRatio: 1.2 },
  { metric: "ped_conflict_severe", maxRatio: 1.2 },
];

app.post("/api/propose", async (c) => {
  const body = await c.req.json();
  const articles = ArticleInputs.parse(body.articles) as ArticleInput[];
  const section = RoadSection.parse(body.section);
  const goal = Goal.parse(body.goal);
  // 利用者の guards に、既定の guards のうち目標以外・未指定のものを足す
  for (const g of DEFAULT_GUARDS)
    if (g.metric !== goal.metric && !goal.guards.some((x) => x.metric === g.metric)) goal.guards.push(g);
  const provider = pickProvider(body.provider);
  // body.baseSpec（条文から作った基準線など）は比較の基準には使わない。基準も同じ LLM の解釈にそろえる（監査 S-2）
  const job = startJob("propose", async (log) => propose({
    provider, interpreter, articles, section, goal,
    // 候補選び（シード 1〜）は 10 本、最終評価（シード 1001〜）は 20 本で回す
    evaluate: (spec, sec, seedOffset) => simulate(spec, sec, seedOffset, { seeds: seedOffset >= 1001 ? 20 : 10 }),
    // 施主の決定（2026-11-08）: 自動で何回も作り直す機能は捨てる。起草は 1 回だけ
    maxRounds: 1, onProgress: log,
  }));
  return c.json({ jobId: job.id });
});

// ---- 作り直し（2026-11-08）: 条文 → シミュレーション → まとめ ----
const SAMPLES_DIR = join(DATA, "samples");
const loadSamples = () => {
  if (!existsSync(SAMPLES_DIR)) return [];
  return readdirSync(SAMPLES_DIR).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(SAMPLES_DIR, f), "utf8")))
    .sort((a: any, b: any) => (a.order ?? 99) - (b.order ?? 99));
};
/** デモの一覧（読み取り結果を同梱しているので、AI を呼ばずにすぐ結果が出る） */
app.get("/api/samples", (c) => c.json(loadSamples().map((x: any) => ({ id: x.id, title: x.title, description: x.description, newArticles: x.newArticles }))));

const StreetPinBody = z.object({ linkId: z.string().min(1).max(80), side: z.enum(["left", "right"]).optional(), reason: z.string().max(80).optional() });
/** シミュレーション実行。改正前と改正後の条文を受け取り、読み取り → 区内への当てはめ → 通りのシミュレーション → まとめ */
app.post("/api/run", async (c) => {
  const body = await c.req.json();
  const baseArticles = ArticleInputs.parse(body.baseArticles) as ArticleInput[];
  const newArticles = ArticleInputs.parse(body.newArticles) as ArticleInput[];
  const sample = body.sampleId ? loadSamples().find((x: any) => x.id === body.sampleId) ?? inverseSample(String(body.sampleId)) : null;
  // デモは、条文がデモのままのときだけ同梱の読み取り結果を使う（探した案は並びの違いを問わない）
  const fixed = sample && (JSON.stringify(sample.newArticles) === JSON.stringify(newArticles) || (sample.inverse && articleMap(sample.newArticles) === articleMap(newArticles))) ? sample.fixed : undefined;
  // シミュレーションする通りの指定（2026-11-15）。body.street があればそれを、なければデモの定義の street（条文がデモのままのときだけ）を使う。
  // どちらもなければ、影響の大きい通りを自動で選ぶ。画面からは送らない（デモ 3 をデモ 1 と同じ通りで比べるため）
  const street = StreetPinBody.optional().parse(body.street) ?? (fixed && sample?.street ? StreetPinBody.parse(sample.street) : undefined);
  const provider = pickProvider(body.provider);
  const job = startJob("run", async (log, self) => runAmendment({
    provider, interpreter, city, baseArticles, newArticles, behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND, fixed, street,
    simulate: (spec, section, demand) => simulate(spec, section, 1, { seeds: 20 }, { demand }),
    onStage: (st: Stage) => { self.stage = st; log(STAGE_LABELS[st]); },
  }), { stages: fixed ? ["city", "street", "summary"] : ["base", "amend", "city", "street", "summary"] });
  return c.json({ jobId: job.id, fixed: !!fixed });
});

// ---- 目標から条文の案を探す（逆向きの仕組み）。探索は scripts/build-inverse.ts で前もって行う ----
const INVERSE_FILE = join(DATA, "inverse", "explore.json");
app.get("/api/inverse", (c) => {
  const d = readJson(INVERSE_FILE);
  return d ? c.json(d) : c.json({ error: "探索の結果がまだありません。npx tsx scripts/build-inverse.ts で作ってください。" }, 404);
});
/**
 * 探した案（sampleId が「inv:」で始まる）。条文はひな形で書き起こしたもので、読み取り結果もひな形から決まる（AI を使わない）。
 * 条文を書き換えたら、ふつうの改正と同じく AI が読み取る。
 */
function inverseSample(sampleId: string) {
  if (!sampleId.startsWith("inv:") || !baseline || !interpreter.baselineArticles) return null;
  const k = parseKnobsId(sampleId.slice(4));
  if (!k) return null;
  const spec = draftSpec(baseline, k);
  return { id: sampleId, inverse: true, title: planName(k), newArticles: draftArticles(interpreter.baselineArticles, k).newArticles, fixed: { base: baseline, amended: spec, changedPaths: changedPathsOf(baseline, spec) } };
}

/** AI に改正案の文案を作らせる（1 回だけ。シミュレーションはしない。取り込むかは人が決める） */
const DraftOnly = z.object({
  title: z.string(),
  rationale: z.string().describe("この改正で何を変えたいかを 2 文以内で"),
  amendments: z.array(Amendment).min(1).max(5),
});
const DRAFT_SYSTEM = `あなたは交通法令の改正の文案を書く担当です。利用者の目的と現行の条文を読み、目的に合う改正の文案を書きます。
- amendments は新旧対照表の 1 行ずつ。oldText は現行の条文の文言を一字一句そのまま（新設なら空文字）。docId と articlePath は入力の見出しのものを使う（新設なら新しい articlePath）。
- 日本の法令の書き方（「〜しなければならない」「〜することができる」など）で、短く明確に書く。
- 幅員や場所で通行を分けたいときは「有効幅員○メートル以上の歩道」のように数値で書く。
- 主体を禁止する案は最後の手段にする。`;
app.post("/api/draft", async (c) => {
  const body = await c.req.json();
  const articles = ArticleInputs.parse(body.articles) as ArticleInput[];
  const goal = z.string().min(2).max(400).parse(body.goal);
  const provider = pickProvider(body.provider);
  const job = startJob("draft", async (log) => {
    log("AI が改正の文案を作っています");
    const r = await provider.generate({
      system: DRAFT_SYSTEM, user: `【目的】${goal}\n\n【現行の条文】\n${formatArticles(articles)}`,
      schema: z.toJSONSchema(DraftOnly, { target: "draft-7", reused: "ref" }) as Record<string, unknown>, label: "draft", timeoutMs: 180000,
    });
    const draft = DraftOnly.parse(r.json);
    const applied = applyAmendments(articles, draft.amendments);
    return { draft, newArticles: applied.articles, errors: applied.errors, model: r.model };
  });
  return c.json({ jobId: job.id });
});

// ---- 都市スケール（区内の全道路に条文を当てる） ----
app.get("/api/city/summary", (c) => c.json(city.summary));
app.post("/api/city/reload", (c) => { city = loadCity(DATA); return c.json(city.summary); });
app.get("/api/city/links", (c) => c.json(city.ready ? cityLinksForMap(city) : []));
app.post("/api/city/screen", async (c) => {
  if (!city.ready) return c.json({ error: "都市データがまだない", summary: city.summary }, 409);
  const body = await c.req.json();
  const spec = RuleSpec.parse(body.spec);
  const behavior = body.behavior ? BehaviorAssumptions.parse(body.behavior) : DEFAULT_BEHAVIOR;
  return c.json(screenCity(city, spec, baseline, behavior));
});
/** 区内の道路区間の片側を横断面にし、沿道の建物から推計した交通量でシミュレーションする */
app.post("/api/city/simulate", async (c) => {
  const body = await c.req.json();
  const spec = RuleSpec.parse(body.spec);
  const section = citySection(city, String(body.linkId), body.side === "right" ? "right" : "left");
  if (!section) return c.json({ error: "区間が見つからないか歩道がない" }, 400);
  const d = city.demand.get(String(body.linkId));
  const ped = ((body.side === "right" ? d?.pedRight : d?.pedLeft) ?? 0) * city.assumptions.pedScale;
  const flows = structuredClone(DEFAULT_DEMAND.flows);
  const k = ped / (DEFAULT_DEMAND.flows.pedestrian?.flowPerHour ?? 2800);
  for (const m of ["pedestrian", "bicycle", "escooter"] as const) flows[m] = { ...flows[m]!, flowPerHour: (flows[m]?.flowPerHour ?? 0) * k };
  // 配送ロボットはスクリーニングと同じ式（沿道の配送件数から）。監査 C-4
  const link = city.links.find((l) => l.id === String(body.linkId));
  flows.delivery_robot = { flowPerHour: link ? robotFlowPerHour(d, link, city.assumptions) : 0, forwardShare: 1 };
  const demand = { flows };
  const job = startJob("city-simulate", async (log) => {
    log(`${section.name} を、沿道の建物から推計した交通量（歩行者 ${Math.round(ped)} 人/時）でシミュレーション中`);
    return { section, demand, result: await simulate(spec, section, body.seedOffset ?? 1, body.simConfig, { demand }) };
  });
  return c.json({ jobId: job.id });
});

app.get("/api/jobs/:id", (c) => {
  const job = jobs.get(c.req.param("id"));
  return job ? c.json(job) : c.json({ error: "not found" }, 404);
});

const port = Number(process.env.PORT ?? 8787);
if (process.env.NODE_ENV !== "test") {
  serve({ fetch: app.fetch, port, hostname: "127.0.0.1" });
  console.log(`[pls-server] http://127.0.0.1:${port}  既定の LLM: ${providers[DEFAULT_PROVIDER].label}`);
}
export { app };
