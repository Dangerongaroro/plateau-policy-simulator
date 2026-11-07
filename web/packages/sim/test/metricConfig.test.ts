import { describe, expect, it } from "vitest";
import { Simulation, makeResolvedRules } from "../src/index.ts";
import { SECTION, demandOf } from "./helpers.ts";

describe("判定閾値（MetricConfig）", () => {
  it("近接追い越しの閾値を広げると件数は減らない", () => {
    const rules = makeResolvedRules({
      section: SECTION,
      mobilities: { bicycle: { allowed: ["roadway"] }, car: { allowed: ["roadway"] } },
    });
    const d = demandOf({ bicycle: 500, car: 900 });
    const cfg = { warmUpS: 20, durationS: 300 };
    const narrow = new Simulation(rules, SECTION, d, null, { closePassM: 0.5 }, cfg, 1).runToEnd();
    const wide = new Simulation(rules, SECTION, d, null, { closePassM: 1.5 }, cfg, 1).runToEnd();
    const n = narrow.counts.closePassSame + narrow.counts.closePassAdjacent;
    const w = wide.counts.closePassSame + wide.counts.closePassAdjacent;
    expect(w).toBeGreaterThanOrEqual(n);
    expect(w).toBeGreaterThan(0);
  });
});
