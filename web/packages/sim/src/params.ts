// 主体ごとの物理・行動の既定値と、仮の交通量。
// ここの数値はすべて「仮定」（source: assumption 相当）。較正していない。
import { MOBILITIES } from "@pls/schema";
import type { BehaviorAssumptions, Demand, Mobility, Zone } from "@pls/schema";

export interface MobilityParams {
  /** 横方向の半幅 [m]（社会力の半径にも使う） */
  radius: number;
  /** 進行方向の長さ [m]（描画と車の車体の当たり判定） */
  length: number;
  /** 行動上の希望速度 [m/s]（平均・標準偏差・下限・上限）。規則の上限はこの後に掛ける */
  speed: [mean: number, sd: number, lo: number, hi: number];
  /** 両方向に歩くか（歩行者だけ） */
  bidirectional: boolean;
  /** IDM で動かすか */
  idm: boolean;
}

const kmh = (v: number) => v / 3.6;

export const MOBILITY_PARAMS: Record<Mobility, MobilityParams> = {
  // 歩行者: 希望速度 1.34±0.2 m/s（Helbing & Molnar 系の社会力モデルで広く使われる値。移植元と同じ）
  pedestrian: { radius: 0.25, length: 0.5, speed: [1.34, 0.2, 0.8, 1.8], bidirectional: true, idm: false },
  // 自転車: 15km/h 前後（移植元と同じ 4.2±0.6 m/s）
  bicycle: { radius: 0.35, length: 1.8, speed: [4.2, 0.6, 3.0, 5.5], bidirectional: false, idm: false },
  // 特定小型原付（車道モード）: 車体の上限 20km/h（道路運送車両法の保安基準による 20km/h の速度制御）まで
  escooter: { radius: 0.3, length: 1.2, speed: [kmh(17), kmh(2), kmh(12), kmh(20)], bidirectional: false, idm: false },
  // 特例特定小型原付（歩道モード）: 6km/h 以下
  escooter_sidewalk: { radius: 0.3, length: 1.2, speed: [kmh(5.8), kmh(0.3), kmh(4.5), kmh(6)], bidirectional: false, idm: false },
  // 遠隔操作型小型車: 幅 0.7m（道路交通法施行規則の上限 幅 70cm に合わせる）、6km/h 以下
  delivery_robot: { radius: 0.35, length: 1.0, speed: [kmh(5), kmh(0.3), kmh(4), kmh(6)], bidirectional: false, idm: false },
  // 自動車: 幅 1.7m・長さ 4.5m。希望速度は区間の規制速度に対する比で決める（CAR_DESIRED_RATIO）。ここの speed は使わない
  car: { radius: 0.85, length: 4.5, speed: [11, 1, 8, 14], bidirectional: false, idm: true },
  av_l4: { radius: 0.85, length: 4.5, speed: [11, 1, 8, 14], bidirectional: false, idm: true },
};

/**
 * 人の運転する車の希望速度 = 区間の規制速度 × 正規乱数（平均 1.0・標準偏差 0.1、0.7〜1.3 で打ち切り）。仮定。
 * 速度を守る人（1 − speedingRate）はさらに上限で切る。移植元の 11±1 m/s（40km/h 区間）とほぼ同じ分布になる。
 */
export const CAR_DESIRED_RATIO: [mean: number, sd: number, lo: number, hi: number] = [1.0, 0.1, 0.7, 1.3];
/** 徐行（mustSlow）を速度上限に置き換えた値。仮定: 10km/h（「直ちに停止できる速度」の実務上の目安） */
export const SLOW_CAP_MS = kmh(10);
/**
 * 交差点の手前の速さの規定（RuleSpec の cornerApproach）で、範囲の数値がないときに使う距離 [m]（仮定）。
 * 道路交通法第三十条第三号・第三十八条第三項の「手前の側端から前に三十メートル以内」にそろえた。
 */
