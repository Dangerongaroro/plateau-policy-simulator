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
import { buildSummary } from "../../app/src/lib/summary.ts";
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
    expect(t).not.toContain(`含めると、${cs.dangerBefore}か所から${cs.dangerAfter}か所`);
    expect(t).toContain(`（現行法の${cs.dangerBefore}か所は自動配送ロボットの角で、改正案ではその角も歩道を走る自転車の${cs.dangerAfter}か所に含まれます）`);
    // 通行ルールの言い直しと坂の文は、1 段落目に入れない
    expect(b.paras[0].join("")).not.toMatch(/坂道|通れるようになります/);
    const km = b.cards.find((c) => c.label.startsWith("歩道を通れる道路"))!;
    expect(km.dir).toBe("better");
    expect(km.delta).toBe("▲ 長くなる（改善）");
    const corner = b.cards.find((c) => c.label === "止まりきれない角")!;
    expect(corner.notes.join("")).toContain(`歩道に面した${cs.assessed.toLocaleString("ja-JP")}か所の角のうち`);
    expect(corner.notes.join("")).toContain("すべて自動配送ロボットの角");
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
});
