// 目標から条文の案を探す（逆向きの仕組み）。結果は data/inverse/explore.json（Git に入れる。1MB 未満）。
//   1. 候補を組み合わせる（RuleSpec の今の型で表せる範囲。draft.ts の enumerateKnobs）
//   2. 全候補を区内のスクリーニングで評価する（別スレッドで並列）
//   3. パレート最適の案を残し、目標ごとに並べる
//   4. 数案を通りのシミュレーション（20 回）で確かめる（run.ts の runAmendment。見本と同じ流れ）。
//      目標ごとの並びの上位（すべての速さで 6 件まで）と、「時速6km以上に限る」並び（画面の既定）の上位 3 件ずつ
//   5. --ai のときだけ、確かめた案の条文を claude CLI（Opus 5.5）で 1 回ずつ読み返す。新しく読み返すのは 1 回の実行で 6 件まで。
//      結果は data/inverse/ai-readback.json に残し、次からは使い回す。見本と同じ条文の案は、見本の AI の読み取り（Opus 5.5）で照合する
// 使い方: npx tsx scripts/build-inverse.ts [--ai]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { RuleSpec, SimConfig, type Condition, type Demand, type RoadSection, type ScenarioResult } from "@pls/schema";
import { aggregate, seedFor, withDefaults } from "@pls/sim";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../src/defaults.ts";
import { Interpreter } from "../src/interpret.ts";
import { ClaudeCliProvider } from "../src/llm/claudeCli.ts";
import { runAmendment } from "../src/run.ts";
import { SimPool } from "../src/simPool.ts";
import { articleMap, changedPathsOf, checkDraft, draftArticles, draftSpec, enumerateKnobs, keyPoints, knobsId, parseKnobsId, planName } from "../src/inverse/draft.ts";
import { cityMetrics, GOALS, isRealistic, OBJECTIVES, objectiveVector, paretoFront, rankForGoal, type CityMetrics } from "../src/inverse/explore.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = join(WEB, "data");
const OUT = join(DATA, "inverse");
const AI_FILE = join(OUT, "ai-readback.json");
const useAi = process.argv.includes("--ai");
const MAX_VERIFY = 6;
/** 「時速6km以上に限る」並びで、通りでも確かめる上位の数 */
const TOP_REALISTIC = 3;
/** 1 回の実行で新しく AI に読み返させる上限 */
const MAX_AI_NEW = 6;

const baseArticles = JSON.parse(readFileSync(join(DATA, "baseline/current-law.articles.json"), "utf8"));
const goldRaw = JSON.parse(readFileSync(join(DATA, "baseline/current-law.rulespec.json"), "utf8"));
const gold = RuleSpec.parse(goldRaw);
const samples = ["bike-sidewalk-3m", "bike-sidewalk-3m-6kmh"].map((id) => JSON.parse(readFileSync(join(DATA, `samples/${id}.json`), "utf8")));
mkdirSync(OUT, { recursive: true });

// ---- 1・2. 候補の評価（並列） ----
const t0 = Date.now();
const knobs = enumerateKnobs();
const ids = knobs.map(knobsId);
const nWorkers = Math.max(1, Math.min(8, availableParallelism() - 2));
const metrics = new Map<string, CityMetrics>();
await new Promise<void>((resolve, reject) => {
  const queue = [...ids];
  let alive = nWorkers;
  for (let i = 0; i < nWorkers; i++) {
    const w = new Worker(new URL("../src/inverse/worker.mjs", import.meta.url), { workerData: { dataDir: DATA, baseline: goldRaw } });
    const next = () => { const id = queue.shift(); if (id) w.postMessage({ id }); else { void w.terminate(); if (--alive === 0) resolve(); } };
    w.on("message", (m: { ready?: boolean; id?: string; metrics?: CityMetrics; error?: string }) => {
      if (m.error) { reject(new Error(m.error)); return; }
      if (m.id && m.metrics) { metrics.set(m.id, m.metrics); if (metrics.size % 20 === 0) console.log(`  評価 ${metrics.size}/${ids.length}`); }
      next();
    });
    w.on("error", reject);
  }
});
const screenSec = (Date.now() - t0) / 1000;
console.log(`候補 ${ids.length} 件を ${screenSec.toFixed(1)} 秒で評価（${nWorkers} スレッド）`);

