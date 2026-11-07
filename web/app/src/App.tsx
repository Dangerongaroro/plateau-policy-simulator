import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { ErrorBoundary } from "./components/common.tsx";
import { ProviderPicker } from "./components/ProviderPicker.tsx";
import { Ticker } from "./components/Ticker.tsx";
import { MapView } from "./map/MapView.tsx";
import { STEPS, stepDone } from "./steps.ts";
import { useApp, type AppState } from "./store.ts";
import { CityTab } from "./tabs/CityTab.tsx";
import { CompareTab } from "./tabs/CompareTab.tsx";
import { InterpretTab } from "./tabs/InterpretTab.tsx";
import { LawTab } from "./tabs/LawTab.tsx";
import { ProposeTab } from "./tabs/ProposeTab.tsx";
import { ReportTab } from "./tabs/ReportTab.tsx";
import { RoadTab } from "./tabs/RoadTab.tsx";

function Stepper() {
  const tab = useApp((s) => s.tab);
  const set = useApp((s) => s.set);
  const st = useApp() as AppState;
  return (
    <nav className="stepper" aria-label="作品の手順">
      {STEPS.map((s, i) => {
        const done = stepDone(s.id, st);
        const on = tab === s.id;
        return (
          <button key={s.id} data-tab={s.id} className={`step ${on ? "on" : ""} ${done ? "done" : ""}`} onClick={() => set({ tab: s.id })}
            aria-current={on ? "step" : undefined} title={s.hint}>
            <span className="step-badge" aria-hidden>{done && !on ? "✓" : s.n}</span>
            <span className="step-label">{s.label}</span>
            {i < STEPS.length - 1 && <span className="step-sep" aria-hidden />}
          </button>
        );
      })}
    </nav>
  );
}

export function App() {
  const tab = useApp((s) => s.tab);
  const set = useApp((s) => s.set);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const [mapKey, setMapKey] = useState(0);

  useEffect(() => {
    (async () => {
      try { await api.health(); } catch { setServerErr("サーバ（127.0.0.1:8787）に繋がらない。別のターミナルで npm run dev -w @pls/server を起動する。"); return; }
      const [providers, defaults, sections, baseline] = await Promise.all([
        api.providers().catch(() => []), api.defaults(), api.sections(), api.baseline(),
      ]);
      const def = providers.find((p) => p.isDefault)?.id ?? "deepseek-opencode";
      const scenarios = baseline.spec ? [{
        id: "baseline", name: "現行法の正解（基準線）", kind: "baseline" as const, spec: baseline.spec, articles: baseline.articles,
        note: "人が確認した現行法の規則（LLM は使っていない）", createdAt: new Date().toISOString(),
      }] : [];
      set({
        providers, provider: def, defaults, sections, sectionId: sections[0]?.id ?? null, baseline,
        articleSets: [{ id: "current", name: "現行法（基準線の条文）", kind: "current", articles: baseline.articles }],
        activeSetId: "current", scenarios, mapScenarioId: scenarios[0]?.id ?? null, proposeBaseScenarioId: scenarios[0]?.id ?? null,
      });
      if (!sections.length) setServerErr("区間データ（data/sections/marunouchi.json）がサーバにない。");
      else if (!baseline.spec) setServerErr("現行法の基準線（data/baseline/current-law.rulespec.json）がサーバにない。");
    })().catch((e) => setServerErr(`読み込みに失敗した: ${(e as Error).message}`));
  }, [set]);

  // 手順を変えたら右パネルを先頭へ
  useEffect(() => { document.querySelector(".tab-scroll")?.scrollTo({ top: 0 }); }, [tab]);

  return (
    <div className="app">
      <header className="app-header no-print">
        <div className="brand">
          <h1>PLATEAU 法令シミュレーター</h1>
          <div className="tagline">新しいモビリティの条文を LLM が読み、丸の内の実在の道路で回し、改正案まで返す</div>
        </div>
        <Stepper />
        <ProviderPicker />
      </header>
      <Ticker />
      {serverErr && <div className="banner no-print" role="alert">{serverErr}</div>}
      <main className="app-main">
        <section className="left no-print" aria-label="地図">
          <ErrorBoundary label="地図" onReset={() => setMapKey((k) => k + 1)}>
            <MapView key={mapKey} />
          </ErrorBoundary>
        </section>
        <section className="side-panel" aria-label="手順のパネル">
          <div className="tab-scroll">
            <ErrorBoundary label="右のパネル" key={tab}>
              {tab === "road" && <RoadTab />}
              {tab === "law" && <LawTab />}
              {tab === "interpret" && <InterpretTab />}
              {tab === "compare" && <CompareTab />}
              {tab === "city" && <CityTab />}
              {tab === "propose" && <ProposeTab />}
              {tab === "report" && <ReportTab />}
            </ErrorBoundary>
          </div>
          <div id="drawer-slot" className="no-print" />
        </section>
      </main>
    </div>
  );
}
