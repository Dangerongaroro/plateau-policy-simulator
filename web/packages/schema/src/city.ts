// 都市スケールの型。PLATEAU の区全体の道路と建物から作る。
// 目的: 条文を区内のすべての道路に当て、どの通りがどう影響を受けるかを地図で示す（Rules as Code × 3D 都市モデル）。
import { z } from "zod";
import { Mobility, SignType } from "./rulespec.ts";

/** 歩道の幅から差し引いた、歩行に使えない部分の内訳 */
export const SidewalkObstruction = z.object({
  kind: z.string().describe("区分の名前（例: 植生モデルの植栽、植樹帯、植樹ます）。PLATEAU のコードリストの名称"),
  widthM: z.number().nonnegative().describe("断面での幅（有効な断面の中央値）"),
});
export type SidewalkObstruction = z.infer<typeof SidewalkObstruction>;

/** 道路の片側の歩道 */
export const LinkSide = z.object({
  side: z.enum(["left", "right"]).describe("中心線の進行方向に対して左か右か"),
  sidewalkWidthM: z.number().nonnegative().describe("歩道部の幅（PLATEAU の歩道部の面から計測）。歩道がなければ 0"),
  effectiveSidewalkWidthM: z.number().nonnegative().describe("植樹帯・路上施設帯など歩行に使えない部分を除いた幅"),
  obstructionWidthM: z.number().nonnegative().describe("差し引いた幅（植樹帯など）"),
  /** 沿道の建物から推計した、この側の歩道のピーク時の歩行者交通量（両方向計）[人/時] */
  pedestrianPeakPerHour: z.number().nonnegative().optional(),
  // ---- 2026-11-11 追加（省略可。古い roads.json にはない）
  widthSource: z.enum(["lod3", "lod2", "lod1_estimated"]).optional()
    .describe("幅をどの面で測ったか。lod3 = PLATEAU tran LOD3（lodType 3.0）の歩道部の面、lod2 = LOD2 の歩道部の面、" +
      "lod1_estimated = 推計（LOD1 しかない道路。LOD1 の面で測った全幅から、区内の LOD2 の区間の表で決めた値。測った値ではない）"),
  obstructions: z.array(SidewalkObstruction).optional().describe("obstructionWidthM の内訳。区分どうしが重なると合計が obstructionWidthM を超えうる"),
  lod2SidewalkWidthM: z.number().nonnegative().optional().describe("widthSource が lod3 のとき、比べるための LOD2 の歩道の幅"),
  lod2EffectiveSidewalkWidthM: z.number().nonnegative().optional().describe("widthSource が lod3 のとき、LOD2 の有効幅員"),
  lod3Cuts: z.number().int().nonnegative().optional().describe("widthSource が lod3 のとき、LOD3 で測れた断面の本数"),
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
  // ---- 2026-11-11 追加（省略可。LOD3 の面がない区間・高架にはない）
  gradePct: z.number().optional()
    .describe("縦断勾配 [%]。中心線に沿った LOD3 の面の標高の一次回帰の傾き。centerline の始点→終点で上りが正"),
  gradeMaxPct: z.number().nonnegative().optional().describe("20m の窓ごとの傾きの絶対値の最大 [%]"),
  gradeSource: z.literal("lod3").optional().describe("勾配の出どころ（LOD2 の面は標高がすべて 0 のため LOD3 だけ）"),
  // ---- 2026-11-15 追加（LOD1 しかない道路の推計の区間だけ）
  lod1TotalWidthM: z.number().positive().optional()
    .describe("LOD1 しかない道路で、LOD1 の面（道路全体の面）で測った全幅 [m]。歩道と車道の幅は、ここから推計した"),
});
export type RoadLink = z.infer<typeof RoadLink>;

/** 交差点の 1 本の枝（交差点につながる区間の端） */
export const IntersectionApproach = z.object({
  linkId: z.string().describe("roads.json の区間の id"),
  end: z.enum(["start", "end"]).describe("区間の centerline のどちらの端がこの交差点につながるか"),
  bearingDeg: z.number().min(0).max(360).describe("交差点から区間へ向かう向き（北から時計回り）"),
  gapM: z.number().nonnegative().describe("区間の端から車道交差部の面までの距離"),
  roadwayWidthM: z.number().positive().describe("その区間の車道幅（roads.json と同じ）"),
  crossingLengthMEstimated: z.number().positive()
    .describe("推定: 横断の長さ ＝ 区間の車道幅（島を除く）。千代田区の LOD3 には横断歩道の区分がないため、横断歩道の有無・長さは取れない"),
});
export type IntersectionApproach = z.infer<typeof IntersectionApproach>;

