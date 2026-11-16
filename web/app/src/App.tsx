// 道の条文ラボ。手順は 3 つ（① 条文 ② シミュレーション ③ まとめ）。画面は「条文」「目標から探す」「まとめ」の 3 枚＋開閉する詳細（web/docs/REDESIGN.md）。
// 最初の画面は条文とデモだけを待って出す（AI の利用状況は待たない。C2 §3-3）。
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getCityLinks, IS_STATIC, waitJob } from "./api.ts";
import { APP_NAME, APP_TAGLINE, ATTR, untilText } from "./copy.ts";
import { Banner, Button, Chip, StepNav, type StepItem } from "./components/dads.tsx";
import { keyOf } from "./components/DiffTable.tsx";
import { LawScreen, aiLimitText } from "./screens/LawScreen.tsx";
import { SummaryScreen } from "./screens/SummaryScreen.tsx";
import { ExploreScreen } from "./screens/ExploreScreen.tsx";
import { INV_PREFIX, type InvCandidate } from "./lib/inverse.ts";
import type { ArticleInput, ProviderId, ProviderInfo, RunResult, Sample } from "./types.ts";

/** 最初に開いておく条（論点に関係する条。A2 §2-1） */
const DEFAULT_FOCUS = ["335AC0000000105|第十七条の二第一項", "335AC0000000105|第六十三条の四第一項", "335AC0000000105|第十七条第一項"];
const PROVIDER_FALLBACK: Record<ProviderId, string> = { "deepseek-opencode": "DeepSeek", "claude-cli": "Opus 5.5" };

export interface Running {
  articles: ArticleInput[]; startedAt: number; stage: string | null; stages: string[]; log: string[];
  error: { title: string; body: string; settings?: boolean } | null;
}
export interface Done { result: RunResult; articles: ArticleInput[]; planName: string; aiKeys: Set<string>; seconds: number; fixed: boolean; providerLabel: string; /** 目標から探した案（ひな形の読み取り）か */ inverse: boolean; }

export interface Lab {
  base: ArticleInput[]; articles: ArticleInput[]; setArticles: (a: ArticleInput[]) => void;
  planName: string; setPlanName: (s: string) => void;
  samples: Sample[]; sampleId: string | null; setSampleId: (s: string | null) => void;
  focus: string[]; setFocus: (f: string[]) => void;
  aiKeys: Set<string>; setAiKeys: (s: Set<string>) => void;
  provider: ProviderId; providerLabel: string;
  /** 選んでいる AI の利用状況（まだ取れていなければ undefined） */
  providerInfo: ProviderInfo | undefined;
  run: () => void; cancel: () => void; backToLaw: () => void; openSettings: () => void;
  busy: boolean; inlineProgress: string | null; lastAmendSec: number | null;
  running: Running | null; done: Done | null;
  /** 目標から探した案（開いているときだけ。デモと同じく、条文がそのままならひな形の読み取りを使う） */
  invPlan: Sample | null;
  /** 開いている探した案が、通りのシミュレーションまで確かめた案か（公開版で実行できるか） */
  invVerified: boolean;
  openExplore: () => void;
  tryPlan: (c: InvCandidate, articles: ArticleInput[], verified: boolean) => void;
}

type Screen = "law" | "running" | "summary" | "explore";

