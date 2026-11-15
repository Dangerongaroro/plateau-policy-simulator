import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runScenario } from "@pls/sim";
import type { RuleSpec } from "@pls/schema";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../src/defaults.ts";
import { pedNote, runAmendment } from "../src/run.ts";

const DATA = fileURLToPath(new URL("../../data/", import.meta.url));
const hasCity = existsSync(DATA + "city/roads.json");
const sample = existsSync(DATA + "samples/bike-sidewalk-3m.json") ? JSON.parse(readFileSync(DATA + "samples/bike-sidewalk-3m.json", "utf8")) : null;
const sample2 = existsSync(DATA + "samples/bike-sidewalk-3m-6kmh.json") ? JSON.parse(readFileSync(DATA + "samples/bike-sidewalk-3m-6kmh.json", "utf8")) : null;
const hasX = existsSync(DATA + "city/intersections.json");

// 都市データ（Git に入れていない）と見本がないときは飛ばす
describe.skipIf(!hasCity || !sample)("シミュレーション実行（見本・AI を呼ばない）", () => {
  it("改正前後の規則の差・区内の集計・通りの比較がそろう", async () => {
    const city = loadCity(DATA);
    const stages: string[] = [];
    const r = await runAmendment({
      provider: null as never, interpreter: null as never, city,
      baseArticles: [], newArticles: sample.newArticles, behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND,
      fixed: sample.fixed as { base: RuleSpec; amended: RuleSpec; changedPaths: string[] },
      simulate: async (spec, section, demand) => runScenario(spec, section, demand, DEFAULT_BEHAVIOR, DEFAULT_METRIC_CONFIG, { seeds: 3, durationS: 120, warmUpS: 30, seedOffset: 1 }) as never,
      onStage: (s) => stages.push(s),
    });
    expect(stages).toEqual(["city", "street", "summary"]);
    expect(r.summary.ruleChanges.some((c) => c.label.includes("通れる条件"))).toBe(true);
    expect(r.summary.city.changedLinks).toBeGreaterThan(0);
    expect(r.summary.city.sidewalkKm.bicycle.after).toBeGreaterThan(r.summary.city.sidewalkKm.bicycle.before);
    expect(r.summary.street?.metrics.ped_conflict_near_miss).toBeDefined();
    expect(r.city?.links.length).toBe(r.summary.city.screened);
    // 角の見通し（intersections.json）があれば、出会い頭の危険な角・通りの両端の角・角での出会い頭の指標がそろう
    if (hasX) {
      const c = r.summary.city.corners!;
      expect(c.assessed).toBeGreaterThan(1000);
      expect(c.dangerAfter).toBeGreaterThan(c.dangerBefore); // 自転車が広い歩道を通れるようになる
      expect(r.city!.corners.length).toBe(c.newlyDanger + c.resolved);
      expect(r.summary.street?.metrics.corner_conflict).toBeDefined();
      expect(r.summary.street?.width.source).toMatch(/^lod[23]$/);
      for (const e of r.summary.street?.ends ?? []) expect(e.sightM).toBeGreaterThanOrEqual(0);
    }
    expect(r.summary.city.slope.thresholdPct).toBe(2);
  }, 120000);

  it.skipIf(!hasX || !sample2)("歩道を時速6kmまでにすると、停止距離が短くなり、出会い頭の危険な角が見本1より減る", () => {
    const city = loadCity(DATA);
    const a = screenCity(city, sample.fixed.amended, sample.fixed.base, DEFAULT_BEHAVIOR);
    const b = screenCity(city, sample2.fixed.amended, sample2.fixed.base, DEFAULT_BEHAVIOR);
    expect(b.corners.dangerAfter).toBeLessThan(a.corners.dangerAfter);
    expect(b.corners.dangerBefore).toBe(a.corners.dangerBefore); // 現行法は同じ
    // 簡易危険度に角の効果が入るので、時速6kmの見本は下がる区間が出る
    expect(b.summary.riskDown).toBeGreaterThan(0);
  }, 120000);

  it("歩行者の量は大丸有の駅の乗降者数で合わせる（係数約 0.53）。感度分析の倍率と反応時間の上書きが効く", () => {
    const city = loadCity(DATA);
    const cal = (city.summary as any).calibration;
    expect(cal.method).toBe("area_station_ridership");
    expect(city.assumptions.pedScale).toBeCloseTo(0.528, 2);
    expect(loadCity(DATA, { pedScaleMult: 2 }).assumptions.pedScale).toBeCloseTo(2 * city.assumptions.pedScale, 9);
    if (hasX) {
      const fast = loadCity(DATA, { reactionS: 1.0 });
      const a = screenCity(city, sample.fixed.amended, sample.fixed.base, DEFAULT_BEHAVIOR);
      const b = screenCity(fast, sample.fixed.amended, sample.fixed.base, DEFAULT_BEHAVIOR);
      expect(b.corners.dangerAfter).toBeLessThan(a.corners.dangerAfter);
    }
  }, 120000);
});

describe("仮定の文（歩行者の量の較正）", () => {
  it("較正のしかたで文を変える", () => {
    expect(pedNote({ method: "area_station_ridership", pedScale: 0.528, ridershipPerDay: 1_170_000, railShare: 0.801 })).toContain("117万人");
    expect(pedNote({ method: "area_station_ridership", pedScale: 0.528, ridershipPerDay: 1_170_000, railShare: 0.801 })).toContain("0.53倍");
    expect(pedNote({ method: "none", pedScale: 1 })).toContain("実測による補正はしていません");
  });
});
