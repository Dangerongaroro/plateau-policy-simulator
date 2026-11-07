// 解釈タブ: 条文の束を LLM で RuleSpec にし、根拠・検査の問題・解釈の分かれ目・基準線との一致率を見せる。人が値を直せる。
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Param, RuleSpec } from "@pls/schema";
import { JobError, runInterpret } from "../api.ts";
import { EmptyState, EvidencePanel, JobProgress, Section, SourceBadge, StepIntro, type Stage } from "../components/common.tsx";
import { ParamEditor } from "../components/ParamEditor.tsx";
import { ProviderNotice } from "../components/ProviderPicker.tsx";
import { RuleMatrix, valueText } from "../components/RuleMatrix.tsx";
import { compareToBaseline, getAt, pathLabel, setAt, uid, walkParams } from "../lib/spec.ts";
import { stepNo } from "../steps.ts";
import { useApp, type InterpretRun } from "../store.ts";
import type { Scenario } from "../types.ts";

const STAGES: Stage[] = [
  { label: "条文を送る" },
  { label: "LLM が条文を読む（1〜2 分）", match: /解釈を開始/ },
  { label: "検査（引用の実在・型・矛盾）", match: /検査|回目/ },
  { label: "結果を受け取る", match: /終わった|キャッシュ/ },
];

