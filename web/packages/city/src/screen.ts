// 条文（RuleSpec）を区内のすべての道路区間に当てる「スクリーニング」。
// 区間ごとに、どの主体がどこを通れるか（理由つき）と、歩道の混雑・危険の目安を出す。
// これはシミュレーションではなく、影響の大きい区間を見つけるための簡易な指標。代表区間は別途シミュレーションで確かめる。
import {
  MOBILITIES, MOBILITY_LABELS, ZONE_LABELS,
  type BehaviorAssumptions, type LinkScreening, type Mobility, type RoadLink, type RoadSection, type RuleSpec, type Zone,
} from "@pls/schema";
import { gradeSpeedMs, resolveRules, stoppingDistanceM, walkwayLos, type ResolvedRules } from "@pls/sim";
import type { LinkDemand } from "./join.ts";

/** 区内全体に当てるための仮定（いずれも較正していない。画面とレポートで仮定と明示） */
export interface ScreenAssumptions {
  /** 歩行者量に対するマイクロモビリティの量の比（丸の内の想定値から） */
  microPerPed: Partial<Record<Mobility, number>>;
  /** 配送のうちロボットが担う割合とピーク時の集中率 */
  robotShareOfDeliveries: number;
  deliveryPeakHourShare: number;
  /** 規制速度が不明な区間に使う値 */
  fallbackSpeedLimitKmh: number;
  /** 歩行者量の較正係数（実測 ÷ 推計の中央値） */
  pedScale: number;
  /**
   * 角の効果の重み（仮定・較正していない）。角 1 か所の「見えてからでは止まれない」分を、区間の途中の危険の目安と同じ形
   * （歩行者の密度 × 車両の量 × 速さ）で足すときの係数。1 なら、角へ向かう車両と交わる通りの歩行者を、区間の途中と同じ重みで数える。
   */
  cornerWeight: number;
  /** 停止距離の反応時間の上書き [秒]（感度分析のときだけ。なければ主体ごとの既定値 = sim の STOPPING） */
  reactionS?: number;
}

export const DEFAULT_SCREEN_ASSUMPTIONS: ScreenAssumptions = {
  microPerPed: { bicycle: 300 / 2800, escooter: 150 / 2800 },
  robotShareOfDeliveries: 0.05,
  deliveryPeakHourShare: 0.12,
  fallbackSpeedLimitKmh: 40,
  pedScale: 1,
  cornerWeight: 1,
};

/**
 * 区間の片側の端にある交差点の角（PLATEAU の道路 LOD2 の車道交差部と、建物 LOD2 の壁から計算した見通し）。
 * その側の歩道を走る車両が、角を曲がってくる（交わる通りの歩道を来る）歩行者と出会う所。
 */
export interface SideCorner {
  /** 角の識別子（交差点の id と角の番号） */
  id: string;
  /** 区間の centerline のどちらの端にあるか */
  end: "start" | "end";
  /** 見通し距離 [m]（建物と、目の高さに届く都市設備・植生。frn・veg のない場所の塀・街路樹と駐車車両は入っていない） */
  sightM: number;
  /** 交わる通りの、角に面した側の歩行者 [人/時]（両方向計） */
  crossPedPerHour: number;
  /** 交わる通りの、角に面した側の歩道の有効幅員 [m]（歩道がなければ 0） */
  crossWidthM: number;
}
/** 区間の側ごとの角（キーは `${linkId}:${side}`） */
export type CornerIndex = Map<string, SideCorner[]>;
export const cornerKey = (linkId: string, side: "left" | "right") => `${linkId}:${side}`;

/** 角へ向かって進むときの勾配 [%]（上りが正）。区間の終点側の角へは始点→終点の向き、始点側の角へは逆向き */
export const approachGrade = (link: RoadLink, end: "start" | "end") => (link.gradePct ?? 0) * (end === "end" ? 1 : -1);

/** 坂とみなす勾配の大きさ [%]（まとめの「坂の区間」の数え方） */
export const SLOPE_PCT = 2;

const MICRO: Mobility[] = ["bicycle", "escooter", "escooter_sidewalk", "delivery_robot"];
/** 歩道上の主体の典型的な速度 [m/s]（危険の目安の重みづけ。上限速度があればそちらを使う） */
const TYPICAL_SPEED: Partial<Record<Mobility, number>> = { bicycle: 3.5, escooter: 4.5, escooter_sidewalk: 1.7, delivery_robot: 1.5 };

