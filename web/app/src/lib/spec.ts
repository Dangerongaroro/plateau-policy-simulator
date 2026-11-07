// RuleSpec の値をたどる・取り出す・書き換える。server/src/validate.ts の walkParams と同じ規則で Param を見つける。
import { MOBILITY_LABELS, ZONE_LABELS, type Mobility, type Param, type RuleSpec, type Zone } from "@pls/schema";

export function* walkParams(o: unknown, path = ""): Generator<{ path: string; p: Param<unknown> }> {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    const r = o as Record<string, unknown>;
    if ("value" in r && "source" in r && "evidence" in r) { yield { path, p: r as unknown as Param<unknown> }; return; }
    for (const [k, v] of Object.entries(r)) yield* walkParams(v, `${path}/${k}`);
  }
}

export function getAt(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const k of path.split("/").filter(Boolean)) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

/** JSON Pointer 風の場所に値を書く（途中の階層は作らない） */
export function setAt(o: unknown, path: string, value: unknown): boolean {
  const keys = path.split("/").filter(Boolean);
  let cur: unknown = o;
  for (const k of keys.slice(0, -1)) {
    if (cur == null || typeof cur !== "object") return false;
    cur = (cur as Record<string, unknown>)[k];
  }
  if (cur == null || typeof cur !== "object") return false;
  (cur as Record<string, unknown>)[keys[keys.length - 1]] = value;
  return true;
}

export interface MatchReport { total: number; matched: number; ratio: number; mismatches: { path: string; got: unknown; want: unknown }[]; }

/** 正解（基準線）と項目ごとに value を比べる。表示のみの helmet も数える */
export function compareToBaseline(spec: RuleSpec, truth: RuleSpec): MatchReport {
  const got = new Map([...walkParams(spec)].map(({ path, p }) => [path, p.value]));
  const mismatches: MatchReport["mismatches"] = [];
  let total = 0, matched = 0;
  for (const { path, p } of walkParams(truth)) {
    total++;
    const g = got.get(path);
    if (JSON.stringify(g) === JSON.stringify(p.value)) matched++;
    else mismatches.push({ path, got: g, want: p.value });
  }
  return { total, matched, ratio: total ? matched / total : 0, mismatches };
}

export const uid = () => Math.random().toString(36).slice(2, 10);

const PATH_WORDS: Record<string, string> = {
  mobilities: "", zones: "", access: "通行", speedLimitKmh: "上限速度", pedestrianDuty: "歩行者への義務", position: "位置",
  status: "制度上の扱い", vehicleMaxSpeedKmh: "車体の上限速度", minAge: "年齢下限", helmet: "ヘルメット",
  carPassing: "車の側方通過", minLateralClearanceM: "側方間隔", slowWhenClose: "近いときの減速", value: "",
};
/** "/mobilities/escooter/zones/bike_lane/access" → "電動キックボード（車道モード）・自転車専用通行帯・通行" */
export function pathLabel(path: string): string {
  return path.split("/").filter(Boolean).map((k) =>
    (MOBILITY_LABELS as Record<string, string>)[k as Mobility] ?? (ZONE_LABELS as Record<string, string>)[k as Zone] ?? PATH_WORDS[k] ?? k)
    .filter(Boolean).join("・");
}
