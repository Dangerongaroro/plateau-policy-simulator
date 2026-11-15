// 都市スケール: PLATEAU の千代田区の全道路に条文（RuleSpec）を当てる。
// データ: data/city/roads.json（PLATEAU 道路モデルから）、buildings-demand.json（PLATEAU 建物から推計）、
//         road-attrs.json（OSM 等の規制速度・一方通行・標識）、data/calibration/targets.json（実測の交通量）、
//         intersections.json（PLATEAU の車道交差部と建物 LOD2 の壁から計算した、交差点の角の見通し。なければ角の効果を入れない）
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assignBuildings, attachAttrs, buildCornerIndex, calibrateFromAreaRidership, calibratePedestrianScale, cornerDanger, DEFAULT_SCREEN_ASSUMPTIONS, linkToSection, pickRepresentatives, screenLink, screenSides, SLOPE_PCT, toIndex,
  type AreaRidershipTarget, type CalibrationTarget, type CornerIndex, type CornerInfo, type LinkDemand, type RoadAttr, type ScreenAssumptions, type SideScreening,
} from "@pls/city";
import { RoadLink, BuildingDemand, Intersection, type BehaviorAssumptions, type Mobility, type RoadSection, type RuleSpec } from "@pls/schema";
import { z } from "zod";

export interface CityModel {
  ready: boolean;
  links: RoadLink[];
  demand: Map<string, LinkDemand>;
  assumptions: ScreenAssumptions;
  summary: Record<string, unknown>;
  /** 区間の側ごとの端の角（intersections.json がなければ空） */
  corners: CornerIndex;
  cornerInfo: Map<string, CornerInfo>;
}

const readJson = (p: string) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);

/** 感度分析のための上書き（画面の実行では使わない） */
export interface CityOptions {
  /** 歩行者の量に掛ける倍率（較正した係数にさらに掛ける） */
  pedScaleMult?: number;
  /** 停止距離の反応時間 [秒]。すべての車両系でこの値にする */
  reactionS?: number;
}

export function loadCity(dataDir: string, opts: CityOptions = {}): CityModel {
  baseCache.clear();
  const rawRoads = readJson(join(dataDir, "city", "roads.json"));
  if (!rawRoads) return { ready: false, links: [], demand: new Map(), assumptions: DEFAULT_SCREEN_ASSUMPTIONS, summary: { ready: false, reason: "data/city/roads.json がまだない" }, corners: new Map(), cornerInfo: new Map() };
  let links = z.array(RoadLink).parse(rawRoads);
  // OSM（road-attrs.json）と、JARTIC の交通規制情報（road-attrs-jartic.json。tools/city/attrs/build_jartic_attrs.py）
  const attrs: RoadAttr[] = [...(readJson(join(dataDir, "city", "road-attrs.json")) ?? []), ...(readJson(join(dataDir, "city", "road-attrs-jartic.json")) ?? [])];
  const att = attachAttrs(links, attrs);
  links = att.links;
  const buildings = z.array(BuildingDemand).parse(readJson(join(dataDir, "city", "buildings-demand.json")) ?? []);
  const { demand, assigned, unassignedTrips } = assignBuildings(links, buildings);
  const rawTargets = readJson(join(dataDir, "calibration", "targets.json"));
  const targets: CalibrationTarget[] = Array.isArray(rawTargets) ? rawTargets : rawTargets?.targets ?? [];
  const cal = calibratePedestrianScale(links, demand, targets);
  // 地上の歩道の地点の実測がなければ、地区全体の駅の乗降者数で合わせる（buildings-demand.stats.json の地区の発生集中量と比べる）
  const stats = readJson(join(dataDir, "city", "buildings-demand.stats.json"));
  const areaT = (targets as unknown as AreaRidershipTarget[]).find((t) => t.kind === "area_station_ridership" && stats?.areas?.[t.area]?.tripsPerDay > 0);
  const area = !cal.calibrated && areaT ? calibrateFromAreaRidership(areaT, stats.areas[areaT.area].tripsPerDay) : null;
  const baseScale = cal.calibrated ? cal.scale : area ? area.scale : 1;
  const assumptions: ScreenAssumptions = {
    ...DEFAULT_SCREEN_ASSUMPTIONS, pedScale: baseScale * (opts.pedScaleMult ?? 1),
    ...(opts.reactionS != null ? { reactionS: opts.reactionS } : {}),
  };
  const rawX = readJson(join(dataDir, "city", "intersections.json"));
  const ix = rawX ? buildCornerIndex(z.array(Intersection).parse(rawX), links, demand, assumptions.pedScale) : { index: new Map() as CornerIndex, corners: new Map<string, CornerInfo>() };
  return {
    ready: true, links, demand, assumptions, corners: ix.index, cornerInfo: ix.corners,
    summary: {
      ready: true,
      links: links.length,
      elevated: links.filter((l) => l.elevated).length,
      totalLengthKm: +(links.reduce((s, l) => s + l.lengthM, 0) / 1000).toFixed(1),
      attrsMatched: att.matched, attrsAvailable: attrs.length, attrsMatchedBySource: att.matchedBySource,
      lod1EstimatedLinks: links.filter((l) => l.sides.some((s) => s.widthSource === "lod1_estimated")).length,
      buildings: buildings.length, buildingsAssigned: assigned.filter((b) => b.nearestLinkId).length,
      pedTripsUnassignedPerHour: Math.round(unassignedTrips),
      pedTripsTotalPerHour: Math.round(buildings.reduce((a, b) => a + b.pedTripsPeakPerHour, 0)),
      calibration: { calibrated: cal.calibrated || !!area, method: cal.calibrated ? "points" : area ? "area_station_ridership" : "none", pedScale: assumptions.pedScale, points: cal.points, area },
      corners: ix.corners.size, linksWithGrade: links.filter((l) => l.gradePct != null).length,
      assumptions,
    },
  };
}