export const APPROACH_DEFAULT_M = 30;
/** 交差点の手前の範囲に入る前に速さを落とすときの減速度 [m/s²]（仮定。自転車の快適な減速の目安） */
export const APPROACH_DECEL_MS2 = 1.5;
/** 区画の選び直し（歩道⇔車道の行き来）の頻度 [回/秒]。仮定: 120 秒に 1 回（移植元シナリオ B の値） */
export const ZONE_REDRAW_RATE = 1 / 120;
/** 車両系が歩道（歩行者用部分）を走るときの行動上の減速率（移植元と同じ 0.75） */
export const SIDEWALK_BEHAVIOR_FACTOR = 0.75;

/** 人の運転する車の IDM 定数（移植元と同じ） */
export const IDM_HUMAN = { a: 1.5, b: 2.0, s0: 2.0, T: 1.2 };
/** 自動運転車: 反応が速いので車間時間 T を短くする。最小車間 s0 は人と同じ（安全車間は守る） */
export const IDM_AV = { a: 1.5, b: 2.0, s0: 2.0, T: 0.8 };

/**
 * 区画の望ましさの順（規則に従う主体は、許された区画のうちこの順で最初のものを選ぶ）。
 * 仮定: 自転車は「専用通行帯 > 歩道上の自転車通行部分 > 車道左端 > 歩道」。
 * 自転車通行部分を車道左端より上に置くのは、道路管理者が自転車用に設けた空間を利用者が選ぶと仮定したため。
 */
export const ZONE_PREFERENCE: Record<Mobility, Zone[]> = {
  pedestrian: ["sidewalk", "sidewalk_bike"],
  bicycle: ["bike_lane", "sidewalk_bike", "roadway", "sidewalk"],
  escooter: ["bike_lane", "roadway", "sidewalk_bike", "sidewalk"],
  escooter_sidewalk: ["sidewalk_bike", "sidewalk", "bike_lane", "roadway"],
  delivery_robot: ["sidewalk", "sidewalk_bike", "bike_lane", "roadway"],
  car: ["roadway"],
  av_l4: ["roadway"],
};

/**
 * BehaviorAssumptions.violationZone が横断面にないときの代わりの候補（現実に多い逸脱）。
 * 許されていない区画を優先して選び、候補がすべて許されていれば、許された区画のうち次の区画を選ぶ（違反にはならない）。
 */
export const ZONE_DEVIATION: Record<Mobility, Zone[]> = {
  pedestrian: ["sidewalk_bike"],
  bicycle: ["sidewalk", "sidewalk_bike", "roadway"],
  escooter: ["sidewalk", "sidewalk_bike"],
  escooter_sidewalk: ["sidewalk", "sidewalk_bike"],
  delivery_robot: ["sidewalk_bike", "sidewalk"],
  car: [],
  av_l4: [],
};

/**
 * 丸の内の幹線道路（片側）を想定した「仮の」交通量 [台・人/時]。実測ではない。
 * 歩行者は両方向の合計で、半分ずつ両方向に歩く。キックボード 150/h は escooter にまとめて入れ、
 * 歩道モードで走る割合は BehaviorAssumptions.escooterSidewalkModeShare で分ける。
 */
export function defaultDemand(): Demand {
  const f = (flowPerHour: number, forwardShare = 1) => ({ flowPerHour, forwardShare });
  return {
    flows: {
      pedestrian: f(2800, 0.5),
      bicycle: f(300),
      escooter: f(150),
      escooter_sidewalk: f(0),
      delivery_robot: f(20),
      car: f(900),
      av_l4: f(100),
    },
  };
}

/**
 * 「仮の」行動の仮定（較正していない）。サーバや画面が BehaviorAssumptions を持たないときの初期値。
 * - 自転車の遵守率 0.7・違反は歩道: 移植元シナリオ A〜D の歩道走行割合（0.05〜0.6）の中ほど。
 * - キックボードの遵守率 0.8、歩道モードの割合 0.2。
 * - 車の遵守率 0.9（側方間隔の規定を守る割合）、速度超過 0.3。
 * - 配送ロボット・自動運転車は遠隔監視・システム制御なので遵守 1・超過 0。
 */
