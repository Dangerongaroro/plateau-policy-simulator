// 条文 → RuleSpec。LLM で解釈し、検査に落ちたら 1 回だけエラーを添えて再試行する。
// 結果はキャッシュする（提供元・モデル・プロンプト版・入力のハッシュ）。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ruleSpecJsonSchema, type RuleSpec, type RuleSpecDoc } from "@pls/schema";
import type { LlmProvider } from "./llm/provider.ts";
import { type ArticleInput, type Issue, numbersIn, validateRuleSpec, walkParams } from "./validate.ts";
import { affectedPaths, assemble, diffArticles, paramCatalog, pruneStaleEvidence, SparsePatch, SparseSpec, sparseJsonSchema, templateFromBaseline } from "./sparse.ts";

export const INTERPRET_PROMPT_VERSION = "interpret-v2.3";

/** 交差点の手前の速さの規定の書き方（2026-11-15 追加） */
const CORNER_APPROACH_RULE = `交差点の手前でだけ速さを落とす規定（例:「交差点の手前の側端から前に三十メートル以内の歩道の部分を通行するときは、時速四キロメートル以下で徐行しなければならない」）は、その区画の cornerApproach に {"required": true, "distanceM": 距離[m], "speedKmh": 速さ[km/h]} で書く。距離や速さの数値がなければ null（「徐行」だけなら speedKmh は null）。区画全体の上限 speedLimitKmh には書かない。定めがなければ書かない。`;

