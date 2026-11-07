// 都市スケール（千代田区の全道路に条文を当てる）の画面側の道具。
// - 道路区間（/api/city/links、約 7MB）は一度だけ取って、名前のない区間に「周辺の目印」を付けてキャッシュする
// - 区内に当てる: 選んだ規則と基準（現行法の正解）の両方で /api/city/screen を呼び、store.city に入れる
// - 区間の詳細: 区間の片側を横断面にし（server の linkToSection と同じ作り方）、resolveRules で主体ごとの通行と理由を出す
import {
  MOBILITY_LABELS, SIGN_LABELS, type BehaviorAssumptions, type Condition, type Mobility, type RoadSection, type RuleSpec, type SignType,
} from "@pls/schema";
import { ASSUMED_RIDER_AGE, resolveRules } from "@pls/sim";
import { useEffect, useState } from "react";
import { api, runCitySimulate, type CityScreen, type CityScreenLink } from "../api.ts";
import { useApp } from "../store.ts";
import type { Scenario } from "../types.ts";

export interface CityLink {
  id: string;
  name: string | null;
  centerline: [number, number][];
  lengthM: number;
  elevated: boolean;
  roadwayWidthM: number;
  sides: { side: "left" | "right"; w: number; eff: number }[];
  speedLimitKmh: number | null;
  oneWay: boolean | null;
  signs: SignType[];
  source: Record<string, string>;
  pedPerHour: number;
}

export interface CitySummary {
  ready: boolean; reason?: string;
  links?: number; elevated?: number; totalLengthKm?: number;
  attrsMatched?: number; attrsAvailable?: number;
  buildings?: number; buildingsAssigned?: number;
  calibration?: { calibrated: boolean; pedScale: number; points: unknown[] };
  assumptions?: { microPerPed: Partial<Record<Mobility, number>>; robotShareOfDeliveries: number; deliveryPeakHourShare: number; fallbackSpeedLimitKmh: number; pedScale: number };
}

export interface CityIndex {
  links: CityLink[];
  byId: Map<string, CityLink>;
  /** 区間の呼び名（名前、なければ ID と周辺の目印） */
  label: (id: string) => string;
  /** 名前のない区間の、近くの名前のある道路（なければ null） */
  near: Map<string, string>;
}

let indexP: Promise<CityIndex> | null = null;

/** 区間の中点 */
export function midPoint(cl: [number, number][]): [number, number] {
  const a = cl[Math.floor((cl.length - 1) / 2)], b = cl[Math.ceil((cl.length - 1) / 2)];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function buildIndex(links: CityLink[]): CityIndex {
  const byId = new Map(links.map((l) => [l.id, l]));
  // 周辺の目印: 名前のない区間に、中点から 250m 以内でいちばん近い名前のある道路を付ける（約 100m 四方の格子で探す）
  const named = links.filter((l) => l.name && !l.elevated);
  const K = 0.001;
  const grid = new Map<string, { name: string; p: [number, number] }[]>();
  const key = (x: number, y: number) => `${Math.floor(x / K)},${Math.floor(y / K)}`;
  for (const l of named) for (const p of l.centerline) {
    const k = key(p[0], p[1]);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push({ name: l.name!, p });
  }
  const near = new Map<string, string>();
  const kx = 111320 * Math.cos((35.69 * Math.PI) / 180), ky = 110950;
  for (const l of links) {
    if (l.name) continue;
    const [x, y] = midPoint(l.centerline);
    let best: string | null = null, bd = 250;
    const gx = Math.floor(x / K), gy = Math.floor(y / K);
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
      for (const c of grid.get(`${gx + i},${gy + j}`) ?? []) {
        const d = Math.hypot((c.p[0] - x) * kx, (c.p[1] - y) * ky);
        if (d < bd) { bd = d; best = c.name; }
      }
    }
    if (best) near.set(l.id, best);
  }
  const shortId = (id: string) => id.replace(/^chiyoda-/, "");
  const label = (id: string) => {
    const l = byId.get(id);
    if (l?.name) return l.name;
    const n = near.get(id);
    return n ? `${shortId(id)}（${n}付近）` : shortId(id);
  };
  return { links, byId, label, near };
}

