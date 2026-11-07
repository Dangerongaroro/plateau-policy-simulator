// 色の意味を全画面でそろえるための一か所（土台のトークンは theme.css）。CSS の変数（applyColorVars）・地図（Cesium）・2D 横断面（Canvas）・グラフが同じ値を使う。
// 主体の色は Okabe-Ito（色覚の多様性に配慮した 8 色）から選ぶ。改善／悪化は青緑／赤橙（赤と緑の対比を避ける）。
import type { Mobility, Source, Zone } from "@pls/schema";

/** 主体の色（凡例・地図・2D 横断面・グラフで共通） */
export const MOBILITY_COLORS: Record<Mobility, string> = {
  pedestrian: "#0072B2",        // 青
  bicycle: "#009E73",           // 青緑
  escooter: "#D55E00",          // 朱
  escooter_sidewalk: "#E69F00", // 橙
  delivery_robot: "#CC79A7",    // 赤紫
  car: "#3B3B3B",               // 黒に近い灰
  av_l4: "#56B4E9",             // 空色
};
/** 主体の点の大きさ（近くで見たときの px の基準。地図は距離で拡大縮小する） */
export const MOBILITY_SIZE: Record<Mobility, number> = {
  pedestrian: 8, bicycle: 9, escooter: 9, escooter_sidewalk: 9, delivery_robot: 10, car: 13, av_l4: 13,
};
/** 違反走行の縁 */
export const VIOLATION_COLOR = "#E0102B";

/** 区画の色（地面の帯・横断面図） */
export const ZONE_COLORS: Record<Zone, string> = {
  sidewalk: "#E7DCC5",
  sidewalk_bike: "#F2CFA0",
  bike_lane: "#9CCBE0",
  roadway: "#9097A0",
};
/** 区画の上に置く文字の色（コントラスト用） */
export const ZONE_INK: Record<Zone, string> = { sidewalk: "#4a3f2c", sidewalk_bike: "#5a3d12", bike_lane: "#123f55", roadway: "#ffffff" };

/** 出どころ: 条文＝青、解釈＝紫、基準線＝灰、定めなし＝灰の点線枠 */
export const SOURCE_COLORS: Record<Source, { fg: string; bg: string; line: string }> = {
  law: { fg: "#0031d8", bg: "#e8f1fe", line: "#9db7f9" },
  interpretation: { fg: "#6D28D9", bg: "#F1EAFE", line: "#D3C1FA" },
  baseline: { fg: "#5B6472", bg: "#F0F1F3", line: "#D5D9DE" },
  unspecified: { fg: "#6B7280", bg: "#FFFFFF", line: "#9AA1AA" },
};
export const SOURCE_LABELS: Record<Source, string> = {
  law: "条文", interpretation: "解釈", baseline: "基準線", unspecified: "定めなし",
};
/** 表の中の 1 文字の印 */
export const SOURCE_MARKS: Record<Source, string> = { law: "条", interpretation: "解", baseline: "基", unspecified: "無" };
/** 人が修正した印 */
export const EDITED_COLOR = "#ac3e00";

/** 通行: 可＝緑、条件つき＝琥珀、禁止＝灰の斜線 */
export const ACCESS_COLORS = {
  allowed: { fg: "#115a36", bg: "#e6f5ec", line: "#71c598" },
  conditional: { fg: "#6e5600", bg: "#fff0b3", line: "#ffc700" },
  prohibited: { fg: "#4B5563", bg: "#EEF0F2", line: "#C4C9CF" },
} as const;

/** 改善＝青 ▼、悪化＝赤 ▲（日本の株価表示の作法。大きいほど良い指標は矢印の向きが逆になる） */
export const CHANGE_COLORS = {
  better: { fg: "#0031d8", bg: "#e8f1fe" },
  worse: { fg: "#ce0000", bg: "#fdeeee" },
  same: { fg: "#6B7280", bg: "#F3F4F6" },
} as const;

/** 仮定（条文からは決まらない値）の黄色 */
export const ASSUMPTION_COLORS = { band: "#ffd43d", bg: "#fbf5e0", fg: "#6e5600" };

/** アクセント（深い青）と地の色 */
export const UI_COLORS = {
  accent: "#0017c1", accentStrong: "#00118f", accentWeak: "#e8f1fe",
  ink: "#1a1a1a", muted: "#666666", line: "#cccccc", bg: "#FFFFFF", bg2: "#f8f8fb", bg3: "#f2f2f2",
};

/** 比較のシナリオの色（主体の色とは別の系統。基準線は濃い灰） */
export const SERIES_COLORS = ["#4d4d4d", "#0017c1", "#ac3e00", "#197a4b", "#6D28D9", "#927200", "#BE185D", "#0055ad"];

