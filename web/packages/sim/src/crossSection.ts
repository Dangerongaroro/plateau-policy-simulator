// 横断面（区画の y 範囲）を RoadSection.zones から作る。道路側の措置（RoadMeasure）を区間に当てる関数もここに置く。
// RuleSpec は読まない（RuleSpec からの取り出しは rules.ts のアダプタに閉じ込める）。
import type { RoadMeasure, RoadSection, SectionZone, Zone } from "@pls/schema";

export interface CrossSectionZone {
  zone: Zone;
  /** 建物側（y=0）からの横位置 [m] */
  yMin: number;
  yMax: number;
}

/** 区画の配列に、幅が足りないなどの警告を添えたもの */
export type CrossSection = CrossSectionZone[] & { warnings: string[] };

/**
 * 幅の下限（仮定）。
 * - 歩道: 道路構造令 第 11 条第 3 項（歩道の幅員は歩行者の交通量が多い道路 3.5m 以上、その他 2m 以上）の 2m。
 * - 車線: 道路構造令 第 5 条第 4 項の第 4 種の車線幅 3.0m から、同項ただし書の 0.25m 縮小を見込んだ 2.75m。
 * - 自転車専用通行帯: 道路構造令 第 9 条の 2（自転車通行帯 1.5m 以上、やむを得ない場合 1.0m まで縮小可）。
 */
export const MIN_SIDEWALK_REMAIN_M = 2.0;
export const MIN_LANE_WIDTH_M = 2.75;
export const STD_BIKE_LANE_WIDTH_M = 1.5;
export const MIN_BIKE_LANE_WIDTH_M = 1.0;

/** RoadSection.zones（建物側から順）を y 範囲にする。幅の下限を下回るものは警告する */
export function buildCrossSection(section: RoadSection): CrossSection {
  const warnings: string[] = [];
  const zones: CrossSectionZone[] = [];
  const seen = new Set<Zone>();
  let y = 0;
  for (const z of section.zones) {
    if (seen.has(z.zone)) warnings.push(`区画 ${z.zone} が 2 つ以上ある。シミュレーションでは最初のものだけを使う`);
    seen.add(z.zone);
    zones.push({ zone: z.zone, yMin: y, yMax: y + z.widthM });
    y += z.widthM;
  }
  const last = section.zones[section.zones.length - 1];
  if (!last || last.zone !== "roadway") warnings.push("zones の最後が roadway ではない");
  const lanes = Math.max(1, section.lanes | 0);
  const rw = section.zones.find((z) => z.zone === "roadway");
  if (!rw) warnings.push("車道（roadway）の区画がない");
  else if (rw.widthM / lanes < MIN_LANE_WIDTH_M)
    warnings.push(`車線幅 ${(rw.widthM / lanes).toFixed(2)}m が下限 ${MIN_LANE_WIDTH_M}m 未満（車道 ${rw.widthM}m・${lanes} 車線）`);
  const sw = section.zones.find((z) => z.zone === "sidewalk");
  if (!sw) warnings.push("歩道（sidewalk）の区画がない（歩行者は出さない）");
  else if (sw.widthM < MIN_SIDEWALK_REMAIN_M)
    warnings.push(`歩道（歩行者用部分）${sw.widthM}m が下限 ${MIN_SIDEWALK_REMAIN_M}m 未満`);
  const bl = section.zones.find((z) => z.zone === "bike_lane");
  if (bl && bl.widthM < STD_BIKE_LANE_WIDTH_M)
    warnings.push(`自転車専用通行帯 ${bl.widthM}m が標準の ${STD_BIKE_LANE_WIDTH_M}m 未満`);
  return Object.assign(zones, { warnings });
}

/**
 * 道路側の措置を区間に当てた新しい区間を返す（元の区間は変えない）。
 * 幅が足りない措置は当てずに warnings に書く。
 */
export function applyRoadMeasures(section: RoadSection, measures: RoadMeasure[]): { section: RoadSection; warnings: string[] } {
  const warnings: string[] = [];
  let zones: SectionZone[] = section.zones.map((z) => ({ ...z }));
  let signs = [...section.signs];
  let speedLimitKmh = section.speedLimitKmh;
  const lanes = Math.max(1, section.lanes | 0);
  for (const m of measures) {
    switch (m.kind) {
      case "add_bike_lane": {
        const i = zones.findIndex((z) => z.zone === "roadway");
        if (zones.some((z) => z.zone === "bike_lane")) {
          warnings.push("自転車専用通行帯はすでにあるため追加しなかった");
          break;
        }
        if (i < 0) break;
        const rest = zones[i].widthM - m.widthM;
        if (m.widthM < MIN_BIKE_LANE_WIDTH_M) {
          warnings.push(`自転車専用通行帯 ${m.widthM}m は最小 ${MIN_BIKE_LANE_WIDTH_M}m 未満のため切り出さなかった`);
        } else if (rest / lanes < MIN_LANE_WIDTH_M) {
          warnings.push(
            `自転車専用通行帯 ${m.widthM}m を切り出すと車線幅が ${(rest / lanes).toFixed(2)}m になり、下限 ${MIN_LANE_WIDTH_M}m を下回るため切り出さなかった（車道 ${zones[i].widthM}m・${lanes} 車線）`,
          );
        } else {
          if (m.widthM < STD_BIKE_LANE_WIDTH_M) warnings.push(`自転車専用通行帯 ${m.widthM}m は標準の ${STD_BIKE_LANE_WIDTH_M}m 未満`);
          zones = [...zones.slice(0, i), { zone: "bike_lane", widthM: m.widthM }, { zone: "roadway", widthM: rest }, ...zones.slice(i + 1)];
          if (!signs.includes("bike_lane_designated")) signs.push("bike_lane_designated");
        }
        break;
      }
      case "add_sidewalk_bike_part": {
        const i = zones.findIndex((z) => z.zone === "sidewalk");
        if (zones.some((z) => z.zone === "sidewalk_bike")) {
          warnings.push("歩道上の自転車通行部分はすでにあるため追加しなかった");
          break;
        }
        if (i < 0) {
          warnings.push("歩道がないため自転車通行部分を切り出せない");
          break;
        }
        const rest = zones[i].widthM - m.widthM;
        if (rest < MIN_SIDEWALK_REMAIN_M) {
          warnings.push(
            `歩道上の自転車通行部分 ${m.widthM}m を切り出すと歩行者用部分が ${rest.toFixed(2)}m になり、下限 ${MIN_SIDEWALK_REMAIN_M}m を下回るため切り出さなかった（歩道 ${zones[i].widthM}m）`,
          );
        } else {
          // 歩道の車道側から切り出す
          zones = [...zones.slice(0, i), { zone: "sidewalk", widthM: rest }, { zone: "sidewalk_bike", widthM: m.widthM }, ...zones.slice(i + 1)];
          if (!signs.includes("sidewalk_bike_part")) signs.push("sidewalk_bike_part");
        }
        break;
      }
      case "add_sign":
        if (!signs.includes(m.sign)) signs.push(m.sign);
        break;
      case "remove_sign":
        signs = signs.filter((s) => s !== m.sign);
        break;
      case "change_speed_limit":
        speedLimitKmh = m.speedLimitKmh;
        break;
    }
  }
  return { section: { ...section, zones, signs, speedLimitKmh }, warnings };
}
