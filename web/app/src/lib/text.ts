// 条文の中の引用の位置探し（空白・改行の差を無視）と、新旧対照表のための文字単位の差分。

/** text の中で quote が現れる範囲 [start, end) を返す。空白の差は無視する。見つからなければ null */
export function locateQuote(text: string, quote: string): [number, number] | null {
  const q = quote.replace(/\s+/g, "");
  if (!q) return null;
  const idx: number[] = [];
  let norm = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    norm += text[i];
    idx.push(i);
  }
  const at = norm.indexOf(q);
  if (at < 0) return null;
  return [idx[at], idx[at + q.length - 1] + 1];
}

export type DiffPart = { kind: "same" | "del" | "add"; text: string };

/** 文字単位の差分（LCS）。長い文は行ごとにそろえてから比べる */
export function diffChars(a: string, b: string): DiffPart[] {
  if (a === b) return [{ kind: "same", text: a }];
  if (a.length * b.length > 4_000_000) return [{ kind: "del", text: a }, { kind: "add", text: b }];
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], ch: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += ch; else out.push({ kind, text: ch });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push("del", a[i]); i++; }
    else { push("add", b[j]); j++; }
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("add", b[j++]);
  return out;
}
