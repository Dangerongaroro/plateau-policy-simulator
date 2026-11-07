// 画面 2「まとめ」。結論（定型文）・通行ルールの変化・数値 4 枚・2D 地図・仮定と限界。その下に開閉する詳細。
import { lazy, Suspense, useMemo, useState } from "react";
import type { MetricKey } from "@pls/schema";
import { MOB_LABEL, METRICS, ZONE_LABEL, fmtDuration, num, pathJa, pctAbs } from "../copy.ts";
import { Banner, Button, Chip, Disclosure } from "../components/dads.tsx";
import { DiffTable, keyOf } from "../components/DiffTable.tsx";
import { RulesTable } from "../components/RulesTable.tsx";
import { amendmentsBetween } from "../lib/amend.ts";
import { buildSummary, metricViews, streetName } from "../lib/summary.ts";
import evalFast from "../../../data/eval/fast-claude-cli.json";
import type { Lab } from "../App.tsx";

const CityMap2D = lazy(() => import("../map/CityMap2D.tsx"));
const StreetDetail = lazy(() => import("../details/StreetDetail.tsx"));

export function SummaryScreen({ lab, headingRef }: { lab: Lab; headingRef: React.RefObject<HTMLHeadingElement> }) {
  const done = lab.done!;
  const r = done.result;
  const rows = useMemo(() => amendmentsBetween(lab.base, done.articles), [lab.base, done.articles]);
  const s = useMemo(() => buildSummary(r, done.planName, rows.map((x) => x.articlePath)), [r, done.planName, rows]);
  const [sel, setSel] = useState<string | null>(null);
  const [streetOpen, setStreetOpen] = useState(false);
  const hasAi = rows.some((x) => done.aiKeys.has(keyOf(x)));
  const stale = JSON.stringify(done.articles) !== JSON.stringify(lab.articles);
  const c = r.summary.city;
  const st = r.summary.street;
  const views = metricViews(r);
  const cityRows = r.city?.links ?? [];
  const top = c.topStreets;

  return (
    <>
      <div className="pls-col">
        {stale && (
          <Banner type="warning" chip title="条文が変わりました">
            <p>今のまとめは、変える前の条文の結果です。条文に戻って、もう一度「シミュレーションを開始」を押してください。</p>
          </Banner>
        )}
        <Banner type="success" title="シミュレーションが完了しました">
          <p>{st ? `改正後の条文で${num(20)}回試行しました。` : "千代田区の道路に当てはめました。"}かかった時間は{fmtDuration(done.seconds)}です。</p>
        </Banner>
        <hgroup className="dads-heading pls-h1" data-size="32">
          <p className="dads-heading__shoulder">手順3／3</p>
          <h1 className="dads-heading__heading" ref={headingRef} tabIndex={-1}>まとめ</h1>
        </hgroup>
        <p className="pls-compare">「{done.planName}」と現行法の比較　<Chip>試案</Chip></p>
        {hasAi && <p className="pls-small"><Chip color="purple" style="filled-1">AI起草</Chip> この改正案には、AIが起草した条文が含まれます。</p>}

        <p className="pls-conclusion">{s.lead}</p>
        {s.body.length > 0 && <p className="pls-body">{s.body.join("")}</p>}

        <h2 className="pls-h2">通行ルールの変化</h2>
        {s.diffs.length ? (
          <div className="pls-scroll pls-wide-table">
            <figure className="dads-table">
              <table className="dads-table__table" data-cell-border="bottom" data-size="dense">
                <caption className="dads-u-visually-hidden">改正で変わる通行ルール</caption>
                <thead><tr>
                  <th className="dads-table__col-header" scope="col">種類</th>
                  <th className="dads-table__col-header" scope="col">場所</th>
                  <th className="dads-table__col-header" scope="col">変わる点</th>
                  <th className="dads-table__col-header" scope="col">根拠になった条文</th>
                </tr></thead>
                <tbody>
                  {s.diffs.map((d, i) => (
                    <tr key={i}>
                      <th scope="row" className="dads-table__row-header">{d.mob ? MOB_LABEL[d.mob] : "車"}</th>
                      <td>{d.zone ? `${ZONE_LABEL[d.zone]}${d.mergedBike ? "（自転車通行部分を含む）" : ""}` : "—"}</td>
                      <td>{d.change}</td>
                      <td>{d.quote ? <>「{d.quote}」{d.articlePath && <span className="pls-muted">（{pathJa(d.articlePath)}）</span>}</> : <span className="pls-muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </figure>
          </div>
        ) : <p className="pls-empty">通行ルールが変わる所はありません。</p>}
      </div>

      <ul className="pls-stats" aria-label="主な数値">
        {s.cards.map((cd, i) => (
          <li key={i} className="pls-stat">
            <p className="pls-stat__label">{cd.label}</p>
            <p className="pls-stat__value" data-dir={cd.dir}>{cd.value}</p>
            <p className="pls-stat__delta" data-dir={cd.dir}>{cd.delta}</p>
            {cd.notes.map((n, j) => <p key={j} className="pls-stat__note">{n}</p>)}
          </li>
        ))}
      </ul>

      <section className="pls-wide" aria-labelledby="city-h">
        <div className="pls-col pls-col--flush">
          <h2 className="pls-h2" id="city-h">千代田区の道路</h2>
          <p>歩道の幅はPLATEAUの道路モデルから、歩行者の量は建物モデルから求めています。簡易危険度は、歩行者の混み具合と、歩道を通る車両の量と速さから出した値です。</p>
        </div>
        <div className="pls-city">
          <div className="pls-city__map">
            {cityRows.length ? (
              <Suspense fallback={<p role="status" className="pls-map-loading">読み込んでいます</p>}>
                <CityMap2D rows={cityRows} top={top} selected={sel} onSelect={setSel} />
              </Suspense>
            ) : <p className="pls-empty">千代田区の道路データがありません。</p>}
            <p className="pls-small">地図の道路を押すと、その区間の値が表示されます。</p>
          </div>
          <div className="pls-city__list">
            <h3 className="pls-h3">変化の大きい通り</h3>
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
                      const up = t.riskAfter > t.riskBefore;
                      return (
                        <tr key={t.linkId} aria-selected={sel === t.linkId}>
                          <th scope="row" className="dads-table__row-header">
                            <button type="button" className="pls-link-btn" onClick={() => setSel(t.linkId)}>{i + 1}　{t.name ?? "名前のない道路"}</button>
                          </th>
                          <td>{num(t.widthM, 1)}m</td>
                          <td><span className="pls-delta" data-dir={up ? "worse" : "better"}>{up ? "▲ 上がる" : "▼ 下がる"}</span><br /><span className="pls-muted">{num(t.riskBefore, 2)}から{num(t.riskAfter, 2)}に</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </figure>
            ) : <p className="pls-empty">簡易危険度が大きく変わる通りはありません。</p>}
            {top.length > 0 && <p className="pls-small">歩道の幅は植樹帯を含みます。</p>}
            {st && <Button type="text" size="sm" onClick={() => { setStreetOpen(true); setTimeout(() => document.getElementById("street-sum")?.scrollIntoView({ block: "start" }), 50); }}>{streetName(r)}の詳細を見る</Button>}
          </div>
        </div>
      </section>

      <div className="pls-col">
        <h2 className="pls-h2">仮定と限界</h2>
        <Banner type="warning" chip title="数値は、案どうしを比べるための目安です" headingLevel={3}>
          <ul className="pls-limits">
            <li>交通量は、建物の用途と床面積から見積もった値で、実測ではありません。</li>
            <li>ルールを守る人の割合などは仮の値で、現行法と改正案で同じです。</li>
            <li>交差点と信号は扱っていません。件数は、増えたか減ったかの向きを見てください。</li>
          </ul>
        </Banner>

      </div>
      <section className="pls-details" aria-labelledby="details-h">
          <h2 className="pls-h2 pls-no-print" id="details-h">詳細</h2>
          <Disclosure summary="読み取った通行ルール">
            <RulesTable spec={r.amended.spec} before={r.base.spec} />
            {r.summary.warnings.length > 0 && (
              <>
                <h4 className="pls-h5">要確認の点（{r.summary.warnings.length}件）</h4>
                <ul>{r.summary.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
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
              <p>{streetName(r)}での値です。件数は100m・1時間あたりで、実測と照らし合わせていません。差は同じ乱数どうしで比べています。</p>
              <div className="pls-scroll">
                <figure className="dads-table">
                  <table className="dads-table__table pls-num-table" data-cell-border="bottom" data-size="dense">
                    <caption className="dads-u-visually-hidden">すべての指標</caption>
                    <thead><tr>
                      <th className="dads-table__col-header" scope="col">指標</th>
                      <th className="dads-table__col-header" scope="col">現行法</th>
                      <th className="dads-table__col-header" scope="col">改正案</th>
                      <th className="dads-table__col-header" scope="col">差</th>
                      <th className="dads-table__col-header" scope="col">95%信頼区間</th>
                      <th className="dads-table__col-header" scope="col">判定</th>
                    </tr></thead>
                    <tbody>
                      {views.map((v) => <MetricRow key={v.key} k={v.key} v={v} />)}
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
              <div className="dads-description-list__item"><dt>条文の読み取り</dt><dd>{done.fixed ? "見本に同梱した読み取り結果を使いました（AIは使っていません）。" : `${done.providerLabel}。${r.amended.cached ? "前回の読み取り結果を使いました。" : r.timings.amend ? `読み取りに${fmtDuration(r.timings.amend)}かかりました。` : ""}`}</dd></div>
              <div className="dads-description-list__item"><dt>処理にかかった時間</dt><dd>{(["base", "amend", "city", "street"] as const).filter((k) => r.timings[k] != null).map((k) => `${{ base: "現行法の読み取り", amend: "改正の読み取り", city: "千代田区の試算", street: "通りのシミュレーション" }[k]} ${fmtDuration(r.timings[k]!)}`).join("、") || "—"}</dd></div>
              <div className="dads-description-list__item"><dt>読み取りの確かさ（測定）</dt><dd>現行法の条文41条を{evalFast.provider === "claude-cli" ? "Opus 5.5" : evalFast.provider}で読み取ったとき、AIが返した値の正確さは{evalFast.interpret.accuracyOfLlmValues}でした（確認済みの現行法と比べた値。返した値は全体の{evalFast.interpret.coverageOfGoldLawValues}）。</dd></div>
              <div className="dads-description-list__item"><dt>千代田区の道路</dt><dd>歩道のある{num(c.screened)}区間。3D都市モデル（Project PLATEAU）の道路モデルと建物モデルから作りました。</dd></div>
              <div className="dads-description-list__item"><dt>出典</dt><dd>
                3D都市モデル（Project PLATEAU）千代田区（2025年度）（国土交通省）を加工して作成／地理院タイル（国土地理院）／© OpenStreetMap contributors（ODbL）／e-Govの法令データ
              </dd></div>
            </dl>
          </Disclosure>
      </section>
      <div className="pls-col">
        <div className="pls-btns pls-end pls-no-print">
          <Button type="solid-fill" size="lg" onClick={lab.backToLaw}>条文に戻って直す</Button>
          <Button type="outline" size="lg" onClick={() => window.print()}>印刷・PDF</Button>
        </div>
      </div>
    </>
  );
}

function MetricRow({ k, v }: { k: MetricKey; v: ReturnType<typeof metricViews>[number] }) {
  const d = METRICS[k];
  const f = (x: number) => (d.kind === "ratio" ? `${num(x * 100)}%` : d.kind === "los" ? "ABCDEF"[Math.max(0, Math.min(5, Math.round(x) - 1))] : num(x, 2));
  const diff = d.kind === "ratio" ? `${v.m.diff < 0 ? "−" : "＋"}${num(Math.abs(v.m.diff) * 100)}ポイント` : `${v.m.diff < 0 ? "−" : "＋"}${num(Math.abs(v.m.diff), 2)}${v.pct != null ? `（${v.pct < 0 ? "−" : "＋"}${pctAbs(v.pct)}%）` : ""}`;
  const ci = d.kind === "ratio" ? `±${num(v.m.ci95 * 100)}ポイント` : `±${num(v.m.ci95, 2)}`;
  const mark = v.dir === "better" ? `${v.m.diff < 0 ? "▼" : "▲"} 改善` : v.dir === "worse" ? `${v.m.diff < 0 ? "▼" : "▲"} 悪化` : "はっきりした差なし";
  return (
    <tr>
      <th scope="row" className="dads-table__row-header">{d.table}<br /><span className="pls-muted">{d.unit}</span></th>
      <td className="pls-num">{f(v.m.before)}</td>
      <td className="pls-num">{f(v.m.after)}</td>
      <td className="pls-num">{diff}</td>
      <td className="pls-num">{ci}</td>
      <td><span className="pls-delta" data-dir={v.dir}>{mark}</span></td>
    </tr>
  );
}
