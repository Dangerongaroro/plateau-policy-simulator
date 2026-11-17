// 改正の解釈（現行法の基準線を土台に、変わった条だけ）の時間と結果を測る。
// 使い方: npx tsx scripts/eval-amend.ts [claude-cli|deepseek-opencode]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { Interpreter } from "../src/interpret.ts";
import { ClaudeCliProvider } from "../src/llm/claudeCli.ts";
import { DeepSeekOpenCodeProvider } from "../src/llm/deepseekOpenCode.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const provider = process.argv[2] === "deepseek-opencode" ? new DeepSeekOpenCodeProvider() : new ClaudeCliProvider();
const articles = JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.articles.json"), "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.rulespec.json"), "utf8")));
const interp = new Interpreter(join(WEB, "data/cache/interpret-eval"), gold);
interp.baselineArticles = articles;

const ONLY = process.argv[3]; 
const cases0: { name: string; edit: (a: any[]) => void; expect: (s: RuleSpec) => boolean }[] = [
  { name: "号の新設（有効幅員 3m 以上の歩道は自転車通行可）",
    edit: (a) => { const i = a.findIndex((x) => x.articlePath === "第六十三条の四第一項第一号"); a.splice(i + 1, 0, { ...a[i], articlePath: "第六十三条の四第一項第一号の二", text: "当該歩道の有効幅員が三メートル以上であるとき。" }); },
    expect: (s) => s.mobilities.bicycle.zones.sidewalk.conditions.some((c) => c.type === "min_width") && s.mobilities.bicycle.zones.sidewalk.conditions.some((c) => c.type === "signage") },
  { name: "号の削除（標識による歩道通行の許可をやめる）",
    edit: (a) => { const i = a.findIndex((x) => x.articlePath === "第六十三条の四第一項第一号"); a.splice(i, 1); },
    expect: (s) => !s.mobilities.bicycle.zones.sidewalk.conditions.some((c) => c.type === "signage") },
  { name: "号に絞り込みを付ける（標識があっても有効幅員 3m 以上の歩道に限る）",
    edit: (a) => { const i = a.findIndex((x) => x.articlePath === "第六十三条の四第一項第一号"); a[i] = { ...a[i], text: "道路標識等により普通自転車が当該歩道を通行することができることとされているとき（当該歩道の有効幅員が三メートル以上のものに限る。）。" }; },
    // 絞り込みは第一号（標識）にだけかかる: 標識と幅の all_of があり、年齢などの別の場合は残り、区画全体の requirements は空
    expect: (s) => {
      const z = s.mobilities.bicycle.zones.sidewalk;
      const group = z.conditions.find((c: any) => c.type === "all_of") as any;
      return !!group && group.conditions.some((c: any) => c.type === "signage") && group.conditions.some((c: any) => c.type === "min_width")
        && z.conditions.some((c: any) => c.type === "rider_age") && (z.requirements ?? []).length === 0;
    } },
];
const cases = ONLY ? cases0.filter((c) => c.name.includes(ONLY)) : cases0;
const report: any[] = [];
for (const c of cases) {
  const after = structuredClone(articles); c.edit(after);
  const t = Date.now();
  try {
    const r = await interp.interpretAmendment(provider, articles, after, { noCache: true });
    report.push({ case: c.name, seconds: (Date.now() - t) / 1000, ok: r.ok, attempts: r.attempts, expected: c.expect(r.doc.spec), changedPaths: r.changedPaths,
      bicycleSidewalk: r.doc.spec.mobilities.bicycle.zones.sidewalk.conditions, requirements: r.doc.spec.mobilities.bicycle.zones.sidewalk.requirements, errors: r.issues.filter((i) => i.level === "error").map((i) => i.message).slice(0, 5) });
  } catch (e) { report.push({ case: c.name, error: (e as Error).message, seconds: (Date.now() - t) / 1000 }); }
}
writeFileSync(join(WEB, `data/eval/amend-${provider.id}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