/** 道路区間を一度だけ取る（約 7MB） */
export function getCityIndex(): Promise<CityIndex> {
  indexP ??= api.cityLinks().then((ls) => buildIndex(ls)).catch((e) => { indexP = null; throw e; });
  return indexP;
}

/** 規則の比較用の鍵（中身が変わったら当て直す） */
export const specKey = (spec: RuleSpec | null | undefined) => {
  if (!spec) return "";
  const s = JSON.stringify(spec);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `${s.length}:${h}`;
};

export interface CityRun {
  ruleId: string;
  ruleName: string;
  specKey: string;
  plan: CityScreen;
  /** 基準（現行法の正解）を当てた結果（主体ごとの通行の延長の基準に使う） */
  base: CityScreen | null;
  at: string;
}

/** 選んだ規則と基準を区内に当て、store.city に入れる */
export async function screenCity(rule: Scenario, baseSpec: RuleSpec | null): Promise<CityRun> {
  const [plan, base] = await Promise.all([
    api.cityScreen(rule.spec),
    baseSpec ? api.cityScreen(baseSpec).catch(() => null) : Promise.resolve(null),
    getCityIndex().catch(() => null),
  ]);
  const run: CityRun = { ruleId: rule.id, ruleName: rule.name, specKey: specKey(rule.spec), plan, base, at: new Date().toISOString() };
  useApp.getState().set({ city: run });
  return run;
}

export const riskDelta = (l: CityScreenLink) => l.riskIndex - l.baseRiskIndex;
/** サーバの集計と同じしきい値（危険が上がる／下がると数える差） */
export const RISK_EPS = 0.02;

/** 歩道を通れる区間の延長 [km]（主体ごと） */
export type SidewalkKey = "bicycleSidewalk" | "escooterSidewalk" | "robotSidewalk";
export const SIDEWALK_MOBS: { key: SidewalkKey; mob: Mobility; label: string }[] = [
  { key: "bicycleSidewalk", mob: "bicycle", label: "自転車" },
  { key: "escooterSidewalk", mob: "escooter_sidewalk", label: "キックボード（歩道モード）" },
  { key: "robotSidewalk", mob: "delivery_robot", label: "配送ロボット" },
];
export function sidewalkKm(s: CityScreen, idx: CityIndex | null, key: SidewalkKey): number | null {
  if (!idx) return null;
  let m = 0;
  for (const l of s.links) if (l[key]) m += idx.byId.get(l.linkId)?.lengthM ?? 0;
  return m / 1000;
}

/** 区間の片側を横断面にする（packages/city/src/screen.ts の linkToSection と同じ作り方。変えたらそちらに合わせる） */
export function linkSideSection(link: CityLink, side: "left" | "right", fallbackSpeedKmh = 40): RoadSection | null {
  const s = link.sides.find((x) => x.side === side);
  if (!s || s.eff <= 0.5) return null;
  const lanesEstimated = Math.max(1, Math.round(link.roadwayWidthM / 3.25));
  const roadway = link.oneWay ? link.roadwayWidthM : link.roadwayWidthM / 2;
  return {
    id: `${link.id}:${side}`,
    name: `${link.name ?? link.id}（${side === "left" ? "左" : "右"}側）`,
    lengthM: Math.max(20, Math.min(link.lengthM, 300)),
    zones: [{ zone: "sidewalk", widthM: s.eff }, { zone: "roadway", widthM: Math.max(3, roadway) }],
    lanes: Math.max(1, Math.round(link.oneWay ? lanesEstimated : lanesEstimated / 2)),
    signs: link.signs,
    speedLimitKmh: link.speedLimitKmh ?? fallbackSpeedKmh,
    centerline: side === "left" ? link.centerline : [...link.centerline].reverse(),
    source: `PLATEAU 道路区間 ${link.id}（歩道は有効幅 ${s.eff.toFixed(2)}m）`,
  };
}

