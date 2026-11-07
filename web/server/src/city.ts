// 都市スケール: PLATEAU の千代田区の全道路に条文（RuleSpec）を当てる。
// データ: data/city/roads.json（PLATEAU 道路モデルから）、buildings-demand.json（PLATEAU 建物から推計）、
//         road-attrs.json（OSM 等の規制速度・一方通行・標識）、data/calibration/targets.json（実測の交通量）
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assignBuildings, attachAttrs, calibratePedestrianScale, DEFAULT_SCREEN_ASSUMPTIONS, linkToSection, pickRepresentatives, screenLink, screenSides, toIndex,
  type CalibrationTarget, type LinkDemand, type RoadAttr, type ScreenAssumptions, type SideScreening,
} from "@pls/city";
import { RoadLink, BuildingDemand, type BehaviorAssumptions, type RoadSection, type RuleSpec } from "@pls/schema";
import { z } from "zod";

export interface CityModel {
  ready: boolean;
  links: RoadLink[];
  demand: Map<string, LinkDemand>;
  assumptions: ScreenAssumptions;
  summary: Record<string, unknown>;
}

const readJson = (p: string) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);

export function loadCity(dataDir: string): CityModel {
  baseCache.clear();
  const rawRoads = readJson(join(dataDir, "city", "roads.json"));
  if (!rawRoads) return { ready: false, links: [], demand: new Map(), assumptions: DEFAULT_SCREEN_ASSUMPTIONS, summary: { ready: false, reason: "data/city/roads.json がまだない" } };
  let links = z.array(RoadLink).parse(rawRoads);
  const attrs: RoadAttr[] = readJson(join(dataDir, "city", "road-attrs.json")) ?? [];
  const att = attachAttrs(links, attrs);
  links = att.links;
  const buildings = z.array(BuildingDemand).parse(readJson(join(dataDir, "city", "buildings-demand.json")) ?? []);
  const { demand, assigned, unassignedTrips } = assignBuildings(links, buildings);
  const rawTargets = readJson(join(dataDir, "calibration", "targets.json"));
  const targets: CalibrationTarget[] = Array.isArray(rawTargets) ? rawTargets : rawTargets?.targets ?? [];
  const cal = calibratePedestrianScale(links, demand, targets);
  const assumptions: ScreenAssumptions = { ...DEFAULT_SCREEN_ASSUMPTIONS, pedScale: cal.calibrated ? cal.scale : 1 };
  return {
    ready: true, links, demand, assumptions,
    summary: {
      ready: true,
      links: links.length,
      elevated: links.filter((l) => l.elevated).length,
      totalLengthKm: +(links.reduce((s, l) => s + l.lengthM, 0) / 1000).toFixed(1),
      attrsMatched: att.matched, attrsAvailable: attrs.length,
      buildings: buildings.length, buildingsAssigned: assigned.filter((b) => b.nearestLinkId).length,
      pedTripsUnassignedPerHour: Math.round(unassignedTrips),
      pedTripsTotalPerHour: Math.round(buildings.reduce((a, b) => a + b.pedTripsPeakPerHour, 0)),
      calibration: { calibrated: cal.calibrated, pedScale: assumptions.pedScale, points: cal.points },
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
      roadwayWidthM: l.roadwayWidthM, sides: l.sides.map((s) => ({ side: s.side, w: s.sidewalkWidthM, eff: s.effectiveSidewalkWidthM, ped: d ? Math.round((s.side === "left" ? d.pedLeft : d.pedRight) * c.assumptions.pedScale) : 0 })),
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
}

/** 基準（現行法）での当てはめは行動の仮定が同じなら毎回同じなので、覚えておく */
const baseCache = new Map<string, Map<string, { sides: SideScreening[]; risk: number }>>();
function baseScreening(c: CityModel, baseline: RuleSpec, behavior: BehaviorAssumptions) {
  // 基準の規則（人の基準線か、LLM が読んだ改正前の条文か）と行動の仮定の組ごとに覚える
  const key = createHash("sha256").update(JSON.stringify([baseline, behavior])).digest("hex").slice(0, 24);
  let m = baseCache.get(key);
  if (!m) {
    m = new Map();
    for (const link of c.links) {
      if (link.elevated) continue;
      const sides = screenSides(baseline, link, c.demand.get(link.id), behavior, c.assumptions);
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
    const r = screenLink(spec, baseline, link, d, behavior, c.assumptions, bs?.sides);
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
    });
    forPick.push({ link, now: r.sides, base: b?.sides ?? r.sides });
  }
  const reps = pickRepresentatives(forPick, 5).map((x) => ({ linkId: x.link.id, name: x.link.name ?? null, delta: x.delta }));
  const changedLinks = out.filter((x) => x.accessChanged);
  return {
    links: out,
    representatives: reps,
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
  return i < 0 ? null : linkToSection(link, i, c.assumptions);
}

export { toIndex };
