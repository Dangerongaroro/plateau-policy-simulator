// サーバ（web/server/src/main.ts・run.ts）の応答の型を写したもの。サーバはアプリの依存にしない。
// @pls/schema からは型だけを読む（値を読むと zod が最初の JS に入るため）。
import type { Amendment, Demand, MetricKey, Mobility, RoadSection, RuleSpec, SightBlocker } from "@pls/schema";

export interface ArticleInput { docId: string; lawTitle: string; articlePath: string; text: string; }
export interface Issue { path: string; level: "error" | "warning"; message: string; }

export type Stage = "base" | "amend" | "city" | "street" | "summary";

export interface Job<T = unknown> {
  id: string; kind: string; state: "running" | "done" | "error"; progress: string[];
  stage?: string; stages?: string[];
  result?: T;
  error?: { message: string; unavailable?: boolean; provider?: string; retryAfterMs?: number };
  startedAt: number;
}

export interface StreetMetric { before: number; after: number; diff: number; ci95: number; significant: boolean; }

export interface RunSummary {
  ruleChanges: { path: string; label: string; before: unknown; after: unknown; quote: string | null; articlePath: string | null }[];
  city: {
    screened: number; changedLinks: number; changedLengthKm: number; riskUp: number; riskDown: number;
    sidewalkKm: Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>;
    topStreets: { linkId: string; name: string | null; riskBefore: number; riskAfter: number; pedPerHour: number; /** 簡易危険度がいちばん変わった側の歩道の幅 m */ widthM: number }[];
    /** 出会い頭の危険な角（規則どおりに歩道を走っても、建物で見えない角で止まりきれない角）。古い結果にはない */
    corners?: null | {
      assessed: number; dangerBefore: number; dangerAfter: number; newlyDanger: number; resolved: number;
      byMobility: Partial<Record<Mobility, { before: number; after: number }>>;
    };
    /** 坂の区間（勾配の大きさが thresholdPct% 以上） */
    slope?: { thresholdPct: number; links: number; riskUp: number; riskDown: number; dangerCornersBefore: number; dangerCornersAfter: number };
  };
  street: null | {
    linkId: string; name: string | null; side: "left" | "right"; section: RoadSection; pedPerHour: number;
    /** サーバが通りのシミュレーションに使った交通量（配送ロボットを含む） */
    demand?: Demand;
    metrics: Partial<Record<MetricKey, StreetMetric>>;
    /** 歩道の幅の出典（LOD3 / LOD2） */
    width?: { effectiveM: number; source: "lod3" | "lod2" | "lod1_estimated"; lod2EffectiveM: number | null };
    /** 勾配 [%]（centerline の始点→終点で上りが正）。LOD3 がなければ null */
    grade?: { pct: number; maxPct: number | null } | null;
    ends?: StreetEnd[];
    /** 通りを指定して選んだとき（デモ 3 はデモ 1 と同じ通り）。reason は「デモ1と同じ通りで比べる」など。古い結果・自動で選んだときはない */
    pinned?: { reason: string | null };
  };
  /** 歩行者の量の較正（サーバ run.ts の pedCalibration）。古い結果にはない */
  pedCalibration?: { method: "points" | "area_station_ridership" | "none"; pedScale: number; ridershipPerDay?: number; railShare?: number };
  assumptions: string[];
  warnings: string[];
  /** 結果の読み方に関わるデータの限界（該当するときだけ） */
  notes?: string[];
}

/** 通りの端の角（サーバ run.ts の StreetEnd） */
export interface StreetEnd {
  end: "start" | "end"; ahead: boolean; cornerId: string; sightM: number; capped: boolean; crossPedPerHour: number; approachGradePct: number;
  before: Partial<Record<Mobility, { speedKmh: number; stopM: number }>>; after: Partial<Record<Mobility, { speedKmh: number; stopM: number }>>;
  dangerBefore: Mobility[]; dangerAfter: Mobility[];
  geom: { p: [number, number]; bearings: [number, number]; paths: [string, string]; otherLinkId: string; otherName: string | null };
  /** 見通しをさえぎった物（建物・街路樹・植え込み・設備）と、建物だけで計算したときの見通し。前の版の結果にはない */
  blocker?: { kind: SightBlocker | null; p: [number, number] | null; buildingOnlyM: number; id?: string | null; label?: string | null };
}

/** 改正の前後で、出会い頭の危険な角かどうかが変わった角（p: 交点、s: new=危険になる・resolved=危険でなくなる、d: 見通し m） */
export interface ChangedCorner { id: string; p: [number, number]; s: "new" | "resolved"; d: number; by: Mobility[]; }

/** 区内の 1 区間の当てはめ結果（r: 改正後の簡易危険度、b: 改正前、w: 歩道の幅 m（狭い側）、ped: 歩行者 人/時、ca/cb: 両端の出会い頭の危険な角の数 改正後/改正前） */
export interface CityRow { id: string; r: number; b: number; changed: boolean; bike: boolean; ped: number; w: number; ca?: number; cb?: number; }

export interface RunResult {
  base: { ok: boolean; cached: boolean; issues: Issue[]; spec: RuleSpec };
  amended: { ok: boolean; cached: boolean; issues: Issue[]; changedPaths: string[]; autoReverted: string[]; spec: RuleSpec };
  city: null | { links: CityRow[]; representatives: { linkId: string; name: string | null; delta: number }[]; corners?: ChangedCorner[] };
  summary: RunSummary;
  timings: Partial<Record<Stage, number>>;
}

export interface Sample { id: string; title: string; description: string; newArticles: ArticleInput[]; }

export interface DraftResult {
  draft: { title: string; rationale: string; amendments: Amendment[] };
  newArticles: ArticleInput[];
  errors: string[];
  model?: string;
}

export type ProviderId = "deepseek-opencode" | "claude-cli";
export interface ProviderInfo {
  id: ProviderId; label: string; model: string; isDefault: boolean;
  available: boolean; detail: string; retryAt?: string;
}

/** /api/city/links の 1 区間（地図用） */
export interface CityLink {
  id: string; name: string | null; centerline: [number, number][]; lengthM: number; elevated: boolean;
  roadwayWidthM: number; sides: { side: "left" | "right"; w: number; eff: number; ped: number; /** 幅を測った面（LOD3 / LOD2）。lod1_estimated は推計（LOD1 しかない道路） */ src?: "lod3" | "lod2" | "lod1_estimated" }[];
  pedPerHour: number;
  /** 勾配 [%]（centerline の始点→終点で上りが正）と最大勾配。LOD3 の標高から。ない区間もある */
  g?: number; gMax?: number | null;
}

export interface KnownLaw { id: string; title: string; }
