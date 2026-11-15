// 画面 1「条文」。現行法の条文を書き換えて改正案を作る。主ボタンは「シミュレーションを開始」の 1 つだけ。
// PC の配置: 左（約 60%）に見本と条文の編集欄、右（約 40%・画面の高さに固定）に改正案の名前・新旧対照表・AI の文案・主ボタン。
// 実行中は左を薄くして操作できなくし、右に段階と経過時間を出す（画面は切り替えない）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, IS_STATIC, waitJob } from "../api.ts";
import { articleTitle, clockText, fmtElapsed, untilText } from "../copy.ts";
import { Banner, Button, Chip, Disclosure, Progress } from "../components/dads.tsx";
import { RunningPanel } from "./RunningScreen.tsx";
import { DiffTable, keyOf } from "../components/DiffTable.tsx";
import { amendmentsBetween } from "../lib/amend.ts";
import type { ArticleInput, DraftResult, KnownLaw, Sample } from "../types.ts";
import { INV_PREFIX, sameArticles } from "../lib/inverse.ts";
import cornerImg from "../assets/corner-3d.jpg";
import type { Lab } from "../App.tsx";

/** 見本の並び（見本2の説明が「見本1と比べると」と言うので、開放だけの案を先にする）。知らない見本はサーバの順で後ろに */
const SAMPLE_ORDER = ["bike-sidewalk-3m", "bike-sidewalk-3m-6kmh", "bike-sidewalk-3m-corner4kmh"];
/** 見本の改正案の名前（D2 5.3: 「〜案」で終わる 20 字以内。監査 v4 軽6） */
const SAMPLE_PLAN: Record<string, string> = {
  "bike-sidewalk-3m": "幅3m以上の歩道で自転車を通す案",
  "bike-sidewalk-3m-6kmh": "広い歩道を開放し時速6kmとする案",
  "bike-sidewalk-3m-corner4kmh": "広い歩道を開放し交差点の手前で減速する案",
};
export function orderSamples(ss: Sample[]): Sample[] {
  const rank = (s: Sample) => { const i = SAMPLE_ORDER.indexOf(s.id); return i < 0 ? SAMPLE_ORDER.length : i; };
  return ss.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
}
const isDefaultName = (n: string, samples: Sample[]) => n === "改正案1" || !n.trim() || samples.some((s) => (SAMPLE_PLAN[s.id] ?? s.title) === n);

/** 高さを本文に合わせる textarea（PC では編集欄の中でスクロールさせない） */
function AutoTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => { const t = ref.current; if (!t) return; t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; };
  useLayoutEffect(fit, [props.value]);
  useEffect(() => { const ro = new ResizeObserver(fit); if (ref.current) ro.observe(ref.current.parentElement!); return () => ro.disconnect(); }, []);
  return <textarea ref={ref} rows={2} {...props} />;
}

