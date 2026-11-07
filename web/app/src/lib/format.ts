import type { MetricStat } from "@pls/schema";

export const fmt = (v: number | null | undefined, d = 2) =>
  v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: d });
export const fmtStat = (s: MetricStat | undefined, d = 2) => (s ? `${fmt(s.mean, d)} ± ${fmt(s.ci95, d)}` : "—");
export const pct = (v: number, d = 0) => `${(v * 100).toFixed(d)}%`;
export const nowJa = () => new Date().toLocaleString("ja-JP");

/** 通ってよい区画の選び方（重み）を「専用通行帯 6 / 通行指定部分 4 / 歩道 3」の形に。重みの大きい順 */
const ZONE_TINY: Record<string, string> = { sidewalk: "歩道", sidewalk_bike: "通行指定部分", bike_lane: "専用通行帯", roadway: "車道" };
export function zoneWeightsText(w: Partial<Record<string, number>> | undefined): string {
  if (!w) return "—";
  const e = Object.entries(w).filter(([, v]) => v != null && v > 0) as [string, number][];
  if (!e.length) return "—";
  return e.sort((a, b) => b[1] - a[1]).map(([z, v]) => `${ZONE_TINY[z] ?? z} ${Number(v.toPrecision(3))}`).join(" / ");
}