/** schema の z.record(Mobility, …) はすべてのキーを要求するので、足りない所を 0 で埋める */
export function shiftTable(partial: Partial<Record<Mobility, Partial<Record<Mobility, number>>>>): BehaviorAssumptions["demandShiftOnProhibition"] {
  const out = {} as BehaviorAssumptions["demandShiftOnProhibition"];
  for (const from of MOBILITIES) {
    const row = {} as Record<Mobility, number>;
    for (const to of MOBILITIES) row[to] = partial[from]?.[to] ?? 0;
    out[from] = row;
  }
  return out;
}

export function defaultBehavior(): BehaviorAssumptions {
  const b = (complianceRate: number, violationZone: Zone, speedingRate: number) => ({ complianceRate, violationZone, speedingRate });
  return {
    perMobility: {
      pedestrian: b(0.9, "sidewalk_bike", 0),
      bicycle: b(0.7, "sidewalk", 0.2),
      escooter: b(0.8, "sidewalk", 0.1),
      escooter_sidewalk: b(0.8, "sidewalk", 0),
      delivery_robot: b(1, "sidewalk", 0),
      car: b(0.9, "roadway", 0.3),
      av_l4: b(1, "roadway", 0),
    },
    escooterSidewalkModeShare: 0.2,
    // 仮定: キックボードが禁止されたら利用者の半分が自転車に移り、残りは区間を使わない（徒歩・鉄道など区間外へ）
    demandShiftOnProhibition: shiftTable({ escooter: { bicycle: 0.5 }, escooter_sidewalk: { bicycle: 0.5 } }),
    note: "@pls/sim の仮の既定値。較正していない",
  };
}

/**
 * 規則に従う人が、通ってよい区画の中から選ぶ重みの既定値（仮定。較正していない）。
 * 自転車: 東京都心では歩道通行が可能な所では歩道を選ぶ人が多いとされるため、歩道の重みを車道より大きくした。
 * 専用通行帯・通行指定部分があればそちらを優先する。値の根拠は notes を参照（実測で要調整）。
 */
export const DEFAULT_ZONE_WEIGHTS: Record<Mobility, Partial<Record<Zone, number>>> = {
  pedestrian: { sidewalk: 1, sidewalk_bike: 0.05 },
  bicycle: { bike_lane: 6, sidewalk_bike: 4, sidewalk: 3, roadway: 1 },
  escooter: { bike_lane: 6, roadway: 3, sidewalk_bike: 1, sidewalk: 0.5 },
  escooter_sidewalk: { sidewalk_bike: 4, sidewalk: 3, bike_lane: 1, roadway: 0.5 },
  delivery_robot: { sidewalk: 4, sidewalk_bike: 1, bike_lane: 0.1, roadway: 0.01 },
  car: { roadway: 1 },
  av_l4: { roadway: 1 },
};

// ---- 勾配と停止距離（2026-11-11。PLATEAU LOD3 の標高から出した縦断勾配と、角の見通しを計算に入れるため）----

/**
 * 縦断勾配 1% あたりの希望速度の変化 [km/h]（進む向きの上りを正とした勾配で使う）。
 * - 自転車: Parkin & Rotheram (2010) "Design speeds and acceleration characteristics of bicycle traffic for use in planning,
 *   design and appraisal", Transport Policy 17(5) の回帰（英国の通勤自転車の実測）: 下り 1% ごとに +0.86km/h、上り 1% ごとに −1.44km/h。
 * - 電動キックボード（車道・歩道モード）: 実測の係数が見当たらないため、自転車の値を流用（仮定）。モーターで上りの遅れは小さいとみなし、上りは半分（仮定）。
 * - 配送ロボット: 速度を制御して走るので、勾配の効きは小さいとした（仮定: 下り +0.2km/h・上り −0.2km/h、いずれも 1% あたり）。
 * 規則の速度の上限は、この後に掛かる（上限を守る人は下りでも上限を超えない）。
 */
