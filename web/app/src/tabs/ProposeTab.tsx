// 提案タブ: 目標を入れると、LLM が改正条文案（新旧対照表）と道路側の措置を出し、サーバが別の呼び出しで解釈し直して回す。
import { stepNo } from "../steps.ts";
import { useState } from "react";
import { METRIC_KEYS, METRIC_LABELS, SIGN_LABELS, type Goal, type MetricKey, type RoadMeasure } from "@pls/schema";
import { applyRoadMeasures } from "@pls/sim";
import { JobError, runPropose } from "../api.ts";
import { AmendmentTable, EmptyState, JobProgress, StepIntro, type Stage } from "../components/common.tsx";
import { Change, METRIC_SHORT, metricDigits } from "../components/Board.tsx";
import { ProviderNotice } from "../components/ProviderPicker.tsx";
import { valueText } from "../components/RuleMatrix.tsx";
import { applyAmendments } from "../lib/amend.ts";
import { fmt } from "../lib/format.ts";
import { pathLabel, uid } from "../lib/spec.ts";
import { currentSection, scenarioSection, useApp } from "../store.ts";
import type { GoalCheck, PairedDiff, ProposalRound, Scenario } from "../types.ts";

export function measureText(m: RoadMeasure): string {
  switch (m.kind) {
    case "add_bike_lane": return `車道から自転車専用通行帯を ${m.widthM}m 設ける`;
    case "add_sidewalk_bike_part": return `歩道に普通自転車通行指定部分を ${m.widthM}m 設ける`;
    case "add_sign": return `標識「${SIGN_LABELS[m.sign]}」を設ける`;
    case "remove_sign": return `標識「${SIGN_LABELS[m.sign]}」を外す`;
    case "change_speed_limit": return `規制速度を ${m.speedLimitKmh}km/h にする`;
  }
}

/** 同じシードどうしの差。有意でなければ灰色の「ゆらぎの範囲」。シードの対がなければ平均の差（判定なし） */
function DiffView({ k, d, base, value }: { k: MetricKey; d: PairedDiff; base: number; value: number }) {
  if (!d) return <span className="chg flat" title="シードごとの結果がないため、ゆらぎかどうかを判定できない">{value - base > 0 ? "▲" : "▼"} 判定なし</span>;
  return <Change k={k} diff={d.mean} base={base} significant={d.significant} />;
}

