// ⑤ 都市タブ: 選んだ規則を千代田区の全道路（PLATEAU の道路モデルから 5,568 区間）に当て、
// どの通りがどう影響を受けるかを、集計・一覧・地図の色分けで示す。危険の目安はスクリーニング用の相対指標で、
// 影響の大きい区間は「この区間をシミュレーションで確かめる」で、基準と案を同じシードで回して確かめる。
import { useEffect, useMemo, useRef, useState } from "react";
import { METRIC_KEYS, METRIC_LOWER_IS_BETTER, MOBILITY_LABELS, SIGN_LABELS, type MetricKey } from "@pls/schema";
import { runCitySimulate } from "../api.ts";
import { Assumption, EmptyState, JobProgress, Section, StepIntro } from "../components/common.tsx";
import { Board, Change, METRIC_SHORT, METRIC_UNIT, SeedSpark, metricDigits, seedValues } from "../components/Board.tsx";
import { CrossSectionSvg } from "../components/CrossSection.tsx";
import {
  accessChanges, accessDetail, cityRule, defaultSide, sidePedestrians, linkSideSection, riskDelta, RISK_EPS, sampleAmendment, screenCity, sidewalkKm,
  SIDEWALK_MOBS, sourceKind, specKey, useCityData, type CityIndex, type CityLink, type CitySummary,
} from "../lib/city.ts";
import { fmt } from "../lib/format.ts";
import { stepNo } from "../steps.ts";
import { useApp, type CitySim } from "../store.ts";
import type { CityScreenLink } from "../api.ts";
import { FAST_CFG, judgeResult } from "./CompareTab.tsx";

const HEAD: MetricKey[] = ["ped_conflict_near_miss", "ped_conflict_severe", "micro_car_near_miss", "ped_los"];
type RankMode = "up" | "down" | "access";

/** 区間に当てた仮定（/api/city/summary から）。画面とレポートで同じ文を使う */
export function cityAssumptionLines(s: CitySummary | null): string[] {
  const a = s?.assumptions;
  const n = (v: number | undefined) => (v == null ? "—" : v.toLocaleString("ja-JP"));
  return [
    `歩行者の量は実測ではない。PLATEAU の建物 ${n(s?.buildings)} 棟の用途・延床面積から推計し、${n(s?.buildingsAssigned)} 棟を近くの区間の左右の歩道に割り当てた。`,
    s?.calibration?.calibrated
      ? `実測の交通量 ${s.calibration.points.length} 点で較正した（係数 ${fmt(s.calibration.pedScale, 2)}）。`
      : "較正していない（実測の交通量の点が 0 件。係数 1 のまま）。危険の目安・人数は区間どうしを比べる相対値として読む。",
    a ? `自転車・キックボードの量は歩行者量の比（自転車 ${fmt(a.microPerPed.bicycle, 3)}・キックボード ${fmt(a.microPerPed.escooter, 3)}、丸の内の想定値から）。配送ロボットは配送の ${Math.round(a.robotShareOfDeliveries * 100)}%・ピーク 1 時間に ${Math.round(a.deliveryPeakHourShare * 100)}%。` : "",
    `規制速度・一方通行・標識は OSM などから ${n(s?.attrsMatched)} / ${n(s?.links)} 区間に照合できた分だけ。わからない区間は規制速度 ${a?.fallbackSpeedLimitKmh ?? 40}km/h（仮）・対面通行・標識なしとみなす。`,
    "番町・麹町・富士見・九段など西側の、歩道と車道を分けられない（PLATEAU の道路が LOD1 だけの）道路 約 2,900 区間・約 105km は幅が不明のため収録していない。",
    `歩道のない区間（有効幅 0.5m 以下）と高架（${n(s?.elevated)} 区間）は当てはめの対象外。植樹帯の区分がデータにないため、ほとんどの区間で有効幅＝歩道の幅。`,
    "危険の目安は「歩行者の密度 × 歩道を通る車両系の量 × 速度」を 0〜1 に写したスクリーニング用の相対指標で、シミュレーションではない。",
  ].filter(Boolean);
}

function sortLinks(links: CityScreenLink[], mode: RankMode, idx: CityIndex | null): CityScreenLink[] {
  if (mode === "up") return links.filter((l) => riskDelta(l) > 1e-6).sort((a, b) => riskDelta(b) - riskDelta(a));
  if (mode === "down") return links.filter((l) => riskDelta(l) < -1e-6).sort((a, b) => riskDelta(a) - riskDelta(b));
  const len = (l: CityScreenLink) => idx?.byId.get(l.linkId)?.lengthM ?? 0;
  return links.filter((l) => accessChanges(l).length > 0).sort((a, b) => len(b) - len(a));
}

