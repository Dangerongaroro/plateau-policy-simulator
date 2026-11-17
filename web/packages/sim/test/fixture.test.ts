import { describe, expect, it } from "vitest";
import { METRIC_KEYS, RuleSpec } from "@pls/schema";
import { defaultBehavior, defaultDemand, resolveRules, runScenario } from "../src/index.ts";
import { SECTION, loadFixture, section } from "./helpers.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

describe("手書きの v2 RuleSpec（test/fixtures/rulespec-v2-escooter.json）", () => {
  it("schema で検証でき、条件つき許可を区間の標識で判定する", () => {
    const spec = loadFixture();
    expect(RuleSpec.safeParse(spec).success).toBe(true);
    const plain = resolveRules(spec, SECTION, defaultBehavior());
    const signed = resolveRules(spec, section(undefined, ["bicycle_sidewalk_ok"]), defaultBehavior());
    expect(plain.mobilities.escooter.allowed).toEqual({ sidewalk: false, sidewalk_bike: false, bike_lane: true, roadway: true });
    expect(plain.mobilities.escooter.vehicleCapMs).toBeCloseTo(20 / 3.6, 9);
    // 歩道モードは「普通自転車歩道通行可」の標識があるときだけ歩道を通れる。自転車通行部分は車体のモードで可
    expect(plain.mobilities.escooter_sidewalk.allowed.sidewalk).toBe(false);
    expect(signed.mobilities.escooter_sidewalk.allowed.sidewalk).toBe(true);
    expect(plain.mobilities.escooter_sidewalk.allowed.sidewalk_bike).toBe(true);
    // 自転車の歩道: 年齢の条件（12 歳以下）は 30 歳の成人とみなすので満たさず、標識があるときだけ可。徐行は 10km/h
    expect(plain.mobilities.bicycle.allowed.sidewalk).toBe(false);
    expect(signed.mobilities.bicycle.allowed.sidewalk).toBe(true);
    expect(plain.mobilities.bicycle.zoneCapMs.sidewalk).toBeCloseTo(10 / 3.6, 9);
    expect(plain.mobilities.bicycle.allowed.sidewalk_bike).toBe(false); // 標識がない
    // 届出制のロボットは出す。「その他」の条件は満たさない扱い
    expect(plain.mobilities.delivery_robot.present).toBe(true);
    expect(plain.mobilities.delivery_robot.allowed.roadway).toBe(false);
    expect(plain.mobilities.delivery_robot.yieldIn.sidewalk).toBe(true);
    expect(plain.ignoredRules.join("\n")).toMatch(/全員成人（30 歳）/);
    expect(plain.ignoredRules.join("\n")).toMatch(/やむを得ない/);
    expect(plain.ignoredRules.join("\n")).toMatch(/歩道と車道の区別のない道路/);
    expect(plain.carPassing.slowWhenCloseMs).toBeCloseTo(20 / 3.6, 9);
    expect(plain.warnings.join("\n")).toMatch(/unspecified/);
  });

  it("そのまま回せて、すべての指標が有限の値になる", () => {
    const res = runScenario(loadFixture(), SECTION, defaultDemand(), defaultBehavior(), undefined, { seeds: 2, warmUpS: 10, durationS: 120 });
    for (const k of METRIC_KEYS) expect(Number.isFinite(res.metrics[k].mean)).toBe(true);
    // 実際に通れた量の割合（詰まりで遅れた分だけ 1 を下回る）
    expect(res.metrics.served_demand_ratio.mean).toBeGreaterThan(0.8);
    expect(res.metrics.served_demand_ratio.mean).toBeLessThanOrEqual(1);
    expect(res.metrics.ped_los.mean).toBeGreaterThanOrEqual(1);
    expect(res.metrics.ped_los.mean).toBeLessThanOrEqual(6);
    expect(res.ignoredRules.length).toBeGreaterThan(0);
    expect(Object.keys(res.conflictsByPair).every((k) => /^[a-z_0-9]+\|[a-z_0-9]+$/.test(k))).toBe(true);
  });
});

describe("年齢の条件", () => {
  it("maxAge 12 の条件だけの歩道は、標識がなければ自転車は通れない（minAge 18 なら通れる）", () => {
    const spec = loadFixture();
    spec.mobilities.bicycle.zones.sidewalk.conditions = [{ type: "rider_age", minAge: null, maxAge: 12 }];
    expect(resolveRules(spec, SECTION, defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(false);
    spec.mobilities.bicycle.zones.sidewalk.conditions = [{ type: "rider_age", minAge: 18, maxAge: null }];
    expect(resolveRules(spec, SECTION, defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(true);
    spec.mobilities.bicycle.zones.sidewalk.conditions = [{ type: "rider_age", minAge: 70, maxAge: null }];
    expect(resolveRules(spec, SECTION, defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(false);
  });
});

describe("基準線（web/data/baseline/current-law.rulespec.json）", () => {
  const load = (): RuleSpec => {
    const p = fileURLToPath(new URL("../../../data/baseline/current-law.rulespec.json", import.meta.url));
    const j = JSON.parse(readFileSync(p, "utf8"));
    return (j.spec ?? j) as RuleSpec;
  };
  it("schema で検証でき、runScenario が通る", () => {
    const spec = load();
    expect(RuleSpec.safeParse(spec).success).toBe(true);
    const r = resolveRules(spec, SECTION, defaultBehavior());
    expect(r.mobilities.bicycle.allowed.sidewalk).toBe(false); // 標識なし・成人
    expect(resolveRules(spec, section(undefined, ["bicycle_sidewalk_ok"]), defaultBehavior()).mobilities.bicycle.allowed.sidewalk).toBe(true);
    const res = runScenario(spec, SECTION, defaultDemand(), defaultBehavior(), undefined, { seeds: 2, warmUpS: 10, durationS: 120 });
    for (const k of METRIC_KEYS) expect(Number.isFinite(res.metrics[k].mean)).toBe(true);
    expect(res.perMobility.av_l4).toBeDefined(); // 許可制は permitted と同じに扱う
  });
});
