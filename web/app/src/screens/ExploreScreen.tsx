// 「目標から改正案を探す」（逆向きの仕組み）。条文の画面から開く。
// 候補の通行ルールを区内のすべての道路で評価した結果（サーバが前もって計算。公開版は同梱の JSON）を、
// 便利さ × 安全の散布図と一覧で見せる。「いちばん良い案」は決めず、引き換えを見て人が選ぶ。
import { useEffect, useMemo, useState } from "react";
import type { Amendment, MetricKey } from "@pls/schema";
import { api, IS_STATIC } from "../api.ts";
import { METRICS, num } from "../copy.ts";
import { NEAR_ZERO, idxText } from "../lib/summary.ts";
import { Banner, Button, Chip, Disclosure } from "../components/dads.tsx";
import { DiffTable } from "../components/DiffTable.tsx";
import { applyDraft, type InvCandidate, type InverseData, type InvGoal, type InvMetrics } from "../lib/inverse.ts";
import type { Lab } from "../App.tsx";

type Axis = InvGoal["axis"];
const AXES: { id: Axis; label: string; short: string; get: (m: InvMetrics) => number }[] = [
  { id: "riskUp", label: "簡易危険度が上がる区間の数", short: "簡易危険度が上がる区間", get: (m) => m.riskUp },
  { id: "corners", label: "止まりきれない角の数（PLATEAUの建物などから）", short: "止まりきれない角", get: (m) => m.corners.after },
  { id: "slopeRiskUp", label: "坂の区間で簡易危険度が上がる区間の数", short: "坂で簡易危険度が上がる区間", get: (m) => m.slope.riskUp },
];
const SPEED_FILTERS: { id: string; label: string; match: (c: InvCandidate) => boolean }[] = [
  { id: "all", label: "すべて", match: () => true },
  { id: "sl", label: "徐行のまま", match: (c) => c.knobs.speedKmh == null },
  { id: "8", label: "時速8km", match: (c) => c.knobs.speedKmh === 8 },
  { id: "6", label: "時速6km", match: (c) => c.knobs.speedKmh === 6 },
  { id: "4", label: "時速4km", match: (c) => c.knobs.speedKmh === 4 },
];
/** 交差点の手前の速さ（2026-11-15） */
const APPROACH_FILTERS: { id: string; label: string; match: (c: InvCandidate) => boolean }[] = [
  { id: "all", label: "すべて", match: () => true },
  { id: "none", label: "定めなし", match: (c) => c.knobs.approachKmh == null },
  { id: "6", label: "時速6km", match: (c) => c.knobs.approachKmh === 6 },
  { id: "4", label: "時速4km", match: (c) => c.knobs.approachKmh === 4 },
  { id: "2", label: "時速2km", match: (c) => c.knobs.approachKmh === 2 },
];
const speedText = (kmh: number | null) => (kmh == null ? "徐行（数値なし）" : `時速${kmh}km`);
const approachText = (kmh: number | null | undefined) => (kmh == null ? "定めなし" : `手前30mは時速${kmh}km`);
/** 交差点の手前が時速 2km の案（自転車では走り続けにくく、手前 30m を通るのに 54 秒かかる） */
const isSlowCorner = (c: InvCandidate) => c.knobs.approachKmh != null && c.knobs.approachKmh < 4;
/** 時速 4km の案（自転車で走り続けられるか分からないので、現実的か要検討の印を付ける。監査 opus2 推-8）。交差点の手前が時速 2km の案も同じ扱い */
const isSlow = (c: InvCandidate) => (c.knobs.speedKmh != null && c.knobs.speedKmh < 6) || isSlowCorner(c);
const SlowChip = ({ c }: { c: InvCandidate }) => (isSlow(c) ? <Chip color="orange">現実的か要検討</Chip> : null);
/** 目標の並び（「時速6km以上に限る」なら、その並び。古い JSON で無ければ、すべての速さの並びから除く） */
const rankingOf = (g: InvGoal, min6: boolean, byId: Map<string, InvCandidate>) =>
  !min6 ? g.ranking : g.rankingMin6 ?? g.ranking.filter((id) => { const c = byId.get(id); return c && !isSlow(c); });
/**
 * パレート最適の言い方（監査 final-tech 3）。「ほかの案に全部の指標で負けてはいない」は、全部の指標で負ける相手がいない案（633通り）と読めるので使わない。
 * 実装（server/src/inverse/explore.ts の dominates）は「どの指標でも同じか良く、どれかで良い案」がほかにない案。
 */
const PARETO = "どの指標も悪くせずに、さらに良くできる案がほかにない案";
const PARETO_SHORT = "どの指標も悪くせずには良くできない";
const NOT_PARETO = "どの指標も悪くせずに、さらに良くできる案がほかにある案";
/** 主体の短い呼び方（数値の欄の中で使う） */
const MOB_SHORT: Record<string, string> = { bicycle: "自転車", escooter_sidewalk: "キックボード", delivery_robot: "配送ロボット" };
/** 「今は254か所。うち自転車192・…」の内訳（探索の結果の現行法の値から。古い JSON にはない） */
function baseCornerText(b: InvMetrics): string {
  const by = b.corners.byMobility;
  const xs = by ? Object.entries(by).filter(([, v]) => v && v.after > 0) : [];
  if (!xs.length) return `今は${num(b.corners.after)}か所`;
  const sum = xs.reduce((s, [, v]) => s + v!.after, 0);
  return `今は${num(b.corners.after)}か所。うち${xs.map(([k, v]) => `${MOB_SHORT[k] ?? k}${num(v!.after)}`).join("・")}か所${xs.length > 1 && sum !== b.corners.after ? "（同じ角を2つ以上の乗り物で数えることがあるので、足しても合計になりません）" : ""}`;
}
/** 横軸の名前（自転車とキックボードの延長の合計なので、区内の歩道の延長より長くなる。監査 opus2 推-7） */
const CONV = "通れるようになる延長（自転車とキックボードの合計）";

