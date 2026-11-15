// 速い解釈（2026-11-08、相談 C-perf の L1・L2）:
// - LLM には RuleSpec の全体（142 個の値）ではなく、条文に定めのある値だけを「場所と値」の一覧で返させる（出力を約半分に）。
//   返さなかった値は、条文から作った基準線（専門家の確認前）の値で埋める（出どころは baseline / unspecified のまま区別する）。
// - 改正では、変わった条文だけを渡し、変わる値だけを返させる（出力を約 1/10 に）。変わった条文を根拠にしていた値は、
//   LLM に必ず見直させ、根拠の文言が改正でなくなった値は「定めなし」に戻す。
import { Condition, Confidence, CornerApproachValue, Evidence, Mobility, Source, type RuleSpec } from "@pls/schema";
import { z } from "zod";
import { type ArticleInput, walkParams } from "./validate.ts";

// 交差点の手前の速さ（cornerApproach）の形を、側方通過の減速（slowWhenClose）の形より先に置く（distanceM を落とさないため）
const Value = z.union([z.string(), z.number(), z.boolean(), z.null(), CornerApproachValue.strict(), z.object({ required: z.boolean(), speedKmh: z.number().nullable() })]);

export const SparseEntry = z.object({
  path: z.string().describe("値の場所（下の一覧から選ぶ）。例: /mobilities/bicycle/zones/sidewalk/access"),
  value: Value,
  source: Source.exclude(["baseline", "unspecified"]),
  evidence: z.array(Evidence).min(1),
  note: z.string(),
  confidence: Confidence,
  choiceId: z.string().nullable(),
});
export type SparseEntry = z.infer<typeof SparseEntry>;

const ChoiceAlt = z.object({ label: z.string(), changes: z.array(z.object({ path: z.string(), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) })) });

export const SparseSpec = z.object({
  title: z.string(),
  summary: z.string().describe("規則の要点を一般の人向けに 2 文以内で"),
  entries: z.array(SparseEntry).describe("入力の条文に定めのある値だけ。定めのない値は書かない"),
  conditions: z.array(z.object({
    zonePath: z.string().describe("例: /mobilities/bicycle/zones/sidewalk"),
    conditions: z.array(Condition).describe("いずれか 1 つを満たせば通れる条件（access が conditional のとき 1 件以上）"),
    requirements: z.array(Condition).describe("通れる場合でも、すべて満たす必要がある絞り込みの条件（「〜に限る」）。なければ空"),
  })).describe("条件を変えた区画の、改正後の条件の全体"),
  carPassingAppliesTo: z.array(Mobility).nullable().describe("車の側方通過の規定の対象。定めがなければ null"),
  interpretationChoices: z.array(z.object({ id: z.string(), question: z.string(), chosen: z.string(), alternatives: z.array(ChoiceAlt) })),
  outOfScope: z.array(z.string()),
  openQuestions: z.array(z.string()),
});
export type SparseSpec = z.infer<typeof SparseSpec>;

/** 改正の解釈で返すもの: 変わる値と、根拠がなくなって「定めなし」に戻す値 */
export const SparsePatch = SparseSpec.extend({
  removed: z.array(z.string()).describe("改正で根拠がなくなり、定めなしに戻す値の場所"),
});
export type SparsePatch = z.infer<typeof SparsePatch>;

export function sparseJsonSchema(kind: "spec" | "patch"): Record<string, unknown> {
  return z.toJSONSchema(kind === "spec" ? SparseSpec : SparsePatch, { target: "draft-7", reused: "ref" }) as Record<string, unknown>;
}

/** 値の場所の一覧（LLM への指示に載せる）。型の手がかりとして今の値を添え、条件つきの区画は今の条件も載せる */
export function paramCatalog(template: RuleSpec): string {
  const lines = [...walkParams(template)].map(({ path, p }) => `${path} = ${JSON.stringify(p.value)}`);
  for (const [m, rule] of Object.entries(template.mobilities))
    for (const [z, zr] of Object.entries(rule.zones))
      if (zr.conditions.length || (zr.requirements ?? []).length) lines.push(`/mobilities/${m}/zones/${z} の今の条件 = ${JSON.stringify(zr.conditions)}、今の絞り込み = ${JSON.stringify(zr.requirements ?? [])}`);
  return lines.join("\n");
}

/** 基準線を「何も定めのない状態」にした土台。条文由来の値は baseline、それ以外は unspecified */
export function templateFromBaseline(baseline: RuleSpec): RuleSpec {
  const t = structuredClone(baseline);
  for (const { p } of walkParams(t)) {
    if (p.source === "law" || p.source === "interpretation") {
      p.source = "baseline";
      p.note = `入力の条文に定めがないため、現行法の基準線の値を使用。${p.note ? "（基準線の注: " + p.note + "）" : ""}`;
    } else {
      p.source = "unspecified";
      p.evidence = [];
      p.note = `入力の条文にも基準線にも定めがないため、一般的な扱いの値を使用。${p.note ? "（" + p.note + "）" : ""}`;
    }
    p.choiceId = null;
  }
  t.interpretationChoices = [];
  t.outOfScope = [];
  t.openQuestions = [];
  return t;
}

