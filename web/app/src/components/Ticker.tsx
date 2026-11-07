// ヘッダの下を流れる帯（株価ボードのティッカーの作法）。区間・案ごとの指標と基準との差を流す。
// 中身は ⑤ 都市で「区内に当てる」を押した結果（store.city）。差の大きい区間から「区間名 危険の目安 0.55→0.77 ▲+0.22」を流す。
// まだ当てていなければ案内だけを出す（仮データは出さない）。store.ticker に入れれば何でも流せる。
// prefers-reduced-motion では流さない（横にスクロールできる帯になる）。上に乗るか、フォーカスすると止まる。
import { useEffect, useState } from "react";
import { METRIC_LOWER_IS_BETTER, pairedDiff, type MetricKey } from "@pls/schema";
import { getCityIndex, riskDelta, RISK_EPS, specKey, type CityIndex, type CityRun } from "../lib/city.ts";
import { changeMark } from "../colors.ts";
import { fmt } from "../lib/format.ts";
import { scenarioSection, useApp, type AppState, type TickerItem } from "../store.ts";
import { METRIC_SHORT } from "./Board.tsx";

const TICK_METRICS: MetricKey[] = ["ped_conflict_near_miss", "ped_conflict_severe", "micro_car_near_miss", "served_demand_ratio"];
const short = (name: string) => name.split(/[（(]/)[0].trim();
const trim = (s: string, n = 14) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function tickerFromResults(st: AppState): TickerItem[] {
  const ref = st.scenarios.find((s) => s.kind === "baseline");
  const refRes = ref ? st.results[ref.id]?.result : undefined;
  const out: TickerItem[] = [];
  for (const sc of st.scenarios) {
    const r = st.results[sc.id]?.result;
    if (!r) continue;
    const sec = scenarioSection(st, sc);
    for (const k of TICK_METRICS) {
      const pd = refRes && sc.id !== ref!.id ? pairedDiff(refRes, r, k) : null;
      const diff = refRes && sc.id !== ref!.id ? (pd ? pd.mean : r.metrics[k].mean - refRes.metrics[k].mean) : null;
      out.push({
        id: `${sc.id}-${k}`, label: `${sec ? short(sec.name) : ""}・${trim(sc.name.replace(/^(現行法|改正案)の解釈: /, ""))} ${METRIC_SHORT[k]}`,
        value: r.metrics[k].mean, digits: Math.abs(r.metrics[k].mean) >= 100 ? 0 : Math.abs(r.metrics[k].mean) >= 10 ? 1 : 2,
        diff, lowerIsBetter: METRIC_LOWER_IS_BETTER[k], significant: pd ? pd.significant : null,
      });
    }
  }
  return out;
}

function Item({ it }: { it: TickerItem }) {
  const m = it.diff != null ? changeMark(it.lowerIsBetter ?? true, it.diff, it.significant !== false) : null;
  return (
    <span className="ticker-item">
      {it.tag && <span className="ticker-tag">{it.tag}</span>}
      <span className="ticker-name">{it.label}</span>
      <span className="ticker-val">{fmt(it.value, it.digits ?? 2)}{it.unit ?? ""}</span>
      {m && it.diff != null && (
        <span className={`ticker-chg chg ${m.cls}`}>{m.arrow}{it.diff > 0 ? "+" : it.diff < 0 ? "−" : "±"}{fmt(Math.abs(it.diff), it.digits ?? 2)}{m.cls === "flat" ? " ゆらぎ" : ""}</span>
      )}
    </span>
  );
}

/** 都市スクリーニングの結果を帯の項目に（危険の目安の差が大きい区間から。区間名は道路区間のデータから） */
export function tickerFromCity(run: CityRun, label: (id: string) => string, n = 18): TickerItem[] {
  const c = run.plan;
  const moved = c.links.filter((l) => Math.abs(riskDelta(l)) > 0.005).sort((a, b) => Math.abs(riskDelta(b)) - Math.abs(riskDelta(a)));
  const head: TickerItem = {
    id: "city-sum", label: `千代田区 ${c.summary.screened.toLocaleString("ja-JP")} 区間に「${trim(run.ruleName, 22)}」を当てた: 変わる区間`, value: c.summary.changedLinks, digits: 0,
    unit: `（${fmt(c.summary.changedLengthKm, 1)}km）`, diff: null, tag: "都市",
  };
  const items: TickerItem[] = moved.slice(0, n).map((l) => ({
    id: `city-${l.linkId}`, label: `${trim(label(l.linkId), 22)} 危険の目安 ${fmt(l.baseRiskIndex, 2)}→`, value: l.riskIndex, digits: 2,
    diff: riskDelta(l), lowerIsBetter: true, significant: Math.abs(riskDelta(l)) > RISK_EPS,
  }));
  return [head, ...items];
}

export function Ticker() {
  const fromStore = useApp((s) => s.ticker);
  const city = useApp((s) => s.city);
  const scenarios = useApp((s) => s.scenarios);
  const set = useApp((s) => s.set);
  const [idx, setIdx] = useState<CityIndex | null>(null);
  useEffect(() => {
    if (!city || idx) return;
    let live = true;
    getCityIndex().then((i) => { if (live) setIdx(i); }).catch(() => {});
    return () => { live = false; };
  }, [city, idx]);
  const rule = city ? scenarios.find((s) => s.id === city.ruleId) : null;
  const stale = !!city && (!rule || specKey(rule.spec) !== city.specKey);
  const items = fromStore ?? (city ? tickerFromCity(city, idx ? idx.label : (id) => id.replace(/^chiyoda-/, "")) : []);
  const dur = Math.max(30, items.length * 7);
  return (
    <div className="ticker no-print" role="region" aria-label="区内の道路ごとの危険の目安の変化（流れる帯）">
      <span className="ticker-label">区内の変化</span>
      {items.length === 0 ? (
        <div className="ticker-viewport ticker-empty">
          <span>区内に当てると、ここに変化が流れます</span>
          <button className="text ticker-go" onClick={() => set({ tab: "city" })}>⑤ 都市へ</button>
        </div>
      ) : (
        <div className="ticker-viewport" tabIndex={0} aria-label="帯の中身。上に乗せるかフォーカスすると止まる">
          <div className="ticker-track" style={{ ["--ticker-dur" as string]: `${dur}s` }}>
            {/* 継ぎ目なく流すため 2 回並べる（2 回目は読み上げない） */}
            <span className="ticker-run">{stale && <span className="ticker-item"><span className="ticker-tag">古い</span><span className="ticker-name">規則が変わった。⑤ 都市で当て直す</span></span>}{items.map((it) => <Item key={it.id} it={it} />)}</span>
            <span className="ticker-run" aria-hidden>{items.map((it) => <Item key={`b-${it.id}`} it={it} />)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
