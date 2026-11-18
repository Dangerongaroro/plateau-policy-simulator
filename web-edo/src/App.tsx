import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import course from "./config/course.json";
import { cardsFrom, zoneSummary } from "./cards.ts";
import { HEIGHT_LEGEND, LANDUSE_LEGEND, LICENSE, NOTICE, USE_LEGEND } from "./copy.ts";
import type { MapState } from "./map/EdoMap.tsx";
import { buildStops } from "./stops.ts";
import type { Course, Numbers } from "./types.ts";

const EdoMap = lazy(() => import("./map/EdoMap.tsx"));
const BASE = import.meta.env.BASE_URL;
const C = course as Course;

function Legend({ items, title }: { items: [string, string][]; title: string }) {
  return (
    <div className="legend">
      <div className="legend-title">{title}</div>
      <ul>{items.map(([l, c]) => <li key={l}><span className="sw" style={{ background: c }} />{l}</li>)}</ul>
    </div>
  );
}

function Cards({ n }: { n: Numbers }) {
  const cards = cardsFrom(n);
  return (
    <section className="cards" aria-label="数のカード" data-cards={cards.length}>
      <div className="cards-head">
        <span>{n.zones.buke.name}<small>{n.zones.buke.legend}・{zoneSummary(n, "buke")}</small></span>
        <span>{n.zones.machi.name}<small>{n.zones.machi.legend}・{zoneSummary(n, "machi")}</small></span>
        <span className="ref">{n.zones.jisha.name}（参考）<small>{n.zones.jisha.legend}・{zoneSummary(n, "jisha")}</small></span>
      </div>
      {cards.map((c) => (
        <article key={c.key} className={`card ${c.verdict}`} data-key={c.key}>
          <h3>{c.label}</h3>
          <div className="vals">
            <div><span className="zl">白</span><span className="v" data-zone="buke">{c.buke}</span><small>ずらすと {c.bukeRange}</small></div>
            <div><span className="zl">灰色</span><span className="v" data-zone="machi">{c.machi}</span><small>ずらすと {c.machiRange}</small></div>
            <div className="ref"><span className="zl">赤（参考）</span><span className="v" data-zone="jisha">{c.jisha}</span><small>ずらすと {c.jishaRange}</small></div>
          </div>
          <p className="verdict">{c.verdictText}</p>
          <p className="verdict-ref">{c.jishaText}</p>
          {c.note && <p className="card-note">{c.note}</p>}
        </article>
      ))}
      <p className="fine">「ずらすと」は、切絵図を東西南北に20m・40mずらしたときの幅です。赤の区画の跡は、読み取りの正しさが低めなので参考です。求め方は「出典とライセンス」の画面の下にあります。</p>
    </section>
  );
}

function LicenseDialog({ n, onClose }: { n: Numbers | null; onClose: () => void }) {
  return (
    <div className="dialog-back" role="presentation" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="lic-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="lic-title">出典とライセンス</h2>
        {LICENSE.map((s) => (
          <section key={s.head}>
            <h3>{s.head}</h3>
            {s.lines.map((l) => <p key={l}>{l}</p>)}
            {s.links && <ul className="links">{s.links.map(([t, u]) => <li key={u}><a href={u} target="_blank" rel="noopener">{t}</a></li>)}</ul>}
          </section>
        ))}
        {n && (
          <section>
            <h3>数の求め方</h3>
            <ul className="how">{cardsFrom(n).map((c) => <li key={c.key}><b>{c.label}</b>：{c.how}</li>)}</ul>
          </section>
        )}
        <button type="button" className="btn" onClick={onClose} autoFocus>閉じる</button>
      </div>
    </div>
  );
}