export function GoalCheckTable({ g, title }: { g: GoalCheck; title: string }) {
  const weak = g.reached && !g.targetSignificant;
  const k = g.target.metric;
  return (
    <section className={`board goal ${g.reached ? (weak ? "weak" : "reached") : "missed"}`} aria-label={title}>
      <div className="board-head">
        <span className={`goal-badge ${g.reached ? (weak ? "weak" : "ok") : "ng"}`}>{g.reached ? (weak ? "△ 届いたが ゆらぎの範囲" : "✓ 目標に届いた") : "✕ 目標に届かない"}</span>
        <span className="board-sub">{title}</span>
      </div>
      <div className="goal-main">
        <div className="tile-name">目標: {METRIC_SHORT[k]}</div>
        <div className="goal-row">
          <span className="tile-val num">{fmt(g.target.value, metricDigits(k, g.target.value))}</span>
          <span className="board-sub num">基準 {fmt(g.target.base, metricDigits(k, g.target.base))}・比 {fmt(g.target.ratio, 2)} 倍</span>
        </div>
        <DiffView k={k} d={g.target.diff} base={g.target.base} value={g.target.value} />
      </div>
      {g.guards.length > 0 && (
        <table className="btable goal-guards">
          <thead><tr><th scope="col">悪化させない指標</th><th scope="col">案（基準）</th><th scope="col">差</th></tr></thead>
          <tbody>
            {g.guards.map((x) => (
              <tr key={x.metric}>
                <th scope="row"><div className="bt-name">{METRIC_SHORT[x.metric]}</div><div className={`bt-sub ${x.ok ? "" : "guard-ng"}`}>比 {fmt(x.ratio, 2)} 倍 {x.ok ? "・許容内" : "・許容を超えた ✕"}</div></th>
                <td><div className="bt-val num">{fmt(x.value, metricDigits(x.metric, x.value))}</div><div className="bt-sub num">（{fmt(x.base, metricDigits(x.metric, x.base))}）</div></td>
                <td><DiffView k={x.metric} d={x.diff} base={x.base} value={x.value} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const STAGES: Stage[] = [
  { label: "基準のシミュレーション", match: /基準のシミュレーション/ },
  { label: "LLM が改正案を起草", match: /起草中/ },
  { label: "改正後の条文だけを別の呼び出しで解釈し直す", match: /解釈し直し中/ },
  { label: "案をシミュレーションして目標を確かめる", match: /をシミュレーション中/ },
];

export function ProposeTab() {
  const scenarios = useApp((s) => s.scenarios);
  const provider = useApp((s) => s.provider);
  const result = useApp((s) => s.proposeResult);
  const savedGoal = useApp((s) => s.proposeGoal);
  const baseId = useApp((s) => s.proposeBaseScenarioId);
  const set = useApp((s) => s.set);
  const addScenario = useApp((s) => s.addScenario);

  const [goal, setGoal] = useState<Goal>(savedGoal ?? {
    metric: "ped_conflict_near_miss", targetRatio: 0.5,
    guards: [{ metric: "served_demand_ratio", maxRatio: 1.0 }, { metric: "micro_car_close_pass_same", maxRatio: 1.1 }],
    text: "歩行者と車両系（自転車・キックボード・ロボット）のヒヤリハットを半分にしたい。通れる需要は減らさない。",
  });
  const [maxRounds, setMaxRounds] = useState(3);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<number, boolean>>({});

  const base = scenarios.find((s) => s.id === baseId) ?? scenarios.find((s) => s.kind === "baseline") ?? scenarios[0];
  // guards の比は「大きいほど悪い」で判定される（server の checkGoal）。大きいほど良い指標は 1 以下ではなく下限として読めない点に注意
  const start = async () => {
    if (!base) return;
    const section = scenarioSection(useApp.getState(), base);
    if (!section) { setErr("区間を選んでいない"); return; }
    setRunning(true); setErr(null); setLines([]); setAdded({});
    try {
      const r = await runPropose({ articles: base.articles, baseSpec: base.spec, section, goal, provider, maxRounds }, setLines);
      const st = useApp.getState();
      const used = r.rounds.filter((x) => x.proposal).map((x) => ({ provider, model: st.providers.find((p) => p.id === provider)?.model ?? "", at: new Date().toISOString(), what: `提案 第 ${x.round} 案` }));
      set({ proposeResult: r, proposeGoal: goal, proposeBaseScenarioId: base.id, llmUsed: [...st.llmUsed, ...used] });
    } catch (e) {
      const je = e as JobError;
      setErr(`${je.unavailable ? "LLM が今は使えない" : "提案に失敗した"}: ${je.message}${je.retryAfterMs ? `（再開予定 ${new Date(Date.now() + je.retryAfterMs).toLocaleString("ja-JP")}）` : ""}`);
    }
    setRunning(false);
  };

  const addToCompare = (r: ProposalRound) => {
    if (!r.proposal || !base) return;
    const sec = scenarioSection(useApp.getState(), base) ?? currentSection(useApp.getState());
    const measured = sec && r.proposal.roadMeasures.length ? applyRoadMeasures(sec, r.proposal.roadMeasures) : null;
    const sc: Scenario = {
      id: uid(), name: `提案 第 ${r.round} 案: ${r.proposal.title}`, kind: "proposal", spec: r.proposal.derivedSpec,
      articles: applyAmendments(base.articles, r.proposal.amendments),
      sectionOverride: measured?.section,
      note: [r.proposal.roadMeasures.length ? `道路側の措置: ${r.proposal.roadMeasures.map(measureText).join("、")}` : "", ...(measured?.warnings ?? [])].filter(Boolean).join("／") || undefined,
      createdAt: new Date().toISOString(),
    };
    addScenario(sc);
    setAdded({ ...added, [r.round]: true });
  };

  const guard = (i: number, f: (g: Goal["guards"][number]) => Goal["guards"][number]) => setGoal({ ...goal, guards: goal.guards.map((g, j) => (j === i ? f(g) : g)) });

  const round = lines.map((l) => l.match(/第 (\d+) 案/)?.[1]).filter(Boolean).pop();

  return (
    <div className="tab-body">
      <StepIntro n={stepNo("propose")} title="目標から改正条文案を提案させる"
        actions={<button className="primary" disabled={running || !base || !base.articles.length || !goal.text.trim()} onClick={start}>{running ? "提案中…" : "改正案を提案させる"}</button>}>
        目標（どの指標をどれだけ減らすか）を決めると、LLM が改正条文案（新旧対照表）と道路側の措置を出す。サーバは改正後の条文だけを別の呼び出しで読み直して回し、目標に届いたかを別のシードで確かめる。
      </StepIntro>
      <ProviderNotice />

      <form className="goal-form" onSubmit={(e) => { e.preventDefault(); start(); }}>
        <div className="gf-row">
          <label className="gf-label" htmlFor="pp-base">基にするシナリオ</label>
          <select id="pp-base" value={base?.id ?? ""} onChange={(e) => set({ proposeBaseScenarioId: e.target.value })}>
            {scenarios.map((s) => <option key={s.id} value={s.id}>{s.name}（条文 {s.articles.length}）</option>)}
          </select>
        </div>
        <div className="gf-row">
          <label className="gf-label" htmlFor="pp-text">目標（文章）</label>
          <textarea id="pp-text" rows={3} value={goal.text} onChange={(e) => setGoal({ ...goal, text: e.target.value })} />
        </div>
        <div className="gf-row">
          <span className="gf-label">減らしたい指標</span>
          <div className="gf-inline">
            <select aria-label="目標の指標" value={goal.metric} onChange={(e) => setGoal({ ...goal, metric: e.target.value as MetricKey })}>{METRIC_KEYS.map((k) => <option key={k} value={k}>{METRIC_LABELS[k]}</option>)}</select>
            <span className="gf-op">を基準の</span>
            <input aria-label="目標の倍率" type="number" className="w6 tnum" step={0.05} min={0.05} value={goal.targetRatio} onChange={(e) => setGoal({ ...goal, targetRatio: Number(e.target.value) })} />
            <span className="gf-op">倍以下に</span>
          </div>
        </div>
        <div className="gf-row">
          <span className="gf-label">悪化させない指標</span>
          <div>
            {goal.guards.map((g, i) => (
              <div key={i} className="gf-inline">
                <select aria-label={`悪化させない指標 ${i + 1}`} value={g.metric} onChange={(e) => guard(i, (x) => ({ ...x, metric: e.target.value as MetricKey }))}>{METRIC_KEYS.map((k) => <option key={k} value={k}>{METRIC_LABELS[k]}</option>)}</select>
                <input aria-label="許容倍率" type="number" className="w3 tnum" step={0.05} value={g.maxRatio} onChange={(e) => guard(i, (x) => ({ ...x, maxRatio: Number(e.target.value) }))} />
                <span className="gf-op">倍まで</span>
                <button type="button" className="ghost xs" onClick={() => setGoal({ ...goal, guards: goal.guards.filter((_, j) => j !== i) })}>外す</button>
              </div>
            ))}
            <button type="button" className="ghost xs" onClick={() => setGoal({ ...goal, guards: [...goal.guards, { metric: "ped_speed_ratio", maxRatio: 1.1 }] })}>＋ 指標を足す</button>
            <div className="gf-help">比は「悪くなる向き」にそろえる（小さいほど良い指標は 案÷基準、大きいほど良い指標は 基準÷案）。この倍率以下なら可。1.0 なら「悪化させない」。</div>
          </div>
        </div>
        <div className="gf-row">
          <label className="gf-label" htmlFor="pp-rounds">自動改良</label>
          <select id="pp-rounds" value={maxRounds} onChange={(e) => setMaxRounds(Number(e.target.value))}>{[1, 2, 3].map((n) => <option key={n} value={n}>最大 {n} 回</option>)}</select>
        </div>
        <div className="gf-help">1 回あたり、起草・解釈し直し・シミュレーション（候補選びと最終評価）で数分かかる。人の行動の仮定と判定の基準は提案では変えられない。</div>
      </form>

      <JobProgress lines={lines} running={running} stages={STAGES} note={`${round ? `第 ${round} 案・` : ""}1 案あたり数分。`} />
      {err && <div className="callout bad">{err}</div>}

      {!result && !running && <EmptyState title="まだ提案させていない">目標を確かめて「改正案を提案させる」を押す。案ごとに、新旧対照表・道路側の措置・目標の達成を確かめた結果が出る。</EmptyState>}

      {result && result.rounds.map((r) => (
        <article key={r.round} className={`round ${r.final?.reached ? "reached" : ""}`}>
          <header className="round-head">
            <span className="round-n">第 {r.round} 案</span>
            <h3>{r.proposal ? r.proposal.title : "（案なし）"}</h3>
            {r.final && <span className={`pill ${r.final.reached ? (r.final.targetSignificant ? "better" : "same") : "worse"}`}>{r.final.reached ? (r.final.targetSignificant ? "目標に届いた" : "届いたが ゆらぎの範囲") : "目標に届かない"}</span>}
          </header>
          {r.error && <div className="callout warn small">この回は止まった: {r.error}</div>}
          {r.proposal && (
            <>
              <p className="round-why">{r.proposal.rationale}</p>
              {r.proposal.flags.length > 0 && (
                <div className="callout bad"><b>注意</b><ul>{r.proposal.flags.map((f, i) => <li key={i}>{f}</li>)}</ul></div>
              )}

              <h4>新旧対照表 <span className="h-note">条文のたたき台（法制執務の審査を経ていない）</span></h4>
              <AmendmentTable rows={r.proposal.amendments} />
              {r.articleErrors.length > 0 && <div className="callout warn small">条文への当てはめ: {r.articleErrors.join("／")}</div>}

              <div className="measures">
                <div className="measures-head"><span className="measures-tag">条文ではない</span>道路側の措置（道路管理者・公安委員会が行う）</div>
                {r.proposal.roadMeasures.length ? <ul>{r.proposal.roadMeasures.map((m, i) => <li key={i}>{measureText(m)}</li>)}</ul> : <div className="muted small">なし</div>}
                {r.measureErrors.length > 0 && <div className="callout warn small">措置の当てはめ: {r.measureErrors.join("／")}</div>}
              </div>

              <div className={`gap-box ${r.proposal.intentGap.length ? "has" : ""}`}>
                <div className="gap-head">意図と条文の読みのずれ: <b>{r.proposal.intentGap.length} か所</b></div>
                <div className="small muted">提案した側が意図した規則と、改正後の条文だけを別の呼び出しで解釈し直した規則の違い。シミュレーションは後者で回している。</div>
                {r.proposal.intentGap.length ? (
                  <table className="plain small"><thead><tr><th>場所</th><th>意図</th><th>条文から読める</th></tr></thead><tbody>
                    {r.proposal.intentGap.map((g, i) => <tr key={i}><td>{pathLabel(g.path)}</td><td>{valueText(g.path, g.intended)}</td><td className="bad-text">{valueText(g.path, g.derived)}</td></tr>)}
                  </tbody></table>
                ) : <div className="ok-text small">✓ ずれはない（条文が意図どおりに読める）。</div>}
              </div>

              <div className="two-col">
                {r.selection && <GoalCheckTable g={r.selection} title="候補選び（シード 1〜・10 本）" />}
                {r.final && <GoalCheckTable g={r.final} title="最終評価（別のシード 1001〜・20 本）" />}
              </div>
              <div className="cta-row">
                <button className={added[r.round] ? "" : "primary"} onClick={() => addToCompare(r)} disabled={added[r.round]}>{added[r.round] ? "✓ ④ 比較に追加した" : "この案を ④ 比較のシナリオに追加"}</button>
                {added[r.round] && <button className="link" onClick={() => set({ tab: "compare" })}>比較を開く</button>}
              </div>
            </>
          )}
        </article>
      ))}
    </div>
  );
}
