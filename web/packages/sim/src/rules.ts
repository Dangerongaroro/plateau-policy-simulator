// RuleSpec（schema v2）＋ RoadSection ＋ BehaviorAssumptions → シミュレーション内部用の主体別パラメータ（ResolvedRules）へのアダプタ。
// RuleSpec と BehaviorAssumptions の形を直接読むのはこのファイルだけ。schema が変わったら resolveRules() を直せば、
// Simulation 本体とテスト（makeResolvedRules で内部パラメータを直接作る）はそのまま動く。
import { MOBILITIES, ZONES } from "@pls/schema";
import type { BehaviorAssumptions, Condition, Mobility, RoadSection, RuleSpec, SignType, Zone } from "@pls/schema";
import { buildCrossSection, type CrossSection } from "./crossSection.ts";
import { APPROACH_DEFAULT_M, DEFAULT_ZONE_WEIGHTS, SLOW_CAP_MS, ZONE_PREFERENCE } from "./params.ts";

/** 数値の定めのない「十分な間隔」をシミュレーションで扱うときの仮定の値 [m] */
export const SUFFICIENT_CLEARANCE_ASSUMED_M = 1.0;

export type ZonePosition = "any" | "roadway_side" | "left_edge";

/** 主体ごとの、シミュレーションが使う形の規則と行動の仮定 */
export interface ResolvedMobility {
  /** 区間に出すか（status が prohibited なら false） */
  present: boolean;
  /** 区画ごとに通行してよいか（条件つきは区間の標識・車体のモードで判定済み） */
  allowed: Record<Zone, boolean>;
  /** 区画ごとの速度上限 [m/s]（区画の上限速度と徐行のうち厳しい方。なければ Infinity） */
  zoneCapMs: Record<Zone, number>;
  /**
   * 区画ごとの、交差点の手前での速度上限 [m/s]（cornerApproach。定めがなければ Infinity）。
   * 区画の上限（zoneCapMs）とは別に、交差点の手前 approachDistM[z] メートル以内でだけかかる
   */
  approachCapMs: Record<Zone, number>;
  /** 区画ごとの、交差点の手前で速さを落とす範囲 [m]（定めがなければ 0） */
  approachDistM: Record<Zone, number>;
  /** 区画ごとに歩行者へ道を譲る義務（pedestrianDuty が none 以外） */
  yieldIn: Record<Zone, boolean>;
  /** 区画の中で通る位置 */
  position: Record<Zone, ZonePosition>;
  /** 車体の上限速度 [m/s]（なければ Infinity） */
  vehicleCapMs: number;
  /** 規則どおりの区画を選ぶ割合（行動の仮定） */
  compliance: number;
  /** 規則に従う人が通ってよい区画から選ぶ重み（行動の仮定） */
  zoneWeights: Record<Zone, number>;
  /** 違反する人が選ぶ区画（行動の仮定）。null なら params.ts の ZONE_DEVIATION で選ぶ */
  violationZone: Zone | null;
  /** 上限速度を守らない人の割合（行動の仮定） */
  speedingRate: number;
}

export interface ResolvedRules {
  kind: "resolved";
  title: string;
  mobilities: Record<Mobility, ResolvedMobility>;
  carPassing: {
    /** 側方間隔の規定の対象 */
    appliesTo: Mobility[];
    /** 側方を通るときの間隔 [m]。規定なしは null */
    minLateralClearanceM: number | null;
    /** 間隔が取れないときの速度 [m/s]。減速の義務がなければ null */
    slowWhenCloseMs: number | null;
  };
  crossSection: CrossSection;
  lanes: number;
  /** 区間の規制速度 [m/s]（車の希望速度の基準） */
  speedLimitMs: number;
  /** キックボード利用者のうち歩道モードで走る割合 */
  escooterSidewalkModeShare: number;
  /** 主体が禁止されたときの需要の移り先と割合 */
  demandShift: Partial<Record<Mobility, Partial<Record<Mobility, number>>>>;
  /** 解釈・横断面づくりで出た警告 */
  warnings: string[];
  /** シミュレーションに効かなかった規定と理由 */
  ignoredRules: string[];
}

/**
 * 減速の義務はあるが速度の数値がないときに使う速度（仮定）: 20km/h。
 * 2026 年施行の改正道路交通法（側方通過時の安全な速度）の警察庁説明で示された目安に合わせた。要確認。
 */
export const SLOW_PASS_DEFAULT_MS = 20 / 3.6;

/** 年齢の条件の判定に使う利用者の年齢（仮定: 全員成人の 30 歳。子ども・高齢者の利用は扱わない） */
export const ASSUMED_RIDER_AGE = 30;