/** CSS の変数として :root に書く（styles.css はこの変数を使う） */
export function applyColorVars(root: HTMLElement = document.documentElement) {
  const v: Record<string, string> = {
    "--accent": UI_COLORS.accent, "--accent-strong": UI_COLORS.accentStrong, "--accent-weak": UI_COLORS.accentWeak,
    "--ink": UI_COLORS.ink, "--muted": UI_COLORS.muted, "--line": UI_COLORS.line, "--bg": UI_COLORS.bg, "--bg2": UI_COLORS.bg2, "--bg3": UI_COLORS.bg3,
    "--better": CHANGE_COLORS.better.fg, "--better-bg": CHANGE_COLORS.better.bg,
    "--worse": CHANGE_COLORS.worse.fg, "--worse-bg": CHANGE_COLORS.worse.bg,
    "--assume": ASSUMPTION_COLORS.band, "--assume-bg": ASSUMPTION_COLORS.bg, "--assume-fg": ASSUMPTION_COLORS.fg,
    "--edited": EDITED_COLOR, "--viol": VIOLATION_COLOR,
  };
  for (const [s, c] of Object.entries(SOURCE_COLORS)) { v[`--src-${s}`] = c.fg; v[`--src-${s}-bg`] = c.bg; v[`--src-${s}-line`] = c.line; }
  for (const [a, c] of Object.entries(ACCESS_COLORS)) { v[`--acc-${a}`] = c.fg; v[`--acc-${a}-bg`] = c.bg; v[`--acc-${a}-line`] = c.line; }
  for (const [z, c] of Object.entries(ZONE_COLORS)) v[`--zone-${z}`] = c;
  for (const [k, val] of Object.entries(v)) root.style.setProperty(k, val);
}

export const ACCESS_LABELS: Record<string, string> = { allowed: "通行可", conditional: "条件つき", prohibited: "禁止" };
export const STATUS_LABELS: Record<string, string> = {
  permitted: "通行可", prohibited: "禁止", notification_required: "届出が必要", permit_required: "許可が必要",
};
export const DUTY_LABELS: Record<string, string> = { none: "なし", no_obstruct: "妨げない", slow: "徐行", stop_when_obstructing: "妨げるとき一時停止" };
export const POSITION_LABELS: Record<string, string> = { any: "指定なし", roadway_side: "車道寄り", left_edge: "左側端" };
export const HELMET_LABELS: Record<string, string> = { required: "義務", effort: "努力義務", none: "規定なし" };

/** 短い主体名（グラフ・狭い表用） */
export const MOBILITY_SHORT: Record<Mobility, string> = {
  pedestrian: "歩行者", bicycle: "自転車", escooter: "キックボード（車道）", escooter_sidewalk: "キックボード（歩道）",
  delivery_robot: "配送ロボット", car: "自動車", av_l4: "自動運転車 L4",
};
export const ZONE_SHORT: Record<Zone, string> = { sidewalk: "歩道", sidewalk_bike: "歩道の自転車通行部分", bike_lane: "自転車専用通行帯", roadway: "車道" };

/**
 * 変化の矢印と色。矢印は値の増減（▲ 増・▼ 減）、色は良し悪し（悪化＝赤・改善＝青）。
 * significant が false（乱数のゆらぎの範囲）なら灰。
 */
export function changeMark(lowerIsBetter: boolean, diff: number, significant: boolean): { arrow: string; cls: "good" | "bad" | "flat"; label: string } {
  const arrow = diff > 0 ? "▲" : diff < 0 ? "▼" : "＝";
  if (!significant || diff === 0) return { arrow, cls: "flat", label: "ゆらぎの範囲" };
  const good = lowerIsBetter ? diff < 0 : diff > 0;
  return { arrow, cls: good ? "good" : "bad", label: good ? "改善" : "悪化" };
}

/**
 * ⑤ 都市の地図の色分け。危険の目安の差: 上がる＝赤の濃淡（3 段）、下がる＝青の濃淡、変わらない＝薄い灰。
 * 規則の当てはめ: 案で通れるようになる＝濃い緑、基準でも通れる＝薄い緑、案で通れなくなる＝朱、通れない＝薄い灰。
 * 値は theme.css の DADS のトークン（red / blue / lightblue / green / gray）から。
 */
export const CITY_COLORS = {
  up: ["#ff7171", "#ec0000", "#a90000"],
  down: ["#57b8ff", "#3460fb", "#0017c1"],
  /** 差の段の境（危険の目安の差の絶対値） */
  steps: [0.02, 0.1, 0.2],
  accessOnly: "#6b6b6b",
  same: "#a3a3a3",
  outside: "#d4d4d4",
  newAllowed: "#197a4b",
  allowed: "#71c598",
  lost: "#D55E00",
  notAllowed: "#c8c8c8",
  selected: "#00118f",
} as const;
