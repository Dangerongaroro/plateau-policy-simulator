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

describe("絞り込みの条件（requirements、「〜に限る」）", () => {
  it("通れる場合でも、絞り込みをすべて満たさなければ通れない", async () => {
    const { resolveRules, defaultBehavior } = await import("../src/index.ts");
    const { readFileSync } = await import("node:fs");
    const spec = JSON.parse(readFileSync(new URL("../../../data/baseline/current-law.rulespec.json", import.meta.url), "utf8"));
    const z = spec.mobilities.bicycle.zones.sidewalk;
    z.requirements = [{ type: "min_width", zone: "sidewalk", minWidthM: 3 }];
    const sec = (w: number) => ({ id: "t", name: "t", lengthM: 100, zones: [{ zone: "sidewalk", widthM: w }, { zone: "roadway", widthM: 6 }], lanes: 2, signs: ["bicycle_sidewalk_ok"], speedLimitKmh: 40, source: "t" }) as any;
    expect(resolveRules(spec, sec(4), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(true);  // 標識あり・幅 4m
    expect(resolveRules(spec, sec(2.5), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(false); // 標識あり・幅 2.5m → 絞り込みで不可
  });
});

describe("号ごとの絞り込み（all_of）", () => {
  it("標識があり、かつ幅 3m 以上のときだけ通れる。ほかの条件（やむを得ないとき等）とは別の選択肢", async () => {
    const { resolveRules, defaultBehavior } = await import("../src/index.ts");
    const { readFileSync } = await import("node:fs");
    const spec = JSON.parse(readFileSync(new URL("../../../data/baseline/current-law.rulespec.json", import.meta.url), "utf8"));
    const z = spec.mobilities.bicycle.zones.sidewalk;
    z.conditions = [
      { type: "all_of", conditions: [{ type: "signage", sign: "bicycle_sidewalk_ok" }, { type: "min_width", zone: "sidewalk", minWidthM: 3 }] },
      { type: "rider_age", minAge: null, maxAge: 12 },
    ];
    const sec = (w: number, signs: string[]) => ({ id: "t", name: "t", lengthM: 100, zones: [{ zone: "sidewalk", widthM: w }, { zone: "roadway", widthM: 6 }], lanes: 2, signs, speedLimitKmh: 40, source: "t" }) as any;
    expect(resolveRules(spec, sec(4, ["bicycle_sidewalk_ok"]), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(true);
    expect(resolveRules(spec, sec(2.5, ["bicycle_sidewalk_ok"]), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(false);
    expect(resolveRules(spec, sec(4, []), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(false);
  });
});
