import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runScenario } from "@pls/sim";
import type { RuleSpec } from "@pls/schema";
import { loadCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../src/defaults.ts";
import { runAmendment } from "../src/run.ts";

const DATA = fileURLToPath(new URL("../../data/", import.meta.url));
const hasCity = existsSync(DATA + "city/roads.json");
const sample = existsSync(DATA + "samples/bike-sidewalk-3m.json") ? JSON.parse(readFileSync(DATA + "samples/bike-sidewalk-3m.json", "utf8")) : null;

// 都市データ（Git に入れていない）と見本がないときは飛ばす
describe.skipIf(!hasCity || !sample)("シミュレーション実行（見本・AI を呼ばない）", () => {
  it("改正前後の規則の差・区内の集計・通りの比較がそろう", async () => {
    const city = loadCity(DATA);
    const stages: string[] = [];
    const r = await runAmendment({
      provider: null as never, interpreter: null as never, city,
      baseArticles: [], newArticles: sample.newArticles, behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND,
      fixed: sample.fixed as { base: RuleSpec; amended: RuleSpec; changedPaths: string[] },
      simulate: async (spec, section, demand) => runScenario(spec, section, demand, DEFAULT_BEHAVIOR, DEFAULT_METRIC_CONFIG, { seeds: 3, durationS: 120, warmUpS: 30, seedOffset: 1 }) as never,
      onStage: (s) => stages.push(s),
    });
    expect(stages).toEqual(["city", "street", "summary"]);
    expect(r.summary.ruleChanges.some((c) => c.label.includes("通れる条件"))).toBe(true);
    expect(r.summary.city.changedLinks).toBeGreaterThan(0);
    expect(r.summary.city.sidewalkKm.bicycle.after).toBeGreaterThan(r.summary.city.sidewalkKm.bicycle.before);
    expect(r.summary.street?.metrics.ped_conflict_near_miss).toBeDefined();
    expect(r.city?.links.length).toBe(r.summary.city.screened);
  }, 120000);
});
