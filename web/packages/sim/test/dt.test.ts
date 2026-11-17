import { describe, expect, it } from "vitest";
import { makeResolvedRules, runScenario } from "../src/index.ts";
import { SECTION, demandOf } from "./helpers.ts";

const DEMAND = demandOf({ pedestrian: 2800, bicycle: 300, escooter: 120, car: 900 });

function rules(bikesOnSidewalk: boolean) {
  const zones = bikesOnSidewalk ? (["sidewalk"] as const) : (["roadway"] as const);
  return makeResolvedRules({
    section: SECTION,
    mobilities: {
      pedestrian: { allowed: ["sidewalk"] },
      bicycle: { allowed: [...zones] },
      escooter: { allowed: [...zones] },
      car: { allowed: ["roadway"] },
    },
  });
}

describe("時間刻みを半分にしても結論が変わらない", () => {
  it("自転車が歩道を走る/走らないの ped_conflict_near_miss の大小が dt=0.05 と 0.025 で同じ", () => {
    const out: Record<string, number> = {};
    for (const dt of [0.05, 0.025]) {
      for (const sw of [true, false]) {
        const r = runScenario(rules(sw), SECTION, DEMAND, null, undefined, { dt, seeds: 3, warmUpS: 30, durationS: 300 });
        out[`${dt}-${sw}`] = r.metrics.ped_conflict_near_miss.mean;
      }
    }
    expect(out["0.05-true"]).toBeGreaterThan(out["0.05-false"]);
    expect(out["0.025-true"]).toBeGreaterThan(out["0.025-false"]);
  }, 60_000);
});