const toMs = (kmh: number | null | undefined): number => (kmh === null || kmh === undefined ? Infinity : kmh / 3.6);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function emptyMobility(): ResolvedMobility {
  const allowed = {} as Record<Zone, boolean>;
  const zoneCapMs = {} as Record<Zone, number>;
  const approachCapMs = {} as Record<Zone, number>;
  const approachDistM = {} as Record<Zone, number>;
  const yieldIn = {} as Record<Zone, boolean>;
  const position = {} as Record<Zone, ZonePosition>;
  for (const z of ZONES) {
    allowed[z] = false;
    zoneCapMs[z] = Infinity;
    approachCapMs[z] = Infinity;
    approachDistM[z] = 0;
    yieldIn[z] = false;
    position[z] = "any";
  }
  const zoneWeights = Object.fromEntries(ZONES.map((z) => [z, 0])) as Record<Zone, number>;
  return { present: false, allowed, zoneCapMs, approachCapMs, approachDistM, yieldIn, position, vehicleCapMs: Infinity, compliance: 1, zoneWeights, violationZone: null, speedingRate: 0 };
}

/** 重みを全区画にそろえる（指定のない区画は 0） */
function fillWeights(w: Partial<Record<Zone, number>>): Record<Zone, number> {
  return Object.fromEntries(ZONES.map((z) => [z, Math.max(0, w[z] ?? 0)])) as Record<Zone, number>;
}

/** 好みの順をそのまま守る重み（テストや makeResolvedRules の既定。ほぼ決定的に最上位を選ぶ） */
export function strictWeights(m: Mobility): Record<Zone, number> {
  const w: Partial<Record<Zone, number>> = {};
  ZONE_PREFERENCE[m].forEach((z, i) => (w[z] = 10 ** (8 - 2 * i)));
  return fillWeights(w);
}

/** 条件つき許可の判定。いずれか 1 つを満たせば通れる */
function conditionMet(c: Condition, m: Mobility, signs: SignType[], where: string, ignored: string[], section: RoadSection): boolean {
  switch (c.type) {
    case "signage":
      return signs.includes(c.sign);
    case "vehicle_mode":
      return c.mode === "sidewalk_6kmh" ? m === "escooter_sidewalk" : m !== "escooter_sidewalk";
    case "rider_age": {
      // 利用者は全員成人（ASSUMED_RIDER_AGE 歳）とみなして判定する
      const age = ASSUMED_RIDER_AGE;
      const ok = (c.minAge === null || age >= c.minAge) && (c.maxAge === null || age <= c.maxAge);
      ignored.push(
        `${where}: 年齢の条件（${c.minAge ?? "-"}〜${c.maxAge ?? "-"} 歳）は利用者を全員成人（${age} 歳）とみなして判定した（子ども・高齢者の利用は扱っていない）→ ${ok ? "満たす" : "満たさない"}`,
      );
      return ok;
    }
    case "all_of":
      // すべてを同時に満たすときだけ（中の条件を全部評価して、扱わない条件の記録を漏らさない）
      return c.conditions.map((x) => conditionMet(x, m, signs, where, ignored, section)).every(Boolean);
    case "min_width": {
      // 同じ種類の区画が複数あれば合計の幅で見る（歩道は横断面の歩行に使える幅）
      const w = section.zones.filter((z) => z.zone === c.zone).reduce((a, z) => a + z.widthM, 0);
      return w >= c.minWidthM;
    }
    case "unavoidable":
      ignored.push(`${where}: 「やむを得ないとき」の条件は扱わない（満たさない扱い）`);
      return false;
    case "other":
      ignored.push(`${where}: 条件「${c.text}」は扱わない（満たさない扱い）`);
      return false;
  }
}

/** source が unspecified の値の場所を集める */
function collectUnspecified(v: unknown, path: string, out: string[]) {
  if (!v || typeof v !== "object") return;
  if (Array.isArray(v)) {
    v.forEach((x, i) => collectUnspecified(x, `${path}/${i}`, out));
    return;
  }
  const o = v as Record<string, unknown>;
  if (o.source === "unspecified" && "value" in o) out.push(path);
  for (const [k, x] of Object.entries(o)) if (k !== "evidence") collectUnspecified(x, `${path}/${k}`, out);
}