export default function App() {
  const [numbers, setNumbers] = useState<Numbers | null>(null);
  const [i, setI] = useState(0);
  const [showLic, setShowLic] = useState(false);
  const stops = useMemo(() => (numbers ? buildStops(C, numbers) : []), [numbers]);
  const stop = stops[i];
  const [state, setState] = useState<MapState | null>(null);

  useEffect(() => {
    fetch(`${BASE}data/numbers.json`).then((r) => r.json()).then(setNumbers).catch(() => setNumbers(null));
  }, []);
  // 場面が変わったら、その場面の層に戻す（濃さと色の種類は残す）
  useEffect(() => {
    if (!stop) return;
    setState((s) => ({ ...stop.layers, edoAlpha: s?.edoAlpha ?? 0.85, colorBy: s?.colorBy ?? "use" }));
  }, [stop]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showLic) { if (e.key === "Escape") setShowLic(false); return; }
      // 入力欄・スライダー・選択にフォーカスがあるときは、矢印キーをその部品に任せる（監査 1 の軽-4）
      const t = e.target as HTMLElement | null;
      if (t && t.closest("input, select, textarea")) return;
      if (e.key === "ArrowRight") setI((x) => Math.min(x + 1, stops.length - 1));
      if (e.key === "ArrowLeft") setI((x) => Math.max(x - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stops.length, showLic]);

  if (!numbers || !stop || !state) return <div className="loading">読み込んでいます</div>;
  const set = (p: Partial<MapState>) => setState({ ...state, ...p });

  return (
    <div className="app" data-stop-index={i}>
      <header className="top">
        <h1>{C.title}</h1>
        <p className="sub">{C.subtitle}</p>
      </header>
      <main className="body">
        <Suspense fallback={<div className="map-wrap"><div className="map-msg">地図を読み込んでいます</div></div>}>
          <EdoMap state={state} camera={stop.camera} stopId={stop.id} base={BASE} stopExaggeration={stop.layers.exaggeration} />
        </Suspense>
        <aside className="panel" aria-live="polite">
          <nav className="nav" aria-label="立ち寄り点">
            <button type="button" className="btn" onClick={() => setI(i - 1)} disabled={i === 0}>前へ</button>
            <span className="count">{i + 1} / {stops.length}</span>
            <button type="button" className="btn primary" onClick={() => setI(i + 1)} disabled={i === stops.length - 1} data-next>次へ</button>
          </nav>
          <h2>{stop.title}{stop.place && <span className="place">{stop.place}</span>}</h2>
          {stop.body.map((p) => <p key={p}>{p}</p>)}
          {stop.cards && <Cards n={numbers} />}

          <fieldset className="controls">
            <legend>表示</legend>
            <label className="row">切絵図の濃さ
              <input type="range" min={0} max={1} step={0.05} value={state.edoAlpha} onChange={(e) => set({ edoAlpha: Number(e.target.value) })} aria-label="切絵図の濃さ" />
            </label>
            {!state.bunkyo && <>
              <label className="row"><input type="checkbox" checked={state.landuse} onChange={(e) => set({ landuse: e.target.checked })} />区画の色分け</label>
              <label className="row"><input type="checkbox" checked={state.buildings} onChange={(e) => set({ buildings: e.target.checked })} />今の建物</label>
              {state.buildings && (
                <div className="row seg" role="radiogroup" aria-label="建物の色">
                  <label><input type="radio" name="colorBy" checked={state.colorBy === "use"} onChange={() => set({ colorBy: "use" })} />用途</label>
                  <label><input type="radio" name="colorBy" checked={state.colorBy === "height"} onChange={() => set({ colorBy: "height" })} />高さ</label>
                </div>
              )}
              <label className="row"><input type="checkbox" checked={state.narrow} onChange={(e) => set({ narrow: e.target.checked })} />幅4m未満の道（赤）</label>
              <label className="row">高さの強調
                <select value={state.exaggeration} onChange={(e) => set({ exaggeration: Number(e.target.value) })}>
                  <option value={1}>なし（1倍）</option><option value={2}>2倍</option><option value={3}>3倍</option>
                </select>
              </label>
            </>}
          </fieldset>
          {state.landuse && <Legend title="区画の色（切絵図の凡例）" items={LANDUSE_LEGEND} />}
          {state.buildings && <Legend title={state.colorBy === "use" ? "建物の用途" : "建物の高さ"} items={state.colorBy === "use" ? USE_LEGEND : HEIGHT_LEGEND} />}
          {stop.limits && (
            <ul className="limits">
              <li>色の読み取りの一致は、調整に使っていない{numbers.classify.holdoutN}点で{numbers.classify.holdoutAccuracy.toFixed(1)}%（誤差を見込んだ幅は{numbers.classify.holdoutCi[0].toFixed(1)}〜{numbers.classify.holdoutCi[1].toFixed(1)}%）です。答え合わせの色はAIが付けたもので、人による確認はしていません。</li>
              <li>灰色の区画には「御中間」「家来屋鋪」と書かれたものもあります。灰色は凡例では町屋ですが、すべてが町人の町とは限りません。</li>
              <li>建物は、足元の中心がある区域に数えました。範囲の{numbers.buildingsTotal.toLocaleString("ja-JP")}棟のうち{numbers.buildingsZoned.toLocaleString("ja-JP")}棟です。江戸の道の上にある{numbers.buildingsOnEdoRoad.toLocaleString("ja-JP")}棟は数えていません。</li>
              <li>建物の構造は「耐火の種類」の値だけを使いました。建築年は、PLATEAUの文京区のデータにないので使っていません。</li>
            </ul>
          )}
          <button type="button" className="link" onClick={() => setShowLic(true)}>出典とライセンス</button>
        </aside>
      </main>
      <footer className="notice" role="note">{NOTICE}</footer>
      {showLic && <LicenseDialog n={numbers} onClose={() => setShowLic(false)} />}
    </div>
  );
}
