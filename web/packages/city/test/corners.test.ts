import { describe, expect, it } from "vitest";
import { Intersection, type RoadLink } from "@pls/schema";
import { buildCornerIndex } from "../src/index.ts";

const link = (id: string): RoadLink => ({
  id, centerline: [[139.7630, 35.6800], [139.7630, 35.68135]], lengthM: 150, roadwayWidthM: 10, hasMedian: false,
  lanesEstimated: 3, oneWay: null, speedLimitKmh: null, signs: [], elevated: false, source: {},
  sides: [
    { side: "left", sidewalkWidthM: 3, effectiveSidewalkWidthM: 2.5, obstructionWidthM: 0.5 },
    { side: "right", sidewalkWidthM: 3, effectiveSidewalkWidthM: 2.5, obstructionWidthM: 0.5 },
  ],
});

/** 角が 1 つの交差点。sight の中身だけを変えて試す */
const ix = (sight: Record<string, unknown>) => Intersection.parse({
  id: "x1", center: [139.763, 35.68], areaM2: 100,
  approaches: [
    { linkId: "A", end: "start", bearingDeg: 0, gapM: 1, roadwayWidthM: 10, crossingLengthMEstimated: 10 },
    { linkId: "B", end: "start", bearingDeg: 90, gapM: 1, roadwayWidthM: 10, crossingLengthMEstimated: 10 },
  ],
  corners: [{
    between: ["A", "B"], angleDeg: 90, sidewalkAreaM2: 10,
    sides: [{ linkId: "A", side: "left", effectiveSidewalkWidthM: 2.5 }, { linkId: "B", side: "right", effectiveSidewalkWidthM: 2.5 }],
    sight: { distanceM: 6, paths: ["sidewalk", "sidewalk"], byEyeHeightM: { "1.0": 6, "1.5": 8 }, capped: false, conflictPoint: [139.763, 35.68], ...sight },
  }],
});

describe("角の見通しをさえぎった物（都市設備・植生を足した intersections.json）", () => {
  const links = [link("A"), link("B")];
  it("さえぎった物の種類・所・gml:id と、建物だけの見通しを角の情報に持たせる", () => {
    const { corners } = buildCornerIndex([ix({ blockedBy: "tree", blockPoint: [139.7631, 35.6801], blockerId: "veg_1", blockerLabel: "高木（3m以上）", buildingOnlyM: 16 })], links, new Map());
    const c = corners.get("x1#0")!;
    expect(c.sightM).toBe(6);
    expect(c.blockedBy).toBe("tree");
    expect(c.blockPoint).toEqual([139.7631, 35.6801]);
    expect(c.blockerId).toBe("veg_1");
    expect(c.buildingOnlyM).toBe(16);
  });
  it("前の版（建物だけ）のデータでは、さえぎった物は建物、建物だけの見通しは見通しと同じとする", () => {
    const c = buildCornerIndex([ix({})], links, new Map()).corners.get("x1#0")!;
    expect(c.blockedBy).toBe("building");
    expect(c.buildingOnlyM).toBe(6);
    expect(c.blockerId).toBeNull();
  });
  it("40m まで見通せた角には、さえぎった物がない", () => {
    const c = buildCornerIndex([ix({ distanceM: 40, byEyeHeightM: { "1.0": 40, "1.5": 40 }, capped: true, blockedBy: null })], links, new Map()).corners.get("x1#0")!;
    expect(c.blockedBy).toBeNull();
  });
  it("さえぎった物の種類は 4 つだけ", () => {
    expect(() => ix({ blockedBy: "car" })).toThrow();
  });
});