export const GRADE_SPEED_KMH_PER_PCT: Partial<Record<Mobility, { down: number; up: number; source: string }>> = {
  bicycle: { down: 0.86, up: 1.44, source: "Parkin & Rotheram (2010) Transport Policy 17(5)" },
  escooter: { down: 0.86, up: 0.72, source: "仮定（自転車の値を流用し、上りは半分）" },
  escooter_sidewalk: { down: 0.86, up: 0.72, source: "仮定（自転車の値を流用し、上りは半分）" },
  delivery_robot: { down: 0.2, up: 0.2, source: "仮定（速度を制御するため小さく）" },
};
/** 勾配で変える勾配の大きさの上限 [%]（LOD3 の標高の誤差・アンダーパスの入口などで大きすぎる値が出るのを抑える。仮定） */
export const GRADE_CLAMP_PCT = 10;

/**
 * 進む向きの勾配 g [%]（上りが正）での希望速度 [m/s]。v0 は平らな所の希望速度。
 * 下がりすぎないよう、平らな所の 4 割を下限にする（仮定）。勾配の係数がない主体はそのまま。
 */
export function gradeSpeedMs(m: Mobility, v0: number, gradePct: number | undefined): number {
  const k = GRADE_SPEED_KMH_PER_PCT[m];
  if (!k || !gradePct) return v0;
  const g = Math.max(-GRADE_CLAMP_PCT, Math.min(GRADE_CLAMP_PCT, gradePct));
  const dv = g < 0 ? -g * k.down : -g * k.up;
  return Math.max(0.4 * v0, v0 + dv / 3.6);
}

/**
 * 停止距離の定数（2026-11-15 に反応時間の根拠を見直した。調べた文献は下の REACTION_TIME_EVIDENCE）。
 * - 自転車・キックボード: AASHTO "Guide for the Development of Bicycle Facilities"（2012, 4th ed.）の停止視距離の式
 *   S = V·t + V²/(2·9.81·(f + G))。摩擦係数 f = 0.16（濡れた路面の設計値）、G は進む向きの勾配（上りが正）。
 * - 反応時間 t（知覚と反応）は主体ごと。速さの帯では分けない。文献を調べた範囲では、反応時間は速さではなく
 *   「止まることを予期しているか」で変わる（予期していると約 1 秒短い）。角で人が急に出てくる場面は「予期していない」側。
 *   - 自転車 2.5 秒: AASHTO の設計値をそのまま使う。FHWA の実測（停止を予期した場面、n=130）は平均 0.9 秒・85% 値 1.3 秒で、
 *     予期していない場合の +1.0 秒（Johansson & Rumar）を足すと 2.3 秒。予期しない場面の路上実測（Martin ら 2025）は
 *     85% 値 約 0.84 秒で、2.5 秒を「控えめ（長め）」と結論している。よって 2.5 秒は長め側の設計値。
 *   - キックボード（車道・歩道モード）2.5 秒: 電動キックボードの反応時間の実測は見つからなかった（根拠が弱いので据え置き）。
 *     FHWA のキックスクーター（人力、n=14）は 85% 値 2.3 秒で、+1.0 秒すると 3.3 秒。2.5 秒はむしろ短めの可能性がある。
 *   - 配送ロボット: 実機の値がないため仮定（反応 1.0 秒・減速 1.5m/s²。センサーで自動的に止まる前提）。
 *   感度分析は 1.0〜2.5 秒（web/tools/calib/measure.ts --reaction。人が乗る主体だけを変える）。
 */
export interface StoppingParams { reactionS: number; friction?: number; decelMs2?: number; source: string; reactionSource: string }
export const STOPPING: Partial<Record<Mobility, StoppingParams>> = {
  bicycle: { reactionS: 2.5, friction: 0.16, source: "AASHTO Guide for the Development of Bicycle Facilities (2012)",
    reactionSource: "AASHTO (2012) の設計値。FHWA-HRT-04-103 の実測 85% 値 1.3 秒 + 予期しない分 1.0 秒 = 2.3 秒より長め" },
  escooter: { reactionS: 2.5, friction: 0.16, source: "AASHTO の自転車の値を流用（仮定）",
    reactionSource: "電動キックボードの実測なし。自転車の設計値を据え置き（FHWA-HRT-04-103 の人力キックスクーター 85% 値 2.3 秒）" },
  escooter_sidewalk: { reactionS: 2.5, friction: 0.16, source: "AASHTO の自転車の値を流用（仮定）",
    reactionSource: "同上（歩道モードの低い速さでも反応時間は変えない。速さで変わる根拠が見つからないため）" },
  delivery_robot: { reactionS: 1.0, decelMs2: 1.5, source: "仮定（実機の値ではない）", reactionSource: "仮定（センサーで止まる）" },
};

