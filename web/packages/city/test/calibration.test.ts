// 歩行者の量の較正（2026-11-15）: 地区全体の駅の乗降者数から係数を出す
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { calibrateFromAreaRidership, type AreaRidershipTarget } from "../src/index.ts";

describe("地区全体の駅の乗降者数による較正", () => {
  const t: AreaRidershipTarget = { id: "x", kind: "area_station_ridership", area: "a", quantity: 1_170_000, unit: "人/日", railShare: 0.801, railShareRange: [0.573, 0.801] };

  it("乗降者数 ÷ 鉄道分担率 ÷ 推計の発生集中量 が係数", () => {
    const r = calibrateFromAreaRidership(t, 2_765_305);
    expect(r.observedTripsPerDay).toBe(Math.round(1_170_000 / 0.801));
    expect(r.scale).toBeCloseTo(0.528, 3);
    // 分担率が低いほど逆算した発生集中量が大きく、係数も大きい
    expect(r.range[0]).toBeCloseTo(0.528, 3);
    expect(r.range[1]).toBeCloseTo(0.738, 3);
  });

  it("targets.json に大丸有の駅の乗降者数があり、出典と鉄道分担率の出典がある", () => {
    const j = JSON.parse(readFileSync(new URL("../../../data/calibration/targets.json", import.meta.url), "utf8"));
    const a = j.targets.find((x: any) => x.kind === "area_station_ridership");
    expect(a.area).toBe("daimaruyu_district_plan");
    expect(a.quantity).toBe(1_170_000);
    expect(a.sourceUrl).toMatch(/^https:/);
    expect(a.railShareUrl).toMatch(/^https:/);
  });
});