/** 配送ロボットの流量 [台/時]（沿道の配送件数 × ロボットの割合 × ピーク率 ÷ 歩道の数）。シミュレーションでも同じ式を使う */
export function robotFlowPerHour(d: LinkDemand | undefined, link: RoadLink, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS): number {
  return (d?.deliveriesPerDay ?? 0) * a.robotShareOfDeliveries * a.deliveryPeakHourShare / Math.max(1, link.sides.length);
}

/** 道路区間の片側を、シミュレーションの横断面にする。corners を渡すと、区間の向きに進んだ先の角を endCorner に付ける */
export function linkToSection(link: RoadLink, sideIdx: number, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS, corners?: CornerIndex): RoadSection | null {
  const side = link.sides[sideIdx];
  if (!side || side.effectiveSidewalkWidthM <= 0.5) return null;
  const roadway = link.oneWay ? link.roadwayWidthM : link.roadwayWidthM / 2;
  const centerline = side.side === "left" ? link.centerline : [...link.centerline].reverse();
  // 横断面は進行方向の左が建物側。左側は centerline の向き、右側は逆向きに進む
  const forward = side.side === "left";
  const gradePct = link.gradePct != null ? +(forward ? link.gradePct : -link.gradePct).toFixed(2) : undefined;
  const endC = corners?.get(cornerKey(link.id, side.side))?.find((c) => c.end === (forward ? "end" : "start"));
  const est = side.widthSource === "lod1_estimated";
  const src = side.widthSource === "lod3" ? "LOD3 の歩道部の面で測った値" : est
    ? `推計の値。LOD1 しかない道路のため、道路の全幅${link.lod1TotalWidthM != null ? ` ${link.lod1TotalWidthM.toFixed(2)}m` : ""}から区内の LOD2 の区間の表で決めた`
    : "LOD2 の歩道部の面で測った値";
  return {
    id: `${link.id}:${side.side}`,
    name: `${link.name ?? link.id}（${side.side === "left" ? "左" : "右"}側）`,
    lengthM: Math.max(20, Math.min(link.lengthM, 300)),
    zones: [{ zone: "sidewalk", widthM: side.effectiveSidewalkWidthM }, { zone: "roadway", widthM: Math.max(3, roadway) }],
    lanes: Math.max(1, Math.round((link.oneWay ? link.lanesEstimated : link.lanesEstimated / 2))),
    signs: link.signs,
    speedLimitKmh: link.speedLimitKmh ?? a.fallbackSpeedLimitKmh,
    centerline,
    source: `PLATEAU 道路区間 ${link.id}（歩道の幅 ${side.effectiveSidewalkWidthM.toFixed(2)}m、${src}。` +
      (est ? "植樹帯などは分からない）" : "道路モデルでは植樹帯が分かれていないため植樹帯を含む。植生モデルで植栽が分かる一部の区間だけ差し引いた）") +
      (gradePct != null ? `。勾配 ${gradePct.toFixed(1)}%（LOD3 の標高から、進む向きに上りが正）` : "") +
      (link.speedLimitKmh == null ? `。規制速度は不明のため ${a.fallbackSpeedLimitKmh}km/h（仮）` : "") +
      (link.oneWay == null ? "。一方通行かは不明のため対面通行とみなした" : ""),
    ...(gradePct != null ? { gradePct } : {}),
    ...(endC ? { endCorner: { sightM: endC.sightM, crossPedPerHour: Math.round(endC.crossPedPerHour), id: endC.id } } : {}),
  };
}

/**
 * 歩道を通る主体ごとの量 [台/時]。シミュレーション（sim の chooseZone）と同じ選び方:
 * 規則に従う人は通ってよい区画から重みの比で選び、従わない人は行動の仮定の violationZone へ行く。
 */
function sidewalkFlows(r: ResolvedRules, zones: Zone[], flows: Partial<Record<Mobility, number>>, behavior: BehaviorAssumptions) {
  const out: Partial<Record<Mobility, number>> = {};
  for (const m of MICRO) {
    const f = flows[m] ?? 0;
    const R = r.mobilities[m];
    if (!f || !R.present) continue;
    const cand = zones.filter((z) => R.allowed[z] && R.zoneWeights[z] > 0);
    const total = cand.reduce((s, z) => s + R.zoneWeights[z], 0);
    const legalShare = total > 0 && cand.includes("sidewalk") ? R.zoneWeights.sidewalk / total : 0;
    const vz = behavior.perMobility[m]?.violationZone;
    out[m] = f * (R.compliance * legalShare + (1 - R.compliance) * (vz === "sidewalk" ? 1 : 0));
  }
  return out;
}