// 現行法と見本の位置（同じ物差しで）
const city = loadCity(DATA);
const before = screenCity(city, gold, gold, DEFAULT_BEHAVIOR);
const base = cityMetrics(city, gold, gold, DEFAULT_BEHAVIOR, before);
const sampleRows = samples.map((s) => {
  const same = ids.find((id) => articleMap(draftArticles(baseArticles, parseKnobsId(id)!).newArticles) === articleMap(s.newArticles)) ?? null;
  return { id: s.id as string, title: s.title as string, metrics: cityMetrics(city, s.fixed.amended, gold, DEFAULT_BEHAVIOR, before), candidateId: same };
});

// ---- 3. パレート最適と目標 ----
const items = ids.map((id, i) => ({ id, knobs: knobs[i], metrics: metrics.get(id)! }));
const front = paretoFront(items);
const frontList = items.filter((x) => front.has(x));
const realFront = frontList.filter((x) => isRealistic(x.metrics));
const goals = GOALS.map((g) => ({
  ...g,
  ranking: rankForGoal(g.id, frontList, base).slice(0, 5).map((x) => x.id),
  /** 時速6km以上（徐行のままを含む）の案だけの並び。画面の既定 */
  rankingMin6: rankForGoal(g.id, realFront, base).slice(0, 5).map((x) => x.id),
}));
console.log(`パレート最適 ${front.size} 件`, goals.map((g) => `${g.id}: ${g.ranking.slice(0, 3).join(", ")}（時速6km以上: ${g.rankingMin6.slice(0, 3).join(", ")}）`).join(" / "));

// 書き起こす案: パレート最適の案・見本と同じ案
const draftIds = new Set([...frontList.map((x) => x.id), ...sampleRows.map((s) => s.candidateId).filter((x): x is string => !!x)]);
const drafts = new Map<string, { planName: string; points: string[]; rows: ReturnType<typeof draftArticles>["rows"]; check: ReturnType<typeof checkDraft> }>();
for (const id of draftIds) {
  const k = parseKnobsId(id)!;
  const d = draftArticles(baseArticles, k);
  const check = checkDraft(baseArticles, gold, k, d);
  if (!check.ok) throw new Error(`${id}: 条文と RuleSpec の対応の検査に通らない ${JSON.stringify(check.issues.slice(0, 3))}`);
  drafts.set(id, { planName: planName(k), points: keyPoints(k), rows: d.rows, check: { ...check, issues: [] } });
}

// ---- 4. 通りのシミュレーション（20 回）で確かめる案 ----
const verify: string[] = [];
for (let depth = 0; verify.length < MAX_VERIFY && depth < 5; depth++)
  for (const g of goals) { const id = g.ranking[depth]; if (id && !verify.includes(id) && verify.length < MAX_VERIFY) verify.push(id); }
for (let depth = 0; depth < TOP_REALISTIC; depth++)
  for (const g of goals) { const id = g.rankingMin6[depth]; if (id && !verify.includes(id)) verify.push(id); }
