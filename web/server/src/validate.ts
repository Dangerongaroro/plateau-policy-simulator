// LLM が出した RuleSpec の検査。zod の形の検査に加え、根拠の引用が本当に条文にあるか、数値が引用から読めるかを見る。
import { RuleSpec, type Param } from "@pls/schema";

export interface ArticleInput { docId: string; lawTitle: string; articlePath: string; text: string; }

export interface Issue { path: string; level: "error" | "warning"; message: string; }

const KANJI_DIGIT: Record<string, number> = { "〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
const KANJI_UNIT: Record<string, number> = { "十": 10, "百": 100, "千": 1000 };

/** 漢数字 1 語を数にする（例: 二十 → 20、百二十 → 120、六 → 6、〇・七五 → 0.75）。万は扱う */
export function parseKanjiNumber(s: string): number | null {
  if (!s) return null;
  if (s.includes("・")) {
    const [a, b] = s.split("・");
    const ip = parseKanjiNumber(a);
    if (ip == null || !b || ![...b].every((c) => c in KANJI_DIGIT)) return null;
    return Number(`${ip}.${[...b].map((c) => KANJI_DIGIT[c]).join("")}`);
  }
  let total = 0, section = 0, digit = -1;
  for (const c of s) {
    if (c in KANJI_DIGIT) digit = KANJI_DIGIT[c];
    else if (c in KANJI_UNIT) { section += (digit < 0 ? 1 : digit) * KANJI_UNIT[c]; digit = -1; }
    else if (c === "万") { total += (section + (digit < 0 ? 0 : digit)) * 10000; section = 0; digit = -1; }
    else return null;
  }
  return total + section + (digit < 0 ? 0 : digit);
}

/**
 * 単位や助数詞のついた数だけを取り出す（漢数字・算用数字・全角数字）。
 * 「十分な間隔」「一時停止」「一般」のような、数ではない語の中の漢数字は拾わない（監査 S-3）。
 */
const UNIT = "(?:キロメートル|メートル|センチメートル|ミリメートル|キロワット|ワット|キログラム|トン|パーセント|歳|倍|人|台|輪|車線|秒|時間|日|か月|月|年)";
const KANJI_NUM = "[〇零一二三四五六七八九十百千万]+(?:・[〇一二三四五六七八九]+)?";
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const half = text.replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  for (const m of half.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "g"))) out.push(Number(m[1]));
  // 「毎時二十キロメートル」「十六歳」「〇・七五メートル」のように単位が続く漢数字だけ
  for (const m of text.matchAll(new RegExp(`(${KANJI_NUM})${UNIT}`, "g"))) {
    const n = parseKanjiNumber(m[1]);
    if (n != null) out.push(n);
  }
  return out;
}

/** 空白・改行の差を無視して含まれるかを見る */
function norm(s: string) { return s.replace(/\s+/g, ""); }

/** RuleSpec の中の Param をすべてたどる */
export function* walkParams(o: unknown, path = ""): Generator<{ path: string; p: Param<unknown> }> {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    const r = o as Record<string, unknown>;
    if ("value" in r && "source" in r && "evidence" in r) { yield { path, p: r as unknown as Param<unknown> }; return; }
    for (const [k, v] of Object.entries(r)) yield* walkParams(v, `${path}/${k}`);
  }
}

export interface ValidationResult { ok: boolean; spec?: RuleSpec; issues: Issue[]; stats: Record<string, number>; }

/**
 * opts.onlyPaths を渡すと、その場所の値（LLM が返した値）だけを検査する。
 * ほかの値は基準線から埋めたものなので、引用の検査や baseline の禁止の対象にしない。
 */