/** 見通しをさえぎる物の種類（building: 建物 LOD2/LOD1、tree: 街路樹（植生の単独木）、planting: 植え込み・生け垣（植生の植被）、furniture: 都市設備） */
export const SightBlocker = z.enum(["building", "tree", "planting", "furniture"]);
export type SightBlocker = z.infer<typeof SightBlocker>;

/** 交差点の角（隣り合う 2 本の枝の間）の見通し */
export const CornerSight = z.object({
  distanceM: z.number().nonnegative()
    .describe("2 本の通り道の交点から同じ距離 d にいる 2 人が、建物の壁・目の高さに届く都市設備と植生にさえぎられずに見える最大の d（目の高さ 1.0m と 1.5m の小さい方。0.5m 刻み）"),
  paths: z.tuple([z.enum(["sidewalk", "roadway_edge"]), z.enum(["sidewalk", "roadway_edge"])])
    .describe("通り道: 歩道の中央、または歩道がない側は車道の端から 0.75m"),
  byEyeHeightM: z.record(z.string(), z.number().nonnegative()).describe("目の高さごとの値 {\"1.0\": d, \"1.5\": d}"),
  capped: z.boolean().describe("true なら 40m まで見通せた（40m 以上）"),
  conflictPoint: z.tuple([z.number(), z.number()]).describe("2 本の通り道の交点 [経度, 緯度]"),
  blockedBy: SightBlocker.nullable().optional()
    .describe("見通しをさえぎった物の種類（40m まで見通せたときは null）。建物・街路樹（植生 SolitaryVegetationObject）・植え込み（植生 PlantCover）・設備（都市設備 frn）"),
  blockPoint: z.tuple([z.number(), z.number()]).optional().describe("見通しの線が最初にさえぎられた所 [経度, 緯度]（d + 0.5m の線の上）"),
  blockerId: z.string().optional().describe("さえぎった都市設備・植生の gml:id（建物のときはない）。3D Tiles の地物の gml_id と同じ"),
  blockerLabel: z.string().optional().describe("さえぎった都市設備・植生の区分（frn:function・veg:class のコードの名前。例: 地下出入口・高木（3m以上））"),
  buildingOnlyM: z.number().nonnegative().optional().describe("建物だけで計算したときの見通し（前の版の値。都市設備・植生を足す前）"),
});
export type CornerSight = z.infer<typeof CornerSight>;

export const IntersectionCorner = z.object({
  between: z.tuple([z.string(), z.string()]).describe("角をはさむ 2 本の枝の linkId（反時計回りの順）"),
  angleDeg: z.number().describe("2 本の枝のなす角（反時計回り）"),
  sides: z.array(z.object({ linkId: z.string(), side: z.enum(["left", "right"]), effectiveSidewalkWidthM: z.number().nonnegative() })).length(2)
    .describe("角に面する、それぞれの区間の側と有効幅員"),
  sidewalkAreaM2: z.number().nonnegative().describe("角の歩道のたまり: 車道交差部から 10m 以内で、この角の向きにある歩道部の面積（0.5m 画素）"),
  sight: CornerSight.nullable().describe("見通し。角でない（なす角が 30〜160° の外）ときなどは null"),
  sightNote: z.string().optional().describe("sight が null の理由"),
});
export type IntersectionCorner = z.infer<typeof IntersectionCorner>;

/** 交差点（PLATEAU tran LOD2 の車道交差部の面のつながり 1 つ） */
export const Intersection = z.object({
  id: z.string(),
  center: z.tuple([z.number(), z.number()]).describe("車道交差部の面の重心 [経度, 緯度]"),
  areaM2: z.number().positive().describe("車道交差部の面積（0.5m 画素で数えた値）"),
  approaches: z.array(IntersectionApproach).describe("つながる区間の端（向きの反時計回りの順）。短い区間を除いたため 0〜1 本のこともある"),
  corners: z.array(IntersectionCorner),
});
export type Intersection = z.infer<typeof Intersection>;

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
