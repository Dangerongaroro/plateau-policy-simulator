import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolveRules } from "../src/rules.ts";
import { defaultBehavior } from "../src/index.ts";

const spec = JSON.parse(readFileSync(new URL("../../../data/baseline/current-law.rulespec.json", import.meta.url), "utf8"));
const sec = (sw: number) => ({ id: "t", name: "t", lengthM: 100, zones: [{ zone: "sidewalk", widthM: sw }, { zone: "roadway", widthM: 6 }], lanes: 2, signs: ["bicycle_sidewalk_ok"], speedLimitKmh: 40, source: "test" }) as any;

describe("幅の条件（min_width）", () => {
  it("歩道の有効幅が条件以上のときだけ通れる", () => {
    const s = structuredClone(spec);
    s.mobilities.bicycle.zones.sidewalk.access.value = "conditional";
    s.mobilities.bicycle.zones.sidewalk.conditions = [{ type: "min_width", zone: "sidewalk", minWidthM: 3 }];
    expect(resolveRules(s, sec(2.5), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(false);
    expect(resolveRules(s, sec(3.5), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(true);
  });
});
