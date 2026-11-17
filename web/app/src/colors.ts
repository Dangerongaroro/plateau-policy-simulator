// 2D 横断面と 3D 地図で使う色。主体の色は Okabe-Ito（色覚の多様性に配慮した 8 色）から。
// 画面の部品の色は DADS のトークン（theme.css）を使い、ここには置かない。
import type { Mobility, Zone } from "@pls/schema";

export const MOBILITY_COLORS: Record<Mobility, string> = {
  pedestrian: "#0072B2",
  bicycle: "#009E73",
  escooter: "#D55E00",
  escooter_sidewalk: "#E69F00",
  delivery_robot: "#CC79A7",
  car: "#3B3B3B",
  av_l4: "#56B4E9",
};
/** ルールに反した通行の縁 */
export const VIOLATION_COLOR = "#E0102B";

export const ZONE_COLORS: Record<Zone, string> = {
  sidewalk: "#E7DCC5",
  sidewalk_bike: "#F2CFA0",
  bike_lane: "#9CCBE0",
  roadway: "#9097A0",
};
