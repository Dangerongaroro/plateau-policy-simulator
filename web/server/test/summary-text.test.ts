// 画面のまとめの定型文（app/src/lib/summary.ts）を、実際の実行結果で確かめる（監査 opus2 必-4・必-5・必-6・推-2・推-12）。
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runScenario } from "@pls/sim";
import { RuleSpec } from "@pls/schema";
import { loadCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../src/defaults.ts";
import { runAmendment } from "../src/run.ts";
import { changedPathsOf, draftArticles, draftSpec, parseKnobsId } from "../src/inverse/draft.ts";
import { NEAR_ZERO, buildSummary, metricViews, pinnedCornerLimits, riskCornerNote, ruleDiffs, splitParen, streetReason } from "../../app/src/lib/summary.ts";
import type { RunResult } from "../../app/src/types.ts";

const DATA = fileURLToPath(new URL("../../data/", import.meta.url));
const ok = existsSync(DATA + "city/roads.json") && existsSync(DATA + "city/intersections.json");
const base = JSON.parse(readFileSync(DATA + "baseline/current-law.articles.json", "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(DATA + "baseline/current-law.rulespec.json", "utf8")));

async function run(id: string): Promise<RunResult> {
  const k = parseKnobsId(id)!;
  const spec = draftSpec(gold, k);
  const r = await runAmendment({
    provider: null as never, interpreter: null as never, city: loadCity(DATA), baseArticles: base, newArticles: draftArticles(base, k).newArticles,
    behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND, onStage: () => undefined,
    fixed: { base: gold, amended: spec, changedPaths: changedPathsOf(gold, spec) },
    simulate: async (s, section, demand) => runScenario(s, section, demand, DEFAULT_BEHAVIOR, DEFAULT_METRIC_CONFIG, { seeds: 3, durationS: 120, warmUpS: 30, seedOffset: 1 }) as never,
  });
  return r as unknown as RunResult;
}
const text = (b: ReturnType<typeof buildSummary>) => [...b.lead, ...b.paras.flat()].join("");

describe.skipIf(!ok)("まとめの定型文（都市データがあるとき）", () => {
  it("すべての歩道を開く案: 角の文が足し算に読めない。カードは改善を緑にする。見通しの母数は「歩道に面した角」", async () => {
    const r = await run("b00-k00-v04");
    const b = buildSummary(r, "テスト案", []);
    const t = text(b);
    const cs = r.summary.city.corners!;
    expect(cs.dangerAfter).toBe(cs.byMobility.bicycle!.after);
    // 主な主体（変化のいちばん大きい主体）の角が、ほかの主体の角をすべて含むときは、足し算に見えない書き方にする。
    // 2026-11-15: JARTIC の「普通自転車歩道通行可」を入れてから、現行法でも自転車の角があり、主な主体が歩道モードのキックボードになる
    // （その角は全体を含まない）。そのときは「〜も含めると、A か所から B か所」と全体を添える
    const by = cs.byMobility as Record<string, { before: number; after: number }>;
    const main = Object.entries(by).filter(([, v]) => v.after !== v.before).sort((a, b) => Math.abs(b[1].after - b[1].before) - Math.abs(a[1].after - a[1].before))[0][1];
    if (main.after === cs.dangerAfter) {
      expect(t).not.toContain(`含めると、${cs.dangerBefore}か所から${cs.dangerAfter}か所`);
      // 長い括弧にせず、2 つの文に分ける（監査 opus3 任-b）
      expect(t).toContain(`${cs.dangerAfter.toLocaleString("ja-JP")}か所に増えます。現行法の${cs.dangerBefore}か所（`);
    } else {
      expect(t).toContain(`含めると、${cs.dangerBefore.toLocaleString("ja-JP")}か所から${cs.dangerAfter.toLocaleString("ja-JP")}か所）。`);
    }
    expect(t).not.toContain("改正案ではその角も");
    // 通行ルールの言い直しと坂の文は、1 段落目に入れない
    expect(b.paras[0].join("")).not.toMatch(/坂道|通れるようになります/);
    const km = b.cards.find((c) => c.label.startsWith("歩道を通れる道路"))!;
    expect(km.dir).toBe("better");
    expect(km.delta).toBe("▲ 長くなる（改善）");
    const corner = b.cards.find((c) => c.label === "止まりきれない角")!;
    expect(corner.notes.join("")).toContain(`歩道に面した${cs.assessed.toLocaleString("ja-JP")}か所の角のうち`);
    // 現行法で主な主体の角が 0 のときだけ「すべて〜の角」と言う
    if (main.before === 0) expect(corner.notes.join("")).toContain("すべて自動配送ロボットの角");
    else expect(corner.notes.join("")).not.toContain("すべて");
    // 差がある量に灰色（same / neutral）を使わない
    for (const c of b.cards) if (c.dir === "same") expect(c.delta).not.toMatch(/[▲▼]/);
  }, 120000);

  it("良くなる指標と悪くなる指標は 2 つの文に分け、「〜が、〜でしたが、」と崩れない。悪化の代表はヒヤリハットか角での出会い頭を先にする", async () => {
    const r = await run("b00-k00-v04");
    const st = r.summary.street!;
    // 悪化がヒヤリハットのとき
    const b1 = buildSummary(r, "テスト案", []);
    if (b1.worsened.some((v) => v.key === "ped_conflict_near_miss")) expect(b1.worsened[0].key).toBe("ped_conflict_near_miss");
    // 現行法でほぼ 0 の指標だけが悪くなるとき
    const m = structuredClone(st.metrics) as Record<string, { before: number; after: number; diff: number; significant: boolean }>;
    for (const k of Object.keys(m)) m[k].significant = false;
    m.ped_conflict_severe = { ...m.ped_conflict_severe, before: 260, after: 81, diff: -179, significant: true };
    m.micro_car_near_miss = { ...m.micro_car_near_miss, before: 0, after: 1.2, diff: 1.2, significant: true };
    const r2 = { ...r, summary: { ...r.summary, street: { ...st, metrics: m } } } as RunResult;
    const t = text(buildSummary(r2, "テスト案", []));
    expect(t).not.toMatch(/が、[^。]*でしたが、/);
    expect(t).toContain("一方、自転車などと車の50cm未満の接近は、現行法ではほぼ0でしたが、改正案では増えます。");
  }, 120000);

  it("結論の文に、止まりきれない角の増減を入れる。簡易危険度が下がる案では「一方、」でつなぐ（監査 opus3 推-E）", async () => {
    const r = await run("b00-k00-v04");
    const c = r.summary.city, cs = c.corners!;
    const lead = buildSummary(r, "テスト案", []).lead.join("");
    const n = (x: number) => x.toLocaleString("ja-JP");
    expect(cs.dangerAfter).toBeGreaterThan(cs.dangerBefore);
    // 解消する角もあるときは「新たに…で生じ、…で解消して、合計では」を挟む（監査 final-app 推-1）
    expect(lead).toContain(cs.resolved > 0
      ? `止まりきれない角は、新たに${n(cs.newlyDanger)}か所で生じ、${n(cs.resolved)}か所で解消して、合計では${n(cs.dangerBefore)}か所から${n(cs.dangerAfter)}か所に増えます。`
      : `止まりきれない角は${n(cs.dangerBefore)}か所から${n(cs.dangerAfter)}か所に増えます。`);
    expect(lead).toContain(c.riskUp ? "また、建物などで見通しの悪い角のうち" : "一方、建物などで見通しの悪い角のうち");
    // 簡易危険度の文 → 角の文 → 通りの文の順
    expect(lead.indexOf("簡易危険度")).toBeLessThan(lead.indexOf("止まりきれない角"));
    expect(lead.indexOf("止まりきれない角")).toBeLessThan(lead.indexOf("で確かめると"));
    if (c.riskDown > 0) expect(riskCornerNote(r)).toContain("角が増えても、区間の値は下がることがあります");
    // 角が変わらなければ結論に角の文を入れない
    const r2 = { ...r, summary: { ...r.summary, city: { ...c, corners: { ...cs, dangerAfter: cs.dangerBefore } } } } as RunResult;
    expect(buildSummary(r2, "テスト案", []).lead.join("")).not.toContain("止まりきれない角");
    expect(riskCornerNote(r2)).toBeNull();
  }, 120000);

  it("新たに止まりきれなくなる角と解消する角が両方あるときは差し引きだと書き、増える主体と減る主体を両方書く（監査 final-app 推-1）", async () => {
    const r = await run("b30-kxx-vsl-a04"); // デモ 3 と同じ組
    const cs = r.summary.city.corners!;
    const n = (x: number) => x.toLocaleString("ja-JP");
    const b = buildSummary(r, "テスト案", []);
    expect(cs.newlyDanger).toBeGreaterThan(0);
    expect(cs.resolved).toBeGreaterThan(0);
    expect(b.lead.join("")).toContain(`止まりきれない角は、新たに${n(cs.newlyDanger)}か所で生じ、${n(cs.resolved)}か所で解消して、合計では${n(cs.dangerBefore)}か所から${n(cs.dangerAfter)}か所に`);
    const bike = cs.byMobility.bicycle!, sc = cs.byMobility.escooter_sidewalk!;
    expect(bike.after).toBeGreaterThan(bike.before);
    expect(sc.after).toBeLessThan(sc.before);
    const t = text(b);
    expect(t).toContain(`自転車では${n(bike.before)}か所から${n(bike.after)}か所に増え、電動キックボード（歩道モード）では${n(sc.before)}か所から${n(sc.after)}か所に減ります。`);
    const card = b.cards.find((c) => c.label === "止まりきれない角")!;
    expect(card.notes.join("")).toContain(`新たに止まりきれなくなる${n(cs.newlyDanger)}か所と、解消する${n(cs.resolved)}か所の差し引きです。`);
    // 増えるだけの案は、これまでどおり
    const r1 = await run("b30-kxx-vsl");
    const c1 = r1.summary.city.corners!;
    expect(c1.resolved).toBe(0);
    expect(buildSummary(r1, "テスト案", []).lead.join("")).toContain(`止まりきれない角は${n(c1.dangerBefore)}か所から${n(c1.dangerAfter)}か所に増えます。`);
  }, 120000);

  it("速さの上限は、隣の行どうしで「以下」にそろえる（監査 opus3 任-a）", async () => {
    const r = await run("b00-kxx-v06");
    const sp = ruleDiffs(r, []).filter((d) => d.kind === "speed");
    expect(sp.length).toBeGreaterThan(0);
    for (const d of sp) { expect(d.change).toMatch(/時速6km以下に$/); expect(d.change).not.toContain("まで"); }
  }, 120000);

  it("交差点の手前の速さの規定は、通行ルールの文と角の文に出る（2026-11-15）", async () => {
    const r = await run("b30-kxx-vsl-a04");
    const d = ruleDiffs(r, []).filter((x) => x.field === "cornerApproach");
    expect(d.map((x) => [x.mob, x.zone, x.before, x.after])).toEqual([
      ["bicycle", "sidewalk", "定めなし", "交差点の手前30m以内は時速4km以下"],
      ["escooter_sidewalk", "sidewalk", "定めなし", "交差点の手前30m以内は時速4km以下"],
    ]);
    expect(d.every((x) => x.mergedBike)).toBe(true); // 歩道上の自転車通行部分も同じなので 1 行にまとめる
    expect(d[0].sentence).toBe("自転車が歩道を通るとき、交差点の手前30m以内では、時速4km以下で徐行します。");
    expect(d[0].quote).toContain("交差点の手前の側端から前に三十メートル以内");
    const t = text(buildSummary(r, "テスト案", []));
    expect(t).toContain("止まるまでの距離は、改正案の上限（交差点の手前30m以内は時速4km以下）の速さで計算しています。");
    // 規定のない案には出さない
    expect(text(buildSummary(await run("b30-kxx-vsl"), "テスト案", []))).not.toContain("交差点の手前");
  }, 120000);

  it("現行法でほぼ0の件数の指標は、現行法を100とした値にしない（監査 opus3 任-g）", async () => {
    const r = await run("b00-kxx-v06");
    const m = structuredClone(r.summary.street!.metrics) as Record<string, { before: number; after: number; diff: number; significant: boolean }>;
    m.micro_car_close_pass_same = { before: 0.3, after: 2.96, diff: 2.66, significant: false };
    const r2 = { ...r, summary: { ...r.summary, street: { ...r.summary.street!, metrics: m } } } as RunResult;
    const v = metricViews(r2).find((x) => x.key === "micro_car_close_pass_same")!;
    expect(0.3).toBeLessThan(NEAR_ZERO);
    expect(v.idx).toBeNull();
    expect(v.move).toBe("same");
  }, 120000);
});

describe("増減のピルの括弧（監査 opus3 推-C）", () => {
  it("括弧の部分を 1 つの塊に分ける", () => {
    expect(splitParen("▼ 91区間で下がる（改善）")).toEqual([{ text: "▼ 91区間で下がる", paren: false }, { text: "（改善）", paren: true }]);
    expect(splitParen("▲ 1,082か所増える（悪化）").map((x) => x.text).join("")).toBe("▲ 1,082か所増える（悪化）");
    expect(splitParen("変わりません")).toEqual([{ text: "変わりません", paren: false }]);
  });
});

// 公開版の実行結果（app/demo-public/demo。デモ 3 と、名前のない道路をシミュレーションした案）
const DEMO = fileURLToPath(new URL("../../app/demo-public/demo/", import.meta.url));
const demo = (name: string) => JSON.parse(readFileSync(DEMO + name, "utf8")) as RunResult;
const demoOk = existsSync(DEMO + "run-bike-sidewalk-3m-corner4kmh.json") && existsSync(DEMO + "run-inv-bxx-k25-vsl.json");

describe.skipIf(!demoOk)("デモ 3・名前のない道路の文（監査 final-recheck）", () => {
  it("デモ 3: 交差点の手前を遅くした効果を「ではありません」と言い切らない。主な理由の文は段落 2 にだけ出す（推-2・任-2）", () => {
    const r = demo("run-bike-sidewalk-3m-corner4kmh.json");
    const b = buildSummary(r, "デモ3", []);
    const p = pinnedCornerLimits(r, metricViews(r));
    expect(p.reason).toContain("交差点の手前を遅くしたことによる差は、はっきりしません（手前の定めがないデモ1と同じ乱数で比べた結果です）。");
    expect(text(b)).not.toContain("ためではありません");
    // 段落 2 には理由と反応時間の文の両方。「仮定と限界」には反応時間の文だけを出す（SummaryScreen）
    expect(p.reaction).toMatch(/^反応時間を1\.0・1\.5秒にすると/);
    expect(b.paras.flat().filter((x) => x === p.reason)).toHaveLength(1);
    expect(b.paras.flat()).toContain(p.reaction);
  });

  it("デモ 3: 新たに生じる角と解消する角の差し引きのカードは「合計」と言う（任-1）", () => {
    const r = demo("run-bike-sidewalk-3m-corner4kmh.json");
    const cs = r.summary.city.corners!;
    const card = buildSummary(r, "デモ3", []).cards.find((c) => c.label === "止まりきれない角")!;
    expect(cs.newlyDanger).toBeGreaterThan(0);
    expect(cs.resolved).toBeGreaterThan(0);
    expect(card.dir).toBe("better");
    expect(card.delta).toBe(`▼ 合計${cs.dangerBefore - cs.dangerAfter}か所減る（改善）`);
  });

  it("名前のない道路: カードと帯で、どの道路か分かる言い方にする（任-5）", () => {
    const r = demo("run-inv-bxx-k25-vsl.json");
    expect(r.summary.street?.name ?? null).toBeNull();
    const b = buildSummary(r, "テスト案", []);
    for (const c of b.cards.slice(1, 3)) if (c.notes.some((n) => n.endsWith("での値です。"))) expect(c.notes).toContain("シミュレーションした通り（名前のない道路）での値です。");
    expect(b.cards.flatMap((c) => c.notes)).not.toContain("名前のない道路での値です。");
    expect(streetReason(r)).not.toContain("変化の大きい名前のない道路");
    expect(streetReason(r)).toContain("通り（名前のない道路）で行いました。");
  });
});