/** 差の表示（危険の目安。上がる＝赤▲・下がる＝青▼・±0.02 以内は灰） */
function RiskChg({ d }: { d: number }) {
  const cls = d > RISK_EPS ? "bad" : d < -RISK_EPS ? "good" : "flat";
  return <span className={`chg ${cls}`}><span aria-hidden>{d > 0 ? "▲" : d < 0 ? "▼" : "＝"}</span><span className="num">{d > 0 ? "+" : d < 0 ? "−" : "±"}{fmt(Math.abs(d), 2)}</span></span>;
}

/** 良し悪しを判定しない差（延長など）。矢印は増減、色は白 */
function NeutralChg({ d, digits = 1, unit = "" }: { d: number | null; digits?: number; unit?: string }) {
  if (d == null) return <span className="chg neutral">—</span>;
  return <span className="chg neutral"><span aria-hidden>{d > 0 ? "▲" : d < 0 ? "▼" : "＝"}</span><span className="num">{d > 0 ? "+" : d < 0 ? "−" : "±"}{fmt(Math.abs(d), digits)}{unit}</span></span>;
}

/** 道路全体の横断面（左の歩道・車道・右の歩道）。幅は PLATEAU の面から測った値 */
function RoadXsec({ link, side }: { link: CityLink; side: "left" | "right" | null }) {
  const L = link.sides.find((s) => s.side === "left"), R = link.sides.find((s) => s.side === "right");
  const parts = [
    { k: "left", label: "左の歩道", w: L?.w ?? 0, eff: L?.eff ?? 0, fill: "#E7DCC5" },
    { k: "road", label: "車道", w: link.roadwayWidthM, eff: link.roadwayWidthM, fill: "#9097A0" },
    { k: "right", label: "右の歩道", w: R?.w ?? 0, eff: R?.eff ?? 0, fill: "#E7DCC5" },
  ];
  const total = parts.reduce((a, p) => a + Math.max(p.w, 0.6), 0);
  const vw = 400, pad = 8, sc = (vw - pad * 2) / total;
  let x = pad;
  return (
    <svg viewBox={`0 0 ${vw} 92`} className="xsec" role="img" aria-label={`横断面: 左の歩道 ${fmt(L?.eff ?? 0, 2)}m・車道 ${fmt(link.roadwayWidthM, 2)}m・右の歩道 ${fmt(R?.eff ?? 0, 2)}m`}>
      {parts.map((p) => {
        const w = Math.max(p.w, 0.6) * sc;
        const on = side && p.k === side;
        const g = (
          <g key={p.k}>
            <rect x={x} y={14} width={w} height={40} fill={p.w > 0 ? p.fill : "#f2f2f2"} stroke={on ? "#00118f" : "#fff"} strokeWidth={on ? 3 : 1.5} />
            <text x={x + w / 2} y={39} fontSize={13} fontWeight={700} textAnchor="middle" fill={p.k === "road" ? "#fff" : "#222"}>{p.w > 0 ? `${fmt(p.eff, 2)}m` : "なし"}</text>
            <text x={x + w / 2} y={70} fontSize={12} textAnchor="middle" fill="#444">{p.label}</text>
            {on ? <text x={x + w / 2} y={86} fontSize={12} fontWeight={700} textAnchor="middle" fill="#00118f">確かめる側</text>
              : p.k !== "road" && p.w > 0 && Math.abs(p.w - p.eff) > 0.01 && <text x={x + w / 2} y={86} fontSize={12} textAnchor="middle" fill="#666">幅 {fmt(p.w, 2)}m</text>}
          </g>
        );
        x += w;
        return g;
      })}
    </svg>
  );
}

function SrcMark({ s }: { s: string | undefined }) {
  const k = sourceKind(s);
  return <span className={`src-mark ${k.cls}`} title={s ?? "不明"} aria-label={`出どころ: ${k.label}`}>{k.label}</span>;
}

