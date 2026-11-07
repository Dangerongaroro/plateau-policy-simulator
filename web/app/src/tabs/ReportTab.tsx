// レポートタブ: 印刷用の 1 ページ。ブラウザの印刷で PDF にできる（@media print で地図・タブを隠す）。
import { stepNo } from "../steps.ts";
import { METRIC_KEYS, METRIC_LABELS, MOBILITIES, MOBILITY_LABELS, ZONE_LABELS, type MetricKey } from "@pls/schema";
import { AmendmentTable, StepIntro } from "../components/common.tsx";
import { CrossSectionSvg } from "../components/CrossSection.tsx";
import { valueText } from "../components/RuleMatrix.tsx";
import { amendmentsBetween } from "../lib/amend.ts";
import { DEFAULT_ZONE_WEIGHTS } from "@pls/sim";
import { fmt, fmtStat, nowJa, zoneWeightsText } from "../lib/format.ts";
import { compareToBaseline, pathLabel, walkParams } from "../lib/spec.ts";
import { ATTRIBUTION_GSI, ATTRIBUTION_GSI_URL, ATTRIBUTION_PLATEAU, ATTRIBUTION_PLATEAU_URL } from "../map/plateau.ts";
import { scenarioSection, sectionKey, useApp, useSection, type AppState } from "../store.ts";
import { SCENARIO_KIND_LABELS } from "../types.ts";
import { judgeResult, rankBy } from "./CompareTab.tsx";
import { CityReport } from "./CityTab.tsx";

export const SCOPE_NOTES = [
  "道路 1 区間（両端がつながった直線の輪）の横断面だけを扱う。交差点・横断歩道・信号・駐停車は扱わない。",
  "件数（ヒヤリハットなど）は較正していない。案どうしを比べる相対値として読む。",
  "条文案は LLM が起草したたたき台で、法制執務の審査を経ていない。",
  "交通量（需要）は全シナリオで固定の仮の値。規則が変わったときの経路・手段の変化は、禁止されたときの需要の移り先の仮定だけで表す。",
  "人の行動（遵守率など）は条文からは決まらない仮定で、全シナリオに共通。感度分析で結論への影響を確かめる。",
  "歩道の幅は PLATEAU の「歩道部」の幅で、植樹帯などを含む（有効幅ではない）。車線数・規制速度・標識はデータにないため推定・仮。",
  "区内への当てはめ（⑤ 都市）は区間ごとの簡易な指標で、交差点・経路の変化・区間どうしの影響を扱わない。歩行者量は建物からの推計で実測ではない。",
];

