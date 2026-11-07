// 新旧対照表（改正後｜改正前）。変わった部分に傍線（下線）を引く。色だけに頼らない。
import type { Amendment } from "@pls/schema";
import { articleTitle } from "../copy.ts";
import { diffChars } from "../lib/text.ts";
import type { ArticleInput } from "../types.ts";
import { Chip } from "./dads.tsx";

export const keyOf = (a: { docId: string; articlePath: string }) => `${a.docId}|${a.articlePath}`;

export function DiffTable({ rows, articles, aiKeys, caption, id }: {
  rows: Amendment[]; articles: ArticleInput[]; aiKeys?: Set<string>; caption?: string; id?: string;
}) {
  const titleOf = (r: Amendment) => {
    const a = articles.find((x) => x.docId === r.docId && x.articlePath === r.articlePath);
    return a ? articleTitle(a) : articleTitle({ lawTitle: "", articlePath: r.articlePath }).trim();
  };
  return (
    <figure className="dads-table pls-diff-table" id={id}>
      {caption && <figcaption className="dads-table__caption">{caption}</figcaption>}
      <table className="dads-table__table" data-layout="fixed" data-cell-border="bottom">
        <thead>
          <tr>
            <th className="dads-table__col-header" scope="col">改正後</th>
            <th className="dads-table__col-header" scope="col">改正前</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const parts = diffChars(r.oldText, r.newText);
            return [
              <tr key={keyOf(r) + "h"} className="pls-diff-table__article">
                <th scope="colgroup" colSpan={2}>
                  {titleOf(r)}{" "}
                  {!r.oldText && <Chip>新設</Chip>}{!r.newText && <Chip>削除</Chip>}{" "}
                  {aiKeys?.has(keyOf(r)) && <Chip color="purple" style="filled-1">AI起草</Chip>}
                </th>
              </tr>,
              <tr key={keyOf(r)}>
                <td className="pls-law-text">{r.newText ? parts.map((p, i) => p.kind === "del" ? null : p.kind === "add" ? <ins key={i} className="pls-diff">{p.text}</ins> : <span key={i}>{p.text}</span>) : <span className="pls-muted">（削る）</span>}</td>
                <td className="pls-law-text">{r.oldText ? parts.map((p, i) => p.kind === "add" ? null : p.kind === "del" ? <del key={i} className="pls-diff">{p.text}</del> : <span key={i}>{p.text}</span>) : <span className="pls-muted">（新設）</span>}</td>
              </tr>,
            ];
          })}
        </tbody>
      </table>
    </figure>
  );
}
