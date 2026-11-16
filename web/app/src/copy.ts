// 画面の語（work/redesign/D2-copy.md の用語集・表をそのまま写したもの）。内部の語（RuleSpec・シード・キャッシュ・基準線など）は画面に出さない。
import type { MetricKey } from "@pls/schema";

export const APP_NAME = "道の条文ラボ";
export const APP_TAGLINE = "PLATEAUの道路と建物で、条文の改正の実験場";

export type Mob = "pedestrian" | "bicycle" | "escooter" | "escooter_sidewalk" | "delivery_robot" | "car" | "av_l4";
export type ZoneKey = "sidewalk" | "sidewalk_bike" | "bike_lane" | "roadway";
export const MOBS: Mob[] = ["pedestrian", "bicycle", "escooter", "escooter_sidewalk", "delivery_robot", "car", "av_l4"];
export const ZONES: ZoneKey[] = ["sidewalk", "sidewalk_bike", "bike_lane", "roadway"];

export const MOB_LABEL: Record<Mob, string> = {
  pedestrian: "歩行者",
  bicycle: "自転車",
  escooter: "電動キックボード（車道モード）",
  escooter_sidewalk: "電動キックボード（歩道モード）",
  delivery_robot: "自動配送ロボット",
  car: "自動車",
  av_l4: "自動運転車（レベル4）",
};
export const ZONE_LABEL: Record<ZoneKey, string> = {
  sidewalk: "歩道",
  sidewalk_bike: "歩道上の自転車通行部分",
  bike_lane: "自転車専用通行帯",
  roadway: "車道",
};
export const SIGN_LABEL: Record<string, string> = {
  bicycle_sidewalk_ok: "普通自転車歩道通行可",
  sidewalk_bike_part: "普通自転車通行指定部分",
  bike_lane_designated: "自転車専用通行帯",
};
export const ACCESS_LABEL: Record<string, string> = { allowed: "通行可", conditional: "条件つき", prohibited: "禁止" };
export const SOURCE_LABEL: Record<string, string> = { law: "条文", interpretation: "解釈", baseline: "基準線", unspecified: "定めなし" };

/** 指標（D2 (2) 指標の名前） */
export interface MetricDef { table: string; sentence: string; lowerIsBetter: boolean; unit: string; kind: "count" | "ratio" | "los"; }
export const METRICS: Record<MetricKey, MetricDef> = {
  ped_conflict_near_miss: { table: "歩行者のヒヤリハット", sentence: "歩行者と自転車などのヒヤリハット", lowerIsBetter: true, unit: "件（100m・1時間あたり）", kind: "count" },
  ped_conflict_severe: { table: "歩行者との重大な接近", sentence: "歩行者との重大な接近", lowerIsBetter: true, unit: "件（100m・1時間あたり）", kind: "count" },
  micro_car_close_pass_same: { table: "車による近接追い越し（同じ通行帯）", sentence: "同じ通行帯での車による近接追い越し", lowerIsBetter: true, unit: "件（100m・1時間あたり）", kind: "count" },
  micro_car_close_pass_adjacent: { table: "車による近接追い越し（隣の通行帯）", sentence: "隣の通行帯からの車による近接追い越し", lowerIsBetter: true, unit: "件（100m・1時間あたり）", kind: "count" },
  micro_car_near_miss: { table: "車との50cm未満の接近", sentence: "自転車などと車の50cm未満の接近", lowerIsBetter: true, unit: "件（100m・1時間あたり）", kind: "count" },
  zone_switches: { table: "歩道と車道の行き来", sentence: "歩道と車道の行き来", lowerIsBetter: true, unit: "回（100m・1時間あたり）", kind: "count" },
  violation_share: { table: "ルールに反した通行の割合", sentence: "ルールに反した場所を通る時間の割合", lowerIsBetter: true, unit: "%", kind: "ratio" },
  ped_speed_ratio: { table: "歩行者の歩く速さ", sentence: "歩行者の歩く速さ", lowerIsBetter: false, unit: "%（望む速さに対して）", kind: "ratio" },
  ped_density_max: { table: "歩道の最も混む所", sentence: "歩道の最も混む所の人の多さ", lowerIsBetter: true, unit: "人/m²", kind: "count" },
  ped_los: { table: "歩道の歩きやすさ", sentence: "歩道の歩きやすさ", lowerIsBetter: true, unit: "A〜F", kind: "los" },
  served_demand_ratio: { table: "通行できた割合", sentence: "区間を通行できた割合", lowerIsBetter: false, unit: "%", kind: "ratio" },
  corner_conflict: { table: "角での出会い頭", sentence: "通りの先の角での出会い頭", lowerIsBetter: true, unit: "件（1時間あたり）", kind: "count" },
};

