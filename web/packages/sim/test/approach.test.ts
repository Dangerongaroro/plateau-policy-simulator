// 交差点の手前の速さの規定（RuleSpec の cornerApproach、2026-11-15）: 角の手前の区間で減速し、角に着いたときの速さで止まれるかを判定する
import { describe, expect, it } from "vitest";
import type { RoadSection } from "@pls/schema";
import { APPROACH_DEFAULT_M, Simulation, makeResolvedRules, resolveRules, SLOW_CAP_MS } from "../src/index.ts";
import { SECTION, demandOf, loadFixture, runWatching } from "./helpers.ts";

const CFG = { warmUpS: 20, durationS: 300 };
const DEMAND = demandOf({ pedestrian: 800, bicycle: 400, car: 300 });
const corner = (sightM: number, crossPedPerHour = 3000): RoadSection => ({ ...SECTION, endCorner: { sightM, crossPedPerHour } });

/** 自転車が歩道を時速 10km まで通れる規則。approach を渡すと、交差点の手前でその速さまで落とす */
const rules = (sec: RoadSection, approach?: { speedKmh: number; distanceM: number }) => makeResolvedRules({
  section: sec,
  mobilities: {
    pedestrian: { allowed: ["sidewalk"] },
    bicycle: { allowed: ["sidewalk"], zoneCapKmh: { sidewalk: 10 }, ...(approach ? { approach: { sidewalk: approach } } : {}) },
    car: { allowed: ["roadway"] },
  },
});
const run = (sec: RoadSection, approach?: { speedKmh: number; distanceM: number }, seed = 1) =>
  new Simulation(rules(sec, approach), sec, DEMAND, null, undefined, CFG, seed).runToEnd();

describe("通りのシミュレーションの、交差点の手前の減速", () => {
  it("上限が区画の上限（時速 10km）以上なら、規定がないときとまったく同じ結果（乱数の並びも変えない）", () => {
    expect(run(corner(4), { speedKmh: 10, distanceM: 30 })).toEqual(run(corner(4)));
  });

  it("交差点の手前 30m で時速 4km にすると、見通し 4m の角で止まれるようになる（時速 10km では止まれない）", () => {
    const sum = (a?: { speedKmh: number; distanceM: number }) => [1, 2, 3].reduce((s, seed) => s + run(corner(4), a, seed).counts.cornerCannotStop, 0);
    expect(sum()).toBeGreaterThan(0);
    expect(sum({ speedKmh: 4, distanceM: 30 })).toBe(0);
  });

  it("角の手前の範囲に入るときには上限の速さまで落ちていて、範囲の中では上限を超えない。範囲の外では元の速さで走る", () => {
    const sec = corner(4);
    const sim = new Simulation(rules(sec, { speedKmh: 4, distanceM: 30 }), sec, DEMAND, null, undefined, CFG, 2);
    let inMax = 0, outMax = 0;
    runWatching(sim, (s) => {
      for (const a of s.agents) {
        if (a.mobility !== "bicycle" || a.zone !== "sidewalk") continue;
        const v = Math.abs(a.vx);
        // 範囲の入口をまたいだ 1 ステップ分（速さの上限は動く前の位置で決まる）を除くため、入口から 1m 先から見る
        if (a.x >= SECTION.lengthM - 29) inMax = Math.max(inMax, v);
        else if (a.x < SECTION.lengthM - 60) outMax = Math.max(outMax, v);
      }
    });
    expect(inMax).toBeLessThanOrEqual(4 / 3.6 + 1e-6);
    expect(outMax).toBeGreaterThan(6 / 3.6);
  });

  it("角（endCorner）のない通りでは減速しない（角の見通しが分からない通りには当てない）", () => {
    expect(run(SECTION, { speedKmh: 4, distanceM: 30 })).toEqual(run(SECTION));
  });
});

describe("RuleSpec の cornerApproach の読み込み", () => {
  const spec = loadFixture();
  it("値がない古い RuleSpec は、定めなし（上限なし・範囲 0）", () => {
    const r = resolveRules(spec, SECTION, { perMobility: {}, escooterSidewalkModeShare: 0, demandShiftOnProhibition: {} } as never);
    expect(r.mobilities.bicycle.approachCapMs.sidewalk).toBe(Infinity);
    expect(r.mobilities.bicycle.approachDistM.sidewalk).toBe(0);
  });
  it("数値があればその速さと範囲、数値のない「徐行」は時速 10km・範囲 30m とみなす", () => {
    const s = structuredClone(spec);
    const p = (value: unknown) => ({ value, source: "law", evidence: [], note: "", confidence: "high", choiceId: null });
    (s.mobilities.bicycle.zones.sidewalk as any).cornerApproach = p({ required: true, distanceM: 20, speedKmh: 4 });
    (s.mobilities.bicycle.zones.roadway as any).cornerApproach = p({ required: true, distanceM: null, speedKmh: null });
    const r = resolveRules(s, SECTION, { perMobility: {}, escooterSidewalkModeShare: 0, demandShiftOnProhibition: {} } as never);
    expect(r.mobilities.bicycle.approachCapMs.sidewalk).toBeCloseTo(4 / 3.6, 9);
    expect(r.mobilities.bicycle.approachDistM.sidewalk).toBe(20);
    expect(r.mobilities.bicycle.approachCapMs.roadway).toBeCloseTo(SLOW_CAP_MS, 9);
    expect(r.mobilities.bicycle.approachDistM.roadway).toBe(APPROACH_DEFAULT_M);
    expect(r.warnings.some((w) => w.includes("交差点の手前"))).toBe(true);
  });
});
