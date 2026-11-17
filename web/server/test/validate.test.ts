import { describe, expect, it } from "vitest";
import { numbersIn, parseKanjiNumber } from "../src/validate.ts";

describe("漢数字", () => {
  it.each([
    ["六", 6], ["十", 10], ["十六", 16], ["二十", 20], ["百二十", 120], ["千九百", 1900],
    ["一万二千", 12000], ["〇・七五", 0.75], ["三", 3],
  ])("%s → %d", (s, n) => expect(parseKanjiNumber(s)).toBe(n));

  it("文章から数を拾う", () => {
    expect(numbersIn("最高速度は、毎時二十キロメートルとする")).toContain(20);
    expect(numbersIn("十六歳未満の者")).toContain(16);
    expect(numbersIn("長さ１９０センチメートル、幅60センチメートル")).toEqual(expect.arrayContaining([190, 60]));
  });
});

import { validateRuleSpec } from "../src/validate.ts";
import { readFileSync } from "node:fs";
describe("引用の検査", () => {
  it("基準線（正解）の RuleSpec は条文の束に対して検査を通る", () => {
    const base = new URL("../../data/baseline/", import.meta.url);
    const spec = JSON.parse(readFileSync(new URL("current-law.rulespec.json", base), "utf8"));
    const arts = JSON.parse(readFileSync(new URL("current-law.articles.json", base), "utf8"));
    const r = validateRuleSpec(spec, arts);
    expect(r.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(r.issues.filter((i) => i.message.includes("条の位置"))).toEqual([]);
  });
  it("条文にない引用はエラー", () => {
    const base = new URL("../../data/baseline/", import.meta.url);
    const spec = JSON.parse(readFileSync(new URL("current-law.rulespec.json", base), "utf8"));
    const arts = JSON.parse(readFileSync(new URL("current-law.articles.json", base), "utf8"));
    spec.mobilities.bicycle.zones.sidewalk.access.evidence[0].quote = "これは条文に存在しない文言です";
    expect(validateRuleSpec(spec, arts).ok).toBe(false);
  });
});

describe("数の取り出し（単位つきだけ）", () => {
  it("十分な・一時停止・一般は数ではない", () => {
    expect(numbersIn("十分な間隔がないときは")).toEqual([]);
    expect(numbersIn("一時停止しなければならない")).toEqual([]);
    expect(numbersIn("一般原動機付自転車")).toEqual([]);
  });
  it("単位つきの数は拾う", () => {
    expect(numbersIn("毎時二十キロメートル")).toContain(20);
    expect(numbersIn("〇・七五メートル以上")).toContain(0.75);
    expect(numbersIn("十六歳未満")).toContain(16);
  });
});