/** 漢数字（〇〜九千九百九十九）を算用数字に */
function kanjiToInt(s: string): number {
  const d: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let total = 0, cur = 0;
  for (const ch of s) {
    if (ch in d) cur = d[ch];
    else {
      const u = ch === "十" ? 10 : ch === "百" ? 100 : 1000;
      total += (cur || 1) * u; cur = 0;
    }
  }
  return total + cur;
}
/** 条の位置を画面の書き方に（第十七条の二第一項 → 第17条の2第1項） */
export function pathJa(path: string): string {
  return path.replace(/(第|の)([〇一二三四五六七八九十百千]+)/g, (_, p: string, k: string) => `${p}${kanjiToInt(k)}`);
}
export const articleTitle = (a: { lawTitle: string; articlePath: string }) => `${a.lawTitle} ${pathJa(a.articlePath)}`;

export const num = (v: number, d = 0) => v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: d });
/** 変化率の書き方（D2 3.2）: 絶対値が 10 以上なら整数、未満なら小数 1 桁 */
export const pctAbs = (p: number) => { const a = Math.abs(p); return a >= 10 ? num(a, 0) : num(a, 1); };
/** カードの符号つきの率（マイナスは U+2212） */
export const pctSigned = (p: number) => `${p < 0 ? "−" : "＋"}${pctAbs(p)}%`;
export const signed = (v: number, d = 1) => `${v < 0 ? "−" : "＋"}${num(Math.abs(v), d)}`;
export const fmtElapsed = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const fmtDuration = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}分${Math.floor(s % 60)}秒` : `${Math.max(1, Math.round(s))}秒`);

/** 「9時9分ごろ」（日が違えば「11月9日9時9分ごろ」） */
export function clockText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const hm = `${d.getHours()}時${d.getMinutes() ? `${d.getMinutes()}分` : ""}ごろ`;
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? hm : `${d.getMonth() + 1}月${d.getDate()}日${hm}`;
}
/** AI が使えない期間の文（設定と条文の画面で使う） */
export function untilText(retryAt: string | undefined, now = new Date()): string {
  if (!retryAt) return "今は使えません";
  if (new Date(retryAt).getTime() <= now.getTime()) return `${clockText(retryAt, now)}を過ぎたので、使える可能性があります`;
  return `${clockText(retryAt, now)}まで使えません`;
}

export const ATTR = {
  plateau: "3D都市モデル（Project PLATEAU）千代田区（2025年度）（国土交通省）を加工して作成",
  plateauUrl: "https://www.geospatial.jp/ckan/dataset/plateau-13101-chiyoda-ku-2025",
  gsi: "地理院タイル（国土地理院）",
  gsiUrl: "https://maps.gsi.go.jp/development/ichiran.html",
  osm: "© OpenStreetMap contributors（ODbL）",
  osmUrl: "https://www.openstreetmap.org/copyright",
  jartic: "「交通規制情報」（公益財団法人日本道路交通情報センター）を加工して作成",
  jarticUrl: "https://www.jartic.or.jp/service/opendata/",
  egov: "e-Govの法令データを利用。表示する改正案は試案で、法的な効力はありません。",
  egovUrl: "https://laws.e-gov.go.jp/",
};
