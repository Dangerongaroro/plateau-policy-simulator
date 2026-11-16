// 目標から条文の案を探す（逆向きの仕組み）の型と、改正案の当てはめ。
// 探索そのものはサーバ（server/src/inverse/、scripts/build-inverse.ts）で前もって行い、結果の JSON を読むだけ。
import type { ArticleInput } from "../types.ts";

export interface InvMetrics {
  convKm: number;
  /** 歩道での速さ・交差点の手前の速さの上限 [km/h]（交差点の手前は 2026-11-15 から。古い JSON にはない） */
  sidewalkKmh?: number;
  cornerKmh?: number;
  km: Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>;
  riskUp: number; riskDown: number; changedLinks: number; changedLengthKm: number;
  corners: {
    before: number; after: number; newlyDanger: number; resolved: number;
    /** 主体ごとの止まりきれない角の数（重なりあり。2026-11-16。現行法とデモにだけある） */
    byMobility?: Partial<Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>>;
  };
  slope: { links: number; riskUp: number; riskDown: number; cornersBefore: number; cornersAfter: number };
}
export interface InvKnobs {
  bicycle: number | null; scooter: number | null; speedKmh: number | null;
  /** 交差点の手前 30m での速さの上限 [km/h]（2026-11-15）。ない・null は定めなし */
  approachKmh?: number | null;
}
export interface InvRow { docId: string; lawTitle: string; articlePath: string; oldText: string; newText: string; after?: string }
export interface InvCheck {
  ok: boolean;
  validate: { ok: boolean; errors: number; warnings: number; quotes: number };
  staleQuotes: string[];
  widthNumbers: { ok: boolean; missing: number[] };
  readBack: { ok: boolean };
}
export interface InvAi {
  status: "done" | "not_run" | "error";
  model?: string; seconds?: number; message?: string;
  /** 読み取りが検査（引用・数値）に通ったか */
  valid?: boolean;
  /** ねらいどおりのルールに読めたか（項目ごと） */
  items?: { label: string; expected: string; got: string; match: boolean }[];
  match?: boolean;
  /** AI の読み取りで区内を計算し直したときの指標が、ひな形の読み取りと同じか */
  sameMetrics?: boolean;
}
export interface InvStreet {
  name: string | null; side: "left" | "right";
  metrics: Record<string, { before: number; after: number; diff: number; ci95: number; significant: boolean }>;
}
export interface InvCandidate {
  id: string; knobs: InvKnobs; metrics: InvMetrics; pareto: boolean;
  /** パレート最適の案・デモと同じ案・目標の上位の案だけに付く */
  draft?: { planName: string; points: string[]; rows: InvRow[]; check: InvCheck };
  /** 通りのシミュレーション（20 回）で確かめた結果 */
  street?: InvStreet | null;
  ai?: InvAi;
  /** デモと同じ案なら、そのデモの id */
  sampleId?: string;
}
export interface InvGoal {
  id: "safe" | "corner" | "balance"; label: string; description: string; axis: "riskUp" | "corners" | "slopeRiskUp";
  /** すべての速さの案の並び */
  ranking: string[];
  /** 歩道での速さが時速6km以上（徐行のままを含む）の案だけの並び（画面の既定） */
  rankingMin6?: string[];
}
export interface InverseData {
  version: number; createdAt: string;
  counts: { screened: number; candidates: number; pareto: number; drafted: number; verified: number; aiChecked: number };
  timings: { screenSec: number; perCandidateSec: number; streetSec: number | null; aiSec: number | null };
  base: InvMetrics;
  samples: { id: string; title: string; metrics: InvMetrics; candidateId: string | null }[];
  goals: InvGoal[];
  facts: {
    openWithoutMoreCorners: number; openWithoutRiskUp: number; open: number;
    /** 交差点の手前の速さごと（2026-11-15）。minAdded は止まりきれない角の増え方のいちばん小さい値 */
    byApproach?: { approachKmh: number | null; open: number; withoutMoreCorners: number; minAdded: number | null; pareto: number }[];
  };
  candidates: InvCandidate[];
  /** 通りのシミュレーションまで確かめた案（公開版で「この案で試す」から実行できる） */
  verified: string[];
}

const key = (a: { docId: string; articlePath: string }) => `${a.docId}|${a.articlePath}`;

/** 新旧対照表の行を、現行法の条文の束に当てる（server/src/inverse/draft.ts の applyDraftRows と同じ規則） */
export function applyDraft(base: ArticleInput[], rows: InvRow[]): ArticleInput[] {
  let out = structuredClone(base);
  for (const r of rows) {
    if (r.oldText && r.newText) { const a = out.find((x) => key(x) === key(r)); if (a) a.text = r.newText; }
    else if (r.oldText) out = out.filter((x) => key(x) !== key(r));
  }
  for (const r of rows) if (!r.oldText) {
    const i = r.after ? out.findIndex((x) => key(x) === r.after) : -1;
    out.splice(i + 1, 0, { docId: r.docId, lawTitle: r.lawTitle, articlePath: r.articlePath, text: r.newText });
  }
  return out;
}

/** 条文の束を、並びによらずに比べる */
export function sameArticles(a: ArticleInput[], b: ArticleInput[]): boolean {
  const m = (x: ArticleInput[]) => JSON.stringify([...x].map((y) => [key(y), y.text]).sort((p, q) => p[0].localeCompare(q[0])));
  return m(a) === m(b);
}

export const INV_PREFIX = "inv:";

/**
 * explore.json の新旧対照表の行は、同じ行を何度も書かないよう rowTable にまとめ、案には番号（rowRefs）だけを入れている
 * （2026-11-15。候補が 636 通りになり、そのままだと 1MB を超えるため）。読んだら rows に戻す。古い JSON（rows を直接持つ）はそのまま
 */
export function expandInverse(d: InverseData & { rowTable?: InvRow[] }): InverseData {
  if (!d.rowTable) return d;
  for (const c of d.candidates) {
    const dr = c.draft as (InvCandidate["draft"] & { rowRefs?: number[] }) | undefined;
    if (dr?.rowRefs && !dr.rows) dr.rows = dr.rowRefs.map((i) => d.rowTable![i]);
  }
  return d;
}
