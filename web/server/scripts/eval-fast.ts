// 速い解釈（定めのある値だけ・改正は差分だけ）の時間と精度を測る。
// 使い方: npx tsx scripts/eval-fast.ts [claude-cli|deepseek-opencode]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { Interpreter } from "../src/interpret.ts";
import { ClaudeCliProvider } from "../src/llm/claudeCli.ts";
import { DeepSeekOpenCodeProvider } from "../src/llm/deepseekOpenCode.ts";
import { walkParams } from "../src/validate.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const provider = process.argv[2] === "deepseek-opencode" ? new DeepSeekOpenCodeProvider() : new ClaudeCliProvider();
const articles = JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.articles.json"), "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.rulespec.json"), "utf8")));
const interp = new Interpreter(join(WEB, "data/cache/interpret-eval"), gold);

const t0 = Date.now();
const out = await interp.interpretSparse(provider, articles, "current", { noCache: process.argv.includes("--no-cache") });
const sec1 = (Date.now() - t0) / 1000;
const goldMap = new Map([...walkParams(gold)].map(({ path, p }) => [path, p]));
const filled = new Set(out.filledFromBaseline);
const rows = [...walkParams(out.doc.spec)].map(({ path, p }) => ({ path, match: JSON.stringify(goldMap.get(path)?.value) === JSON.stringify(p.value), gsrc: goldMap.get(path)?.source, byLlm: !filled.has(path) }));
// 基準線で埋めた値は正解そのものなので、一致率には数えない。正解で条文由来の値のうち、LLM が自分で返した割合（網羅）と、その一致（正確さ）を分ける
const goldLaw = rows.filter((r) => r.gsrc === "law" || r.gsrc === "interpretation");
const coverage = `${(100 * goldLaw.filter((r) => r.byLlm).length / goldLaw.length).toFixed(1)}%（${goldLaw.filter((r) => r.byLlm).length}/${goldLaw.length}）`;
const llmRows = rows.filter((r) => r.byLlm);
const pct = (xs: typeof rows) => `${(100 * xs.filter((r) => r.match).length / xs.length).toFixed(1)}%（${xs.filter((r) => r.match).length}/${xs.length}）`;

// 改正の例: 自転車は「有効幅員三メートル以上の歩道」を標識なしで通れる（号を新設）
const after = structuredClone(articles);
const i = after.findIndex((a: any) => a.articlePath === "第六十三条の四第一項第一号");
after.splice(i + 1, 0, { ...after[i], articlePath: "第六十三条の四第一項第一号の二", text: "当該歩道の有効幅員が三メートル以上であるとき。" });
const t1 = Date.now();
const am = await interp.interpretAmendment(provider, articles, after, { noCache: true });
const sec2 = (Date.now() - t1) / 1000;
const z = am.doc.spec.mobilities.bicycle.zones.sidewalk;

const report = {
  provider: provider.id,
  interpret: { seconds: sec1, ok: out.ok, attempts: out.attempts, llmValues: rows.length - out.filledFromBaseline.length, errors: out.issues.filter((x) => x.level === "error").length,
    coverageOfGoldLawValues: coverage,
    accuracyOfLlmValues: pct(llmRows),
    accuracyOfLlmZoneAccess: llmRows.some((r) => r.path.endsWith("/access")) ? pct(llmRows.filter((r) => r.path.endsWith("/access"))) : "-" },
  amend: { seconds: sec2, ok: am.ok, attempts: am.attempts, changedPaths: am.changedPaths, autoReverted: am.autoReverted,
    bicycleSidewalk: { access: z.access.value, conditions: z.conditions }, issues: am.issues.slice(0, 8).map((x) => `${x.level} ${x.path} ${x.message}`) },
  mismatches: llmRows.filter((r) => !r.match).map((r) => r.path).slice(0, 30),
};
mkdirSync(join(WEB, "data/eval"), { recursive: true });
writeFileSync(join(WEB, `data/eval/fast-${provider.id}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
