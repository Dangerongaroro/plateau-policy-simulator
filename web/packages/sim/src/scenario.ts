// シード本数ぶん回して、平均と 95% 区間（t 分布）を出す。
import { METRIC_KEYS } from "@pls/schema";
import type {
  BehaviorAssumptions, Demand, MetricConfig, MetricKey, MetricStat, Mobility, RoadSection, RuleSpec, ScenarioResult, SimConfig,
} from "@pls/schema";
import { isResolved, resolveRules, type ResolvedRules } from "./rules.ts";
import { Simulation, losMode, withDefaults, type RawMetrics } from "./simulation.ts";
import { defaultBehavior } from "./params.ts";
import { meanCi95 } from "./stats.ts";

/** i 本目（0 始まり）の乱数シード = seedOffset + i */
export const seedFor = (i: number, seedOffset = 1) => seedOffset + i;

export type ScenarioResultEx = ScenarioResult & { warnings: string[] };

export function aggregate(runs: RawMetrics[], config: SimConfig, seeds?: number[]): ScenarioResultEx {
  const metrics = {} as Record<MetricKey, MetricStat>;
  for (const k of METRIC_KEYS) metrics[k] = meanCi95(runs.map((r) => r.metrics[k]));
  // サービス水準は全シードの標本を合わせた最頻値。区間幅は付けない（0）
  const hist = [0, 0, 0, 0, 0, 0];
  for (const r of runs) r.losHistogram.forEach((c, i) => (hist[i] += c));
  metrics.ped_los = { mean: losMode(hist), ci95: 0 };

  const perMobility: ScenarioResult["perMobility"] = {};
  const mobs = new Set<Mobility>();
  for (const r of runs) for (const m of Object.keys(r.perMobility) as Mobility[]) mobs.add(m);
  for (const m of mobs) {
    // その主体がいなかったシードは速度の平均から外す（台数は 0 として平均する）
    const has = runs.filter((r) => r.perMobility[m]);
    perMobility[m] = {
      speedKmh: meanCi95(has.map((r) => r.perMobility[m]!.speedKmh)),
      speedRatio: meanCi95(has.map((r) => r.perMobility[m]!.speedRatio)),
      count: runs.reduce((s, r) => s + (r.perMobility[m]?.count ?? 0), 0) / runs.length,
    };
  }
  const pairs = new Set<string>();
  for (const r of runs) for (const k of Object.keys(r.conflictsByPair)) pairs.add(k);
  const conflictsByPair: Record<string, MetricStat> = {};
  for (const k of [...pairs].sort()) conflictsByPair[k] = meanCi95(runs.map((r) => r.conflictsByPair[k] ?? 0));
  const warnings = [...new Set(runs.flatMap((r) => r.warnings))];
  const ignoredRules = [...new Set(runs.flatMap((r) => r.ignoredRules))];
  const perSeed = seeds ? runs.map((r, i) => ({ seed: seeds[i], metrics: { ...r.metrics } })) : undefined;
  return { metrics, perMobility, conflictsByPair, ignoredRules, config, warnings, perSeed };
}

export function runScenario(
  rules: RuleSpec | ResolvedRules,
  section: RoadSection,
  demand: Demand,
  behavior: BehaviorAssumptions | null,
  metricCfg?: Partial<MetricConfig>,
  simCfg?: Partial<SimConfig>,
): ScenarioResultEx {
  const config = withDefaults(simCfg);
  const extra: string[] = [];
  let resolved: ResolvedRules;
  if (isResolved(rules)) resolved = rules;
  else {
    if (!behavior) extra.push("行動の仮定が渡されなかったため、仮の既定値（defaultBehavior）を使った");
    resolved = resolveRules(rules, section, behavior ?? defaultBehavior());
  }
  const runs: RawMetrics[] = [];
  const seeds: number[] = [];
  for (let i = 0; i < config.seeds; i++) {
    const seed = seedFor(i, config.seedOffset);
    seeds.push(seed);
    runs.push(new Simulation(resolved, section, demand, null, metricCfg, config, seed).runToEnd());
  }
  const res = aggregate(runs, config, seeds);
  res.warnings.push(...extra);
  return res;
}
