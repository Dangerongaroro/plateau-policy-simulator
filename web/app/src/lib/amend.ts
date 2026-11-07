// 改正の当てはめ（server/src/propose.ts の applyAmendments と同じ規則）。提案を比較シナリオにするとき、条文の束を作るのに使う。
import type { Amendment } from "@pls/schema";
import type { ArticleInput, ArticleSet } from "../types.ts";

export function applyAmendments(articles: ArticleInput[], amendments: Amendment[]): ArticleInput[] {
  const out = structuredClone(articles);
  for (const a of amendments) {
    const target = out.find((x) => x.docId === a.docId && x.articlePath === a.articlePath);
    if (!a.oldText) {
      if (target) target.text = `${target.text}\n${a.newText}`;
      else out.push({ docId: a.docId, lawTitle: "（改正案で新設）", articlePath: a.articlePath, text: a.newText });
      continue;
    }
    const t = target && target.text.includes(a.oldText) ? target : out.find((x) => x.text.includes(a.oldText));
    if (t) t.text = t.text.replace(a.oldText, a.newText);
  }
  return out;
}

/** 二つの条文の束から新旧対照表の行を作る（同じ docId・articlePath どうしを比べる） */
export function amendmentsBetween(base: ArticleInput[], next: ArticleInput[]): Amendment[] {
  const rows: Amendment[] = [];
  const key = (a: ArticleInput) => `${a.docId}|${a.articlePath}`;
  const nb = new Map(next.map((a) => [key(a), a]));
  for (const a of base) {
    const b = nb.get(key(a));
    if (!b) rows.push({ docId: a.docId, articlePath: a.articlePath, oldText: a.text, newText: "", reason: "" });
    else if (b.text !== a.text) rows.push({ docId: a.docId, articlePath: a.articlePath, oldText: a.text, newText: b.text, reason: "" });
  }
  const ob = new Set(base.map(key));
  for (const b of next) if (!ob.has(key(b))) rows.push({ docId: b.docId, articlePath: b.articlePath, oldText: "", newText: b.text, reason: "" });
  return rows;
}

export function setAmendments(sets: ArticleSet[], s: ArticleSet): Amendment[] {
  const base = sets.find((x) => x.id === s.baseId);
  return base ? amendmentsBetween(base.articles, s.articles) : [];
}
