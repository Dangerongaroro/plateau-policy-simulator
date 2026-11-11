// 縦断勾配（PLATEAU LOD3 の標高から）と、区間の端の角での出会い頭（建物 LOD2 で計算した見通しから）
import { describe, expect, it } from "vitest";
import type { RoadSection } from "@pls/schema";
import { Simulation, gradeSpeedMs, makeResolvedRules, stoppingDistanceM } from "../src/index.ts";
import { SECTION, demandOf } from "./helpers.ts";

const CFG = { warmUpS: 20, durationS: 300 };
const kmh = (v: number) => v / 3.6;

/** 自転車が歩道を通ってよい規則（歩道の上限速度を変えられる） */
const bikeOnSidewalk = (sec: RoadSection, capKmh: number, speedingRate = 0) => makeResolvedRules({
  section: sec,
  mobilities: {
    pedestrian: { allowed: ["sidewalk"] },
    bicycle: { allowed: ["sidewalk"], zoneCapKmh: { sidewalk: capKmh }, speedingRate },
    car: { allowed: ["roadway"] },
  },
});
const DEMAND = demandOf({ pedestrian: 800, bicycle: 400, car: 300 });
const run = (sec: RoadSection, capKmh: number, seed = 1, speedingRate = 0) =>
  new Simulation(bikeOnSidewalk(sec, capKmh, speedingRate), sec, DEMAND, null, undefined, CFG, seed).runToEnd();

describe("勾配と停止距離の式", () => {
  it("下りで速く、上りで遅くなる（自転車: 下り 1% で +0.86km/h、上り 1% で −1.44km/h）", () => {
    const v0 = kmh(15);
    expect(gradeSpeedMs("bicycle", v0, -5)).toBeCloseTo(kmh(15 + 4.3), 6);
    expect(gradeSpeedMs("bicycle", v0, 5)).toBeCloseTo(kmh(15 - 7.2), 6);
    expect(gradeSpeedMs("bicycle", v0, 0)).toBe(v0);
    expect(gradeSpeedMs("pedestrian", 1.34, -5)).toBe(1.34); // 歩行者には当てない
    expect(gradeSpeedMs("bicycle", v0, -40)).toBeCloseTo(gradeSpeedMs("bicycle", v0, -10), 9); // 大きすぎる勾配は 10% で打ち切る
  });
  it("停止距離（AASHTO の式）: 時速10kmで約9.4m、時速6kmで約5.1m。下りでは長くなる", () => {
    expect(stoppingDistanceM("bicycle", kmh(10))).toBeCloseTo(9.40, 1);
    expect(stoppingDistanceM("bicycle", kmh(6))).toBeCloseTo(5.05, 1);
    expect(stoppingDistanceM("bicycle", kmh(10), -5)).toBeGreaterThan(stoppingDistanceM("bicycle", kmh(10)));
    expect(stoppingDistanceM("bicycle", kmh(10), 5)).toBeLessThan(stoppingDistanceM("bicycle", kmh(10)));
    expect(stoppingDistanceM("car", 10)).toBe(0);
  });
});

describe("通りのシミュレーションの勾配", () => {
  it("区間の向きに下りなら自転車が速く、上りなら遅い（上限の高い区画で）", () => {
    const down = run({ ...SECTION, gradePct: -5 }, 30);
    const flat = run(SECTION, 30);
    const up = run({ ...SECTION, gradePct: 5 }, 30);
    const v = (r: typeof flat) => r.perMobility.bicycle!.speedKmh;
    expect(v(down)).toBeGreaterThan(v(flat));
    expect(v(up)).toBeLessThan(v(flat));
  });
  it("勾配がない（0 か省略）なら、以前と同じ結果（乱数の並びを変えない）", () => {
    expect(run({ ...SECTION, gradePct: 0 }, 10)).toEqual(run(SECTION, 10));
  });
});

describe("角での出会い頭", () => {
  const corner = (sightM: number, crossPedPerHour = 3000) => ({ ...SECTION, endCorner: { sightM, crossPedPerHour } });

  it("見通しが悪く、交わる通りに歩行者が多いと数える。見通しがよければ 0", () => {
    const bad = run(corner(2), 10);
    const good = run(corner(40), 10);
    expect(bad.counts.cornerArrivals).toBeGreaterThan(15); // 400台/時 × 300秒 ≒ 33台
    expect(bad.counts.cornerConflicts).toBeGreaterThan(0);
    expect(bad.metrics.corner_conflict).toBeGreaterThan(0);
    expect(good.counts.cornerCannotStop).toBe(0);
    expect(good.metrics.corner_conflict).toBe(0);
  });

  it("角を足しても、ほかの指標は変わらない（角の乱数は別）", () => {
    const a = run(SECTION, 10).metrics, b = run(corner(2), 10).metrics;
    for (const k of Object.keys(a) as (keyof typeof a)[]) if (k !== "corner_conflict") expect(b[k]).toBe(a[k]);
    expect(a.corner_conflict).toBe(0);
  });

  it("歩道の上限を時速10kmから6kmにすると、見通し7mの角では止まれるようになり、出会い頭が減る", () => {
    const sum = (cap: number) => [1, 2, 3].reduce((s, seed) => s + run(corner(7), cap, seed).counts.cornerCannotStop, 0);
    const at10 = sum(10), at6 = sum(6);
    expect(at10).toBeGreaterThan(0);
    expect(at6).toBe(0);
  });

  it("下り坂では停止距離が延び、同じ見通しでも止まれない車両が増える", () => {
    const n = (g: number) => [1, 2].reduce((s, seed) => s + run({ ...corner(9.6), gradePct: g }, 10, seed).counts.cornerCannotStop, 0);
    expect(n(-4)).toBeGreaterThan(n(0));
  });

  it("同じシードなら同じ件数", () => {
    expect(run(corner(3), 10, 5).counts).toEqual(run(corner(3), 10, 5).counts);
  });
});
