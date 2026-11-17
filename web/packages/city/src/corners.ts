// 交差点の角（data/city/intersections.json。PLATEAU の道路 LOD2 の車道交差部と、建物 LOD2 の壁を目の高さで切った線から計算した見通し）を、
// 区間の側ごとの「端の角」に直す。スクリーニング（screen.ts）と通りのシミュレーション（横断面の endCorner）で使う。
import type { Intersection, Mobility, RoadLink, SightBlocker } from "@pls/schema";
import { cornerKey, type CornerIndex, type SideCorner, type SideScreening } from "./screen.ts";
import type { LinkDemand } from "./join.ts";

/** 角 1 か所の形（地図と 3D の見通しの線を描くため） */
export interface CornerInfo {
  id: string;
  intersectionId: string;
  /** 2 本の通り道の交点 [経度, 緯度] */
  conflictPoint: [number, number];
  sightM: number;
  /** 40m まで見通せた */
  capped: boolean;
  /** 見通しをさえぎった物の種類（40m まで見通せた角・前の版のデータでは null） */
  blockedBy: SightBlocker | null;
  /** 見通しの線が最初にさえぎられた所 [経度, 緯度]（なければ null） */
  blockPoint: [number, number] | null;
  /** 建物だけで計算したときの見通し（前の版のデータでは sightM と同じ） */
  buildingOnlyM: number;
  /** さえぎった都市設備・植生の gml:id と区分の名前（建物のとき・前の版では null） */
  blockerId: string | null;
  blockerLabel: string | null;
  /** 角に面する 2 本の区間の側。bearingDeg は交差点から区間へ向かう向き（北から時計回り）。通り道はこの向きに伸びる */
  sides: [CornerSideInfo, CornerSideInfo];
}
export interface CornerSideInfo {
  linkId: string;
  side: "left" | "right";
  end: "start" | "end";
  bearingDeg: number;
  widthM: number;
  path: "sidewalk" | "roadway_edge";
}

/**
 * intersections.json から、見通しのある角を区間の側ごとに引けるようにする。
 * 交わる通りの歩行者の量は、角に面した側の歩道の歩行者（建物から推計、pedScale を掛けた値）。
 */
export function buildCornerIndex(intersections: Intersection[], links: RoadLink[], demand: Map<string, LinkDemand>, pedScale = 1): { index: CornerIndex; corners: Map<string, CornerInfo> } {
  const index: CornerIndex = new Map();
  const corners = new Map<string, CornerInfo>();
  const linkIds = new Set(links.filter((l) => !l.elevated).map((l) => l.id));
  const ped = (linkId: string, side: "left" | "right") => {
    const d = demand.get(linkId);
    return ((side === "left" ? d?.pedLeft : d?.pedRight) ?? 0) * pedScale;
  };
  for (const x of intersections) {
    const app = new Map(x.approaches.map((a) => [a.linkId, a]));
    x.corners.forEach((c, i) => {
      if (!c.sight) return;
      const [s0, s1] = c.sides;
      const a0 = app.get(s0.linkId), a1 = app.get(s1.linkId);
      if (!a0 || !a1 || !linkIds.has(s0.linkId) || !linkIds.has(s1.linkId)) return;
      const id = `${x.id}#${i}`;
      const info: CornerInfo = {
        id, intersectionId: x.id, conflictPoint: c.sight.conflictPoint, sightM: c.sight.distanceM, capped: c.sight.capped,
        // 前の版（建物だけ）のデータには種類がないので、さえぎったのは建物とする
        blockedBy: c.sight.blockedBy !== undefined ? c.sight.blockedBy : c.sight.capped ? null : "building",
        blockPoint: c.sight.blockPoint ?? null, buildingOnlyM: c.sight.buildingOnlyM ?? c.sight.distanceM,
        blockerId: c.sight.blockerId ?? null, blockerLabel: c.sight.blockerLabel ?? null,
        sides: [
          { linkId: s0.linkId, side: s0.side, end: a0.end, bearingDeg: a0.bearingDeg, widthM: s0.effectiveSidewalkWidthM, path: c.sight.paths[0] },
          { linkId: s1.linkId, side: s1.side, end: a1.end, bearingDeg: a1.bearingDeg, widthM: s1.effectiveSidewalkWidthM, path: c.sight.paths[1] },
        ],
      };
      corners.set(id, info);
      for (const [me, other] of [[info.sides[0], info.sides[1]], [info.sides[1], info.sides[0]]] as const) {
        const k = cornerKey(me.linkId, me.side);
        const sc: SideCorner = { id, end: me.end, sightM: info.sightM, crossPedPerHour: ped(other.linkId, other.side), crossWidthM: other.widthM };
        const list = index.get(k);
        if (list) list.push(sc); else index.set(k, [sc]);
      }
    });
  }
  return { index, corners };
}

/**
 * 角ごとに、規則どおりに歩道を走っても見通しの中で止まれない主体（出会い頭の危険な角）をまとめる。
 * 角は 2 本の区間の側から見るので、どちらかの側で止まれなければ危険な角とする。
 */
export function cornerDanger(sidesOfLinks: Iterable<SideScreening[]>): Map<string, Set<Mobility>> {
  const out = new Map<string, Set<Mobility>>();
  for (const sides of sidesOfLinks) for (const s of sides) for (const c of s.corners) {
    if (!c.danger.length) continue;
    let set = out.get(c.id);
    if (!set) out.set(c.id, (set = new Set()));
    for (const m of c.danger) set.add(m);
  }
  return out;
}