/** 歩道を通る量のうち、規則に反して通っている量 [台/時]（速度の上限を当てない分） */
function illegalSidewalkFlows(r: ResolvedRules, flows: Partial<Record<Mobility, number>>, behavior: BehaviorAssumptions) {
  const out: Partial<Record<Mobility, number>> = {};
  for (const m of MICRO) {
    const f = flows[m] ?? 0;
    const R = r.mobilities[m];
    if (!f || !R.present || R.allowed.sidewalk) continue;
    out[m] = f * (1 - R.compliance) * (behavior.perMobility[m]?.violationZone === "sidewalk" ? 1 : 0);
  }
  return out;
}

/** 角 1 か所の当てはめ結果（その側の歩道を走る車両から見たもの） */
export interface SideCornerScreening {
  id: string;
  end: "start" | "end";
  sightM: number;
  /** 角へ向かう勾配 [%]（上りが正） */
  approachGradePct: number;
  /** 規則どおりに歩道を走る車両の、角へ向かう速さ [km/h] と停止距離 [m]（その主体が規則どおりに歩道を走るときだけ） */
  legal: Partial<Record<Mobility, { speedKmh: number; stopM: number }>>;
  /** 規則どおりに走っても、停止距離が見通しより長い主体（出会い頭の危険な角） */
  danger: Mobility[];
  /** 角の効果（危険の目安に足した分。規則に反して歩道を走る分も含む） */
  raw: number;
}

export interface SideScreening {
  side: "left" | "right";
  section: RoadSection;
  pedPerHour: number;
  losPed: number;
  sidewalkMicro: Partial<Record<Mobility, number>>;
  /** 危険の目安（区間の途中 midRaw ＋ 両端の角 cornerRaw） */
  riskRaw: number;
  midRaw: number;
  cornerRaw: number;
  corners: SideCornerScreening[];
  access: Partial<Record<Mobility, { sidewalk: boolean; roadway: boolean }>>;
  reasons: string[];
}

/** 危険の目安の正規化の基準。値の大小の比較だけに使う（0〜1 に写す） */
export const RISK_SCALE = 2.0;

/** 区間の両側を基準の規則で当てはめる（基準の結果を使い回すため） */
export function screenSides(spec: RuleSpec, link: RoadLink, d: LinkDemand | undefined, behavior: BehaviorAssumptions, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS, corners?: CornerIndex): SideScreening[] {
  return link.sides.map((_, i) => screenSide(spec, link, i, d, behavior, a, corners)).filter((x): x is SideScreening => !!x);
}

/**
 * 区間の片側の当てはめ。危険の目安 = 区間の途中（歩行者の密度 × 歩道の車両の量 × 速さ）＋ 両端の角。
 * - 勾配: 歩道の車両は両方向に走るとみなし（量は半分ずつ）、向きごとに勾配で速さを変える（sim の gradeSpeedMs。上限は規則のとおり）。
 * - 角: 角へ向かう車両（量の半分）の停止距離（sim の stoppingDistanceM）が見通しより長い分の割合 max(0, 1 − 見通し/停止距離) を、
 *   （交差点の手前の速さの規定 cornerApproach があれば、規則どおりに歩道を走る車両は角へ向かう速さをその上限まで落とす。区間の途中 midRaw には入れない）
 *   交わる通りの歩行者の密度 × 車両の量 × 速さ に掛けて足す（重みは cornerWeight）。
 */