/**
 * 反応時間の文献（調べた値と出典）。
 * 値はすべて「知覚と反応」の時間 [秒]。expected = 停止を予期している場面。
 */
export const REACTION_TIME_EVIDENCE = [
  { who: "自転車", value: "設計値 2.5", note: "予期しない場面を含む設計値", source: "AASHTO Guide for the Development of Bicycle Facilities, 4th ed. (2012)" },
  { who: "自転車", value: "平均 0.9・85% 値 1.3（n=130）", note: "expected（STOP 標識が出ることを知らせた実験）", source: "FHWA-HRT-04-103 Characteristics of Emerging Road and Trail Users and Their Safety (2004) Table 14", url: "https://www.corada.com/documents/characteristics-road-trail-users-safety/stopping-distance" },
  { who: "人力キックスクーター", value: "平均 1.2・85% 値 2.3（n=14）", note: "expected", source: "同上 Table 14" },
  { who: "自動車（参考）", value: "予期しないと約 +1.0", note: "expected と unexpected の差", source: "Johansson & Rumar (1971)（FHWA-HRT-04-103 で引用）" },
  { who: "自転車", value: "85% 値 約 0.84", note: "unexpected（予期しない障害物）・路上の実測。著者は 2.5 秒を控えめ（長め）と結論", source: "Martin, Hassanpour & Bigazzi (2025) Cyclist perception–reaction time and stopping sight distance for unexpected hazards, J. Transp. Eng. Part A 151(6)（0.84 秒は arXiv:2606.23699 の引用で確認。原本は未入手）／Martin (2024) UBC 修士論文", url: "https://open.library.ubc.ca/collections/24/items/1.0441265" },
  { who: "電動キックボード", value: "反応時間の実測は見つからず（KFV 2020 は制動試験で反応 1.0 秒を仮定）", note: "", source: "KFV（オーストリア交通安全委員会）2020 の制動試験の報道", url: "https://etsc.eu/austrian-warnings-over-e-scooter-safety/" },
] as const;
const G_ACC = 9.81;

/**
 * 速さ v [m/s]・進む向きの勾配 g [%] での停止距離 [m]。停止距離の定数がない主体は 0。
 * reactionS を渡すと、人が乗る主体（自転車・キックボード）の反応時間をこの値にする（感度分析）。配送ロボットは変えない。
 */
export function stoppingDistanceM(m: Mobility, v: number, gradePct = 0, reactionS?: number): number {
  const p = STOPPING[m];
  if (!p || v <= 0) return 0;
  const G = Math.max(-GRADE_CLAMP_PCT, Math.min(GRADE_CLAMP_PCT, gradePct)) / 100;
  const decel = p.friction != null ? G_ACC * (p.friction + G) : (p.decelMs2 ?? 1.5) + G_ACC * G;
  const t = reactionS != null && p.friction != null ? reactionS : p.reactionS;
  return v * t + (v * v) / (2 * Math.max(0.2, decel));
}

/**
 * 角での出会い頭の数え方（通りのシミュレーション）。仮定。
 * 歩道を走る車両が区間の端の角に着いたとき、交わる通りの歩道を角へ向かって歩く人が、ぶつかる範囲（一辺 conflictZoneM の正方形）に
 * 同じ時に入る確率を 1 − exp(−λ·w) とする（λ: 角へ向かう歩行者の到着率、w = 範囲を歩行者が通る時間 + 車両が通る時間）。
 * 車両の停止距離が角の見通しより長いとき（見えてからでは止まれない）だけ「出会い頭」に数える。
 */
export const CORNER_CONFLICT = {
  conflictZoneM: 1.5,
  /** 交わる通りの歩行者のうち、角へ向かって歩く人の割合（両方向に半分ずつ） */
  towardShare: 0.5,
  pedSpeedMs: 1.34,
};
