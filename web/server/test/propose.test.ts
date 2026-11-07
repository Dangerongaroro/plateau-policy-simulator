import { describe, expect, it } from "vitest";
import { applyAmendments, badnessRatio } from "../src/propose.ts";

describe("提案の判定", () => {
  it("小さいほど良い指標は 案÷基準", () => expect(badnessRatio("ped_conflict_near_miss", 100, 50)).toBe(0.5));
  it("大きいほど良い指標は 基準÷案（下がると悪化）", () => {
    expect(badnessRatio("served_demand_ratio", 1.0, 0.8)).toBeCloseTo(1.25);
    expect(badnessRatio("ped_speed_ratio", 0.8, 1.0)).toBeCloseTo(0.8);
  });
  it("改正前の文言を置き換え、見つからなければエラー", () => {
    const arts = [{ docId: "X", lawTitle: "法", articlePath: "第一条", text: "最高速度は毎時二十キロメートルとする。" }];
    const ok = applyAmendments(arts, [{ docId: "X", articlePath: "第一条", oldText: "二十", newText: "十五", reason: "" }]);
    expect(ok.articles[0].text).toContain("十五");
    expect(ok.errors).toEqual([]);
    const ng = applyAmendments(arts, [{ docId: "X", articlePath: "第一条", oldText: "三十", newText: "十", reason: "" }]);
    expect(ng.errors.length).toBe(1);
  });
});

describe("改正の位置", () => {
  it("条の中の項・ただし書を指す改正は、その条に当てる（エラーにしない）", () => {
    const arts = [{ docId: "X", lawTitle: "法", articlePath: "第六十三条の四", text: "１　本文。\n２　当該部分を徐行しなければならない。" }];
    const r = applyAmendments(arts, [{ docId: "X", articlePath: "第六十三条の四第二項", oldText: "徐行しなければ", newText: "時速六キロメートル以下で徐行しなければ", reason: "" }]);
    expect(r.errors).toEqual([]);
    expect(r.articles[0].text).toContain("時速六キロメートル以下で徐行");
  });
});
