// 数のカードの中身を numbers.json から作る（画面に数を手で書かない）。tests/cards.test.ts で確かめる。
// 区域は切絵図の色で呼ぶ（白・灰色・赤の区画の跡）。比べるのは「灰色と白」。赤は参考として「赤と白」を並べる。
import type { Metric, Numbers, Place } from "./types.ts";

/** カードに出す指標の順（numbers.json の key） */
export const CARD_KEYS = ["coverage", "fireDistrictShare", "meanElevationM", "narrowRoadShare", "otherStructShare", "notFireproofShare", "meanHeightM", "residentialShare"] as const;

export type Verdict = "machi" | "buke" | "unclear";

export interface Card {
  key: string;
  label: string;
  unit: string;
  buke: string;
  machi: string;
  jisha: string;
  bukeRange: string;
  machiRange: string;
  jishaRange: string;
  verdict: Verdict;
  verdictText: string;
  jishaText: string;
  note: string | null;
  how: string;
}

/** 数と単位（% はそのまま付け、ほかは「m」「階」など） */
export function fmt(v: number | null | undefined, unit: string): string {
  if (v == null || Number.isNaN(v)) return "—";
  return `${v.toFixed(1)}${unit}`;
}

export function verdictOf(m: Metric): Verdict {
  if (!m.stable) return "unclear";
  return m.machiVsBuke > 0 ? "machi" : "buke";
}

/** 判定の文。指標ごとの言い方（高い・大きい・多い）を使う */
export function verdictText(m: Metric): string {
  const v = verdictOf(m);
  if (v === "unclear") return "― 灰色と白の違いははっきりしない";
  return `▲ ${v === "machi" ? "灰色" : "白"}の区画の跡が${m.word}（ずらしても同じ）`;
}

export function jishaText(m: Metric): string {
  if (!m.jishaStable) return "参考・赤と白：違いははっきりしない";
  return `参考・赤と白：${m.jishaVsBuke > 0 ? "赤" : "白"}の区画の跡が${m.word}（ずらしても同じ）`;
}

const range = (r: [number, number] | null, unit: string) => (r ? `${fmt(r[0], unit)}〜${fmt(r[1], unit)}` : "—");

export function cardsFrom(n: Numbers): Card[] {
  const out: Card[] = [];
  for (const key of CARD_KEYS) {
    const m = n.metrics.find((x) => x.key === key);
    if (!m) continue;
    let note: string | null = null;
    if (key === "meanElevationM") note = `コースの中の地面の標高は${fmt(n.courseTotal.elevMinM, "m")}〜${fmt(n.courseTotal.elevMaxM, "m")}です。灰色と白の差は、この幅に比べて小さい値です。`;
    if (key === "notFireproofShare") note = "準耐火造（燃えにくい造り）も数えています。";
    if (m.grayExcluded && m.grayExcluded.machi != null && key !== "meanElevationM") {
      const g = m.grayExcluded;
      const keepDir = g.stable && g.machiVsBuke === m.machiVsBuke;
      const s = `「御中間」「家来屋鋪」と書かれた灰色の区画を外すと、灰色は${fmt(g.machi, m.unit)}${m.stable ? (keepDir ? "（白との大小は同じ）" : "（白との大小が入れ替わる）") : ""}。`;
      note = note ? `${note}${s}` : s;
    }
    out.push({
      key, label: m.label, unit: m.unit, how: m.how,
      buke: fmt(m.values.buke, m.unit), machi: fmt(m.values.machi, m.unit), jisha: fmt(m.values.jisha, m.unit),
      bukeRange: range(m.range.buke, m.unit), machiRange: range(m.range.machi, m.unit), jishaRange: range(m.range.jisha, m.unit),
      verdict: verdictOf(m), verdictText: verdictText(m), jishaText: jishaText(m), note,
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