/** 地図用の軽い道路データ */
export function cityLinksForMap(c: CityModel) {
  return c.links.map((l) => {
    const d = c.demand.get(l.id);
    return {
      id: l.id, name: l.name ?? null, centerline: l.centerline, lengthM: l.lengthM, elevated: l.elevated,
      roadwayWidthM: l.roadwayWidthM, sides: l.sides.map((s) => ({ side: s.side, w: s.sidewalkWidthM, eff: s.effectiveSidewalkWidthM, src: s.widthSource ?? "lod2", ped: d ? Math.round((s.side === "left" ? d.pedLeft : d.pedRight) * c.assumptions.pedScale) : 0 })),
      ...(l.gradePct != null ? { g: l.gradePct, gMax: l.gradeMaxPct ?? null } : {}),
      speedLimitKmh: l.speedLimitKmh, oneWay: l.oneWay, signs: l.signs,
      pedPerHour: d ? Math.round((d.pedLeft + d.pedRight) * c.assumptions.pedScale) : 0,
    };
  });
}

export interface CityScreenResult {
  linkId: string;
  riskIndex: number;
  baseRiskIndex: number;
  changed: string[];
  bicycleSidewalk: boolean;
  escooterSidewalk: boolean;
  robotSidewalk: boolean;
  pedPerHour: number;
  minEffectiveSidewalkM: number;
  /** 通行のルールが変わるか（簡易危険度だけの変化は含めない） */
  accessChanged: boolean;
  /** 簡易危険度がいちばん高い側の歩道の幅 [m] */
  riskSideWidthM: number;
  /** 両端の角のうち、出会い頭の危険な角の数（改正後・基準） */
  dangerCorners: number;
  baseDangerCorners: number;
}

/** 基準（現行法）での当てはめは行動の仮定が同じなら毎回同じなので、覚えておく */
const baseCache = new Map<string, Map<string, { sides: SideScreening[]; risk: number }>>();
function baseScreening(c: CityModel, baseline: RuleSpec, behavior: BehaviorAssumptions) {
  // 基準の規則（条文から作った基準線か、LLM が読んだ改正前の条文か）と行動の仮定の組ごとに覚える
  const key = createHash("sha256").update(JSON.stringify([baseline, behavior])).digest("hex").slice(0, 24);
  let m = baseCache.get(key);
  if (!m) {
    m = new Map();
    for (const link of c.links) {
      if (link.elevated) continue;
      const sides = screenSides(baseline, link, c.demand.get(link.id), behavior, c.assumptions, c.corners);
      if (sides.length) m.set(link.id, { sides, risk: toIndex(Math.max(0, ...sides.map((x) => x.riskRaw))) });
    }
    if (baseCache.size > 20) baseCache.clear();
    baseCache.set(key, m);
  }
  return m;
}

