// 見本を作る: 改正案の条文と、その読み取り結果（改正前＝条文から作った基準線（専門家の確認前）、改正後＝AI の読み取り）を同梱する。
// 見本はこの読み取り結果を使うので、画面では AI を呼ばずにすぐ結果が出る（条文を書き換えたら通常どおり AI で読み取る）。
// 使い方: npx tsx scripts/build-samples.ts [claude-cli|deepseek-opencode]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const interp = new Interpreter(join(WEB, "data/cache/interpret"), gold);
interp.baselineArticles = articles;

const samples = [
  {
    id: "bike-sidewalk-3m",
    title: "広い歩道は、標識がなくても自転車が通れるようにする",
    description: "道路交通法第63条の4に号を加え、有効幅員3メートル以上の歩道では、標識がなくても自転車が歩道を通れるようにする改正の試案です。",
    edit: (a: any[]) => { const i = a.findIndex((x) => x.articlePath === "第六十三条の四第一項第一号"); a.splice(i + 1, 0, { ...a[i], articlePath: "第六十三条の四第一項第一号の二", text: "当該歩道の有効幅員が三メートル以上であるとき。" }); },
  },
  {
    id: "bike-sidewalk-3m-6kmh",
    title: "広い歩道は自転車が通れるようにし、歩道では時速6キロメートルまでにする",
    description: "見本1と同じく有効幅員3メートル以上の歩道では標識がなくても自転車が通れるようにし、あわせて第63条の4第2項の「徐行」に「時速6キロメートル以下で」を加える改正の試案です。見本1と比べると、速さの上限の効き目が分かります。",
    edit: (a: any[]) => {
      const i = a.findIndex((x) => x.articlePath === "第六十三条の四第一項第一号");
      a.splice(i + 1, 0, { ...a[i], articlePath: "第六十三条の四第一項第一号の二", text: "当該歩道の有効幅員が三メートル以上であるとき。" });
      const j = a.findIndex((x) => x.articlePath === "第六十三条の四第二項");
      a[j] = { ...a[j], text: a[j].text.replace("を徐行しなければならず", "を時速六キロメートル以下で徐行しなければならず") };
    },
  },
];
mkdirSync(join(WEB, "data/samples"), { recursive: true });
for (const [n, s] of samples.entries()) {
  const after = structuredClone(articles); s.edit(after);
  const r = await interp.interpretAmendment(provider, articles, after);
  if (!r.ok) throw new Error(`${s.id}: 読み取りが検査に通らなかった`);
  writeFileSync(join(WEB, `data/samples/${s.id}.json`), JSON.stringify({
    id: s.id, order: n + 1, title: s.title, description: s.description, newArticles: after,
    fixed: { base: gold, amended: r.doc.spec, changedPaths: r.changedPaths },
    meta: { provider: provider.id, model: r.doc.meta.model, createdAt: new Date().toISOString() },
  }, null, 1));
  console.log(s.id, "ok", r.changedPaths);
}
