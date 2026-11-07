import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import type { Amendment, Evidence, Param, Source } from "@pls/schema";
import { SOURCE_LABELS, SOURCE_MARKS } from "../colors.ts";
import { diffChars, locateQuote } from "../lib/text.ts";
import type { ArticleInput } from "../types.ts";

/** 出どころの印。mini は表の中で使う 1 文字の印 */
export function SourceBadge({ source, edited, mini }: { source: Source; edited?: boolean; mini?: boolean }) {
  const title = `出どころ: ${SOURCE_LABELS[source]}${edited ? "（人が修正）" : ""}`;
  return (
    <span className={`badge src-${source} ${mini ? "mini" : ""}`} title={title} aria-label={title}>
      {mini ? SOURCE_MARKS[source] : SOURCE_LABELS[source]}{edited ? <b className="edited-mark" aria-hidden>修</b> : null}
    </span>
  );
}

export function ParamValue({ p, label, edited, onClick, active, strong }: { p: Param<unknown>; label: ReactNode; edited?: boolean; onClick?: () => void; active?: boolean; strong?: boolean }) {
  return (
    <button className={`pval ${active ? "active" : ""} ${strong ? "strong" : ""} ${p.source === "unspecified" ? "unspec" : ""}`} onClick={onClick} title={p.note || "クリックで根拠を表示"}>
      <span className="pval-v">{label}</span>
      <span className="pval-marks">
        {p.confidence === "low" ? <span className="conf-low" title="確信度: 低">?</span> : null}
        <SourceBadge source={p.source} edited={edited} mini />
      </span>
    </button>
  );
}

/** 手順の見出し。番号・題・「この手順でやること」・主な操作 */
export function StepIntro({ n, title, children, actions }: { n: number; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="step-intro">
      <div className="step-intro-head">
        <span className="step-num" aria-hidden>{n}</span>
        <h2>{title}</h2>
      </div>
      <div className="step-intro-desc">{children}</div>
      {actions && <div className="step-intro-actions">{actions}</div>}
    </div>
  );
}

/** 空の状態: 次にすべきことを案内する */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Section({ title, children, aside, id }: { title: ReactNode; children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <section className="panel-sec" id={id}>
      <div className="panel-sec-head"><h3>{title}</h3>{aside && <div className="panel-sec-aside">{aside}</div>}</div>
      {children}
    </section>
  );
}

export interface Stage { label: string; match?: RegExp; }

/** 長い処理の進み具合: 経過時間・段階・サーバの記録 */
export function JobProgress({ lines, running, stages, note }: { lines: string[]; running: boolean; stages?: Stage[]; note?: string }) {
  const [start, setStart] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const t0 = Date.now();
    setStart(t0); setNow(t0);
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [running]);
  if (!lines.length && !running) return null;
  const sec = start ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
  let cur = 0;
  if (stages) stages.forEach((s, i) => { if (s.match && lines.some((l) => s.match!.test(l))) cur = i; });
  return (
    <div className={`job ${running ? "running" : "done"}`} role="status" aria-live="polite">
      <div className="job-head">
        {running ? <span className="spinner" aria-hidden /> : <span className="job-ok" aria-hidden>✓</span>}
        <b>{running ? "処理中" : "完了"}</b>
        {running && <span className="tnum job-time">経過 {Math.floor(sec / 60)}:{String(sec % 60).padStart(2, "0")}</span>}
        {running && note && <span className="job-note">{note}</span>}
      </div>
      {stages && (
        <ol className="job-stages">
          {stages.map((s, i) => (
            <li key={i} className={!running || i < cur ? "done" : i === cur ? "cur" : ""}>{s.label}</li>
          ))}
        </ol>
      )}
      {lines.length > 0 && (
        <details className="job-log">
          <summary>記録 {lines.length} 行（最後: {lines[lines.length - 1].replace(/^\S+\s/, "")}）</summary>
          {lines.map((l, i) => <div key={i} className="mono small">{l}</div>)}
        </details>
      )}
    </div>
  );
}

/** 互換用: 進み具合（段階なし） */
export function Progress({ lines, running }: { lines: string[]; running: boolean }) {
  return <JobProgress lines={lines} running={running} />;
}

/** 条の位置（第十七条の二第一項第一号）から字下げの深さを決める */
export function articleDepth(path: string): "art" | "para" | "item" | "sub" {
  if (/[イロハニホヘトチリヌ]$/.test(path)) return "sub";
  if (/号$/.test(path)) return "item";
  if (/項$/.test(path) && !/第一項$/.test(path)) return "para";
  return "art";
}

