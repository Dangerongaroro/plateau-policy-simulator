import { describe, expect, it } from "vitest";
import { Simulation, makeResolvedRules } from "../src/index.ts";
import { SECTION, demandOf } from "./helpers.ts";

// 監査 M-1: 歩道に詰まって遅くなっても、区間を通る量が需要どおりに保たれるか
describe("流量の保存（台数の補正）", () => {
  const rules = makeResolvedRules({
    section: SECTION,
    mobilities: {
      pedestrian: { allowed: ["sidewalk"] },
      bicycle: { allowed: ["sidewalk"], zoneCapKmh: { sidewalk: 6 } },
    },
  });
  it("自転車を歩道 6km/h に閉じ込めても、通れる量は需要の 8 割以上", () => {
    const sim = new Simulation(rules, SECTION, demandOf({ pedestrian: 1500, bicycle: 600 }), null, undefined, { warmUpS: 60, durationS: 300 }, 3);
    const r = sim.runToEnd();
    expect(r.warnings.some((w) => w.includes("台数を実速度"))).toBe(true);
    expect(r.metrics.served_demand_ratio).toBeGreaterThan(0.8);
  });
  it("全区画を禁止された主体は出ず、禁止と同じに扱われる（監査 M-2）", () => {
    const none = makeResolvedRules({
      section: SECTION,
      mobilities: { pedestrian: { allowed: ["sidewalk"] }, bicycle: { allowed: [] } },
    });
    const sim = new Simulation(none, SECTION, demandOf({ pedestrian: 1500, bicycle: 600 }), null, undefined, { warmUpS: 30, durationS: 120 }, 1);
    expect(sim.agents.some((a) => a.mobility === "bicycle")).toBe(false);
    const r = sim.runToEnd();
    expect(r.warnings.some((w) => w.includes("禁止と同じ"))).toBe(true);
  });
});