export function validateRuleSpec(raw: unknown, articles: ArticleInput[], opts: { onlyPaths?: Set<string> } = {}): ValidationResult {
  const parsed = RuleSpec.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false, issues: parsed.error.issues.slice(0, 40).map((i) => ({ path: "/" + i.path.join("/"), level: "error" as const, message: i.message })),
      stats: {},
    };
  }
  const spec = parsed.data;
  const issues: Issue[] = [];
  const all = norm(articles.map((a) => a.text).join("\n"));
  const stats = { params: 0, law: 0, interpretation: 0, unspecified: 0, baseline: 0, quotes: 0, quotesFound: 0 };
  const choiceIds = new Set(spec.interpretationChoices.map((c) => c.id));

  for (const { path, p } of walkParams(spec)) {
    stats.params++;
    stats[p.source]++;
    if (opts.onlyPaths && !opts.onlyPaths.has(path)) continue;
    if (p.source === "baseline") issues.push({ path, level: "error", message: "LLM は baseline を使えない（基準線だけが使う）" });
    if ((p.source === "law" || p.source === "interpretation") && p.evidence.length === 0)
      issues.push({ path, level: "error", message: `source が ${p.source} なのに根拠の引用がない` });
    if (p.source === "interpretation" && p.choiceId && !choiceIds.has(p.choiceId))
      issues.push({ path, level: "warning", message: `choiceId ${p.choiceId} が interpretationChoices にない` });
    for (const ev of p.evidence) {
      stats.quotes++;
      const q = norm(ev.quote);
      const sameArticle = articles.filter((a) => a.docId === ev.docId || ev.docId === "input");
      // 条の位置は、取得した単位（条）より細かい位置（項・号）を指していてもよい。「第一項」を付けない書き方の違いも許す
      const pathOk = (a: ArticleInput) => {
        const ap = norm(a.articlePath).replace(/第一項$/, ""), ep = norm(ev.articlePath);
        return ep.startsWith(ap) || ap.startsWith(ep.replace(/第一項$/, ""));
      };
      const inArticle = sameArticle.some((a) => norm(a.text).includes(q) && (pathOk(a) || ev.docId === "input"));
      if (inArticle) stats.quotesFound++;
      else if (all.includes(q)) { stats.quotesFound++; issues.push({ path, level: "warning", message: `引用は条文にあるが、条の位置（${ev.articlePath}）が違う` }); }
      else issues.push({ path, level: "error", message: `引用が入力の条文に見つからない: 「${ev.quote.slice(0, 40)}」` });
    }
    // 数値が law のとき、引用のどれかから同じ数が読めるか
    if ((p.source === "law" || p.source === "interpretation") && typeof p.value === "number") {
      const nums = p.evidence.flatMap((e) => numbersIn(e.quote));
      if (!nums.some((n) => Math.abs(n - (p.value as number)) < 1e-9)) {
        // 条文から直接読んだ数値は引用に同じ数が必要。解釈で導いた数値（「徐行」を 10km/h とみなす等）は警告にとどめ、画面で目立たせる
        issues.push({
          path, level: p.source === "law" ? "error" : "warning",
          message: `値 ${p.value} が引用の中の数（${nums.join(", ") || "なし"}）と一致しない${p.source === "interpretation" ? "（解釈で導いた数値。根拠の説明 note を確認）" : ""}`,
        });
      }
    }
  }
  // 交差点の手前の速さ（cornerApproach）: 数値の定め（距離・速さ）が引用から読めるか（上の数値の検査は数の値だけを見るので、ここで見る）
  for (const { path, p } of walkParams(spec)) {
    if (!path.endsWith("/cornerApproach")) continue;
    if (opts.onlyPaths && !opts.onlyPaths.has(path)) continue;
    const v = p.value as { required: boolean; distanceM: number | null; speedKmh: number | null };
    if (!v.required && (v.distanceM != null || v.speedKmh != null))
      issues.push({ path, level: "warning", message: "交差点の手前の義務がない（required が false）のに、距離か速さの数値がある" });
    if (p.source !== "law" && p.source !== "interpretation") continue;
    const nums = p.evidence.flatMap((e) => numbersIn(e.quote));
    for (const [k, label] of [["distanceM", "距離"], ["speedKmh", "速さ"]] as const) {
      const n = v[k];
      if (n == null || nums.some((x) => Math.abs(x - n) < 1e-9)) continue;
      issues.push({
        path: `${path}/${k}`, level: p.source === "law" ? "error" : "warning",
        message: `交差点の手前の${label} ${n} が引用の中の数（${nums.join(", ") || "なし"}）と一致しない`,
      });
    }
  }
  // 区画の条件つき許可には条件が必要
  for (const [m, rule] of Object.entries(spec.mobilities)) {
    for (const [z, zr] of Object.entries(rule.zones)) {
      if (opts.onlyPaths && !opts.onlyPaths.has(`/mobilities/${m}/zones/${z}/access`)) continue;
      if (zr.access.value === "conditional" && zr.conditions.length === 0)
        issues.push({ path: `/mobilities/${m}/zones/${z}`, level: "error", message: "conditional なのに条件がない" });
    }
  }
  return { ok: !issues.some((i) => i.level === "error"), spec, issues, stats };
}
