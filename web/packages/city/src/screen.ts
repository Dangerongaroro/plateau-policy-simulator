// 条文（RuleSpec）を区内のすべての道路区間に当てる「スクリーニング」。
// 区間ごとに、どの主体がどこを通れるか（理由つき）と、歩道の混雑・危険の目安を出す。
// これはシミュレーションではなく、影響の大きい区間を見つけるための簡易な指標。代表区間は別途シミュレーションで確かめる。
import {
  MOBILITIES, MOBILITY_LABELS, ZONE_LABELS,
  type BehaviorAssumptions, type LinkScreening, type Mobility, type RoadLink, type RoadSection, type RuleSpec, type Zone,
} from "@pls/schema";
import { resolveRules, walkwayLos, type ResolvedRules } from "@pls/sim";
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
}

export const DEFAULT_SCREEN_ASSUMPTIONS: ScreenAssumptions = {
  microPerPed: { bicycle: 300 / 2800, escooter: 150 / 2800 },
  robotShareOfDeliveries: 0.05,
  deliveryPeakHourShare: 0.12,
  fallbackSpeedLimitKmh: 40,
  pedScale: 1,
};

const MICRO: Mobility[] = ["bicycle", "escooter", "escooter_sidewalk", "delivery_robot"];
/** 歩道上の主体の典型的な速度 [m/s]（危険の目安の重みづけ。上限速度があればそちらを使う） */
const TYPICAL_SPEED: Partial<Record<Mobility, number>> = { bicycle: 3.5, escooter: 4.5, escooter_sidewalk: 1.7, delivery_robot: 1.5 };

/** 配送ロボットの流量 [台/時]（沿道の配送件数 × ロボットの割合 × ピーク率 ÷ 歩道の数）。シミュレーションでも同じ式を使う */
export function robotFlowPerHour(d: LinkDemand | undefined, link: RoadLink, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS): number {
  return (d?.deliveriesPerDay ?? 0) * a.robotShareOfDeliveries * a.deliveryPeakHourShare / Math.max(1, link.sides.length);
}

/** 道路区間の片側を、シミュレーションの横断面にする */
export function linkToSection(link: RoadLink, sideIdx: number, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS): RoadSection | null {
  const side = link.sides[sideIdx];
  if (!side || side.effectiveSidewalkWidthM <= 0.5) return null;
  const roadway = link.oneWay ? link.roadwayWidthM : link.roadwayWidthM / 2;
  const centerline = side.side === "left" ? link.centerline : [...link.centerline].reverse();
  return {
    id: `${link.id}:${side.side}`,
    name: `${link.name ?? link.id}（${side.side === "left" ? "左" : "右"}側）`,
    lengthM: Math.max(20, Math.min(link.lengthM, 300)),
    zones: [{ zone: "sidewalk", widthM: side.effectiveSidewalkWidthM }, { zone: "roadway", widthM: Math.max(3, roadway) }],
    lanes: Math.max(1, Math.round((link.oneWay ? link.lanesEstimated : link.lanesEstimated / 2))),
    signs: link.signs,
    speedLimitKmh: link.speedLimitKmh ?? a.fallbackSpeedLimitKmh,
    centerline,
    source: `PLATEAU 道路区間 ${link.id}（歩道の幅 ${side.effectiveSidewalkWidthM.toFixed(2)}m。道路モデルでは植樹帯が分かれていないため植樹帯を含む。植生モデルで植栽が分かる一部の区間だけ差し引いた）` +
      (link.speedLimitKmh == null ? `。規制速度は不明のため ${a.fallbackSpeedLimitKmh}km/h（仮）` : "") +
      (link.oneWay == null ? "。一方通行かは不明のため対面通行とみなした" : ""),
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

export interface SideScreening {
  side: "left" | "right";
  section: RoadSection;
  pedPerHour: number;
  losPed: number;
  sidewalkMicro: Partial<Record<Mobility, number>>;
  riskRaw: number;
  access: Partial<Record<Mobility, { sidewalk: boolean; roadway: boolean }>>;
  reasons: string[];
}

/** 危険の目安の正規化の基準。値の大小の比較だけに使う（0〜1 に写す） */
export const RISK_SCALE = 2.0;

/** 区間の両側を基準の規則で当てはめる（基準の結果を使い回すため） */
export function screenSides(spec: RuleSpec, link: RoadLink, d: LinkDemand | undefined, behavior: BehaviorAssumptions, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS): SideScreening[] {
  return link.sides.map((_, i) => screenSide(spec, link, i, d, behavior, a)).filter((x): x is SideScreening => !!x);
}

export function screenSide(spec: RuleSpec, link: RoadLink, sideIdx: number, d: LinkDemand | undefined, behavior: BehaviorAssumptions, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS): SideScreening | null {
  const section = linkToSection(link, sideIdx, a);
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
  let riskRaw = 0;
  const illegal = illegalSidewalkFlows(r, flows, behavior);
  for (const [m, f] of Object.entries(sidewalkMicro) as [Mobility, number][]) {
    // 規則に反して歩道にいる人は、歩道の速度の上限に従わない（シミュレーションと同じ扱い）
    const fIllegal = Math.min(f, illegal[m] ?? 0), fLegal = f - fIllegal;
    const capLegal = Math.min(r.mobilities[m].zoneCapMs.sidewalk, r.mobilities[m].vehicleCapMs);
    const typical = TYPICAL_SPEED[m] ?? 3;
    riskRaw += density * (fLegal / 60) * Math.min(typical, capLegal) + density * (fIllegal / 60) * Math.min(typical, r.mobilities[m].vehicleCapMs);
  }
  const access: SideScreening["access"] = {};
  for (const m of MOBILITIES) if (r.mobilities[m].present) access[m] = { sidewalk: r.mobilities[m].allowed.sidewalk, roadway: r.mobilities[m].allowed.roadway };
  return { side: side.side, section, pedPerHour, losPed, sidewalkMicro, riskRaw, access, reasons: r.ignoredRules };
}

/** 区間（両側）をまとめたスクリーニング。基準（現行法）との差も出す */
export function screenLink(spec: RuleSpec, baseline: RuleSpec | null, link: RoadLink, d: LinkDemand | undefined, behavior: BehaviorAssumptions, a: ScreenAssumptions = DEFAULT_SCREEN_ASSUMPTIONS,
  /** 基準（現行法）での当てはめを先に計算してあれば渡す（同じ計算を何度もしない） */
  baseSides?: SideScreening[]): { screening: LinkScreening; sides: SideScreening[] } | null {
  if (link.elevated) return null;
  const sides = link.sides.map((_, i) => screenSide(spec, link, i, d, behavior, a)).filter((x): x is SideScreening => !!x);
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
    const base = baseSides ?? link.sides.map((_, i) => screenSide(baseline, link, i, d, behavior, a)).filter((x): x is SideScreening => !!x);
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
