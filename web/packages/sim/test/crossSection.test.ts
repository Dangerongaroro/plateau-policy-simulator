import { describe, expect, it } from "vitest";
import { applyRoadMeasures, buildCrossSection } from "../src/index.ts";
import { SECTION, section } from "./helpers.ts";

const strip = (cs: ReturnType<typeof buildCrossSection>) => cs.map(({ zone, yMin, yMax }) => ({ zone, yMin, yMax }));

describe("buildCrossSection", () => {
  it("section.zones を建物側から y 範囲にする", () => {
    const cs = buildCrossSection(section([
      { zone: "sidewalk", widthM: 2.5 },
      { zone: "sidewalk_bike", widthM: 2.0 },
      { zone: "bike_lane", widthM: 1.5 },
      { zone: "roadway", widthM: 7.5 },
    ]));
    expect(strip(cs)).toEqual([
      { zone: "sidewalk", yMin: 0, yMax: 2.5 },
      { zone: "sidewalk_bike", yMin: 2.5, yMax: 4.5 },
      { zone: "bike_lane", yMin: 4.5, yMax: 6.0 },
      { zone: "roadway", yMin: 6.0, yMax: 13.5 },
    ]);
    expect(cs.warnings).toEqual([]);
  });

  it("幅が下限に足りなければ警告する", () => {
    const cs = buildCrossSection(section([
      { zone: "sidewalk", widthM: 1.5 },
      { zone: "bike_lane", widthM: 1.2 },
      { zone: "roadway", widthM: 5.0 },
    ]));
    expect(cs.warnings).toHaveLength(3); // 歩道 < 2m、通行帯 < 1.5m、車線 2.5m < 2.75m
  });
});

describe("applyRoadMeasures（道路側の措置の切り出し）", () => {
  it("自転車専用通行帯と歩道上の通行部分を切り出し、標識を足す", () => {
    const { section: s, warnings } = applyRoadMeasures(SECTION, [
      { kind: "add_bike_lane", widthM: 1.5, takeFrom: "roadway" },
      { kind: "add_sidewalk_bike_part", widthM: 2.0, takeFrom: "sidewalk" },
    ]);
    expect(warnings).toEqual([]);
    expect(s.zones).toEqual([
      { zone: "sidewalk", widthM: 2.5 },
      { zone: "sidewalk_bike", widthM: 2.0 },
      { zone: "bike_lane", widthM: 1.5 },
      { zone: "roadway", widthM: 7.5 },
    ]);
    expect(s.signs).toContain("bike_lane_designated");
    expect(s.signs).toContain("sidewalk_bike_part");
    expect(SECTION.zones).toHaveLength(2); // 元の区間は変えない
  });

  it("幅が足りなければ切り出さずに警告する", () => {
    // 歩道 4.5m から 3.0m を切ると歩行者用 1.5m（< 2m）。車道 9m・2 車線から 4m を切ると車線 2.5m（< 2.75m）
    const { section: s, warnings } = applyRoadMeasures(SECTION, [
      { kind: "add_bike_lane", widthM: 4.0, takeFrom: "roadway" },
      { kind: "add_sidewalk_bike_part", widthM: 3.0, takeFrom: "sidewalk" },
    ]);
    expect(s.zones.map((z) => z.zone)).toEqual(["sidewalk", "roadway"]);
    expect(warnings).toHaveLength(2);
    expect(warnings.join("\n")).toMatch(/歩行者用部分/);
    expect(warnings.join("\n")).toMatch(/車線幅/);
  });
});