export function LawScreen({ lab, headingRef }: { lab: Lab; headingRef: React.RefObject<HTMLHeadingElement> }) {
  const { base, articles, setArticles, samples, sampleId, setSampleId, focus, setFocus, aiKeys, setAiKeys } = lab;
  const rows = useMemo(() => amendmentsBetween(base, articles), [base, articles]);
  const changedKeys = useMemo(() => new Set(rows.map(keyOf)), [rows]);
  const isInv = !!sampleId?.startsWith(INV_PREFIX);
  const sample = (isInv ? (lab.invPlan?.id === sampleId ? lab.invPlan : null) : samples.find((s) => s.id === sampleId)) ?? null;
  const sampleIntact = !!sample && (isInv ? sameArticles(sample.newArticles, articles) : JSON.stringify(sample.newArticles) === JSON.stringify(articles));
  /** 公開版で実行できるか（見本そのまま、または通りまで確かめた探した案そのまま）。できないときは主ボタンを押せなくする（監査 opus2 必-3） */
  const runnable = !IS_STATIC || (sampleIntact && (!isInv || lab.invVerified));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const errRef = useRef<HTMLDivElement>(null);
  const baseKeys = useMemo(() => new Set(base.map(keyOf)), [base]);

  const focused = focus.map((k) => articles.find((a) => keyOf(a) === k)).filter((a): a is ArticleInput => !!a);
  const others = articles.filter((a) => !focus.includes(keyOf(a)));

  const setText = (k: string, text: string) => {
    setArticles(articles.map((a) => (keyOf(a) === k ? { ...a, text } : a)));
    if (fieldErrors[k] && text.trim()) setFieldErrors((e) => { const n = { ...e }; delete n[k]; return n; });
  };
  const revert = (k: string) => {
    const b = base.find((a) => keyOf(a) === k);
    if (b) setArticles(articles.map((a) => (keyOf(a) === k ? { ...b } : a)));
  };
  const remove = (k: string) => { setArticles(articles.filter((a) => keyOf(a) !== k)); setFocus(focus.filter((x) => x !== k)); };

  const ordered = useMemo(() => orderSamples(samples), [samples]);
  const sampleNo = sample && !isInv ? ordered.indexOf(sample) + 1 : 0;
  // 目標から探した案の名前も、利用者が付けた名前ではないので置き換えてよい（撮影で見つけた不具合: 案を試した後に見本を開くと、名前が残っていた）
  const isDefault = (n: string) => isDefaultName(n, samples) || (lab.invPlan != null && n === lab.invPlan.title);
  const openSample = (s: Sample) => {
    setArticles(structuredClone(s.newArticles));
    setSampleId(s.id);
    if (isDefault(lab.planName)) lab.setPlanName(SAMPLE_PLAN[s.id] ?? s.title);
    const ch = amendmentsBetween(base, s.newArticles).map(keyOf);
    setFocus([...new Set([...ch, ...focus])]);
  };
  const closeSample = () => { setArticles(structuredClone(base)); setSampleId(null); setAiKeys(new Set()); if (isDefault(lab.planName)) lab.setPlanName("改正案1"); };

  const start = () => {
    const errs: Record<string, string> = {};
    for (const a of articles) if (!a.text.trim()) errs[keyOf(a)] = "＊条文の本文を入力してください。";
    if (!lab.planName.trim()) errs["plan-name"] = "＊改正案の名前を入力してください。";
    setFieldErrors(errs);
    if (Object.keys(errs).length) {
      for (const k of Object.keys(errs)) if (k !== "plan-name" && !focus.includes(k)) setFocus([...focus, k]);
      setTimeout(() => errRef.current?.focus(), 0);
      return;
    }
    lab.run();
  };

  const help = !rows.length ? "条文を1つ以上書き換えると、押せるようになります。"
    : sampleIntact && isInv ? (IS_STATIC ? (lab.invVerified ? "通りで確認済みの案です。結果はすぐに表示されます。" : "公開版では、この案の結果を用意していません（通りで確認済みの案だけ試せます）。ローカル版なら試せます。") : "探した案です。ひな形の読み取りを使うので、結果は10秒ほどで表示されます。")
    : sampleIntact ? (IS_STATIC ? "見本の改正案です。結果はすぐに表示されます。" : "見本の改正案です。結果は10秒ほどで表示されます。")
    : IS_STATIC ? "公開版では、見本の改正案だけを試せます。書き換えた案はローカル版で試せます。"
    : lab.lastAmendSec ? `書き換えた条文だけを読み直します。前回は${Math.round(lab.lastAmendSec)}秒でした。`
    : "書き換えた条文だけを読み直します。読み取りに30秒ほどかかります。";

  const errList = Object.entries(fieldErrors);
  /** 書き換えた条文を AI で読み取る必要があるのに、選んでいる AI が使えない */
  const aiBlocked = rows.length > 0 && !sampleIntact && !!lab.providerInfo && !lab.providerInfo.available;

  const r = lab.running;
  const busy = !!r;
  return (
    <div className="pls-law" data-busy={busy ? "" : undefined}>
      <div className="pls-law__main" {...(busy ? { inert: "" } : {})}>
        {errList.length > 0 && (
          <Banner ref={errRef} type="error" title="入力内容を確かめてください" role="alert">
            <ul>
              {errList.map(([k, m]) => {
                const a = articles.find((x) => keyOf(x) === k);
                return <li key={k}><a href={`#${fieldId(k)}`}>{a ? articleTitle(a) : "改正案の名前"}：{m.replace("＊", "")}</a></li>;
              })}
            </ul>
          </Banner>
        )}
        <div className="pls-law__intro">
          <hgroup className="dads-heading pls-h1" data-size="32">
            <p className="dads-heading__shoulder">手順1／3</p>
            <h1 className="dads-heading__heading" ref={busy ? undefined : headingRef} tabIndex={-1}>条文</h1>
          </hgroup>
          <p className="pls-lead">今の道路交通法が出発点です。条文を書き換えると、それが改正案になります。</p>
        </div>

        {IS_STATIC && (
          <div className="pls-banner--slim pls-banner--one">
            <Banner type="info-1" title="公開版">
              <p>AIを使わない版です。見本と、通りで確認済みの案を試せます。</p>
            </Banner>
          </div>
        )}
        {ordered.length > 0 && !sample && !rows.length && (
          <section className="pls-samples" aria-labelledby="samples-h">
            <h2 id="samples-h" className="pls-h3">見本の改正案から始める</h2>
            <div className="pls-samples__wrap">
              <ul className="pls-samples__list">
                {ordered.map((sm, i) => (
                  <li key={sm.id} className="pls-card pls-sample" data-sample={sm.id}>
                    <p className="pls-card__eyebrow"><Chip color="cyan">見本{i + 1}</Chip></p>
                    <h3 className="pls-h4" id={`sample-${sm.id}-h`}>{SAMPLE_PLAN[sm.id] ?? sm.title}</h3>
                    <p className="pls-sample__desc">{sm.title}</p>
                    <Button type="outline" onClick={() => openSample(sm)} aria-describedby={`sample-${sm.id}-h`}>見本{i + 1}を開く</Button>
                  </li>
                ))}
              </ul>
              <figure className="pls-samples__fig">
                {/* 角に寄せて斜め上から撮り、建物の高さが見えるようにした。出典は絵に重ねず、説明の末尾に置く（監査 opus3 推-D） */}
                <img src={cornerImg} width={640} height={400} alt="PLATEAUの3D都市モデルで、交差点の角を斜め上から見た図。角の赤い建物にさえぎられて、見通しは4.5m（青い線）しかなく、自転車が止まるのに要る5.1mに足りない。" />
                <figcaption className="pls-small">PLATEAUの建物などから角の見通しを測り、止まりきれない角を数えます（図は見本2の角）。<span className="pls-samples__credit">出典：PLATEAU（国土交通省）を加工して作成・地理院タイル</span></figcaption>
              </figure>
            </div>
            {!busy && <ExploreEntry lab={lab} />}
            <p className="pls-small">下の条文を直接書き換えることもできます。</p>
          </section>
        )}
        {sample && sampleIntact && isInv && (
          <Banner type="info-1" chip title="目標から探した案を開いています" actions={<Button type="text" size="sm" onClick={closeSample}>現行法に戻す</Button>}>
            <p>{sample.title}。条文はひな形で書き起こしたもので、通行ルールの読み取りもひな形から決まります（AIは使いません）。{IS_STATIC ? (lab.invVerified ? "「シミュレーションを開始」を押すと、すぐに結果が表示されます。" : "公開版では、この案の結果を用意していないので、条文を見ることしかできません。") : "書き換えると、AIが読み取ります。"}</p>
          </Banner>
        )}
        {sample && !sampleIntact && isInv && (
          <Banner type="info-1" chip title="探した案から書き換えました" actions={IS_STATIC ? <span className="pls-btns"><Button type="text" size="sm" onClick={lab.openExplore}>目標から探す</Button><Button type="text" size="sm" onClick={closeSample}>現行法に戻す</Button></span> : undefined}>
            <p>{IS_STATIC ? "公開版では、書き換えた案は試せません。「目標から探す」で案を選び直すか、「現行法に戻す」を押してください。" : "実行すると、変えた部分をAIが読み取ります（30秒ほど）。"}</p>
          </Banner>
        )}
        {sample && sampleIntact && !isInv && (
          <Banner type="info-1" chip title={`見本${sampleNo}の改正案を開いています`} actions={<Button type="text" size="sm" onClick={closeSample}>現行法に戻す</Button>}>
            <p>{sample.description}「シミュレーションを開始」を押すと、{IS_STATIC ? "すぐに" : "10秒ほどで"}結果が表示されます。</p>
          </Banner>
        )}
        {sample && !sampleIntact && !isInv && (
          <Banner type="info-1" chip title={`見本${sampleNo}から書き換えました`} actions={IS_STATIC ? <span className="pls-btns"><Button type="text" size="sm" onClick={() => openSample(sample)}>見本{sampleNo}に戻す</Button><Button type="text" size="sm" onClick={closeSample}>現行法に戻す</Button></span> : undefined}>
            <p>{IS_STATIC ? `公開版では、書き換えた案は試せません。「見本${sampleNo}に戻す」か「現行法に戻す」を押してください。` : "実行すると、変えた部分をAIが読み取ります（30秒ほど）。"}</p>
          </Banner>
        )}

        {/* 探した案を開いているとき（その画面から来た）と、見本の欄に出しているときは出さない（監査 opus2 削る7） */}
        {!busy && !isInv && !(ordered.length > 0 && !sample && !rows.length) && <ExploreEntry lab={lab} />}
        <h2 className="pls-h2">関係する条文（{focused.length}か所）</h2>
        <p>本文を押すと書き換えられます。書き換えた部分は右の新旧対照表に下線で示します。</p>
        {focused.map((a) => {
          const k = keyOf(a), id = fieldId(k), err = fieldErrors[k];
          const isNew = !baseKeys.has(k), changed = changedKeys.has(k);
          return (
            <div key={k} className="pls-article" data-state={isNew ? "new" : changed ? "changed" : undefined}><div className="dads-form-control-label pls-field" data-size="md">
              <label className="dads-form-control-label__label" htmlFor={id}>
                {articleTitle(a)}{" "}
                {isNew ? <Chip>新設</Chip> : changed ? <Chip color="cyan">改正あり</Chip> : <Chip style="text">現行のまま</Chip>}{" "}
                {aiKeys.has(k) && <Chip color="purple" style="filled-1">AI起草</Chip>}
              </label>
              <div className="dads-form-control-label__field">
                <span className="dads-textarea">
                  <AutoTextarea id={id} className="dads-textarea__textarea pls-law-text" value={a.text}
                    aria-invalid={!!err} aria-describedby={err ? `${id}-err` : undefined} onChange={(e) => setText(k, e.target.value)} />
                  {err && <span id={`${id}-err`} className="dads-textarea__error-text">{err}</span>}
                </span>
              </div>
              </div>
              <div className="pls-article__actions">
                {changed && !isNew && <Button type="text" size="sm" onClick={() => revert(k)}>改正前に戻す</Button>}
                {isNew && <Button type="text" size="sm" onClick={() => remove(k)}>この条を外す</Button>}
                {!changed && !isNew && <Button type="text" size="sm" onClick={() => setFocus(focus.filter((x) => x !== k))}>この条を閉じる</Button>}
              </div>
            </div>
          );
        })}

        <Disclosure summary={`ほかの関係する条文（${others.length}か所）`}>
          <ul className="pls-others">
            {others.map((a) => (
              <li key={keyOf(a)}>
                <div>
                  <p className="pls-others__title">{articleTitle(a)}</p>
                  <p className="pls-others__text">{a.text.length > 60 ? `${a.text.slice(0, 60)}…` : a.text}</p>
                </div>
                <Button type="outline" size="sm" onClick={() => setFocus([...focus, keyOf(a)])} aria-label={`${articleTitle(a)}を書き換える`}>書き換える</Button>
              </li>
            ))}
          </ul>
        </Disclosure>
        {/* e-Gov からの取り込みはサーバが要るので、ローカル版だけに出す（監査 opus2 必-2・削る1） */}
        {!IS_STATIC && (
          <Disclosure summary="条文を追加">
            <AddArticle onAdd={(a) => {
              const k = keyOf(a);
              if (articles.some((x) => keyOf(x) === k)) { if (!focus.includes(k)) setFocus([...focus, k]); return "この条文はすでにあります。上の一覧に表示しました。"; }
              setArticles([...articles, a]); setFocus([...focus, k]); return null;
            }} />
          </Disclosure>
        )}
      </div>

      <aside className="pls-law__side" aria-label={busy ? "シミュレーションの進み具合" : undefined} aria-labelledby={busy ? undefined : "side-h"}>
        {!busy && (
          <div className="pls-side__head">
            <h2 id="side-h" className="pls-h3">改正案</h2>
          </div>
        )}
        <div className="pls-side__scroll">
          {r ? <RunningPanel lab={lab} headingRef={headingRef} /> : (
            <>
              <div className="dads-form-control-label pls-field pls-side__name" data-size="md">
                <label className="dads-form-control-label__label" htmlFor="plan-name">改正案の名前</label>
                <p className="dads-form-control-label__support-text" id="plan-name-sup">まとめの見出しに表示されます。例：歩道の幅で通行を分ける案</p>
                <div className="dads-form-control-label__field">
                  <span className="dads-input-text">
                    <input id="plan-name" className="dads-input-text__input" data-size="md" value={lab.planName} onChange={(e) => lab.setPlanName(e.target.value)}
                      aria-describedby={`plan-name-sup${fieldErrors["plan-name"] ? " plan-name-err" : ""}`} aria-invalid={!!fieldErrors["plan-name"]} />
                  </span>
                  {fieldErrors["plan-name"] && <p id="plan-name-err" className="pls-field-error">{fieldErrors["plan-name"]}</p>}
                </div>
              </div>
              <p className="pls-trial">この改正案は試しに作ったもので、法的な効力はありません。</p>

              <h3 className="pls-h2 pls-side__h" id="diff-h">新旧対照表 {rows.length > 0 && <Chip>変更{rows.length}か所</Chip>}</h3>
              {rows.length ? (
                <>
                  <DiffTable rows={rows} articles={articles} aiKeys={aiKeys} />
                  <p className="pls-small">下線の部分が改正する部分です。</p>
                </>
              ) : (
                <p className="pls-empty">現行法から変えた部分はありません。条文を書き換えると、新旧対照表に表示されます。</p>
              )}

              {/* AI の文案はサーバと AI が要るので、ローカル版だけに出す（監査 opus2 必-2・削る1） */}
              {!IS_STATIC && <DraftPanel lab={lab} />}

              {aiBlocked && lab.providerInfo && (
                <Banner type="warning" chip title={`今は${lab.providerLabel}を使えません`} headingLevel={3}
                  actions={<Button type="outline" size="sm" onClick={lab.openSettings}>設定を開く</Button>}>
                  <p>{lab.providerLabel}は{untilText(lab.providerInfo.retryAt)}{lab.providerInfo.detail ? `（${lab.providerInfo.detail}）` : ""}。書き換えた条文の読み取りにはAIを使うので、このままではエラーになります。設定で「Opus 5.5」に切り替えてから実行してください（自動では切り替わりません）。</p>
                </Banner>
              )}
            </>
          )}
        </div>
        {(!r || !r.error) && (
          <div className="pls-run">
            {r ? (
              <Button type="outline" size="lg" onClick={lab.cancel}>中止</Button>
            ) : (
              <>
                <Button type="solid-fill" size="lg" onClick={start} disabled={!rows.length || lab.busy || !runnable} aria-describedby="run-help">シミュレーションを開始</Button>
                <p id="run-help" className="pls-run__help">{help}</p>
              </>
            )}
            {lab.inlineProgress && <div className="pls-inline-progress" role="status"><Progress value={null} label={lab.inlineProgress} /></div>}
          </div>
        )}
      </aside>
    </div>
  );
}

