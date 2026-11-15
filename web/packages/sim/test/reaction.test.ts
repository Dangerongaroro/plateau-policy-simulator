// 停止距離の反応時間（2026-11-15）: 主体ごとの既定値と、感度分析の上書き
import { describe, expect, it } from "vitest";
import { SimConfig, type RoadSection } from "@pls/schema";
import { REACTION_TIME_EVIDENCE, STOPPING, Simulation, makeResolvedRules, stoppingDistanceM } from "../src/index.ts";
import { SECTION, demandOf } from "./helpers.ts";

const kmh = (v: number) => v / 3.6;

describe("停止距離の反応時間", () => {
  it("既定は自転車・キックボード 2.5 秒、配送ロボット 1.0 秒。どれも出典の説明がある", () => {
    expect(STOPPING.bicycle!.reactionS).toBe(2.5);
    expect(STOPPING.escooter!.reactionS).toBe(2.5);
    expect(STOPPING.escooter_sidewalk!.reactionS).toBe(2.5);
    expect(STOPPING.delivery_robot!.reactionS).toBe(1.0);
    for (const p of Object.values(STOPPING)) expect(p!.reactionSource.length).toBeGreaterThan(0);
    expect(REACTION_TIME_EVIDENCE.length).toBeGreaterThanOrEqual(4);
  });

  it("上書きしないときは以前と同じ値（時速4kmで約3.2m）", () => {
    expect(stoppingDistanceM("bicycle", kmh(4))).toBeCloseTo(3.17, 1);
    expect(stoppingDistanceM("bicycle", kmh(10), 0, undefined)).toBeCloseTo(stoppingDistanceM("bicycle", kmh(10)), 9);
  });

  it("反応時間を上書きすると、反応の分だけ短くなる（時速10kmで 1.0 秒なら約5.2m）", () => {
    const v = kmh(10);
    expect(stoppingDistanceM("bicycle", v, 0, 1.0)).toBeCloseTo(5.24, 1);
    expect(stoppingDistanceM("bicycle", v) - stoppingDistanceM("bicycle", v, 0, 1.0)).toBeCloseTo(v * 1.5, 6);
  });

  it("上書きは人が乗る主体だけ。配送ロボットは変えない", () => {
    expect(stoppingDistanceM("delivery_robot", kmh(6), 0, 2.5)).toBe(stoppingDistanceM("delivery_robot", kmh(6)));
  });

  it("シミュレーションの設定 reactionS で、角で止まれない車両が減る", () => {
    const sec: RoadSection = { ...SECTION, endCorner: { sightM: 7, crossPedPerHour: 3000 } };
    const rules = makeResolvedRules({
      section: sec,
      mobilities: { pedestrian: { allowed: ["sidewalk"] }, bicycle: { allowed: ["sidewalk"], zoneCapKmh: { sidewalk: 10 } }, car: { allowed: ["roadway"] } },
    });
    const demand = demandOf({ pedestrian: 800, bicycle: 400, car: 300 });
    const n = (reactionS?: number) => new Simulation(rules, sec, demand, null, undefined, { warmUpS: 20, durationS: 200, ...(reactionS != null ? { reactionS } : {}) }, 1).runToEnd().counts.cornerCannotStop;
    const base = n();
    expect(base).toBeGreaterThan(0);
    expect(n(1.0)).toBeLessThan(base);
    expect(SimConfig.parse({}).reactionS).toBeUndefined();
  }, 30000);
});
