// PLATEAU の道路区間に、建物から推計した歩行者量と、PLATEAU にない道路の属性（OSM 等）を結びつける。
import type { BuildingDemand, RoadLink, SignType } from "@pls/schema";
import { bearing, bearingDiff, distM, GridIndex, type LonLat, pointToPolyline, polylineLength } from "./geo.ts";

/**
 * 建物の徒歩の発生集中を、周りの歩道に配る（監査 C-2: 前面の 1 区間だけに割り当てると、区間の 7 割が 0 人になり、
 * 歩道のない区間に割り当てた分が消えていた）。
 * 仮定: 1 回の徒歩は駅などまで平均 PASSES_PER_TRIP 区間（片側の歩道）を通る。通る先は建物から近い歩道ほど多く、
 * 距離 d の歩道に exp(−d / SPREAD_DECAY_M) の重みで配る（SPREAD_RADIUS_M 以内、使える歩道のある側だけ）。
 * 経路探索ではない簡易な配分。実測で較正するまで、量は相対的な目安として扱う。
 */
export const PASSES_PER_TRIP = 4;
export const SPREAD_RADIUS_M = 300;
export const SPREAD_DECAY_M = 150;
/** 建物を道路に結びつける（nearestLinkId を付ける）最大距離 [m] */
export const MAX_FRONTAGE_DIST_M = 60;

export interface LinkDemand {
  linkId: string;
  /** 左右の歩道それぞれのピーク時の歩行者量 [人/時]（建物から推計、較正前） */
  pedLeft: number;
  pedRight: number;
  deliveriesPerDay: number;
  buildings: number;
}

export function assignBuildings(links: RoadLink[], buildings: BuildingDemand[]): { demand: Map<string, LinkDemand>; assigned: BuildingDemand[]; unassignedTrips: number } {
  const idx = new GridIndex<RoadLink>();
  for (const l of links) if (!l.elevated) idx.add(l, l.centerline);
  const demand = new Map<string, LinkDemand>(links.map((l) => [l.id, { linkId: l.id, pedLeft: 0, pedRight: 0, deliveriesPerDay: 0, buildings: 0 }]));
  const assigned: BuildingDemand[] = [];
  let unassignedTrips = 0;
  for (const b of buildings) {
    const p: LonLat = [b.lon, b.lat];
    const cands: { link: RoadLink; side: "left" | "right"; dist: number; w: number }[] = [];
    let nearest: { link: RoadLink; dist: number } | null = null;
    for (const l of idx.near(p, 2)) {
      const r = pointToPolyline(p, l.centerline);
      if (!nearest || r.dist < nearest.dist) nearest = { link: l, dist: r.dist };
      if (r.dist > SPREAD_RADIUS_M) continue;
      // 建物と同じ側の歩道を優先し（重み 1）、反対側の歩道にも一部（重み 0.3）配る
      for (const s of l.sides) {
        if (s.effectiveSidewalkWidthM <= 0.5) continue;
        const same = (s.side === "left") === (r.side === 1);
        cands.push({ link: l, side: s.side, dist: r.dist, w: Math.exp(-r.dist / SPREAD_DECAY_M) * (same ? 1 : 0.3) });
      }
    }
    const total = cands.reduce((a, c) => a + c.w, 0);
    const passes = b.pedTripsPeakPerHour * PASSES_PER_TRIP;
    if (total > 0) {
      for (const c of cands) {
        const d = demand.get(c.link.id)!;
        const q = passes * (c.w / total);
        if (c.side === "left") d.pedLeft += q; else d.pedRight += q;
      }
    } else unassignedTrips += b.pedTripsPeakPerHour;
    const near = nearest && nearest.dist <= MAX_FRONTAGE_DIST_M ? nearest.link : null;
    if (near) { const d = demand.get(near.id)!; d.deliveriesPerDay += b.deliveriesPerDay; d.buildings++; }
    assigned.push({ ...b, nearestLinkId: near?.id ?? null });
  }
  return { demand, assigned, unassignedTrips };
}

/** 外部の道路属性（OSM など）。web/data/city/road-attrs.json の形 */
export interface RoadAttr {
  id: string;
  source: string;
  geometry: LonLat[];
  name?: string | null;
  maxspeedKmh: number | null;
  oneway: boolean | null;
  bicycleOnSidewalk: "designated" | "yes" | "no" | null;
  bikeLane: "lane" | "track" | "sharrow" | null;
  highway?: string;
  sourceId?: string;
  license?: string;
}

/**
 * 道路区間に外部の属性を重ねる。向きが近く（20 度以内）、区間の中心線上の点の平均距離が 15m 以内の属性を採る。
 * 採った属性と出どころを RoadLink.source に記録する。
 */
