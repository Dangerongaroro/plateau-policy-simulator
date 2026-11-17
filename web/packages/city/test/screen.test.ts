import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { BuildingDemand, RoadLink, RuleSpec } from "@pls/schema";
import { defaultBehavior } from "@pls/sim";
import { assignBuildings, attachAttrs, cornerDanger, cornerKey, linkToSection, PASSES_PER_TRIP, screenLink, type CornerIndex } from "../src/index.ts";

const baseline: RuleSpec = JSON.parse(readFileSync(new URL("../../../data/baseline/current-law.rulespec.json", import.meta.url), "utf8"));

// 南から北へ 150m の道路。左（西）側の歩道 6m、右（東）側の歩道 2.5m
const link = (over: Partial<RoadLink> = {}): RoadLink => ({
  id: "L1", centerline: [[139.7630, 35.6800], [139.7630, 35.68135]], lengthM: 150, roadwayWidthM: 10, hasMedian: false,
  lanesEstimated: 3, oneWay: null, speedLimitKmh: null, signs: [], elevated: false, source: {},
  sides: [
    { side: "left", sidewalkWidthM: 7, effectiveSidewalkWidthM: 6, obstructionWidthM: 1 },
    { side: "right", sidewalkWidthM: 3, effectiveSidewalkWidthM: 2.5, obstructionWidthM: 0.5 },
  ],
  ...over,
});

const bldg = (id: string, lon: number, lat: number, ped: number): BuildingDemand => ({
  id, lon, lat, usage: "401 業務施設", floorAreaM2: 50000, floorAreaSource: "attribute", pedTripsPeakPerHour: ped, deliveriesPerDay: 100, nearestLinkId: null,
});

describe("建物の割り当て", () => {
  it("中心線の左右に正しく割り当てる", () => {
    const { demand } = assignBuildings([link()], [bldg("W", 139.7627, 35.6807, 1000), bldg("E", 139.7633, 35.6807, 300)]);
    const d = demand.get("L1")!;
    // 1 回の徒歩は PASSES_PER_TRIP 区間を通るとみなすので、合計は (1000 + 300) × 4
    expect(d.pedLeft + d.pedRight).toBeCloseTo(1300 * PASSES_PER_TRIP, 6);
    expect(d.pedLeft).toBeGreaterThan(d.pedRight); // 西側（北向きの左）の建物が多い
  });
  it("遠すぎる建物は割り当てず、配れなかった量として数える", () => {
    const { assigned, unassignedTrips } = assignBuildings([link()], [bldg("far", 139.7700, 35.6807, 1000)]);
    expect(assigned[0].nearestLinkId).toBeNull();
    expect(unassignedTrips).toBe(1000);
  });
  it("歩道のない区間には配らず、近くの歩道のある区間に配る", () => {
    const noWalk = link({ id: "L0", sides: [] , centerline: [[139.7627, 35.6806], [139.7627, 35.6808]], lengthM: 22 });
    const { demand } = assignBuildings([noWalk, link()], [bldg("W", 139.7627, 35.6807, 1000)]);
    expect(demand.get("L0")!.pedLeft + demand.get("L0")!.pedRight).toBe(0);
    expect(demand.get("L1")!.pedLeft + demand.get("L1")!.pedRight).toBeCloseTo(4000, 6);
  });
});

describe("スクリーニング", () => {
  const { demand } = assignBuildings([link()], [bldg("W", 139.7627, 35.6807, 2000), bldg("E", 139.7633, 35.6807, 800)]);
  const d = demand.get("L1");
  const beh = defaultBehavior();

  it("自転車歩道通行可の標識があると、自転車が歩道を通れる", () => {
    const no = screenLink(baseline, null, link(), d, beh)!;
    const yes = screenLink(baseline, null, link({ signs: ["bicycle_sidewalk_ok"] }), d, beh)!;
    expect(no.screening.access.bicycle!.sidewalk).toBe(false);
    expect(yes.screening.access.bicycle!.sidewalk).toBe(true);
    expect(yes.screening.riskIndex).toBeGreaterThan(no.screening.riskIndex);
  });

  it("幅の条件の改正は、広い歩道と狭い歩道で効き方が分かれ、基準との差を出す", () => {
    const amended = structuredClone(baseline);
    const z = amended.mobilities.bicycle.zones.sidewalk;
    z.access.value = "conditional";
    z.conditions = [{ type: "min_width", zone: "sidewalk", minWidthM: 3 }];
    const r = screenLink(amended, baseline, link(), d, beh)!;
    const left = r.sides.find((s) => s.side === "left")!, right = r.sides.find((s) => s.side === "right")!;
    expect(left.access.bicycle!.sidewalk).toBe(true);   // 6m
    expect(right.access.bicycle!.sidewalk).toBe(false); // 2.5m
    expect(r.screening.changedFromBaseline.join()).toContain("歩道を通れるようになる");
  });

  it("高架は対象外", () => expect(screenLink(baseline, null, link({ elevated: true }), d, beh)).toBeNull());
});

