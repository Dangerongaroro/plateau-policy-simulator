// 条文タブ: 現行法の条文の束（/api/baseline）、e-Gov からの追加、自由入力、改正案（新旧対照表）。
import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { AmendmentTable, EmptyState, LawText, StepIntro, articleDepth } from "../components/common.tsx";
import { diffChars } from "../lib/text.ts";
import { setAmendments } from "../lib/amend.ts";
import { uid } from "../lib/spec.ts";
import { stepNo } from "../steps.ts";
import { useApp } from "../store.ts";
import type { ArticleInput, ArticleSet, KnownLaw } from "../types.ts";

export function LawTab() {
  const sets = useApp((s) => s.articleSets);
  const activeId = useApp((s) => s.activeSetId);
  const baselineMock = useApp((s) => s.baselineMock);
  const set = useApp((s) => s.set);
  const active = sets.find((s) => s.id === activeId) ?? sets[0];

  const [laws, setLaws] = useState<KnownLaw[]>([]);
  const [lawId, setLawId] = useState("335AC0000000105");
  const [article, setArticle] = useState("63の4");
  const [paragraph, setParagraph] = useState("");
  const [item, setItem] = useState("");
  const [asof, setAsof] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [free, setFree] = useState({ lawTitle: "利用者の入力", articlePath: "", text: "" });

  useEffect(() => { api.knownLaws().then(setLaws).catch((e) => setErr(`e-Gov の法令一覧を読めなかった: ${e.message}`)); }, []);

  const updateSet = (id: string, f: (s: ArticleSet) => ArticleSet) =>
    set({ articleSets: useApp.getState().articleSets.map((s) => (s.id === id ? f(s) : s)) });
  const addArticle = (a: ArticleInput) => {
    if (!active) return;
    updateSet(active.id, (s) => ({ ...s, articles: [...s.articles.filter((x) => !(x.docId === a.docId && x.articlePath === a.articlePath)), a] }));
  };

  const fetchArticle = async () => {
    setBusy(true); setErr(null);
    try {
      const a = await api.article(lawId, article, paragraph ? Number(paragraph) : undefined, item ? Number(item) : undefined, asof || undefined);
      if (!a.text) throw new Error("本文が空だった（条番号・項・号を確かめる）");
      addArticle(a);
    } catch (e) { setErr(`e-Gov から取れなかった: ${(e as Error).message}`); }
    setBusy(false);
  };

  const makeAmendment = () => {
    if (!active) return;
    const base = active.kind === "current" ? active : sets.find((s) => s.id === active.baseId) ?? active;
    const n: ArticleSet = { id: uid(), name: `改正案 ${sets.filter((s) => s.kind === "amendment").length + 1}`, kind: "amendment", articles: structuredClone(active.articles), baseId: base.id };
    set({ articleSets: [...sets, n], activeSetId: n.id });
  };

  const intro = (
    <StepIntro n={stepNo("law")} title="条文を確かめ、改正案を書く"
      actions={<button className="primary" onClick={makeAmendment} disabled={!active}>この束から改正案を作る</button>}>
      LLM に読ませる条文の束。現行法（道路交通法ほか {active?.articles.length ?? 0} 条）から始め、改正案を作って本文を書き換えると、③ 解釈で別の規則として読める。
    </StepIntro>
  );
  if (!active) return <div className="tab-body">{intro}<EmptyState title="条文の束を読み込み中">サーバから現行法の条文を読んでいる。</EmptyState></div>;
  const isAmend = active.kind === "amendment";
  const rows = isAmend ? setAmendments(sets, active) : [];
  const baseSet = isAmend ? sets.find((s) => s.id === active.baseId) : undefined;
  const baseText = new Map((baseSet?.articles ?? []).map((a) => [`${a.docId}|${a.articlePath}`, a.text]));

  return (
    <div className="tab-body">
      {intro}
      <div className="set-tabs" role="tablist" aria-label="条文の束">
        {sets.map((s) => (
          <button key={s.id} role="tab" aria-selected={s.id === active.id} className={`set-tab ${s.id === active.id ? "on" : ""} ${s.kind}`} onClick={() => set({ activeSetId: s.id })}>
            <span className={`set-kind ${s.kind}`}>{s.kind === "amendment" ? "改正案" : "現行"}</span>{s.name}<span className="muted tnum">　{s.articles.length} 条</span>
          </button>
        ))}
      </div>
      {baselineMock && active.kind === "current" && <div className="callout warn small">サーバに現行法の条文の束（data/baseline/current-law.articles.json）がまだないため、架空のテスト条文（モック）を表示している。e-Gov から追加すれば実在の条文で試せる。</div>}
      {isAmend && (
        <div className="callout info">
          <div className="row gap wrap">
            <label className="lbl" htmlFor="amend-name">改正案の名前</label>
            <input id="amend-name" value={active.name} onChange={(e) => updateSet(active.id, (s) => ({ ...s, name: e.target.value }))} />
            <button className="ghost right" onClick={() => { set({ articleSets: sets.filter((s) => s.id !== active.id), activeSetId: active.baseId ?? sets[0]?.id }); }}>この改正案を削除</button>
          </div>
          <div className="small">本文を直接書き換える。変わった文字は下線と色で示す。元: {baseSet?.name}。変更 {rows.length} か所。</div>
        </div>
      )}

      <div className="articles">
        {active.articles.map((a, i) => {
          const before = baseText.get(`${a.docId}|${a.articlePath}`);
          const changed = isAmend && before !== undefined && before !== a.text;
          return (
            <article key={`${a.docId}|${a.articlePath}|${i}`} className={`article-card ${changed ? "changed" : ""}`}>
              <header className="article-head">
                <span className="article-law">{a.lawTitle}</span>
                <span className="article-path">{a.articlePath}</span>
                {changed && <span className="badge edited">改正</span>}
                {isAmend && before === undefined && <span className="badge edited">新設</span>}
                <button className="ghost xs right" onClick={() => updateSet(active.id, (s) => ({ ...s, articles: s.articles.filter((_, j) => j !== i) }))} title="この条を束から外す">外す</button>
              </header>
              {isAmend
                ? <>
                    <textarea className="article-edit" aria-label={`${a.articlePath} の本文`} value={a.text} rows={Math.min(14, 2 + a.text.split("\n").length + Math.floor(a.text.length / 40))}
                      onChange={(e) => updateSet(active.id, (s) => ({ ...s, articles: s.articles.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) }))} />
                    {changed && (
                      <div className="diff-preview law-text">
                        {diffChars(before!, a.text).map((p, j) => <span key={j} className={p.kind === "add" ? "diff-add" : p.kind === "del" ? "diff-del strike" : ""}>{p.text}</span>)}
                      </div>
                    )}
                  </>
                : <LawText text={a.text} depth={articleDepth(a.articlePath)} />}
            </article>
          );
        })}
      </div>

      {isAmend && (
        <section className="panel-sec">
          <div className="panel-sec-head"><h3>新旧対照表</h3></div>
          <AmendmentTable rows={rows} showReason={false} />
          <p className="muted small">改正案は別の条文の束として保存される。③ 解釈でこの束を解釈すると「改正案の解釈」シナリオになる。</p>
        </section>
      )}

      <details className="fold">
      <summary>e-Gov 法令 API から条文を追加</summary>
      <div className="row gap wrap">
        <select value={lawId} onChange={(e) => setLawId(e.target.value)}>
          {laws.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
        </select>
        <label>第 <input className="w6" value={article} onChange={(e) => setArticle(e.target.value)} placeholder="63の4" /> 条</label>
        <label>第 <input className="w3" value={paragraph} onChange={(e) => setParagraph(e.target.value.replace(/\D/g, ""))} /> 項</label>
        <label>第 <input className="w3" value={item} onChange={(e) => setItem(e.target.value.replace(/\D/g, ""))} /> 号</label>
        <label>時点 <input type="date" value={asof} onChange={(e) => setAsof(e.target.value)} /></label>
        <button onClick={fetchArticle} disabled={busy || !article}>{busy ? "取得中…" : "取得して追加"}</button>
      </div>
      <p className="muted small">条番号は「63の4」のように書く。項・号は省略できる。時点を省くと現在の条文。</p>
      {err && <div className="callout warn small">{err}</div>}
      </details>

      <details className="fold">
      <summary>条文を貼り付けて追加</summary>
      <div className="row gap wrap">
        <input value={free.lawTitle} onChange={(e) => setFree({ ...free, lawTitle: e.target.value })} placeholder="法令名" />
        <input value={free.articlePath} onChange={(e) => setFree({ ...free, articlePath: e.target.value })} placeholder="条の位置（例: 第一条）" />
      </div>
      <textarea rows={5} className="article-edit" value={free.text} onChange={(e) => setFree({ ...free, text: e.target.value })} placeholder="条文の本文を貼り付ける" />
      <button disabled={!free.text.trim() || !free.articlePath.trim()} onClick={() => { addArticle({ docId: "input", lawTitle: free.lawTitle, articlePath: free.articlePath, text: free.text.trim() }); setFree({ ...free, articlePath: "", text: "" }); }}>この束に追加</button>
      </details>
    </div>
  );
}
