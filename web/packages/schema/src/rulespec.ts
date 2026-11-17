// 条文と数値の間の共通言語（RuleSpec v2）。LLM の出力・検証・シミュレーションの入力すべてがこの型を使う。
// zod の定義が正。LLM へ渡す JSON Schema は ruleSpecJsonSchema() で作る。
// v2（2026-11-07）: 独立監査 DESIGN-V1-AUDIT-OPUS-001 を受けて改訂。
//  - 遵守率などの人の行動の仮定は RuleSpec から外した（sim.ts の BehaviorAssumptions）。提案では変えられない。
//  - 道路側の措置（自転車専用通行帯の幅など）は RoadSection へ移した。
//  - source の "default" を廃止。条文に定めがなければ "unspecified" とし、条文から作った基準線（baseline。専門家の確認前）で埋める。
//  - 区画の許可は条件つき（標識・年齢・車体のモード）を表せるようにした。
//  - 主体と区画は配列ではなくキー固定のオブジェクトにした（抜け・重複を型でなくす）。
import { z } from "zod";

/** シミュレーションで扱う主体 */
export const MOBILITIES = [
  "pedestrian",        // 歩行者
  "bicycle",           // 自転車（普通自転車）
  "escooter",          // 特定小型原動機付自転車（電動キックボード等）の通常モード（20km/h）
  "escooter_sidewalk", // 特例特定小型原動機付自転車（6km/h の歩道モード）
  "delivery_robot",    // 遠隔操作型小型車（自動配送ロボット）
  "car",               // 自動車（人が運転）
  "av_l4",             // 特定自動運行中の自動車（レベル4）
] as const;
export const Mobility = z.enum(MOBILITIES);
export type Mobility = z.infer<typeof Mobility>;

export const MOBILITY_LABELS: Record<Mobility, string> = {
  pedestrian: "歩行者",
  bicycle: "自転車",
  escooter: "電動キックボード（車道モード）",
  escooter_sidewalk: "電動キックボード（歩道モード）",
  delivery_robot: "自動配送ロボット",
  car: "自動車",
  av_l4: "自動運転車（レベル4）",
};

/** 道路横断面の区画 */
export const ZONES = [
  "sidewalk",       // 歩道（歩行者用部分）
  "sidewalk_bike",  // 歩道上の普通自転車通行指定部分
  "bike_lane",      // 車道上の自転車専用通行帯
  "roadway",        // 車道（自動車の車線）
] as const;
export const Zone = z.enum(ZONES);
export type Zone = z.infer<typeof Zone>;

export const ZONE_LABELS: Record<Zone, string> = {
  sidewalk: "歩道",
  sidewalk_bike: "歩道上の自転車通行部分",
  bike_lane: "自転車専用通行帯",
  roadway: "車道",
};

/** 道路標識・標示の種類（区画の条件つき許可に使う） */
export const SIGNS = [
  "bicycle_sidewalk_ok",   // 普通自転車歩道通行可
  "sidewalk_bike_part",    // 普通自転車の歩道通行部分の指定
  "bike_lane_designated",  // 自転車専用通行帯の指定
] as const;
export const SignType = z.enum(SIGNS);
export type SignType = z.infer<typeof SignType>;

export const SIGN_LABELS: Record<SignType, string> = {
  bicycle_sidewalk_ok: "普通自転車歩道通行可",
  sidewalk_bike_part: "普通自転車通行指定部分",
  bike_lane_designated: "自転車専用通行帯",
};

/**
 * 数値の出どころ。
 * law = 引用した条文から直接読める / interpretation = 条文に根拠はあるが解釈を含む（choiceId で分かれ目を示す）
 * baseline = 条文から作った現行法の基準線（専門家の確認前）から（LLM は使わない） / unspecified = 入力された条文に定めがない
 */
export const Source = z.enum(["law", "interpretation", "baseline", "unspecified"]);
export type Source = z.infer<typeof Source>;

export const Confidence = z.enum(["high", "medium", "low"]);

export const Evidence = z.object({
  docId: z.string().describe("法令 ID（例 335AC0000000105）。利用者が貼った文章なら \"input\""),
  articlePath: z.string().min(2).describe("条・項・号の位置。例: 第六十三条の四第一項第一号"),
  quote: z.string().min(6).describe("根拠となる文言。入力された条文に一字一句そのまま含まれる 6 文字以上の部分"),
  supports: z.string().describe("この引用から値をどう読んだかを 1 文で"),
});
export type Evidence = z.infer<typeof Evidence>;

