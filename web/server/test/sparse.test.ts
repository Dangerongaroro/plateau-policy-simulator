import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { RuleSpec } from "@pls/schema";
import { affectedPaths, assemble, diffArticles, paramCatalog, SparseEntry, templateFromBaseline } from "../src/sparse.ts";
import { validateRuleSpec, walkParams } from "../src/validate.ts";

const base = new URL("../../data/baseline/", import.meta.url);
const baseline: RuleSpec = JSON.parse(readFileSync(new URL("current-law.rulespec.json", base), "utf8"));
const articles = JSON.parse(readFileSync(new URL("current-law.articles.json", base), "utf8"));

describe("速い解釈の組み立て", () => {
  it("土台は条文由来の値を baseline、それ以外を unspecified にする", () => {
    const t = templateFromBaseline(baseline);
    const sources = new Set([...walkParams(t)].map((x) => x.p.source));
    expect([...sources].sort()).toEqual(["baseline", "unspecified"]);
  });

  it("LLM の値を当て、その値だけを検査する", () => {
    const t = templateFromBaseline(baseline);
    const a63 = articles.find((a: any) => a.articlePath.startsWith("第六十三条の四"));
    const quote = a63.text.slice(0, 30);
    const built = assemble(t, {
      title: "テスト", summary: "テスト", entries: [{
        path: "/mobilities/bicycle/zones/sidewalk/access", value: "conditional", source: "law",
        evidence: [{ docId: a63.docId, articlePath: a63.articlePath, quote, supports: "歩道を通れる条件" }], note: "", confidence: "high", choiceId: null,
      }],
      conditions: [{ zonePath: "/mobilities/bicycle/zones/sidewalk", conditions: [{ type: "signage", sign: "bicycle_sidewalk_ok" }], requirements: [] }],
      carPassingAppliesTo: null, interpretationChoices: [], outOfScope: [], openQuestions: [],
    }, t);
    expect(built.problems).toEqual([]);
    expect(built.llmPaths.size).toBe(1);
    const v = validateRuleSpec(built.spec, articles, { onlyPaths: built.llmPaths });
    expect(v.ok).toBe(true);
    expect(built.spec.mobilities.bicycle.zones.sidewalk.conditions).toEqual([{ type: "signage", sign: "bicycle_sidewalk_ok" }]);
  });

  it("存在しない場所はエラーにする", () => {
    const t = templateFromBaseline(baseline);
    const built = assemble(t, { title: "", summary: "", entries: [{ path: "/mobilities/unicycle/x", value: 1, source: "law", evidence: [{ docId: "x", articlePath: "x", quote: "xxxxxx", supports: "" }], note: "", confidence: "low", choiceId: null }], conditions: [], carPassingAppliesTo: null, interpretationChoices: [], outOfScope: [], openQuestions: [] }, t);
    expect(built.problems.length).toBe(1);
  });
});

describe("改正の差分", () => {
  it("変わった条と、それを根拠にしていた値を見つける", () => {
    const after = structuredClone(articles);
    const i = after.findIndex((a: any) => a.articlePath.startsWith("第六十三条の四"));
    after[i].text = after[i].text.replace("歩道を通行することができる", "有効幅員三メートル以上の歩道を通行することができる");
    const diff = diffArticles(articles, after);
    expect(diff.changed.length).toBe(1);
    const aff = affectedPaths(baseline, diff, after);
    expect(aff.some((a) => a.path.startsWith("/mobilities/bicycle/zones/sidewalk"))).toBe(true);
    // 書き換えた文言を引用していた値は「古い根拠」になる
    expect(aff.some((a) => a.stale)).toBe(true);
  });
});

describe("交差点の手前の速さ（cornerApproach、2026-11-15）", () => {
  const added = { docId: "335AC0000000105", lawTitle: "道路交通法", articlePath: "第六十三条の四第三項", text: "第一項の場合において、普通自転車は、交差点の手前の側端から前に三十メートル以内の歩道の部分においては、時速四キロメートル以下で徐行しなければならない。" };
  const quote = "交差点の手前の側端から前に三十メートル以内の歩道の部分においては、時速四キロメートル以下で徐行しなければならない";
  const entry = (value: unknown) => ({
    path: "/mobilities/bicycle/zones/sidewalk/cornerApproach", value, source: "law" as const,
    evidence: [{ docId: added.docId, articlePath: added.articlePath, quote, supports: "交差点の手前" }], note: "", confidence: "high" as const, choiceId: null,
  });
  it("AI に返させる値の一覧に、28 区画すべての cornerApproach が載る", () => {
    const lines = paramCatalog(templateFromBaseline(baseline)).split("\n").filter((l) => l.includes("/cornerApproach = "));
    expect(lines.length).toBe(28);
    expect(lines[0]).toContain('{"required":false,"distanceM":null,"speedKmh":null}');
  });
  it("AI の値の形（距離つき）を落とさずに受け取り、組み立てて検査に通る", () => {
    const e = SparseEntry.parse(entry({ required: true, distanceM: 30, speedKmh: 4 }));
    expect(e.value).toEqual({ required: true, distanceM: 30, speedKmh: 4 });
    // 側方通過の減速の形（距離なし）も、今までどおり受け取れる
    expect(SparseEntry.parse({ ...entry(null), path: "/carPassing/slowWhenClose", value: { required: true, speedKmh: null } }).value).toEqual({ required: true, speedKmh: null });
    const t = templateFromBaseline(baseline);
    const built = assemble(t, { title: "t", summary: "t", entries: [e], conditions: [], carPassingAppliesTo: null, interpretationChoices: [], outOfScope: [], openQuestions: [] }, t);
    const v = validateRuleSpec(built.spec, [...articles, added], { onlyPaths: built.llmPaths });
    expect(v.ok).toBe(true);
    expect(built.spec.mobilities.bicycle.zones.sidewalk.cornerApproach.value.speedKmh).toBe(4);
  });
  it("引用にない距離・速さは、law ならエラー", () => {
    const t = templateFromBaseline(baseline);
    for (const value of [{ required: true, distanceM: 30, speedKmh: 6 }, { required: true, distanceM: 20, speedKmh: 4 }]) {
      const built = assemble(t, { title: "t", summary: "t", entries: [SparseEntry.parse(entry(value))], conditions: [], carPassingAppliesTo: null, interpretationChoices: [], outOfScope: [], openQuestions: [] }, t);
      const v = validateRuleSpec(built.spec, [...articles, added], { onlyPaths: built.llmPaths });
      expect(v.ok).toBe(false);
      expect(v.issues.some((i) => i.message.includes("交差点の手前の"))).toBe(true);
    }
  });
  it("値のない古い RuleSpec も検査に通り、定めなしとして読む", () => {
    const old = structuredClone(baseline) as any;
    for (const r of Object.values(old.mobilities) as any[]) for (const z of Object.values(r.zones) as any[]) delete z.cornerApproach;
    const v = validateRuleSpec(old, articles);
    expect(v.ok).toBe(true);
    expect(v.spec!.mobilities.bicycle.zones.sidewalk.cornerApproach.value.required).toBe(false);
  });
});