export function screenSide(spec: RuleSpec, link: RoadLink, sideIdx: number, d: LinkDemand | undefined, behavior: BehaviorAssumptions, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS, corners?: CornerIndex): SideScreening | null {
  const section = linkToSection(link, sideIdx, a, corners);
  if (!section) return null;
  const side = link.sides[sideIdx];
  const r = resolveRules(spec, section, behavior);
  const zones = section.zones.map((z) => z.zone);
  const pedPerHour = ((side.side === "left" ? d?.pedLeft : d?.pedRight) ?? 0) * a.pedScale;
  const flows: Partial<Record<Mobility, number>> = { pedestrian: pedPerHour };
  for (const [m, k] of Object.entries(a.microPerPed) as [Mobility, number][]) flows[m] = pedPerHour * k;
  // キックボードは歩道モードの割合で分ける
  const esc = flows.escooter ?? 0;
  flows.escooter = esc * (1 - behavior.escooterSidewalkModeShare);
  flows.escooter_sidewalk = esc * behavior.escooterSidewalkModeShare;
  flows.delivery_robot = robotFlowPerHour(d, link, a);
  // 監査 C-4: シミュレーションと同じく、禁止された主体（または通れる区画がない主体）の需要を仮定どおりに移す
  const blocked = (m: Mobility) => !r.mobilities[m].present || !zones.some((z) => r.mobilities[m].allowed[z]);
  for (const m of MOBILITIES) {
    const f = flows[m] ?? 0;
    if (!f || !blocked(m)) continue;
    flows[m] = 0;
    for (const [t, share] of Object.entries(behavior.demandShiftOnProhibition[m] ?? {}) as [Mobility, number][]) {
      if (!blocked(t)) flows[t] = (flows[t] ?? 0) + f * share;
    }
  }
  const w = section.zones[0].widthM;
  const q = pedPerHour / 60 / w; // 人/分/m
  const losPed = walkwayLos(Infinity, q);
  const sidewalkMicro = sidewalkFlows(r, zones, flows, behavior);
  // 歩行者の密度（人/m²）× 歩道の車両系の量（台/分）× 速度（上限と典型値の小さい方）の和
  const density = pedPerHour / 3600 / 1.3 / w;
  let midRaw = 0;
  const illegal = illegalSidewalkFlows(r, flows, behavior);
  const g = link.gradePct ?? 0;
  const split: { m: Mobility; fLegal: number; fIllegal: number; capLegal: number; capIllegal: number; capApproach: number; typical: number }[] = [];
  for (const [m, f] of Object.entries(sidewalkMicro) as [Mobility, number][]) {
    // 規則に反して歩道にいる人は、歩道の速度の上限に従わない（シミュレーションと同じ扱い）
    const fIllegal = Math.min(f, illegal[m] ?? 0), fLegal = f - fIllegal;
    const capLegal = Math.min(r.mobilities[m].zoneCapMs.sidewalk, r.mobilities[m].vehicleCapMs);
    const capIllegal = r.mobilities[m].vehicleCapMs;
    const typical = TYPICAL_SPEED[m] ?? 3;
    // 交差点の手前の速さの規定（cornerApproach）。規則どおりに歩道を走る人だけが、角の手前でこの上限まで落とす
    const capApproach = r.mobilities[m].approachCapMs.sidewalk;
    split.push({ m, fLegal, fIllegal, capLegal, capIllegal, capApproach, typical });
    // 両方向に半分ずつ。始点→終点の向きの勾配は g、逆向きは −g（勾配がなければ以前と同じ値）
    for (const dir of [1, -1]) {
      const v = gradeSpeedMs(m, typical, dir * g);
      midRaw += density * (fLegal / 120) * Math.min(v, capLegal) + density * (fIllegal / 120) * Math.min(v, capIllegal);
    }
  }
  // 両端の角
  let cornerRaw = 0;
  const cornerOut: SideCornerScreening[] = [];
  for (const c of corners?.get(cornerKey(link.id, side.side)) ?? []) {
    const ga = approachGrade(link, c.end);
    const crossDensity = c.crossPedPerHour / 3600 / 1.3 / Math.max(1, c.crossWidthM);
    const legal: SideCornerScreening["legal"] = {};
    const danger: Mobility[] = [];
    let raw = 0;
    for (const x of split) {
      const v0 = gradeSpeedMs(x.m, x.typical, ga);
      for (const [f, cap, isLegal] of [[x.fLegal, Math.min(x.capLegal, x.capApproach), true], [x.fIllegal, x.capIllegal, false]] as const) {
        if (!(f > 1e-9)) continue;
        const v = Math.min(v0, cap);
        const stop = stoppingDistanceM(x.m, v, ga, a.reactionS);
        const exceed = stop > 0 ? Math.max(0, 1 - c.sightM / stop) : 0;
        raw += crossDensity * (f / 120) * v * exceed;
        if (isLegal) {
          legal[x.m] = { speedKmh: +(v * 3.6).toFixed(1), stopM: +stop.toFixed(2) };
          if (stop > c.sightM) danger.push(x.m);
        }
      }
    }
    raw *= a.cornerWeight;
    cornerRaw += raw;
    cornerOut.push({ id: c.id, end: c.end, sightM: c.sightM, approachGradePct: +ga.toFixed(2), legal, danger, raw });
  }
  const riskRaw = midRaw + cornerRaw;
  const access: SideScreening["access"] = {};
  for (const m of MOBILITIES) if (r.mobilities[m].present) access[m] = { sidewalk: r.mobilities[m].allowed.sidewalk, roadway: r.mobilities[m].allowed.roadway };
  return { side: side.side, section, pedPerHour, losPed, sidewalkMicro, riskRaw, midRaw, cornerRaw, corners: cornerOut, access, reasons: r.ignoredRules };
}

