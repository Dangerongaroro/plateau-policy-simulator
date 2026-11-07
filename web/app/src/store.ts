// 画面全体の状態（zustand）。重いもの（Cesium・シミュレーションの主体）はここに入れない。
import { create } from "zustand";
import type { Demand, Goal, RoadSection, ScenarioResult } from "@pls/schema";
import type { CityRun } from "./lib/city.ts";
import type { ArticleInput, ArticleSet, Baseline, Defaults, InterpretOutcome, ProposeResult, ProviderId, ProviderInfo, Scenario } from "./types.ts";
import type { Evidence } from "@pls/schema";

export type TabId = "road" | "law" | "interpret" | "compare" | "city" | "propose" | "report";

export interface InterpretRun {
  id: string; setId: string; setName: string; provider: ProviderId; outcome: InterpretOutcome;
  /** 人が直した後の spec（outcome.doc.spec の複製） */
  spec: InterpretOutcome["doc"]["spec"];
  editedPaths: string[];
  articles: ArticleInput[];
  createdAt: string;
}

/** 流れる帯の 1 項目。diff は基準との差、significant が false なら灰色（ゆらぎの範囲）、null なら判定なし */
export interface TickerItem {
  id: string; label: string; value: number; digits?: number; unit?: string;
  diff?: number | null; lowerIsBetter?: boolean; significant?: boolean | null;
  /** 「仮データ」などの印 */
  tag?: string;
}

export interface SimResultEntry { result: ScenarioResult; sectionKey: string; at: string; }
export interface SensitivityEntry { delta: number; results: Record<string, ScenarioResult>; sectionKey: string; metric: string; }

/** 都市タブで選んだ区間の、基準と案の同じシードでのシミュレーション */
export interface CitySim {
  linkId: string; side: "left" | "right"; ruleId: string; ruleName: string; specKey: string;
  section: RoadSection; demand: Demand; base: ScenarioResult; plan: ScenarioResult; fast: boolean; at: string;
}
export type CityView = "risk" | "access";
export type CityAccessMob = "bicycleSidewalk" | "escooterSidewalk" | "robotSidewalk";

export interface AppState {
  tab: TabId;
  providers: ProviderInfo[];
  provider: ProviderId;
  defaults: Defaults | null;
  sections: RoadSection[];
  sectionsMock: boolean;
  sectionId: string | null;
  /** 手で直した区間（id ごと） */
  sectionEdits: Record<string, RoadSection>;
  baseline: Baseline | null;
  baselineMock: boolean;
  articleSets: ArticleSet[];
  activeSetId: string | null;
  runs: InterpretRun[];
  activeRunId: string | null;
  scenarios: Scenario[];
  mapScenarioId: string | null;
  results: Record<string, SimResultEntry>;
  sensitivity: SensitivityEntry[];
  proposeResult: ProposeResult | null;
  proposeGoal: Goal | null;
  proposeBaseScenarioId: string | null;
  /** 根拠を強調表示する引用 */
  focus: { path: string; evidence: Evidence[]; articles: ArticleInput[] } | null;
  /** ヘッダの下を流れる帯の中身。null なら比較結果から作る（結果もなければ仮データ）。都市データは統括が入れる */
  ticker: TickerItem[] | null;
  /** ⑤ 都市: 区内に当てる規則（null なら比較中の規則） */
  cityRuleId: string | null;
  /** ⑤ 都市: 区内に当てた結果 */
  city: CityRun | null;
  /** ⑤ 都市: 選んだ区間 */
  citySel: string | null;
  /** 一覧から選んだとき、地図をその区間に寄せるための合図 */
  cityFly: number;
  cityView: CityView;
  cityAccessMob: CityAccessMob;
  citySims: CitySim[];
  /** 区間ごとの交通量（都市の区間を地図で再生するとき。なければ既定の交通量） */
  sectionDemand: Record<string, Demand>;
  /** 最後に使った LLM（レポート用） */
  llmUsed: { provider: string; model: string; at: string; what: string }[];
  set: (p: Partial<AppState>) => void;
  addScenario: (s: Scenario) => void;
  updateScenario: (id: string, f: (s: Scenario) => Scenario) => void;
  removeScenario: (id: string) => void;
}

export const useApp = create<AppState>((set) => ({
  tab: "road",
  providers: [],
  provider: "deepseek-opencode",
  defaults: null,
  sections: [],
  sectionsMock: false,
  sectionId: null,
  sectionEdits: {},
  baseline: null,
  baselineMock: false,
  articleSets: [],
  activeSetId: null,
  runs: [],
  activeRunId: null,
  scenarios: [],
  mapScenarioId: null,
  results: {},
  sensitivity: [],
  proposeResult: null,
  proposeGoal: null,
  proposeBaseScenarioId: null,
  focus: null,
  ticker: null,
  cityRuleId: null,
  city: null,
  citySel: null,
  cityFly: 0,
  cityView: "risk",
  cityAccessMob: "bicycleSidewalk",
  citySims: [],
  sectionDemand: {},
  llmUsed: [],
  set: (p) => set(p),
  addScenario: (s) => set((st) => ({ scenarios: [...st.scenarios.filter((x) => x.id !== s.id), s] })),
  updateScenario: (id, f) => set((st) => ({ scenarios: st.scenarios.map((x) => (x.id === id ? f(x) : x)) })),
  removeScenario: (id) => set((st) => ({ scenarios: st.scenarios.filter((x) => x.id !== id) })),
}));

/** 選択中の区間（手で直したものがあればそちら） */
export function useSection(): RoadSection | null {
  return useApp((s) => (s.sectionId ? s.sectionEdits[s.sectionId] ?? s.sections.find((x) => x.id === s.sectionId) ?? null : null));
}
export function currentSection(s: AppState): RoadSection | null {
  return s.sectionId ? s.sectionEdits[s.sectionId] ?? s.sections.find((x) => x.id === s.sectionId) ?? null : null;
}
export function scenarioSection(s: AppState, sc: Scenario): RoadSection | null {
  return sc.sectionOverride ?? currentSection(s);
}
export const sectionKey = (sec: RoadSection | null) => (sec ? JSON.stringify([sec.id, sec.zones, sec.lanes, sec.signs, sec.speedLimitKmh, sec.lengthM]) : "");
