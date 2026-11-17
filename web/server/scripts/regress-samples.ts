// 回帰の確認: デモの結果（区内と通りのシミュレーション）を JSON に書き出す。規則を変えない限り、変更の前後で同じになるはず。
// 使い方: npx tsx scripts/regress-samples.ts <出力先.json> [デモの id ...]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec, SimConfig, type Demand, type RoadSection, type ScenarioResult } from "@pls/schema";
import { aggregate, seedFor, withDefaults } from "@pls/sim";
import { loadCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../src/defaults.ts";
import { runAmendment } from "../src/run.ts";
import { SimPool } from "../src/simPool.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = join(WEB, "data");
const out = process.argv[2];
const ids = process.argv.slice(3).length ? process.argv.slice(3) : ["bike-sidewalk-3m", "bike-sidewalk-3m-6kmh"];
const baseArticles = JSON.parse(readFileSync(join(DATA, "baseline/current-law.articles.json"), "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(join(DATA, "baseline/current-law.rulespec.json"), "utf8")));
const city = loadCity(DATA);
const pool = new SimPool();
const simulate = async (spec: RuleSpec, section: RoadSection, demand: Demand): Promise<ScenarioResult> => {
  const simCfg = withDefaults(SimConfig.parse({ seeds: 20, seedOffset: 1 }));
  const seeds = Array.from({ length: simCfg.seeds }, (_, i) => seedFor(i, simCfg.seedOffset));
  const runs = await Promise.all(seeds.map((seed) => pool.run({ rules: spec, section, demand, behavior: DEFAULT_BEHAVIOR, metricCfg: DEFAULT_METRIC_CONFIG, simCfg, seed })));
  return aggregate(runs, simCfg, seeds) as ScenarioResult;
};
const res: Record<string, unknown> = {};
for (const id of ids) {
  const s = JSON.parse(readFileSync(join(DATA, `samples/${id}.json`), "utf8"));
  const r = await runAmendment({
    provider: null as never, interpreter: null as never, city, baseArticles, newArticles: s.newArticles,
    behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND, simulate, onStage: () => undefined, fixed: s.fixed, street: s.street,
  });
  res[id] = { summary: r.summary, city: r.city };
  console.log(id, JSON.stringify({ corners: r.summary.city.corners, riskUp: r.summary.city.riskUp, riskDown: r.summary.city.riskDown, street: r.summary.street?.name, m: r.summary.street?.metrics.corner_conflict }));
}
await pool.close();
writeFileSync(out, JSON.stringify(res, null, 1));
process.exit(0);