const pool = new SimPool();
const simulate = async (spec: RuleSpec, section: RoadSection, demand: Demand): Promise<ScenarioResult> => {
  const simCfg = withDefaults(SimConfig.parse({ seeds: 20, seedOffset: 1 }));
  const seeds = Array.from({ length: simCfg.seeds }, (_, i) => seedFor(i, simCfg.seedOffset));
  const runs = await Promise.all(seeds.map((seed) => pool.run({ rules: spec, section, demand, behavior: DEFAULT_BEHAVIOR, metricCfg: DEFAULT_METRIC_CONFIG, simCfg, seed })));
  return aggregate(runs, simCfg, seeds) as ScenarioResult;
};
const KEEP = ["ped_conflict_near_miss", "ped_conflict_severe", "corner_conflict", "micro_car_near_miss", "ped_speed_ratio", "served_demand_ratio"];
const streets = new Map<string, unknown>();
const t1 = Date.now();
for (const id of verify) {
  const k = parseKnobsId(id)!;
  const spec = draftSpec(gold, k);
  const r = await runAmendment({
    provider: null as never, interpreter: null as never, city, baseArticles, newArticles: draftArticles(baseArticles, k).newArticles,
    behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND, simulate, onStage: () => undefined,
    fixed: { base: gold, amended: spec, changedPaths: changedPathsOf(gold, spec) },
  });
  const s = r.summary.street;
  streets.set(id, s ? { name: s.name, side: s.side, metrics: Object.fromEntries(Object.entries(s.metrics).filter(([key]) => KEEP.includes(key))) } : null);
  console.log(`  通り ${id}: ${s?.name ?? "（なし）"}`);
}
await pool.close();
const streetSec = (Date.now() - t1) / 1000;

// ---- 5. AI の読み返し（最大 6 件。claude CLI の Opus 5.5。追加の API 課金なし） ----
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);
const aiCache: Record<string, any> = existsSync(AI_FILE) ? JSON.parse(readFileSync(AI_FILE, "utf8")) : {};
const fmtCond = (cs: Condition[]) => {
  const w = cs.filter((c) => c.type === "min_width").map((c) => (c as { minWidthM: number }).minWidthM);
  const sign = cs.some((c) => c.type === "signage");
  return [sign ? "標識" : null, ...w.map((x) => `幅${x}m以上`)].filter(Boolean).join("・") || "なし";
};
function expectItems(spec: RuleSpec) {
  const out: { label: string; value: string }[] = [];
  for (const [m, name] of [["bicycle", "自転車"], ["escooter_sidewalk", "キックボード（歩道モード）"]] as const) {
    const z = spec.mobilities[m].zones.sidewalk;
    out.push({ label: `${name}が歩道を通れるか`, value: z.access.value === "allowed" ? "どこでも" : z.access.value === "conditional" ? `条件つき（${fmtCond(z.conditions)}）` : "通れない" });
    out.push({ label: `${name}の歩道での速さの上限`, value: z.speedLimitKmh.value == null ? "数値なし（徐行）" : `時速${z.speedLimitKmh.value}km` });
  }
  return out;
}
const sameMetrics = (a: CityMetrics, b: CityMetrics) => OBJECTIVES.every((k) => objectiveVector(a)[k] === objectiveVector(b)[k]) && JSON.stringify(a.km) === JSON.stringify(b.km);
const ai = new Map<string, unknown>();
let aiAvailable: boolean | null = null;
let aiNew = 0;
const provider = new ClaudeCliProvider();
const interp = new Interpreter(join(DATA, "cache", "interpret"), gold);
interp.baselineArticles = baseArticles;
for (const id of verify) {
  const k = parseKnobsId(id)!;
  const newArticles = draftArticles(baseArticles, k).newArticles;
  const h = hash(newArticles);
  if (aiCache[id]?.hash === h) { ai.set(id, aiCache[id].result); continue; }
  // 見本と同じ条文の案は、見本を作ったときの AI の読み取り（Opus 5.5）で照合する（新たに AI は呼ばない）
  const smp = samples.find((x) => articleMap(x.newArticles) === articleMap(newArticles));
  if (smp) {
    const amended = RuleSpec.parse(smp.fixed.amended);
    const exp = expectItems(draftSpec(gold, k)), got = expectItems(amended);
    const items = exp.map((e, i) => ({ label: e.label, expected: e.value, got: got[i].value, match: e.value === got[i].value }));
    const n = samples.indexOf(smp) + 1;
    const result = { status: "done", model: smp.meta?.model ?? "claude-opus-5-5", valid: true, items, match: items.every((x) => x.match),
      sameMetrics: sameMetrics(cityMetrics(city, amended, gold, DEFAULT_BEHAVIOR, before), metrics.get(id)!), message: `見本${n}と同じ条文なので、見本${n}を作ったときのAIの読み取りで照合しました。` };
    ai.set(id, result); aiCache[id] = { hash: h, result };
    writeFileSync(AI_FILE, JSON.stringify(aiCache, null, 1));
    continue;
  }
  if (!useAi) { ai.set(id, { status: "not_run" }); continue; }
  if (aiNew >= MAX_AI_NEW) { ai.set(id, { status: "not_run", message: `1回の実行で新しく読み返すのは${MAX_AI_NEW}件までにしているため、未実施です。` }); continue; }
  aiAvailable ??= (await provider.status()).available;
  if (!aiAvailable) { ai.set(id, { status: "not_run", message: "claude CLI が使えなかったため、AI による読み返しはしていません。" }); continue; }
  const ta = Date.now();
  aiNew++;
  try {
    const out = await interp.interpretAmendment(provider, baseArticles, newArticles);
    const exp = expectItems(draftSpec(gold, k)), got = expectItems(out.doc.spec);
    const items = exp.map((e, i) => ({ label: e.label, expected: e.value, got: got[i].value, match: e.value === got[i].value }));
    const result = {
      status: "done", model: out.doc.meta.model, seconds: +((Date.now() - ta) / 1000).toFixed(1), valid: out.ok,
      items, match: items.every((x) => x.match),
      sameMetrics: sameMetrics(cityMetrics(city, out.doc.spec, gold, DEFAULT_BEHAVIOR, before), metrics.get(id)!),
    };
    ai.set(id, result);
    aiCache[id] = { hash: h, result };
    writeFileSync(AI_FILE, JSON.stringify(aiCache, null, 1));
    console.log(`  AI ${id}: ${result.match ? "ねらいどおり" : "食い違いあり"}（${result.seconds} 秒）`);
  } catch (e) {
    ai.set(id, { status: "error", message: (e as Error).message.slice(0, 200) });
    console.log(`  AI ${id}: 失敗 ${(e as Error).message.slice(0, 120)}`);
  }
}

