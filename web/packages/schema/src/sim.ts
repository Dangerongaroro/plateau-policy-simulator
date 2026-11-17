// 道路区間・交通量・行動の仮定・判定閾値・シミュレーション設定・指標・提案の型（v2）
import { z } from "zod";
import { Mobility, MOBILITIES, Zone, SignType, RuleSpec } from "./rulespec.ts";

/** 横断面の 1 区画。建物側（y=0）から道路中央へ順に並べる */
export const SectionZone = z.object({
  zone: Zone,
  widthM: z.number().min(0.3).max(40),
});
export type SectionZone = z.infer<typeof SectionZone>;

/** 区間の端の交差点の角（見通しと、交わる通りの歩行者の量） */
export const SectionCorner = z.object({
  sightM: z.number().nonnegative().describe("角の見通し距離 [m]（PLATEAU の建物 LOD2 の壁を目の高さで切って計算。建物以外のさえぎりは入っていない）"),
  crossPedPerHour: z.number().nonnegative().describe("交わる通りの、角に面した側の歩道の歩行者 [人/時]（両方向計）"),
  id: z.string().optional().describe("角の識別子（交差点の id と角の番号）"),
});
export type SectionCorner = z.infer<typeof SectionCorner>;

/**
 * 道路の 1 区間の片側の横断面。y=0 が建物側、y が増えるほど道路中央。
 * 道路側の措置（自転車専用通行帯など）も zones に含める。法令（RuleSpec）とは別に持つ。
 */
export const RoadSection = z.object({
  id: z.string(),
  name: z.string(),
  lengthM: z.number().min(20).max(1000).describe("20〜1000m（交差点の間の区間を想定）"),
  zones: z.array(SectionZone).min(2).max(8).describe("建物側から順に。roadway は最後"),
  lanes: z.number().int().min(1).max(4).describe("片側の自動車の車線数"),
  signs: z.array(SignType).describe("この区間にある標識・標示"),
  speedLimitKmh: z.number().positive().describe("自動車の規制速度（標識がなければ法定速度）"),
  /** 中心線（地図表示用）。[経度, 緯度] の列。横断面は進行方向の左側 */
  centerline: z.array(z.tuple([z.number(), z.number()])).optional(),
  source: z.string().describe("幅の出どころ（PLATEAU の何から計算したか、または手入力）"),
  // ---- 2026-11-11 追加（省略可。PLATEAU の道路区間から作ったときだけ付く）
  gradePct: z.number().optional().describe("縦断勾配 [%]。x が増える向き（区間の向き）に上りが正。PLATEAU LOD3 の標高から"),
  endCorner: SectionCorner.optional().describe("区間の向きに進んだ先（x = 長さ）の交差点の角。歩道を走る車両はここで交わる通りの歩行者と出会う"),
}).superRefine((s, ctx) => {
  if (s.zones[s.zones.length - 1]?.zone !== "roadway")
    ctx.addIssue({ code: "custom", message: "zones の最後は roadway にする" });
});
export type RoadSection = z.infer<typeof RoadSection>;

export function sectionTotalWidth(s: RoadSection): number {
  return s.zones.reduce((a, z) => a + z.widthM, 0);
}

/** 道路側の措置（条文ではない）。提案で条文案と別の欄に出す */
export const RoadMeasure = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("add_bike_lane"), widthM: z.number().positive(), takeFrom: z.enum(["roadway"]) }),
  z.object({ kind: z.literal("add_sidewalk_bike_part"), widthM: z.number().positive(), takeFrom: z.enum(["sidewalk"]) }),
  z.object({ kind: z.literal("add_sign"), sign: SignType }),
  z.object({ kind: z.literal("remove_sign"), sign: SignType }),
  z.object({ kind: z.literal("change_speed_limit"), speedLimitKmh: z.number().positive() }),
]);
export type RoadMeasure = z.infer<typeof RoadMeasure>;

/** 1 時間あたりの交通量 */
export const Demand = z.object({
  /** 書いていない主体は 0。escooter はキックボード全体の需要で、BehaviorAssumptions.escooterSidewalkModeShare で歩道モードに分ける（escooter_sidewalk に書いた分も足される） */
  flows: z.partialRecord(Mobility, z.object({
    flowPerHour: z.number().nonnegative().describe("区間を通る台数・人数（両方向の合計）"),
    forwardShare: z.number().min(0).max(1).describe("区間の向き（x が増える向き）に進む割合。車両系は片側の横断面なので 1"),
  })),
});
export type Demand = z.infer<typeof Demand>;

/**
 * 人の行動の仮定。条文からは決まらない。全シナリオで共通にし、提案では変えられない（サーバで拒否）。
 * 画面では黄色で示し、レポートではこれを振った感度分析を必ず付ける。
 */