export function ExploreScreen({ lab, headingRef, onClose }: { lab: Lab; headingRef: React.RefObject<HTMLHeadingElement>; onClose: () => void }) {
  const [data, setData] = useState<InverseData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [goalId, setGoalId] = useState<InvGoal["id"]>("safe");
  const [axis, setAxis] = useState<Axis>("riskUp");
  const [speed, setSpeed] = useState("all");
  const [approach, setApproach] = useState("all");
  const [sel, setSel] = useState<string | null>(null);
  // 既定は「時速6km以上に限る」: 時速4kmの案が上位に並ぶと、現実的でない案を勧めているように読めるため
  const [min6, setMin6] = useState(true);
  useEffect(() => {
    api.inverse().then(setData).catch(() => setErr(IS_STATIC ? "探索の結果を読み込めませんでした。" : "探索の結果がありません。サーバのフォルダで npx tsx scripts/build-inverse.ts を実行してから、もう一度開いてください。"));
  }, []);
  const goal = data?.goals.find((g) => g.id === goalId) ?? null;
  const byId = useMemo(() => new Map((data?.candidates ?? []).map((c) => [c.id, c])), [data]);
  const ranking = goal ? rankingOf(goal, min6, byId) : [];
  useEffect(() => { if (goal) setAxis(goal.axis); }, [goalId, data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (goal) setSel(ranking[0] ?? null); }, [goalId, data, min6]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = sel ? byId.get(sel) ?? null : null;

  return (
    <div className="pls-explore">
      <div className="pls-explore__intro">
        <hgroup className="dads-heading pls-h1" data-size="32">
          <p className="dads-heading__shoulder">手順1／3　条文</p>
          <h1 className="dads-heading__heading" ref={headingRef} tabIndex={-1}>目標から改正案を探す</h1>
        </hgroup>
        <div className="pls-explore__lead">
          <p className="pls-lead">通行ルールの組み合わせを、千代田区のすべての道路で比べました。目標に合う案が上に来ます。どの案を試すかは引き換えを見て決めてください。</p>
          <Button type="outline" onClick={onClose}>条文に戻る</Button>
        </div>
      </div>
      {IS_STATIC && <div className="pls-banner--slim pls-banner--one"><Banner type="info-1" title="公開版"><p>「通りで確認済み」の印がある案は、ここから試せます。</p></Banner></div>}
      {err && <Banner type="error" title="探索の結果を表示できません"><p>{err}</p></Banner>}
      {!data && !err && <p role="status">読み込んでいます</p>}
      {data && goal && (
        <>
          <ul className="pls-explore__facts">
            <li><strong>{num(data.counts.candidates)}通り</strong>の通行ルールを区内の{num(data.counts.screened)}区間で評価</li>
            <li>{data.facts.byApproach ? "6" : "5"}つの指標で比べて、{PARETO}：<strong>{num(data.counts.pareto)}通り</strong></li>
            <li>通りのシミュレーション（20回）で確かめた案：<strong>{data.counts.verified}通り</strong></li>
            <li>歩道を開く{num(data.facts.open)}通りのうち、止まりきれない角が今より増えない案：<strong>{num(data.facts.openWithoutMoreCorners)}通り</strong>{newlyNote(data)}</li>
            {approachFact(data) && <li>{approachFact(data)}</li>}
          </ul>
          <fieldset className="dads-form-control-label pls-explore__goals" data-size="md">
            <legend className="dads-form-control-label__legend"><span className="dads-form-control-label__label">目標</span></legend>
            <div className="dads-form-control-label__field pls-explore__goal-list">
              {data.goals.map((g) => (
                <label key={g.id} className="dads-radio pls-explore__goal" data-size="md" data-checked={g.id === goalId ? "" : undefined}>
                  <span className="dads-radio__radio"><input className="dads-radio__input" type="radio" name="goal" value={g.id} checked={g.id === goalId} onChange={() => setGoalId(g.id)} /></span>
                  <span className="dads-radio__label">{g.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="pls-explore__goal-desc">{goal.description}</p>
          <div className="pls-explore__min6">
            <label className="dads-checkbox" data-size="sm">
              <span className="dads-checkbox__checkbox"><input className="dads-checkbox__input" type="checkbox" checked={min6} onChange={(e) => { setMin6(e.target.checked); if (e.target.checked && speed === "4") setSpeed("all"); }} aria-describedby="min6-sup" /></span>
              <span className="dads-checkbox__label">歩道での速さが時速6km以上の案に限る（徐行のままの案を含む）</span>
            </label>
            <p id="min6-sup" className="pls-small">時速4kmは歩く速さに近く、自転車で走り続けるのは難しいため、既定では並びに入れていません。交差点の手前を時速2kmにする案も同じ理由で入れていません。チェックを外すと、これらの案も「現実的か要検討」の印を付けて並べます。</p>
          </div>

          <div className="pls-explore__grid">
            <section aria-labelledby="scatter-h" className="pls-explore__chart">
              <h2 id="scatter-h" className="pls-h3">便利さと安全の引き換え</h2>
              <div className="pls-explore__controls">
                <div className="dads-form-control-label" data-size="sm">
                  <label className="dads-form-control-label__label" htmlFor="axis">縦軸（安全の指標）</label>
                  <div className="dads-form-control-label__field">
                    <span className="dads-select"><span className="dads-select__control">
                      <select id="axis" className="dads-select__select" data-size="sm" value={axis} onChange={(e) => setAxis(e.target.value as Axis)}>
                        {AXES.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                      </select>
                      <svg className="dads-select__chevron" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17L3 8L4 7L12 15L20 7L21 8L12 17Z" fill="currentcolor" /></svg>
                    </span></span>
                  </div>
                </div>
                <fieldset className="pls-explore__speed">
                  <legend>歩道での速さ</legend>
                  {SPEED_FILTERS.map((f) => (
                    <label key={f.id} className="dads-radio" data-size="sm">
                      <span className="dads-radio__radio"><input className="dads-radio__input" type="radio" name="speed" value={f.id} checked={speed === f.id} onChange={() => { setSpeed(f.id); if (f.id === "4") setMin6(false); }} /></span>
                      <span className="dads-radio__label">{f.label}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset className="pls-explore__speed">
                  <legend>交差点の手前の速さ</legend>
                  {APPROACH_FILTERS.map((f) => (
                    <label key={f.id} className="dads-radio" data-size="sm">
                      <span className="dads-radio__radio"><input className="dads-radio__input" type="radio" name="approach" value={f.id} checked={approach === f.id} onChange={() => { setApproach(f.id); if (f.id === "2") setMin6(false); }} /></span>
                      <span className="dads-radio__label">{f.label}</span>
                    </label>
                  ))}
                </fieldset>
              </div>
              <p className="pls-small pls-explore__axis-note">縦軸は上ほど少なく（安全）、横軸は右ほど長く（便利）なります。右上ほど便利で安全な案です。</p>
              <Scatter data={data} ranking={ranking} axis={axis} speed={speed} approach={approach} min6={min6} selected={sel} onSelect={setSel} />
              <ul className="pls-explore__legend" aria-label="凡例">
                <li><svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="5" className="pls-pt pls-pt--front" /></svg>{PARETO}（{data.facts.byApproach ? "6" : "5"}つの指標で比べるので、この図の2つの軸だけでは決まりません。押すと右に詳しく出ます）</li>
                <li><svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="3" className="pls-pt" /></svg>{NOT_PARETO}</li>
                {min6 && <li><svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" className="pls-pt pls-pt--off" /></svg>時速4kmの案・交差点の手前が時速2kmの案（並びに入れていない案）</li>}
                <li><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" className="pls-pt--rank" /></svg>番号：目標に合う順（上位3）</li>
                <li><svg width="14" height="14" aria-hidden="true"><rect x="2" y="2" width="10" height="10" transform="rotate(45 7 7)" className="pls-pt--law" /></svg>現行法</li>
                <li><svg width="14" height="14" aria-hidden="true"><rect x="2" y="2" width="10" height="10" className="pls-pt--sample" /></svg>見本</li>
              </ul>
              <p className="pls-small">横軸は、自転車とキックボード（歩道モード）それぞれが通れるようになる延長を足した値です（区内の歩道のある道路はおよそ110kmなので、両方を開くと2倍近くになります）。</p>
            </section>

            <section aria-labelledby="ranking-h" className="pls-explore__side">
              <h2 id="ranking-h" className="pls-h3">目標に合う案</h2>
              {ranking.length ? (
                <ol className="pls-explore__rank">
                  {ranking.slice(0, 3).map((id, i) => {
                    const c = byId.get(id)!;
                    return (
                      <li key={id}>
                        <button type="button" className="pls-explore__rank-btn" aria-pressed={sel === id} onClick={() => setSel(id)}>
                          <span className="pls-explore__rank-no">{i + 1}</span>
                          <span><strong>{c.draft?.planName}</strong> {data.verified.includes(id) && <Chip color="green">通りで確認済み</Chip>} <SlowChip c={c} /><br />
                            <span className="pls-small">合計{num(c.metrics.convKm, 1)}km延びる・簡易危険度が上がる区間{num(c.metrics.riskUp)}・止まりきれない角{num(c.metrics.corners.after)}か所</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              ) : <p className="pls-empty">この目標の条件を満たす案はありませんでした。</p>}
              {selected?.draft ? <Detail c={selected} data={data} lab={lab} onTried={onClose} /> : <p className="pls-empty">散布図の点か、上の案を選ぶと、ルールの要点と改正案の条文が出ます。</p>}
            </section>
          </div>

          <Disclosure summary={`${PARETO}の一覧（${data.counts.pareto}通り）`}>
            <FrontTable data={data} selected={sel} onSelect={(id) => { setSel(id); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
          </Disclosure>
          <Disclosure summary="探し方と、数値の読み方">
            <ul className="pls-body">
              <li>候補は今の通行ルールの型（RuleSpec）で表せる組み合わせです。自転車と電動キックボード（歩道モード）のそれぞれについて「今のまま（標識のある歩道だけ）／幅の条件なしで歩道を通れる／有効幅員2m・2.5m・3m・3.5m・4m以上の歩道を通れる」、歩道での速さは「徐行のまま／時速8km・6km・4km」、交差点の手前30mの速さは「定めなし／時速6km・4km・2km」（歩道での速さより遅いときだけ）。合わせて{num(data.counts.candidates)}通りです。配送ロボットは今の法律ですでに歩道を通れるので、変えていません。</li>
              <li>指標は6つです。便利さは「歩道を通れるようになる道路の長さ」「歩道で出せる速さ」「交差点の手前で出せる速さ」、安全は「簡易危険度が上がる区間の数」「止まりきれない角の数」「坂の区間で簡易危険度が上がる区間の数」。止まりきれない角は、角の見通しより止まるまでの距離が長い角です。見通しはPLATEAUの建物の壁と、目の高さに届く都市設備・街路樹・植え込みから計算しています（都市設備と植生のモデルは区の一部だけ）。交差点の手前の速さの規定がある案では、角へ向かう速さをその上限にして止まるまでの距離を計算します。坂はPLATEAUの道路（LOD3）の標高から求めた勾配が2%以上の区間です。</li>
              <li>速さを便利さに入れているのは、入れないと「時速4km」がどの指標でも損をしない案になってしまうからです。実際には、時速4kmで自転車に乗り続けるのは難しく、守る人の割合も変わるはずです。その違いは計算に入っていません（守る人の割合は今と同じと仮定）。「徐行」は時速10kmとみなしています。</li>
              <li>区内の評価は影響の大きい所を見つけるための簡易な指標です。数値は比べるための目安で、実際の事故の件数ではありません。上位の案は通りのシミュレーション（20回）でも確かめました。</li>
              <li>改正案の条文は決まったひな形で書き起こしました（AIは使っていません）。条文の文言と通行ルールの対応は、引用の文言・数値・条文からの読み返しで機械的に確かめています。AIを使ったのは、通りで確かめた案の読み返しだけです。書き起こした条文がねらいどおりのルールに読めるかを、1回ずつ確かめました。</li>
              <li>{openCornerText(data)}</li>
              <li>時速4kmの案は既定では並びに入れていません（「時速6km以上の案に限る」）。散布図では白抜きの点で示します。チェックを外すと並びに入り、「現実的か要検討」の印が付きます。</li>
              <li>簡易危険度は区間の途中の混み具合も含むため、速さを下げる案では、止まりきれない角が増えても、区間の簡易危険度は下がることがあります。</li>
              <li>探索にかかった時間：{num(data.timings.screenSec, 0)}秒（1案あたり約{num(data.timings.perCandidateSec * 8, 1)}秒を8つ同時に）。</li>
            </ul>
          </Disclosure>
        </>
      )}
    </div>
  );
}

/** 見本の番号（見本の並びの順） */
const sampleNoOf = (data: InverseData, id: string) => data.samples.findIndex((s) => s.id === id) + 1;
/** 交差点の手前の速さの事実（探索の結果から。古い JSON では出さない）。minAdded は負なら減る（2026-11-15） */
function approachFact(data: InverseData): string | null {
  const xs = (data.facts.byApproach ?? []).filter((x) => x.approachKmh != null && x.minAdded != null);
  if (!xs.length) return null;
  const change = (n: number) => (n > 0 ? `${num(n)}か所増える` : n < 0 ? `${num(-n)}か所減る` : "増えも減りもしない");
  const each = xs.map((x) => `時速${x.approachKmh}kmは${change(x.minAdded!)}`).join("・");
  const down = xs.filter((x) => x.minAdded! <= 0);
  if (!down.length) return `交差点の手前の速さを落とすと、止まりきれない角の増え方は小さくなります（いちばん少ない案で、${each}）。増えない案はありません。`;
  const fastest = Math.max(...down.map((x) => x.approachKmh!));
  const ok = xs.filter((x) => x.withoutMoreCorners > 0);
  // 交差点の手前の定めがなく、歩道を遅くして増えない案も内訳に入れる（監査 final-app 任-6。合計 252 = 15 + 45 + 192）
  const none = (data.facts.byApproach ?? []).find((x) => x.approachKmh == null && x.withoutMoreCorners > 0);
  const noneSpeeds = [...new Set(data.candidates.filter((c) => c.knobs.approachKmh == null && c.metrics.convKm > 0 && c.metrics.corners.after <= data.base.corners.after).map((c) => c.knobs.speedKmh))];
  // 「歩道を時速4kmにする案が15通り」だと、その案が全部で15通りと読める。その案のうち増えないのが15通り、の形にする（監査 final-recheck 推-1）
  const noneText = !none ? "" : noneSpeeds.length === 1 && noneSpeeds[0] != null
    ? `ほかに、交差点の手前の定めがなくても、歩道を時速${noneSpeeds[0]}kmにする案のうち${num(none.withoutMoreCorners)}通りは増えません。`
    : `ほかに、交差点の手前の定めがなくても増えない案が${num(none.withoutMoreCorners)}通りあります。`;
  return `交差点の手前を時速${fastest}km以下にすると、止まりきれない角の合計が今より増えない案があります（いちばん少ない案で、${each}）。増えない案は${ok.map((x) => `時速${x.approachKmh}kmで${num(x.withoutMoreCorners)}通り`).join("・")}です。${noneText}`;
}

/** 歩道を開く案のうち、新たに止まりきれなくなる角のいちばん少ない数（交差点の手前の速さを指定したときはその案だけ） */
function minNewlyDanger(data: InverseData, approachKmh?: number): number | null {
  const xs = data.candidates.filter((c) => c.metrics.convKm > 0 && (approachKmh === undefined || c.knobs.approachKmh === approachKmh)).map((c) => c.metrics.corners.newlyDanger);
  return xs.length ? Math.min(...xs) : null;
}
/** 「増えない案」が合計の話であることの注（事実の行） */
function newlyNote(data: InverseData): string {
  const min = minNewlyDanger(data);
  if (!data.facts.openWithoutMoreCorners || min == null) return "";
  return min > 0 ? `（合計の数です。歩道を開く案では、新たに止まりきれなくなる角がどの案でも${num(min)}か所以上出ます）` : "";
}
/** 探し方の説明の、歩道を開く案と止まりきれない角の文 */
function openCornerText(data: InverseData): string {
  const n = data.facts.openWithoutMoreCorners, open = num(data.facts.open);
  const min = minNewlyDanger(data), min2 = data.facts.byApproach ? minNewlyDanger(data, 2) : null;
  const out: string[] = [];
  if (!n) out.push(`歩道を開く${open}通りは、どれも止まりきれない角が今より増えます。`);
  // 解消する角は、どの案でも改正前に自転車が止まりきれなかった角（見本 3 は解消 155 = 自転車だけ 81 ＋ 自転車とキックボード 74。監査 final-recheck 必-1）
  else out.push(`歩道を開く${open}通りのうち、止まりきれない角の合計が今より増えない案は${num(n)}通りです。合計が増えないのは、すでに止まりきれない角（標識で今も自転車が歩道を通れる所の角）が、速さを落とすことで止まれるようになり、差し引きされるためです。`);
  if (min != null && min > 0) out.push(`${n ? "ただし、" : ""}歩道を開く案では、新たに止まりきれなくなる角がどの案でも出ます（いちばん少ない案で${num(min)}か所）。幅や速さの条件だけでは、角の危険は消せませんでした。`);
  if (min2 != null && min2 > 0) out.push("交差点の手前を時速2kmにしても、新たに止まりきれなくなる角は残ります。見通しが1.5m未満の角が残るためです（反応時間2.5秒の間に進む分だけで止まりきれません）。");
  return out.join("");
}

function Scatter({ data, ranking, axis, speed, approach, min6, selected, onSelect }: { data: InverseData; ranking: string[]; axis: Axis; speed: string; approach: string; min6: boolean; selected: string | null; onSelect: (id: string) => void }) {
  const W = 720, H = 440, ml = 64, mr = 28, mt = 34, mb = 52;
  const ax = AXES.find((a) => a.id === axis)!;
  const sf = SPEED_FILTERS.find((f) => f.id === speed)!, af = APPROACH_FILTERS.find((f) => f.id === approach)!;
  const filt = { label: approach === "all" ? sf.label : `${sf.label}・交差点の手前は${af.label}`, match: (c: InvCandidate) => sf.match(c) && af.match(c) };
  const pts = data.candidates.filter(filt.match);
  const all = [...data.candidates.map((c) => c.metrics), data.base, ...data.samples.map((s) => s.metrics)];
  const xMax = niceMax(Math.max(...all.map((m) => m.convKm)));
  const yMax = niceMax(Math.max(...all.map(ax.get)));
  const sx = (v: number) => ml + (v / xMax) * (W - ml - mr);
  // 上ほど少ない（安全）
  const sy = (v: number) => mt + (v / yMax) * (H - mt - mb);
  const rank = new Map(ranking.slice(0, 3).map((id, i) => [id, i + 1]));
  const ticks = (max: number) => { const n = Number.isInteger(max / 5) ? 5 : 4; return Array.from({ length: n + 1 }, (_, i) => (max / n) * i); };
  const sampleNo = (id: string) => sampleNoOf(data, id);
  const off = (c: InvCandidate) => min6 && isSlow(c);
  const order = [...pts].sort((a, b) => Number(!off(a)) - Number(!off(b)) || Number(a.pareto) - Number(b.pareto));
  return (
    <figure className="pls-scatter">
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`散布図。横軸は${CONV}、縦軸は${ax.label}（上ほど少ない）`}>
        {ticks(xMax).map((t) => <g key={`x${t}`}><line x1={sx(t)} x2={sx(t)} y1={mt} y2={H - mb} className="pls-scatter__grid" /><text x={sx(t)} y={H - mb + 20} textAnchor="middle" className="pls-scatter__tick">{num(t)}</text></g>)}
        {ticks(yMax).map((t) => <g key={`y${t}`}><line x1={ml} x2={W - mr} y1={sy(t)} y2={sy(t)} className="pls-scatter__grid" /><text x={ml - 8} y={sy(t) + 5} textAnchor="end" className="pls-scatter__tick">{num(t)}</text></g>)}
        <text x={(ml + W - mr) / 2} y={H - 10} textAnchor="middle" className="pls-scatter__label">{CONV}（km）→ 便利</text>
        <text transform={`translate(16 ${(mt + H - mb) / 2}) rotate(-90)`} textAnchor="middle" className="pls-scatter__label">{ax.short}　↑ 少ない（安全）</text>
        {order.map((c) => {
          const x = sx(c.metrics.convKm), y = sy(ax.get(c.metrics));
          const label = `${c.draft?.planName ?? c.id}。${num(c.metrics.convKm, 1)}km延びる。${ax.short}${num(ax.get(c.metrics))}`;
          // 「時速6km以上に限る」のときは、時速4kmの案を白抜きにして、並びと図を合わせる（監査 opus3 推-B）
          if (min6 && isSlow(c)) return <circle key={c.id} cx={x} cy={y} r={c.pareto ? 4.5 : 3} className="pls-pt pls-pt--off"><title>{label}（{isSlowCorner(c) ? "交差点の手前が時速2kmの案" : "時速4kmの案"}。並びに入れていない案）</title></circle>;
          if (!c.pareto) return <circle key={c.id} cx={x} cy={y} r={3} className="pls-pt"><title>{label}（{NOT_PARETO}）</title></circle>;
          return (
            <circle key={c.id} cx={x} cy={y} r={sel(c.id, selected) ? 8 : 5.5} className={`pls-pt pls-pt--front${sel(c.id, selected) ? " pls-pt--sel" : ""}`}
              tabIndex={0} role="button" aria-label={label} aria-pressed={sel(c.id, selected)}
              onClick={() => onSelect(c.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(c.id); } }}>
              <title>{label}</title>
            </circle>
          );
        })}
        {(() => {
          // 番号が重ならないよう、先に置いた番号から離れた位置を選ぶ（監査 opus2 推-6）
          const placed: [number, number][] = [];
          const OFFS: [number, number][] = [[14, -10], [14, 22], [-24, -10], [-24, 22], [0, -18], [0, 30]];
          return [...rank].map(([id, n]) => {
            const c = data.candidates.find((x) => x.id === id);
            if (!c || !filt.match(c)) return null;
            const x = sx(c.metrics.convKm), y = sy(ax.get(c.metrics));
            const off = OFFS.find(([dx, dy]) => placed.every(([px, py]) => Math.hypot(px - (x + dx), py - (y + dy)) > 18)) ?? OFFS[0];
            placed.push([x + off[0], y + off[1]]);
            return <g key={`r${id}`} pointerEvents="none"><circle cx={x} cy={y} r={11} className="pls-pt--rank" /><text x={x + off[0]} y={y + off[1]} className="pls-scatter__rank">{n}</text></g>;
          });
        })()}
        <g pointerEvents="none">
          <rect x={sx(data.base.convKm) - 6} y={sy(ax.get(data.base)) - 6} width={12} height={12} transform={`rotate(45 ${sx(data.base.convKm)} ${sy(ax.get(data.base))})`} className="pls-pt--law" />
          <text x={sx(data.base.convKm) + 12} y={sy(ax.get(data.base)) + 20} className="pls-scatter__note">現行法</text>
          {data.samples.map((s) => (
            <g key={s.id}>
              <rect x={sx(s.metrics.convKm) - 6} y={sy(ax.get(s.metrics)) - 6} width={12} height={12} className="pls-pt--sample" />
              <text x={sx(s.metrics.convKm) + (sampleNo(s.id) === 3 ? -50 : 10)} y={sy(ax.get(s.metrics)) + (sampleNo(s.id) === 2 ? -10 : sampleNo(s.id) === 3 ? 5 : 20)} className="pls-scatter__note">見本{sampleNo(s.id)}</text>
            </g>
          ))}
        </g>
      </svg>
      <figcaption className="pls-small">点は{num(pts.length)}通り（{filt.label}）{min6 && pts.some(isSlow) ? `。うち時速4kmの案と交差点の手前が時速2kmの案の${num(pts.filter(isSlow).length)}通りは並びに入れていないので、白抜きにしています` : ""}。現行法と見本は、同じ方法で計算した位置です。</figcaption>
    </figure>
  );
}
const sel = (id: string, s: string | null) => id === s;
function niceMax(v: number) {
  if (v <= 0) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 4, 5, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** 現行法との差のピル（改善＝緑、悪化＝赤、差なし＝灰。▲▼と文字を添える） */
function Delta({ d, unit, lowerIsBetter, upText, downText }: { d: number; unit: string; lowerIsBetter: boolean; upText?: string; downText?: string }) {
  if (Math.abs(d) < 1e-9) return <span className="pls-delta" data-dir="same">変わりません</span>;
  const worse = lowerIsBetter ? d > 0 : d < 0;
  const txt = d > 0 ? `▲ ${num(Math.abs(d), unit === "km" ? 1 : 0)}${unit}${upText ?? "増える"}` : `▼ ${num(Math.abs(d), unit === "km" ? 1 : 0)}${unit}${downText ?? "減る"}`;
  return <span className="pls-delta" data-dir={worse ? "worse" : "better"}>{txt}（{worse ? "悪化" : "改善"}）</span>;
}

function Detail({ c, data, lab, onTried }: { c: InvCandidate; data: InverseData; lab: Lab; onTried: () => void }) {
  const d = c.draft!;
  const m = c.metrics, b = data.base;
  const verified = data.verified.includes(c.id);
  const rows: Amendment[] = d.rows.map((r) => ({ docId: r.docId, articlePath: r.articlePath, oldText: r.oldText, newText: r.newText, reason: "" }));
  const articles = useMemo(() => applyDraft(lab.base, d.rows), [lab.base, d.rows]);
  const sample = data.samples.find((s) => s.candidateId === c.id);
  const sampleNo = sample ? sampleNoOf(data, sample.id) : 0;
  const ai = c.ai;
  const tryIt = () => { lab.tryPlan(c, articles, verified); onTried(); };
  // 公開版では、通りまで確かめた案だけ結果を用意している。ほかの案は条文を見るだけ（監査 opus2 必-3）
  const canRun = !IS_STATIC || verified;
  return (
    <article className="pls-card pls-explore__detail" aria-labelledby="inv-detail-h">
      <h3 id="inv-detail-h" className="pls-h3">{d.planName}</h3>
      <p className="pls-explore__chips">
        {verified && <Chip color="green">通りで確認済み</Chip>}
        <SlowChip c={c} />
        {sampleNo > 0 && <Chip>見本{sampleNo}と同じ</Chip>}
        {c.pareto && <Chip color="cyan">{PARETO_SHORT}</Chip>}
      </p>
      <div className="pls-btns pls-explore__try">
        {canRun
          ? <Button type="solid-fill" onClick={tryIt}>この案で試す</Button>
          : <Button type="outline" onClick={tryIt}>条文の画面で見る</Button>}
      </div>
      <p className="pls-small">{canRun ? "条文の画面の新旧対照表に読み込みます。そこから、いつもどおりシミュレーションを始められます。" : "公開版では、この案のシミュレーションの結果を用意していません。条文の画面で、改正案の条文だけを見られます（ローカル版なら試せます）。"}</p>
      {isSlow(c) && !isSlowCorner(c) && <p className="pls-small">時速4kmは歩く速さに近く、自転車で走り続けるのは難しい速さです。守る人の割合が変わることも計算に入っていないので、現実的かどうかは別に確かめる必要があります。</p>}
      {isSlowCorner(c) && <p className="pls-small">交差点の手前の時速2kmは、自転車では走り続けにくい速さで、手前30mを通るのに約54秒かかります。守る人の割合が変わることも計算に入っていないので、現実的かどうかは別に確かめる必要があります。</p>}
      <h4 className="pls-h5">ルールの要点</h4>
      <ul>{d.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
      <h4 className="pls-h5">区内の数値（現行法と比べて）</h4>
      <dl className="pls-explore__nums">
        <div><dt>{CONV}</dt><dd>{num(m.convKm, 1)}km <Delta d={m.convKm} unit="km" lowerIsBetter={false} upText="延びる" downText="縮む" /><br /><span className="pls-small">自転車 {num(m.km.bicycle.after, 1)}km・キックボード {num(m.km.escooter_sidewalk.after, 1)}km（今は {num(m.km.bicycle.before, 1)}km・{num(m.km.escooter_sidewalk.before, 1)}km）</span></dd></div>
        <div><dt>歩道を通る自転車の速さの上限</dt><dd>{speedText(c.knobs.speedKmh)} {c.knobs.speedKmh == null ? <span className="pls-delta" data-dir="same">変わりません</span> : <span className="pls-delta" data-dir="worse">▼ 遅くなる（便利さは悪化）</span>}<br /><span className="pls-small">今の「徐行」は時速10kmとみなして比べています。遅いほど安全ですが、便利さは下がります。</span></dd></div>
        <div><dt>交差点の手前の速さの上限</dt><dd>{c.knobs.approachKmh == null ? "定めなし" : `手前30m以内は時速${c.knobs.approachKmh}km`} {c.knobs.approachKmh == null ? <span className="pls-delta" data-dir="same">変わりません</span> : <span className="pls-delta" data-dir="worse">▼ 遅くなる（便利さは悪化）</span>}<br /><span className="pls-small">今は数値の定めがありません（歩道の「徐行」のまま）。止まりきれない角は、角へ向かう速さをこの上限にして数えます。</span></dd></div>
        <div><dt>簡易危険度が上がる区間</dt><dd>{num(m.riskUp)}区間 <Delta d={m.riskUp} unit="区間" lowerIsBetter /><br /><span className="pls-small">下がる区間は{num(m.riskDown)}区間</span></dd></div>
        <div><dt>止まりきれない角</dt><dd>{num(m.corners.after)}か所 <Delta d={m.corners.after - b.corners.after} unit="か所" lowerIsBetter /><br /><span className="pls-small">{baseCornerText(b)}</span></dd></div>
        <div><dt>坂の区間で簡易危険度が上がる区間</dt><dd>{num(m.slope.riskUp)}区間 <Delta d={m.slope.riskUp} unit="区間" lowerIsBetter /><br /><span className="pls-small">坂の区間は区内に{num(m.slope.links)}区間</span></dd></div>
      </dl>
      {c.street && <StreetCheck s={c.street} same={sameStreetCount(c, data)} />}
      <h4 className="pls-h5">条文と通行ルールの対応の確認</h4>
      <ul className="pls-explore__checks">
        <li data-ok={d.check.ok ? "" : undefined}>{d.check.ok ? "✓" : "✕"} 機械的な確認：根拠の文言{num(d.check.validate.quotes)}か所がすべて条文にあり、数値が文言から読め、条文から読み返したルールがねらいと同じです。</li>
        <li data-ok={ai?.status === "done" && ai.match ? "" : undefined}>{aiText(ai, verified)}</li>
      </ul>
      {ai?.status === "done" && ai.items && (
        <Disclosure summary="AIの読み返しの内容">
          <table className="dads-table__table pls-explore__ai" data-cell-border="bottom">
            <thead><tr><th scope="col">項目</th><th scope="col">ねらい</th><th scope="col">AIの読み取り</th></tr></thead>
            <tbody>{ai.items.map((x) => <tr key={x.label}><th scope="row">{x.label}</th><td>{x.expected}</td><td>{x.got}{x.match ? "（一致）" : "（違う）"}</td></tr>)}</tbody>
          </table>
        </Disclosure>
      )}
      <Disclosure summary={`改正案の条文（新旧対照表・${rows.length}か所）`}>
        <p className="pls-trial">この改正案は試しに作ったもので、法的な効力はありません。</p>
        <DiffTable rows={rows} articles={articles} />
      </Disclosure>
    </article>
  );
}

function aiText(ai: InvCandidate["ai"], verified: boolean): string {
  if (!verified || !ai) return "AIによる読み返し：未実施（通りで確かめた案だけに行いました）。";
  if (ai.status === "not_run") return `AIによる読み返し：未実施${ai.message ? `（${ai.message}）` : "。"}`;
  if (ai.status === "error") return "AIによる読み返し：うまくいきませんでした（記録に残しています）。";
  const n = ai.items?.length ?? 0;
  return ai.match
    ? `✓ AI（Opus 5.5）による読み返し：ねらいどおりのルールに読めました（${n}項目すべて一致${ai.sameMetrics ? "。AIの読み取りで計算し直しても、区内の数値は同じ" : ""}）。${ai.message ?? ""}`
    : `✕ AI（Opus 5.5）による読み返し：${n}項目のうち${ai.items?.filter((x) => !x.match).length}項目がねらいと違う読み方でした。条文の書き方を見直す余地があります。`;
}

/** 通りの値は、まとめと同じく現行法を100とした値で示す。目安の件数は括弧で添える（監査 final-app 推-6） */
function streetIdx(x: { before: number; after: number }): string {
  const raw = `（目安の件数 ${num(x.before, 1)} → ${num(x.after, 1)}）`;
  return x.before >= NEAR_ZERO ? `現行法100 → ${idxText((x.after / x.before) * 100)}${raw}` : `現行法ではほぼ0${raw}`;
}
const STREET_KEYS: MetricKey[] = ["ped_conflict_near_miss", "ped_conflict_severe", "corner_conflict"];
/** 同じ通りで確かめて、通りの値がまったく同じになったほかの案の数（監査 opus3 任-e） */
function sameStreetCount(c: InvCandidate, data: InverseData): number {
  const key = (x: InvCandidate) => x.street ? JSON.stringify([x.street.name, x.street.side, STREET_KEYS.map((k) => x.street!.metrics[k] && [x.street!.metrics[k].before, x.street!.metrics[k].after])]) : null;
  const k = key(c);
  return k ? data.candidates.filter((x) => x.id !== c.id && key(x) === k).length : 0;
}
function StreetCheck({ s, same }: { s: NonNullable<InvCandidate["street"]>; same: number }) {
  return (
    <>
      <h4 className="pls-h5">通りのシミュレーション（20回）</h4>
      <p className="pls-small">{s.name ?? "名前のない道路"}（{s.side === "left" ? "左" : "右"}側）で、改正の前後を同じ乱数で比べました。{same > 0 ? `ほかの${same}案も同じ通りで確かめました。この通りでは同じルールになるため、通りの値は同じになります。` : ""}</p>
      <ul className="pls-explore__street">
        {STREET_KEYS.filter((k) => s.metrics[k]).map((k) => {
          const x = s.metrics[k], def = METRICS[k];
          const dir = !x.significant ? "same" : (x.diff > 0) === def.lowerIsBetter ? "worse" : "better";
          return (
            <li key={k}>{def.table}：{streetIdx(x)}{" "}
              <span className="pls-delta" data-dir={dir}>{dir === "same" ? "はっきりした差なし" : `${x.diff > 0 ? "▲ 増える" : "▼ 減る"}（${dir === "worse" ? "悪化" : "改善"}）`}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function FrontTable({ data, selected, onSelect }: { data: InverseData; selected: string | null; onSelect: (id: string) => void }) {
  const rows = data.candidates.filter((c) => c.pareto).sort((a, b) => b.metrics.convKm - a.metrics.convKm || a.metrics.riskUp - b.metrics.riskUp);
  return (
    <div className="dads-table pls-scroll">
      <table className="dads-table__table" data-cell-border="bottom">
        <thead><tr><th scope="col">案</th><th scope="col">延びる延長（合計）</th><th scope="col">歩道での速さ</th><th scope="col">交差点の手前の速さ</th><th scope="col">簡易危険度が上がる区間</th><th scope="col">止まりきれない角</th><th scope="col">坂で簡易危険度が上がる区間</th><th scope="col"><span className="dads-u-visually-hidden">操作</span></th></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id} aria-current={c.id === selected ? "true" : undefined}>
              <th scope="row">{c.draft?.planName}{data.verified.includes(c.id) && <> <Chip color="green">通りで確認済み</Chip></>}{isSlow(c) && <> <SlowChip c={c} /></>}</th>
              <td>{num(c.metrics.convKm, 1)}km</td><td>{speedText(c.knobs.speedKmh)}</td><td>{approachText(c.knobs.approachKmh)}</td><td>{num(c.metrics.riskUp)}</td><td>{num(c.metrics.corners.after)}</td><td>{num(c.metrics.slope.riskUp)}</td>
              <td><Button type="text" size="sm" onClick={() => onSelect(c.id)}>詳しく見る</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