// ---- 書き出し ----
const out = {
  version: 1, createdAt: new Date().toISOString(),
  counts: { screened: before.summary.screened, candidates: ids.length, pareto: front.size, drafted: drafts.size, verified: verify.length, aiChecked: [...ai.values()].filter((x: any) => x.status === "done").length },
  // AI の時間は、使い回した読み返しも含めて、読み返し 1 回ずつの時間の合計
  timings: { screenSec: +screenSec.toFixed(1), perCandidateSec: +(screenSec / ids.length).toFixed(2), streetSec: +streetSec.toFixed(1), aiSec: [...ai.values()].some((x: any) => x.seconds) ? +[...ai.values()].reduce((t: number, x: any) => t + (x.seconds ?? 0), 0).toFixed(1) : null },
  base, samples: sampleRows, goals,
  facts: {
    /** 歩道を開く案（通れる道が延びる案）のうち、止まりきれない角が現行法より増えない案の数 */
    openWithoutMoreCorners: items.filter((x) => x.metrics.convKm > 0 && x.metrics.corners.after <= base.corners.after).length,
    /** 歩道を開く案のうち、簡易危険度が上がる区間を出さない案の数 */
    openWithoutRiskUp: items.filter((x) => x.metrics.convKm > 0 && x.metrics.riskUp === 0 && x.metrics.slope.riskUp === 0).length,
    open: items.filter((x) => x.metrics.convKm > 0).length,
  },
  candidates: items.map((x) => ({
    id: x.id, knobs: x.knobs, metrics: x.metrics, pareto: front.has(x),
    ...(drafts.has(x.id) ? { draft: drafts.get(x.id) } : {}),
    ...(streets.has(x.id) ? { street: streets.get(x.id) } : {}),
    ...(ai.has(x.id) ? { ai: ai.get(x.id) } : {}),
    ...(sampleRows.find((s) => s.candidateId === x.id) ? { sampleId: sampleRows.find((s) => s.candidateId === x.id)!.id } : {}),
  })),
  verified: verify,
};
const s = JSON.stringify(out);
writeFileSync(join(OUT, "explore.json"), s);
console.log(`data/inverse/explore.json ${(s.length / 1024).toFixed(0)}KB`);
process.exit(0);
