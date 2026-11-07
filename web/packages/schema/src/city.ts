// 都市スケールの型。PLATEAU の区全体の道路と建物から作る。
// 目的: 条文を区内のすべての道路に当て、どの通りがどう影響を受けるかを地図で示す（Rules as Code × 3D 都市モデル）。
import { z } from "zod";
import { Mobility, SignType } from "./rulespec.ts";

/** 道路の片側の歩道 */
export const LinkSide = z.object({
  side: z.enum(["left", "right"]).describe("中心線の進行方向に対して左か右か"),
  sidewalkWidthM: z.number().nonnegative().describe("歩道部の幅（PLATEAU の歩道部の面から計測）。歩道がなければ 0"),
  effectiveSidewalkWidthM: z.number().nonnegative().describe("植樹帯・路上施設帯など歩行に使えない部分を除いた幅"),
  obstructionWidthM: z.number().nonnegative().describe("差し引いた幅（植樹帯など）"),
  /** 沿道の建物から推計した、この側の歩道のピーク時の歩行者交通量（両方向計）[人/時] */
  pedestrianPeakPerHour: z.number().nonnegative().optional(),
});
export type LinkSide = z.infer<typeof LinkSide>;

/** 区内の道路 1 区間（交差点から交差点まで、または一定長で区切ったもの） */
export const RoadLink = z.object({
  id: z.string(),
  name: z.string().optional(),
  centerline: z.array(z.tuple([z.number(), z.number()])).min(2).describe("[経度, 緯度] の列"),
  lengthM: z.number().positive(),
  roadwayWidthM: z.number().positive().describe("車道部の全幅（中央分離帯を除く）"),
  hasMedian: z.boolean(),
  lanesEstimated: z.number().int().min(1).describe("全幅 ÷ 3.0〜3.25m からの推定（両方向計）"),
  oneWay: z.boolean().nullable().describe("一方通行か。データがなければ null"),
  speedLimitKmh: z.number().positive().nullable().describe("規制速度。データがなければ null"),
  signs: z.array(SignType).describe("把握できた標識・標示。データがなければ空"),
  sides: z.array(LinkSide).max(2),
  elevated: z.boolean().describe("高架（首都高など）。true なら地上の通行の対象外"),
  source: z.record(z.string(), z.string()).describe("項目ごとの出どころ（PLATEAU の何から・推定か・OSM か）"),
});
export type RoadLink = z.infer<typeof RoadLink>;

/** 建物 1 棟から推計した発生集中交通 */
export const BuildingDemand = z.object({
  id: z.string(),
  lon: z.number(), lat: z.number(),
  usage: z.string().describe("PLATEAU の bldg:usage（建物用途）のコードと名称"),
  floorAreaM2: z.number().nonnegative().describe("延床面積。属性にあればそれ、なければ 建築面積 × 階数（推定）"),
  floorAreaSource: z.enum(["attribute", "footprint_x_storeys", "footprint_x_height"]),
  /** ピーク 1 時間の徒歩による発生集中量 [人/時] */
  pedTripsPeakPerHour: z.number().nonnegative(),
  /** 配送の発生量 [件/日]（配送ロボットの需要の目安） */
  deliveriesPerDay: z.number().nonnegative(),
  nearestLinkId: z.string().nullable(),
});
export type BuildingDemand = z.infer<typeof BuildingDemand>;

/** 条文（RuleSpec）を道路 1 区間に当てた結果 */
export interface LinkScreening {
  linkId: string;
  /** 主体ごとに、通れる区画と、その理由（どの条件で可/不可になったか） */
  access: Partial<Record<Mobility, { sidewalk: boolean; roadway: boolean; reasons: string[] }>>;
  /** 歩道にマイクロモビリティが入るときの混雑の指標（人/有効幅 m/分 など）と危険度 0〜1 */
  sidewalkPressure: number;
  riskIndex: number;
  /** 基準（現行法）と比べた変化 */
  changedFromBaseline: string[];
}