/** RuleSpec（v2）と区間・行動の仮定を内部パラメータにする */
export function resolveRules(spec: RuleSpec, section: RoadSection, behavior: BehaviorAssumptions): ResolvedRules {
  const warnings: string[] = [];
  const ignoredRules: string[] = [];
  const signs = section.signs ?? [];
  const mobilities = {} as Record<Mobility, ResolvedMobility>;
  for (const m of MOBILITIES) {
    const r = spec.mobilities[m];
    const out = emptyMobility();
    const b = behavior.perMobility[m];
    if (b) {
      out.compliance = clamp01(b.complianceRate);
      out.zoneWeights = fillWeights(b.zoneWeights ?? DEFAULT_ZONE_WEIGHTS[m]);
      out.violationZone = b.violationZone;
      out.speedingRate = clamp01(b.speedingRate);
    } else {
      out.zoneWeights = fillWeights(DEFAULT_ZONE_WEIGHTS[m]);
      warnings.push(`行動の仮定に ${m} がないため、遵守率 1・速度超過 0 とした`);
    }
    if (m === "av_l4" && (out.compliance !== 1 || out.speedingRate !== 0)) {
      warnings.push("自動運転車は規則を必ず守る前提のため、遵守率 1・速度超過 0 に置き換えた");
    }
    if (m === "av_l4") {
      out.compliance = 1;
      out.speedingRate = 0;
    }
    if (!r) {
      warnings.push(`RuleSpec に ${m} の規則がないため出さない`);
      mobilities[m] = out;
      continue;
    }
    out.present = r.status.value !== "prohibited";
    out.vehicleCapMs = toMs(r.vehicleMaxSpeedKmh.value);
    for (const z of ZONES) {
      const zr = r.zones[z];
      const where = `${m}.${z}`;
      if (!zr) {
        warnings.push(`RuleSpec の ${where} がないため通行不可とみなした`);
        continue;
      }
      const access = zr.access.value;
      if (access === "allowed") out.allowed[z] = true;
      else if (access === "conditional") {
        if (zr.conditions.length === 0) warnings.push(`${where}: conditional なのに条件がないため通行不可とみなした`);
        // ignoredRules を漏らさないよう全部の条件を評価してから判定する
        const met = zr.conditions.map((c) => conditionMet(c, m, signs, where, ignoredRules, section));
        out.allowed[z] = met.some(Boolean);
      }
      // 「〜に限る」の絞り込み: 通れる場合でも、requirements をすべて満たさなければ通れない
      const reqs = zr.requirements ?? [];
      if (out.allowed[z] && reqs.length) {
        const ok = reqs.map((c) => conditionMet(c, m, signs, `${where}（絞り込み）`, ignoredRules, section));
        out.allowed[z] = ok.every(Boolean);
      }
      let cap = toMs(zr.speedLimitKmh.value);
      const duty = zr.pedestrianDuty.value;
      if (duty === "slow") cap = Math.min(cap, SLOW_CAP_MS);
      out.zoneCapMs[z] = cap;
      // 交差点の手前の速さ（古い読み取り結果にはこの値がないので、なければ定めなし）
      const ap = zr.cornerApproach?.value;
      if (ap?.required) {
        out.approachCapMs[z] = ap.speedKmh != null ? ap.speedKmh / 3.6 : SLOW_CAP_MS;
        out.approachDistM[z] = ap.distanceM ?? APPROACH_DEFAULT_M;
        if (ap.speedKmh == null) warnings.push(`${where}: 交差点の手前の徐行に速度の数値がないため ${(SLOW_CAP_MS * 3.6).toFixed(0)}km/h とみなした（仮定）`);
        if (ap.distanceM == null) warnings.push(`${where}: 交差点の手前の範囲に数値がないため ${APPROACH_DEFAULT_M}m とみなした（仮定）`);
      }
      out.yieldIn[z] = duty !== "none";
      out.position[z] = zr.position.value;
    }
    mobilities[m] = out;
  }

  const crossSection = buildCrossSection(section);
  const cp = spec.carPassing;
  const slow = cp.slowWhenClose.value;
  let slowMs: number | null = null;
  if (slow.required) {
    slowMs = slow.speedKmh !== null ? slow.speedKmh / 3.6 : SLOW_PASS_DEFAULT_MS;
    if (slow.speedKmh === null) warnings.push("側方通過時の減速の速度に数値がないため 20km/h とみなした（仮定）");
  }
  // 監査 D-1(a): 「十分な間隔」のように数値のない側方通過の義務も、仮定の間隔で効かせる（効かないと、現行法を入れても結果が変わらない）
  let clearance = cp.minLateralClearanceM.value;
  if (clearance === null && slow.required) {
    clearance = SUFFICIENT_CLEARANCE_ASSUMED_M;
    warnings.push(`側方通過の「十分な間隔」に数値の定めがないため ${SUFFICIENT_CLEARANCE_ASSUMED_M}m とみなした（仮定。解釈の分かれ目として 1.5m でも回せる）`);
  }

  const unspecified: string[] = [];
  collectUnspecified(spec, "", unspecified);
  if (unspecified.length > 0) {
    warnings.push(
      `source が unspecified の値が ${unspecified.length} 件残っている（基準線で埋めてから渡す前提。値はそのまま使った）: ${unspecified.slice(0, 8).join(", ")}${unspecified.length > 8 ? " …" : ""}`,
    );
  }

  return {
    kind: "resolved",
    title: spec.title,
    mobilities,
    carPassing: { appliesTo: [...cp.appliesTo], minLateralClearanceM: clearance, slowWhenCloseMs: slowMs },
    crossSection,
    lanes: Math.max(1, section.lanes | 0),
    speedLimitMs: section.speedLimitKmh / 3.6,
    escooterSidewalkModeShare: clamp01(behavior.escooterSidewalkModeShare ?? 0),
    demandShift: behavior.demandShiftOnProhibition ?? {},
    warnings: [...warnings, ...crossSection.warnings],
    ignoredRules,
  };
}

