// 数のカードの中身を numbers.json から作る（画面に数を手で書かない）。tests/cards.test.ts で確かめる。
import type { Metric, Numbers, Place } from "./types.ts";

/** カードに出す指標の順（numbers.json の key） */
export const CARD_KEYS = ["coverage", "fireDistrictShare", "meanElevationM", "narrowRoadShare", "notFireproofShare", "meanHeightM", "residentialShare"] as const;

export type Verdict = "machi" | "buke" | "unclear";

export interface Card {
  key: string;
  label: string;
  unit: string;
  buke: string;
  machi: string;
  bukeRange: string;
  machiRange: string;
  verdict: Verdict;
  verdictText: string;
  how: string;
}

/** 数と単位（% はそのまま付け、ほかは「m」「階」など） */
export function fmt(v: number | null | undefined, unit: string): string {
  if (v == null || Number.isNaN(v)) return "—";
  const s = v.toFixed(1);
  return `${s}${unit}`;
}

export function verdictOf(m: Metric): Verdict {
  if (!m.stable) return "unclear";
  return m.machiVsBuke.startsWith("町屋") ? "machi" : "buke";
}

const VERDICT_TEXT: Record<Verdict, string> = {
  machi: "▲ 町屋の跡が大きい（ずらしても同じ）",
  buke: "▲ 武家地の跡が大きい（ずらしても同じ）",
  unclear: "― 違いははっきりしない",
};

export function cardsFrom(n: Numbers): Card[] {
  const out: Card[] = [];
  for (const key of CARD_KEYS) {
    const m = n.metrics.find((x) => x.key === key);
    if (!m) continue;
    const v = verdictOf(m);
    out.push({
      key, label: m.label, unit: m.unit, how: m.how,
      buke: fmt(m.values.buke, m.unit), machi: fmt(m.values.machi, m.unit),
      bukeRange: m.range.buke ? `${fmt(m.range.buke[0], m.unit)}〜${fmt(m.range.buke[1], m.unit)}` : "—",
      machiRange: m.range.machi ? `${fmt(m.range.machi[0], m.unit)}〜${fmt(m.range.machi[1], m.unit)}` : "—",
      verdict: v, verdictText: VERDICT_TEXT[v],
    });
  }
  return out;
}

export function placeById(n: Numbers, id: string): Place | undefined {
  return n.places.find((p) => p.id === id);
}

/** 区域の数（棟数・面積）を「2,279棟・約104ha」の形で */
export function zoneSummary(n: Numbers, k: "buke" | "machi" | "jisha"): string {
  const z = n.zones[k];
  return `${z.count.toLocaleString("ja-JP")}棟・約${Math.round(z.areaM2 / 10000)}ha`;
}