describe("外部の属性の重ね合わせ", () => {
  it("向きと距離が合う属性だけを採る", () => {
    const attrs = [
      { id: "a", source: "osm", geometry: [[139.76301, 35.6799], [139.76301, 35.6814]] as [number, number][], maxspeedKmh: 30, oneway: true, bicycleOnSidewalk: "yes" as const, bikeLane: null },
      { id: "b", source: "osm", geometry: [[139.7620, 35.6807], [139.7640, 35.6807]] as [number, number][], maxspeedKmh: 60, oneway: false, bicycleOnSidewalk: null, bikeLane: null },
    ];
    const { links, matched } = attachAttrs([link()], attrs);
    expect(matched).toBe(1);
    expect(links[0].speedLimitKmh).toBe(30);
    expect(links[0].oneWay).toBe(true);
    expect(links[0].signs).toContain("bicycle_sidewalk_ok");
  });
});

describe("属性の誤照合を防ぐ（監査 C-3）", () => {
  it("地上の道路に首都高の属性を付けない・分離帯のある道路の oneway は無視", () => {
    const geom = [[139.76301, 35.6799], [139.76301, 35.6814]] as [number, number][];
    const attrs = [
      { id: "m", source: "osm", geometry: geom, maxspeedKmh: 60, oneway: true, bicycleOnSidewalk: null, bikeLane: null, highway: "motorway" },
    ];
    expect(attachAttrs([link()], attrs).matched).toBe(0);
    const trunk = [{ id: "t", source: "osm", geometry: geom, maxspeedKmh: 50, oneway: true, bicycleOnSidewalk: null, bikeLane: null, highway: "trunk" }];
    const r = attachAttrs([link({ hasMedian: true })], trunk);
    expect(r.links[0].speedLimitKmh).toBe(50);
    expect(r.links[0].oneWay).toBeNull();
  });
});

describe("JARTIC の交通規制情報を重ねる（2026-11-15）", () => {
  const geom = [[139.76301, 35.6799], [139.76301, 35.6814]] as [number, number][];
  const j = (id: string, over: Record<string, unknown>) => ({ id, source: "jartic", geometry: geom, maxspeedKmh: null, oneway: null, bicycleOnSidewalk: null, bikeLane: null, sourceId: `ユニークキー ${id}`, ...over });
  const osm = { id: "o", source: "osm", geometry: geom, maxspeedKmh: 40, oneway: false, bicycleOnSidewalk: null, bikeLane: "lane" as const };
  it("規制ごとの JARTIC の線をすべて重ね、速度・一方通行は OSM より優先し、標識は OSM と合わせる", () => {
    const attrs = [osm, j("s", { maxspeedKmh: 30, regulation: "最高速度（５０㎞/h未満）" }), j("w", { oneway: true, regulation: "一方通行" }),
      j("b", { bicycleOnSidewalk: "yes", regulation: "普通自転車歩道通行可" })] as Parameters<typeof attachAttrs>[1];
    const r = attachAttrs([link()], attrs);
    expect(r.matched).toBe(1);
    expect(r.matchedBySource).toEqual({ osm: 1, jartic: 1 });
    const l = r.links[0];
    expect(l.speedLimitKmh).toBe(30);
    expect(l.oneWay).toBe(true);
    expect([...l.signs].sort()).toEqual(["bicycle_sidewalk_ok", "bike_lane_designated"]);
    expect(l.source.speedLimitKmh).toContain("JARTIC");
    expect(l.source.signs).toContain("普通自転車歩道通行可");
  });
  it("JARTIC に規制がない区間は OSM の値のまま。遠い・向きの違う規制は付けない", () => {
    const far = j("far", { geometry: [[139.7640, 35.6799], [139.7640, 35.6814]], bicycleOnSidewalk: "yes" });
    const cross = j("x", { geometry: [[139.7620, 35.6807], [139.7640, 35.6807]], oneway: true });
    const l = attachAttrs([link()], [osm, far, cross] as Parameters<typeof attachAttrs>[1]).links[0];
    expect(l.speedLimitKmh).toBe(40);
    expect(l.oneWay).toBe(false);
    expect(l.signs).toEqual(["bike_lane_designated"]);
  });
  it("分離帯のある道路には JARTIC の一方通行も付けない（上下線の片方の区間なので）", () => {
    const l = attachAttrs([link({ hasMedian: true })], [j("w", { oneway: true })] as Parameters<typeof attachAttrs>[1]).links[0];
    expect(l.oneWay).toBeNull();
  });
});

