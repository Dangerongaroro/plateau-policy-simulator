// 詳細「通りのシミュレーション」。横断面ライブを現行法と改正案の上下 2 段で同時に再生する（同じ乱数）。
// 「通りを3Dで見る」を押したときだけ Cesium（PLATEAU の建物・道路）を読む。この塊も まとめの詳細を開いたときだけ読む。
import { lazy, Suspense, useEffect, useRef, useState, Component, type ReactNode } from "react";
import type { Demand, RoadSection, RuleSpec } from "@pls/schema";
import { CrossSectionSvg } from "../components/CrossSection.tsx";
import { LiveCanvas, type SimFrame } from "../map/LiveStrip.tsx";
import type { WorkerIn, WorkerOut } from "../map/simWorker.ts";
import { api } from "../api.ts";
import { MOB_LABEL, MOBS, num } from "../copy.ts";
import { MOBILITY_COLORS } from "../colors.ts";
import { Banner, Button } from "../components/dads.tsx";
import type { RunResult } from "../types.ts";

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

class Boundary extends Component<{ children: ReactNode; onRetry: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return (
      <Banner type="error" title="地図を表示できません" headingLevel={3} actions={<Button size="sm" onClick={() => { this.setState({ failed: false }); this.props.onRetry(); }}>地図を再読み込み</Button>}>
        <p>このブラウザではWebGLを使えない可能性があります。条文の編集とまとめは、そのまま使えます。</p>
      </Banner>
    );
    return this.props.children;
  }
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

  return (
    <div className="pls-street">
      <p>{name}の歩道の幅と交通量で、現行法と改正案を比べます。歩行者は1時間に{num(st.pedPerHour)}人と見積もっています（建物の用途と床面積から）。</p>
      <div className="pls-street__top">
      <div>
      <h4 className="pls-h5">横断面</h4>
      <div className="pls-xsec"><CrossSectionSvg section={st.section} /></div>
      <p className="pls-small">歩道の幅は、PLATEAUの道路モデルから測った値です（植樹帯を含みます）。</p>
      </div>
      <div>
      <h4 className="pls-h5">横断面で見る</h4>
      <p>「再生」を押すと、歩行者と車両が動きます。上が現行法、下が改正案で、同じ条件で動かしています。動きは様子を見るためのもので、数値は「すべての指標」を使ってください。</p>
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
      <p>PLATEAUの建物と道路を、選んだ通りの周りだけ読み込みます。データが大きいため、表示まで数秒かかります。</p>
      {!show3d ? (
        <Button type="outline" onClick={() => setShow3d(true)}>3Dで見る</Button>
      ) : (
        <Boundary onRetry={() => setK3d(k3d + 1)}>
          <Suspense fallback={<p role="status">読み込んでいます</p>}>
            <Map3D key={k3d} section={st.section} spec={result.amended.spec} demand={demand} />
          </Suspense>
        </Boundary>
      )}
    </div>
  );
}