function getAt(obj: any, path: string) {
  return path.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export interface AssembleResult { spec: RuleSpec; llmPaths: Set<string>; problems: string[]; }

/** 土台に LLM の値を当てて RuleSpec を組み立てる */
export function assemble(base: RuleSpec, sp: SparseSpec | SparsePatch, template: RuleSpec): AssembleResult {
  const spec = structuredClone(base);
  const problems: string[] = [];
  const llmPaths = new Set<string>();
  if ("removed" in sp) {
    for (const path of sp.removed) {
      const t = getAt(template, path), target = getAt(spec, path);
      if (!t || !target || !("value" in target)) { problems.push(`removed の場所がない: ${path}`); continue; }
      Object.assign(target, structuredClone(t));
    }
  }
  for (const e of sp.entries) {
    const target = getAt(spec, e.path);
    if (!target || typeof target !== "object" || !("value" in target) || !("source" in target)) { problems.push(`値の場所がない: ${e.path}`); continue; }
    Object.assign(target, { value: e.value, source: e.source, evidence: e.evidence, note: e.note, confidence: e.confidence, choiceId: e.choiceId });
    llmPaths.add(e.path);
  }
  for (const c of sp.conditions) {
    const zone = getAt(spec, c.zonePath);
    if (!zone || !("conditions" in zone)) { problems.push(`条件の区画がない: ${c.zonePath}`); continue; }
    zone.conditions = c.conditions;
    zone.requirements = c.requirements ?? [];
  }
  // access を conditional 以外にした区画は条件を空にする
  for (const [, rule] of Object.entries(spec.mobilities)) for (const [, zr] of Object.entries(rule.zones)) {
    if (zr.access.value !== "conditional") zr.conditions = [];
    zr.requirements ??= [];
  }
  if (sp.carPassingAppliesTo) spec.carPassing.appliesTo = sp.carPassingAppliesTo;
  spec.title = sp.title;
  spec.summary = sp.summary;
  const refs = new Set<string>();
  for (const { p } of walkParams(spec)) for (const ev of p.evidence) if (p.source === "law" || p.source === "interpretation") refs.add(`${ev.articlePath}`);
  spec.lawRefs = [...refs];
  if ("removed" in sp) {
    spec.interpretationChoices = [...spec.interpretationChoices.filter((c) => !sp.interpretationChoices.some((x) => x.id === c.id)), ...sp.interpretationChoices];
    spec.outOfScope = [...new Set([...spec.outOfScope, ...sp.outOfScope])];
    spec.openQuestions = [...new Set([...spec.openQuestions, ...sp.openQuestions])];
  } else {
    spec.interpretationChoices = sp.interpretationChoices;
    spec.outOfScope = sp.outOfScope;
    spec.openQuestions = sp.openQuestions;
  }
  return { spec, llmPaths, problems };
}

export interface ArticleDiff { changed: { before: ArticleInput | null; after: ArticleInput | null }[]; }

/** 改正前後の条文の束の差（変わった条・新設・削除） */
export function diffArticles(before: ArticleInput[], after: ArticleInput[]): ArticleDiff {
  const key = (a: ArticleInput) => `${a.docId}|${a.articlePath}`;
  const b = new Map(before.map((a) => [key(a), a]));
  const changed: ArticleDiff["changed"] = [];
  for (const a of after) {
    const old = b.get(key(a));
    if (!old) changed.push({ before: null, after: a });
    else if (old.text !== a.text) changed.push({ before: old, after: a });
    b.delete(key(a));
  }
  for (const old of b.values()) changed.push({ before: old, after: null });
  return { changed };
}

/** 改正前の解釈で、変わった条文を根拠にしていた値（LLM に必ず見直させる） */
export function affectedPaths(spec: RuleSpec, diff: ArticleDiff, newArticles: ArticleInput[]): { path: string; value: unknown; quote: string; stale: boolean }[] {
  const norm = (s: string) => s.replace(/\s+/g, "");
  // 新設・削除の項や号は、同じ条を根拠にしていた値にも効くので、条の単位（「第六十三条の四」など）で照らす（監査 v4）
  const articleRoot = (p: string) => p.replace(/第[〇一二三四五六七八九十百]+項.*$/, "");
  const changedKeys = diff.changed.map((c) => {
    const a = c.before ?? c.after!;
    const path = c.before && c.after ? norm(a.articlePath).replace(/第一項$/, "") : norm(articleRoot(a.articlePath));
    return { docId: a.docId, path };
  });
  const allNew = norm(newArticles.map((a) => a.text).join("\n"));
  const out: { path: string; value: unknown; quote: string; stale: boolean }[] = [];
  for (const { path, p } of walkParams(spec)) {
    // 基準線から埋めた値（baseline）も、根拠の条文が変われば見直しの対象（相談 C2 の穴 2）
    if (p.source !== "law" && p.source !== "interpretation" && p.source !== "baseline") continue;
    const hit = p.evidence.find((ev) => changedKeys.some((k) => k.docId === ev.docId && norm(ev.articlePath).startsWith(k.path)));
    const stale = p.evidence.some((ev) => !allNew.includes(norm(ev.quote)));
    if (hit || stale) out.push({ path, value: p.value, quote: (hit ?? p.evidence[0]).quote, stale });
  }
  return out;
}

/**
 * 改正で根拠の文言の一部がなくなった値の扱い: ほかの根拠の文言が改正後の条文に残っていれば、なくなった文言だけを外して値を残す。
 * 1 つも残らなければ解決できない（LLM に言い直させる）。戻り値は解決できなかった場所。
 */
export function pruneStaleEvidence(spec: RuleSpec, paths: string[], newArticles: ArticleInput[]): { unresolved: string[]; pruned: string[] } {
  const norm = (s: string) => s.replace(/\s+/g, "");
  const allNew = norm(newArticles.map((a) => a.text).join("\n"));
  const unresolved: string[] = [], pruned: string[] = [];
  for (const path of paths) {
    const p = getAt(spec, path);
    if (!p || !Array.isArray(p.evidence)) { unresolved.push(path); continue; }
    const keep = p.evidence.filter((ev: { quote: string }) => allNew.includes(norm(ev.quote)));
    if (keep.length > 0) { p.evidence = keep; pruned.push(path); } else unresolved.push(path);
  }
  return { unresolved, pruned };
}
