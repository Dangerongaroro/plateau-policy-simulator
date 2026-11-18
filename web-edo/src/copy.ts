// 画面の文言・出典・色。用語は docs/edo/glossary.md にそろえる。
// URL は PLATEAU データカタログ（api.plateau.reearth.io/datacatalog/plateau-datasets、2026-11-17 調査）による。ハッシュ入りで、データ更新時に変わり得る。

/** 建物 LOD1 の 3D Tiles（文京区 2025）。LOD2 はコースの範囲で 3.4% の棟にしかないので、すべての棟がある LOD1 を使う（docs/edo/reports/impl.md） */
export const BLDG_LOD1 = "https://assets.cms.plateau.reearth.io/assets/2a/2e5263-b983-44aa-838d-ad12a80e438a/13105_bunkyo-ku_pref_2025_citygml_1_op_bldg_3dtiles_13105_bunkyo-ku_lod1/tileset.json";
export const GSI_PALE = "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png";

export const ATTR = {
  gsi: "地理院タイル（淡色地図）",
  gsiUrl: "https://maps.gsi.go.jp/development/ichiran.html",
  plateau: "3D都市モデル（Project PLATEAU）文京区（2025年度）（国土交通省）を加工して作成",
  plateauTerrain: "PLATEAU 文京区 地形",
  plateauUrl: "https://www.geospatial.jp/ckan/dataset/plateau-13105-bunkyo-ku-2025",
  edo: "国立国会図書館デジタルコレクション『江戸切絵図』（尾張屋版）／位置合わせ：CODH 江戸マップ（CC BY-SA 4.0）・日本版 Map Warper",
};

export const NOTICE = "古地図は数十mずれることがあります。1本ずつではなく区域の割合で見てください。切絵図には当時の表記がそのまま含まれます。";
/** スマホで出典欄を畳んだときの 1 行 */
export const ATTR_SHORT = "出典：国立国会図書館・CODH 江戸マップ・PLATEAU（国土交通省）・地理院タイル";

/** 土地の種類の色（Tools/edo/classify_edo.py の COLORS と同じ） */
export const LANDUSE_LEGEND: [string, string][] = [
  ["白（凡例では武家地）", "rgb(250,250,250)"], ["赤（凡例では寺社）", "rgb(214,50,40)"], ["灰色（凡例では町屋）", "rgb(110,110,110)"],
  ["道", "rgb(235,190,40)"], ["水", "rgb(40,110,220)"], ["緑地", "rgb(40,140,70)"],
];

/** 建物の用途の色（3D Tiles の bldg:usage の値） */
export const USE_COLORS: Record<string, string> = {
  "住宅": "#f2c14e",
  "共同住宅": "#e08a2e",
  "店舗等併用住宅": "#c95d63",
  "店舗等併用共同住宅": "#a63d40",
  "業務施設": "#3b6fb6",
  "商業施設": "#6a4c93",
  "文教厚生施設": "#2a9d8f",
};
export const USE_OTHER_COLOR = "#9a9a9a";
export const USE_LEGEND: [string, string][] = [
  ["住宅", USE_COLORS["住宅"]], ["共同住宅", USE_COLORS["共同住宅"]], ["店舗等併用住宅", USE_COLORS["店舗等併用住宅"]],
  ["店舗等併用共同住宅", USE_COLORS["店舗等併用共同住宅"]], ["業務施設", USE_COLORS["業務施設"]], ["商業施設", USE_COLORS["商業施設"]],
  ["文教厚生施設", USE_COLORS["文教厚生施設"]], ["そのほか・不明", USE_OTHER_COLOR],
];
/** 高さの色（m 以上）。高い順に並べる */
export const HEIGHT_STOPS: [number, string][] = [[45, "#08306b"], [30, "#2171b5"], [20, "#6baed6"], [10, "#c6dbef"], [0, "#f7fbff"]];
export const HEIGHT_LEGEND: [string, string][] = [["45m以上", "#08306b"], ["30〜45m", "#2171b5"], ["20〜30m", "#6baed6"], ["10〜20m", "#c6dbef"], ["10m未満", "#f7fbff"]];

export const CC_BY_SA_URL = "https://creativecommons.org/licenses/by-sa/4.0/deed.ja";
export const PLATEAU_POLICY_URL = "https://www.mlit.go.jp/plateau/site-policy/";

export const LICENSE: { head: string; lines: string[]; links?: [string, string][] }[] = [
  {
    head: "江戸切絵図",
    lines: [
      "国立国会図書館デジタルコレクションより。『本郷湯島絵図』を含む尾張屋版の9枚を使いました。",
      "尾張屋版（版元は尾張屋清七）は1849〜1862年に刊行されました。使った9枚は1850〜1856年ごろの刊で、『本郷湯島絵図』は1853年ごろの刊です。",
      "9枚とも、国立国会図書館でパブリックドメインとして公開されています（2026年11月18日に1枚ずつ確かめました）。申し込みなしで使えます。",
      "図を今の地図に合わせる位置合わせは、人文学オープンデータ共同利用センター（CODH）の「江戸マップ」のものです。",
      "CODHのサイトは、クリエイティブ・コモンズ 表示-継承 4.0（CC BY-SA 4.0）と表示しています。",
      "そのため、切絵図を含む画面（このアプリの地図、デモのスライドと動画）は、CC BY-SA 4.0として扱う考えです。",
      "切絵図の色を読み取った画像（区画の色分け）も同じです。出典を示し、作り変えたものも同じ条件にします。",
      "ただし、位置合わせした画像に限った利用条件は、まだ確かめていません。公開の前に確かめます。",
      "切絵図には当時の表記がそのまま含まれます。今では適切でない表現を含むことがあります。",
    ],
    links: [["CC BY-SA 4.0 の内容", CC_BY_SA_URL], ["CODH 江戸マップ", "https://codh.rois.ac.jp/edo-maps/"], ["本郷湯島絵図（国立国会図書館）", "https://dl.ndl.go.jp/pid/1286676"]],
  },
  {
    head: "PLATEAU",
    lines: [
      "3D都市モデル（Project PLATEAU）文京区（2025年度）（国土交通省）を加工して作成しました。",
      "建物・道路・地形・都市計画のデータを使いました。PLATEAUのサイトポリシーに従って使っています。",
    ],
    links: [["PLATEAU のサイトポリシー", PLATEAU_POLICY_URL]],
  },
  { head: "背景地図", lines: ["地理院タイル（淡色地図、国土地理院）を使いました。"] },
  {
    head: "読み取りと集計",
    lines: [
      "切絵図の色の読み取りと、区画の色ごとの集計は、この作品で行いました。",
      "結果は人による確認をしていません。",
    ],
  },
];
