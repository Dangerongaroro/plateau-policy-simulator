// 基準線（現行法の正解 RuleSpec）の検査。
// 実行: node --experimental-strip-types web/data/baseline/check.ts
// (a) zod の RuleSpec で parse
// (b) すべての evidence.quote が articles.json の同じ docId・articlePath の text に含まれる
//     （含まれなければ、同じ docId のどこかに含まれるかも報告）
// (c) source が law / interpretation の値に evidence が 1 件以上、unspecified なら 0 件。baseline は使わない
// (d) 数値の値で source が law のとき、evidence の quote から同じ数が読める（漢数字・算用数字）
// 付加: interpretation には choiceId があり、choiceId は interpretationChoices にある。changes の path が実在する
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "../../packages/schema/src/rulespec.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const articles: { docId: string; lawTitle: string; articlePath: string; text: string }[] =
  JSON.parse(fs.readFileSync(path.join(here, "current-law.articles.json"), "utf8"));
const raw = JSON.parse(fs.readFileSync(path.join(here, "current-law.rulespec.json"), "utf8"));

const fails: string[] = [];
const warns: string[] = [];
const ok = (label: string, errs: string[]) =>
  console.log(`${errs.length === 0 ? "OK  " : "NG  "} ${label}${errs.length ? `（${errs.length} 件）` : ""}`);

// ---------- 漢数字・算用数字の読み取り ----------
const DIGIT: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SMALL_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const BIG_UNIT: Record<string, number> = { 万: 1e4, 億: 1e8 };

/** 漢数字の整数部（例: 二十四・百九十・一万二千・三〇）を数にする */
export function parseKanjiInt(s: string): number {
  let total = 0, section = 0, digit = -1, positional = "";
  for (const ch of s) {
    if (ch in DIGIT) {
      if (digit >= 0) positional += String(digit); // 「三〇」のような位取り表記
      digit = DIGIT[ch];
    } else if (ch in SMALL_UNIT) {
      if (positional) { digit = Number(positional + String(Math.max(digit, 0))); positional = ""; }
      section += (digit < 0 ? 1 : digit) * SMALL_UNIT[ch];
      digit = -1;
    } else if (ch in BIG_UNIT) {
      if (positional) { digit = Number(positional + String(Math.max(digit, 0))); positional = ""; }
      section += digit < 0 ? 0 : digit;
      total += (section === 0 ? 1 : section) * BIG_UNIT[ch];
      section = 0; digit = -1;
    }
  }
  if (digit >= 0) section += positional ? Number(positional + String(digit)) : digit;
  else if (positional) section += Number(positional);
  return total + section;
}

const KANJI_NUM = "〇零一二三四五六七八九十百千万億";
/** 文中の数を全部取り出す（漢数字、「〇・六〇」のような小数、全角・半角の算用数字） */
export function extractNumbers(text: string): number[] {
  const t = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/．/g, ".");
  const out: number[] = [];
  const re = new RegExp(`([${KANJI_NUM}]+)(?:・([〇一二三四五六七八九]+))?|(\\d+(?:\\.\\d+)?)`, "g");
  for (const m of t.matchAll(re)) {
    if (m[3]) { out.push(Number(m[3])); continue; }
    const intPart = parseKanjiInt(m[1]);
    if (m[2]) {
      const frac = [...m[2]].map((c) => DIGIT[c]).join("");
      out.push(Number(`${intPart}.${frac}`));
    } else out.push(intPart);
  }
  return out;
}

// 自己テスト
const selfTests: [string, number[]][] = [
  ["二十キロメートル毎時", [20]], ["百九十センチメートル", [190]], ["〇・六〇キロワット", [0.6]],
  ["十六歳未満", [16]], ["一万二千円", [12000]], ["七十歳以上", [70]], ["六十キロメートル毎時", [60]],
  ["三十日以内", [30]], ["二十四キロメートル", [24]], ["〇・七五メートル", [0.75]], ["百二十センチ", [120]], ["6km/h と１２", [6, 12]],
];
const selfErrs: string[] = [];
for (const [s, want] of selfTests) {
  const got = extractNumbers(s);
  if (JSON.stringify(got) !== JSON.stringify(want)) selfErrs.push(`${s} → ${JSON.stringify(got)}（期待 ${JSON.stringify(want)}）`);
}
ok("漢数字の読み取り（自己テスト）", selfErrs);
selfErrs.forEach((e) => console.log("     " + e));
fails.push(...selfErrs);

// ---------- (a) zod ----------
const parsed = RuleSpec.safeParse(raw);
const aErrs = parsed.success ? [] : parsed.error.issues.map((i) => `${"/" + i.path.join("/")}: ${i.message}`);
ok("(a) RuleSpec v2（zod）で parse", aErrs);
aErrs.slice(0, 30).forEach((e) => console.log("     " + e));
fails.push(...aErrs);