export function App() {
  const [boot, setBoot] = useState<"loading" | "ok" | { title: string; body: string }>("loading");
  const [base, setBase] = useState<ArticleInput[]>([]);
  const [articles, setArticles] = useState<ArticleInput[]>([]);
  const [planName, setPlanName] = useState("改正案1");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [sampleId, setSampleId] = useState<string | null>(null);
  const [invPlan, setInvPlan] = useState<Sample | null>(null);
  const [invVerified, setInvVerified] = useState(false);
  const [focus, setFocus] = useState<string[]>([]);
  const [aiKeys, setAiKeys] = useState<Set<string>>(new Set());
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [provider, setProvider] = useState<ProviderId>("deepseek-opencode");
  const [screen, setScreen] = useState<Screen>("law");
  const [running, setRunning] = useState<Running | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [inlineProgress, setInlineProgress] = useState<string | null>(null);
  const [lastAmendSec, setLastAmendSec] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const settingsRef = useRef<HTMLDialogElement>(null);
  const licenseRef = useRef<HTMLDialogElement>(null);
  const [notices, setNotices] = useState<string | null>(null);

  const load = useCallback(() => {
    setBoot("loading");
    Promise.all([api.baseline(), api.samples().catch(() => [] as Sample[])]).then(([b, s]) => {
      setBase(b.articles); setArticles(structuredClone(b.articles)); setSamples(s);
      setFocus(DEFAULT_FOCUS.filter((k) => b.articles.some((a) => keyOf(a) === k)));
      setBoot("ok");
    }).catch((e) => {
      setBoot(e instanceof ApiError && e.kind !== "server" ? { title: "条文を読み込めませんでした", body: e.message }
        : { title: "サーバに接続できません", body: "サーバが起動していない可能性があります。ターミナルで npm run dev -w @pls/server を実行してから、ページを再読み込みしてください。" });
    });
  }, []);
  useEffect(load, [load]);
  // AI の利用状況は後から取る（画面の表示を待たせない）
  const loadProviders = useCallback(() => { api.providers().then(setProviders).catch(() => setProviders([])); }, []);
  useEffect(() => { const t = setTimeout(loadProviders, 300); return () => clearTimeout(t); }, [loadProviders]);

  const providerInfo = providers?.find((p) => p.id === provider);
  const providerLabel = providerInfo ? shortName(providerInfo) : PROVIDER_FALLBACK[provider];

  // 画面が変わったら見出しへ移る
  const firstRef = useRef(true);
  useEffect(() => {
    if (boot !== "ok") return;
    if (firstRef.current) { firstRef.current = false; return; } // 開いた直後は動かさない
    // 進行中は条文の画面の右側に出すので、読み進めた位置は動かさない
    if (screen === "running") { headingRef.current?.focus({ preventScroll: true }); return; }
    headingRef.current?.focus(); window.scrollTo(0, 0);
  }, [screen, boot]);

  const run = useCallback(async () => {
    const snapshot = structuredClone(articles);
    const name = planName.trim() || "改正案1";
    const keys = new Set(aiKeys);
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const t0 = Date.now();
    void getCityLinks().catch(() => undefined); // 地図の道路を先に取っておく
    const st: Running = { articles: snapshot, startedAt: t0, stage: null, stages: [], log: [], error: null };
    setAnnounce("シミュレーションを開始しました。");
    // PC の配置では、デモでも条文の画面の右側に段階と経過時間を出す（画面は切り替えない）
    setRunning(st); setScreen("running");
    try {
      const { jobId, fixed } = await api.run({ baseArticles: base, newArticles: snapshot, provider, sampleId: sampleId ?? undefined });
      let lastStage: string | null = null;
      const result = await waitJob<RunResult>(jobId, (j) => {
        if (j.stage !== lastStage) { lastStage = j.stage ?? null; }
        setRunning((r) => (r ? { ...r, stage: j.stage ?? null, stages: j.stages ?? [], log: j.progress } : r));
      }, ac.signal);
      const seconds = (Date.now() - t0) / 1000;
      if (result.timings.amend) setLastAmendSec(result.timings.amend);
      setDone({ result, articles: snapshot, planName: name, aiKeys: keys, seconds, fixed, providerLabel, inverse: !!sampleId?.startsWith(INV_PREFIX) });
      setInlineProgress(null); setRunning(null);
      setScreen("summary");
      setAnnounce("シミュレーションが完了しました。まとめを表示しました。");
    } catch (e) {
      setInlineProgress(null);
      if ((e as Error).name === "AbortError") return;
      const ae = e as ApiError;
      // サーバの内部の文（英語の項目名・JSON の場所など）は画面に出さず、「詳細な記録」にだけ残す（監査 v4 中12）
      const plain = isPlain(ae.message) ? ae.message : null;
      const error = ae.kind === "static" ? { title: "公開版ではデモ用の改正案だけを試せます", body: ae.message }
        : ae.kind === "ai" ? { title: "AIを利用できません", body: aiLimitText(providerLabel, ae.retryAfterMs), settings: true }
        : ae.kind === "server" ? { title: "サーバに接続できません", body: "サーバが起動していない可能性があります。サーバを起動してから、もう一度実行してください。" }
        : ae.kind === "bad" ? { title: "送った内容を処理できませんでした", body: plain ?? "入力した値の形式が正しくありません。" }
        : /読み取れ/.test(ae.message) ? { title: "条文から通行ルールを読み取れませんでした", body: plain ?? "AIの出力を条文と照らし合わせて確かめられませんでした。もう一度実行するか、条文の書き方を確かめてください。" }
        : { title: "シミュレーションを完了できませんでした", body: plain ?? "途中で処理が止まりました。もう一度実行してください。" };
      setRunning((r) => ({ ...(r ?? st), error, log: [...(r?.log ?? []), ...(plain || !ae.message ? [] : [`記録：${ae.message}`])] }));
      setScreen("running");
      setAnnounce(error.title);
    }
  }, [articles, planName, aiKeys, samples, sampleId, base, provider, providerLabel]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    setRunning(null); setScreen("law");
    setAnnounce("シミュレーションを中止しました。");
  }, []);
  const backToLaw = useCallback(() => { setRunning(null); setScreen("law"); }, []);
  const openSettings = useCallback(() => { loadProviders(); settingsRef.current?.showModal(); }, [loadProviders]);
  const openLicense = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (!notices) setNotices((await import("../../THIRD_PARTY_NOTICES.md?raw")).default);
    licenseRef.current?.showModal();
  };

  const openExplore = useCallback(() => setScreen("explore"), []);
  const tryPlan = useCallback((c: InvCandidate, arts: ArticleInput[], verified: boolean) => {
    const d = c.draft!;
    const plan: Sample = { id: INV_PREFIX + c.id, title: d.planName, description: d.points.join(""), newArticles: arts };
    setInvPlan(plan); setInvVerified(verified); setArticles(structuredClone(arts)); setSampleId(plan.id); setAiKeys(new Set()); setPlanName(d.planName);
    const ch = d.rows.filter((r) => r.newText).map((r) => keyOf(r));
    setFocus([...new Set([...ch, ...DEFAULT_FOCUS.filter((k) => arts.some((a) => keyOf(a) === k))])]);
    setScreen("law");
    setAnnounce(`「${d.planName}」を条文の画面に読み込みました。`);
  }, []);

  const lab: Lab = {
    base, articles, setArticles, planName, setPlanName, samples, sampleId, setSampleId, focus, setFocus, aiKeys, setAiKeys,
    provider, providerLabel, providerInfo, run, cancel, backToLaw, openSettings,
    busy: !!inlineProgress || screen === "running", inlineProgress, lastAmendSec, running, done,
    invPlan, invVerified, openExplore, tryPlan,
  };

  const steps: StepItem[] = [
    { title: "条文", state: screen === "law" || screen === "explore" ? "reached" : "completed", current: screen === "law" || screen === "explore", onClick: screen !== "running" ? backToLaw : undefined },
    { title: "シミュレーション", state: screen === "running" ? "reached" : screen === "summary" ? "completed" : "default", current: screen === "running" },
    { title: "まとめ", state: screen === "summary" ? "reached" : done ? "completed" : "default", current: screen === "summary", onClick: done && screen === "law" ? () => setScreen("summary") : undefined },
  ];

  return (
    <>
      <a className="pls-skip" href="#main">本文へ移動</a>
      <header className="pls-header">
        <div className="pls-header__inner">
          <p className="pls-header__name"><span className="pls-header__app">{APP_NAME}</span><span className="pls-header__tag">{APP_TAGLINE}</span></p>
          <div className="pls-steps"><StepNav steps={steps} label="手順" /></div>
          {IS_STATIC ? <Chip color="cyan">公開版</Chip> : <Button type="text" size="sm" onClick={openSettings} aria-haspopup="dialog">設定</Button>}
        </div>
      </header>
      <div className="pls-print-head" aria-hidden="true">{APP_NAME}　試案（政府の資料ではありません）</div>
      <p className="pls-narrow-note" role="note">この画面は横幅1280px以上で見ることを想定しています。狭い画面では、横にスクロールして見てください。</p>
      <main id="main" className="pls-page">
        {boot === "loading" && <p role="status" className="pls-col">読み込んでいます</p>}
        {typeof boot === "object" && (
          <div className="pls-col">
            <Banner type="error" title={boot.title} role="alert" actions={<Button type="outline" onClick={() => location.reload()}>再読み込み</Button>}><p>{boot.body}</p></Banner>
          </div>
        )}
        {boot === "ok" && (screen === "law" || (screen === "running" && running)) && <LawScreen lab={lab} headingRef={headingRef} />}
        {boot === "ok" && screen === "summary" && done && <SummaryScreen lab={lab} headingRef={headingRef} />}
        {boot === "ok" && screen === "explore" && <ExploreScreen lab={lab} headingRef={headingRef} onClose={backToLaw} />}
      </main>
      <div className="dads-u-visually-hidden" aria-live="polite" role="status">{announce}</div>
      <footer className="pls-footer">
        <div className="pls-footer__inner">
          <p><strong>{APP_NAME}</strong>は、政府の提供するサービスではありません。</p>
          <ul>
            <li>3D都市モデル：<a href={ATTR.plateauUrl} target="_blank" rel="noopener">{ATTR.plateau}</a></li>
            <li>地図：<a href={ATTR.gsiUrl} target="_blank" rel="noopener">{ATTR.gsi}</a></li>
            <li>道路の属性：<a href={ATTR.osmUrl} target="_blank" rel="noopener">{ATTR.osm}</a></li>
            <li>交通規制：<a href={ATTR.jarticUrl} target="_blank" rel="noopener">{ATTR.jartic}</a></li>
            <li>法令：<a href={ATTR.egovUrl} target="_blank" rel="noopener">e-Gov法令検索</a>。{ATTR.egov.replace("e-Govの法令データを利用。", "")}</li>
            <li>画面のデザイン：<a href="https://design.digital.go.jp/dads/" target="_blank" rel="noopener">デジタル庁デザインシステム</a>のトークンと部品のコード（MITライセンス）を基に加工して作成</li>
          </ul>
          <p><a href="#licenses" onClick={openLicense}>ライセンス</a></p>
        </div>
      </footer>

      <dialog ref={settingsRef} className="dads-drawer pls-drawer" data-placement="right" aria-labelledby="settings-h">
        <div className="dads-drawer__header">
          <h2 id="settings-h" className="pls-h3">設定</h2>
          <Button type="text" size="sm" onClick={() => settingsRef.current?.close()}>閉じる</Button>
        </div>
        <div className="dads-drawer__body pls-drawer__body">
          <fieldset className="dads-form-control-label" data-size="sm" aria-describedby="ai-sup">
            <legend className="dads-form-control-label__legend"><span className="dads-form-control-label__label">条文の読み取りに使うAI</span></legend>
            <p id="ai-sup" className="dads-form-control-label__support-text">ふだんはDeepSeekを使い、Opus 5.5はここで選んだときだけ使います。使えないときも、自動で切り替わることはありません。</p>
            <div className="dads-form-control-label__field">
              {!providers && <p role="status">利用状況を確かめています</p>}
              {(providers ?? []).map((p) => (
                <label key={p.id} className="dads-radio" data-size="sm">
                  <span className="dads-radio__radio"><input className="dads-radio__input" type="radio" name="provider" value={p.id} checked={provider === p.id} onChange={() => setProvider(p.id)} /></span>
                  <span className="dads-radio__label">
                    {shortName(p)}{p.isDefault && "（既定）"}<br />
                    <span className="pls-small">{p.available ? "利用できます" : untilText(p.retryAt)}</span>
                    {!p.available && p.detail && <><br /><span className="pls-small pls-muted">理由：{p.detail}</span></>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {provider === "claude-cli" && <p className="pls-small">Opus 5.5で実行します。DeepSeekとは別の利用枠を使います。</p>}
          {providerInfo && !providerInfo.available && (
            <p className="pls-small">今選んでいる{providerLabel}は{untilText(providerInfo.retryAt)}。このまま条文を書き換えて実行するとエラーになるので、「Opus 5.5」を選んでから実行してください。</p>
          )}
          <p className="pls-small">デモ用の改正案では、AIを使わずに結果を表示します。</p>
        </div>
      </dialog>

      <dialog ref={licenseRef} className="dads-drawer pls-drawer pls-drawer--wide" data-placement="right" aria-labelledby="license-h" id="licenses">
        <div className="dads-drawer__header">
          <h2 id="license-h" className="pls-h3">ライセンス</h2>
          <Button type="text" size="sm" onClick={() => licenseRef.current?.close()}>閉じる</Button>
        </div>
        <div className="dads-drawer__body pls-drawer__body">{notices ? <Notices md={notices} /> : <p role="status">読み込んでいます</p>}</div>
      </dialog>
    </>
  );
}

/** ライセンスの一覧（THIRD_PARTY_NOTICES.md）を、見出し・箇条書き・ライセンスの全文の形で出す。「#」や「```」の記号は出さない（監査 final-app 任-5） */
function Notices({ md }: { md: string }) {
  const out: React.ReactNode[] = [];
  const lines = md.split("\n");
  let list: string[] = [];
  const flush = () => { if (list.length) { out.push(<ul key={out.length}>{list.map((x, i) => <li key={i}>{x}</li>)}</ul>); list = []; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("```")) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) body.push(lines[i]);
      out.push(<pre key={out.length} className="pls-notices__text">{body.join("\n")}</pre>);
    } else if (/^#{1,3} /.test(l)) {
      flush();
      const n = l.match(/^#+/)![0].length, t = l.replace(/^#+ /, "");
      out.push(n <= 2 ? <h3 key={out.length} className="pls-h4">{t}</h3> : <h4 key={out.length} className="pls-h5">{t}</h4>);
    } else if (l.startsWith("- ")) list.push(l.slice(2));
    else if (l.trim()) { flush(); out.push(<p key={out.length}>{l}</p>); }
    else flush();
  }
  flush();
  return <div className="pls-notices">{out}</div>;
}

/** 画面にそのまま出せる文か（英語の項目名・JSON の場所・内部の語を含まない） */
function isPlain(m: string | undefined): m is string {
  return !!m && !/[A-Za-z_]{2,}|\/mobilities|束|基準線|キャッシュ|: /.test(m);
}

function shortName(p: ProviderInfo) {
  if (p.id === "deepseek-opencode") return "DeepSeek";
  if (p.id === "claude-cli") return "Opus 5.5";
  return p.label;
}
