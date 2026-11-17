import { describe, expect, it } from "vitest";
import { Simulation, defaultBehavior, defaultDemand, runScenario } from "../src/index.ts";
import { SECTION, loadFixture } from "./helpers.ts";

const SHORT = { warmUpS: 10, durationS: 60 };
const sim = (seed: number) => new Simulation(loadFixture(), SECTION, defaultDemand(), defaultBehavior(), undefined, SHORT, seed);

describe("決定性", () => {
  it("同じシードなら同じ結果、違うシードなら違う結果", () => {
    const a = sim(7).runToEnd();
    expect(sim(7).runToEnd()).toEqual(a);
    expect(sim(8).runToEnd()).not.toEqual(a);
  });

  it("描画用の主体の状態も同じ列になる", () => {
    const s1 = sim(3);
    const s2 = sim(3);
    for (let i = 0; i < 200; i++) {
      s1.step();
      s2.step();
    }
    expect(s2.agents).toEqual(s1.agents);
    expect(s1.time).toBeCloseTo(10, 9);
    expect(s1.measuring).toBe(true);
    expect(s1.finished).toBe(false);
  });

  it("runScenario も同じ入力なら同じ結果。seedOffset を変えると変わる", () => {
    const cfg = { ...SHORT, seeds: 3 };
    const r1 = runScenario(loadFixture(), SECTION, defaultDemand(), defaultBehavior(), undefined, cfg);
    const r2 = runScenario(loadFixture(), SECTION, defaultDemand(), defaultBehavior(), undefined, cfg);
    const r3 = runScenario(loadFixture(), SECTION, defaultDemand(), defaultBehavior(), undefined, { ...cfg, seedOffset: 1001 });
    expect(r2).toEqual(r1);
    expect(r3.metrics).not.toEqual(r1.metrics);
    for (const v of Object.values(r1.metrics)) expect(v.ci95).toBeGreaterThanOrEqual(0);
  });
});