// 値の場所を全部集める
type ParamLike = { value: unknown; source: string; evidence: { docId: string; articlePath: string; quote: string; supports: string }[]; note: string; choiceId: string | null };
const params: { path: string; p: ParamLike }[] = [];
(function walk(v: unknown, p: string) {
  if (!v || typeof v !== "object") return;
  if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${p}/${i}`)); return; }
  const o = v as Record<string, unknown>;
  if ("source" in o && "value" in o && "evidence" in o) { params.push({ path: p, p: o as unknown as ParamLike }); return; }
  for (const [k, x] of Object.entries(o)) walk(x, `${p}/${k}`);
})(raw, "");

// ---------- (b) quote ----------
const bErrs: string[] = [];
let quoteCount = 0;
for (const { path: p, p: prm } of params) {
  prm.evidence.forEach((e, i) => {
    quoteCount++;
    const art = articles.find((a) => a.docId === e.docId && a.articlePath === e.articlePath);
    if (!art) { bErrs.push(`${p}/evidence/${i}: 条文 ${e.docId} ${e.articlePath} が articles.json にない`); return; }
    if (!art.text.includes(e.quote)) {
      const elsewhere = articles.filter((a) => a.docId === e.docId && a.text.includes(e.quote)).map((a) => a.articlePath);
      bErrs.push(`${p}/evidence/${i}: quote「${e.quote}」が ${e.articlePath} にない` +
        (elsewhere.length ? `（同じ法令の ${elsewhere.join("・")} にはある）` : "（同じ法令のどこにもない）"));
    }
    if ([...e.quote].length < 6) bErrs.push(`${p}/evidence/${i}: quote が 6 文字未満`);
  });
}
ok(`(b) quote が条文の本文に一字一句含まれる（${quoteCount} 件）`, bErrs);
bErrs.forEach((e) => console.log("     " + e));
fails.push(...bErrs);

// ---------- (c) evidence の件数と source ----------
const cErrs: string[] = [];
const counts: Record<string, number> = {};
for (const { path: p, p: prm } of params) {
  counts[prm.source] = (counts[prm.source] ?? 0) + 1;
  if ((prm.source === "law" || prm.source === "interpretation") && prm.evidence.length === 0) cErrs.push(`${p}: ${prm.source} なのに evidence がない`);
  if (prm.source === "unspecified" && prm.evidence.length > 0) cErrs.push(`${p}: unspecified なのに evidence がある`);
  if (prm.source === "unspecified" && !prm.note.includes("条文外の一般的な扱い")) cErrs.push(`${p}: unspecified の note に「条文外の一般的な扱い」がない`);
  if (prm.source === "baseline") cErrs.push(`${p}: 基準線そのものに baseline は使わない`);
}
ok(`(c) law / interpretation に evidence が 1 件以上（${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join("・")}）`, cErrs);
cErrs.forEach((e) => console.log("     " + e));
fails.push(...cErrs);

// ---------- (d) 数値 ----------
const dErrs: string[] = [];
let numChecked = 0;
const numericOf = (v: unknown): number[] => {
  if (typeof v === "number") return [v];
  if (v && typeof v === "object") return Object.values(v as Record<string, unknown>).filter((x): x is number => typeof x === "number");
  return [];
};
for (const { path: p, p: prm } of params) {
  if (prm.source !== "law") continue;
  for (const n of numericOf(prm.value)) {
    numChecked++;
    const found = prm.evidence.some((e) => extractNumbers(e.quote).includes(n));
    if (!found) dErrs.push(`${p}: 値 ${n} が quote（${prm.evidence.map((e) => `「${e.quote}」→ ${JSON.stringify(extractNumbers(e.quote))}`).join(" / ")}）から読めない`);
  }
}
ok(`(d) law の数値が quote の数と一致（${numChecked} 件）`, dErrs);
dErrs.forEach((e) => console.log("     " + e));
fails.push(...dErrs);

// ---------- 付加: choiceId と changes ----------
const eErrs: string[] = [];
const ids = new Set<string>((raw.interpretationChoices ?? []).map((c: { id: string }) => c.id));
const used = new Set<string>();
for (const { path: p, p: prm } of params) {
  if (prm.source === "interpretation" && !prm.choiceId) eErrs.push(`${p}: interpretation なのに choiceId がない`);
  if (prm.choiceId) {
    used.add(prm.choiceId);
    if (!ids.has(prm.choiceId)) eErrs.push(`${p}: choiceId ${prm.choiceId} が interpretationChoices にない`);
  }
}
const getPtr = (obj: unknown, ptr: string): { found: boolean; value?: unknown } => {
  let cur: unknown = obj;
  for (const seg of ptr.split("/").slice(1)) {
    if (cur === null || typeof cur !== "object" || !(seg in (cur as object))) return { found: false };
    cur = (cur as Record<string, unknown>)[seg];
  }
  return { found: true, value: cur };
};
for (const c of raw.interpretationChoices ?? []) {
  if (!used.has(c.id)) warns.push(`interpretationChoices ${c.id} を参照する値がない`);
  for (const alt of c.alternatives) for (const ch of alt.changes) {
    const g = getPtr(raw, ch.path);
    if (!g.found) eErrs.push(`${c.id}: changes の path ${ch.path} が存在しない`);
    else if (g.value === ch.value) warns.push(`${c.id}「${alt.label}」: ${ch.path} の値が今と同じ（${JSON.stringify(ch.value)}）`);
  }
  // 別解を当てた結果も schema を満たすか
  for (const alt of c.alternatives) {
    const copy = structuredClone(raw);
    for (const ch of alt.changes) {
      const segs = ch.path.split("/").slice(1);
      let cur = copy;
      for (const s of segs.slice(0, -1)) cur = cur[s];
      cur[segs[segs.length - 1]] = ch.value;
    }
    const r = RuleSpec.safeParse(copy);
    if (!r.success) eErrs.push(`${c.id}「${alt.label}」を当てると schema を満たさない: ${r.error.issues[0]?.message}`);
  }
}
ok(`(付加) choiceId と interpretationChoices の対応・別解の path（${ids.size} 件）`, eErrs);
eErrs.forEach((e) => console.log("     " + e));
fails.push(...eErrs);
warns.forEach((w) => console.log("注意 " + w));

console.log(fails.length === 0 ? "\n全部 OK" : `\nNG ${fails.length} 件`);
process.exit(fails.length === 0 ? 0 : 1);
