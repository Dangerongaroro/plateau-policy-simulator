// 逆向きの仕組み（2026-11-11）その 2: 候補を区内のスクリーニングで評価し、パレート最適の案と、目標ごとの並びを出す。
// 評価は run.ts と同じ screenCity（PLATEAU の全道路・角の見通し・勾配）をそのまま呼ぶ。計算の仕組みは変えない。
import type { BehaviorAssumptions, Mobility, RuleSpec } from "@pls/schema";
import type { CityModel } from "../city.ts";
import { screenCity } from "../city.ts";
import { SLOW_CAP_MS } from "@pls/sim";

/** 区内の指標（改正前＝現行法の基準線との比較） */
export interface CityMetrics {
  /** 便利さ: 歩道を通れるようになる道路の長さ [km]（自転車・キックボード（歩道モード）・配送ロボットの増減の合計） */
  convKm: number;
  /** 便利さ（速さ）: 歩道を通る自転車が出せる速さの上限 [km/h]。「徐行」はシミュレーションの仮定と同じ 10km/h */
  sidewalkKmh: number;
  /**
   * 便利さ（交差点の手前の速さ）: 歩道を通る自転車が交差点の手前で出せる速さの上限 [km/h]（2026-11-15 追加）。
   * 交差点の手前の規定がなければ sidewalkKmh と同じ。古い探索結果にはない
   */
  cornerKmh?: number;
  km: Record<"bicycle" | "escooter_sidewalk" | "delivery_robot", { before: number; after: number }>;
  /** 簡易危険度が上がる区間・下がる区間の数（差 0.02 を超えるもの。まとめと同じ） */
  riskUp: number;
  riskDown: number;
  changedLinks: number;
  changedLengthKm: number;
  /** 止まりきれない角（規則どおりに歩道を走っても、建物 LOD2 の壁から計算した見通しの中で止まれない角）の数 */
  corners: {
    before: number; after: number; newlyDanger: number; resolved: number;
    /** 主体ごとの止まりきれない角の数（重なりあり。2026-11-16 追加。古い探索結果では、現行法（base）とデモにだけ refresh-inverse-text.ts で足してある） */
    byMobility?: Partial<Record<Mobility, { before: number; after: number }>>;
  };
  /** 坂の区間（LOD3 の標高から求めた勾配の大きさが 2% 以上） */
  slope: { links: number; riskUp: number; riskDown: number; cornersBefore: number; cornersAfter: number };
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

export function cityMetrics(city: CityModel, spec: RuleSpec, baseline: RuleSpec, behavior: BehaviorAssumptions, before = screenCity(city, baseline, baseline, behavior)): CityMetrics {
  const z = spec.mobilities.bicycle.zones.sidewalk;
  const sidewalkKmh = Math.min(z.speedLimitKmh.value ?? Infinity, z.pedestrianDuty.value === "slow" ? SLOW_CAP_MS * 3.6 : Infinity);
  const ap = z.cornerApproach?.value;
  const cornerKmh = Math.min(sidewalkKmh, ap?.required ? ap.speedKmh ?? SLOW_CAP_MS * 3.6 : Infinity);
  const cr = screenCity(city, spec, baseline, behavior);
  const lenOf = new Map(city.links.map((l) => [l.id, l.lengthM]));
  // run.ts と同じ数え方（0.1km に丸める）。まとめの画面の数値とそろえる
  const km = (rows: typeof cr.links, k: "bicycleSidewalk" | "escooterSidewalk" | "robotSidewalk") => r1(rows.filter((r) => r[k]).reduce((s, r) => s + (lenOf.get(r.linkId) ?? 0), 0) / 1000);
  const kms: CityMetrics["km"] = {
    bicycle: { before: km(before.links, "bicycleSidewalk"), after: km(cr.links, "bicycleSidewalk") },
    escooter_sidewalk: { before: km(before.links, "escooterSidewalk"), after: km(cr.links, "escooterSidewalk") },
    delivery_robot: { before: km(before.links, "robotSidewalk"), after: km(cr.links, "robotSidewalk") },
  };
  return {
    convKm: r1(Object.values(kms).reduce((s, x) => s + x.after - x.before, 0)),
    sidewalkKmh: Number.isFinite(sidewalkKmh) ? r1(sidewalkKmh) : 99,
    cornerKmh: Number.isFinite(cornerKmh) ? r1(cornerKmh) : 99,
    km: kms,
    riskUp: cr.summary.riskUp, riskDown: cr.summary.riskDown,
    changedLinks: cr.summary.changedLinks, changedLengthKm: r2(cr.summary.changedLengthKm),
    corners: { before: cr.corners.dangerBefore, after: cr.corners.dangerAfter, newlyDanger: cr.corners.newlyDanger, resolved: cr.corners.resolved, byMobility: cr.corners.byMobility },
    slope: { links: cr.slope.links, riskUp: cr.slope.riskUp, riskDown: cr.slope.riskDown, cornersBefore: cr.slope.dangerCornersBefore, cornersAfter: cr.slope.dangerCornersAfter },
  };
}

/**
 * パレート最適を決める 6 つの指標（便利さの 3 つは大きいほど、安全の 3 つは小さいほど良い）。
 * 歩道での速さを便利さに入れるのは、入れないと「時速4km」がどの指標でも損をしない案になり、速さの引き換えが見えなくなるため。
 * 交差点の手前の速さ（cornerKmh、2026-11-15）も同じ理由で便利さに入れる。交差点の手前の規定がない案では sidewalkKmh と同じ値なので、
 * その案どうしの勝ち負け（2026-11-12 までのパレート最適）は変わらない。
 */
export const OBJECTIVES = ["convKm", "sidewalkKmh", "cornerKmh", "riskUp", "corners", "slopeRiskUp"] as const;
export type Objective = (typeof OBJECTIVES)[number];
export const cornerKmhOf = (m: Pick<CityMetrics, "sidewalkKmh" | "cornerKmh">) => m.cornerKmh ?? m.sidewalkKmh;
/** 小さいほど良い形にそろえた値 */
export function objectiveVector(m: CityMetrics): Record<Objective, number> {
  return { convKm: -m.convKm, sidewalkKmh: -m.sidewalkKmh, cornerKmh: -cornerKmhOf(m), riskUp: m.riskUp, corners: m.corners.after, slopeRiskUp: m.slope.riskUp };
}

/** a が b に勝つ（どの指標でも負けず、どれかで勝つ） */
export function dominates(a: CityMetrics, b: CityMetrics): boolean {
  const x = objectiveVector(a), y = objectiveVector(b);
  let strictly = false;
  for (const k of OBJECTIVES) {
    if (x[k] > y[k]) return false;
    if (x[k] < y[k]) strictly = true;
  }
  return strictly;
}

/**
 * どの指標も悪くせずに、さらに良くできる案がほかにない案（パレート最適）。指標がまったく同じ案は、どちらも残す。
 * 「全部の指標で負ける相手がいない案」（弱いパレート最適）とは違う。同点が多いので、そちらで数えると 636 通りのうち 633 通りになる（監査 final-tech 3）
 */
export function paretoFront<T extends { metrics: CityMetrics }>(items: T[]): Set<T> {
  return new Set(items.filter((a) => !items.some((b) => b !== a && dominates(b.metrics, a.metrics))));
}

/**
 * 「時速6km以上に限る」の切り替え（監査 opus2 推-8）。時速 4km は自転車で走り続けるのが難しく、現実的か要検討なので、
 * 画面の既定の並びはこの条件をかけたもの（徐行のままの案は時速 10km とみなすので含む）。
 * 時速 4km の案は、ほかの速さの案に勝てない（速さの指標で必ず負ける）ので、この条件をかけてもパレート最適の印は変わらない。
 * 交差点の手前の速さ（2026-11-15）は時速 4km 以上を現実的とみなす。時速 2km は自転車では走り続けにくく、手前 30m を通るのに 54 秒かかる。
 */
export const MIN_REALISTIC_KMH = 6;
export const MIN_REALISTIC_CORNER_KMH = 4;
export const isRealistic = (m: Pick<CityMetrics, "sidewalkKmh" | "cornerKmh">) => m.sidewalkKmh >= MIN_REALISTIC_KMH && cornerKmhOf(m) >= MIN_REALISTIC_CORNER_KMH;

/** 目標の型 */
export interface Goal {
  id: "safe" | "corner" | "balance";
  label: string;
  description: string;
  /** 散布図の縦軸の既定 */
  axis: "riskUp" | "corners" | "slopeRiskUp";
}
export const GOALS: Goal[] = [
  {
    id: "safe", label: "簡易危険度が上がる区間を出さない範囲で、通れる道をいちばん長く",
    description: "この目標の上位の案でも、新たに止まりきれなくなる角は出ます。簡易危険度が上がる区間を出さない案（坂の区間も含めて）のうち、歩道を通れる道路がいちばん長くなる案を上にします。長さが同じなら、歩道で出せる速さが高く、止まりきれない角が少ない案を上にします。角の増え方は縦軸を「止まりきれない角の数」に切り替えると確かめられます。",
    axis: "riskUp",
  },
  {
    id: "corner", label: "止まりきれない角の増え方を抑えて、通れる道を延ばす",
    description: "見通しの悪い角（PLATEAUの建物の壁と、目の高さに届く都市設備・街路樹・植え込みから計算）で止まりきれない角が1か所増えるごとに、通れる道路が何km延びるかを比べ、効率のよい案を上にします。合計が今より増えない案は、増え方を0とみなします。簡易危険度が上がる区間がない案に限ります。",
    axis: "corners",
  },
  {
    id: "balance", label: "利便性と安全性のバランスをとる",
    description: "利便性（通れる道路の長さと、歩道で出せる速さ）と安全性（3つの指標）を、それぞれいちばん大きい案を1として同じ重さで見て、差し引きが大きい案を上にします。",
    axis: "riskUp",
  },
];

/** 目標ごとの並び（パレート最適の案の中から、通れる道が延びる案だけ） */
export function rankForGoal<T extends { id: string; metrics: CityMetrics }>(goal: Goal["id"], front: T[], base: CityMetrics): T[] {
  const m = (x: T) => x.metrics;
  const added = (x: CityMetrics) => Math.max(0, x.corners.after - base.corners.after);
  const byConv = (a: T, b: T) => m(b).convKm - m(a).convKm || m(b).sidewalkKmh - m(a).sidewalkKmh || m(a).corners.after - m(b).corners.after || cornerKmhOf(m(b)) - cornerKmhOf(m(a)) || m(b).riskDown - m(a).riskDown || a.id.localeCompare(b.id);
  const useful = front.filter((x) => m(x).convKm > 0);
  if (goal === "safe") return useful.filter((x) => m(x).riskUp === 0 && m(x).slope.riskUp === 0).sort(byConv);
  if (goal === "corner") {
    const eff = (x: CityMetrics) => x.convKm / (added(x) + 1);
    return useful.filter((x) => m(x).riskUp === 0 && m(x).slope.riskUp === 0).sort((a, b) => eff(m(b)) - eff(m(a)) || byConv(a, b));
  }
  const max = (f: (x: CityMetrics) => number) => Math.max(1e-9, ...front.map((x) => f(m(x))));
  const mc = max((x) => x.convKm), mr = max((x) => x.riskUp), mk = max(added), ms = max((x) => x.slope.riskUp);
  // 交差点の手前で速さを落とす分は、歩道での速さの半分の重さで差し引く（手前 30m だけにかかるため。交差点の手前の規定がない案では 0）
  const speed = (x: CityMetrics) => (Math.min(10, x.sidewalkKmh) - 4) / 6 - (Math.min(10, x.sidewalkKmh) - Math.min(10, cornerKmhOf(x))) / 12;
  const score = (x: CityMetrics) => (x.convKm / mc + speed(x)) / 2 - (x.riskUp / mr + added(x) / mk + x.slope.riskUp / ms) / 3;
  return [...useful].sort((a, b) => score(m(b)) - score(m(a)) || byConv(a, b));
}

/** 効率（止まりきれない角 1 か所の増加あたりに延びる道路 km）。画面の説明用 */
export const cornerEfficiency = (m: CityMetrics, base: CityMetrics) => m.convKm / (Math.max(0, m.corners.after - base.corners.after) + 1);