export function InterpretTab() {
  const sets = useApp((s) => s.articleSets);
  const activeSetId = useApp((s) => s.activeSetId);
  const runs = useApp((s) => s.runs);
  const activeRunId = useApp((s) => s.activeRunId);
  const provider = useApp((s) => s.provider);
  const providers = useApp((s) => s.providers);
  const baseline = useApp((s) => s.baseline);
  const set = useApp((s) => s.set);
  const addScenario = useApp((s) => s.addScenario);

  const [setId, setSetId] = useState<string | null>(null);
  const [noCache, setNoCache] = useState(false);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [err, setErr] = useState<{ message: string; unavailable?: boolean; retryAfterMs?: number } | null>(null);
  const [focus, setFocus] = useState<{ path: string } | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSlot(document.getElementById("drawer-slot")); }, []);

  const chosenSet = sets.find((s) => s.id === (setId ?? activeSetId)) ?? sets[0];
  const run = runs.find((r) => r.id === activeRunId) ?? runs[runs.length - 1];
  const prov = providers.find((p) => p.id === provider);

  const start = async () => {
    if (!chosenSet) return;
    setRunning(true); setErr(null); setLines([]);
    try {
      const outcome = await runInterpret({ articles: chosenSet.articles, provider, basis: chosenSet.kind === "current" ? "current" : "proposal", noCache }, setLines);
      const r: InterpretRun = {
        id: uid(), setId: chosenSet.id, setName: chosenSet.name, provider, outcome, spec: structuredClone(outcome.doc.spec),
        editedPaths: [], articles: structuredClone(chosenSet.articles), createdAt: new Date().toISOString(),
      };
      const st = useApp.getState();
      set({ runs: [...st.runs, r], activeRunId: r.id, llmUsed: [...st.llmUsed, { provider: outcome.doc.meta.provider, model: outcome.doc.meta.model, at: outcome.doc.meta.createdAt, what: `解釈: ${chosenSet.name}${outcome.cached ? "（キャッシュ）" : ""}` }] });
    } catch (e) {
      const je = e as JobError;
      setErr({ message: je.message, unavailable: je.unavailable, retryAfterMs: je.retryAfterMs });
    }
    setRunning(false);
  };

  const updateRun = (f: (r: InterpretRun) => InterpretRun) => {
    if (!run) return;
    set({ runs: useApp.getState().runs.map((r) => (r.id === run.id ? f(r) : r)) });
  };

  const editValue = (path: string, v: unknown) => updateRun((r) => {
    const spec = structuredClone(r.spec);
    const p = getAt(spec, path) as Param<unknown>;
    const old = valueText(path, p.value);
    p.value = v;
    p.note = `人が修正（元の値: ${old}）。${p.note.replace(/^人が修正（元の値: [^）]*）。/, "")}`;
    return { ...r, spec, editedPaths: [...new Set([...r.editedPaths, path])] };
  });

  const match = useMemo(() => {
    if (!run || !baseline?.spec) return null;
    const cur = sets.find((s) => s.id === run.setId);
    if (cur?.kind !== "current") return null;
    return { llm: compareToBaseline(run.outcome.doc.spec, baseline.spec), edited: run.editedPaths.length ? compareToBaseline(run.spec, baseline.spec) : null };
  }, [run, baseline, sets]);

  const saveScenario = (spec: RuleSpec, name: string, kind: Scenario["kind"], note?: string) => {
    if (!run) return;
    const sc: Scenario = { id: uid(), name, kind, spec, articles: run.articles, meta: run.outcome.doc.meta, note, editedPaths: run.editedPaths, createdAt: new Date().toISOString() };
    addScenario(sc);
    set({ mapScenarioId: sc.id });
    setSavedMsg(`シナリオ「${name}」を保存した（比較タブ・地図で選べる）`);
  };

  const focusParam = focus && run ? (getAt(run.spec, focus.path) as Param<unknown> | undefined) : undefined;
  const issuesByPath = run ? run.outcome.issues : [];

  const nSrc = run ? { law: run.outcome.stats.law ?? 0, interpretation: run.outcome.stats.interpretation ?? 0, unspecified: run.outcome.stats.unspecified ?? 0, baseline: run.outcome.stats.baseline ?? 0 } : null;
  const nAll = nSrc ? Math.max(1, nSrc.law + nSrc.interpretation + nSrc.unspecified + nSrc.baseline) : 1;
  const errors = run ? run.outcome.issues.filter((i) => i.level === "error") : [];
  const warnings = run ? run.outcome.issues.filter((i) => i.level !== "error") : [];

  const drawer = focus && focusParam && run ? (
    <div className="drawer" role="region" aria-label="値の根拠">
      <div className="drawer-head">
        <div>
          <div className="drawer-kicker">根拠 ― {pathLabel(focus.path)}</div>
          <div className="drawer-value">{valueText(focus.path, focusParam.value)} <SourceBadge source={focusParam.source} edited={run.editedPaths.includes(focus.path)} />
            <span className="muted small">　確信度 {focusParam.confidence === "low" ? "低" : focusParam.confidence === "high" ? "高" : focusParam.confidence}{focusParam.choiceId ? `・分かれ目 ${focusParam.choiceId}` : ""}</span></div>
        </div>
        <button className="ghost xs" onClick={() => setFocus(null)} aria-label="根拠を閉じる">閉じる ×</button>
      </div>
      <div className="drawer-body">
        {issuesByPath.filter((i) => i.path === focus.path).map((i, k) => <div key={k} className={`callout ${i.level === "error" ? "bad" : "warn"} small`}>検査: {i.message}</div>)}
        <EvidencePanel evidence={focusParam.evidence} articles={run.articles} note={focusParam.note} />
        <ParamEditor path={focus.path} p={focusParam} onSave={(v) => editValue(focus.path, v)} />
      </div>
    </div>
  ) : null;

  return (
    <div className="tab-body">
      <StepIntro n={stepNo("interpret")} title="LLM が条文を数値の規則に読む"
        actions={<>
          <select aria-label="解釈する条文の束" value={chosenSet?.id ?? ""} onChange={(e) => setSetId(e.target.value)}>
            {sets.map((s) => <option key={s.id} value={s.id}>{s.kind === "amendment" ? "【改正案】" : "【現行】"}{s.name}（{s.articles.length} 条）</option>)}
          </select>
          <button className="primary" disabled={running || !chosenSet?.articles.length} onClick={start}>{running ? "解釈中…" : `${prov?.label.replace(/（.*）/, "") ?? "LLM"} で解釈する`}</button>
        </>}>
        条文を「主体 × 区画」の通行の可否・上限速度などに読み替える。値ごとに条文の引用（根拠）が付き、引用が条文に実在するかをサーバが検査する。1 回 1〜2 分（同じ条文はキャッシュですぐ返る）。
      </StepIntro>
      <ProviderNotice />
      <label className="chk small"><input type="checkbox" checked={noCache} onChange={(e) => setNoCache(e.target.checked)} />キャッシュを使わない（利用枠を使う）</label>
      <JobProgress lines={lines} running={running} stages={STAGES} note="1〜2 分以上かかることがある。このまま待つ。" />
      {err && (
        <div className="callout bad">
          <b>{err.unavailable ? "LLM が今は使えない" : "解釈に失敗した"}</b>: {err.message}
          {err.retryAfterMs ? `（再開予定 ${new Date(Date.now() + err.retryAfterMs).toLocaleString("ja-JP")}）` : ""}
          {err.unavailable && <div className="small">自動では別の LLM に切り替えない。Opus 5.5 で実行するときは、右上の LLM の選択で明示的に選んでから、もう一度押す。</div>}
        </div>
      )}

      {!run && !running && (
        <EmptyState title="まだ解釈していない">
          上の「解釈する」を押すと、選んだ条文の束を LLM が読む。現行法を解釈すると、人が確認した正解（基準線）との一致率が出る。
          {[...walkParams(baseline?.spec)].length ? " 正解（基準線）の規則は、解釈しなくても地図と ④ 比較で使える。" : ""}
        </EmptyState>
      )}

      {run && (
        <>
          <div className="result-bar">
            {runs.length > 1 ? (
              <select aria-label="解釈の結果" value={run?.id} onChange={(e) => { set({ activeRunId: e.target.value }); setFocus(null); }}>
                {runs.map((r) => <option key={r.id} value={r.id}>{new Date(r.createdAt).toLocaleTimeString("ja-JP")} {r.setName}（{r.outcome.doc.meta.model}）</option>)}
              </select>
            ) : <b>{run.setName}</b>}
            <span className="muted small">{run.outcome.doc.meta.provider} / {run.outcome.doc.meta.model}・{run.outcome.cached ? "キャッシュ" : `${run.outcome.attempts} 回目で検査を通過`}・プロンプト {run.outcome.doc.meta.promptVersion}</span>
          </div>

          <div className="kpis">
            {match && (
              <div className="kpi main">
                <div className="kpi-label">現行法の正解との一致率</div>
                <div className="kpi-num tnum">{(match.llm.ratio * 100).toFixed(1)}<small>%</small></div>
                <div className="kpi-sub tnum">{match.llm.matched} / {match.llm.total} 項目（LLM の出力そのまま）{match.edited ? <><br />人が修正した後 <b>{(match.edited.ratio * 100).toFixed(1)}%</b></> : null}</div>
              </div>
            )}
            <div className="kpi">
              <div className="kpi-label">引用が条文に実在</div>
              <div className="kpi-num tnum">{run.outcome.stats.quotesFound ?? "?"}<small> / {run.outcome.stats.quotes ?? "?"}</small></div>
              <div className="kpi-sub">検査の問題 {errors.length ? <b className="bad-text">エラー {errors.length}</b> : "エラー 0"}・注意 {warnings.length}</div>
            </div>
            {nSrc && (
              <div className="kpi wide">
                <div className="kpi-label">値 {run.outcome.stats.params ?? "?"} 個の出どころ</div>
                <div className="srcbar" aria-hidden>
                  {(["law", "interpretation", "baseline", "unspecified"] as const).map((k) => nSrc[k] ? <span key={k} className={`srcbar-${k}`} style={{ flex: nSrc[k] / nAll }} /> : null)}
                </div>
                <div className="kpi-sub srcbar-legend">
                  <span><SourceBadge source="law" mini />条文 {nSrc.law}</span><span><SourceBadge source="interpretation" mini />解釈 {nSrc.interpretation}</span>
                  <span><SourceBadge source="unspecified" mini />定めなし {nSrc.unspecified}</span>{nSrc.baseline ? <span><SourceBadge source="baseline" mini />基準線 {nSrc.baseline}</span> : null}
                </div>
              </div>
            )}
          </div>
          {match && <div className="muted small">基準線で埋めた値（定めなし {run.outcome.filledFromBaseline.length} 個）は正解と同じ値になるため、一致率を高く見せる。条文の束に含まれない規定の分だけ割り引いて読む。</div>}

          <Section title="主体 × 区画の規則" aside={<span className="small muted">値を押すと、下に根拠の条文が出る</span>}>
            <div className="spec-summary"><b>{run.spec.title}</b><div className="small">{run.spec.summary}</div></div>
            <RuleMatrix spec={run.spec} edited={run.editedPaths} focusPath={focus?.path ?? null} onPick={(path) => setFocus({ path })} />
          </Section>

          <div className="cta-row">
            <button className="primary" onClick={() => {
              const s = sets.find((x) => x.id === run.setId);
              const kind = s?.kind === "amendment" ? "amendment" : "llm";
              saveScenario(structuredClone(run.spec), `${kind === "amendment" ? "改正案" : "現行法"}の解釈: ${run.setName}${run.editedPaths.length ? "（人が修正）" : ""}`, kind,
                run.editedPaths.length ? `人が ${run.editedPaths.length} か所を修正` : undefined);
            }}>この規則をシナリオとして保存 → ④ 比較へ</button>
            {savedMsg && <span className="ok-text small">✓ {savedMsg} <button className="link" onClick={() => set({ tab: "compare" })}>比較を開く</button></span>}
          </div>

          {match && match.llm.mismatches.length > 0 && (
            <details className="fold">
              <summary>正解と食い違う項目 {match.llm.mismatches.length} 件</summary>
              <table className="plain"><thead><tr><th>場所</th><th>LLM</th><th>正解</th></tr></thead><tbody>
                {match.llm.mismatches.map((m) => <tr key={m.path}><td><button className="link" onClick={() => setFocus({ path: m.path })}>{pathLabel(m.path)}</button></td><td className="bad-text">{valueText(m.path, m.got)}</td><td>{valueText(m.path, m.want)}</td></tr>)}
              </tbody></table>
            </details>
          )}

          {(["error", "warning"] as const).map((lv) => {
            const list = lv === "error" ? errors : warnings;
            if (!list.length) return null;
            return (
              <details key={lv} className={`fold issues-${lv}`} open={lv === "error"}>
                <summary><span className={`badge ${lv === "error" ? "bad" : "warnb"}`}>{lv === "error" ? "エラー" : "注意"}</span> 検査の問題 {list.length} 件</summary>
                <ul className="issues">
                  {list.map((i, k) => (
                    <li key={k}><button className="link" onClick={() => setFocus({ path: i.path })}>{pathLabel(i.path) || i.path}</button> {i.message}</li>
                  ))}
                </ul>
              </details>
            );
          })}
          {run.outcome.issues.length === 0 && <div className="ok-text small">✓ 検査の問題はない。</div>}

          {run.spec.interpretationChoices.length > 0 && (
            <Section title={`解釈の分かれ目（${run.spec.interpretationChoices.length} 件）`} aside={<span className="small muted">別の読み方で比べられる</span>}>
              {run.spec.interpretationChoices.map((c) => (
                <div key={c.id} className="choice">
                  <div className="choice-q">{c.question}</div>
                  <div className="choice-chosen"><span className="badge src-interpretation">採った読み方</span> {c.chosen}</div>
                  {c.alternatives.map((a, k) => (
                    <div key={k} className="alt">
                      <div><span className="badge">別の読み方</span> {a.label}</div>
                      <ul className="small">{a.changes.map((ch, j) => <li key={j}>{pathLabel(ch.path.replace(/\/value$/, ""))} → {valueText(ch.path.replace(/\/value$/, ""), ch.value)}</li>)}</ul>
                      <button className="ghost" onClick={() => {
                        const spec = structuredClone(run.spec);
                        const miss: string[] = [];
                        for (const ch of a.changes) {
                          const pPath = ch.path.replace(/\/value$/, "");
                          const p = getAt(spec, pPath) as Param<unknown> | undefined;
                          if (p && typeof p === "object" && "value" in p) { p.value = ch.value; p.note = `解釈の分かれ目 ${c.id} の別案「${a.label}」。${p.note}`; }
                          else if (!setAt(spec, ch.path, ch.value)) miss.push(ch.path);
                        }
                        spec.title = `${spec.title}（別の読み方: ${a.label}）`;
                        saveScenario(spec, `分かれ目の別案: ${a.label}`, "alternative", miss.length ? `当てはめられなかった場所: ${miss.join(", ")}` : undefined);
                      }}>この読み方で比較シナリオを作る</button>
                    </div>
                  ))}
                </div>
              ))}
            </Section>
          )}
          {run.spec.openQuestions.length > 0 && (<details className="fold"><summary>その他の疑問点 {run.spec.openQuestions.length} 件</summary><ul className="small">{run.spec.openQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul></details>)}
          {run.spec.outOfScope.length > 0 && (<details className="fold"><summary>シミュレーションで扱わない規定 {run.spec.outOfScope.length} 件</summary><ul className="small">{run.spec.outOfScope.map((q, i) => <li key={i}>{q}</li>)}</ul></details>)}
        </>
      )}
      {drawer && (slot ? createPortal(drawer, slot) : drawer)}
    </div>
  );
}
