// 画面 2「まとめ」。結論（定型文）・通行ルールの変化・数値 4 枚・2D 地図・仮定と限界。その下に開閉する詳細。
// PC の配置（ダッシュボード型）: 上段は全幅（完了の帯・見出し・結論・数値 4 枚）、中段は左に地図（約 60%）・右に通行ルールの変化と変化の大きい通り、
// 下段は仮定と限界と開閉する詳細（全幅）。印刷では 1 カラムに戻し、通行ルールの変化は結論の直後に出す（A4 の作りを保つ）。
import { lazy, Suspense, useMemo, useState } from "react";
import type { MetricKey } from "@pls/schema";
import { MOB_LABEL, METRICS, ZONE_LABEL, fmtDuration, num, pathJa } from "../copy.ts";
import { Banner, Button, Chip, Disclosure } from "../components/dads.tsx";
import { DiffTable, keyOf } from "../components/DiffTable.tsx";
import { RulesTable } from "../components/RulesTable.tsx";
import { WebGLBoundary } from "../components/WebGLBoundary.tsx";
import { amendmentsBetween } from "../lib/amend.ts";
import { NEAR_ZERO, TRIALS, buildSummary, idxText, issueText, metricViews, pinnedCornerLimits, riskCornerNote, riskMove, splitParen, streetName, streetReason, streetSubject, timesText, type MetricView } from "../lib/summary.ts";
import { IS_STATIC } from "../api.ts";
import evalFast from "../../../data/eval/fast-claude-cli.json";
import type { Lab } from "../App.tsx";
import type { RunSummary } from "../types.ts";

const CityMap2D = lazy(() => import("../map/CityMap2D.tsx"));
const StreetDetail = lazy(() => import("../details/StreetDetail.tsx"));
const Map3D = lazy(() => import("../map/Map3D.tsx"));

/** 「仮定と限界」の歩行者の量の文（較正のしかたで変える。古い結果では較正の情報がない） */
function pedLimitText(c: RunSummary["pedCalibration"]): string {
  if (c?.method === "area_station_ridership")
    return `歩行者の量は建物の用途と床面積から見積もり、全体を${num(c.pedScale, 2)}倍にしています。この倍率は大手町・丸の内・有楽町の駅の乗り降りの人数${ridershipText(c)}を鉄道を使う人の割合${c.railShare ? `（${num(c.railShare * 100, 1)}%）` : ""}で割った、地区に出入りする人の数に合わせたものです。通りごとの実測とは比べていません。`;
  if (c?.method === "points") return `歩行者の量は建物の用途と床面積から見積もったうえで、実測のある地点に合うよう全体を${num(c.pedScale, 2)}倍にしています。`;
  return "交通量は建物の用途と床面積から見積もった値で、実測ではありません。";
}

/** 「（1日117万人）」。古い結果で人数がなければ空 */
const ridershipText = (c: NonNullable<RunSummary["pedCalibration"]>) => (c.ridershipPerDay ? `（1日${num(Math.round(c.ridershipPerDay / 10000))}万人）` : "");