function param<T extends z.ZodTypeAny>(value: T, description: string) {
  return z
    .object({
      value,
      source: Source,
      evidence: z.array(Evidence).describe("source が law / interpretation のとき 1 件以上。unspecified なら空"),
      note: z.string().describe("解釈の補足。なければ空文字"),
      confidence: Confidence,
      choiceId: z.string().nullable().describe("interpretationChoices の id。解釈の分かれ目に当たる値なら指定、なければ null"),
    })
    .describe(description);
}
export type Param<T> = {
  value: T; source: Source; evidence: Evidence[]; note: string;
  confidence: "high" | "medium" | "low"; choiceId: string | null;
};

/** 区画を通るための条件（access が conditional のとき） */
/** 単独の条件 */
const SIMPLE_CONDITIONS = [
  z.object({ type: z.literal("signage"), sign: SignType }),
  z.object({ type: z.literal("rider_age"), minAge: z.number().nullable(), maxAge: z.number().nullable() }),
  z.object({ type: z.literal("vehicle_mode"), mode: z.enum(["normal", "sidewalk_6kmh"]) }),
  z.object({ type: z.literal("min_width"), zone: Zone, minWidthM: z.number().positive() })
    .describe("その区画（歩道なら歩行に使える有効幅）が minWidthM 以上のときだけ通れる。幅員の条件を表す"),
  z.object({ type: z.literal("unavoidable") }).describe("やむを得ないとき。シミュレーションでは扱わない"),
  z.object({ type: z.literal("other"), text: z.string() }).describe("上のどれにも当たらない条件。シミュレーションでは扱わない"),
] as const;
export const SimpleCondition = z.discriminatedUnion("type", [...SIMPLE_CONDITIONS]);
export type SimpleCondition = z.infer<typeof SimpleCondition>;

/**
 * 区画を通るための条件。conditions の中ではいずれか 1 つを満たせば通れる。
 * all_of は「すべてを同時に満たす」組（例: 標識があり、かつ幅員 3m 以上）。号ごとの絞り込み（「第一号の場合は〜に限る」）を表す。
 */
export const Condition = z.discriminatedUnion("type", [
  ...SIMPLE_CONDITIONS,
  z.object({ type: z.literal("all_of"), conditions: z.array(SimpleCondition).min(2) })
    .describe("すべてを同時に満たすときだけ通れる条件の組。「〜の場合（〜に限る）」のように、ある号にだけかかる絞り込みに使う"),
]);
export type Condition = z.infer<typeof Condition>;

/**
 * 交差点の手前の速さ（2026-11-15 追加）。「交差点の手前○メートル以内では時速○キロメートル以下（徐行）」を表す。
 * required が false なら定めなし。speedKmh が null なら数値のない「徐行」（シミュレーションでは時速 10km とみなす）。
 * distanceM が null なら距離の定めなし（シミュレーションでは 30m とみなす。道路交通法第三十条第三号・第三十八条第三項の「手前の側端から前に三十メートル以内」にそろえた仮定）。
 */
export const CornerApproachValue = z.object({
  required: z.boolean().describe("交差点の手前で速さを落とす義務があるか"),
  distanceM: z.number().positive().nullable().describe("交差点の手前の何メートル以内か[m]。数値の定めがなければ null"),
  speedKmh: z.number().positive().nullable().describe("その範囲での上限速度[km/h]。数値がなく「徐行」だけなら null"),
});
export type CornerApproachValue = z.infer<typeof CornerApproachValue>;
export const NO_CORNER_APPROACH: CornerApproachValue = { required: false, distanceM: null, speedKmh: null };
/** 古い RuleSpec（この値がない）を読むときの既定。定めなし */
const CORNER_APPROACH_DEFAULT = {
  value: NO_CORNER_APPROACH, source: "unspecified" as const, evidence: [],
  note: "条文外の一般的な扱い: 交差点の手前で速さを落とす数値の定めはない（この値のない古い読み取り結果を読んだときの既定）。",
  confidence: "high" as const, choiceId: null,
};