/** シミュレーションで確かめる側: 歩道のある側のうち有効幅の狭い側（混みやすい側） */
export function defaultSide(link: CityLink): "left" | "right" | null {
  const ok = link.sides.filter((s) => s.eff > 0.5).sort((a, b) => a.eff - b.eff);
  return ok[0]?.side ?? null;
}

export const DETAIL_MOBS: Mobility[] = ["pedestrian", "bicycle", "escooter", "escooter_sidewalk", "delivery_robot"];

function condText(c: Condition, m: Mobility, section: RoadSection): { text: string; met: boolean } {
  switch (c.type) {
    case "min_width": {
      const w = section.zones.filter((z) => z.zone === c.zone).reduce((a, z) => a + z.widthM, 0);
      return { text: `${c.zone === "sidewalk" ? "歩道" : "区画"}の有効幅 ${w.toFixed(2)}m ${w >= c.minWidthM ? "≥" : "<"} ${c.minWidthM}m`, met: w >= c.minWidthM };
    }
    case "signage": {
      const has = section.signs.includes(c.sign);
      return { text: `標識「${SIGN_LABELS[c.sign]}」が${has ? "ある" : "ない（データで把握できた範囲）"}`, met: has };
    }
    case "vehicle_mode": {
      const met = c.mode === "sidewalk_6kmh" ? m === "escooter_sidewalk" : m !== "escooter_sidewalk";
      return { text: `車体が${c.mode === "sidewalk_6kmh" ? "歩道モード（6km/h）" : "通常モード"}`, met };
    }
    case "rider_age": {
      const age = ASSUMED_RIDER_AGE;
      const met = (c.minAge === null || age >= c.minAge) && (c.maxAge === null || age <= c.maxAge);
      return { text: `運転者の年齢 ${c.minAge ?? "-"}〜${c.maxAge ?? "-"} 歳（利用者は全員 ${age} 歳とみなす）`, met };
    }
    case "unavoidable": return { text: "やむを得ないとき（扱わない＝満たさない扱い）", met: false };
    case "other": return { text: `${c.text}（扱わない＝満たさない扱い）`, met: false };
  }
}

export interface AccessRow {
  mob: Mobility; label: string; present: boolean;
  zones: { zone: "sidewalk" | "roadway"; ok: boolean; reason: string }[];
}

/** 区間の片側で、主体ごとに歩道・車道を通れるか（理由つき） */
export function accessDetail(spec: RuleSpec, section: RoadSection, behavior: BehaviorAssumptions): AccessRow[] {
  const r = resolveRules(spec, section, behavior);
  return DETAIL_MOBS.map((m) => {
    const R = r.mobilities[m];
    const rule = spec.mobilities[m];
    const zones = (["sidewalk", "roadway"] as const).map((z) => {
      const ok = !!R?.present && !!R.allowed[z];
      let reason = "";
      if (!rule) reason = "規則に定めがない（通れないとみなす）";
      else if (rule.status.value === "prohibited") reason = "この主体の通行そのものが禁止";
      else {
        const zr = rule.zones[z];
        const a = zr?.access.value;
        if (a === "allowed") reason = "通行可と定める";
        else if (a === "prohibited") reason = "通行不可と定める";
        else if (a === "conditional" && zr) {
          const cs = zr.conditions.map((c) => condText(c, m, section));
          reason = `条件つき（いずれかを満たせば可）: ${cs.map((c) => `${c.met ? "○" : "×"} ${c.text}`).join("／")}`;
        } else reason = "定めがない";
      }
      return { zone: z, ok, reason };
    });
    return { mob: m, label: MOBILITY_LABELS[m], present: !!R?.present, zones };
  });
}