export function SummaryScreen({ lab, headingRef }: { lab: Lab; headingRef: React.RefObject<HTMLHeadingElement> }) {
  const done = lab.done!;
  const r = done.result;
  const rows = useMemo(() => amendmentsBetween(lab.base, done.articles), [lab.base, done.articles]);
  const s = useMemo(() => buildSummary(r, done.planName, rows.map((x) => x.articlePath)), [r, done.planName, rows]);
  const [sel, setSel] = useState<string | null>(null);
  const [streetOpen, setStreetOpen] = useState(false);
  // 地図の表示: 区内の 2D（軽い）か、シミュレーションした通りの PLATEAU 3D（建物 LOD2・道路 LOD3）
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [k3d, setK3d] = useState(0);
  const hasAi = rows.some((x) => done.aiKeys.has(keyOf(x)));
  const stale = JSON.stringify(done.articles) !== JSON.stringify(lab.articles);
  const c = r.summary.city;
  const st = r.summary.street;
  const views = metricViews(r);
  const pinned = pinnedCornerLimits(r, views);
  const cityRows = r.city?.links ?? [];
  const top = c.topStreets;
  const warnings = useMemo(() => {
    const t = r.summary.warnings.map(issueText);
    const shown = [...new Set(t.filter((x): x is string => !!x))];
    return { shown, hidden: t.filter((x) => !x).length, length: r.summary.warnings.length };
  }, [r]);

  const rulesTable = (variant: "side" | "print") => s.diffs.length ? (
    <div className={variant === "print" ? "pls-scroll" : undefined}>
      <figure className="dads-table">
        <table className="dads-table__table pls-rule-changes" data-cell-border="bottom" data-size="dense">
          <caption className="dads-u-visually-hidden">改正で変わる通行ルール</caption>
          <thead><tr>
            <th className="dads-table__col-header" scope="col">種類</th>
            <th className="dads-table__col-header" scope="col">場所</th>
            <th className="dads-table__col-header" scope="col">変わる点</th>
            {variant === "print" && <th className="dads-table__col-header" scope="col">根拠になった条文</th>}
          </tr></thead>
          <tbody>
            {s.diffs.map((d, i) => {
              const quote = d.quote ? <>「{d.quote}」{d.articlePath && <span className="pls-muted">（{pathJa(d.articlePath)}）</span>}</> : <span className="pls-muted">—</span>;
              return (
                <tr key={i}>
                  <th scope="row" className="dads-table__row-header">{d.mob ? MOB_LABEL[d.mob] : "車"}</th>
                  <td>{d.zone ? `${ZONE_LABEL[d.zone]}${d.mergedBike ? "（自転車通行部分を含む）" : ""}` : "—"}</td>
                  {variant === "print" ? <><td>{d.change}</td><td>{quote}</td></> : (
                    <td>{d.change}{d.quote && <p className="pls-rule-quote"><span className="dads-u-visually-hidden">根拠になった条文：</span>{quote}</p>}</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </figure>
    </div>
  ) : <p className="pls-empty">通行ルールが変わる所はありません。</p>;

  const actions = (where: "top" | "end") => (
    <div className={`pls-btns pls-no-print ${where === "top" ? "pls-dash__actions" : "pls-end"}`}>
      <Button type={where === "top" ? "solid-fill" : "outline"} size={where === "top" ? "md" : "lg"} onClick={lab.backToLaw}>条文に戻って直す</Button>
      <Button type="outline" size={where === "top" ? "md" : "lg"} onClick={() => window.print()}>印刷・PDFで保存</Button>
    </div>
  );

  return (
    <div className="pls-dash">
      {stale && (
        <Banner type="warning" chip title="条文が変わりました">
          <p>今のまとめは書き換える前の条文の結果です。条文に戻って、もう一度「シミュレーションを開始」を押してください。</p>
        </Banner>
      )}
      {!stale && (
        <div className="pls-banner--slim">
          <Banner type="success" title="シミュレーションが完了しました">
            <p>{st ? `${streetReason(r)}現行法と改正案をそれぞれ${num(TRIALS)}回試しました。` : "千代田区の道路に当てはめました。"}{IS_STATIC ? "公開版では、前もって作った結果を表示しています。" : `かかった時間は${fmtDuration(done.seconds)}です。`}</p>
          </Banner>
        </div>
      )}

      <section className="pls-dash__top" aria-labelledby="summary-h">
        <div className="pls-dash__head">
          <div>
            <hgroup className="dads-heading pls-h1" data-size="32">
              <p className="dads-heading__shoulder">手順3／3</p>
              <h1 className="dads-heading__heading" id="summary-h" ref={headingRef} tabIndex={-1}>まとめ</h1>
            </hgroup>
            <p className="pls-compare">「{done.planName}」と現行法の比較　<Chip>法的な効力なし</Chip></p>
            {hasAi && <p className="pls-small"><Chip color="purple" style="filled-1">AI起草</Chip> この改正案には、AIが起草した条文が含まれます。</p>}
          </div>
          {actions("top")}
        </div>

        <div className="pls-dash__lead">
          <p className="pls-conclusion">{s.lead.join("")}</p>
          {s.paras.map((p, i) => <p key={i} className="pls-body">{p.join("")}</p>)}
        </div>

        <div className="pls-print-only">
          <h2 className="pls-h2">通行ルールの変化</h2>
          {rulesTable("print")}
        </div>

        <ul className="pls-stats" aria-label="主な数値">
          {s.cards.map((cd, i) => (
            <li key={i} className="pls-stat">
              <p className="pls-stat__label">{cd.label}</p>
              <p className="pls-stat__value" data-dir={cd.dir}>{cd.value}</p>
              <p className="pls-stat__delta" data-dir={cd.dir}>{splitParen(cd.delta).map((x, j) => x.paren ? <span key={j} className="pls-nowrap">{x.text}</span> : x.text)}</p>
              {cd.notes.map((n, j) => <p key={j} className="pls-stat__note">{n}</p>)}
            </li>
          ))}
        </ul>
      </section>

      <section className="pls-city" aria-labelledby="city-h">
        <div className="pls-city__map">
          <h2 className="pls-h2" id="city-h">千代田区の道路</h2>
          <p className="pls-city__about">歩道の幅と坂の勾配はPLATEAUの道路モデルから、角の見通しは建物・都市設備・植生のモデルから、歩行者の量は建物モデルから求めています。簡易危険度は歩行者の混み具合、歩道を通る車両の量と速さ（坂では向きで変わります）、通りの両端の角で止まりきれるかから出した値です。</p>
          {st && (
            <div className="pls-seg pls-no-print" role="group" aria-label="地図の表示">
              <button type="button" className="pls-seg__btn" aria-pressed={view === "2d"} onClick={() => setView("2d")}>千代田区の全体（2D）</button>
              <button type="button" className="pls-seg__btn" aria-pressed={view === "3d"} onClick={() => setView("3d")}>{streetName(r)}を3Dで（PLATEAU）</button>
            </div>
          )}
          {view === "3d" && st ? (
            <WebGLBoundary onRetry={() => setK3d(k3d + 1)} onBack={() => setView("2d")}>
              <Suspense fallback={<p role="status" className="pls-map-loading">3D地図を読み込んでいます</p>}>
                <Map3D key={k3d} section={st.section} spec={r.amended.spec} demand={st.demand ?? null} ends={st.ends} focus="corner" />
              </Suspense>
            </WebGLBoundary>
          ) : cityRows.length ? (
            <Suspense fallback={<p role="status" className="pls-map-loading">読み込んでいます</p>}>
              <CityMap2D rows={cityRows} top={top} selected={sel} onSelect={setSel} corners={r.city?.corners} />
            </Suspense>
          ) : <p className="pls-empty">千代田区の道路データがありません。</p>}
          {view === "2d" && <p className="pls-small">地図の道路や角の印を押すと、その場所の値が表示されます。</p>}
        </div>
        <div className="pls-city__list">
          <div className="pls-print-hide">
            <h2 className="pls-h3">通行ルールの変化</h2>
            {rulesTable("side")}
          </div>
          <h3 className="pls-h3">{top.some((t) => riskMove(t) !== "same") ? "変化の大きい通り" : "通行ルールが変わる主な通り"}</h3>
          {top.length ? (
            <figure className="dads-table">
              <table className="dads-table__table" data-cell-border="bottom" data-size="dense">
                <caption className="dads-u-visually-hidden">簡易危険度の変化の大きい通り</caption>
                <thead><tr>
                  <th className="dads-table__col-header" scope="col">通り</th>
                  <th className="dads-table__col-header" scope="col">歩道の幅</th>
                  <th className="dads-table__col-header" scope="col">簡易危険度</th>
                </tr></thead>
                <tbody>
                  {top.map((t, i) => {
                    const mv = riskMove(t);
                    // 同じ名前の通りが並ぶときは「（区間2）」で分け、シミュレーションした行に印を付ける（監査 opus2 推-11）
                    const same = top.filter((x) => x.name && x.name === t.name);
                    const part = same.length > 1 ? `（区間${same.indexOf(t) + 1}）` : "";
                    return (
                      <tr key={t.linkId} aria-selected={sel === t.linkId}>
                        <th scope="row" className="dads-table__row-header">
                          <button type="button" className="pls-link-btn" data-street={i + 1} onClick={() => setSel(t.linkId)}>
                            <span className="pls-map-pin pls-map-pin--legend"><span>{i + 1}</span></span>{t.name ?? "名前のない道路"}{part}
                          </button>
                          {st?.linkId === t.linkId && <><br /><Chip color="cyan">シミュレーションした通り</Chip></>}
                        </th>
                        <td>{num(t.widthM, 1)}m</td>
                        <td><span className="pls-delta" data-dir={mv === "up" ? "worse" : mv === "down" ? "better" : "same"}>{mv === "up" ? "▲ 上がる" : mv === "down" ? "▼ 下がる" : "ほとんど変わらない"}</span><br /><span className="pls-muted">{mv === "same" ? `${num(t.riskBefore, 2)}のまま` : `${num(t.riskBefore, 2)}から${num(t.riskAfter, 2)}に`}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </figure>
          ) : <p className="pls-empty">簡易危険度が大きく変わる通りはありません。</p>}
          {top.length > 0 && <p className="pls-small">歩道の幅は通りの両側のうち、簡易危険度がいちばん変わった側の幅です（植樹帯を含みます）。</p>}
          {st && top.some((t) => t.linkId === st.linkId) && <p className="pls-small">簡易危険度は区内の通りを比べるための目安で、通りのシミュレーション（ヒヤリハットなど）とは別に計算しています。そのため、同じ通りでも向きが逆になることがあります。</p>}
          {st && <Button type="text" size="sm" onClick={() => { setStreetOpen(true); setTimeout(() => document.getElementById("street-sum")?.scrollIntoView({ block: "start" }), 50); }}>{streetName(r)}の詳細を見る</Button>}
        </div>
      </section>

      <section className="pls-dash__limits" aria-labelledby="limits-h">
        <h2 className="pls-h2" id="limits-h">仮定と限界</h2>
        <Banner type="warning" chip title="数値は、案どうしを比べるための目安です" headingLevel={3}>
          <ul className="pls-limits">
            <li>{pedLimitText(r.summary.pedCalibration)}</li>
            {r.summary.pedCalibration?.method === "area_station_ridership" && <li>歩行者の量を半分や2倍にしても、見本1〜3で、簡易危険度が上がるか下がるかの向きは変わりませんでした（見本2は2倍で上がる区間が1つ出ます）。通りのシミュレーションでヒヤリハットが増える向きも、見本1と見本3では変わりませんでした。見本2は2倍にするとシミュレーションする通りが変わり（都道405号）、はっきりした差は出ませんでした。上がる・下がる区間の数は、歩行者の量で変わります。</li>}
            <li>ルールを守る人の割合なども仮の値にして、現行法と改正案でそろえています。</li>
            <li>交差点は角の見通しと出会い頭だけを扱っています。信号と右左折は扱っていません。件数は増えたか減ったかの向きを見てください。</li>
            <li>角の見通しはPLATEAUの建物の壁と、目の高さに届く都市設備・街路樹・植え込みから計算しています。都市設備と植生のモデルがあるのは区の一部（東京駅のまわりなど）だけで、そのほかの場所の街路樹は入っていません。塀は向こうが見える柵と見分けられないため、目の高さより高い物（8件）しか入れていません。駐車車両も入っていないので、実際にはもっと見通しの悪い角があります。</li>
            <li>止まるまでの距離では、自転車と電動キックボードの反応時間を速さによらず2.5秒（自転車の設計値）にしています。文献では、反応時間は速さよりも「止まることを予期しているか」で変わり、予期しないときの実測も2.5秒より短めです。そのため、止まりきれない角は多めに出ます（1.0秒にすると、見本1では1,025か所が616か所になります）。また、現行法の「徐行」も時速10kmとみなすため、今の法律のままでも止まりきれない角が出ます。</li>
            <li>角での出会い頭は、止まりきれない車両が歩く人と同じ時に角に入る回数だけを数えています。ぶつかる速さ（けがの重さ）と、歩く人がよけたり止まったりすることは入っていません。見通しは2人が角の交点から同じ距離にいるとして測っています。</li>
            {/* 「主な理由」の文は段落 2 に出すので、ここでは仮定（反応時間）の文だけにする（監査 final-recheck 任-2） */}
            {pinned.reaction && <li>この案の通りの先の角の結果は仮定で変わります。{pinned.reaction}</li>}
            <li>歩道の幅は植樹帯を含みます。千代田区の道路モデルはLOD3でも植樹帯を分けていないためです。</li>
            {riskCornerNote(r) && <li>{riskCornerNote(r)}</li>}
            {(r.summary.notes ?? []).map((n, i) => <li key={`n${i}`}>{n}</li>)}
          </ul>
        </Banner>
      </section>
      <section className="pls-details" aria-labelledby="details-h">
          <h2 className="pls-h2 pls-no-print" id="details-h">詳細</h2>
          <Disclosure summary="読み取った通行ルール">
            <RulesTable spec={r.amended.spec} before={r.base.spec} />
            {warnings.length > 0 && (
              <>
                <h4 className="pls-h5">要確認の点（{r.summary.warnings.length}件）</h4>
                <ul>
                  {warnings.shown.map((w, i) => <li key={i}>{w}</li>)}
                  {warnings.hidden > 0 && <li>ほかに{warnings.hidden}件、読み取った値に確かめる必要のある点があります。</li>}
                </ul>
              </>
            )}
          </Disclosure>
          {st && (
            <Disclosure id="street-sum" summary={`通りのシミュレーション（${streetName(r)}）`} open={streetOpen} onToggle={setStreetOpen}>
              {streetOpen && <Suspense fallback={<p role="status">読み込んでいます</p>}><StreetDetail result={r} /></Suspense>}
            </Disclosure>
          )}
          {st && (
            <Disclosure summary={`すべての指標（${views.length}）`}>
              <p>{streetSubject(r)}での値です。件数は実際の数ではなく、案どうしを比べるための目安です。そのため、件数の指標は現行法を100としたときの値で示し、件数（100m・1時間あたり）は目安として添えています。</p>
              <p>現行法と改正案は、同じ条件で{num(TRIALS)}回ずつ試して比べています。差が試行ごとのばらつきより小さいときは「はっきりした差なし」としています。</p>
              <div className="pls-scroll">
                <figure className="dads-table">
                  <table className="dads-table__table pls-num-table" data-cell-border="bottom" data-size="dense">
                    <caption className="dads-u-visually-hidden">すべての指標</caption>
                    <thead><tr>
                      <th className="dads-table__col-header" scope="col">指標</th>
                      <th className="dads-table__col-header" scope="col">現行法</th>
                      <th className="dads-table__col-header" scope="col">改正案</th>
                      <th className="dads-table__col-header" scope="col">判定</th>
                    </tr></thead>
                    <tbody>
                      {views.map((v) => <MetricRow key={v.key} v={v} />)}
                    </tbody>
                  </table>
                </figure>
              </div>
            </Disclosure>
          )}
          <Disclosure summary="新旧対照表">
            <DiffTable rows={rows} articles={done.articles} aiKeys={done.aiKeys} />
            <p className="pls-small">下線の部分が改正する部分です。</p>
          </Disclosure>
          <Disclosure summary="使ったAIとデータ">
            <dl className="dads-description-list pls-dl">
              <div className="dads-description-list__item"><dt>条文の読み取り</dt><dd>{done.fixed ? (done.inverse ? "ひな形で書き起こした条文なので、ひな形から決まる読み取り結果を使いました（AIは使っていません）。" : "見本に同梱した読み取り結果を使いました（AIは使っていません）。") : `${done.providerLabel}。${r.amended.cached ? "前回の読み取り結果を使いました。" : r.timings.amend ? `読み取りに${fmtDuration(r.timings.amend)}かかりました。` : ""}`}</dd></div>
              <div className="dads-description-list__item"><dt>処理にかかった時間</dt><dd>{(["base", "amend", "city", "street"] as const).filter((k) => r.timings[k] != null).map((k) => `${{ base: "現行法の読み取り", amend: "改正の読み取り", city: "千代田区の道路への当てはめ", street: "通りのシミュレーション" }[k]} ${fmtDuration(r.timings[k]!)}`).join("、") || "—"}{IS_STATIC ? "（公開版の結果を作ったときの時間）" : ""}</dd></div>
              <div className="dads-description-list__item"><dt>読み取りの確かさ（測定）</dt><dd>{evalText()}</dd></div>
              <div className="dads-description-list__item"><dt>千代田区の道路</dt><dd>歩道のある{num(c.screened)}区間。3D都市モデル（Project PLATEAU）の道路モデルと建物モデルから作りました。西側の道路モデルがLOD1だけの区間は、歩道の幅を推計しています。</dd></div>
              <div className="dads-description-list__item"><dt>坂と角</dt><dd>勾配は道路モデル（LOD3）の路面の標高から求めました（LOD3のある区間だけ）。角の見通しは建物モデル（LOD2）の壁と、都市設備・植生モデル（LOD3）のうち目の高さに届く物を、目の高さで切った線から計算しました{c.corners ? `（歩道に面した角${num(c.corners.assessed)}か所）` : ""}。止まるまでの距離は自転車の設計で使われる式（反応2.5秒、濡れた路面）で見積もっています。</dd></div>
              <div className="dads-description-list__item"><dt>歩行者の量</dt><dd>建物モデルの用途と床面積に、国土交通省「大規模開発地区関連交通計画マニュアル」の原単位を掛けて見積もりました。{r.summary.pedCalibration?.method === "area_station_ridership" ? `そのうえで、大手町・丸の内・有楽町地区の駅の乗降者数（1日${num(Math.round((r.summary.pedCalibration.ridershipPerDay ?? 0) / 10000))}万人、大丸有まちづくり協議会）と、事務所を発着する人の鉄道の割合（${num(Math.round((r.summary.pedCalibration.railShare ?? 0) * 1000) / 10, 1)}%、東京都市圏パーソントリップ調査）から地区の人の出入りを求め、それに合うよう全体を${num(r.summary.pedCalibration.pedScale, 2)}倍にしました。` : ""}</dd></div>
              <div className="dads-description-list__item"><dt>出典</dt><dd>
                3D都市モデル（Project PLATEAU）千代田区（2025年度）（国土交通省）を加工して作成／地理院タイル（国土地理院）／© OpenStreetMap contributors（ODbL）／「交通規制情報」（公益財団法人日本道路交通情報センター）を加工して作成／e-Govの法令データ
              </dd></div>
            </dl>
          </Disclosure>
      </section>
      {actions("end")}
    </div>
  );
}

/** 測定の記録（data/eval/fast-claude-cli.json）を、正直に読める文に（監査 v4 軽3） */
function evalText(): string {
  const who = evalFast.provider === "claude-cli" ? "Opus 5.5" : "AI";
  const cov = /（(\d+)\/(\d+)）/.exec(String(evalFast.interpret.coverageOfGoldLawValues));
  const acc = /（(\d+)\/(\d+)）/.exec(String(evalFast.interpret.accuracyOfLlmValues));
  if (!cov || !acc) return `現行法の20条（41の規定）を${who}で読み取り、あらかじめ条文から作った値（専門家の確認前）と比べて確かさを測っています。`;
  const [n, total] = [Number(cov[1]), Number(cov[2])];
  const match = Number(acc[1]);
  return `現行法の20条（41の規定）を${who}で読み取って測りました。条文に定めのある${total}項目のうち、${n}項目をAIが読み取りました。${match === n ? `その${n}項目すべて` : `そのうち${match}項目`}があらかじめ条文から作った値（専門家の確認前）と一致しました。残りの${total - n}項目はその値で補っています。既定のDeepSeekでの測定はまだありません。`;
}

function MetricRow({ v }: { v: MetricView }) {
  const d = METRICS[v.key];
  const count = d.kind === "count";
  const est = (x: number) => num(x, x < 10 ? 1 : 0);
  const cell = (x: number, isAfter: boolean) => {
    if (d.kind === "ratio") return `${num(x * 100, 1)}%`;
    if (d.kind === "los") return "ABCDEF"[Math.max(0, Math.min(5, Math.round(x) - 1))];
    // 現行法がほぼ0の件数は、現行法を100とした値を出さない（母数が小さいと大きく見えるため。監査 opus3 任-g）
    // そのときの改正案の欄は「—」にせず、「ほぼ0から増える」と書く（「—」は値がないように見えるため。監査 final-app 任-3）
    const main = v.idx == null ? (x < NEAR_ZERO ? "ほぼ0" : "ほぼ0から増える") : isAfter ? idxText(v.idx) : "100";
    return <>{main}<br /><span className="pls-muted pls-small">目安 {est(x)}</span></>;
  };
  const moveWord = v.move === "same" ? "はっきりした差なし" : d.kind === "ratio" ? (v.move === "down" ? "下がる" : "上がる") : v.move === "down" ? "減る" : "増える";
  // neutral（通れる場所が変わり、数え方そのものが変わる指標）は、差があるので灰色にせず、良し悪しを付けない印にする
  const judge = v.dir === "better" ? "改善" : v.dir === "worse" ? "悪化" : v.dir === "neutral" ? "判定なし" : "";
  const times = count ? timesText(v.idx) : null;
  return (
    <tr>
      <th scope="row" className="dads-table__row-header">{d.table}<br /><span className="pls-muted">{count ? "現行法を100とした値" : d.unit}</span></th>
      <td className="pls-num">{cell(v.m.before, false)}</td>
      <td className="pls-num">{cell(v.m.after, true)}</td>
      <td>
        <span className="pls-delta" data-dir={v.dir}>{v.move === "same" ? moveWord : `${v.move === "down" ? "▼" : "▲"} ${moveWord}${judge ? `（${judge}）` : ""}`}</span>
        {times && v.move !== "same" && <><br /><span className="pls-muted">{times}</span></>}
        {v.neutralNote && <><br /><span className="pls-muted">{v.neutralNote}</span></>}
      </td>
    </tr>
  );
}
