// 道路 1 区間（両端がつながった輪）の 7 主体シミュレーション。
// 歩行者・自転車・キックボード・配送ロボットは社会力モデル、車と自動運転車は IDM（移植元: UnityProject/.../Sim/Simulation.cs）。
// DOM・Node 固有の API は使わない。乱数は Rng（シード付き）だけを使う。
import { METRIC_KEYS, MOBILITIES } from "@pls/schema";
import type { BehaviorAssumptions, Demand, MetricConfig, MetricKey, Mobility, RoadSection, RuleSpec, SimConfig, Zone } from "@pls/schema";
import { Rng } from "./rng.ts";
import { isResolved, resolveRules, type ResolvedMobility, type ResolvedRules } from "./rules.ts";
import type { CrossSectionZone } from "./crossSection.ts";
import {
  APPROACH_DECEL_MS2,
  CAR_DESIRED_RATIO,
  IDM_AV,
  IDM_HUMAN,
  MOBILITY_PARAMS,
  CORNER_CONFLICT,
  SIDEWALK_BEHAVIOR_FACTOR,
  ZONE_DEVIATION,
  ZONE_PREFERENCE,
  ZONE_REDRAW_RATE,
  defaultBehavior,
  gradeSpeedMs,
  stoppingDistanceM,
} from "./params.ts";
import { walkwayLos } from "./stats.ts";

/** 描画用の主体の状態。x は区間に沿った距離 [m]、y は建物側からの横位置 [m] */
export interface AgentView {
  id: number;
  mobility: Mobility;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 横方向の半幅 [m] */
  radius: number;
  /** 進行方向の長さ [m] */
  length: number;
  /** いま中心がある区画 */
  zone: Zone;
  /** その区画を通行することが規則に反しているか */
  violating: boolean;
}

/** 1 シード分の指標（換算済み）と、テスト・検証用の生の件数 */
export interface RawMetrics {
  metrics: Record<MetricKey, number>;
  perMobility: Partial<Record<Mobility, { speedKmh: number; speedRatio: number; count: number }>>;
  /** 組み合わせ別のヒヤリハット [件/時・100m] */
  conflictsByPair: Record<string, number>;
  /** 生の件数（集計期間中） */
  counts: {
    pedNearMiss: number;
    pedSevere: number;
    closePassSame: number;
    closePassAdjacent: number;
    /** 1m 未満の追い越しを、追い越した側の主体別に */
    closePassBy: { car: number; av_l4: number };
    microCarNearMiss: number;
    zoneSwitches: number;
    /** 区間の端の角に着いた、歩道側の車両の数（集計期間中） */
    cornerArrivals: number;
    /** そのうち停止距離が角の見通しより長かった数 */
    cornerCannotStop: number;
    /** 角での出会い頭（止まれないもの）の件数 */
    cornerConflicts: number;
  };
  /** 主体別に観測した最大速度 [km/h]（車は進行方向成分） */
  maxSpeedKmh: Partial<Record<Mobility, number>>;
  /** 歩道のサービス水準（1〜6）ごとの標本数（1 秒ごと） */
  losHistogram: number[];
  measuredS: number;
  warnings: string[];
  ignoredRules: string[];
}

interface Agent extends AgentView {
  m: number; // MOBILITIES の添字
  dir: number;
  /** 行動上の希望速度（規則で上限を掛ける前）[m/s] */
  desired0: number;
  /** 実際に目指す希望速度 [m/s] */
  desired: number;
  /** 規則どおりの区画を選んでいるか */
  compliant: boolean;
  /** 上限速度を守るか */
  obeysSpeed: boolean;
  chosen: Zone;
  lo: number;
  hi: number;
  targetY: number;
  noise: number;
  u: number;
  transit: boolean;
  lane: number;
  sidewalkSide: boolean;
  /** 最後に落ち着いた区画が歩道側か（zone_switches 用） */
  settledSide: boolean;
}

const PED = MOBILITIES.indexOf("pedestrian");
const CAR = MOBILITIES.indexOf("car");
const AV = MOBILITIES.indexOf("av_l4");
const ROBOT = MOBILITIES.indexOf("delivery_robot");
const ES_SW = MOBILITIES.indexOf("escooter_sidewalk");
const isCarIdx = (m: number) => m === CAR || m === AV;
/** マイクロモビリティ（自転車・キックボード） */
const isMicroIdx = (m: number) => m === 1 || m === 2 || m === 3;
/** 車両系（歩行者との接近を数える相手）: 自転車・キックボード・ロボット */
const isVehSocialIdx = (m: number) => m >= 1 && m <= 4;

const BIN_SIZE_M = 5;
const DENSITY_SEGMENT_M = 10;

export const DEFAULT_SIM_CONFIG: SimConfig = { dt: 0.05, warmUpS: 60, durationS: 600, seeds: 10, seedOffset: 1 };
/** 判定閾値の既定値（schema の MetricConfig の default と同じ。移植元と同じ値） */
export const DEFAULT_METRIC_CONFIG: MetricConfig = {
  nearMissTtcS: 1.0,
  severeClearanceM: 0.1,
  severeRelSpeedMS: 2.0,
  closePassM: 1.0,
  carNearMissM: 0.5,
  eventCooldownS: 10,
};

