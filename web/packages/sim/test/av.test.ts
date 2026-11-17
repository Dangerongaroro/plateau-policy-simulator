import { describe, expect, it } from "vitest";
import { Simulation, makeResolvedRules } from "../src/index.ts";
import { SECTION, demandOf, runWatching } from "./helpers.ts";

const CFG = { warmUpS: 30, durationS: 600 };

function rules(carCompliance: number) {
  return makeResolvedRules({
    section: SECTION,
    mobilities: {
      pedestrian: { allowed: ["sidewalk"] },
      bicycle: { allowed: ["roadway"] },
      escooter: { allowed: ["roadway"] },
      car: { allowed: ["roadway"], compliance: carCompliance, speedingRate: 0.3 },
      av_l4: { allowed: ["roadway"], vehicleCapKmh: 30 },
    },
    carPassing: { minLateralClearanceM: 1.5, slowWhenCloseKmh: null },
  });
}
const sim = (r: ReturnType<typeof rules>, d: ReturnType<typeof demandOf>, seed: number) =>
  new Simulation(r, SECTION, d, null, undefined, CFG, seed);

describe("自動運転車", () => {
  it("最高速度を超えず、側方間隔 1.5m の規則のもとで 1m 未満の追い越しが 0", () => {
    const demand = demandOf({ pedestrian: 500, bicycle: 500, escooter: 200, car: 600, av_l4: 600 });
    let humanClose = 0;
    for (const seed of [1, 2, 3]) {
      let maxAv = 0;
      const r = runWatching(sim(rules(0), demand, seed), (s) => {
        for (const a of s.agents) if (a.mobility === "av_l4") maxAv = Math.max(maxAv, a.vx);
      });
      expect(r.perMobility.av_l4?.count ?? 0).toBeGreaterThan(0);
      expect(maxAv * 3.6).toBeLessThanOrEqual(30 + 1e-9);
      expect(r.counts.closePassBy.av_l4).toBe(0);
      humanClose += r.counts.closePassBy.car;
    }
    // 対照: 規則を守らない人の車は 1m 未満で追い越す
    expect(humanClose).toBeGreaterThan(0);
  });

  it("人の車も compliance=1 なら 1.5m 規則で近接追い越しが大きく減る", () => {
    const demand = demandOf({ bicycle: 500, escooter: 200, car: 900 });
    const loose = sim(rules(0), demand, 4).runToEnd();
    const strict = sim(rules(1), demand, 4).runToEnd();
    expect(strict.counts.closePassBy.car).toBeLessThan(loose.counts.closePassBy.car * 0.2);
  });
});