/** 「目標から改正案を探す」の入口（見本の欄の中か、条文の上に出す） */
function ExploreEntry({ lab }: { lab: Lab }) {
  return (
    <section className="pls-card pls-explore-entry" aria-labelledby="explore-entry-h">
      <div>
        <h2 id="explore-entry-h" className="pls-h4">目標から改正案を探す</h2>
        <p>「簡易危険度が上がる区間を出さずに、通れる道を延ばしたい」のような目標を選ぶと、636通りの通行ルールを千代田区のすべての道路で比べて、合う改正案を示します。どれを試すかは引き換えを見て決めます。</p>
      </div>
      <Button type="outline" onClick={lab.openExplore}>目標から探す</Button>
    </section>
  );
}

const fieldId = (k: string) => `art-${k.replace(/[^A-Za-z0-9]/g, "")}-${hash(k)}`;
function hash(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }

/** 条文を追加（e-Gov から取得／貼り付け） */
function AddArticle({ onAdd }: { onAdd: (a: ArticleInput) => string | null }) {
  const [laws, setLaws] = useState<KnownLaw[]>([]);
  const [lawId, setLawId] = useState("335AC0000000105");
  const [art, setArt] = useState(""); const [para, setPara] = useState(""); const [item, setItem] = useState(""); const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ field?: string; title?: string; body: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [path, setPath] = useState(""); const [text, setText] = useState("");
  useEffect(() => { api.knownLaws().then(setLaws).catch(() => setLaws([{ id: "335AC0000000105", title: "道路交通法" }])); }, []);

  const search = async () => {
    setMsg(null);
    if (!art.trim()) { setErr({ field: "art", body: "＊条番号を入力してください。例：63の4" }); return; }
    setBusy(true); setErr(null);
    try {
      const a = await api.article(lawId, art, para ? Number(para) : undefined, item ? Number(item) : undefined, date || undefined);
      const r = onAdd(a);
      setMsg(r ?? `${articleTitle(a)}を追加しました。`);
    } catch (e) {
      const title = laws.find((l) => l.id === lawId)?.title ?? "法令";
      setErr(e instanceof ApiError && e.kind === "server"
        ? { title: "条文を取得できませんでした", body: "e-Govに接続できません。時間をおいて、もう一度検索してください。" }
        : { title: "条文を取得できませんでした", body: `${title}の第${art}条が見つかりません。条・項・号の番号を確かめてください。` });
    } finally { setBusy(false); }
  };
  const paste = () => {
    setMsg(null);
    if (!path.trim() || !text.trim()) { setErr({ field: "paste", body: "＊条の位置と本文を入力してください。" }); return; }
    setErr(null);
    const title = laws.find((l) => l.id === lawId)?.title ?? "道路交通法";
    const r = onAdd({ docId: lawId, lawTitle: title, articlePath: path.trim(), text: text.trim() });
    setMsg(r ?? "条文を追加しました。");
    if (!r) { setPath(""); setText(""); }
  };
  return (
    <div className="pls-add">
      {err?.title && <Banner type="error" title={err.title} headingLevel={3}><p>{err.body}</p></Banner>}
      {msg && <p role="status" className="pls-ok">{msg}</p>}
      <h3 className="pls-h4">e-Govで条文を探す</h3>
      <div className="dads-form-control-label pls-field" data-size="sm">
        <label className="dads-form-control-label__label" htmlFor="add-law">法令</label>
        <div className="dads-form-control-label__field">
          <span className="dads-select"><span className="dads-select__control">
            <select id="add-law" className="dads-select__select" data-size="md" value={lawId} onChange={(e) => setLawId(e.target.value)}>
              {(laws.length ? laws : [{ id: "335AC0000000105", title: "道路交通法" }]).map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
            </select>
            <svg className="dads-select__chevron" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17L3 8L4 7L12 15L20 7L21 8L12 17Z" fill="currentcolor" /></svg>
          </span></span>
        </div>
      </div>
      <div className="pls-add__row">
        <TextField id="add-art" label="条" help="63の4 のように、枝番号は「の」でつなぎます。" value={art} onChange={setArt} error={err?.field === "art" ? err.body : undefined} />
        <TextField id="add-para" label="項" opt value={para} onChange={setPara} inputMode="numeric" />
        <TextField id="add-item" label="号" opt value={item} onChange={setItem} inputMode="numeric" />
      </div>
      <TextField id="add-date" label="時点" opt help="入力しないと、現在の条文を取得します。例：2026-04-01" value={date} onChange={setDate} />
      <Button type="outline" onClick={search} disabled={busy}>{busy ? "検索しています" : "検索"}</Button>

      <h3 className="pls-h4">条文を貼り付けて追加</h3>
      <TextField id="paste-path" label="条の位置" help="例：第十七条の二第一項" value={path} onChange={setPath} />
      <div className="dads-form-control-label pls-field" data-size="sm">
        <label className="dads-form-control-label__label" htmlFor="paste-text">本文</label>
        <div className="dads-form-control-label__field">
          <span className="dads-textarea">
            <textarea id="paste-text" className="dads-textarea__textarea" rows={4} value={text} onChange={(e) => setText(e.target.value)}
              aria-invalid={err?.field === "paste"} aria-describedby={err?.field === "paste" ? "paste-err" : undefined} />
            {err?.field === "paste" && <span id="paste-err" className="dads-textarea__error-text">{err.body}</span>}
          </span>
        </div>
      </div>
      <Button type="outline" onClick={paste}>条文を追加</Button>
    </div>
  );
}

function TextField({ id, label, help, value, onChange, error, opt, inputMode }: {
  id: string; label: string; help?: string; value: string; onChange: (v: string) => void; error?: string; opt?: boolean; inputMode?: "numeric";
}) {
  const desc = [help ? `${id}-sup` : "", error ? `${id}-err` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="dads-form-control-label pls-field" data-size="sm">
      <label className="dads-form-control-label__label" htmlFor={id}>
        {label}{opt && <span className="dads-form-control-label__requirement" data-required="false">※任意</span>}
      </label>
      {help && <p className="dads-form-control-label__support-text" id={`${id}-sup`}>{help}</p>}
      <div className="dads-form-control-label__field">
        <span className="dads-input-text">
          <input id={id} className="dads-input-text__input" data-size="md" value={value} inputMode={inputMode} onChange={(e) => onChange(e.target.value)} aria-describedby={desc} aria-invalid={!!error} />
        </span>
        {error && <p id={`${id}-err`} className="pls-field-error">{error}</p>}
      </div>
    </div>
  );
}

/** AI による文案の作成（補助・1 回。シミュレーションはしない。取り込むかは人が決める） */
function DraftPanel({ lab }: { lab: Lab }) {
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ title: string; body: string; settings?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [t0, setT0] = useState(0);
  const [now, setNow] = useState(0);
  const [res, setRes] = useState<DraftResult | null>(null);
  const [accepted, setAccepted] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!busy) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [busy]);

  const make = async () => {
    setAccepted(false); setFailed(null);
    if (goal.trim().length < 2) { setErr("＊目標を入力してください。"); return; }
    setErr(null); setBusy(true); setRes(null); setT0(Date.now()); setNow(Date.now());
    try {
      const { jobId } = await api.draft({ articles: lab.articles, goal: goal.trim(), provider: lab.provider });
      const r = await waitJob<DraftResult>(jobId);
      setRes(r);
      setTimeout(() => panelRef.current?.querySelector<HTMLElement>("#draft-result-h")?.focus(), 0);
    } catch (e) {
      const ae = e as ApiError;
      if (ae.kind === "ai") setFailed({ title: "AIを利用できません", body: aiLimitText(lab.providerLabel, ae.retryAfterMs), settings: true });
      else if (ae.kind === "server") setFailed({ title: "サーバに接続できません", body: "サーバが起動していない可能性があります。サーバを起動してから、ページを再読み込みしてください。" });
      else setFailed({ title: "文案を作成できませんでした", body: "AIの出力を条文の形に直せませんでした。目標を短くして、もう一度作成してください。" });
    } finally { setBusy(false); }
  };
  const rows = res ? amendmentsBetween(lab.articles, res.newArticles) : [];
  const accept = () => {
    if (!res) return;
    const keys = rows.map(keyOf);
    lab.setArticles(res.newArticles);
    lab.setAiKeys(new Set([...lab.aiKeys, ...keys]));
    lab.setFocus([...new Set([...keys, ...lab.focus])]);
    if (lab.planName === "改正案1" || !lab.planName.trim()) lab.setPlanName(res.draft.title);
    setRes(null); setAccepted(true);
  };

  return (
    <section className="pls-draft" aria-labelledby="draft-h">
      {!open ? (
        <>
          <Button type="outline" onClick={() => { setOpen(true); setTimeout(() => document.getElementById("draft-goal")?.focus(), 0); }}>AIで文案を作成</Button>
          {accepted && <p role="status" className="pls-ok">文案を取り込みました。取り込んだ条には「AI起草」の印が付きます。</p>}
        </>
      ) : (
        <div className="pls-card" ref={panelRef}>
          <h3 id="draft-h" className="pls-h3">AIによる文案の作成</h3>
          <p>目標を書くと、AIが改正の文案を1つ作ります。取り込むかどうかは内容を見て決めてください。</p>
          {failed && <Banner type="error" title={failed.title} headingLevel={3} actions={failed.settings ? <Button size="sm" onClick={lab.openSettings}>設定を開く</Button> : undefined}><p>{failed.body}</p></Banner>}
          <div className="dads-form-control-label pls-field" data-size="md">
            <label className="dads-form-control-label__label" htmlFor="draft-goal">目標</label>
            <p className="dads-form-control-label__support-text" id="draft-goal-sup">例：幅の狭い歩道では、電動キックボードを通れないようにしたい</p>
            <div className="dads-form-control-label__field">
              <span className="dads-textarea">
                <textarea id="draft-goal" className="dads-textarea__textarea" rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={400}
                  aria-invalid={!!err} aria-describedby={`draft-goal-sup${err ? " draft-goal-err" : ""}`} />
                {err && <span id="draft-goal-err" className="dads-textarea__error-text">{err}</span>}
              </span>
            </div>
          </div>
          <div className="pls-btns">
            <Button type="outline" onClick={make} disabled={busy}>{res ? "もう一度作成" : "文案を作成"}</Button>
            <Button type="text" onClick={() => { setOpen(false); setRes(null); }}>閉じる</Button>
          </div>
          {busy && <div role="status"><Progress value={null} label={`文案を作成しています。1〜2分かかることがあります（経過 ${fmtElapsed((now - t0) / 1000)}）`} /></div>}
          {res && (
            <div className="pls-draft__result">
              <h4 id="draft-result-h" className="pls-h4" tabIndex={-1}>AIの文案：{res.draft.title} <Chip color="purple" style="filled-1">AI起草</Chip></h4>
              {rows.length ? <DiffTable rows={rows} articles={res.newArticles} aiKeys={new Set(rows.map(keyOf))} /> : <p className="pls-empty">条文に当てはめられる文案がありませんでした。</p>}
              <h5 className="pls-h5">この文案にした理由</h5>
              <p>{res.draft.rationale}</p>
              {res.errors.length > 0 && (
                <Banner type="warning" chip title="条文に当てはめられなかった文案があります" headingLevel={3}>
                  <ul>{res.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                </Banner>
              )}
              <div className="pls-btns">
                <Button type="outline" onClick={accept} disabled={!rows.length}>この文案を取り込む</Button>
                <Button type="text" onClick={() => setRes(null)}>取り込まない</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function aiLimitText(name: string, retryAfterMs?: number) {
  if (retryAfterMs) {
    const t = clockText(new Date(Date.now() + retryAfterMs).toISOString());
    return `${name}の利用枠の上限に達しました。${t}以降にもう一度実行するか、設定で別のAIを選んでください。`;
  }
  return `${name}から応答がありません。しばらくしてからもう一度実行するか、設定で別のAIを選んでください。`;
}
