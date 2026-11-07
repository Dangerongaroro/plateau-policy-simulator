import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { BuildingDemand, RoadLink, RuleSpec } from "@pls/schema";
import { defaultBehavior } from "@pls/sim";
import { assignBuildings, attachAttrs, PASSES_PER_TRIP, screenLink } from "../src/index.ts";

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
