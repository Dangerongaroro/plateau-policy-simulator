// 条文 → RuleSpec。LLM で解釈し、検査に落ちたら 1 回だけエラーを添えて再試行する。
// 結果はキャッシュする（提供元・モデル・プロンプト版・入力のハッシュ）。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ruleSpecJsonSchema, type RuleSpec, type RuleSpecDoc } from "@pls/schema";
import type { LlmProvider } from "./llm/provider.ts";
import { type ArticleInput, type Issue, validateRuleSpec, walkParams } from "./validate.ts";

export const INTERPRET_PROMPT_VERSION = "interpret-v2.2";

export const INTERPRET_SYSTEM = `あなたは日本の交通法令を、道路 1 区間の交通シミュレーション用の規則（RuleSpec）に変換する担当です。
規則:
1. 入力された条文だけを根拠にする。記憶している他の条文や一般常識で値を決めない。
2. 値の出どころ source:
   - "law": 引用した文言から直接読める。
   - "interpretation": 条文に根拠はあるが解釈を含む（ただし書きの射程、準用、区画の当てはめなど）。choiceId を付け、interpretationChoices に別の読み方を書く。
   - "unspecified": 入力の条文に定めがない。evidence は空。value には仮に一般的な扱いを入れてよいが、後で人の確認済みの基準線に置き換えられる。
   - "baseline" は使わない。
3. evidence.quote は入力の条文の文言を一字一句そのまま、6 文字以上で書く。要約・言い換え・省略記号は禁止。docId と articlePath は入力の見出しに書かれたものをそのまま使う。
4. source が "law" の数値は、quote の中にその数（漢数字でよい）が含まれていなければならない。
5. 区画の通行が標識・年齢・車体のモード・幅員などの条件つきなら access を "conditional" にし、conditions に書く（いずれか 1 つを満たせば通れる）。「幅員○メートル以上の歩道」のような幅の条件は min_width（zone と minWidthM）で表す。
6. 7 主体（pedestrian, bicycle, escooter, escooter_sidewalk, delivery_robot, car, av_l4）すべて、各主体の 4 区画（sidewalk, sidewalk_bike, bike_lane, roadway）すべてを書く。
7. 遵守率など人の行動は書かない（この型にはない）。罰則・手続など横断面の動きに効かない規定は outOfScope に書く。
8. 曖昧な点は黙って補わず interpretationChoices か openQuestions に書く。`;

export function formatArticles(articles: ArticleInput[]): string {
  return articles.map((a, i) =>
    `【条文 ${i + 1}】docId: ${a.docId} / 法令: ${a.lawTitle} / articlePath: ${a.articlePath}\n${a.text}`).join("\n\n");
}

export function hashOf(...parts: string[]) {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);
}

export interface InterpretOutcome {
  /** 検査（引用・数値・条件）に通ったか。false の結果はキャッシュせず、提案やシミュレーションに使わない */
  ok: boolean;
  doc: RuleSpecDoc;
  issues: Issue[];
  stats: Record<string, number>;
  attempts: number;
  cached: boolean;
  /** 基準線で埋めた値の場所 */
  filledFromBaseline: string[];
}

export class Interpreter {
  constructor(private cacheDir: string, private baseline: RuleSpec | null) {
    mkdirSync(cacheDir, { recursive: true });
  }

  async interpret(provider: LlmProvider, articles: ArticleInput[], basis: "current" | "proposal" | "user", opts: { noCache?: boolean } = {}): Promise<InterpretOutcome> {
    const inputHash = hashOf(JSON.stringify(articles));
    const key = hashOf(provider.id, provider.model, INTERPRET_PROMPT_VERSION, inputHash);
    const file = join(this.cacheDir, `${key}.json`);
    if (!opts.noCache && existsSync(file)) {
      const c = JSON.parse(readFileSync(file, "utf8")) as InterpretOutcome;
      return { ...c, cached: true };
    }
    const schema = ruleSpecJsonSchema();
    const user = formatArticles(articles);
    let attempts = 0;
    let lastIssues: Issue[] = [];
    let result: ReturnType<typeof validateRuleSpec> | null = null;
    let model = provider.model;
    while (attempts < 2) {
      attempts++;
      const retryNote = attempts > 1
        ? `\n\n前回の出力には次の問題があった。直した RuleSpec を最初から全部出し直すこと:\n${lastIssues.filter((i) => i.level === "error").slice(0, 30).map((i) => `- ${i.path}: ${i.message}`).join("\n")}`
        : "";
      const r = await provider.generate({ system: INTERPRET_SYSTEM, user: user + retryNote, schema, label: "interpret", timeoutMs: 300000 });
      model = r.model;
      result = validateRuleSpec(r.json, articles);
      lastIssues = result.issues;
      if (result.ok) break;
    }
    if (!result?.spec) throw new Error(`RuleSpec の形が壊れていた: ${lastIssues.slice(0, 5).map((i) => `${i.path} ${i.message}`).join(" / ")}`);
    const { spec, filled } = fillFromBaseline(result.spec, this.baseline);
    const out: InterpretOutcome = {
      doc: { spec, meta: { specVersion: 2, promptVersion: INTERPRET_PROMPT_VERSION, provider: provider.id, model, inputHash, basis, createdAt: new Date().toISOString() } },
      ok: result.ok, issues: result.issues, stats: result.stats, attempts, cached: false, filledFromBaseline: filled,
    };
    // 検査に通らなかった解釈はキャッシュしない（監査 S-3）
    if (result.ok) writeFileSync(file, JSON.stringify(out, null, 1));
    return out;
  }
}

/** unspecified の値を、人が確認した基準線の値で埋める（source は baseline にする） */
export function fillFromBaseline(spec: RuleSpec, baseline: RuleSpec | null): { spec: RuleSpec; filled: string[] } {
  if (!baseline) return { spec, filled: [] };
  const out = structuredClone(spec);
  const base = new Map([...walkParams(baseline)].map(({ path, p }) => [path, p]));
  const filled: string[] = [];
  for (const { path, p } of walkParams(out)) {
    if (p.source !== "unspecified") continue;
    const b = base.get(path);
    if (!b) continue;
    p.value = structuredClone(b.value);
    if (b.source === "unspecified") {
      // 基準線でも条文に定めのない値（一般的な扱い）は「定めなし」のまま。出どころを偽らない（監査 S-5）
      p.note = `入力の条文にも現行法の基準線にも定めがないため、一般的な扱いの値を使用。${b.note ? "（" + b.note + "）" : ""}`;
    } else {
      p.source = "baseline";
      p.evidence = structuredClone(b.evidence);
      p.note = `入力の条文に定めがないため、現行法の基準線（人が確認した解釈）の値を使用。${b.note ? "（基準線の注: " + b.note + "）" : ""}`;
    }
    filled.push(path);
  }
  // 区画の通行可否を基準線で埋めたときは、条件も基準線のものにそろえる
  for (const [m, rule] of Object.entries(out.mobilities)) {
    for (const [z, zr] of Object.entries(rule.zones)) {
      if (filled.includes(`/mobilities/${m}/zones/${z}/access`))
        zr.conditions = structuredClone((baseline.mobilities as any)[m].zones[z].conditions);
    }
  }
  return { spec: out, filled };
}