export const INTERPRET_SYSTEM = `あなたは日本の交通法令を、道路 1 区間の交通シミュレーション用の規則（RuleSpec）に変換する担当です。
規則:
1. 入力された条文だけを根拠にする。記憶している他の条文や一般常識で値を決めない。
2. 値の出どころ source:
   - "law": 引用した文言から直接読める。
   - "interpretation": 条文に根拠はあるが解釈を含む（ただし書きの射程、準用、区画の当てはめなど）。choiceId を付け、interpretationChoices に別の読み方を書く。
   - "unspecified": 入力の条文に定めがない。evidence は空。value には仮に一般的な扱いを入れてよいが、後で現行法の基準線に置き換えられる。
   - "baseline" は使わない。
3. evidence.quote は入力の条文の文言を一字一句そのまま、6 文字以上で書く。要約・言い換え・省略記号は禁止。docId と articlePath は入力の見出しに書かれたものをそのまま使う。
4. source が "law" の数値は、quote の中にその数（漢数字でよい）が含まれていなければならない。
5. 区画の通行が標識・年齢・車体のモード・幅員などの条件つきなら access を "conditional" にし、conditions に書く（いずれか 1 つを満たせば通れる）。「幅員○メートル以上の歩道」のような幅の条件は min_width（zone と minWidthM）で表す。
6. 7 主体（pedestrian, bicycle, escooter, escooter_sidewalk, delivery_robot, car, av_l4）すべて、各主体の 4 区画（sidewalk, sidewalk_bike, bike_lane, roadway）すべてを書く。
7. 遵守率など人の行動は書かない（この型にはない）。罰則・手続など横断面の動きに効かない規定は outOfScope に書く。
8. 曖昧な点は黙って補わず interpretationChoices か openQuestions に書く。
9. ${CORNER_APPROACH_RULE}`;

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
  /** 条文から作った基準線（専門家の確認前）の元になった条文の束（改正の土台を決めるのに使う） */
  baselineArticles: ArticleInput[] | null = null;
  inflight?: Map<string, Promise<any>>;
  /** 条文から作った基準線（専門家の確認前）（改正の土台・比較の基準） */
  get baselineSpec(): RuleSpec | null { return this.baseline; }
  constructor(private cacheDir: string, private baseline: RuleSpec | null) {
    mkdirSync(cacheDir, { recursive: true });
  }

  /** 条文の束を解釈する。基準線があれば速い方式（定めのある値だけを返させる）を使う */
  async interpret(provider: LlmProvider, articles: ArticleInput[], basis: "current" | "proposal" | "user", opts: { noCache?: boolean; full?: boolean } = {}): Promise<InterpretOutcome> {
    if (this.baseline && !opts.full) return this.interpretSparse(provider, articles, basis, opts);
    return this.interpretFull(provider, articles, basis, opts);
  }

  /** 旧方式: RuleSpec の全体を LLM に書かせる（基準線がないとき・比較の測定用） */
  async interpretFull(provider: LlmProvider, articles: ArticleInput[], basis: "current" | "proposal" | "user", opts: { noCache?: boolean } = {}): Promise<InterpretOutcome> {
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
    if (!result?.spec) throw new Error(`RuleSpec の形が正しくなかった: ${lastIssues.slice(0, 5).map((i) => `${i.path} ${i.message}`).join(" / ")}`);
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

/** unspecified の値を、条文から作った基準線（専門家の確認前）の値で埋める（source は baseline にする） */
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
      p.note = `入力の条文に定めがないため、現行法の基準線の値を使用。${b.note ? "（基準線の注: " + b.note + "）" : ""}`;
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


export const SPARSE_PROMPT_VERSION = "sparse-v7";

const SPARSE_RULES = `値の出どころ source:
- "law": 引用した文言から直接読める。
- "interpretation": 条文に根拠はあるが解釈を含む（ただし書きの射程、準用、区画への当てはめなど）。choiceId を付け、interpretationChoices に別の読み方を書く。
引用 evidence.quote は入力の条文の文言を一字一句そのまま 6 文字以上で書く（要約・言い換え・省略記号は禁止）。docId と articlePath は入力の見出しのものを使う。
source が "law" の数値は、引用の中に同じ数が単位つきで含まれていなければならない。
通行が標識・年齢・車体のモード・幅員などの条件つきなら、その区画の access を "conditional" にし、conditions に条件を書く（いずれか 1 つを満たせば通れる）。「〜に限る」「〜の場合に限り」のような絞り込みが、ある号（ある場合）にだけかかるときは、その号の条件と絞り込みを all_of（すべてを同時に満たす組）にまとめて conditions に入れる。区画を通れるすべての場合にかかる絞り込みだけを requirements に書く。幅員の条件は min_width で表す。
遵守率など人の行動は書かない。罰則・手続など横断面の動きに効かない規定は outOfScope に書く。曖昧な点は黙って補わず interpretationChoices か openQuestions に書く。
${CORNER_APPROACH_RULE}`;

const SPARSE_SYSTEM = `あなたは日本の交通法令を、道路 1 区間の交通シミュレーション用の規則に変換する担当です。
入力された条文に定めのある値だけを、値の場所と値の一覧（entries）で返します。定めのない値は書きません（現行法の基準線で埋めます）。
値の場所は、入力の最後にある一覧から選びます。一覧の右側は基準線の値で、型の例です。
${SPARSE_RULES}`;

const PATCH_SYSTEM = `あなたは日本の交通法令の改正案を読み、交通シミュレーション用の規則のうち、改正で変わる値だけを返す担当です。
入力には、改正前と改正後の条文（変わった条だけ）と、改正前の条文を根拠にしていた値の一覧があります。
- 改正で値が変わる場所、または根拠の文言が変わった場所は、改正後の条文の文言を引用して entries に書く。
- 改正で根拠がなくなった値は removed に場所を書く（定めなしに戻す）。
- 変わらない値は書かない。改正前の条文を根拠にしていた値の一覧は、すべて見直して、entries か removed のどちらかに入れるか、変わらないなら何もしない。\n- 一覧で「必ず言い直す」と印のある値は、根拠の文言が改正後の条文から消えている。値が変わらなくても必ず entries に書き、改正後の条文に残っている別の文言（例: 同じ条の柱書き、残った号）を根拠として引用する。\n- 区画の条件（conditions）を書くときは、その区画の改正後の条件をすべて書く。改正前からある条件で、改正後も残るもの（一覧の「今の条件」）も必ず含める。
値の場所は、入力の最後にある一覧から選ぶ。
${SPARSE_RULES}`;

export interface AmendOutcome extends InterpretOutcome {
  /** 改正で変わった値の場所 */
  changedPaths: string[];
  /** 根拠の文言が改正でなくなったため、自動で定めなしに戻した値 */
  autoReverted: string[];
}

export interface Interpreter {
  interpretSparse(provider: LlmProvider, articles: ArticleInput[], basis: "current" | "proposal" | "user", opts?: { noCache?: boolean }): Promise<InterpretOutcome>;
  interpretAmendment(provider: LlmProvider, baseArticles: ArticleInput[], newArticles: ArticleInput[], opts?: { noCache?: boolean }): Promise<AmendOutcome>;
}

Interpreter.prototype.interpretSparse = async function (this: any, provider: LlmProvider, articles: ArticleInput[], basis: "current" | "proposal" | "user", opts: { noCache?: boolean } = {}) {
  const baseline: RuleSpec = this.baseline;
  const inputHash = hashOf(JSON.stringify(articles));
  const key = hashOf(provider.id, provider.model, SPARSE_PROMPT_VERSION, hashOf(SPARSE_SYSTEM), hashOf(JSON.stringify(baseline)), inputHash);
  const file = join(this.cacheDir, `sparse-${key}.json`);
  if (!opts.noCache && existsSync(file)) return { ...JSON.parse(readFileSync(file, "utf8")), cached: true };
  const template = templateFromBaseline(baseline);
  const user = `${formatArticles(articles)}\n\n【値の場所の一覧（右は基準線の値）】\n${paramCatalog(template)}`;
  const schema = sparseJsonSchema("spec");
  let attempts = 0, lastIssues: Issue[] = [], model = provider.model;
  let built: ReturnType<typeof assemble> | null = null, result: ReturnType<typeof validateRuleSpec> | null = null;
  while (attempts < 2) {
    attempts++;
    const retryNote = attempts > 1 ? `\n\n前回の出力には次の問題があった。直して全部出し直すこと:\n${lastIssues.filter((i) => i.level === "error").slice(0, 30).map((i) => `- ${i.path}: ${i.message}`).join("\n")}` : "";
    const r = await provider.generate({ system: SPARSE_SYSTEM, user: user + retryNote, schema, label: "interpret-sparse", timeoutMs: 300000 });
    model = r.model;
    const parsed = SparseSpec.safeParse(r.json);
    if (!parsed.success) { lastIssues = parsed.error.issues.slice(0, 20).map((i) => ({ path: "/" + i.path.join("/"), level: "error" as const, message: i.message })); continue; }
    built = assemble(template, parsed.data, template);
    result = validateRuleSpec(built.spec, articles, { onlyPaths: built.llmPaths });
    lastIssues = [...built.problems.map((m) => ({ path: "", level: "error" as const, message: m })), ...result.issues];
    if (result.ok && built.problems.length === 0) break;
  }
  if (!built || !result?.spec) throw new Error(`解釈の結果が読み取れなかった: ${lastIssues.slice(0, 3).map((i) => i.message).join(" / ")}`);
  const ok = result.ok && built.problems.length === 0;
  const filled = [...walkParams(built.spec)].map((x) => x.path).filter((p) => !built!.llmPaths.has(p));
  const out: InterpretOutcome = {
    ok, issues: lastIssues, stats: result.stats, attempts, cached: false, filledFromBaseline: filled,
    doc: { spec: result.spec, meta: { specVersion: 2, promptVersion: SPARSE_PROMPT_VERSION, provider: provider.id, model, inputHash, basis, createdAt: new Date().toISOString() } },
  };
  if (ok) writeFileSync(file, JSON.stringify(out, null, 1));
  return out;
};

Interpreter.prototype.interpretAmendment = async function (this: any, provider: LlmProvider, baseArticles: ArticleInput[], newArticles: ArticleInput[], opts: { noCache?: boolean } = {}) {
  const baseline: RuleSpec = this.baseline;
  // 改正前の束が現行法の束と同じなら、条文から作った基準線（専門家の確認前）そのものを改正の土台にする（相談 C2: 改正した所以外は差が出ない。改正前の解釈の待ちもない）
  const isCurrentLaw = this.baselineArticles && hashOf(JSON.stringify(baseArticles)) === hashOf(JSON.stringify(this.baselineArticles));
  const baseOut: InterpretOutcome = isCurrentLaw
    ? { ok: true, cached: true, issues: [], stats: {}, attempts: 0, filledFromBaseline: [], doc: { spec: structuredClone(baseline), meta: { specVersion: 2, promptVersion: "baseline", provider: "human", model: "human", inputHash: hashOf(JSON.stringify(baseArticles)), basis: "current", createdAt: "" } } }
    : await this.interpret(provider, baseArticles, "current");
  if (!baseOut.ok) throw new Error("改正前の条文の解釈が検査に通らなかったため、改正を解釈できませんでした。");
  const diff = diffArticles(baseArticles, newArticles);
  if (diff.changed.length === 0) return { ...baseOut, changedPaths: [], autoReverted: [] };
  // 鍵には、提供元・モデル・プロンプトの版と中身・土台の規則・改正前後の束を入れる
  const key = hashOf(provider.id, provider.model, SPARSE_PROMPT_VERSION, hashOf(PATCH_SYSTEM), "amend", hashOf(JSON.stringify(baseOut.doc.spec)), hashOf(JSON.stringify(baseArticles)), hashOf(JSON.stringify(newArticles)));
  const file = join(this.cacheDir, `amend-${key}.json`);
  if (!opts.noCache && existsSync(file)) return { ...JSON.parse(readFileSync(file, "utf8")), cached: true };
  // 同じ依頼が重なったら、LLM は 1 回だけ呼ぶ
  const inflight: Map<string, Promise<AmendOutcome>> = (this.inflight ??= new Map());
  if (inflight.has(key)) return inflight.get(key)!;
  const p = (async (): Promise<AmendOutcome> => {
  const template = templateFromBaseline(baseline);
  const affected = affectedPaths(baseOut.doc.spec, diff, newArticles);
  const changedText = diff.changed.map((c) => {
    const a = c.after ?? c.before!;
    return `【${a.lawTitle} ${a.articlePath}】docId: ${a.docId} / articlePath: ${a.articlePath}\n改正前: ${c.before?.text ?? "（新設）"}\n改正後: ${c.after?.text ?? "（削除）"}`;
  }).join("\n\n");
  const affectedText = affected.length
    ? affected.map((a) => `${a.stale ? "【必ず言い直す】" : ""}${a.path} = ${JSON.stringify(a.value)}（根拠: 「${a.quote.slice(0, 50)}」${a.stale ? "。この文言は改正後の条文にない" : ""}）`).join("\n")
    : "（なし）";
  // 引用に使えるよう、変わった条と同じ条の、変わっていない項・号の本文も渡す（柱書きなどを根拠にできるように）
  const articleRoot = (p: string) => p.replace(/第[〇一二三四五六七八九十百]+項.*$/, "");
  const roots = new Set(diff.changed.map((c) => `${(c.after ?? c.before!).docId}|${articleRoot((c.after ?? c.before!).articlePath)}`));
  const changedKeys = new Set(diff.changed.map((c) => `${(c.after ?? c.before!).docId}|${(c.after ?? c.before!).articlePath}`));
  const siblings = newArticles.filter((a) => roots.has(`${a.docId}|${articleRoot(a.articlePath)}`) && !changedKeys.has(`${a.docId}|${a.articlePath}`));
  const siblingText = siblings.length ? siblings.map((a) => `【${a.lawTitle} ${a.articlePath}】docId: ${a.docId} / articlePath: ${a.articlePath}\n${a.text}`).join("\n\n") : "（なし）";
  const user = `【変わった条文】\n${changedText}\n\n【同じ条の、変わっていない項・号（改正後もそのまま。引用してよい）】\n${siblingText}\n\n【改正前の条文を根拠にしていた値（必ず見直す）】\n${affectedText}\n\n【値の場所の一覧（右は改正前の値）】\n${paramCatalog(baseOut.doc.spec)}\n\n引用（evidence.quote）は、上の「変わった条文」の改正後の本文か「同じ条の、変わっていない項・号」の本文から、一字一句そのまま取ること。値の一覧の中の条件の文（text）は条文ではないので引用しない。`;
  const schema = sparseJsonSchema("patch");
  let attempts = 0, lastIssues: Issue[] = [], model = provider.model;
  let built: ReturnType<typeof assemble> | null = null, result: ReturnType<typeof validateRuleSpec> | null = null;
  let patch: SparsePatch | null = null;
  while (attempts < 2) {
    attempts++;
    const retryNote = attempts > 1 ? `\n\n前回の出力には次の問題があった。直して全部出し直すこと:\n${lastIssues.filter((i) => i.level === "error").slice(0, 30).map((i) => `- ${i.path}: ${i.message}`).join("\n")}` : "";
    const r = await provider.generate({ system: PATCH_SYSTEM, user: user + retryNote, schema, label: "interpret-amend", timeoutMs: 240000 });
    model = r.model;
    const parsed = SparsePatch.safeParse(r.json);
    if (!parsed.success) { lastIssues = parsed.error.issues.slice(0, 20).map((i) => ({ path: "/" + i.path.join("/"), level: "error" as const, message: i.message })); continue; }
    patch = parsed.data;
    built = assemble(baseOut.doc.spec, { ...patch, removed: [] }, template);
    result = validateRuleSpec(built.spec, newArticles, { onlyPaths: built.llmPaths });
    // 根拠の一部だけがなくなった値は、残った根拠で値を保つ。1 つも残らない値だけを言い直させる
    const pr = pruneStaleEvidence(built.spec, affected.filter((x) => x.stale && !built!.llmPaths.has(x.path)).map((x) => x.path), newArticles);
    const stale = affected.filter((x) => pr.unresolved.includes(x.path));
    lastIssues = [
      ...built.problems.map((m) => ({ path: "", level: "error" as const, message: m })),
      ...stale.map((x) => ({ path: x.path, level: "error" as const, message: `根拠の文言「${x.quote.slice(0, 30)}」が改正後の条文にない。改正後の条文から読める値を entries に書くこと` })),
      ...(patch.removed.length ? [{ path: "", level: "error" as const, message: "removed は使わない。改正後の値を entries に書くこと" }] : []),
      ...result.issues,
    ];
    // 条件の数値（幅員など）が、改正した条文の中に単位つきで書かれているか（監査 v4）
    const changedNums = new Set(diff.changed.flatMap((c) => (c.after ? numbersIn(c.after.text) : [])));
    const flat = (cs: any[]): any[] => cs.flatMap((c) => (c.type === "all_of" ? flat(c.conditions) : [c]));
    for (const zc of patch.conditions) for (const c of flat([...zc.conditions, ...(zc.requirements ?? [])]))
      if (c.type === "min_width" && !changedNums.has(c.minWidthM))
        lastIssues.push({ path: zc.zonePath, level: "error", message: `幅員の条件 ${c.minWidthM}m が、改正した条文に書かれていない` });
    if (result.ok && built.problems.length === 0 && stale.length === 0 && patch.removed.length === 0 && !lastIssues.some((i) => i.message.startsWith("幅員の条件"))) break;
  }
  if (!built || !result?.spec || !patch) throw new Error(`改正の解釈が読み取れなかった: ${lastIssues.slice(0, 3).map((i) => i.message).join(" / ")}`);
  // 根拠の文言が改正後の条文にないのに、LLM が言い直さなかった値は、古い根拠のまま残さない: 不合格にする（相談 C2 の穴 1）
  const autoReverted: string[] = [];
  const spec = result.spec;
  const unresolved = affected.filter((x) => x.stale && !built!.llmPaths.has(x.path) &&
    !(getAtPath(spec, x.path)?.evidence ?? []).every((ev: { quote: string }) => newArticles.some((a) => a.text.replace(/\s+/g, "").includes(ev.quote.replace(/\s+/g, "")))));
  for (const a of unresolved) lastIssues.push({ path: a.path, level: "error", message: `根拠の文言「${a.quote.slice(0, 30)}」が改正後の条文にないが、値が言い直されていない` });
  const ok = result.ok && built.problems.length === 0 && unresolved.length === 0 && patch.removed.length === 0 && !lastIssues.some((i) => i.level === "error" && i.message.startsWith("幅員の条件"));
  const out: AmendOutcome = {
    ok, issues: lastIssues, stats: result.stats, attempts, cached: false,
    filledFromBaseline: [...walkParams(spec)].map((x) => x.path).filter((p) => !built!.llmPaths.has(p)),
    changedPaths: [...built.llmPaths],
    autoReverted,
    doc: { spec, meta: { specVersion: 2, promptVersion: SPARSE_PROMPT_VERSION + "+amend", provider: provider.id, model, inputHash: hashOf(JSON.stringify(newArticles)), basis: "proposal", createdAt: new Date().toISOString() } },
  };
  if (ok) writeFileSync(file, JSON.stringify(out, null, 1));
  return out;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
};

function getAtPath(o: any, path: string): any { return path.split("/").filter(Boolean).reduce((x, k) => x?.[k], o); }