export function screenCity(c: CityModel, spec: RuleSpec, baseline: RuleSpec | null, behavior: BehaviorAssumptions) {
  const out: CityScreenResult[] = [];
  const forPick: { link: RoadLink; now: SideScreening[]; base: SideScreening[] }[] = [];
  const baseMap = baseline ? baseScreening(c, baseline, behavior) : null;
  for (const link of c.links) {
    const d = c.demand.get(link.id);
    const bs = baseMap?.get(link.id);
    const r = screenLink(spec, baseline, link, d, behavior, c.assumptions, bs?.sides, c.corners);
    if (!r) continue;
    const b = bs ? { screening: { riskIndex: bs.risk }, sides: bs.sides } : null;
    out.push({
      linkId: link.id,
      riskIndex: r.screening.riskIndex,
      baseRiskIndex: b?.screening.riskIndex ?? r.screening.riskIndex,
      changed: r.screening.changedFromBaseline,
      bicycleSidewalk: !!r.screening.access.bicycle?.sidewalk,
      escooterSidewalk: !!r.screening.access.escooter_sidewalk?.sidewalk,
      robotSidewalk: !!r.screening.access.delivery_robot?.sidewalk,
      pedPerHour: Math.round(Math.max(...r.sides.map((s) => s.pedPerHour))),
      minEffectiveSidewalkM: Math.min(...r.sides.map((s) => s.section.zones[0].widthM)),
      accessChanged: r.screening.changedFromBaseline.some((x) => !x.startsWith("歩道の危険の目安")),
      riskSideWidthM: r.sides.reduce((a, b) => (b.riskRaw > a.riskRaw ? b : a)).section.zones[0].widthM,
      dangerCorners: 0, baseDangerCorners: 0,
    });
    forPick.push({ link, now: r.sides, base: b?.sides ?? r.sides });
  }
  const reps = pickRepresentatives(forPick, 5).map((x) => ({ linkId: x.link.id, name: x.link.name ?? null, delta: x.delta }));
  const changedLinks = out.filter((x) => x.accessChanged);
  // 出会い頭の危険な角（規則どおりに歩道を走っても、見通しの中で止まれない角）
  const dAfter = cornerDanger(forPick.map((x) => x.now)), dBefore = cornerDanger(forPick.map((x) => x.base));
  const cornersOfLink = new Map<string, Set<string>>();
  for (const info of c.cornerInfo.values()) for (const s of info.sides) {
    let set = cornersOfLink.get(s.linkId);
    if (!set) cornersOfLink.set(s.linkId, (set = new Set()));
    set.add(info.id);
  }
  for (const row of out) {
    const ids = [...(cornersOfLink.get(row.linkId) ?? [])];
    row.dangerCorners = ids.filter((id) => dAfter.has(id)).length;
    row.baseDangerCorners = ids.filter((id) => dBefore.has(id)).length;
  }
  const byMob = {} as Partial<Record<Mobility, { before: number; after: number }>>;
  for (const [map, k] of [[dBefore, "before"], [dAfter, "after"]] as const) for (const set of map.values()) for (const m of set) {
    (byMob[m] ??= { before: 0, after: 0 })[k]++;
  }
  const changedCorners: { id: string; p: [number, number]; s: "new" | "resolved"; d: number; by: Mobility[] }[] = [];
  for (const id of new Set([...dAfter.keys(), ...dBefore.keys()])) {
    const a = dAfter.has(id), b = dBefore.has(id);
    if (a === b) continue;
    const info = c.cornerInfo.get(id);
    if (!info) continue;
    changedCorners.push({ id, p: info.conflictPoint, s: a ? "new" : "resolved", d: info.sightM, by: [...(a ? dAfter : dBefore).get(id)!] });
  }
  changedCorners.sort((x, y) => x.id.localeCompare(y.id));
  const assessed = [...c.cornerInfo.values()].filter((i) => i.sides.some((s) => s.widthM > 0.5)).length;
  // 坂の区間（勾配の大きさが SLOPE_PCT 以上）
  const slopeIds = new Set(c.links.filter((l) => !l.elevated && Math.abs(l.gradePct ?? 0) >= SLOPE_PCT).map((l) => l.id));
  const slopeRows = out.filter((x) => slopeIds.has(x.linkId));
  return {
    links: out,
    representatives: reps,
    corners: {
      assessed,
      dangerBefore: dBefore.size, dangerAfter: dAfter.size,
      newlyDanger: changedCorners.filter((x) => x.s === "new").length,
      resolved: changedCorners.filter((x) => x.s === "resolved").length,
      byMobility: byMob,
      changed: changedCorners,
    },
    slope: {
      thresholdPct: SLOPE_PCT,
      links: slopeRows.length,
      riskUp: slopeRows.filter((x) => x.riskIndex - x.baseRiskIndex > 0.02).length,
      riskDown: slopeRows.filter((x) => x.baseRiskIndex - x.riskIndex > 0.02).length,
      // 坂の区間の端にある角（同じ角を 2 回数えない）
      dangerCornersBefore: new Set(slopeRows.flatMap((x) => [...(cornersOfLink.get(x.linkId) ?? [])].filter((id) => dBefore.has(id)))).size,
      dangerCornersAfter: new Set(slopeRows.flatMap((x) => [...(cornersOfLink.get(x.linkId) ?? [])].filter((id) => dAfter.has(id)))).size,
    },
    summary: {
      screened: out.length,
      changedLinks: changedLinks.length,
      changedLengthKm: +(changedLinks.reduce((s, x) => s + (c.links.find((l) => l.id === x.linkId)?.lengthM ?? 0), 0) / 1000).toFixed(2),
      riskUp: out.filter((x) => x.riskIndex - x.baseRiskIndex > 0.02).length,
      riskDown: out.filter((x) => x.baseRiskIndex - x.riskIndex > 0.02).length,
      note: "危険の目安はスクリーニング用の相対指標（シミュレーションではない）。代表区間はシミュレーションで確かめる",
    },
  };
}

export function citySection(c: CityModel, linkId: string, side: "left" | "right"): RoadSection | null {
  const link = c.links.find((l) => l.id === linkId);
  if (!link) return null;
  const i = link.sides.findIndex((s) => s.side === side);
  return i < 0 ? null : linkToSection(link, i, c.assumptions, c.corners);
}

export { toIndex };
