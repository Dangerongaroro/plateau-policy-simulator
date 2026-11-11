// 詳細「通りのシミュレーション」。横断面ライブを現行法と改正案の上下 2 段で同時に再生する（同じ乱数）。
// 「通りを3Dで見る」を押したときだけ Cesium（PLATEAU の建物・道路）を読む。この塊も まとめの詳細を開いたときだけ読む。
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { WebGLBoundary } from "../components/WebGLBoundary.tsx";
import type { Demand, RoadSection, RuleSpec } from "@pls/schema";
import { CrossSectionSvg } from "../components/CrossSection.tsx";
import { LiveCanvas, type SimFrame } from "../map/LiveStrip.tsx";
import type { WorkerIn, WorkerOut } from "../map/simWorker.ts";
import { api } from "../api.ts";
import { MOB_LABEL, MOBS, num } from "../copy.ts";
import { MOBILITY_COLORS } from "../colors.ts";
import { Banner, Button } from "../components/dads.tsx";
import type { RunResult } from "../types.ts";
import { cornerViews, gradeText, type CornerView } from "../lib/corners.ts";
import type { Mob } from "../copy.ts";

const Map3D = lazy(() => import("../map/Map3D.tsx"));
const SPEEDS = [1, 2, 4];

/** 通りの交通量（サーバと同じ考え方: 既定の交通量を、建物から見積もった歩行者の量に合わせて比で伸ばす） */
async function demandFor(pedPerHour: number): Promise<Demand> {
  const d = await api.defaults();
  const flows = structuredClone(d.demand.flows) as Demand["flows"];
  const k = pedPerHour / (flows.pedestrian?.flowPerHour ?? 2800);
  for (const m of ["pedestrian", "bicycle", "escooter"] as const) if (flows[m]) flows[m] = { ...flows[m]!, flowPerHour: flows[m]!.flowPerHour * k };
  return { flows };
}

