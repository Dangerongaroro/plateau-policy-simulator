// e-Gov 法令 API v2 の中継（認証不要・CORS 可だが、応答が no-store なのでサーバでキャッシュする）
// 仕様: https://laws.e-gov.go.jp/api/2/swagger-ui/lawapi-v2.yaml（2026-11-07 調査 RESEARCH-LAW-001 で確認）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashOf } from "./interpret.ts";
import type { ArticleInput } from "./validate.ts";

const BASE = "https://laws.e-gov.go.jp/api/2";

/** よく使う法令（調査で確認した法令 ID） */
export const KNOWN_LAWS = [
  { id: "335AC0000000105", title: "道路交通法" },
  { id: "335CO0000000270", title: "道路交通法施行令" },
  { id: "335M50000002060", title: "道路交通法施行規則" },
  { id: "326AC0000000185", title: "道路運送車両法" },
  { id: "326M50000800067", title: "道路運送車両の保安基準" },
];

const KANJI = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
export function toKanji(n: number): string {
  if (n === 0) return "〇";
  let s = "";
  const units: [number, string][] = [[1000, "千"], [100, "百"], [10, "十"]];
  for (const [u, c] of units) {
    const d = Math.floor(n / u);
    if (d) s += (d === 1 ? "" : KANJI[d]) + c;
    n %= u;
  }
  return s + (n ? KANJI[n] : "");
}

/** "63の4" "63-4" "63_4" → { elm: "Article_63_4", label: "第六十三条の四" } */
export function articleRef(input: string, paragraph?: number, item?: number) {
  const nums = input.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).match(/\d+/g);
  if (!nums?.length) throw new Error(`条番号が読めない: ${input}`);
  let elm = `MainProvision-Article_${nums.join("_")}`;
  let label = `第${toKanji(Number(nums[0]))}条${nums.slice(1).map((n) => "の" + toKanji(Number(n))).join("")}`;
  if (paragraph) { elm += `-Paragraph_${paragraph}`; label += `第${toKanji(paragraph)}項`; }
  if (item) { elm += `-Item_${item}`; label += `第${toKanji(item)}号`; }
  return { elm, label };
}

type Node = string | { tag?: string; attr?: Record<string, string>; children?: Node[] };

/** API の JSON 本文の木を、項・号ごとに改行した文章にする */
export function renderText(node: Node): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const tag = node.tag ?? "";
  if (tag === "ArticleCaption" || tag === "ArticleTitle" || tag === "Rt") return ""; // Rt はふりがな
  const inner = (node.children ?? []).map(renderText).join("");
  if (tag === "ParagraphNum") return inner ? `${inner}　` : "";
  if (tag === "ItemTitle" || tag.startsWith("Subitem") && tag.endsWith("Title")) return `${inner}　`;
  if (tag === "Paragraph" || tag === "Item" || /^Subitem\d$/.test(tag)) return `\n${inner}`;
  return inner;
}

export class EGovClient {
  constructor(private cacheDir: string) { mkdirSync(cacheDir, { recursive: true }); }

  private async getJson(path: string): Promise<any> {
    const file = join(this.cacheDir, `${hashOf(path)}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
    const res = await fetch(BASE + path, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`e-Gov ${res.status}: ${path}`);
    const j = await res.json();
    writeFileSync(file, JSON.stringify(j));
    return j;
  }

  async searchLaws(title: string) {
    const j = await this.getJson(`/laws?law_title=${encodeURIComponent(title)}&limit=20`);
    return (j.laws ?? []).map((l: any) => ({
      id: l.law_info?.law_id, num: l.law_info?.law_num,
      title: l.revision_info?.law_title ?? l.current_revision_info?.law_title,
      status: l.revision_info?.current_revision_status ?? l.current_revision_info?.current_revision_status,
    }));
  }

  /** 条（項・号）を取得して、LLM に渡す形にする。asof は YYYY-MM-DD（省略時は現在） */
  async getArticle(lawId: string, article: string, paragraph?: number, item?: number, asof?: string): Promise<ArticleInput> {
    const ref = articleRef(article, paragraph, item);
    const q = `/law_data/${lawId}?elm=${ref.elm}&law_full_text_format=json${asof ? `&asof=${asof}` : ""}`;
    const j = await this.getJson(q);
    const title = j.revision_info?.law_title ?? KNOWN_LAWS.find((l) => l.id === lawId)?.title ?? lawId;
    const text = renderText(j.law_full_text).trim();
    return { docId: lawId, lawTitle: title, articlePath: ref.label, text };
  }
}