/** 出どころの短い名前（PLATEAU / OSM / 推定 / 不明） */
export function sourceKind(s: string | undefined): { mark: string; label: string; cls: string } {
  if (!s) return { mark: "?", label: "不明", cls: "unknown" };
  if (/^osm|OSM/.test(s)) return { mark: "O", label: "OSM", cls: "osm" };
  if (/推定|仮/.test(s)) return { mark: "推", label: "推定", cls: "est" };
  if (/未取得|名称なし/.test(s)) return { mark: "－", label: "未取得", cls: "unknown" };
  if (/PLATEAU/.test(s)) return { mark: "P", label: "PLATEAU", cls: "plateau" };
  return { mark: "?", label: "その他", cls: "unknown" };
}

/** 区内に当てる規則: 都市タブで選んだもの → 地図で選んだ基準線以外 → いちばん新しい基準線以外のシナリオ */
export function cityRule(st: { scenarios: Scenario[]; cityRuleId: string | null; mapScenarioId: string | null }): Scenario | null {
  const nonBase = st.scenarios.filter((s) => s.kind !== "baseline");
  return nonBase.find((s) => s.id === st.cityRuleId)
    ?? nonBase.find((s) => s.id === st.mapScenarioId)
    ?? nonBase[nonBase.length - 1] ?? null;
}

/** 見本の改正案: 自転車の歩道通行を「有効幅 3m 以上の歩道」に認める（LLM を使わず、基準線を人が直したもの） */
export function sampleAmendment(base: Scenario): Scenario {
  const spec = structuredClone(base.spec);
  const z = spec.mobilities.bicycle?.zones.sidewalk;
  if (z) {
    z.access = { ...z.access, value: "conditional", note: "見本: 有効幅 3m 以上の歩道で自転車の通行を認める" };
    z.conditions = [{ type: "min_width", zone: "sidewalk", minWidthM: 3 }];
  }
  return {
    id: "sample-bike-3m", name: "見本: 自転車は有効幅 3m 以上の歩道を通れる", kind: "manual", spec, articles: base.articles,
    note: "基準線の「自転車の歩道通行（標識・年齢などの条件つき）」を「歩道の有効幅 3m 以上」に置き換えた見本（LLM は使っていない）",
    editedPaths: ["/mobilities/bicycle/zones/sidewalk/access/value", "/mobilities/bicycle/zones/sidewalk/conditions"],
    createdAt: new Date().toISOString(),
  };
}

let summaryP: Promise<CitySummary> | null = null;
export function getCitySummary(): Promise<CitySummary> {
  summaryP ??= api.citySummary().catch((e) => { summaryP = null; throw e; });
  return summaryP;
}

/** 道路区間と区の集計を React から使う（どちらも一度だけ取る） */
export function useCityData(enabled = true) {
  const [idx, setIdx] = useState<CityIndex | null>(null);
  const [summary, setSummary] = useState<CitySummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    getCitySummary().then((s) => { if (live) setSummary(s); }).catch((e) => { if (live) setErr((e as Error).message); });
    getCityIndex().then((i) => { if (live) setIdx(i); }).catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [enabled]);
  return { idx, summary, err };
}

/** 「変わったこと」から危険の目安の行を除いたもの（通行の変化だけ） */
export const accessChanges = (l: CityScreenLink) => l.changed.filter((c) => !c.startsWith("歩道の危険の目安"));

/**
 * 区間の片側の歩行者量 [人/時]。/api/city/links には両側の計しかないため、/api/city/simulate を
 * いちばん短い設定（シード 1・30 秒）で呼び、サーバが使う交通量（demand）から読む（LLM は使わない）。
 */
const sidePedCache = new Map<string, Promise<number>>();
export function sidePedestrians(spec: RuleSpec, linkId: string, side: "left" | "right"): Promise<number> {
  const k = `${linkId}:${side}`;
  let p = sidePedCache.get(k);
  if (!p) {
    p = runCitySimulate({ spec, linkId, side, seedOffset: 1, simConfig: { seeds: 1, durationS: 30, warmUpS: 0 } })
      .then((r) => r.demand.flows.pedestrian?.flowPerHour ?? 0)
      .catch((e) => { sidePedCache.delete(k); throw e; });
    sidePedCache.set(k, p);
  }
  return p;
}