export const ZoneRule = z.object({
  access: param(z.enum(["allowed", "prohibited", "conditional"]), "この区画を通れるか。条件つきなら conditional にして conditions を書く"),
  conditions: z.array(Condition).describe("access が conditional のとき 1 件以上。いずれか 1 つを満たせば通れる"),
  requirements: z.array(Condition).default([])
    .describe("通れる場合でも、すべて満たす必要がある条件（「〜に限る」「〜の場合に限り」のような絞り込み）。なければ空"),
  speedLimitKmh: param(z.number().nullable(), "この区画での法定の上限速度[km/h]。徐行義務は pedestrianDuty で表し、ここには書かない。定めがなければ null"),
  pedestrianDuty: param(z.enum(["none", "no_obstruct", "slow", "stop_when_obstructing"]),
    "歩行者に対する義務: なし / 妨げてはならない / 徐行 / 妨げるときは一時停止"),
  position: param(z.enum(["any", "roadway_side", "left_edge"]), "区画の中で通る位置: 指定なし / 車道寄り / 左側端"),
  cornerApproach: param(CornerApproachValue,
    "交差点の手前での速さの義務: 交差点の手前 distanceM メートル以内では speedKmh 以下（数値がなければ徐行）。定めがなければ required を false").default(CORNER_APPROACH_DEFAULT),
});
export type ZoneRule = z.infer<typeof ZoneRule>;

export const ZoneRules = z.object({
  sidewalk: ZoneRule,
  sidewalk_bike: ZoneRule,
  bike_lane: ZoneRule,
  roadway: ZoneRule,
});
export type ZoneRules = z.infer<typeof ZoneRules>;

export const MobilityRule = z.object({
  status: param(z.enum(["permitted", "prohibited", "notification_required", "permit_required"]),
    "制度上の扱い: そのまま通行可 / 禁止 / 届出が必要 / 許可が必要"),
  vehicleMaxSpeedKmh: param(z.number().nullable(), "車体の構造上の上限速度[km/h]（区画の制限とは別）。なければ null"),
  minAge: param(z.number().nullable(), "この年齢以上なら運転・利用できる。制限がなければ null"),
  helmet: param(z.enum(["required", "effort", "none"]), "ヘルメット: 義務 / 努力義務 / 規定なし（表示のみ。シミュレーションには効かない）"),
  zones: ZoneRules,
});
export type MobilityRule = z.infer<typeof MobilityRule>;

export const MobilityRules = z.object({
  pedestrian: MobilityRule,
  bicycle: MobilityRule,
  escooter: MobilityRule,
  escooter_sidewalk: MobilityRule,
  delivery_robot: MobilityRule,
  car: MobilityRule,
  av_l4: MobilityRule,
});
export type MobilityRules = z.infer<typeof MobilityRules>;

export const InterpretationChoice = z.object({
  id: z.string(),
  question: z.string().describe("条文だけでは決まらない点"),
  chosen: z.string().describe("採った読み方"),
  alternatives: z.array(z.object({
    label: z.string().describe("別の読み方"),
    changes: z.array(z.object({
      path: z.string().describe("変わる値の場所。例: /mobilities/escooter/zones/bike_lane/access/value"),
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    })),
  })),
});
export type InterpretationChoice = z.infer<typeof InterpretationChoice>;

export const RuleSpec = z.object({
  title: z.string().describe("この規則のまとまりの短い名前。例: 現行法（2026年11月時点）"),
  summary: z.string().describe("規則の要点を一般の人向けに 3 文以内で"),
  lawRefs: z.array(z.string()).describe("解釈に使った条文の位置の一覧"),
  mobilities: MobilityRules,
  carPassing: z.object({
    appliesTo: z.array(Mobility).describe("車が側方を通過するときの規定の対象になる主体"),
    minLateralClearanceM: param(z.number().nullable(), "車が側方を通過するときに空けるべき間隔[m]。数値の定めがなければ null"),
    slowWhenClose: param(z.object({ required: z.boolean(), speedKmh: z.number().nullable() }),
      "十分な間隔が取れないとき減速する義務と、その速度[km/h]（数値がなければ null）"),
  }),
  interpretationChoices: z.array(InterpretationChoice).describe("条文だけでは決められなかった点と、別の読み方。黙って補わない"),
  outOfScope: z.array(z.string()).describe("読んだがシミュレーションでは扱わない規定（罰則・交差点など）"),
  openQuestions: z.array(z.string()).describe("その他の疑問点"),
});
export type RuleSpec = z.infer<typeof RuleSpec>;

/** サーバが RuleSpec に付ける来歴（LLM は書かない） */
export interface RuleSpecMeta {
  specVersion: 2;
  promptVersion: string;
  provider: "deepseek-opencode" | "claude-cli" | "human";
  model: string;
  inputHash: string;
  basis: "current" | "proposal" | "user";
  createdAt: string;
}
export interface RuleSpecDoc { spec: RuleSpec; meta: RuleSpecMeta; }

/** LLM に渡す JSON Schema */
export function ruleSpecJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(RuleSpec, { target: "draft-7", reused: "ref" }) as Record<string, unknown>;
}