export function attachAttrs(links: RoadLink[], attrs: RoadAttr[]): { links: RoadLink[]; matched: number } {
  const idx = new GridIndex<RoadAttr>();
  for (const a of attrs) if (a.geometry.length >= 2) idx.add(a, a.geometry);
  let matched = 0;
  const out = links.map((l) => {
    const samples = sample(l.centerline, 5);
    const lb = bearing(l.centerline);
    let best: { a: RoadAttr; d: number } | null = null;
    for (const a of idx.near(samples[Math.floor(samples.length / 2)], 1)) {
      // 地上の道路に高速道路（首都高）の属性を付けない。高架の区間には一般道の属性を付けない（監査 C-3）
      const isMotorway = /^motorway/.test(a.highway ?? "");
      if (isMotorway !== l.elevated) continue;
      if (bearingDiff(lb, bearing(a.geometry)) > 20) continue;
      const d = samples.reduce((s, p) => s + pointToPolyline(p, a.geometry).dist, 0) / samples.length;
      if (d <= 15 && (!best || d < best.d)) best = { a, d };
    }
    if (!best) return l;
    matched++;
    const a = best.a;
    const signs = new Set<SignType>(l.signs);
    if (a.bicycleOnSidewalk === "designated" || a.bicycleOnSidewalk === "yes") signs.add("bicycle_sidewalk_ok");
    if (a.bikeLane === "lane") signs.add("bike_lane_designated");
    const src = { ...l.source };
    const tag = `${a.source}${a.sourceId ? ` ${a.sourceId}` : ""}（平均距離 ${best.d.toFixed(1)}m で照合）`;
    if (a.maxspeedKmh != null) src.speedLimitKmh = tag;
    if (a.oneway != null && !l.hasMedian) src.oneWay = tag;
    if (a.bicycleOnSidewalk != null || a.bikeLane != null) src.signs = tag;
    return {
      ...l,
      name: l.name ?? a.name ?? undefined,
      speedLimitKmh: a.maxspeedKmh ?? l.speedLimitKmh,
      // 中央分離帯のある道路では、OSM の oneway は上下線を別々の線で描いたためのもの（一方通行の規制ではない）
      oneWay: l.hasMedian ? l.oneWay : (a.oneway ?? l.oneWay),
      signs: [...signs],
      source: src,
    };
  });
  return { links: out, matched };
}

function sample(line: LonLat[], n: number): LonLat[] {
  const L = polylineLength(line);
  const out: LonLat[] = [];
  for (let k = 0; k < n; k++) {
    const target = (L * (k + 0.5)) / n;
    let acc = 0;
    for (let i = 1; i < line.length; i++) {
      const seg = distM(line[i - 1], line[i]);
      if (acc + seg >= target || i === line.length - 1) {
        const t = seg === 0 ? 0 : Math.min(1, (target - acc) / seg);
        out.push([line[i - 1][0] + t * (line[i][0] - line[i - 1][0]), line[i - 1][1] + t * (line[i][1] - line[i - 1][1])]);
        break;
      }
      acc += seg;
    }
  }
  return out;
}

/** 較正の地点（web/data/calibration/targets.json の形の一部） */
export interface CalibrationTarget { id: string; lon: number; lat: number; mobility: string; quantity: number; unit: string; reliability: string; place?: string; }

/**
 * 実測の歩行者量（人/時）がある地点で、推計（較正前）との比の中央値を全体の係数にする。
 * 地点ごとの比も返す（ばらつきをレポートに出す）。
 */
export function calibratePedestrianScale(links: RoadLink[], demand: Map<string, LinkDemand>, targets: CalibrationTarget[]) {
  // 地上の歩道の実測（人/時）だけを使う。地下通路・滞留者数・二次的な値は使わない
  const peds = targets.filter((t) => t.mobility === "pedestrian" && /人\/(時|h)/.test(t.unit) && t.reliability === "measured" && !/地下|滞留/.test(`${t.place ?? ""}${t.unit}`));
  const rows: { id: string; measured: number; estimated: number; ratio: number; linkId: string }[] = [];
  for (const t of peds) {
    let best: { l: RoadLink; d: number; side: 1 | -1 } | null = null;
    for (const l of links) {
      if (l.elevated) continue;
      const r = pointToPolyline([t.lon, t.lat], l.centerline);
      if (r.dist < 40 && (!best || r.dist < best.d)) best = { l, d: r.dist, side: r.side };
    }
    if (!best) continue;
    const d = demand.get(best.l.id)!;
    const est = d.pedLeft + d.pedRight; // 地点の計数は両側の歩道の合計とみなす（調査の方法による。notes に）
    if (est > 0) rows.push({ id: t.id, measured: t.quantity, estimated: est, ratio: t.quantity / est, linkId: best.l.id });
  }
  const ratios = rows.map((r) => r.ratio).sort((a, b) => a - b);
  const scale = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
  return { scale, points: rows, calibrated: ratios.length > 0 };
}

/** 地区全体の駅の乗降者数（targets.json の kind = "area_station_ridership"） */
export interface AreaRidershipTarget {
  id: string; kind: "area_station_ridership"; area: string; quantity: number; unit: string;
  /** 地区を発着する人のうち鉄道を使う割合（中心値）と幅 */
  railShare: number; railShareRange?: [number, number];
}

/**
 * 地区全体での較正（2026-11-15）。地上の歩道の地点の実測が手に入らないときに使う。
 * 駅の乗降者数 ÷ 鉄道分担率 = 地区の発生集中量（全手段・人TE/日）の目安とし、建物から推計した地区の発生集中量との比を係数にする。
 * 歩道ごとのピーク時の量は発生集中量に比例する（建物の推計の式）ので、この比をそのまま歩行者の量に掛ける。
 * range は鉄道分担率の幅から出した係数の幅（分担率が低いほど、逆算した発生集中量が大きく、係数も大きい）。
 */
export function calibrateFromAreaRidership(t: AreaRidershipTarget, estimatedTripsPerDay: number) {
  const observed = t.quantity / t.railShare;
  const scale = observed / estimatedTripsPerDay;
  const [lo, hi] = t.railShareRange ?? [t.railShare, t.railShare];
  const range: [number, number] = [t.quantity / hi / estimatedTripsPerDay, t.quantity / lo / estimatedTripsPerDay];
  return { id: t.id, area: t.area, ridership: t.quantity, railShare: t.railShare, observedTripsPerDay: Math.round(observed), estimatedTripsPerDay: Math.round(estimatedTripsPerDay), scale, range };
}
