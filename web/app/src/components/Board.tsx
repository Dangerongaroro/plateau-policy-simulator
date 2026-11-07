// 数値のボード（濃紺の地・等幅の数字・▲▼）。日本の株価ボードの作法に倣う:
// 矢印は値の増減、色は良し悪し（悪化＝赤・改善＝青）。乱数のゆらぎの範囲の差は灰色。
import type { ReactNode } from "react";
import { METRIC_LABELS, METRIC_LOWER_IS_BETTER, type MetricKey, type ScenarioResult } from "@pls/schema";
import { changeMark } from "../colors.ts";
import { fmt } from "../lib/format.ts";

/** 指標の短い名前（ボード用） */
export const METRIC_SHORT: Record<MetricKey, string> = {
  ped_conflict_near_miss: "歩行者 × 車両系 ヒヤリハット",
  ped_conflict_severe: "歩行者 × 車両系 重大な接近",
  micro_car_close_pass_same: "車の近接追い越し（同じ帯）",
  micro_car_close_pass_adjacent: "車の近接追い越し（隣の帯）",
  micro_car_near_miss: "マイクロモビリティ × 車 50cm 未満",
  zone_switches: "歩道 ⇔ 車道の行き来",
  violation_share: "規則に反した区画を走る割合",
  ped_speed_ratio: "歩行者の速度（希望に対する割合）",
  ped_density_max: "歩道の局所最大密度",
  ped_los: "歩道のサービス水準（1=A…6=F）",
  served_demand_ratio: "区間を通れた需要の割合",
};
export const METRIC_UNIT: Record<MetricKey, string> = {
  ped_conflict_near_miss: "件/時・100m", ped_conflict_severe: "件/時・100m", micro_car_close_pass_same: "件/時・100m",
  micro_car_close_pass_adjacent: "件/時・100m", micro_car_near_miss: "件/時・100m", zone_switches: "回/時・100m",
  violation_share: "", ped_speed_ratio: "", ped_density_max: "人/m²", ped_los: "", served_demand_ratio: "",
};
export const metricDigits = (k: MetricKey, v: number) => (k === "ped_los" ? 1 : Math.abs(v) >= 100 ? 1 : Math.abs(v) >= 10 ? 2 : 3);

/** 変化の表示（▲ +12.3 / +4.5%）。significant が false なら灰色で「ゆらぎの範囲」 */
export function Change({ k, diff, base, significant, compact }: { k: MetricKey; diff: number; base: number; significant: boolean; compact?: boolean }) {
  const m = changeMark(METRIC_LOWER_IS_BETTER[k], diff, significant);
  const rel = Math.abs(base) > 1e-9 ? (diff / Math.abs(base)) * 100 : null;
  const d = metricDigits(k, base);
  return (
    <span className={`chg ${m.cls}`} title={`${m.label}（基準との差 ${diff > 0 ? "+" : ""}${fmt(diff, d)}）`}>
      <span className="chg-arrow" aria-hidden>{m.arrow}</span>
      <span className="num">{diff > 0 ? "+" : diff < 0 ? "−" : "±"}{fmt(Math.abs(diff), d)}</span>
      {!compact && rel != null && <span className="num chg-rel">（{rel > 0 ? "+" : rel < 0 ? "−" : "±"}{Math.abs(rel).toFixed(1)}%）</span>}
      {m.cls === "flat" && <span className="chg-flat">{compact ? "ゆらぎ" : "ゆらぎの範囲"}</span>}
      <span className="sr-only">{m.label}</span>
    </span>
  );
}

/** シードごとの値の分布（点）と平均（縦線）の小さな図 */
export function SeedSpark({ values, mean, lo, hi, color = "#97d3ff", refMean, width = 96, height = 18 }: { values: number[]; mean: number; lo: number; hi: number; color?: string; refMean?: number; width?: number; height?: number }) {
  const span = hi - lo || 1;
  const x = (v: number) => 3 + ((v - lo) / span) * (width - 6);
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <line x1={0} x2={width} y1={height / 2} y2={height / 2} stroke="rgba(255,255,255,.18)" />
      {refMean != null && <line x1={x(refMean)} x2={x(refMean)} y1={1} y2={height - 1} stroke="rgba(255,255,255,.55)" strokeDasharray="2 2" />}
      {values.map((v, i) => <circle key={i} cx={x(v)} cy={height / 2 + (((i * 7) % 5) - 2) * 1.4} r={1.8} fill={color} opacity={0.75} />)}
      <line x1={x(mean)} x2={x(mean)} y1={2} y2={height - 2} stroke="#fff" strokeWidth={2} />
    </svg>
  );
}

export function seedValues(r: ScenarioResult, k: MetricKey): number[] {
  return (r.perSeed ?? []).map((s) => s.metrics[k]).filter((v) => Number.isFinite(v));
}

export function Board({ title, sub, children, aside }: { title: string; sub?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="board" aria-label={title}>
      <div className="board-head"><span className="board-title">{title}</span>{sub && <span className="board-sub">{sub}</span>}{aside && <span className="board-aside">{aside}</span>}</div>
      {children}
    </section>
  );
}

export { METRIC_LABELS };
