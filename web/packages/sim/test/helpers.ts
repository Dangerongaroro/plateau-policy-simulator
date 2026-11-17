import type { Demand, Mobility, RoadSection, RuleSpec, SectionZone, SignType } from "@pls/schema";
import { MOBILITIES } from "@pls/schema";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Simulation } from "../src/index.ts";

/** 丸の内の幹線道路の片側を想定した仮の区間（歩道 4.5m・車道 9.0m・2 車線・長さ 200m・40km/h） */
export function section(zones: SectionZone[] = [{ zone: "sidewalk", widthM: 4.5 }, { zone: "roadway", widthM: 9.0 }], signs: SignType[] = [], lanes = 2): RoadSection {
  return { id: "test-marunouchi", name: "テスト区間", lengthM: 200, zones, lanes, signs, speedLimitKmh: 40, source: "テスト用の手入力" };
}
export const SECTION = section();
/** 車道の左端 1.5m を自転車専用通行帯にした区間 */
export const SECTION_LANE = section([
  { zone: "sidewalk", widthM: 4.5 },
  { zone: "bike_lane", widthM: 1.5 },
  { zone: "roadway", widthM: 7.5 },
], ["bike_lane_designated"]);

/** 手書きの v2 RuleSpec（test/fixtures/rulespec-v2-escooter.json） */
export function loadFixture(): RuleSpec {
  const p = fileURLToPath(new URL("./fixtures/rulespec-v2-escooter.json", import.meta.url));
  return JSON.parse(readFileSync(p, "utf8")) as RuleSpec;
}

export function demandOf(perHour: Partial<Record<Mobility, number>>): Demand {
  const flows = {} as Demand["flows"];
  for (const m of MOBILITIES) flows[m] = { flowPerHour: perHour[m] ?? 0, forwardShare: m === "pedestrian" ? 0.5 : 1 };
  return { flows };
}

/** 毎ステップ fn を呼びながら最後まで回す */
export function runWatching(sim: Simulation, fn: (sim: Simulation) => void) {
  while (!sim.finished) {
    sim.step();
    fn(sim);
  }
  return sim.result();
}