/** 条文の本文。行ごとに項（算用数字）・号（漢数字）を字下げする */
export function LawText({ text, depth = "art", highlight }: { text: string; depth?: ReturnType<typeof articleDepth>; highlight?: [number, number][] }) {
  const ranges = (highlight ?? []).slice().sort((a, b) => a[0] - b[0]);
  // 全体の文字位置を保ったまま行に分ける
  const lines: { start: number; text: string }[] = [];
  let p = 0;
  for (const ln of text.split("\n")) { lines.push({ start: p, text: ln }); p += ln.length + 1; }
  return (
    <div className={`law-text depth-${depth}`}>
      {lines.map((ln, li) => {
        const cls = /^[０-９0-9]+[\s　]/.test(ln.text) ? "ln-para" : /^[一二三四五六七八九十]+[\s　]/.test(ln.text) ? "ln-item" : /^[イロハニホヘトチリヌ][\s　]/.test(ln.text) ? "ln-sub" : "";
        const parts: ReactNode[] = [];
        let pos = ln.start;
        const end = ln.start + ln.text.length;
        ranges.forEach(([s, e], i) => {
          const a = Math.max(s, pos), b = Math.min(e, end);
          if (b <= a) return;
          parts.push(text.slice(pos, a));
          parts.push(<mark key={i} className="quote-mark">{text.slice(a, b)}</mark>);
          pos = b;
        });
        parts.push(text.slice(pos, end));
        return <p key={li} className={cls}>{parts}</p>;
      })}
    </div>
  );
}

/** 条文の本文を表示し、引用の場所を <mark> で強調する */
export function ArticleText({ article, quotes }: { article: ArticleInput; quotes: string[] }) {
  const ranges = quotes.map((q) => locateQuote(article.text, q)).filter((r): r is [number, number] => !!r);
  return <LawText text={article.text} depth={articleDepth(article.articlePath)} highlight={ranges} />;
}

/** 根拠の見える化: 引用ごとに、条文の束の中のどこにあるかを探して強調する */
export function EvidencePanel({ evidence, articles, note }: { evidence: Evidence[]; articles: ArticleInput[]; note?: string }) {
  if (!evidence.length) return <div className="ev-none">根拠の引用はない（入力の条文に定めがない、または基準線の値）。{note ? <div className="small muted">注: {note}</div> : null}</div>;
  return (
    <div className="evidence">
      {evidence.map((ev, i) => {
        const hits = articles.filter((a) => locateQuote(a.text, ev.quote));
        const exact = hits.find((a) => a.articlePath === ev.articlePath) ?? hits[0];
        return (
          <div key={i} className="ev-item">
            <div className="ev-supports">{ev.supports}</div>
            {exact ? (
              <div className="ev-article">
                <div className="ev-article-head">
                  <b>{exact.lawTitle}</b> <span>{exact.articlePath}</span>
                  {exact.articlePath !== ev.articlePath && <span className="badge warnb">条の位置が違う（引用は {ev.articlePath} と書いていた）</span>}
                </div>
                <ArticleText article={exact} quotes={[ev.quote]} />
              </div>
            ) : (
              <div className="ev-article bad">
                <div className="ev-article-head"><span className="badge bad">引用が条文に見つからない</span> <span className="small">{ev.articlePath}</span></div>
                <blockquote className="bad-quote">「{ev.quote}」</blockquote>
              </div>
            )}
          </div>
        );
      })}
      {note ? <div className="ev-note">注: {note}</div> : null}
    </div>
  );
}

/** 新旧対照表。法令の新旧対照表の慣行に合わせ「改正後｜改正前」の 2 列で、変わる部分に傍線を引く */
export function AmendmentTable({ rows, showReason = true }: { rows: Amendment[]; showReason?: boolean }) {
  if (!rows.length) return <div className="muted small">改正箇所はない。</div>;
  return (
    <table className="shintaisho">
      <colgroup><col style={{ width: "50%" }} /><col style={{ width: "50%" }} /></colgroup>
      <thead><tr><th>改正後</th><th>改正前</th></tr></thead>
      <tbody>
        {rows.map((r, i) => {
          const d = diffChars(r.oldText, r.newText);
          return [
            <tr key={`h${i}`} className="sh-art"><td colSpan={2}>{r.articlePath}<span className="muted mono small">　{r.docId}</span></td></tr>,
            <tr key={`b${i}`}>
              <td className="law-cell">{r.newText ? d.map((p, j) => p.kind === "del" ? null : <span key={j} className={p.kind === "add" ? "diff-add" : ""}>{p.text}</span>) : <span className="muted">（削る）</span>}</td>
              <td className="law-cell">{r.oldText ? d.map((p, j) => p.kind === "add" ? null : <span key={j} className={p.kind === "del" ? "diff-del" : ""}>{p.text}</span>) : <span className="muted">（新設）</span>}</td>
            </tr>,
            showReason && r.reason ? <tr key={`r${i}`} className="sh-reason"><td colSpan={2}>理由: {r.reason}</td></tr> : null,
          ];
        })}
      </tbody>
      <caption className="sh-cap">傍線の部分が改正する部分</caption>
    </table>
  );
}

/** 仮定（条文からは決まらない値）の黄色い帯の枠 */
export function Assumption({ children, title = "仮定" }: { children: ReactNode; title?: string }) {
  return (
    <div className="assumption">
      <div className="assumption-band"><span className="assumption-tag">仮定</span>{title}<span className="assumption-sub">条文からは決まらない値。較正していない</span></div>
      <div className="assumption-body">{children}</div>
    </div>
  );
}

/** 画面の一部が落ちても全体を白くしない */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string; onReset?: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`[${this.props.label}]`, error, info.componentStack); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="boundary" role="alert">
        <b>{this.props.label}の表示でエラーが起きた。</b>
        <div className="small mono">{this.state.error.message}</div>
        <button onClick={() => { this.setState({ error: null }); this.props.onReset?.(); }}>作り直す</button>
      </div>
    );
  }
}
