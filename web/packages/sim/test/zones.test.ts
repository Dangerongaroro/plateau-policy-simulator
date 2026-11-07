import { describe, expect, it } from "vitest";
import { Simulation, makeResolvedRules } from "../src/index.ts";
import { SECTION, SECTION_LANE, demandOf, runWatching } from "./helpers.ts";
import type { RoadSection } from "@pls/schema";

const CFG = { warmUpS: 30, durationS: 300 };
const run = (rules: ReturnType<typeof makeResolvedRules>, sec: RoadSection, demand = DEMAND, seed = 1) =>
  new Simulation(rules, sec, demand, null, undefined, CFG, seed);

function rulesWith(compliance: number, sec: RoadSection = SECTION) {
  return makeResolvedRules({
    section: sec,
    mobilities: {
      pedestrian: { allowed: ["sidewalk"], compliance },
      // 自転車・キックボードは歩道を走ってはいけない規則。違反する人は歩道へ
      bicycle: { allowed: ["bike_lane", "roadway"], compliance, violationZone: "sidewalk" },
      escooter: { allowed: ["bike_lane", "roadway"], compliance, violationZone: "sidewalk", vehicleCapKmh: 20 },
      car: { allowed: ["roadway"], compliance },
    },
  });
}
const DEMAND = demandOf({ pedestrian: 1500, bicycle: 600, escooter: 300, car: 600 });

describe("区画の選び方", () => {
  it("compliance=1 なら違反区画を走る主体がいない", () => {
    for (const sec of [SECTION, SECTION_LANE]) {
      let violations = 0;
      const r = runWatching(run(rulesWith(1, sec), sec, DEMAND, 11), (s) => {
        for (const a of s.agents) if (a.violating) violations++;
      });
      expect(violations).toBe(0);
      expect(r.metrics.violation_share).toBe(0);
    }
  });

  it("compliance=0.5 なら violation_share はおおむね 0.5", () => {
    const shares = [1, 2, 3].map((seed) => run(rulesWith(0.5), SECTION, DEMAND, seed).runToEnd().metrics.violation_share);
    const mean = shares.reduce((s, x) => s + x, 0) / shares.length;
    expect(mean).toBeGreaterThan(0.35);
    expect(mean).toBeLessThan(0.65);
  });

  it("自転車の歩道通行を許さない規則では、compliance=1 の自転車は歩道に入らない", () => {
    for (const sec of [SECTION, SECTION_LANE]) {
      let bikes = 0;
      let onSidewalk = 0;
      runWatching(run(rulesWith(1, sec), sec, DEMAND, 5), (s) => {
        for (const a of s.agents) {
          if (a.mobility !== "bicycle") continue;
          bikes++;
          if (a.zone === "sidewalk" || a.zone === "sidewalk_bike" || a.y < 4.5) onSidewalk++;
          if (sec === SECTION_LANE) expect(a.zone).toBe("bike_lane");
        }
      });
      expect(bikes).toBeGreaterThan(0);
      expect(onSidewalk).toBe(0);
    }
  });

  it("歩道通行だけを許す規則なら自転車は歩道を選び、区画の上限速度を守る", () => {
    const rules = makeResolvedRules({
      section: SECTION,
      mobilities: { pedestrian: { allowed: ["sidewalk"] }, bicycle: { allowed: ["sidewalk"], zoneCapKmh: { sidewalk: 10 } } },
    });
    let maxV = 0;
    runWatching(run(rules, SECTION, demandOf({ pedestrian: 1000, bicycle: 600 }), 2), (s) => {
      for (const a of s.agents)
        if (a.mobility === "bicycle") {
          expect(a.zone).toBe("sidewalk");
          maxV = Math.max(maxV, Math.hypot(a.vx, a.vy));
        }
    });
    expect(maxV * 3.6).toBeLessThanOrEqual(10 + 1e-9);
  });

  it("禁止（present=false）の主体は出さず、需要の一部が移り、served_demand_ratio に出る", () => {
    const rules = rulesWith(1);
    rules.mobilities.escooter.present = false;
    rules.demandShift = { escooter: { bicycle: 0.5 } };
    const demand = demandOf({ bicycle: 200, escooter: 200 });
    const sim = run(rules, SECTION, demand, 1);
    expect(sim.agents.some((a) => a.mobility === "escooter")).toBe(false);
    expect(sim.agents.some((a) => a.mobility === "bicycle")).toBe(true);
    // 400 のうち 自転車 200 + 移った 100 = 300 が通れた
    // 転換で需要の 75% まで減り、さらに詰まりで実際に通れる量が減る
    const r = sim.runToEnd().metrics.served_demand_ratio;
    expect(r).toBeLessThanOrEqual(0.75 + 1e-9);
    expect(r).toBeGreaterThan(0.4);
  });
});
