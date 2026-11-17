// 統計の補助（t 分布の 95% 区間）と、歩道のサービス水準。

/** 両側 95% の t 値（自由度 1〜30）。表は一般的な t 分布表の値 */
const T975 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11,
  2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];
export function tCritical95(df: number): number {
  if (df < 1) return NaN;
  if (df <= 30) return T975[df - 1];
  if (df <= 60) return 2.0;
  if (df <= 120) return 1.98;
  return 1.96;
}

/** 平均と 95% 区間の半幅（t 分布）。1 本だけなら半幅 0 */
export function meanCi95(xs: number[]): { mean: number; ci95: number } {
  const n = xs.length;
  if (n === 0) return { mean: 0, ci95: 0 };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  if (n === 1) return { mean, ci95: 0 };
  const v = xs.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (n - 1);
  return { mean, ci95: tCritical95(n - 1) * Math.sqrt(v / n) };
}

/**
 * 歩道（walkway）のサービス水準。出典: Highway Capacity Manual 2010, Exhibit 23-1
 * （HCM 6th ed. Exhibit 24-1 も同じ閾値）。占有面積 [m²/人] と単位幅流量 [人/分/m] の両方で判定し、悪い方を採る。
 *   LOS  占有面積         流量
 *   A    > 5.6            ≤ 16
 *   B    > 3.7 – 5.6      > 16 – 23
 *   C    > 2.2 – 3.7      > 23 – 33
 *   D    > 1.4 – 2.2      > 33 – 49
 *   E    > 0.75 – 1.4     > 49 – 75
 *   F    ≤ 0.75           > 75
 * 有効幅の控除（建物・縁石からの避け距離）はしていない（仮定）。
 */
export function walkwayLos(spaceM2PerPed: number, flowPedPerMinPerM: number): number {
  const bySpace = spaceM2PerPed > 5.6 ? 1 : spaceM2PerPed > 3.7 ? 2 : spaceM2PerPed > 2.2 ? 3 : spaceM2PerPed > 1.4 ? 4 : spaceM2PerPed > 0.75 ? 5 : 6;
  const q = flowPedPerMinPerM;
  const byFlow = q <= 16 ? 1 : q <= 23 ? 2 : q <= 33 ? 3 : q <= 49 ? 4 : q <= 75 ? 5 : 6;
  return Math.max(bySpace, byFlow);
}