export function CityTab() {
  const scenarios = useApp((s) => s.scenarios);
  const baseline = useApp((s) => s.baseline);
  const defaults = useApp((s) => s.defaults);
  const city = useApp((s) => s.city);
  const citySel = useApp((s) => s.citySel);
  const cityFly = useApp((s) => s.cityFly);
  const citySims = useApp((s) => s.citySims);
  const cityRuleId = useApp((s) => s.cityRuleId);
  const mapScenarioId = useApp((s) => s.mapScenarioId);
  const set = useApp((s) => s.set);
  const addScenario = useApp((s) => s.addScenario);
  const { idx, summary, err: dataErr } = useCityData();

  const rule = cityRule({ scenarios, cityRuleId, mapScenarioId });
  const baseSc = scenarios.find((s) => s.kind === "baseline") ?? null;
  const baseSpec = baseline?.spec ?? baseSc?.spec ?? null;
  const nonBase = scenarios.filter((s) => s.kind !== "baseline");
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<RankMode>("up");
  const [limit, setLimit] = useState(10);
  const [side, setSide] = useState<"left" | "right" | null>(null);
  const [fast, setFast] = useState(false);
  const [simRunning, setSimRunning] = useState(false);
  const [simLines, setSimLines] = useState<string[]>([]);
  const [simErr, setSimErr] = useState<string | null>(null);

  const stale = !!city && !!rule && (city.ruleId !== rule.id || city.specKey !== specKey(rule.spec));
  const apply = async () => {
    if (!rule) return;
    setRunning(true); setErr(null);
    try { await screenCity(rule, baseSpec); } catch (e) { setErr((e as Error).message); }
    setRunning(false);
  };
  const makeSample = () => {
    if (!baseSc) return;
    const s = sampleAmendment(baseSc);
    addScenario(s);
    set({ cityRuleId: s.id });
  };

  const plan = city?.plan ?? null;
  const planBy = useMemo(() => new Map((plan?.links ?? []).map((l) => [l.linkId, l])), [plan]);
  const baseBy = useMemo(() => new Map((city?.base?.links ?? []).map((l) => [l.linkId, l])), [city]);
  const ranked = useMemo(() => (plan ? sortLinks(plan.links, mode, idx) : []), [plan, mode, idx]);
  const counts = useMemo(() => ({
    up: plan ? plan.links.filter((l) => riskDelta(l) > 1e-6).length : 0,
    down: plan ? plan.links.filter((l) => riskDelta(l) < -1e-6).length : 0,
    access: plan ? plan.links.filter((l) => accessChanges(l).length > 0).length : 0,
  }), [plan]);

  // 選んだ区間
  const link = citySel && idx ? idx.byId.get(citySel) ?? null : null;
  const sLink = citySel ? planBy.get(citySel) : undefined;
  const bLink = citySel ? baseBy.get(citySel) : undefined;
  // 左右の歩道の歩行者量（沿道の建物から推計）を読み、多い側を確かめる側にする（同じなら有効幅の狭い側）
  const [sidePed, setSidePed] = useState<Partial<Record<"left" | "right", number>>>({});
  useEffect(() => {
    setSide(link ? defaultSide(link) : null);
    setSidePed({});
    if (!link || !baseSpec) return;
    let live = true;
    const sides = link.sides.filter((s) => s.eff > 0.5);
    Promise.all(sides.map((s) => sidePedestrians(baseSpec, link.id, s.side).then((v) => [s.side, v] as const)))
      .then((r) => {
        if (!live) return;
        const m = Object.fromEntries(r) as Partial<Record<"left" | "right", number>>;
        setSidePed(m);
        const best = [...sides].sort((a, b) => (m[b.side] ?? 0) - (m[a.side] ?? 0) || a.eff - b.eff)[0];
        if (best) setSide(best.side);
      }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);
  // 地図で選んだとき（一覧から選んだときは除く）は詳細までスクロールする
  const lastFly = useRef(cityFly);
  useEffect(() => {
    if (!citySel) return;
    if (lastFly.current !== cityFly) { lastFly.current = cityFly; return; }
    document.getElementById("city-detail")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [citySel, cityFly]);
  const pick = (id: string) => set({ citySel: id, cityFly: useApp.getState().cityFly + 1 });

  const section = link && side ? linkSideSection(link, side, summary?.assumptions?.fallbackSpeedLimitKmh ?? 40) : null;
  const accPlan = section && rule && defaults ? accessDetail(rule.spec, section, defaults.behavior) : null;
  const accBase = section && baseSpec && defaults ? accessDetail(baseSpec, section, defaults.behavior) : null;

  const sim = citySel && side && rule ? citySims.find((x) => x.linkId === citySel && x.side === side && x.ruleId === rule.id && x.specKey === specKey(rule.spec)) ?? null : null;
  const runSim = async () => {
    if (!link || !side || !rule || !baseSpec) return;
    setSimRunning(true); setSimErr(null); setSimLines([]);
    try {
      const cfg = fast ? FAST_CFG : undefined;
      const [b, p] = await Promise.all([
        runCitySimulate({ spec: baseSpec, linkId: link.id, side, seedOffset: 1, simConfig: cfg }, (l) => setSimLines((x) => [`基準: ${l[l.length - 1] ?? ""}`, ...x.filter((y) => !y.startsWith("基準:"))])),
        runCitySimulate({ spec: rule.spec, linkId: link.id, side, seedOffset: 1, simConfig: cfg }, (l) => setSimLines((x) => [...x.filter((y) => !y.startsWith("案:")), `案: ${l[l.length - 1] ?? ""}`])),
      ]);
      const entry: CitySim = {
        linkId: link.id, side, ruleId: rule.id, ruleName: rule.name, specKey: specKey(rule.spec),
        section: p.section, demand: p.demand, base: b.result, plan: p.result, fast, at: new Date().toISOString(),
      };
      const st = useApp.getState();
      // 地図の再生の対象にする（区間の一覧に足し、沿道の建物から推計した交通量で Worker を回す）
      set({
        citySims: [...st.citySims.filter((x) => !(x.linkId === entry.linkId && x.side === entry.side && x.ruleId === entry.ruleId)), entry],
        sections: [...st.sections.filter((x) => x.id !== p.section.id), p.section],
        sectionDemand: { ...st.sectionDemand, [p.section.id]: p.demand },
        sectionId: p.section.id,
        mapScenarioId: rule.id,
      });
    } catch (e) { setSimErr((e as Error).message); }
    setSimRunning(false);
  };

  const km = (key: typeof SIDEWALK_MOBS[number]["key"]) => {
    const p = plan ? sidewalkKm(plan, idx, key) : null;
    const b = city?.base ? sidewalkKm(city.base, idx, key) : null;
    return { p, b, d: p != null && b != null ? p - b : null };
  };
  const label = (id: string) => idx?.label(id) ?? id.replace(/^chiyoda-/, "");

  return (
    <div className="tab-body city-tab">
      <StepIntro n={stepNo("city")} title="区内の全道路に条文を当てる">
        選んだ規則を千代田区の全道路に当てた結果。危険の目安はシミュレーションではなく、影響の大きい通りを探すための相対指標。代表区間はシミュレーションで確かめる。
      </StepIntro>

      <div className="city-apply">
        <label className="city-apply-row">
          <span className="city-apply-lbl">当てる規則</span>
          {nonBase.length ? (
            <select value={rule?.id ?? ""} onChange={(e) => set({ cityRuleId: e.target.value })}>
              {nonBase.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          ) : <span className="muted">（保存済みのシナリオがない）</span>}
        </label>
        <div className="city-apply-row"><span className="city-apply-lbl">基準</span><span>現行法の正解（基準線）との比較</span></div>
        <div className="city-apply-actions">
          <button className="primary" disabled={!rule || running || !baseSpec} onClick={apply}>{running ? "当てはめ中…" : "区内に当てる"}</button>
          {!nonBase.length && baseSc && <button onClick={makeSample} title="LLM を使わずに、基準線の自転車の歩道通行の条件だけを直した見本を作る">見本の改正案を作る（自転車・有効幅 3m 以上）</button>}
          {stale && <span className="badge warnb">規則が変わった。当て直す</span>}
        </div>
        {!nonBase.length && <div className="small muted">③ 解釈で「シナリオとして保存」した規則か、⑥ 提案の案を選ぶ。見本は基準線を人が直したもの（LLM は使っていない）。</div>}
      </div>
      {err && <div className="callout bad small">{err}</div>}
      {dataErr && <div className="callout bad small">区内の道路データを読めなかった: {dataErr}</div>}

      {!plan && !running && (
        <EmptyState title="まだ区内に当てていない">規則を選んで「区内に当てる」を押す（約 1 秒）。地図の全道路が、危険の目安の差で色分けされ、上の帯に変化の大きい通りが流れる。</EmptyState>
      )}

      {plan && (
        <Board title="区内の集計" sub={<>「{city!.ruleName}」 − 基準</>}>
          <div className="tiles">
            <div className="tile">
              <div className="tile-name">対象区間</div>
              <div className="tile-val num">{plan.summary.screened.toLocaleString("ja-JP")}<span className="tile-unit">区間</span></div>
              <div className="board-sub small">区内 {(summary?.links ?? 0).toLocaleString("ja-JP")} 区間のうち、地上で歩道のある区間</div>
            </div>
            <div className="tile">
              <div className="tile-name">規則の当てはめが変わる区間</div>
              <div className="tile-val num">{plan.summary.changedLinks.toLocaleString("ja-JP")}<span className="tile-unit">区間</span></div>
              <div className="board-sub num">延長 {fmt(plan.summary.changedLengthKm, 1)} km</div>
            </div>
            <div className="tile">
              <div className="tile-name">危険の目安が上がる</div>
              <div className="tile-val num">{plan.summary.riskUp.toLocaleString("ja-JP")}<span className="tile-unit">区間</span></div>
              <span className={`chg ${plan.summary.riskUp ? "bad" : "flat"}`}>▲ +0.02 を超える</span>
            </div>
            <div className="tile">
              <div className="tile-name">危険の目安が下がる</div>
              <div className="tile-val num">{plan.summary.riskDown.toLocaleString("ja-JP")}<span className="tile-unit">区間</span></div>
              <span className={`chg ${plan.summary.riskDown ? "good" : "flat"}`}>▼ −0.02 を超える</span>
            </div>
          </div>
          <table className="btable city-km">
            <thead><tr><th scope="col">歩道を通れる延長</th><th scope="col">基準</th><th scope="col">案</th><th scope="col">差</th></tr></thead>
            <tbody>
              {SIDEWALK_MOBS.map((m) => {
                const v = km(m.key);
                return (
                  <tr key={m.key}>
                    <th scope="row">{m.label}</th>
                    <td className="num">{fmt(v.b, 1)}<span className="tile-unit">km</span></td>
                    <td className="num bt-val">{fmt(v.p, 1)}<span className="tile-unit">km</span></td>
                    <td><NeutralChg d={v.d} unit="km" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="board-note">
            危険の目安（0〜1）の差は <span className="chg bad">上がる＝赤 ▲</span>・<span className="chg good">下がる＝青 ▼</span>、±0.02 以内は<span className="chg flat">灰</span>。延長の差は良し悪しを判定しない（白）。
            これはシミュレーションではなく、影響の大きい通りを探すための相対指標。
          </div>
        </Board>
      )}

      <Assumption title="区内への当てはめ（実測・較正なし）">
        <ul className="small city-assume">{cityAssumptionLines(summary).map((t, i) => <li key={i}>{t}</li>)}</ul>
      </Assumption>

      {plan && (
        <Board title="影響の大きい区間" sub="行を押すと地図がその区間に寄る"
          aside={
            <div className="seg dark" role="group" aria-label="並べ方">
              <button className={mode === "up" ? "on" : ""} aria-pressed={mode === "up"} onClick={() => setMode("up")}>上がる {counts.up}</button>
              <button className={mode === "down" ? "on" : ""} aria-pressed={mode === "down"} onClick={() => setMode("down")}>下がる {counts.down}</button>
              <button className={mode === "access" ? "on" : ""} aria-pressed={mode === "access"} onClick={() => setMode("access")}>通行が変わる {counts.access}</button>
            </div>
          }>
          {ranked.length === 0 ? <div className="board-sub">該当する区間はない。</div> : (
            <table className="btable city-rank">
              <thead><tr><th scope="col" className="rk">#</th><th scope="col">区間</th><th scope="col">危険の目安 基準→案</th></tr></thead>
              <tbody>
                {ranked.slice(0, limit).map((l, i) => {
                  const ch = accessChanges(l);
                  return (
                    <tr key={l.linkId} className={l.linkId === citySel ? "sel" : ""} onClick={() => pick(l.linkId)}>
                      <td className="rk num">{i + 1}</td>
                      <th scope="row">
                        <button className="rank-name" onClick={(e) => { e.stopPropagation(); pick(l.linkId); }}>{label(l.linkId)}</button>
                        <div className="bt-sub num">有効幅 {fmt(l.minEffectiveSidewalkM, 2)}m・歩行者 {l.pedPerHour.toLocaleString("ja-JP")} 人/時{idx?.byId.get(l.linkId) ? `・${fmt(idx.byId.get(l.linkId)!.lengthM, 0)}m` : ""}</div>
                        {ch.length > 0 && <div className="bt-sub rank-ch">{ch.join("／")}</div>}
                      </th>
                      <td>
                        <div className="num rank-risk">{fmt(l.baseRiskIndex, 2)}→<b>{fmt(l.riskIndex, 2)}</b></div>
                        <RiskChg d={riskDelta(l)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {ranked.length > limit && <button className="board-more" onClick={() => setLimit((n) => n + 20)}>さらに 20 件（全 {ranked.length} 件）</button>}
          {plan.representatives.length > 0 && (
            <div className="board-note">サーバが選んだ代表区間（危険の目安の差 × 延長 × 歩行者量）: {plan.representatives.map((r, i) => (
              <span key={r.linkId}>{i ? "・" : ""}<button className="link on-board" onClick={() => pick(r.linkId)}>{label(r.linkId)}</button></span>
            ))}</div>
          )}
        </Board>
      )}

      <Section title="選んだ区間" id="city-detail">
        {!link ? (
          <EmptyState title="区間を選んでいない">地図の線をクリックするか、上の一覧の行を押す。</EmptyState>
        ) : (
          <div className="city-detail">
            <div className="city-detail-head">
              <div className="city-detail-name">{label(link.id)}</div>
              <div className="small muted mono">{link.id}・延長 {fmt(link.lengthM, 0)}m{link.elevated ? "・高架（対象外）" : ""}</div>
            </div>
            <RoadXsec link={link} side={side} />
            <table className="tbl small city-src">
              <thead><tr><th>項目</th><th>値</th><th>出どころ</th></tr></thead>
              <tbody>
                <tr><td>歩道の幅（左／右）</td><td className="num">{link.sides.map((s) => `${s.side === "left" ? "左" : "右"} ${fmt(s.w, 2)}m`).join("／") || "なし"}</td><td><SrcMark s={link.source.widths} /></td></tr>
                <tr><td>歩道の有効幅（左／右）</td><td className="num">{link.sides.map((s) => `${s.side === "left" ? "左" : "右"} ${fmt(s.eff, 2)}m`).join("／") || "なし"}</td><td><SrcMark s={link.source.obstruction} /></td></tr>
                <tr><td>車道の幅</td><td className="num">{fmt(link.roadwayWidthM, 2)}m</td><td><SrcMark s={link.source.widths} /></td></tr>
                <tr><td>車線（両方向計）</td><td className="num">{Math.max(1, Math.round(link.roadwayWidthM / 3.25))}</td><td><SrcMark s={link.source.lanesEstimated} /></td></tr>
                <tr><td>規制速度</td><td>{link.speedLimitKmh != null ? `${link.speedLimitKmh}km/h` : `不明（${summary?.assumptions?.fallbackSpeedLimitKmh ?? 40}km/h とみなす）`}</td><td><SrcMark s={link.source.speedLimitKmh} /></td></tr>
                <tr><td>一方通行</td><td>{link.oneWay == null ? "不明（対面通行とみなす）" : link.oneWay ? "一方通行" : "対面通行"}</td><td><SrcMark s={link.source.oneWay} /></td></tr>
                <tr><td>標識・標示</td><td>{link.signs.length ? link.signs.map((s) => SIGN_LABELS[s]).join("、") : "なし（把握できた範囲）"}</td><td><SrcMark s={link.source.signs} /></td></tr>
              </tbody>
            </table>
            <div className="city-ped">
              <div className="kpi">
                <div className="kpi-label">沿道の建物から推計した歩行者量（ピーク 1 時間）</div>
                <div className="kpi-num">{link.pedPerHour.toLocaleString("ja-JP")}<small> 人/時（両側の歩道の計）</small></div>
                <div className="kpi-sub">左 {sidePed.left != null ? Math.round(sidePed.left).toLocaleString("ja-JP") : "—"}・右 {sidePed.right != null ? Math.round(sidePed.right).toLocaleString("ja-JP") : "—"} 人/時。PLATEAU の建物の用途・延床面積から推計（実測ではない・較正していない）</div>
              </div>
              {sLink && (
                <div className="kpi">
                  <div className="kpi-label">危険の目安（歩道の多い側）</div>
                  <div className="kpi-num">{fmt(sLink.baseRiskIndex, 2)}→{fmt(sLink.riskIndex, 2)}</div>
                  <div className="kpi-sub"><RiskChg d={riskDelta(sLink)} /> {accessChanges(sLink).join("／")}</div>
                </div>
              )}
              {!sLink && plan && <div className="callout warn small">この区間は当てはめの対象外（歩道がない・高架）。</div>}
            </div>

            {link.sides.filter((s) => s.eff > 0.5).length > 0 && (
              <div className="city-side">
                <span className="small">見る側</span>
                <div className="seg" role="group" aria-label="見る側">
                  {link.sides.filter((s) => s.eff > 0.5).map((s) => (
                    <button key={s.side} className={side === s.side ? "on" : ""} aria-pressed={side === s.side} onClick={() => setSide(s.side)}>{s.side === "left" ? "左" : "右"}の歩道 {fmt(s.eff, 2)}m・{sidePed[s.side] != null ? `${Math.round(sidePed[s.side]!).toLocaleString("ja-JP")} 人/時` : "…"}</button>
                  ))}
                </div>
              </div>
            )}

            {accPlan && (
              <>
                <h4 className="city-h4">規則の当てはめ（{side === "left" ? "左" : "右"}側・案と基準）</h4>
                <table className="tbl small city-acc">
                  <thead><tr><th>主体</th><th>歩道</th><th>車道</th></tr></thead>
                  <tbody>
                    {accPlan.map((r, i) => {
                      const b = accBase?.[i];
                      return [
                        <tr key={r.mob}>
                          <td><b>{MOBILITY_LABELS[r.mob]}</b></td>
                          {r.zones.map((z, j) => {
                            const was = b?.zones[j].ok;
                            const diff = was != null && was !== z.ok;
                            return (
                              <td key={z.zone} className={`acc ${z.ok ? "ok" : "ng"} ${diff ? "diff" : ""}`}>
                                {z.ok ? "○ 通れる" : "× 通れない"}
                                {diff && <span className="acc-was">基準は{was ? "通れる" : "通れない"}</span>}
                              </td>
                            );
                          })}
                        </tr>,
                        <tr key={`${r.mob}-r`} className="acc-reason">
                          <td colSpan={3}>
                            歩道: {r.zones[0].reason}{r.zones[1].reason !== "通行可と定める" ? `　車道: ${r.zones[1].reason}` : ""}
                            {b && b.zones[0].reason !== r.zones[0].reason && <div className="muted">基準の歩道: {b.zones[0].reason}</div>}
                          </td>
                        </tr>,
                      ];
                    })}
                  </tbody>
                </table>
              </>
            )}

            <div className="city-sim-actions">
              <button className="primary" disabled={!side || !rule || !baseSpec || simRunning} onClick={runSim}>
                {simRunning ? "シミュレーション中…" : "この区間をシミュレーションで確かめる"}
              </button>
              <label className="chk small"><input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} />速く回す（シード 4・集計 300 秒）</label>
            </div>
            <div className="small muted">基準（現行法の正解）と「{rule?.name ?? "案"}」を、{side === "left" ? "左" : "右"}側の歩道の実際の幅と、沿道の建物から推計した交通量で、同じシードで回す（LLM は使わない）。</div>
            <JobProgress lines={simLines} running={simRunning} note="基準と案を並行して回す。" />
            {simErr && <div className="callout bad small">{simErr}</div>}
          </div>
        )}
      </Section>

      {sim && <CitySimBoard sim={sim} label={label(sim.linkId)} />}
    </div>
  );
}

/** 代表区間のシミュレーションの指標ボード（基準と案の同じシードどうしの差） */
export function CitySimBoard({ sim, label }: { sim: CitySim; label: string }) {
  const set = useApp((s) => s.set);
  const mapScenarioId = useApp((s) => s.mapScenarioId);
  const sectionId = useApp((s) => s.sectionId);
  const scenarios = useApp((s) => s.scenarios);
  const baseSc = scenarios.find((s) => s.kind === "baseline");
  const { base, plan } = sim;
  let better = 0, worse = 0;
  for (const k of METRIC_KEYS) { const { j } = judgeResult(k, base, plan); if (j === "better") better++; else if (j === "worse") worse++; }
  const onMap = sectionId === sim.section.id;
  const flows = sim.demand.flows;
  return (
    <>
      {(flows.pedestrian?.flowPerHour ?? 0) < 1 && <div className="callout warn small">この側の歩道には沿道の建物からの歩行者が割り当たっていない（0 人/時）。反対側で確かめる。</div>}
      <Board title="この区間のシミュレーション" sub={<>{label}（{sim.side === "left" ? "左" : "右"}側）・「{sim.ruleName}」 − 基準・同じシード {plan.perSeed?.length ?? "?"} 本{sim.fast ? "（速く回した）" : ""}</>}>
        <div className="tiles">
          {HEAD.map((k) => {
            const v = judgeResult(k, base, plan), st = plan.metrics[k], rb = base.metrics[k];
            const vals = [...seedValues(plan, k), ...seedValues(base, k)];
            const lo = Math.min(st.mean - st.ci95, rb.mean - rb.ci95, ...vals), hi = Math.max(st.mean + st.ci95, rb.mean + rb.ci95, ...vals);
            return (
              <div key={k} className="tile">
                <div className="tile-name">{METRIC_SHORT[k]}</div>
                <div className="tile-val num">{fmt(st.mean, metricDigits(k, st.mean))}<span className="tile-unit">{METRIC_UNIT[k]}</span></div>
                <Change k={k} diff={v.diff} base={rb.mean} significant={v.j !== "same"} />
                <div className="tile-foot"><span className="board-sub num">基準 {fmt(rb.mean, metricDigits(k, rb.mean))}</span>
                  <SeedSpark values={seedValues(plan, k)} mean={st.mean} lo={lo} hi={hi} refMean={rb.mean} width={84} /></div>
              </div>
            );
          })}
        </div>
        <div className="board-scroll">
          <table className="btable">
            <thead><tr><th scope="col">指標</th><th scope="col">基準</th><th scope="col">案</th><th scope="col">差</th></tr></thead>
            <tbody>
              {METRIC_KEYS.map((k) => {
                const v = judgeResult(k, base, plan), d = metricDigits(k, base.metrics[k].mean);
                return (
                  <tr key={k}>
                    <th scope="row"><div className="bt-name">{METRIC_SHORT[k]}</div><div className="bt-sub">{METRIC_LOWER_IS_BETTER[k] ? "小さいほど良い" : "大きいほど良い"}{METRIC_UNIT[k] ? `・${METRIC_UNIT[k]}` : ""}</div></th>
                    <td><div className="bt-val num">{fmt(base.metrics[k].mean, d)}</div></td>
                    <td><div className="bt-val num">{fmt(plan.metrics[k].mean, d)}<span className="bt-ci num"> ±{fmt(plan.metrics[k].ci95, d)}</span></div></td>
                    <td><Change k={k} diff={v.diff} base={base.metrics[k].mean} significant={v.j !== "same"} compact /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="tally">
          <span className="tally-row">
            <span className="chg good"><span aria-hidden>●</span> 改善 <b className="num">{better}</b></span>
            <span className="chg bad"><span aria-hidden>●</span> 悪化 <b className="num">{worse}</b></span>
            <span className="chg flat">ゆらぎ・差なし <b className="num">{METRIC_KEYS.length - better - worse}</b></span>
          </span>
        </div>
        <div className="board-note">
          差は同じシードどうしで取り、その 95% 区間が 0 をまたぐものは<span className="chg flat">灰色（乱数のゆらぎの範囲）</span>。
          交通量は沿道の建物から推計（歩行者 {Math.round(flows.pedestrian?.flowPerHour ?? 0).toLocaleString("ja-JP")} 人/時・自転車 {Math.round(flows.bicycle?.flowPerHour ?? 0)}・キックボード {Math.round(flows.escooter?.flowPerHour ?? 0)}・配送ロボット {Math.round(flows.delivery_robot?.flowPerHour ?? 0)} 台/時）。件数は較正していない相対値。
        </div>
      </Board>
      <div className="city-play">
        <CrossSectionSvg section={sim.section} height={150} />
        <div className="row gap wrap">
          <span className="small">{onMap ? "地図の再生の対象にした（地図の左上の ▶ 再生）" : "地図の再生の対象は別の区間"}</span>
          <div className="seg" role="group" aria-label="地図で再生する規則">
            <button className={onMap && mapScenarioId === sim.ruleId ? "on" : ""} onClick={() => set({ sectionId: sim.section.id, mapScenarioId: sim.ruleId })}>案で再生</button>
            {baseSc && <button className={onMap && mapScenarioId === baseSc.id ? "on" : ""} onClick={() => set({ sectionId: sim.section.id, mapScenarioId: baseSc.id })}>基準で再生</button>}
          </div>
        </div>
      </div>
    </>
  );
}

/** レポートの「区内への影響」の節 */
export function CityReport() {
  const city = useApp((s) => s.city);
  const citySims = useApp((s) => s.citySims);
  const { idx, summary } = useCityData(!!city || citySims.length > 0);
  const label = (id: string) => idx?.label(id) ?? id.replace(/^chiyoda-/, "");
  if (!city) return <div className="muted small">まだ区内に当てていない（⑤ 都市で「区内に当てる」）。</div>;
  const p = city.plan;
  const top = [...p.links].filter((l) => Math.abs(riskDelta(l)) > 1e-6).sort((a, b) => Math.abs(riskDelta(b)) - Math.abs(riskDelta(a))).slice(0, 10);
  return (
    <>
      <div className="small">「{city.ruleName}」を千代田区の地上で歩道のある {p.summary.screened.toLocaleString("ja-JP")} 区間に当て、現行法の正解（基準線）と比べた（{new Date(city.at).toLocaleString("ja-JP")}）。</div>
      <table className="plain small">
        <tbody>
          <tr><th>規則の当てはめが変わる区間</th><td>{p.summary.changedLinks.toLocaleString("ja-JP")} 区間（延長 {fmt(p.summary.changedLengthKm, 1)} km）</td></tr>
          <tr><th>危険の目安が上がる／下がる区間（±0.02 超）</th><td>{p.summary.riskUp} ／ {p.summary.riskDown} 区間</td></tr>
          {SIDEWALK_MOBS.map((m) => {
            const a = sidewalkKm(p, idx, m.key), b = city.base ? sidewalkKm(city.base, idx, m.key) : null;
            return <tr key={m.key}><th>{m.label}が歩道を通れる延長</th><td>基準 {fmt(b, 1)} km → 案 {fmt(a, 1)} km{a != null && b != null ? `（${a - b >= 0 ? "+" : "−"}${fmt(Math.abs(a - b), 1)} km）` : ""}</td></tr>;
          })}
        </tbody>
      </table>
      {top.length > 0 && (<>
        <h3>危険の目安の差が大きい区間（上位 {top.length}）</h3>
        <table className="plain small">
          <thead><tr><th>区間</th><th>有効幅</th><th>歩行者 [人/時]</th><th>危険の目安 基準→案</th><th>変わったこと</th></tr></thead>
          <tbody>{top.map((l) => (
            <tr key={l.linkId}><td>{label(l.linkId)}</td><td>{fmt(l.minEffectiveSidewalkM, 2)}m</td><td>{l.pedPerHour.toLocaleString("ja-JP")}</td>
              <td>{fmt(l.baseRiskIndex, 2)}→{fmt(l.riskIndex, 2)}（{riskDelta(l) > 0 ? "+" : "−"}{fmt(Math.abs(riskDelta(l)), 2)}）</td><td>{accessChanges(l).join("／")}</td></tr>
          ))}</tbody>
        </table>
      </>)}
      {citySims.length > 0 && (<>
        <h3>区間のシミュレーション（基準と案を同じシードで）</h3>
        <table className="plain small">
          <thead><tr><th>区間</th>{HEAD.map((k) => <th key={k}>{METRIC_SHORT[k]}</th>)}</tr></thead>
          <tbody>{citySims.map((s) => (
            <tr key={`${s.linkId}-${s.side}-${s.ruleId}`}>
              <td>{label(s.linkId)}（{s.side === "left" ? "左" : "右"}側）<div className="muted">{s.ruleName}・シード {s.plan.perSeed?.length ?? "?"} 本</div></td>
              {HEAD.map((k) => {
                const v = judgeResult(k, s.base, s.plan), d = metricDigits(k, s.base.metrics[k].mean);
                return <td key={k} className={v.j}>{fmt(s.base.metrics[k].mean, d)}→{fmt(s.plan.metrics[k].mean, d)}<div className="muted">{v.j === "same" ? "ゆらぎの範囲" : v.j === "better" ? "改善" : "悪化"}</div></td>;
              })}
            </tr>
          ))}</tbody>
        </table>
      </>)}
      <div className="small"><b>仮定:</b></div>
      <ul className="small">{cityAssumptionLines(summary).map((t, i) => <li key={i}>{t}</li>)}</ul>
    </>
  );
}