function useSimWorker(spec: RuleSpec, section: RoadSection, demand: Demand | null, playing: boolean, speed: number, reset: number) {
  const frameRef = useRef<SimFrame | null>(null);
  const [info, setInfo] = useState<{ n: number; viol: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const wRef = useRef<Worker | null>(null);
  useEffect(() => {
    if (!demand) return;
    const w = new Worker(new URL("../map/simWorker.ts", import.meta.url), { type: "module" });
    wRef.current = w;
    frameRef.current = null;
    let last = 0;
    w.onmessage = (ev: MessageEvent<WorkerOut>) => {
      const m = ev.data;
      if (m.type === "frame") {
        frameRef.current = { t: m.t, n: m.n, data: m.data, L: section.lengthM };
        const now = performance.now();
        if (now - last > 400) {
          last = now;
          let v = 0; for (let i = 0; i < m.n; i++) if (m.data[i * 5 + 3]) v++;
          setInfo({ n: m.n, viol: v });
        }
      } else if (m.type === "error") setErr("動きを表示できませんでした。");
    };
    w.postMessage({ type: "init", spec, section, demand, behavior: null, seed: 1 } satisfies WorkerIn);
    return () => { w.postMessage({ type: "stop" } satisfies WorkerIn); w.terminate(); wRef.current = null; };
  }, [spec, section, demand, reset]);
  useEffect(() => { wRef.current?.postMessage({ type: playing ? "play" : "pause" } satisfies WorkerIn); }, [playing, demand, reset]);
  useEffect(() => { wRef.current?.postMessage({ type: "speed", value: speed } satisfies WorkerIn); }, [speed, demand, reset]);
  return { frameRef, info, err };
}

export default function StreetDetail({ result }: { result: RunResult }) {
  const st = result.summary.street!;
  const [demand, setDemand] = useState<Demand | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [reset, setReset] = useState(0);
  const [show3d, setShow3d] = useState(false);
  const [k3d, setK3d] = useState(0);
  // サーバが数値の計算に使った交通量（配送ロボットを含む）をそのまま使う。古い結果でなければ作り直さない（監査 v4 軽11）
  useEffect(() => {
    if (st.demand) { setDemand(st.demand); return; }
    demandFor(st.pedPerHour).then(setDemand).catch(() => setDemand(null));
  }, [st.demand, st.pedPerHour]);
  const before = useSimWorker(result.base.spec, st.section, demand, playing, speed, reset);
  const after = useSimWorker(result.amended.spec, st.section, demand, playing, speed, reset);
  const name = st.name ?? "影響が最も大きい通り";
  const err = before.err ?? after.err;
  const corners = cornerViews(st.ends);
  const w = st.width;
  // 区間の勾配は centerline の始点→終点で上りが正。横断面は左側なら同じ向き、右側なら逆向きに進む
  const g = st.grade ? (st.side === "left" ? st.grade.pct : -st.grade.pct) : null;

  return (
    <div className="pls-street">
      <p>{name}の歩道の幅と交通量で、現行法と改正案を比べます。歩行者は1時間に{num(st.pedPerHour)}人と見積もっています（建物の用途と床面積から）。</p>
      <div className="pls-street__top">
      <div>
      <h4 className="pls-h5">横断面</h4>
      <div className="pls-xsec"><CrossSectionSvg section={st.section} /></div>
      <p className="pls-small">歩道の幅は、PLATEAUの道路モデル{w ? `（${w.source === "lod3" ? "LOD3" : "LOD2"}）` : ""}の歩道部の面から測った値です。千代田区の道路モデルは、LOD3でも植樹帯を分けていないため、植樹帯を含みます。</p>
      </div>
      <div>
      <h4 className="pls-h5">横断面で見る</h4>
      <p>「再生」を押すと、上の現行法と下の改正案が、同じ条件で動き出します。動きは様子を見るためのものなので、詳しい数値は「すべての指標」で確かめてください。</p>
      <div className="pls-btns" role="group" aria-label="再生の操作">
        <Button size="sm" type="outline" onClick={() => setPlaying(!playing)} disabled={!demand}>{playing ? "一時停止" : "再生"}</Button>
        <Button size="sm" type="text" onClick={() => { setReset(reset + 1); }} disabled={!demand}>最初から</Button>
        <span className="pls-speed">
          <label htmlFor="sim-speed">速さ</label>
          <span className="dads-select"><span className="dads-select__control">
            <select id="sim-speed" className="dads-select__select" data-size="sm" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
              {SPEEDS.map((s) => <option key={s} value={s}>{s}倍</option>)}
            </select>
            <svg className="dads-select__chevron" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17L3 8L4 7L12 15L20 7L21 8L12 17Z" fill="currentcolor" /></svg>
          </span></span>
        </span>
      </div>
      </div>
      </div>
      <h4 className="pls-h5">PLATEAUから測った通りの形</h4>
      <dl className="dads-description-list pls-dl pls-street-shape">
        <div className="dads-description-list__item"><dt>歩道の幅（条文の判定に使った値）</dt><dd>
          {w ? <>{num(w.effectiveM, 2)}m（{w.source === "lod3" ? "LOD3の歩道部の面で測定" : "LOD2の歩道部の面で測定"}{w.source === "lod3" && w.lod2EffectiveM != null ? `。LOD2では${num(w.lod2EffectiveM, 2)}m` : ""}）</> : `${num(st.section.zones[0].widthM, 2)}m`}
        </dd></div>
        <div className="dads-description-list__item"><dt>勾配</dt><dd>
          {g != null ? <>{gradeText(g)}（シミュレーションで車両が進む向き。LOD3の路面の標高から）{st.grade?.maxPct != null && <>、最も急な所で{num(st.grade.maxPct, 1)}%</>}</> : "LOD3の路面がない区間のため、平らとして計算しています。"}
        </dd></div>
      </dl>
      {corners.length > 0 ? <CornerTable corners={corners} /> : <p className="pls-small">この側の両端には、見通しを計算した角がありません。</p>}
      {err && <p className="pls-field-error" role="alert">{err}</p>}
      <div className="pls-live-pair">
        <p className="pls-live-label">現行法{before.info && <span>　{before.info.n}人・台　ルール違反{before.info.viol}</span>}</p>
        <LiveCanvas section={st.section} frameRef={before.frameRef} label="現行法" height={210} />
        <p className="pls-live-label">改正案{after.info && <span>　{after.info.n}人・台　ルール違反{after.info.viol}</span>}</p>
        <LiveCanvas section={st.section} frameRef={after.frameRef} label="改正案" height={210} />
      </div>
      <ul className="pls-legend" aria-label="主体の凡例">
        {MOBS.map((m) => <li key={m}><span className="pls-dot" style={{ background: MOBILITY_COLORS[m] }} aria-hidden="true" />{MOB_LABEL[m]}</li>)}
        <li><span className="pls-dot pls-dot--viol" aria-hidden="true" />ルールに反した通行（赤い縁）</li>
      </ul>

      <h4 className="pls-h5">通りを3Dで見る</h4>
      <p>選んだ通りのまわりだけ、PLATEAUの建物と道路を読み込みます。データが大きいので、表示まで数秒かかります。通りの両端の角には、見通しの線と、それをさえぎる建物を描きます。</p>
      {!show3d ? (
        <Button type="outline" onClick={() => setShow3d(true)}>3Dで見る</Button>
      ) : (
        <WebGLBoundary onRetry={() => setK3d(k3d + 1)}>
          <Suspense fallback={<p role="status">読み込んでいます</p>}>
            <Map3D key={k3d} section={st.section} spec={result.amended.spec} demand={demand} ends={st.ends} />
          </Suspense>
        </WebGLBoundary>
      )}
    </div>
  );
}

/** 通りの両端の角の見通しと、歩道を走る車両が止まるのに要る距離（現行法と改正案） */
function CornerTable({ corners }: { corners: CornerView[] }) {
  const stop = (v: number | null, kmh: number | null) => (v == null ? "歩道を走れない" : `${num(v, 1)}m（時速${num(kmh ?? 0, 0)}km）`);
  return (
    <div className="pls-scroll">
      <figure className="dads-table">
        <table className="dads-table__table" data-cell-border="bottom" data-size="dense">
          <caption className="pls-small pls-caption-left">通りの両端の角（見通しはPLATEAUの建物の壁から計算。塀・街路樹・駐車車両は入っていません）</caption>
          <thead><tr>
            <th className="dads-table__col-header" scope="col">角</th>
            <th className="dads-table__col-header" scope="col">見通し</th>
            <th className="dads-table__col-header" scope="col">止まるのに要る距離（現行法）</th>
            <th className="dads-table__col-header" scope="col">止まるのに要る距離（改正案）</th>
            <th className="dads-table__col-header" scope="col">判定</th>
          </tr></thead>
          <tbody>
            {corners.map((c) => {
              const dir = c.dangerAfter && !c.dangerBefore ? "worse" : !c.dangerAfter && c.dangerBefore ? "better" : "same";
              const judge = dir === "worse" ? "▲ 止まりきれない角になる（悪化）" : dir === "better" ? "▼ 止まれるようになる（改善）" : c.dangerAfter ? "止まりきれないまま" : "変わらない";
              return (
                <tr key={c.id}>
                  <th scope="row" className="dads-table__row-header">{c.ahead ? "先の角" : "手前の角"}{c.otherName && <><br /><span className="pls-muted">{c.otherName}との角</span></>}<br /><span className="pls-muted">角へ{gradeText(c.gradePct)}</span></th>
                  <td>{c.capped ? `${num(c.sightM, 0)}m以上` : `${num(c.sightM, 1)}m`}<br /><span className="pls-muted">交わる通りの歩行者 {num(c.crossPedPerHour)}人/時</span></td>
                  <td>{c.mob ? <>{MOB_LABEL[c.mob as Mob]}：{stop(c.stopBefore, c.speedBefore)}</> : "—"}</td>
                  <td>{c.mob ? <>{MOB_LABEL[c.mob as Mob]}：{stop(c.stopAfter, c.speedAfter)}</> : "—"}</td>
                  <td><span className="pls-delta" data-dir={dir}>{judge}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </figure>
      <p className="pls-small">止まるのに要る距離は、ルールの上限の速さ（下り坂では速くなる）で走ったときの値です。自転車の設計で使われる式（反応2.5秒、濡れた路面）で見積もっています。見通しより長いと、人に気づいてからでは止まりきれません。</p>
    </div>
  );
}
