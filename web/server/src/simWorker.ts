// シミュレーションを別スレッドで回す（サーバの応答を止めないため）。
// 1 回の依頼で 1 シードだけ回し、シードをスレッドに分けて並列に回す（10 シードで約 4 倍速。集計は同じなので数値も同じ）。
import { parentPort } from "node:worker_threads";
import { Simulation, defaultBehavior, isResolved, resolveRules } from "@pls/sim";
import type { BehaviorAssumptions, Demand, MetricConfig, RoadSection, RuleSpec, SimConfig } from "@pls/schema";

export interface SeedTask {
  rules: RuleSpec; section: RoadSection; demand: Demand; behavior: BehaviorAssumptions | null;
  metricCfg: Partial<MetricConfig>; simCfg: SimConfig; seed: number;
}

parentPort!.on("message", (msg: { id: number; task: SeedTask }) => {
  try {
    const t = msg.task;
    const resolved = isResolved(t.rules) ? t.rules : resolveRules(t.rules, t.section, t.behavior ?? defaultBehavior());
    const raw = new Simulation(resolved, t.section, t.demand, null, t.metricCfg, t.simCfg, t.seed).runToEnd();
    parentPort!.postMessage({ id: msg.id, result: raw });
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: (e as Error).message });
  }
});