export const BehaviorAssumptions = z.object({
  perMobility: z.partialRecord(Mobility, z.object({
    complianceRate: z.number().min(0).max(1).describe("規則どおりの区画を選ぶ人の割合"),
    violationZone: Zone.describe("違反する人が選ぶ区画"),
    speedingRate: z.number().min(0).max(1).describe("上限速度を守らない人の割合"),
    /**
     * 規則に従う人が、通ってよい区画が複数あるときにどれを選ぶかの重み（仮定）。
     * 通ってよい区画の重みの比で選ぶ。これにより「歩道を通ってよいことにする」改正が、実際に歩道を選ぶ人を増やす。
     * 省略時は主体ごとの既定値（sim の DEFAULT_ZONE_WEIGHTS）。
     */
    zoneWeights: z.partialRecord(Zone, z.number().nonnegative()).optional(),
  })),
  escooterSidewalkModeShare: z.number().min(0).max(1).describe("キックボードの利用者のうち歩道モード（6km/h）で走る割合"),
  /** ある主体が禁止されたとき、その需要が別の主体に移る割合。例: escooter 禁止 → bicycle に 0.5 */
  demandShiftOnProhibition: z.partialRecord(Mobility, z.partialRecord(Mobility, z.number().min(0).max(1))),
  note: z.string(),
});
export type BehaviorAssumptions = z.infer<typeof BehaviorAssumptions>;

/** 指標の判定閾値。RuleSpec から導かない（提案で動かせない）固定値 */
export const MetricConfig = z.object({
  nearMissTtcS: z.number().positive().default(1.0).describe("ヒヤリハット: 最接近まで何秒以内"),
  severeClearanceM: z.number().positive().default(0.1),
  severeRelSpeedMS: z.number().positive().default(2.0),
  closePassM: z.number().positive().default(1.0),
  carNearMissM: z.number().positive().default(0.5),
  eventCooldownS: z.number().positive().default(10),
});
export type MetricConfig = z.infer<typeof MetricConfig>;

export const SimConfig = z.object({
  dt: z.number().min(0.01).max(0.2).default(0.05),
  warmUpS: z.number().min(0).max(600).default(60),
  durationS: z.number().min(30).max(3600).default(600),
  seeds: z.number().int().min(1).max(50).default(10),
  /** 乱数シードの開始番号。提案の候補選び（1〜）と最終評価（1001〜）で分ける */
  seedOffset: z.number().int().nonnegative().default(1),
  /** 感度分析用: 停止距離の反応時間 [秒] をすべての車両系でこの値にする（なければ主体ごとの既定値） */
  reactionS: z.number().min(0.3).max(4).optional(),
});
export type SimConfig = z.infer<typeof SimConfig>;