describe("LOD1 しかない道路の推計の区間", () => {
  it("横断面の出典に「推計」と全幅を書く", () => {
    const est = link({
      lod1TotalWidthM: 16.2,
      sides: (["left", "right"] as const).map((side) => ({ side, sidewalkWidthM: 3.05, effectiveSidewalkWidthM: 3.05, obstructionWidthM: 0, widthSource: "lod1_estimated" as const })),
    });
    const sec = linkToSection(est, 0)!;
    expect(sec.zones[0].widthM).toBe(3.05);
    expect(sec.source).toContain("推計");
    expect(sec.source).toContain("16.20m");
    expect(sec.source).not.toContain("植樹帯を含む");
  });
});

describe("勾配と角の見通し（PLATEAU LOD3 の標高・建物 LOD2 の壁から）", () => {
  const { demand } = assignBuildings([link()], [bldg("W", 139.7627, 35.6807, 2000), bldg("E", 139.7633, 35.6807, 800)]);
  const d = demand.get("L1");
  const beh = defaultBehavior();
  // 左側（広い歩道 6m）の終点側に、見通し 7m の角。交わる通りの歩道に 1500 人/時
  const corners = (sightM: number): CornerIndex => new Map([[cornerKey("L1", "left"), [{ id: "X#0", end: "end", sightM, crossPedPerHour: 1500, crossWidthM: 3 }]]]);
  const widened = (capKmh: number | null) => {
    const s = structuredClone(baseline);
    const z = s.mobilities.bicycle.zones.sidewalk;
    z.access.value = "conditional";
    z.conditions = [{ type: "min_width", zone: "sidewalk", minWidthM: 3 }];
    z.speedLimitKmh.value = capKmh;
    return s;
  };

  it("歩道を自転車が通れるようになると、見通し 7m の角は止まれない角になる。時速6kmまでにすると止まれる", () => {
    const now = screenLink(widened(null), baseline, link(), d, beh, undefined, undefined, corners(7))!;
    const slow = screenLink(widened(6), baseline, link(), d, beh, undefined, undefined, corners(7))!;
    const base = screenLink(baseline, null, link(), d, beh, undefined, undefined, corners(7))!;
    const left = (r: typeof now) => r.sides.find((s) => s.side === "left")!;
    expect(left(base).corners[0].danger).not.toContain("bicycle");
    expect(left(now).corners[0].danger).toContain("bicycle");
    expect(left(now).corners[0].legal.bicycle!.stopM).toBeCloseTo(9.4, 1); // 徐行（時速10km）の停止距離
    expect(left(slow).corners[0].danger).not.toContain("bicycle");
    expect(left(now).cornerRaw).toBeGreaterThan(left(slow).cornerRaw);
    expect(cornerDanger([now.sides]).get("X#0")?.has("bicycle")).toBe(true);
  });

  it("見通しがよい角は危険な角にならない。角がなければ以前と同じ値", () => {
    const far = screenLink(widened(null), baseline, link(), d, beh, undefined, undefined, corners(40))!;
    expect(far.sides.every((s) => s.corners.every((c) => !c.danger.includes("bicycle")))).toBe(true);
    const none = screenLink(widened(null), baseline, link(), d, beh)!;
    expect(none.sides.every((s) => s.cornerRaw === 0 && s.riskRaw === s.midRaw)).toBe(true);
  });

  it("角へ向かう向きが下り坂なら停止距離が延び、上り坂なら縮む（勾配の符号は centerline の始点→終点で上りが正）", () => {
    const stop = (g: number) => screenLink(widened(null), baseline, link({ gradePct: g }), d, beh, undefined, undefined, corners(9.6))!
      .sides.find((s) => s.side === "left")!.corners[0];
    // 角は終点側なので、gradePct が負なら角へ向かって下り
    expect(stop(-4).approachGradePct).toBe(-4);
    expect(stop(-4).legal.bicycle!.stopM).toBeGreaterThan(stop(0).legal.bicycle!.stopM);
    expect(stop(-4).danger).toContain("bicycle");
    expect(stop(4).danger).not.toContain("bicycle");
  });

  it("区間の途中の危険の目安は、両方向を数えるので勾配の向きによらず、上りの遅さで少し下がる", () => {
    const mid = (g: number) => screenLink(widened(30), baseline, link({ gradePct: g }), d, beh)!.sides.find((s) => s.side === "left")!.midRaw;
    expect(mid(5)).toBeCloseTo(mid(-5), 9);
    expect(mid(5)).not.toBeCloseTo(mid(0), 6);
  });

  it("交差点の手前を時速4kmにすると、角へ向かう速さと停止距離がその速さで決まり、見通し 7m の角で止まれる。区間の途中の値は変わらない", () => {
    const approach = (kmh: number | null, required = true) => {
      const s = widened(null);
      s.mobilities.bicycle.zones.sidewalk.cornerApproach = { value: { required, distanceM: 30, speedKmh: kmh }, source: "law", evidence: [], note: "", confidence: "high", choiceId: null };
      return s;
    };
    const left = (r: ReturnType<typeof screenLink>) => r!.sides.find((x) => x.side === "left")!;
    const now = left(screenLink(widened(null), baseline, link(), d, beh, undefined, undefined, corners(7)));
    const at4 = left(screenLink(approach(4), baseline, link(), d, beh, undefined, undefined, corners(7)));
    expect(now.corners[0].danger).toContain("bicycle");
    expect(at4.corners[0].legal.bicycle!.speedKmh).toBe(4);
    expect(at4.corners[0].legal.bicycle!.stopM).toBeCloseTo(3.17, 1);
    expect(at4.corners[0].danger).not.toContain("bicycle");
    expect(at4.cornerRaw).toBeLessThan(now.cornerRaw);
    expect(at4.midRaw).toBe(now.midRaw);
    // 数値のない「徐行」は時速10km（歩道の徐行と同じ）なので変わらない。義務がなければ（required が false）以前と同じ
    expect(left(screenLink(approach(null), baseline, link(), d, beh, undefined, undefined, corners(7))).corners[0]).toEqual(now.corners[0]);
    expect(left(screenLink(approach(4, false), baseline, link(), d, beh, undefined, undefined, corners(7)))).toEqual(now);
  });

  it("規則に反して歩道を走る人には、交差点の手前の上限も当てない", () => {
    const s = structuredClone(baseline);
    s.mobilities.bicycle.zones.sidewalk.cornerApproach = { value: { required: true, distanceM: 30, speedKmh: 2 }, source: "law", evidence: [], note: "", confidence: "high", choiceId: null };
    const a = screenLink(s, null, link(), d, beh, undefined, undefined, corners(7))!;
    const b = screenLink(baseline, null, link(), d, beh, undefined, undefined, corners(7))!;
    // 現行法では自転車は標識がないと歩道を通れない。歩道を走る自転車は規則に反した分だけなので、角の値は変わらない
    expect(a.sides.map((x) => x.cornerRaw)).toEqual(b.sides.map((x) => x.cornerRaw));
  });

  it("横断面に勾配と進む先の角が付く（右側は逆向き）", () => {
    const L = link({ gradePct: 3 });
    const ix: CornerIndex = new Map([[cornerKey("L1", "right"), [{ id: "X#1", end: "start", sightM: 5, crossPedPerHour: 100, crossWidthM: 2 }]]]);
    const right = linkToSection(L, 1, undefined, ix)!;
    expect(right.gradePct).toBe(-3);
    expect(right.endCorner?.id).toBe("X#1");
    expect(linkToSection(L, 0, undefined, ix)!.endCorner).toBeUndefined();
  });
});
