// 比較タブ: シナリオを同じ区間・同じ交通量・同じ行動の仮定で回し、指標を並べる。仮定を振った感度分析もする。
import { stepNo } from "../steps.ts";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  METRIC_KEYS, METRIC_LABELS, METRIC_LOWER_IS_BETTER, MOBILITIES, MOBILITY_LABELS, ZONE_LABELS, pairedDiff,
  type BehaviorAssumptions, type MetricKey, type MetricStat, type ScenarioResult, type SimConfig,
} from "@pls/schema";
import { runSimulate } from "../api.ts";
import { DEFAULT_ZONE_WEIGHTS } from "@pls/sim";
import { MOBILITY_COLORS, MOBILITY_SHORT, SERIES_COLORS } from "../colors.ts";
import { Assumption, EmptyState, JobProgress, Section, StepIntro } from "../components/common.tsx";
import { Board, Change, METRIC_SHORT, METRIC_UNIT, SeedSpark, metricDigits, seedValues } from "../components/Board.tsx";
import { fmt, zoneWeightsText } from "../lib/format.ts";
import { scenarioSection, sectionKey, useApp, type AppState } from "../store.ts";
import { SCENARIO_KIND_LABELS, type Scenario } from "../types.ts";

export { SERIES_COLORS };
const HEAD_METRICS: MetricKey[] = ["ped_conflict_near_miss", "ped_conflict_severe", "micro_car_near_miss", "served_demand_ratio"];
export const FAST_CFG: Partial<SimConfig> = { seeds: 4, durationS: 300, warmUpS: 30 };

/** 基準との差が 95% 区間を超えるか。better / worse / same */
export function judge(k: MetricKey, ref: MetricStat, v: MetricStat): "better" | "worse" | "same" {
  const d = v.mean - ref.mean;
  const tol = Math.hypot(ref.ci95 || 0, v.ci95 || 0);
  if (Math.abs(d) <= tol || Math.abs(d) < 1e-9) return "same";
  return (d < 0) === METRIC_LOWER_IS_BETTER[k] ? "better" : "worse";
}

/**
 * 基準との差の判定。両方にシードごとの指標（perSeed）があれば、同じシードどうしの差（pairedDiff）で
 * 「乱数のゆらぎの範囲か」を決める。なければ両者の 95% 区間の幅で代用する（judge）。
 */
export interface Verdict { j: "better" | "worse" | "same"; diff: number; ci: number | null; paired: boolean; n?: number }
export function judgeResult(k: MetricKey, ref: ScenarioResult, r: ScenarioResult): Verdict {
  const pd = pairedDiff(ref, r, k);
  if (pd) {
    const j = !pd.significant || Math.abs(pd.mean) < 1e-12 ? "same" : (pd.mean < 0) === METRIC_LOWER_IS_BETTER[k] ? "better" : "worse";
    return { j, diff: pd.mean, ci: pd.ci95, paired: true, n: pd.n };
  }
  return { j: judge(k, ref.metrics[k], r.metrics[k]), diff: r.metrics[k].mean - ref.metrics[k].mean, ci: null, paired: false };
}

export function shiftBehavior(b: BehaviorAssumptions, delta: number): BehaviorAssumptions {
  const out = structuredClone(b);
  for (const v of Object.values(out.perMobility)) {
    if (v) v.complianceRate = Math.min(1, Math.max(0, v.complianceRate + delta));
  }
  out.note = `感度分析: 遵守率を一律 ${delta > 0 ? "+" : ""}${delta}（0〜1 に収める）。${b.note}`;
  return out;
}

export function rankBy(ids: string[], results: Record<string, ScenarioResult>, k: MetricKey): string[] {
  return [...ids].filter((id) => results[id]).sort((a, b) => (results[a].metrics[k].mean - results[b].metrics[k].mean) * (METRIC_LOWER_IS_BETTER[k] ? 1 : -1));
}