export function withDefaults(cfg: Partial<SimConfig> | undefined): SimConfig {
  return { ...DEFAULT_SIM_CONFIG, ...(cfg ?? {}) };
}
export function withMetricDefaults(cfg: Partial<MetricConfig> | undefined): MetricConfig {
  return { ...DEFAULT_METRIC_CONFIG, ...(cfg ?? {}) };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** 標本数の最も多い LOS（1〜6）。同数なら悪い方。標本がなければ 1 */
export function losMode(hist: number[]): number {
  let best = 0;
  for (let i = 1; i < hist.length; i++) if (hist[i] >= hist[best]) best = i;
  return hist[best] > 0 ? best + 1 : 1;
}

export class Simulation {
  readonly rules: ResolvedRules;
  readonly section: RoadSection;
  readonly config: SimConfig;
  readonly metricConfig: MetricConfig;
  readonly warnings: string[];

  private readonly rng: Rng;
  /** 角での出会い頭だけに使う乱数（本体の乱数の並びを変えないよう別にする） */
  private readonly cornerRng: Rng;
  private readonly L: number;
  private readonly list: Agent[] = [];
  private readonly road: Agent[] = []; // 歩行者以外
  private readonly cars: Agent[] = [];
  private readonly zoneBox: Partial<Record<Zone, CrossSectionZone>> = {};
  private readonly zonesSorted: CrossSectionZone[];
  private readonly curbY: number;
  private readonly roadway: CrossSectionZone;
  private readonly laneW: number;
  private readonly lanes: number;
  private readonly R: ResolvedMobility[];

  private readonly nBins: number;
  private readonly binW: number;
  private readonly bins: Agent[][];
  private readonly nb: Agent[] = [];
  private ax = new Float64Array(0);
  private ay = new Float64Array(0);

  private steps = 0;
  private readonly warmSteps: number;
  private readonly endSteps: number;
  private readonly densityEvery: number;

  // 同じ組を 10 秒に 1 回しか数えない（移植元と同じ）
  private readonly lastNear = new Map<number, number>();
  private readonly lastSevere = new Map<number, number>();
  private readonly lastPass = new Map<number, number>();
  private readonly lastCarNear = new Map<number, number>();

  // 集計
  private measuredS = 0;
  private pedNear = 0;
  private pedSevere = 0;
  private passSame = 0;
  private passAdj = 0;
  private passBy = { car: 0, av_l4: 0 };
  private microCarNear = 0;
  private switches = 0;
  private cornerArrivals = 0;
  private cornerCannotStop = 0;
  private cornerConflicts = 0;
  private vehTime = 0;
  private vioTime = 0;
  private readonly pairCounts = new Map<string, number>();
  private readonly spdSum = new Float64Array(MOBILITIES.length);
  private readonly ratioSum = new Float64Array(MOBILITIES.length);
  private readonly spdN = new Float64Array(MOBILITIES.length);
  private readonly spdMax = new Float64Array(MOBILITIES.length);
  private readonly countBy = new Float64Array(MOBILITIES.length);
  private densN = 0;
  private densMax = 0;
  private readonly losHist = [0, 0, 0, 0, 0, 0];
  private demandTotal = 0;
  private demandServed = 0;
  /** 規則と転換を当てた後の主体別の流量 [台/時] と前向きの割合（台数の補正に使う） */
  private flowM: number[] = [];
  private forwardM: number[] = [];
  private nextId = 0;
  /** ウォームアップ中に測る実速度（台数の補正用。監査 M-1） */
  private vAcc: number[] = MOBILITIES.map(() => 0);
  private vCnt: number[] = MOBILITIES.map(() => 0);
  private corrected = false;
  /** 集計中に区間に沿って進んだ距離の合計（実際に通れた量の計算用） */
  private passDist: number[] = MOBILITIES.map(() => 0);

  /**
   * @param rules RuleSpec（v2）か、resolveRules / makeResolvedRules で作った内部パラメータ（このときは behavior を使わない）
   * @param behavior 行動の仮定。null なら params.ts の defaultBehavior()（仮の値）
   */
  constructor(
    rules: RuleSpec | ResolvedRules,
    section: RoadSection,
    demand: Demand,
    behavior: BehaviorAssumptions | null,
    metricCfg: Partial<MetricConfig> | undefined,
    cfg: Partial<SimConfig> | undefined,
    seed: number,
  ) {
    const warn: string[] = [];
    if (isResolved(rules)) this.rules = rules;
    else {
      if (!behavior) warn.push("行動の仮定が渡されなかったため、仮の既定値（defaultBehavior）を使った");
      this.rules = resolveRules(rules, section, behavior ?? defaultBehavior());
    }
    this.section = section;
    this.config = withDefaults(cfg);
    this.metricConfig = withMetricDefaults(metricCfg);
    this.warnings = [...this.rules.warnings, ...warn];
    this.rng = new Rng(seed);
    this.cornerRng = new Rng((seed ^ 0x2545f491) | 0);
    this.L = section.lengthM;
    this.R = MOBILITIES.map((m) => this.rules.mobilities[m]);

    const cs = this.rules.crossSection;
    this.zonesSorted = [...cs].sort((a, b) => a.yMin - b.yMin);
    for (const z of this.zonesSorted) this.zoneBox[z.zone] = z;
    const rw = this.zoneBox.roadway;
    if (!rw) throw new Error("横断面に車道がない");
    this.roadway = rw;
    // 歩道側と車道側の境（縁石）。最初の bike_lane / roadway の始まり
    this.curbY = this.zonesSorted.find((z) => z.zone === "bike_lane" || z.zone === "roadway")!.yMin;
    this.lanes = this.rules.lanes;
    this.laneW = (rw.yMax - rw.yMin) / this.lanes;

    const dt = this.config.dt;
    this.warmSteps = Math.round(this.config.warmUpS / dt);
    this.endSteps = this.warmSteps + Math.round(this.config.durationS / dt);
    this.densityEvery = Math.max(1, Math.round(1 / dt));

    this.nBins = Math.max(1, Math.floor(this.L / BIN_SIZE_M));
    this.binW = this.L / this.nBins;
    this.bins = Array.from({ length: this.nBins }, () => []);

    this.spawn(demand);
  }

  get time(): number {
    return this.steps * this.config.dt;
  }
  get measuring(): boolean {
    return this.steps >= this.warmSteps;
  }
  get finished(): boolean {
    return this.steps >= this.endSteps;
  }
  get agents(): readonly AgentView[] {
    return this.list;
  }

  // ---------- 生成 ----------

  private laneCenter(l: number): number {
    return this.roadway.yMin + this.laneW * (l + 0.5);
  }

  private zoneAt(y: number): Zone {
    const zs = this.zonesSorted;
    for (let i = 0; i < zs.length; i++) if (y < zs[i].yMax) return zs[i].zone;
    return zs[zs.length - 1].zone;
  }

  /** 規則に従うか否かに応じて区画を選ぶ。選べる区画がなければ null */
  private chooseZone(m: number, compliant: boolean): Zone | null {
    const R = this.R[m];
    const pref = ZONE_PREFERENCE[MOBILITIES[m]].filter((z) => this.zoneBox[z]);
    if (pref.length === 0) return null;
    const legal = pref.find((z) => R.allowed[z]) ?? pref[0];
    if (compliant) {
      // 規則に従う人は、通ってよい区画の中から行動の仮定の重みで選ぶ（歩道を許せば歩道を選ぶ人が増える）
      const cand = pref.filter((z) => R.allowed[z] && R.zoneWeights[z] > 0);
      const total = cand.reduce((s, z) => s + R.zoneWeights[z], 0);
      if (total <= 0) return legal;
      let u = this.rng.next() * total;
      for (const z of cand) { u -= R.zoneWeights[z]; if (u <= 0) return z; }
      return cand[cand.length - 1];
    }
    // 規則に従わない人は行動の仮定の violationZone へ（そこが許されていれば結果として違反にはならない）。
    // 横断面になければ ZONE_DEVIATION の順で代わりを選ぶ
    if (R.violationZone && this.zoneBox[R.violationZone]) return R.violationZone;
    const dev = ZONE_DEVIATION[MOBILITIES[m]].filter((z) => this.zoneBox[z] && z !== legal);
    return dev.find((z) => !R.allowed[z]) ?? dev[0] ?? legal;
  }

  /** 区画の中で動ける横方向の範囲と、目標の横位置 */
  private rangeIn(a: Agent, z: Zone): [number, number, number] {
    const box = this.zoneBox[z]!;
    const r = a.radius;
    let lo = box.yMin + r;
    let hi = box.yMax - r;
    let t: number;
    const pos = this.R[a.m].position[z];
    if (a.m === PED) {
      t = lo + a.u * (hi - lo);
    } else if (z === "roadway") {
      // 車道は左端に寄って走る（position によらない）。追い越しのためによけるのは左の車線（最大 2.5m）の中だけ
      hi = box.yMin + Math.min(this.laneW, 2.5) - r;
      t = box.yMin + 0.5 + a.noise;
    } else if (pos === "left_edge") {
      t = box.yMin + 0.5 + a.noise;
    } else if (pos === "roadway_side" || (z === "sidewalk" && a.m !== ROBOT)) {
      t = box.yMax - 0.6 + a.noise; // 歩道を走る車両系は車道寄り（移植元と同じ）
    } else {
      t = (box.yMin + box.yMax) / 2 + a.noise;
    }
    if (hi < lo) lo = hi = (box.yMin + box.yMax) / 2;
    return [lo, hi, clamp(t, lo, hi)];
  }

  private assignZone(a: Agent, z: Zone, initial: boolean) {
    const [lo, hi, t] = this.rangeIn(a, z);
    a.chosen = z;
    a.targetY = t;
    if (initial) {
      a.lo = lo;
      a.hi = hi;
      a.transit = false;
    } else {
      // 移る途中は、今の範囲と新しい範囲をまたいで動ける
      a.lo = Math.min(lo, a.y);
      a.hi = Math.max(hi, a.y);
      a.transit = true;
    }
  }

  private capNow(a: Agent): number {
    if (!a.obeysSpeed) return Infinity;
    const R = this.R[a.m];
    // その区画を通ってはいけない人（規則に反して走っている人）は、その区画の速度の規則にも従わないとみなす（監査 v4 重大 2）
    if (!R.allowed[a.zone]) return R.vehicleCapMs;
    return Math.min(R.vehicleCapMs, R.zoneCapMs[a.zone], this.approachCap(a, R));
  }

  /**
   * 交差点の手前の速さの規定（cornerApproach）。区間の向きに進んだ先に角（endCorner）がある通りで、歩道側の車両系が
   * 角の手前 approachDistM メートル以内にいる間は approachCapMs まで。その手前からは減速度 APPROACH_DECEL_MS2 で滑らかに落とす
   * （範囲の入口で上限の速さになる）。規定がなければ Infinity（以前と同じ）。乱数は使わない。
   */
  private approachCap(a: Agent, R: ResolvedMobility): number {
    const cap = R.approachCapMs[a.zone];
    if (!(cap < Infinity) || !this.section.endCorner || !a.sidewalkSide || !isVehSocialIdx(a.m)) return Infinity;
    const toZone = this.L - R.approachDistM[a.zone] - a.x; // 範囲の入口までの距離（負なら範囲の中）
    return toZone <= 0 ? cap : Math.sqrt(cap * cap + 2 * APPROACH_DECEL_MS2 * toZone);
  }

  private makeAgent(m: number, id: number): Agent {
    const p = MOBILITY_PARAMS[MOBILITIES[m]];
    const [mean, sd, lo, hi] = p.speed;
    let desired0 = clamp(this.rng.normal(mean, sd), lo, hi);
    // 縦断勾配（PLATEAU LOD3 の標高から）: 車両系は区間の向きにだけ進むので、区間の向きの勾配で希望速度を変える。乱数は使わない
    if (isVehSocialIdx(m) && this.section.gradePct) desired0 = gradeSpeedMs(MOBILITIES[m], desired0, this.section.gradePct);
    return {
      id, m, mobility: MOBILITIES[m], x: 0, y: 0, vx: 0, vy: 0,
      radius: p.radius, length: p.length, zone: "sidewalk", violating: false,
      dir: 1, desired0, desired: desired0, compliant: true, obeysSpeed: true, chosen: "sidewalk",
      lo: 0, hi: 0, targetY: 0, noise: 0, u: 0.5, transit: false, lane: 0, sidewalkSide: true, settledSide: true,
    };
  }

  /**
   * 需要を主体別の流量にする: キックボードを歩道モードに分け、禁止された主体の需要を行動の仮定に従って移す。
   * 区間を通れた需要の割合（served_demand_ratio）もここで決まる。
   */
  private flowsAfterRules(demand: Demand): { flow: number[]; forward: number[] } {
    const flow = MOBILITIES.map((m) => demand.flows[m]?.flowPerHour ?? 0);
    const forward = MOBILITIES.map((m) => demand.flows[m]?.forwardShare ?? 1);
    const ES = MOBILITIES.indexOf("escooter");
    const total = flow.reduce((s, x) => s + x, 0);
    // キックボードの利用者（escooter + escooter_sidewalk）を歩道モードの割合で分け直す
    const kick = flow[ES] + flow[ES_SW];
    flow[ES_SW] = kick * this.rules.escooterSidewalkModeShare;
    flow[ES] = kick - flow[ES_SW];
    const shifted = [...flow];
    // 監査 M-2: 横断面の中に通ってよい区画が 1 つもない主体は、禁止（status prohibited）と同じに扱う
    const blocked = MOBILITIES.map((_, m) => this.R[m].present && flow[m] > 0 &&
      !ZONE_PREFERENCE[MOBILITIES[m]].some((z) => this.zoneBox[z] && this.R[m].allowed[z]));
    blocked.forEach((b, m) => { if (b) this.warnings.push(`${MOBILITIES[m]} は横断面のどの区画も通れない規則なので、禁止と同じに扱い、需要を仮定どおりに移した`); });
    for (let m = 0; m < MOBILITIES.length; m++) {
      if ((this.R[m].present && !blocked[m]) || flow[m] <= 0) continue;
      shifted[m] = 0;
      const to = this.rules.demandShift[MOBILITIES[m]] ?? {};
      for (const [t, share] of Object.entries(to)) {
        const ti = MOBILITIES.indexOf(t as Mobility);
        if (ti >= 0 && this.R[ti].present && !blocked[ti]) shifted[ti] += flow[m] * (share ?? 0);
      }
    }
    for (let m = 0; m < MOBILITIES.length; m++) {
      if (shifted[m] > 0 && this.chooseZone(m, true) === null) {
        this.warnings.push(`${MOBILITIES[m]} が通れる区画が横断面にないため出さない`);
        shifted[m] = 0;
      }
      if (!isCarIdx(m) && m !== PED && forward[m] < 1 && shifted[m] > 0) {
        this.warnings.push(`${MOBILITIES[m]} の逆向き（forwardShare<1）は扱わず、全員を区間の向きに進ませた`);
      }
    }
    this.demandTotal = total;
    this.demandServed = shifted.reduce((s, x) => s + x, 0);
    return { flow: shifted, forward };
  }

  /** 歩行者・自転車・キックボード・ロボットの 1 体を、区画を選んで区間のどこかに置く */
  private placeMicro(a: Agent, forwardShare: number) {
    const p = MOBILITY_PARAMS[MOBILITIES[a.m]];
    const R = this.R[a.m];
    if (p.bidirectional) a.dir = this.rng.next() < forwardShare ? 1 : -1;
    a.noise = this.rng.uniform(-0.2, 0.2);
    a.u = this.rng.next();
    a.compliant = this.rng.next() < R.compliance;
    a.obeysSpeed = this.rng.next() >= R.speedingRate;
    a.x = this.rng.uniform(0, this.L);
    const z = this.chooseZone(a.m, a.compliant)!;
    this.assignZone(a, z, true);
    a.y = a.targetY;
    a.zone = this.zoneAt(a.y);
    a.violating = !R.allowed[a.zone];
    a.sidewalkSide = a.settledSide = a.y < this.curbY;
    a.vx = a.dir * Math.min(a.desired, this.capNow(a));
  }

  /**
   * 監査 M-1: 区間の上の台数を希望速度で決めると、詰まって遅くなったとき実際に通る量が需要より減り、接近の件数が小さく出る。
   * ウォームアップの途中で主体ごとの実速度を測り、「台数 = 流量 × 長さ ÷ 実速度」になるよう 1 回だけ台数を足す（最大で初めの 4 倍）。
   */
  private correctDensity() {
    this.corrected = true;
    let added = false;
    for (let m = 0; m < MOBILITIES.length; m++) {
      if (isCarIdx(m) || !(this.flowM[m] > 0) || !this.countBy[m] || this.vCnt[m] === 0) continue;
      const vAct = Math.max(0.2, this.vAcc[m] / this.vCnt[m]);
      const target = Math.min((this.flowM[m] / 3600) * (this.L / vAct), 4 * this.countBy[m]);
      const add = this.rng.roundStochastic(target) - this.countBy[m];
      if (add <= 0) continue;
      for (let k = 0; k < add; k++) {
        const a = this.makeAgent(m, this.nextId++);
        this.placeMicro(a, this.forwardM[m]);
        this.list.push(a);
        if (a.m !== PED) this.road.push(a);
      }
      this.warnings.push(`${MOBILITIES[m]} の台数を実速度（${(vAct * 3.6).toFixed(1)}km/h）に合わせて ${this.countBy[m]} → ${this.countBy[m] + add} に補正した`);
      this.countBy[m] += add;
      added = true;
    }
    if (added) {
      this.list.sort((p, q) => p.id - q.id);
      this.ax = new Float64Array(this.list.length);
      this.ay = new Float64Array(this.list.length);
    }
  }

  private spawn(demand: Demand) {
    const L = this.L;
    let id = 0;
    const carList: Agent[] = [];
    const { flow: flows, forward } = this.flowsAfterRules(demand);
    this.flowM = flows;
    this.forwardM = forward;
    const limit = this.rules.speedLimitMs;
    for (let m = 0; m < MOBILITIES.length; m++) {
      const R = this.R[m];
      const flow = flows[m];
      if (!R.present || flow <= 0) continue;
      const p = MOBILITY_PARAMS[MOBILITIES[m]];
      const carCap = Math.min(R.vehicleCapMs, R.zoneCapMs.roadway, limit);
      const vRef = m === AV ? carCap : m === CAR ? limit : p.speed[0];
      // 輪の上の台数 = 密度 × 長さ = 流量 / 速度 × 長さ（小数部は確率で丸める）
      const n = this.rng.roundStochastic((flow / 3600) * (L / vRef));
      for (let k = 0; k < n; k++) {
        const a = this.makeAgent(m, id++);
        if (isCarIdx(m)) {
          if (m === AV) {
            // 自動運転車: 規則の最高速度（区間の規制速度・車体・区画の上限の最小）ちょうどを目標にする
            a.compliant = true;
            a.obeysSpeed = true;
            a.desired0 = a.desired = carCap;
          } else {
            const [mu, sd, lo, hi] = CAR_DESIRED_RATIO;
            a.desired0 = a.desired = limit * clamp(this.rng.normal(mu, sd), lo, hi);
            a.compliant = this.rng.next() < R.compliance; // 側方間隔の規定を守るか
            a.obeysSpeed = this.rng.next() >= R.speedingRate;
            if (a.obeysSpeed) a.desired = Math.min(a.desired0, carCap);
          }
          a.chosen = a.zone = "roadway";
          a.violating = !R.allowed.roadway;
          a.sidewalkSide = a.settledSide = false;
          carList.push(a);
        } else {
          this.placeMicro(a, forward[m]);
          this.list.push(a);
          if (a.m !== PED) this.road.push(a);
        }
      }
    }
    // 車はまとめて等間隔に並べ、車線に順に割り当てる
    const rw = this.roadway;
    for (let i = 0; i < carList.length; i++) {
      const a = carList[i];
      a.lane = i % this.lanes;
      a.x = (L * i) / carList.length;
      a.y = a.targetY = this.laneCenter(a.lane);
      a.lo = rw.yMin + a.radius;
      a.hi = Math.max(a.lo, rw.yMax - a.radius);
      a.vx = a.desired;
      this.list.push(a);
      this.road.push(a);
      this.cars.push(a);
    }
    this.list.sort((p, q) => p.id - q.id);
    this.ax = new Float64Array(this.list.length);
    this.ay = new Float64Array(this.list.length);
    for (const a of this.list) this.countBy[a.m]++;
    this.nextId = id;
  }

  // ---------- 近傍 ----------

  private wrapDx(dx: number): number {
    const h = this.L * 0.5;
    if (dx > h) return dx - this.L;
    if (dx < -h) return dx + this.L;
    return dx;
  }

  private binOf(x: number): number {
    const b = Math.floor(x / this.binW);
    return ((b % this.nBins) + this.nBins) % this.nBins;
  }

  private rebuildBins() {
    for (const b of this.bins) b.length = 0;
    for (const a of this.list) this.bins[this.binOf(a.x)].push(a);
  }

  /** 近傍を this.nb に集めて件数を返す */
  private neighbors(a: Agent, range: number): number {
    const nb = this.nb;
    nb.length = 0;
    const n = this.nBins;
    if (2 * range + 1 >= n) {
      for (const b of this.list) if (b !== a) nb.push(b);
      return nb.length;
    }
    const c = this.binOf(a.x);
    for (let k = -range; k <= range; k++) {
      const list = this.bins[(((c + k) % n) + n) % n];
      for (let i = 0; i < list.length; i++) if (list[i] !== a) nb.push(list[i]);
    }
    return nb.length;
  }

  /** a から b（車なら車体の最も近い点）へのベクトル */
  private delta(a: Agent, b: Agent): [number, number] {
    let dx = this.wrapDx(b.x - a.x);
    const dy = b.y - a.y;
    const h = isCarIdx(b.m) ? b.length * 0.5 : isCarIdx(a.m) ? a.length * 0.5 : 0;
    if (h > 0) dx = dx > h ? dx - h : dx < -h ? dx + h : 0;
    return [dx, dy];
  }

  // ---------- 1 ステップ ----------

  step(): void {
    if (this.finished) return;
    const dt = this.config.dt;
    this.rebuildBins();

    // 区画の選び直し（歩道⇔車道の行き来）。規則に従う割合は compliance のまま保たれる
    for (const a of this.list) {
      if (isCarIdx(a.m)) continue;
      if (this.rng.next() < ZONE_REDRAW_RATE * dt) {
        a.compliant = this.rng.next() < this.R[a.m].compliance;
        const z = this.chooseZone(a.m, a.compliant)!;
        if (z !== a.chosen) this.assignZone(a, z, false);
      }
    }

    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.m === PED) this.pedForce(a, i);
      else if (isCarIdx(a.m)) this.carForce(a, i, dt);
      else this.vehForce(a, i);
    }

    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      a.vx += this.ax[i] * dt;
      a.vy += this.ay[i] * dt;
      if (isCarIdx(a.m)) {
        const vmax = a.m === AV ? a.desired : a.desired * 1.1;
        if (a.vx > vmax) a.vx = vmax;
        if (a.vx < 0) a.vx = 0;
      } else {
        const vmax = Math.min(a.desired * 1.3, this.capNow(a));
        const s = Math.hypot(a.vx, a.vy);
        if (s > vmax) {
          a.vx *= vmax / s;
          a.vy *= vmax / s;
        }
      }
      a.x += a.vx * dt;
      a.y += a.vy * dt;
      // 区間の端（x = 長さ）を越えた歩道側の車両は、その先の角で交わる通りの歩行者と出会うかを数える
      if (a.x >= this.L && this.section.endCorner && this.steps >= this.warmSteps && isVehSocialIdx(a.m) && a.sidewalkSide) this.cornerArrival(a);
      a.x = ((a.x % this.L) + this.L) % this.L;
      if (a.y < a.lo) {
        a.y = a.lo;
        if (a.vy < 0) a.vy = 0;
      }
      if (a.y > a.hi) {
        a.y = a.hi;
        if (a.vy > 0) a.vy = 0;
      }
      if (a.transit && Math.abs(a.y - a.targetY) < 0.2) {
        const [lo, hi] = this.rangeIn(a, a.chosen);
        a.lo = lo;
        a.hi = hi;
        a.y = clamp(a.y, lo, hi);
        a.transit = false;
        // 歩道⇔車道の行き来は、移り終えた時点で歩道側と車道側が入れ替わっていれば 1 回と数える
        const side = this.zoneBox[a.chosen]!.yMax <= this.curbY;
        if (side !== a.settledSide) {
          if (this.steps >= this.warmSteps && a.m !== PED) this.switches++;
          a.settledSide = side;
        }
      }
      if (!isCarIdx(a.m)) {
        a.zone = this.zoneAt(a.y);
        a.violating = !this.R[a.m].allowed[a.zone];
        // 縁石のどちら側にいるか（相互作用の相手を分ける）。縁石の上でばたつかないよう ±5cm の不感帯を置く
        if (a.y < this.curbY - 0.05) a.sidewalkSide = true;
        else if (a.y > this.curbY + 0.05) a.sidewalkSide = false;
      }
    }

    // ウォームアップの 35〜75% の間に実速度を測り、75% の時点で台数を補正する
    const correctAt = Math.floor(this.warmSteps * 0.75);
    if (!this.corrected && this.warmSteps >= 20) {
      if (this.steps >= Math.floor(this.warmSteps * 0.35) && this.steps < correctAt) {
        for (const a of list) if (!isCarIdx(a.m)) { this.vAcc[a.m] += Math.abs(a.vx); this.vCnt[a.m]++; }
      } else if (this.steps >= correctAt) this.correctDensity();
    }
    if (this.steps >= this.warmSteps) for (const a of list) this.passDist[a.m] += Math.abs(a.vx) * dt;

    this.steps++;
    if (this.steps > this.warmSteps) this.measure(dt);
  }

  /**
   * 角に着いた車両 1 台。停止距離（速さ・勾配から）が角の見通しより長ければ、見えてからでは止まれない。
   * そのとき交わる通りの歩行者が同じ時にぶつかる範囲に入る確率で、出会い頭に数える（params.ts の CORNER_CONFLICT）。
   * 乱数は、止まれるかどうかによらず 1 回引く（改正前後で引く回数の差を小さくする）。
   */
  private cornerArrival(a: Agent) {
    const c = this.section.endCorner!;
    const v = Math.max(0.1, Math.abs(a.vx));
    const u = this.cornerRng.next();
    this.cornerArrivals++;
    if (stoppingDistanceM(a.mobility, v, this.section.gradePct ?? 0, this.config.reactionS) <= c.sightM) return;
    this.cornerCannotStop++;
    const K = CORNER_CONFLICT;
    const lambda = (c.crossPedPerHour * K.towardShare) / 3600;
    const w = K.conflictZoneM / K.pedSpeedMs + K.conflictZoneM / v;
    if (u < 1 - Math.exp(-lambda * w)) this.cornerConflicts++;
  }

  private socialForce(a: Agent, b: Agent, strength: number, range: number, lambda: number, i: number) {
    const [dx, dy] = this.delta(a, b);
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 1e-4 || d > 6) return;
    const nx = -dx / d;
    const ny = -dy / d;
    const cosPhi = -nx * a.dir;
    const w = lambda + (1 - lambda) * (1 + cosPhi) * 0.5;
    const f = strength * Math.exp((a.radius + b.radius - d) / range) * w;
    this.ax[i] += f * nx;
    this.ay[i] += f * ny;
  }

  private pedForce(a: Agent, i: number) {
    const tau = 0.5;
    const vyDes = clamp(1.0 * (a.targetY - a.y), -0.5, 0.5);
    this.ax[i] = (a.dir * a.desired - a.vx) / tau;
    this.ay[i] = (vyDes - a.vy) / tau;
    const n = this.neighbors(a, 1);
    for (let k = 0; k < n; k++) {
      const b = this.nb[k];
      if (a.sidewalkSide !== b.sidewalkSide) continue; // 縁石の向こう側とは関わらない
      if (isCarIdx(b.m)) continue;
      if (b.m === PED) this.socialForce(a, b, 2.0, 0.3, 0.3, i);
      else this.socialForce(a, b, 4.0, 0.6, 0.3, i);
    }
    // 区画の端（建物・自転車通行部分などの境界）からの押し返し
    const r = a.radius;
    this.ay[i] += 2 * Math.exp((r - (a.y - (a.lo - r))) / 0.2);
    this.ay[i] -= 2 * Math.exp((r - (a.hi + r - a.y)) / 0.2);
  }

  /** 自転車・キックボード・配送ロボット */
  private vehForce(a: Agent, i: number) {
    const tau = 0.6;
    let v0 = a.desired;
    if (a.zone === "sidewalk" && a.m !== ROBOT && a.m !== ES_SW) v0 *= SIDEWALK_BEHAVIOR_FACTOR;
    v0 = Math.min(v0, this.capNow(a));

    // 歩行者への義務（妨げない・徐行・一時停止）がある区画では、規則どおりの人は歩行者に道を譲る。ロボットは常に譲る
    const yields = a.m === ROBOT || (a.compliant && this.R[a.m].yieldIn[a.zone]);

    // 前が詰まっていたら減速する
    let gap = Infinity;
    let pedGap = Infinity;
    let blockerDy = 0;
    let blockerY = 0;
    let blockerR = 0;
    let alongside = false;
    let n = this.neighbors(a, 2);
    for (let k = 0; k < n; k++) {
      const b = this.nb[k];
      if (a.sidewalkSide !== b.sidewalkSide) continue; // 縁石の向こう側とは関わらない
      const [dx, dy] = this.delta(a, b);
      const ahead = dx * a.dir;
      // 横に並んで追い越している最中は、元の横位置へ戻らない
      if (ahead > -(a.radius + b.radius + 1.0) && ahead <= 0.5 && Math.abs(dy) < a.radius + b.radius + 0.5) alongside = true;
      if (ahead <= 0 || ahead > 8) continue;
      if (Math.abs(dy) > a.radius + b.radius + 0.15) continue;
      const g = ahead - a.radius - (isCarIdx(b.m) ? 0 : b.radius);
      if (g < gap) {
        gap = g;
        blockerDy = dy;
        blockerY = b.y;
        blockerR = b.radius;
      }
      if (b.m === PED && g < pedGap) pedGap = g;
    }
    let vDes = Math.min(v0, Math.max(0.5, gap / 1.0));
    // 歩行者優先: 歩行者の前では車間 1.5 秒で減速し、ロボットは止まって道を譲る
    if (yields && pedGap < Infinity) {
      vDes = Math.min(vDes, Math.max(a.m === ROBOT ? 0 : 0.2, (pedGap - 0.3) / 1.5));
    }

    // 前がふさがっていたら、範囲の中ですき間のある側へ、前の主体と重ならない横位置までよける
    // （移植元は 0.8m ずらすだけで、判定幅 r+r+0.3 を超えられず追い越せないことがあったので直した）
    let targetY = alongside ? a.y : a.targetY;
    if (gap < 4) {
      const off = a.radius + blockerR + 0.3;
      let side = blockerDy > 0 ? -1 : 1;
      if (blockerY + side * off > a.hi) side = -1;
      if (blockerY + side * off < a.lo) side = 1;
      targetY = clamp(blockerY + side * off, a.lo, a.hi);
    }
    const vyDes = clamp(1.5 * (targetY - a.y), -1, 1);
    this.ax[i] = (a.dir * vDes - a.vx) / tau;
    this.ay[i] = (vyDes - a.vy) / tau;

    n = this.neighbors(a, 1);
    for (let k = 0; k < n; k++) {
      const b = this.nb[k];
      if (a.sidewalkSide !== b.sidewalkSide) continue; // 縁石の向こう側とは関わらない
      if (isCarIdx(b.m)) this.socialForce(a, b, 3.0, 0.5, 0.2, i);
      else if (b.m === PED && a.m === ROBOT) this.socialForce(a, b, 3.0, 0.5, 0.2, i);
      else this.socialForce(a, b, 1.5, 0.4, 0.2, i);
    }
  }

  private laneFree(a: Agent, lane: number): boolean {
    const c = this.laneCenter(lane);
    for (const b of this.cars) {
      if (b === a) continue;
      if (b.lane !== lane && Math.abs(b.y - c) >= this.laneW * 0.5) continue;
      const dx = this.wrapDx(b.x - a.x);
      if (dx > -12 && dx < 20) return false;
    }
    return true;
  }

  private carForce(a: Agent, i: number, dt: number) {
    const P = a.m === AV ? IDM_AV : IDM_HUMAN;
    const v = a.vx;
    const cp = this.rules.carPassing;
    // 自動運転車は必ず、人の車は compliance の割合で、規則の側方間隔を守る
    const reqAll = a.compliant && cp.minLateralClearanceM !== null ? cp.minLateralClearanceM : null;
    const laneC = this.laneCenter(a.lane);
    const maxShift = Math.max(0, this.laneW / 2 - a.radius - 0.1);
    let gap = Infinity;
    let vLead = 0;
    let vCap = a.desired;
    let dodge = 0;
    let wantChange = false;
    let microNear = false;
    let stuckBehindMicro = false;

    for (const b of this.road) {
      if (b === a) continue;
      const dx = this.wrapDx(b.x - a.x);
      if (isCarIdx(b.m)) {
        if (dx > 0 && dx < 100 && Math.abs(b.y - a.y) - a.radius - b.radius < 0.3) {
          const g = dx - a.length / 2 - b.length / 2;
          if (g < gap) {
            gap = g;
            vLead = b.vx;
          }
        }
        continue;
      }
      if (b.y < this.curbY) continue; // 歩道上の主体は車と関わらない
      const dy = a.y - b.y; // 正なら b は車の左（歩道側）
      const clearance = Math.abs(dy) - a.radius - b.radius;
      const g = dx - a.length / 2 - b.radius;
      if (dx > 0 && dx < 100 && clearance < 0.3 && g < gap) {
        gap = g;
        vLead = b.vx;
        if (g < 30 && b.vx < a.desired - 2) stuckBehindMicro = true;
      }
      if (dx > -10 && dx < 40) microNear = true;
      if (dx < -(a.length / 2 + b.radius + 1) || dx > 30 || dy <= 0) continue;
      const req = reqAll !== null && cp.appliesTo.includes(b.mobility) ? reqAll : null;

      if (req === null) {
        // 規定なし（または守らない人）: 移植元の行動。車線の中で右に寄り、近ければ減速する
        if (dx > -6 && dx < 12) {
          dodge = Math.max(dodge, 1.0 - clearance);
          if (clearance >= 0.3 && clearance < 1.5) vCap = Math.min(vCap, Math.max(b.vx + 1, 3 + 8 * clearance));
        }
      } else {
        const gapAtCenter = laneC - b.y - a.radius - b.radius;
        if (gapAtCenter + maxShift >= req) {
          dodge = Math.max(dodge, req - gapAtCenter + 0.05);
        } else {
          dodge = maxShift;
          if (this.lanes > 1 && a.lane < this.lanes - 1 && this.laneFree(a, a.lane + 1)) {
            wantChange = true;
          } else if (cp.slowWhenCloseMs !== null && a.m !== AV) {
            // 間隔が取れないときは規則の速度まで落として通る（人の車で規則を守る場合）
            if (dx < 12) vCap = Math.min(vCap, cp.slowWhenCloseMs);
          } else if (g > 0) {
            // 間隔が取れないなら追い越さずに後ろにつく（自動運転車は常にこちら）
            if (g < gap) {
              gap = g;
              vLead = b.vx;
            }
          } else {
            // すでに横に並んでいたら下がる
            vCap = Math.min(vCap, Math.max(0, b.vx - 1));
          }
        }
      }
    }

    // 遅い自転車等の後ろにつかえたら、右の車線が空いていれば移る（規則の有無によらない）
    if (!wantChange && stuckBehindMicro && this.lanes > 1 && a.lane < this.lanes - 1 && this.laneFree(a, a.lane + 1)) wantChange = true;
    if (wantChange) {
      a.lane++;
    } else if (a.lane > 0 && !microNear && this.rng.next() < dt / 20 && this.laneFree(a, a.lane - 1)) {
      a.lane--; // 自転車等がいなければ左の車線へ戻る（仮定: 平均 20 秒に 1 回試みる）
    }

    let accel = P.a * (1 - Math.pow(v / a.desired, 4));
    if (gap < Infinity) {
      const sStar = P.s0 + Math.max(0, v * P.T + (v * (v - vLead)) / (2 * Math.sqrt(P.a * P.b)));
      const s = Math.max(gap, 0.1);
      accel -= P.a * (sStar / s) * (sStar / s);
    }
    if (v > vCap) accel = Math.min(accel, (vCap - v) / 1.0);
    this.ax[i] = Math.max(accel, -8);

    const yDes = this.laneCenter(a.lane) + Math.min(Math.max(0, dodge), maxShift);
    a.targetY = yDes;
    const vyDes = clamp(1.0 * (yDes - a.y), -0.8, 0.8);
    this.ay[i] = (vyDes - a.vy) / 0.5;
  }

  // ---------- 集計 ----------

  private countOnce(last: Map<number, number>, key: number): boolean {
    const t = last.get(key);
    const now = this.time;
    if (t !== undefined && now - t < this.metricConfig.eventCooldownS) return false;
    last.set(key, now);
    return true;
  }

  private addPair(ma: number, mb: number) {
    const [p, q] = ma <= mb ? [ma, mb] : [mb, ma];
    const key = `${MOBILITIES[p]}|${MOBILITIES[q]}`;
    this.pairCounts.set(key, (this.pairCounts.get(key) ?? 0) + 1);
  }

  /** 移るべき帯の y 範囲（車道なら車線、それ以外は区画） */
  private bandOf(b: Agent): [number, number] {
    if (b.zone === "roadway") {
      const l = clamp(Math.floor((b.y - this.roadway.yMin) / this.laneW), 0, this.lanes - 1);
      return [this.roadway.yMin + l * this.laneW, this.roadway.yMin + (l + 1) * this.laneW];
    }
    const box = this.zoneBox[b.zone]!;
    return [box.yMin, box.yMax];
  }

  private measure(dt: number) {
    const mc = this.metricConfig;
    this.measuredS += dt;
    const list = this.list;
    for (const a of list) {
      const speed = a.m === PED ? a.vx * a.dir : isCarIdx(a.m) ? a.vx : Math.hypot(a.vx, a.vy);
      this.spdSum[a.m] += speed;
      this.ratioSum[a.m] += speed / a.desired0;
      this.spdN[a.m]++;
      if (speed > this.spdMax[a.m]) this.spdMax[a.m] = speed;
      if (isVehSocialIdx(a.m)) {
        this.vehTime += dt;
        if (a.violating) this.vioTime += dt;
      }
    }

    // 社会力系どうしの接近（歩行者どうしは数えない）
    for (const a of list) {
      if (isCarIdx(a.m)) continue;
      const n = this.neighbors(a, 1);
      for (let k = 0; k < n; k++) {
        const b = this.nb[k];
      if (a.sidewalkSide !== b.sidewalkSide) continue; // 縁石の向こう側とは関わらない
        if (b.id <= a.id || isCarIdx(b.m)) continue;
        if (a.m === PED && b.m === PED) continue;
        const [dx, dy] = this.delta(a, b);
        const rvx = a.vx - b.vx;
        const rvy = a.vy - b.vy;
        const w2 = rvx * rvx + rvy * rvy;
        const relV = Math.sqrt(w2);
        const key = a.id * 100000 + b.id;
        const pedPair = (a.m === PED && isVehSocialIdx(b.m)) || (b.m === PED && isVehSocialIdx(a.m));
        // ヒヤリハット: 今の速度のまま進むと 1 秒以内に重なる（最接近時刻 t* が 0〜1 秒、最接近距離 < 0）
        const tStar = w2 > 1e-4 ? (rvx * dx + rvy * dy) / w2 : -1;
        if (tStar > 0 && tStar < mc.nearMissTtcS && relV > 1) {
          const mx = dx - rvx * tStar;
          const my = dy - rvy * tStar;
          const dMin = Math.sqrt(mx * mx + my * my) - a.radius - b.radius;
          if (dMin < 0 && this.countOnce(this.lastNear, key)) {
            this.addPair(a.m, b.m);
            if (pedPair) this.pedNear++;
          }
        }
        // 重大な接近: 10cm 未満を 2m/s 超の速度差で
        if (pedPair) {
          const clearance = Math.sqrt(dx * dx + dy * dy) - a.radius - b.radius;
          if (clearance < mc.severeClearanceM && relV > mc.severeRelSpeedMS && this.countOnce(this.lastSevere, key)) this.pedSevere++;
        }
      }
    }

    // 車 × 車道上のマイクロモビリティ
    for (const b of this.road) {
      if (!isMicroIdx(b.m) || (b.zone !== "roadway" && b.zone !== "bike_lane")) continue;
      for (const c of this.cars) {
        const dx = this.wrapDx(c.x - b.x);
        if (Math.abs(dx) >= c.length / 2 + b.radius) continue;
        const relV = Math.hypot(c.vx - b.vx, c.vy - b.vy);
        if (relV <= 2) continue;
        const clearance = Math.abs(c.y - b.y) - c.radius - b.radius;
        const key = Math.min(b.id, c.id) * 100000 + Math.max(b.id, c.id);
        if (clearance < mc.closePassM && this.countOnce(this.lastPass, key)) {
          const [b0, b1] = this.bandOf(b);
          const same = c.y + c.radius > b0 && c.y - c.radius < b1;
          if (same) this.passSame++;
          else this.passAdj++;
          if (c.m === AV) this.passBy.av_l4++;
          else this.passBy.car++;
        }
        if (clearance < mc.carNearMissM && this.countOnce(this.lastCarNear, key)) {
          this.microCarNear++;
          this.addPair(b.m, c.m);
        }
      }
    }

    if ((this.steps - this.warmSteps) % this.densityEvery === 0) this.sampleDensity();
  }

  private sampleDensity() {
    const sw = this.zoneBox.sidewalk;
    if (!sw) return;
    const W = sw.yMax - sw.yMin;
    const nSeg = Math.max(1, Math.ceil(this.L / DENSITY_SEGMENT_M));
    const counts = new Int32Array(nSeg);
    let total = 0;
    let flow = 0;
    for (const a of this.list) {
      if (a.m !== PED || a.zone !== "sidewalk") continue;
      counts[Math.min(nSeg - 1, Math.floor(a.x / DENSITY_SEGMENT_M))]++;
      total++;
      flow += Math.abs(a.vx);
    }
    let max = 0;
    for (const c of counts) if (c > max) max = c;
    const segLen = this.L / nSeg;
    this.densN++;
    // その時点の占有面積と単位幅流量で LOS を判定し、標本を数える（指標は最頻値）
    const space = total > 0 ? (this.L * W) / total : Infinity;
    this.losHist[walkwayLos(space, (flow / (this.L * W)) * 60) - 1]++;
    const local = max / (Math.min(DENSITY_SEGMENT_M, segLen) * W);
    if (local > this.densMax) this.densMax = local;
  }

  /** ここまでの集計を指標にする */
  result(): RawMetrics {
    const T = this.measuredS;
    const per = (c: number) => (T <= 0 ? 0 : c / (T / 3600) / (this.L / 100));
    const pedN = this.spdN[PED];
    const metrics = {} as Record<MetricKey, number>;
    for (const k of METRIC_KEYS) metrics[k] = 0;
    metrics.ped_conflict_near_miss = per(this.pedNear);
    metrics.ped_conflict_severe = per(this.pedSevere);
    metrics.micro_car_close_pass_same = per(this.passSame);
    metrics.micro_car_close_pass_adjacent = per(this.passAdj);
    metrics.micro_car_near_miss = per(this.microCarNear);
    metrics.zone_switches = per(this.switches);
    metrics.violation_share = this.vehTime > 0 ? this.vioTime / this.vehTime : 0;
    metrics.ped_speed_ratio = pedN ? this.ratioSum[PED] / pedN : 0;
    metrics.ped_density_max = this.densMax;
    metrics.ped_los = losMode(this.losHist);
    metrics.corner_conflict = T <= 0 ? 0 : this.cornerConflicts / (T / 3600);
    // 区間を実際に通れた量（区間に沿って進んだ距離 ÷ 区間長 ÷ 時間）を需要と比べる。各主体の上限は自分の流量（輪なので超えうる）
    const hours = T / 3600;
    let through = 0;
    for (let m = 0; m < MOBILITIES.length; m++) {
      if (!(this.flowM[m] > 0) || hours <= 0) continue;
      const rate = this.passDist[m] / this.L / hours;
      through += Math.min(rate, this.flowM[m]);
    }
    metrics.served_demand_ratio = this.demandTotal > 0 && hours > 0 ? Math.min(1, through / this.demandTotal) : 1;

    const perMobility: RawMetrics["perMobility"] = {};
    const maxSpeedKmh: RawMetrics["maxSpeedKmh"] = {};
    for (let m = 0; m < MOBILITIES.length; m++) {
      if (!this.countBy[m]) continue;
      const n = this.spdN[m];
      perMobility[MOBILITIES[m]] = {
        speedKmh: n ? (this.spdSum[m] / n) * 3.6 : 0,
        speedRatio: n ? this.ratioSum[m] / n : 0,
        count: this.countBy[m],
      };
      maxSpeedKmh[MOBILITIES[m]] = this.spdMax[m] * 3.6;
    }
    const conflictsByPair: Record<string, number> = {};
    for (const [k, c] of [...this.pairCounts.entries()].sort()) conflictsByPair[k] = per(c);
    return {
      metrics,
      perMobility,
      conflictsByPair,
      counts: {
        pedNearMiss: this.pedNear,
        pedSevere: this.pedSevere,
        closePassSame: this.passSame,
        closePassAdjacent: this.passAdj,
        closePassBy: { ...this.passBy },
        microCarNearMiss: this.microCarNear,
        zoneSwitches: this.switches,
        cornerArrivals: this.cornerArrivals,
        cornerCannotStop: this.cornerCannotStop,
        cornerConflicts: this.cornerConflicts,
      },
      maxSpeedKmh,
      losHistogram: [...this.losHist],
      measuredS: T,
      warnings: [...this.warnings],
      ignoredRules: [...this.rules.ignoredRules],
    };
  }

  /** 集計期間が終わるまで進める */
  runToEnd(): RawMetrics {
    while (!this.finished) this.step();
    return this.result();
  }
}
