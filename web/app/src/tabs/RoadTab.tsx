// 道路タブ: 選んだ区間の横断面図・出どころ・手での修正。
import { SIGNS, SIGN_LABELS, ZONES, ZONE_LABELS, RoadSection, sectionTotalWidth, type SignType, type Zone } from "@pls/schema";
import { ZONE_COLORS } from "../colors.ts";
import { EmptyState, StepIntro } from "../components/common.tsx";
import { CrossSectionSvg } from "../components/CrossSection.tsx";
import { stepNo } from "../steps.ts";
import { useApp, useSection } from "../store.ts";

const MANUAL = "手入力";

export function RoadTab() {
  const section = useSection();
  const sectionsMock = useApp((s) => s.sectionsMock);
  const sections = useApp((s) => s.sections);
  const edits = useApp((s) => s.sectionEdits);
  const set = useApp((s) => s.set);

  const intro = (
    <StepIntro n={stepNo("road")} title="地区と区間を選ぶ">
      丸の内・大手町の PLATEAU 3D 都市モデルから取り出した道路の区間。選ぶと地図が区間に寄り、地図の下の 2D 横断面で歩行者や車両が動く。
    </StepIntro>
  );
  const list = (
    <div className="sec-list" role="radiogroup" aria-label="区間">
      {sections.map((s) => {
        const sec = edits[s.id] ?? s;
        const W = sectionTotalWidth(sec);
        const on = s.id === section?.id;
        return (
          <button key={s.id} role="radio" aria-checked={on} className={`sec-card ${on ? "on" : ""}`} onClick={() => set({ sectionId: s.id })}>
            <div className="sec-card-name">{s.name}</div>
            <div className="sec-bar" aria-hidden>
              {sec.zones.map((z, i) => <span key={i} style={{ flex: z.widthM, background: ZONE_COLORS[z.zone] }} />)}
            </div>
            <div className="sec-card-meta tnum">長さ {s.lengthM.toFixed(0)}m・幅 {W.toFixed(1)}m（片側）・車線 {sec.lanes}{edits[s.id] ? "・手入力あり" : ""}</div>
          </button>
        );
      })}
    </div>
  );

  if (!section) {
    return (
      <div className="tab-body">
        {intro}
        {sectionsMock && <div className="callout warn">区間データ（data/sections/marunouchi.json）がサーバにまだないため、調査の実測値から作った仮の区間（モック）を表示している。</div>}
        {sections.length ? list : <EmptyState title="区間を読み込み中">サーバから区間データを読んでいる。</EmptyState>}
      </div>
    );
  }
  const original = sections.find((s) => s.id === section.id)!;
  const edited = !!edits[section.id];

  const update = (f: (s: RoadSection) => void) => {
    const next = structuredClone(section);
    f(next);
    if (!next.source.startsWith(MANUAL)) next.source = `${MANUAL}（元の出どころ: ${original.source}）`;
    const ok = RoadSection.safeParse(next);
    if (!ok.success) { alert(ok.error.issues.map((i) => i.message).join("\n")); return; }
    set({ sectionEdits: { ...edits, [section.id]: next } });
  };
  const reset = () => { const e = { ...edits }; delete e[section.id]; set({ sectionEdits: e }); };

  return (
    <div className="tab-body">
      {intro}
      {list}
      {sectionsMock && <div className="callout warn small">この区間は仮の区間（モック）。サーバの data/sections/marunouchi.json ができたら置き換わる。</div>}
      <div className="card">
        <div className="card-title">{section.name} {edited && <span className="badge manual">手入力</span>}</div>
        <div className="card-sub">横断面（片側。左が建物側）</div>
        <CrossSectionSvg section={section} />
        <dl className="kv">
          <dt>区間長</dt><dd className="tnum">{section.lengthM.toFixed(0)} m（両端はつながった輪として回す）</dd>
          <dt>出どころ</dt><dd className="small">{section.source}</dd>
        </dl>
      </div>

      <details className="fold" open={edited}>
      <summary>区画の幅・車線・標識を手で直す</summary>
      <table className="edit-table">
        <thead><tr><th>区画（建物側から）</th><th>幅 [m]</th><th /></tr></thead>
        <tbody>
          {section.zones.map((z, i) => (
            <tr key={i}>
              <td>
                <select value={z.zone} onChange={(e) => update((s) => { s.zones[i].zone = e.target.value as Zone; })} disabled={z.zone === "roadway"}>
                  {ZONES.map((k) => <option key={k} value={k} disabled={k === "roadway" && z.zone !== "roadway"}>{ZONE_LABELS[k]}</option>)}
                </select>
              </td>
              <td><input type="number" step={0.1} min={0.3} value={z.widthM} onChange={(e) => update((s) => { s.zones[i].widthM = Math.max(0.3, Number(e.target.value)); })} /></td>
              <td>{z.zone !== "roadway" && section.zones.length > 2 && <button className="ghost" onClick={() => update((s) => { s.zones.splice(i, 1); })}>削る</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row gap">
        <button className="ghost" onClick={() => update((s) => { s.zones.splice(s.zones.length - 1, 0, { zone: "bike_lane", widthM: 1.5 }); const rw = s.zones[s.zones.length - 1]; rw.widthM = Math.max(1, rw.widthM - 1.5); })}>車道から自転車専用通行帯を 1.5m 取る</button>
        <button className="ghost" onClick={() => update((s) => { s.zones.splice(1, 0, { zone: "sidewalk_bike", widthM: 1.5 }); s.zones[0].widthM = Math.max(1, s.zones[0].widthM - 1.5); })}>歩道に自転車通行部分を 1.5m 取る</button>
      </div>
      <div className="row gap wrap">
        <label>片側の車線数 <input type="number" min={1} max={4} value={section.lanes} onChange={(e) => update((s) => { s.lanes = Math.min(4, Math.max(1, Math.round(Number(e.target.value)))); })} /></label>
        <label>規制速度 [km/h] <input type="number" min={10} max={80} step={10} value={section.speedLimitKmh} onChange={(e) => update((s) => { s.speedLimitKmh = Math.max(10, Number(e.target.value)); })} /></label>
      </div>
      <fieldset className="signs">
        <legend>標識・標示</legend>
        {SIGNS.map((g: SignType) => (
          <label key={g} className="chk">
            <input type="checkbox" checked={section.signs.includes(g)} onChange={(e) => update((s) => { s.signs = e.target.checked ? [...s.signs, g] : s.signs.filter((x) => x !== g); })} />
            {SIGN_LABELS[g]}
          </label>
        ))}
      </fieldset>
      {edited && <button onClick={reset}>PLATEAU から計算した値に戻す</button>}
      </details>
      <p className="muted small">幅は PLATEAU の道路モデル（LOD2 の歩道部・車道部の面）から計算した値で、植樹帯なども含む「歩道部」の幅。車線数と規制速度・標識はデータにないため推定・仮の値。</p>
    </div>
  );
}
