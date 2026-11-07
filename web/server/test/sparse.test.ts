import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { RuleSpec } from "@pls/schema";
import { affectedPaths, assemble, diffArticles, templateFromBaseline } from "../src/sparse.ts";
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