/** 指標のキー。値は 1 時間・100m あたりの件数、または平均値 */
export const METRIC_KEYS = [
  "ped_conflict_near_miss",        // 歩行者 × 車両系（自転車・キックボード・ロボット）のヒヤリハット
  "ped_conflict_severe",           // 歩行者 × 車両系の重大接近
  "micro_car_close_pass_same",     // 車がマイクロモビリティを同じ帯の中で近接追い越し
  "micro_car_close_pass_adjacent", // 隣の帯から近接追い越し
  "micro_car_near_miss",           // マイクロモビリティ × 車の 50cm 未満
  "zone_switches",                 // 歩道 ⇔ 車道の行き来
  "violation_share",               // 規則に反した区画を走る時間の割合（車両系全体）
  "ped_speed_ratio",               // 歩行者の速度 / 希望速度
  "ped_density_max",               // 歩道の局所最大密度 [人/m²]
  "ped_los",                       // 歩道のサービス水準（A=1 … F=6、最頻値）
  "served_demand_ratio",           // 区間を通れた需要の割合（禁止・転換を含む）
  "corner_conflict",               // 区間の端の角での出会い頭（歩道を走る車両 × 交わる通りの歩行者、見えてからでは止まれないもの）[件/時]
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export const METRIC_LABELS: Record<MetricKey, string> = {
  ped_conflict_near_miss: "歩行者 × 車両系 ヒヤリハット [件/時・100m]",
  ped_conflict_severe: "歩行者 × 車両系 重大な接近 [件/時・100m]",
  micro_car_close_pass_same: "車の近接追い越し（同じ帯の中） [件/時・100m]",
  micro_car_close_pass_adjacent: "車の近接追い越し（隣の帯から） [件/時・100m]",
  micro_car_near_miss: "マイクロモビリティ × 車 50cm 未満 [件/時・100m]",
  zone_switches: "歩道 ⇔ 車道の行き来 [回/時・100m]",
  violation_share: "規則に反した区画を走る時間の割合",
  ped_speed_ratio: "歩行者の速度（希望速度に対する割合）",
  ped_density_max: "歩道の局所最大密度 [人/m²]",
  ped_los: "歩道のサービス水準（1=A … 6=F）",
  served_demand_ratio: "区間を通れた需要の割合",
  corner_conflict: "角での出会い頭（止まれないもの） [件/時]",
};

/** 小さいほど良い指標か */
export const METRIC_LOWER_IS_BETTER: Record<MetricKey, boolean> = {
  ped_conflict_near_miss: true, ped_conflict_severe: true, micro_car_close_pass_same: true,
  micro_car_close_pass_adjacent: true, micro_car_near_miss: true, zone_switches: true,
  violation_share: true, ped_speed_ratio: false, ped_density_max: true, ped_los: true,
  served_demand_ratio: false, corner_conflict: true,
};

export interface MetricStat { mean: number; ci95: number; }

/** 1 シナリオ分の結果（シード平均） */
export interface ScenarioResult {
  metrics: Record<MetricKey, MetricStat>;
  perMobility: Partial<Record<Mobility, { speedKmh: MetricStat; speedRatio: MetricStat; count: number }>>;
  /** 主体の組み合わせ別のヒヤリハット [件/時・100m]。キーは "pedestrian|escooter" */
  conflictsByPair: Record<string, MetricStat>;
  /** シミュレーションに効かなかった規定（unavoidable / other の条件など）と理由 */
  ignoredRules: string[];
  /** 仮定で補った値・入力の不備などの注意 */
  warnings: string[];
  /** シードごとの指標（同じシードどうしで案と基準を対にして比べるため） */
  perSeed?: { seed: number; metrics: Record<MetricKey, number> }[];
  config: SimConfig;
}

/**
 * 同じシードどうしの差（案 − 基準）の平均と 95% 区間（t 分布）。シードの集合が違えば null。
 * 区間が 0 をまたがなければ、差は乱数のゆらぎでは説明しにくい（significant）。
 */
export function pairedDiff(base: ScenarioResult, alt: ScenarioResult, k: MetricKey): (MetricStat & { n: number; significant: boolean }) | null {
  if (!base.perSeed || !alt.perSeed) return null;
  const b = new Map(base.perSeed.map((r) => [r.seed, r.metrics[k]]));
  const d = alt.perSeed.filter((r) => b.has(r.seed)).map((r) => r.metrics[k] - (b.get(r.seed) as number));
  const n = d.length;
  if (n < 2) return null;
  const mean = d.reduce((a, x) => a + x, 0) / n;
  const sd = Math.sqrt(d.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  const ci95 = tQuantile975(n - 1) * sd / Math.sqrt(n);
  return { mean, ci95, n, significant: Math.abs(mean) > ci95 };
}

/** t 分布の 97.5% 点（自由度 1〜30 は表、それ以上は 1.96） */
export function tQuantile975(df: number): number {
  const T = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131,
    2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
  return df >= 1 && df <= 30 ? T[df - 1] : 1.96;
}

/** 提案の目標 */
export const Goal = z.object({
  metric: z.enum(METRIC_KEYS),
  /** 基準線に対する目標の比（例 0.5 = 半分にする） */
  targetRatio: z.number().positive(),
  /** 悪化させてはいけない指標と、許す悪化の比（例 1.1 = 1 割まで） */
  guards: z.array(z.object({ metric: z.enum(METRIC_KEYS), maxRatio: z.number().positive() })),
  text: z.string().describe("利用者が書いた目標の文章"),
});
export type Goal = z.infer<typeof Goal>;

/** 条文の改正 1 件（新旧対照表の 1 行） */
export const Amendment = z.object({
  docId: z.string(),
  articlePath: z.string(),
  oldText: z.string().describe("改正前の文言。新設なら空文字"),
  newText: z.string().describe("改正後の文言。削除なら空文字"),
  reason: z.string(),
});
export type Amendment = z.infer<typeof Amendment>;

/** LLM が出す提案（条文案と道路側の措置）。derivedSpec はサーバが別の呼び出しで作る */
export const ProposalDraft = z.object({
  title: z.string(),
  rationale: z.string().describe("なぜこの改正で目標に近づくと考えたか"),
  amendments: z.array(Amendment).min(1),
  roadMeasures: z.array(RoadMeasure).describe("条文ではない道路側の措置。なければ空"),
  intendedSpec: RuleSpec.describe("提案した側が意図した改正後の規則"),
});
export type ProposalDraft = z.infer<typeof ProposalDraft>;

export interface Proposal extends ProposalDraft {
  baseSpecHash: string;
  /** 改正後の条文だけを、提案とは別の呼び出しで解釈し直した規則。シミュレーションはこちらで回す */
  derivedSpec: RuleSpec;
  /** intendedSpec と derivedSpec で値が違う場所 */
  intentGap: { path: string; intended: unknown; derived: unknown }[];
  /** 主体を禁止した・消したなどの注意 */
  flags: string[];
}

export const ALL_MOBILITIES = MOBILITIES;