export function CompareTab() {
  const scenarios = useApp((s) => s.scenarios);
  const results = useApp((s) => s.results);
  const defaults = useApp((s) => s.defaults);
  const sensitivity = useApp((s) => s.sensitivity);
  const removeScenario = useApp((s) => s.removeScenario);
  const set = useApp((s) => s.set);
  const st = useApp() as AppState;

  const [selected, setSelected] = useState<string[]>(() => scenarios.map((s) => s.id));
  const [refId, setRefId] = useState<string>(scenarios[0]?.id ?? "");
  const [fast, setFast] = useState(false);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [rankMetric, setRankMetric] = useState<MetricKey>("ped_conflict_near_miss");
  const [delta, setDelta] = useState(0.2);
  const [focusId, setFocusId] = useState<string | null>(null);

  const chosen = scenarios.filter((s) => selected.includes(s.id));
  const keyOf = (sc: Scenario) => sectionKey(scenarioSection(st, sc)) + (fast ? "|fast" : "|full");
  const fresh = (sc: Scenario) => results[sc.id] && results[sc.id].sectionKey === keyOf(sc) ? results[sc.id].result : null;

  const runAll = async () => {
    setRunning(true); setErr(null); setLines([]);
    const out = { ...useApp.getState().results };
    try {
      for (const sc of chosen) {
        const sec = scenarioSection(useApp.getState(), sc);
        if (!sec) throw new Error("区間を選んでいない（地図か道路タブで選ぶ）");
        const r = await runSimulate({ spec: sc.spec, section: sec, seedOffset: 1, simConfig: fast ? FAST_CFG : undefined }, (l) => setLines([`「${sc.name}」`, ...l]));
        out[sc.id] = { result: r, sectionKey: keyOf(sc), at: new Date().toISOString() };
        set({ results: { ...out } });
      }
    } catch (e) { setErr((e as Error).message); }
    setRunning(false);
  };

  const runSensitivity = async () => {
    if (!defaults) return;
    setRunning(true); setErr(null);
    try {
      const entries = [];
      for (const d of [-delta, delta]) {
        const res: Record<string, ScenarioResult> = {};
        for (const sc of chosen) {
          const sec = scenarioSection(useApp.getState(), sc);
          if (!sec) throw new Error("区間を選んでいない");
          res[sc.id] = await runSimulate({ spec: sc.spec, section: sec, seedOffset: 1, simConfig: fast ? FAST_CFG : undefined, behavior: shiftBehavior(defaults.behavior, d) },
            (l) => setLines([`感度分析 遵守率 ${d > 0 ? "+" : ""}${d}: 「${sc.name}」`, ...l]));
        }
        entries.push({ delta: d, results: res, sectionKey: chosen.map(keyOf).join(","), metric: rankMetric });
      }
      set({ sensitivity: entries });
    } catch (e) { setErr((e as Error).message); }
    setRunning(false);
  };

  const ref = scenarios.find((s) => s.id === refId);
  const refRes = ref ? fresh(ref) : null;
  const done = chosen.filter((s) => fresh(s));
  const colorOf = (s: Scenario) => SERIES_COLORS[scenarios.indexOf(s) % SERIES_COLORS.length];
  const letterOf = (s: Scenario) => String.fromCharCode(65 + (scenarios.indexOf(s) % 26));

  const speedData = MOBILITIES.map((m) => {
    const row: Record<string, string | number> = { name: MOBILITY_SHORT[m] };
    for (const s of done) { const v = fresh(s)!.perMobility[m]; if (v) row[s.id] = Number(v.speedKmh.mean.toFixed(2)); }
    return row;
  });
  const pairs = [...new Set(done.flatMap((s) => Object.keys(fresh(s)!.conflictsByPair)))];
  const pairData = pairs.map((p) => {
    const row: Record<string, string | number> = { name: p.split("|").map((m) => MOBILITY_SHORT[m as keyof typeof MOBILITY_SHORT] ?? m).join(" × ") };
    for (const s of done) row[s.id] = Number((fresh(s)!.conflictsByPair[p]?.mean ?? 0).toFixed(3));
    return row;
  });
  const nameOf = (id: string) => scenarios.find((s) => s.id === id)?.name ?? id;
  const others = done.filter((s) => s.id !== refId);
  const focus = others.find((s) => s.id === focusId) ?? others[others.length - 1] ?? null;

  // 感度分析の順位
  const baseRank = rankBy(chosen.map((s) => s.id), Object.fromEntries(done.map((s) => [s.id, fresh(s)!])), rankMetric);
  const sensRanks = sensitivity.map((e) => ({ delta: e.delta, rank: rankBy(chosen.map((s) => s.id), e.results, rankMetric) }));
  const rankChanged = sensRanks.length > 0 && sensRanks.some((r) => r.rank.join() !== baseRank.join());

  // 基準と比べた改善・悪化の数
  const tally = refRes ? done.filter((s) => s.id !== refId).map((s) => {
    const r = fresh(s)!;
    let better = 0, worse = 0;
    for (const k of METRIC_KEYS) { const { j } = judgeResult(k, refRes, r); if (j === "better") better++; else if (j === "worse") worse++; }
    return { s, better, worse };
  }) : [];

  return (
    <div className="tab-body">
      <StepIntro n={stepNo("compare")} title="規則ごとにシミュレーションして比べる"
        actions={<button className="primary" disabled={running || !chosen.length} onClick={runAll}>{running ? "実行中…" : `選んだ ${chosen.length} 件を回す`}</button>}>
        同じ区間・同じ交通量・同じ人の行動の仮定で、規則（シナリオ）だけを変えて回す。指標は平均と 95% 区間。基準に選んだシナリオとの差を色と矢印で示す。
      </StepIntro>

      {scenarios.length === 0 ? (
        <EmptyState title="シナリオがない">③ 解釈で「シナリオとして保存」するか、⑥ 提案で案を追加する。</EmptyState>
      ) : (
        <div className="scen-cards">
          {scenarios.map((s) => {
            const on = selected.includes(s.id);
            const r = fresh(s);
            return (
              <div key={s.id} className={`scen-card ${on ? "on" : ""} ${refId === s.id ? "ref" : ""}`}>
                <label className="scen-main">
                  <input type="checkbox" checked={on} onChange={(e) => setSelected(e.target.checked ? [...selected, s.id] : selected.filter((x) => x !== s.id))} />
                  <span className="scen-letter" style={{ background: colorOf(s) }} aria-hidden>{letterOf(s)}</span>
                  <span className="scen-text">
                    <span className="scen-name">{s.name}</span>
                    <span className="scen-kind">{SCENARIO_KIND_LABELS[s.kind]}{s.sectionOverride ? "・道路側の措置あり" : ""}{r ? "・結果あり" : results[s.id] ? "・結果が古い" : ""}</span>
                    {s.note ? <span className="scen-note">{s.note}</span> : null}
                  </span>
                </label>
                <label className={`scen-ref ${refId === s.id ? "on" : ""}`} title="差を測る基準にする">
                  <input type="radio" name="ref" checked={refId === s.id} onChange={() => setRefId(s.id)} />基準
                </label>
                {s.kind !== "baseline" && <button className="ghost xs" onClick={() => removeScenario(s.id)} aria-label={`${s.name} を削除`}>削除</button>}
              </div>
            );
          })}
        </div>
      )}
      <label className="chk small"><input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} />速く回す（シード 4・集計 300 秒）。外すと既定（シード 10・集計 600 秒）</label>
      <JobProgress lines={lines} running={running} note="1 件数秒〜数十秒。" />
      {err && <div className="callout bad small">{err}</div>}

      {done.length === 0 && scenarios.length > 0 && !running && (
        <EmptyState title="まだ回していない">比べたいシナリオに印をつけ、「回す」を押す。基準（既定は現行法の正解）との差が指標ごとに出る。</EmptyState>
      )}

      {done.length > 0 && (
        <>
          <Board title="指標ボード" sub={<>基準: {ref?.name ?? "（未選択）"}</>}
            aside={others.length > 1 ? (
              <select className="board-select" aria-label="上の大きな数字で見る案" value={focus?.id ?? ""} onChange={(e) => setFocusId(e.target.value)}>
                {others.map((s) => <option key={s.id} value={s.id}>{letterOf(s)}. {s.name}</option>)}
              </select>
            ) : undefined}>
            {focus && refRes && (
              <>
                <div className="tiles-cap"><span className="scen-letter" style={{ background: colorOf(focus) }}>{letterOf(focus)}</span>{focus.name}<span className="board-sub">　と基準の差</span></div>
                <div className="tiles">
                  {HEAD_METRICS.map((k) => {
                    const r = fresh(focus)!, v = judgeResult(k, refRes, r), st = r.metrics[k];
                    const vals = [...seedValues(r, k), ...seedValues(refRes, k)];
                    const lo = Math.min(st.mean - st.ci95, refRes.metrics[k].mean - refRes.metrics[k].ci95, ...vals), hi = Math.max(st.mean + st.ci95, refRes.metrics[k].mean + refRes.metrics[k].ci95, ...vals);
                    return (
                      <div key={k} className="tile">
                        <div className="tile-name">{METRIC_SHORT[k]}</div>
                        <div className="tile-val num">{fmt(st.mean, metricDigits(k, st.mean))}<span className="tile-unit">{METRIC_UNIT[k]}</span></div>
                        <Change k={k} diff={v.diff} base={refRes.metrics[k].mean} significant={v.j !== "same"} />
                        <div className="tile-foot"><span className="board-sub num">基準 {fmt(refRes.metrics[k].mean, metricDigits(k, refRes.metrics[k].mean))}</span>
                          <SeedSpark values={seedValues(r, k)} mean={st.mean} lo={lo} hi={hi} refMean={refRes.metrics[k].mean} width={84} /></div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            <div className="board-scroll">
              <table className="btable">
                <thead>
                  <tr><th scope="col">指標</th>{done.map((s) => <th key={s.id} scope="col" title={s.name}><span className="scen-letter sm" style={{ background: colorOf(s) }}>{letterOf(s)}</span>{s.id === refId ? <span className="board-sub"> 基準</span> : null}</th>)}</tr>
                </thead>
                <tbody>
                  {METRIC_KEYS.map((k) => {
                    let lo = Infinity, hi = -Infinity;
                    for (const s of done) { const st = fresh(s)!.metrics[k]; for (const v of [st.mean - st.ci95, st.mean + st.ci95, ...seedValues(fresh(s)!, k)]) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
                    return (
                      <tr key={k}>
                        <th scope="row"><div className="bt-name">{METRIC_SHORT[k]}</div><div className="bt-sub">{METRIC_LOWER_IS_BETTER[k] ? "小さいほど良い" : "大きいほど良い"}{METRIC_UNIT[k] ? `・${METRIC_UNIT[k]}` : ""}</div></th>
                        {done.map((s) => {
                          const r = fresh(s)!, st = r.metrics[k];
                          const v = refRes && s.id !== refId ? judgeResult(k, refRes, r) : null;
                          return (
                            <td key={s.id}>
                              <div className="bt-val num">{fmt(st.mean, metricDigits(k, st.mean))}<span className="bt-ci num"> ±{fmt(st.ci95, metricDigits(k, st.mean))}</span></div>
                              {v ? <Change k={k} diff={v.diff} base={refRes!.metrics[k].mean} significant={v.j !== "same"} compact /> : <span className="chg flat">{s.id === refId ? "基準" : ""}</span>}
                              <SeedSpark values={seedValues(r, k)} mean={st.mean} lo={lo} hi={hi} refMean={refRes?.metrics[k].mean} color={s.id === refId ? "#b9c6d8" : "#97d3ff"} width={72} height={14} />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {tally.length > 0 && (
              <div className="tally">
                {tally.map(({ s, better, worse }) => (
                  <span key={s.id} className="tally-row"><span className="scen-letter sm" style={{ background: colorOf(s) }}>{letterOf(s)}</span>
                    <span className="chg good"><span aria-hidden>●</span> 改善 <b className="num">{better}</b></span>
                    <span className="chg bad"><span aria-hidden>●</span> 悪化 <b className="num">{worse}</b></span>
                    <span className="chg flat">ゆらぎ・差なし <b className="num">{METRIC_KEYS.length - better - worse}</b></span></span>
                ))}
              </div>
            )}
            <div className="board-note">
              矢印は値の増減、色は良し悪し（<span className="chg bad">悪化＝赤</span>・<span className="chg good">改善＝青</span>）。差は同じシードどうしで取り、その 95% 区間が 0 をまたぐものは<span className="chg flat">灰色（乱数のゆらぎの範囲）</span>。
              小さな図は シードごとの値（点）・平均（白線）・基準（破線）。件数は較正していない相対値。
            </div>
          </Board>

          <Section title="主体別の平均速度 [km/h]">
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={speedData} margin={{ left: -12, right: 8, top: 8, bottom: 34 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" interval={0} angle={-25} textAnchor="end" fontSize={12} />
                <YAxis fontSize={12} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} verticalAlign="top" />
                {done.map((s) => <Bar key={s.id} dataKey={s.id} name={s.name} fill={colorOf(s)} />)}
              </BarChart>
            </ResponsiveContainer>
          </Section>

          <Section title="組み合わせ別のヒヤリハット [件/時・100m]">
            {pairData.length === 0 ? <div className="muted small">ヒヤリハットはなかった。</div> : (
              <ResponsiveContainer width="100%" height={Math.max(200, pairData.length * 36 + 40)}>
                <BarChart data={pairData} layout="vertical" margin={{ left: 0, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" fontSize={12} />
                  <YAxis type="category" dataKey="name" width={150} fontSize={12} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 12 }} verticalAlign="top" />
                  {done.map((s) => <Bar key={s.id} dataKey={s.id} name={s.name} fill={colorOf(s)} />)}
                </BarChart>
              </ResponsiveContainer>
            )}
          </Section>

          {done.some((s) => fresh(s)!.warnings?.length) && (
            <details className="fold">
              <summary>シミュレーションからの注意 {done.reduce((a, s) => a + (fresh(s)!.warnings?.length ?? 0), 0)} 件</summary>
              {done.map((s) => fresh(s)!.warnings?.length ? <div key={s.id} className="small warn-list"><b>{letterOf(s)}. {s.name}</b><ul>{fresh(s)!.warnings.map((r, i) => <li key={i}>{r}</li>)}</ul></div> : null)}
            </details>
          )}
          {done.some((s) => fresh(s)!.ignoredRules.length) && (
            <details className="fold"><summary>シミュレーションに効かなかった規定</summary>
              {done.map((s) => fresh(s)!.ignoredRules.length ? <div key={s.id} className="small"><b>{s.name}</b><ul>{fresh(s)!.ignoredRules.map((r, i) => <li key={i}>{r}</li>)}</ul></div> : null)}
            </details>
          )}
        </>
      )}

      {defaults && (
        <Assumption title="人の行動・交通量（全シナリオ共通）">
          <table className="plain small assume-table">
            <thead><tr><th>主体</th><th className="num">遵守率</th><th>通ってよい区画の選び方（重み）</th></tr></thead>
            <tbody>
              {MOBILITIES.map((m) => {
                const b = defaults.behavior.perMobility[m];
                const w = b?.zoneWeights ?? DEFAULT_ZONE_WEIGHTS[m];
                return (
                  <tr key={m}>
                    <td><span className="dot" style={{ background: MOBILITY_COLORS[m] }} aria-hidden /> {MOBILITY_SHORT[m]}</td>
                    <td className="num tnum">{fmt(b?.complianceRate, 2)}</td>
                    <td className="tnum">{zoneWeightsText(w)}{!b?.zoneWeights && <span className="muted">（既定）</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="small assume-note">重みは、規則に従う人が通ってよい区画が複数あるときにどれを選ぶかの割合の目安（仮定）。たとえば歩道通行を認める改正では、ここで歩道を選ぶ人の分だけ歩道に車両が増える。</div>
          <details>
            <summary className="small">違反するときの区画・速度超過・交通量・需要の移り先</summary>
            <table className="plain small">
              <thead><tr><th>主体</th><th>違反時の区画</th><th className="num">速度超過</th><th className="num">交通量 [/時]</th></tr></thead>
              <tbody>
                {MOBILITIES.map((m) => {
                  const b = defaults.behavior.perMobility[m];
                  return <tr key={m}><td>{MOBILITY_SHORT[m]}</td><td>{b ? ZONE_LABELS[b.violationZone] : "—"}</td><td className="num tnum">{fmt(b?.speedingRate, 2)}</td><td className="num tnum">{defaults.demand.flows[m]?.flowPerHour ?? "—"}</td></tr>;
                })}
              </tbody>
            </table>
            <div className="small">キックボードの歩道モードの割合 {defaults.behavior.escooterSidewalkModeShare}。{defaults.behavior.note}</div>
            <div className="small">禁止されたときの需要の移り先: {Object.entries(defaults.behavior.demandShiftOnProhibition).map(([m, t]) => `${MOBILITY_LABELS[m as keyof typeof MOBILITY_LABELS]} → ${Object.entries(t).map(([k, v]) => `${MOBILITY_LABELS[k as keyof typeof MOBILITY_LABELS]} ${v}`).join("・") || "なし"}`).join("／")}</div>
          </details>

          <div className="sens">
            <div className="sens-title">感度分析: 仮定を振ると順位は入れ替わるか</div>
            <div className="row gap wrap">
              <label className="small">順位の指標 <select value={rankMetric} onChange={(e) => setRankMetric(e.target.value as MetricKey)}>{METRIC_KEYS.map((k) => <option key={k} value={k}>{METRIC_LABELS[k]}</option>)}</select></label>
              <label className="small">遵守率を一律 ± <input type="number" className="w3" step={0.05} min={0.05} max={0.5} value={delta} onChange={(e) => setDelta(Number(e.target.value))} /></label>
              <button disabled={running || chosen.length < 2 || !defaults} onClick={runSensitivity}>感度分析を回す（{chosen.length * 2} 回）</button>
            </div>
            {sensRanks.length > 0 && baseRank.length > 0 ? (
              <>
                <div className={`verdict ${rankChanged ? "changed" : "stable"}`}>
                  {rankChanged ? "順位が入れ替わる ― 結論は行動の仮定に左右されている" : "順位は入れ替わらない ― この指標・この幅では、結論は仮定に頑健"}
                </div>
                <table className="plain small rank">
                  <thead><tr><th>順位</th><th>遵守率 −{delta}</th><th>既定の仮定</th><th>遵守率 +{delta}</th></tr></thead>
                  <tbody>
                    {baseRank.map((id, i) => {
                      const lo = sensRanks.find((r) => r.delta < 0)?.rank[i] ?? "", hi = sensRanks.find((r) => r.delta > 0)?.rank[i] ?? "";
                      return (
                        <tr key={i}>
                          <td className="tnum">{i + 1}</td>
                          <td className={lo !== id ? "moved" : ""}>{nameOf(lo)}</td>
                          <td><b>{nameOf(id)}</b></td>
                          <td className={hi !== id ? "moved" : ""}>{nameOf(hi)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            ) : <div className="small">2 件以上を回してから押す。遵守率を一律に上げ下げして、選んだ指標での案の順位が変わるかを見る。</div>}
          </div>
        </Assumption>
      )}
    </div>
  );
}

