// LLM の解釈精度を、条文から作った現行法の正解 RuleSpec（基準線。専門家の確認前）と項目ごとに照合して測る。
// 使い方: npx tsx scripts/eval-interpret.ts [claude-cli|deepseek-opencode] [--no-cache]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { Interpreter } from "../src/interpret.ts";
import { ClaudeCliProvider } from "../src/llm/claudeCli.ts";
import { DeepSeekOpenCodeProvider } from "../src/llm/deepseekOpenCode.ts";
import { walkParams } from "../src/validate.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const providerId = process.argv[2] ?? "claude-cli";
const provider = providerId === "deepseek-opencode" ? new DeepSeekOpenCodeProvider() : new ClaudeCliProvider();
const articles = JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.articles.json"), "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.rulespec.json"), "utf8")));

// 照合のため、基準線での穴埋めはしない（null を渡す）
const interp = new Interpreter(join(WEB, "data/cache/interpret-eval"), null);
const t0 = Date.now();
const out = await interp.interpret(provider, articles, "current", { noCache: process.argv.includes("--no-cache") });
const spec = out.doc.spec;

const goldMap = new Map([...walkParams(gold)].map(({ path, p }) => [path, p]));
const rows: { path: string; gold: unknown; llm: unknown; goldSrc: string; llmSrc: string; match: boolean }[] = [];
for (const { path, p } of walkParams(spec)) {
  const g = goldMap.get(path);
  if (!g) continue;
  rows.push({ path, gold: g.value, llm: p.value, goldSrc: g.source, llmSrc: p.source, match: JSON.stringify(g.value) === JSON.stringify(p.value) });
}
const pct = (xs: typeof rows) => xs.length ? `${(100 * xs.filter((r) => r.match).length / xs.length).toFixed(1)}%（${xs.filter((r) => r.match).length}/${xs.length}）` : "-";
const sim = rows.filter((r) => !/helmet|minAge/.test(r.path)); // シミュレーションに効く項目
const lawGold = rows.filter((r) => r.goldSrc === "law" || r.goldSrc === "interpretation");
const access = rows.filter((r) => r.path.endsWith("/access"));
const report = {
  provider: provider.id, model: out.doc.meta.model, cached: out.cached, attempts: out.attempts, seconds: Math.round((Date.now() - t0) / 1000),
  issues: { errors: out.issues.filter((i) => i.level === "error").length, warnings: out.issues.filter((i) => i.level === "warning").length },
  stats: out.stats,
  agreement: { all: pct(rows), simulationRelevant: pct(sim), goldFromLaw: pct(lawGold), zoneAccess: pct(access) },
  mismatches: rows.filter((r) => !r.match && !/helmet/.test(r.path)).map((r) => `${r.path}: 正解 ${JSON.stringify(r.gold)}(${r.goldSrc}) / LLM ${JSON.stringify(r.llm)}(${r.llmSrc})`),
  issueList: out.issues.slice(0, 30).map((i) => `${i.level} ${i.path}: ${i.message}`),
};
mkdirSync(join(WEB, "data/eval"), { recursive: true });
const file = join(WEB, `data/eval/interpret-${provider.id}-${out.doc.meta.inputHash}.json`);
writeFileSync(file, JSON.stringify({ report, spec }, null, 1));
console.log(JSON.stringify({ ...report, mismatches: report.mismatches.slice(0, 40) }, null, 1));
console.log("保存:", file);
