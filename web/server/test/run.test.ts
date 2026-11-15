import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runScenario } from "@pls/sim";
import type { RuleSpec } from "@pls/schema";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../src/defaults.ts";
import { cornerShifts, pedNote, pickStreetSide, runAmendment, type StreetCandidate } from "../src/run.ts";
import type { SideCornerScreening } from "@pls/city";

const DATA = fileURLToPath(new URL("../../data/", import.meta.url));
const hasCity = existsSync(DATA + "city/roads.json");
const sample = existsSync(DATA + "samples/bike-sidewalk-3m.json") ? JSON.parse(readFileSync(DATA + "samples/bike-sidewalk-3m.json", "utf8")) : null;
const sample2 = existsSync(DATA + "samples/bike-sidewalk-3m-6kmh.json") ? JSON.parse(readFileSync(DATA + "samples/bike-sidewalk-3m-6kmh.json", "utf8")) : null;
const hasX = existsSync(DATA + "city/intersections.json");
const sample3 = existsSync(DATA + "samples/bike-sidewalk-3m-corner4kmh.json") ? JSON.parse(readFileSync(DATA + "samples/bike-sidewalk-3m-corner4kmh.json", "utf8")) : null;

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
    // 117 万人そのものではなく、鉄道の分担率で割った地区の人の出入りに合わせたことを書く（監査 final-tech 8）
    expect(pedNote({ method: "area_station_ridership", pedScale: 0.528, ridershipPerDay: 1_170_000, railShare: 0.801 })).toContain("（1日117万人）を鉄道を使う人の割合（80.1%）で割った、地区に出入りする人の数に合わせたもの");
    expect(pedNote({ method: "none", pedScale: 1 })).toContain("実測による補正はしていません");
  });
});

describe("通りの選び方（pickStreet）", () => {
  const corner = (danger: SideCornerScreening["danger"], legal: SideCornerScreening["legal"]): SideCornerScreening =>
    ({ id: "c", end: "end", sightM: 5, approachGradePct: 0, legal, danger, raw: 0 });
  const sec = (id: string) => ({ id }) as never;

  it("止まりきれない主体の顔ぶれが変わるか、停止距離が変わると、角の判定が変わったとみなす", () => {
    const bike = (stopM: number) => ({ bicycle: { speedKmh: 10, stopM } });
    expect(cornerShifts(corner([], bike(8)), corner(["bicycle"], bike(8)))).toBe(true);
    // 交差点の手前の減速：顔ぶれは同じ（止まりきれる）でも、停止距離が短くなる
    expect(cornerShifts(corner([], bike(8.3)), corner([], bike(3.17)))).toBe(true);
    expect(cornerShifts(corner(["bicycle"], bike(8.3)), corner(["bicycle"], bike(6)))).toBe(true);
    expect(cornerShifts(corner([], bike(8)), corner([], bike(8)))).toBe(false);
    // 歩道を新たに通れるようになっただけ（前に値がない）なら、顔ぶれが変わったときだけ
    expect(cornerShifts(corner([], {}), corner([], bike(3)))).toBe(false);
    expect(cornerShifts(undefined, corner([], bike(3)))).toBe(false);
  });

  it("判定の変わる角 → 角があり交わる通りに歩行者がいる側 → いちばん上の通り、の順に選ぶ", () => {
    const side = (id: string, hasCorner: boolean, crossPedPerHour: number, shifts: boolean) => ({ section: sec(id), hasCorner, crossPedPerHour, shifts });
    const noCorner: StreetCandidate = { linkId: "a", sides: [side("a:left", false, 0, false), side("a:right", false, 0, false)] };
    const noPed: StreetCandidate = { linkId: "b", sides: [side("b:left", true, 0, true)] };
    const plain: StreetCandidate = { linkId: "c", sides: [side("c:left", true, 120, false), side("c:right", true, 80, false)] };
    const shifted: StreetCandidate = { linkId: "d", sides: [side("d:left", true, 0, false), side("d:right", true, 50, true)] };
    expect(pickStreetSide([noCorner, noPed, plain, shifted])).toMatchObject({ linkId: "d", reason: "shifts", section: { id: "d:right" } });
    // 判定の変わる角がなければ、角のない通り（いちばん上）ではなく、角があり歩行者のいる側
    expect(pickStreetSide([noCorner, noPed, plain])).toMatchObject({ linkId: "c", reason: "corner", section: { id: "c:left" } });
    expect(pickStreetSide([noCorner, noPed])).toMatchObject({ linkId: "a", reason: "first", section: { id: "a:left" } });
    expect(pickStreetSide([])).toBeNull();
  });
});

describe.skipIf(!hasCity || !hasX || !sample3)("見本 3（交差点の手前 30m は時速 4km）の通り", () => {
  it("進む先に角があり、交わる通りに歩行者がいる通りを選ぶ", async () => {
    const city = loadCity(DATA);
    const r = await runAmendment({
      provider: null as never, interpreter: null as never, city,
      baseArticles: [], newArticles: sample3.newArticles, behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND,
      fixed: sample3.fixed as { base: RuleSpec; amended: RuleSpec; changedPaths: string[] },
      simulate: async (spec, section, demand) => runScenario(spec, section, demand, DEFAULT_BEHAVIOR, DEFAULT_METRIC_CONFIG, { seeds: 2, durationS: 60, warmUpS: 20, seedOffset: 1 }) as never,
      onStage: () => {},
    });
    const ahead = r.summary.street?.ends.find((e) => e.ahead);
    expect(ahead).toBeDefined();
    expect(ahead!.crossPedPerHour).toBeGreaterThan(0);
  }, 120000);
  it("見本の定義の通り（見本 1 と同じ都道402号の右側）を指定すると、その通りで比べる", async () => {
    expect(sample3.street).toMatchObject({ linkId: "chiyoda-g04384", side: "right" });
    const city = loadCity(DATA);
    const run = (street?: { linkId: string; side?: "left" | "right"; reason?: string }, s = sample3) => runAmendment({
      provider: null as never, interpreter: null as never, city,
      baseArticles: [], newArticles: s.newArticles, behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND,
      fixed: s.fixed as { base: RuleSpec; amended: RuleSpec; changedPaths: string[] },
      simulate: async (spec, section, demand) => runScenario(spec, section, demand, DEFAULT_BEHAVIOR, DEFAULT_METRIC_CONFIG, { seeds: 1, durationS: 30, warmUpS: 10, seedOffset: 1 }) as never,
      onStage: () => {}, street,
    });
    const r3 = await run(sample3.street);
    expect(r3.summary.street).toMatchObject({ linkId: "chiyoda-g04384", side: "right", pinned: { reason: "見本1と同じ通りで比べる" } });
    expect(r3.summary.city.topStreets.some((x) => x.linkId === "chiyoda-g04384")).toBe(true);
    // 見本 1 は自動で選んで同じ通りになる（指定はない）
    const r1 = await run(undefined, sample);
    expect(r1.summary.street).toMatchObject({ linkId: "chiyoda-g04384", side: "right" });
    expect(r1.summary.street?.pinned).toBeUndefined();
    // 見つからない区間を指定したときは、自動で選ぶ
    const rx = await run({ linkId: "no-such-link" });
    expect(rx.summary.street?.pinned).toBeUndefined();
  }, 180000);
});