/** 区間（両側）をまとめたスクリーニング。基準（現行法）との差も出す */
export function screenLink(spec: RuleSpec, baseline: RuleSpec | null, link: RoadLink, d: LinkDemand | undefined, behavior: BehaviorAssumptions, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS,
  /** 基準（現行法）での当てはめを先に計算してあれば渡す（同じ計算を何度もしない） */
  baseSides?: SideScreening[],
  /** 区間の端の角（交差点の見通し）。なければ角の効果を入れない */
  corners?: CornerIndex): { screening: LinkScreening; sides: SideScreening[] } | null {
  if (link.elevated) return null;
  const sides = link.sides.map((_, i) => screenSide(spec, link, i, d, behavior, a, corners)).filter((x): x is SideScreening => !!x);
  if (!sides.length) return null;
  const worst = sides.reduce((x, y) => (y.riskRaw > x.riskRaw ? y : x));
  const access: LinkScreening["access"] = {};
  for (const m of MOBILITIES) {
    const s = sides.map((x) => x.access[m]).filter(Boolean) as { sidewalk: boolean; roadway: boolean }[];
    if (!s.length) continue;
    access[m] = { sidewalk: s.some((x) => x.sidewalk), roadway: s.some((x) => x.roadway), reasons: [] };
  }
  const changed: string[] = [];
  if (baseline) {
    const base = baseSides ?? link.sides.map((_, i) => screenSide(baseline, link, i, d, behavior, a, corners)).filter((x): x is SideScreening => !!x);
    for (const m of MOBILITIES) {
      for (const z of ["sidewalk", "roadway"] as const) {
        const now = sides.some((x) => x.access[m]?.[z]);
        const was = base.some((x) => x.access[m]?.[z]);
        if (now !== was) changed.push(`${MOBILITY_LABELS[m]}: ${ZONE_LABELS[z]}を${now ? "通れるようになる" : "通れなくなる"}`);
      }
    }
    const baseRisk = Math.max(0, ...base.map((x) => x.riskRaw));
    if (Math.abs(worst.riskRaw - baseRisk) > 1e-9) changed.push(`歩道の危険の目安 ${toIndex(baseRisk).toFixed(2)} → ${toIndex(worst.riskRaw).toFixed(2)}`);
  }
  return {
    screening: {
      linkId: link.id,
      access,
      sidewalkPressure: Math.max(...sides.map((x) => x.pedPerHour / 60 / x.section.zones[0].widthM)),
      riskIndex: toIndex(worst.riskRaw),
      changedFromBaseline: changed,
    },
    sides,
  };
}

export const toIndex = (raw: number) => 1 - Math.exp(-raw / RISK_SCALE);

/** シミュレーションで確かめる代表区間を選ぶ（危険の目安の変化 × 延長 × 歩行者量が大きい順、同じ区間は 1 つ） */
export function pickRepresentatives(results: { link: RoadLink; now: SideScreening[]; base: SideScreening[] }[], n = 5) {
  const scored = results.map(({ link, now, base }) => {
    const r = Math.max(0, ...now.map((x) => x.riskRaw)), b = Math.max(0, ...base.map((x) => x.riskRaw));
    const ped = Math.max(0, ...now.map((x) => x.pedPerHour));
    return { link, score: Math.abs(toIndex(r) - toIndex(b)) * Math.sqrt(link.lengthM) * Math.log10(10 + ped), delta: toIndex(r) - toIndex(b) };
  });
  return scored.sort((x, y) => y.score - x.score).slice(0, n);
}