export interface MobilityOverrides {
  present?: boolean;
  allowed: Zone[];
  zoneCapKmh?: Partial<Record<Zone, number>>;
  /** 交差点の手前の速度上限と範囲（区画ごと） */
  approach?: Partial<Record<Zone, { speedKmh: number; distanceM: number }>>;
  vehicleCapKmh?: number;
  /** 歩行者に道を譲る区画（省略時は歩行者以外が sidewalk・sidewalk_bike で譲る） */
  yieldIn?: Zone[];
  position?: Partial<Record<Zone, ZonePosition>>;
  compliance?: number;
  /** 通ってよい区画から選ぶ重み。省略時は好みの順を厳密に守る（strictWeights） */
  zoneWeights?: Partial<Record<Zone, number>>;
  violationZone?: Zone | null;
  speedingRate?: number;
}

/**
 * 内部パラメータを直接組み立てる（テストや感度分析用）。指定しなかった主体は出さない。
 * 横断面は section.zones から作る。
 */
export function makeResolvedRules(opts: {
  title?: string;
  section: RoadSection;
  mobilities: Partial<Record<Mobility, MobilityOverrides>>;
  carPassing?: { appliesTo?: Mobility[]; minLateralClearanceM?: number | null; slowWhenCloseKmh?: number | null };
  escooterSidewalkModeShare?: number;
  demandShift?: ResolvedRules["demandShift"];
}): ResolvedRules {
  const mobilities = {} as Record<Mobility, ResolvedMobility>;
  for (const m of MOBILITIES) {
    const base = emptyMobility();
    const o = opts.mobilities[m];
    if (o) {
      base.present = o.present ?? true;
      for (const z of o.allowed) base.allowed[z] = true;
      for (const [z, v] of Object.entries(o.zoneCapKmh ?? {})) base.zoneCapMs[z as Zone] = (v as number) / 3.6;
      for (const [z, v] of Object.entries(o.approach ?? {})) {
        base.approachCapMs[z as Zone] = v!.speedKmh / 3.6;
        base.approachDistM[z as Zone] = v!.distanceM;
      }
      for (const [z, v] of Object.entries(o.position ?? {})) base.position[z as Zone] = v as ZonePosition;
      base.vehicleCapMs = toMs(o.vehicleCapKmh);
      const y = o.yieldIn ?? (m === "pedestrian" ? [] : (["sidewalk", "sidewalk_bike"] as Zone[]));
      for (const z of y) base.yieldIn[z] = true;
      base.compliance = o.compliance ?? 1;
      base.zoneWeights = o.zoneWeights ? fillWeights(o.zoneWeights) : strictWeights(m);
      base.violationZone = o.violationZone ?? null;
      base.speedingRate = o.speedingRate ?? 0;
    }
    mobilities[m] = base;
  }
  const crossSection = buildCrossSection(opts.section);
  const slow = opts.carPassing?.slowWhenCloseKmh ?? null;
  return {
    kind: "resolved",
    title: opts.title ?? "test",
    mobilities,
    carPassing: {
      appliesTo: opts.carPassing?.appliesTo ?? ["bicycle", "escooter", "escooter_sidewalk"],
      minLateralClearanceM: opts.carPassing?.minLateralClearanceM ?? null,
      slowWhenCloseMs: slow === null ? null : slow / 3.6,
    },
    crossSection,
    lanes: Math.max(1, opts.section.lanes | 0),
    speedLimitMs: opts.section.speedLimitKmh / 3.6,
    escooterSidewalkModeShare: opts.escooterSidewalkModeShare ?? 0,
    demandShift: opts.demandShift ?? {},
    warnings: [...crossSection.warnings],
    ignoredRules: [],
  };
}

export function isResolved(r: RuleSpec | ResolvedRules): r is ResolvedRules {
  return (r as ResolvedRules).kind === "resolved";
}