export function ReportTab() {
  const st = useApp() as AppState;
  const section = useSection();
  const { scenarios, results, defaults, sensitivity, runs, baseline, llmUsed, proposeResult } = st;
  const run = runs.find((r) => r.id === st.activeRunId) ?? runs[runs.length - 1];
  const withRes = scenarios.filter((s) => results[s.id] && results[s.id].sectionKey.startsWith(sectionKey(scenarioSection(st, s))));
  const ref = withRes[0];
  const metric: MetricKey = (sensitivity[0]?.metric as MetricKey) ?? "ped_conflict_near_miss";
  const baseRank = rankBy(withRes.map((s) => s.id), Object.fromEntries(withRes.map((s) => [s.id, results[s.id].result])), metric);
  const nameOf = (id: string) => scenarios.find((s) => s.id === id)?.name ?? id;
  const baseArticles = baseline?.articles ?? [];
  const match = run && baseline?.spec ? compareToBaseline(run.outcome.doc.spec, baseline.spec) : null;

  return (
    <div className="tab-body">
      <div className="no-print">
        <StepIntro n={stepNo("report")} title="レポートにまとめる" actions={<button className="primary" onClick={() => window.print()}>印刷・PDF に保存</button>}>
          ここまでの区間・条文・解釈の根拠・仮定・比較・感度分析・区内への影響・射程を A4 縦にまとめる。ブラウザの印刷で「PDF に保存」を選ぶ（地図と操作は印刷されない）。
        </StepIntro>
      </div>
      <article className="report">
        <header className="report-head">
          <div className="report-kicker">PLATEAU 法令シミュレーター</div>
          <h1>新しいモビリティの条文の比較レポート</h1>
          <div className="report-meta">作成 {nowJa()}・{section ? `${section.name}・` : ""}条文を LLM で数値の規則にし、PLATEAU の実在の道路で回した結果</div>
        </header>

        <section>
          <h2>1. 区間</h2>
          {section ? (<>
            <div><b>{section.name}</b>（{section.lengthM.toFixed(0)}m）</div>
            <CrossSectionSvg section={section} height={150} />
            <div className="small">出どころ: {section.source}</div>
          </>) : <div className="muted">区間を選んでいない。</div>}
        </section>

        <section>
          <h2>2. 条文</h2>
          <div className="small">現行法の条文の束: {baseArticles.length} 条（{[...new Set(baseArticles.map((a) => a.lawTitle))].join("・")}）。</div>
          {scenarios.filter((s) => s.kind === "amendment" || s.kind === "proposal").map((s) => (
            <div key={s.id} className="keep">
              <h3>{s.name}</h3>
              <AmendmentTable rows={amendmentsBetween(baseArticles, s.articles)} showReason={false} />
              {s.note && <div className="small">{s.note}</div>}
            </div>
          ))}
          {proposeResult && <div className="small muted">提案の理由は提案タブを参照（第 {proposeResult.rounds.length} 案まで）。</div>}
        </section>

        <section>
          <h2>3. 解釈の根拠</h2>
          {run ? (<>
            <div className="small">{run.setName} を {run.outcome.doc.meta.provider}（{run.outcome.doc.meta.model}）で解釈。引用 {run.outcome.stats.quotesFound ?? "?"} / {run.outcome.stats.quotes ?? "?"} 件が条文に実在。検査の問題 {run.outcome.issues.length} 件。{run.editedPaths.length ? `人が ${run.editedPaths.length} か所を修正。` : ""}</div>
            {match && <div className="small">現行法の正解（基準線）との一致率 {(match.ratio * 100).toFixed(1)}%（{match.matched}/{match.total}）。</div>}
            <table className="plain small">
              <thead><tr><th>項目</th><th>値</th><th>出どころ</th><th>根拠の引用</th></tr></thead>
              <tbody>
                {[...walkParams(run.spec)].filter(({ path, p }) => p.source === "law" || p.source === "interpretation" || run.editedPaths.includes(path)).slice(0, 60).map(({ path, p }) => (
                  <tr key={path}><td>{pathLabel(path)}</td><td>{valueText(path, p.value)}{run.editedPaths.includes(path) ? "（人が修正）" : ""}</td><td><span className={`badge src-${p.source}`}>{({ law: "条文", interpretation: "解釈", baseline: "基準線", unspecified: "定めなし" } as const)[p.source]}</span></td>
                    <td>{p.evidence.map((e, i) => <div key={i}>{e.articlePath}「{e.quote}」</div>)}</td></tr>
                ))}
              </tbody>
            </table>
            {run.spec.interpretationChoices.length > 0 && <div className="small"><b>解釈の分かれ目:</b> {run.spec.interpretationChoices.map((c) => `${c.question} → ${c.chosen}`).join("／")}</div>}
          </>) : <div className="muted small">LLM の解釈はまだない（基準線は人が確認した値）。</div>}
        </section>

        <section className="keep assumption-sec">
          <h2>4. 仮定（条文からは決まらない値・較正していない）</h2>
          {defaults && (
            <table className="plain small assumption-table">
              <thead><tr><th>主体</th><th>交通量 [/時]</th><th>遵守率</th><th>通ってよい区画の選び方（重み）</th><th>違反するときの区画</th><th>速度超過の割合</th></tr></thead>
              <tbody>{MOBILITIES.map((m) => { const b = defaults.behavior.perMobility[m]; return (
                <tr key={m}><td>{MOBILITY_LABELS[m]}</td><td>{defaults.demand.flows[m]?.flowPerHour ?? "—"}</td><td>{fmt(b?.complianceRate)}</td><td>{zoneWeightsText(b?.zoneWeights ?? DEFAULT_ZONE_WEIGHTS[m])}</td><td>{b ? ZONE_LABELS[b.violationZone] : "—"}</td><td>{fmt(b?.speedingRate)}</td></tr>); })}</tbody>
            </table>
          )}
          {defaults && <div className="small">シミュレーション: 時間刻み {defaults.simConfig.dt} 秒・ウォームアップ {defaults.simConfig.warmUpS} 秒・集計 {defaults.simConfig.durationS} 秒・シード {defaults.simConfig.seeds} 本（比較タブで「速く回す」を選んだときはシード 4・集計 300 秒）。{defaults.behavior.note}</div>}
        </section>

        <section className="keep">
          <h2>5. 指標の比較（平均 ± 95% 区間、1 時間・100m あたり）</h2>
          {withRes.length ? (
            <table className="metrics small">
              <thead><tr><th>指標</th>{withRes.map((s) => <th key={s.id}>{s.name}<div className="muted">{SCENARIO_KIND_LABELS[s.kind]}</div></th>)}</tr></thead>
              <tbody>{METRIC_KEYS.map((k) => (
                <tr key={k}><th>{METRIC_LABELS[k]}</th>{withRes.map((s) => {
                  const v = results[s.id].result.metrics[k];
                  return <td key={s.id} className={`num ${ref && s.id !== ref.id ? judgeResult(k, results[ref.id].result, results[s.id].result).j : ""}`}>{fmtStat(v, 3)}{ref && s.id !== ref.id && judgeResult(k, results[ref.id].result, results[s.id].result).j === "same" ? <div className="muted">ゆらぎの範囲</div> : null}</td>;
                })}</tr>
              ))}</tbody>
            </table>
          ) : <div className="muted small">まだ回していない（比較タブで回す）。</div>}
          {withRes.some((s) => results[s.id].result.warnings?.length) && (
            <div className="small"><b>注意:</b> {withRes.flatMap((s) => results[s.id].result.warnings ?? []).filter((w, i, a) => a.indexOf(w) === i).join("／")}</div>
          )}
          {ref && <div className="small muted">色は「{ref.name}」との比較（改善＝青緑・悪化＝赤橙）。差は同じシードどうしで取り、その 95% 区間が 0 をまたぐもの（乱数のゆらぎの範囲）は色をつけない。</div>}
        </section>

        <section className="keep">
          <h2>6. 感度分析</h2>
          {sensitivity.length && baseRank.length ? (<>
            <div className="small">遵守率を一律 ±{Math.abs(sensitivity[0].delta)} 変えて、{METRIC_LABELS[metric]} の順位を比べた。</div>
            <table className="plain small"><thead><tr><th>順位</th><th>遵守率 −</th><th>既定</th><th>遵守率 ＋</th></tr></thead><tbody>
              {baseRank.map((id, i) => <tr key={id}><td>{i + 1}</td>
                <td>{nameOf(rankBy(baseRank, sensitivity.find((e) => e.delta < 0)?.results ?? {}, metric)[i] ?? "")}</td><td>{nameOf(id)}</td>
                <td>{nameOf(rankBy(baseRank, sensitivity.find((e) => e.delta > 0)?.results ?? {}, metric)[i] ?? "")}</td></tr>)}
            </tbody></table>
          </>) : <div className="muted small">まだ回していない（比較タブで回す）。仮定を振った感度分析は、結論が仮定だけで決まっていないかを確かめるために必ず付ける。</div>}
        </section>

        <section>
          <h2>7. 区内への影響（千代田区の全道路への当てはめ）</h2>
          <CityReport />
          <div className="small muted">危険の目安はスクリーニング用の相対指標（シミュレーションではない）。影響の大きい区間は、その区間の幅と沿道の建物から推計した交通量でシミュレーションして確かめた。</div>
        </section>

        <section className="keep">
          <h2>8. 射程（このシミュレーションで言えないこと）</h2>
          <ul className="small">{SCOPE_NOTES.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </section>

        <section className="keep">
          <h2>9. 使った LLM とモデル</h2>
          {llmUsed.length ? <ul className="small">{llmUsed.map((u, i) => <li key={i}>{u.what}: {u.provider} / {u.model}（{new Date(u.at).toLocaleString("ja-JP")}）</li>)}</ul> : <div className="muted small">LLM は使っていない。</div>}
          <div className="small muted">アプリ内の LLM の既定は DeepSeek（OpenCode の無料モデル）。Opus 5.5（claude CLI）は利用者が選んだときだけ使う。</div>
        </section>

        <section className="keep">
          <h2>10. 出典</h2>
          <ul className="small">
            <li><a href={ATTRIBUTION_PLATEAU_URL}>{ATTRIBUTION_PLATEAU}</a>（{ATTRIBUTION_PLATEAU_URL}）</li>
            <li><a href={ATTRIBUTION_GSI_URL}>{ATTRIBUTION_GSI}</a>（国土地理院、{ATTRIBUTION_GSI_URL}）</li>
            <li>条文: e-Gov 法令検索（法令 API v2、https://laws.e-gov.go.jp/）</li>
          </ul>
        </section>
      </article>
    </div>
  );
}
