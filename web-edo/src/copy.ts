// 画面の文言・出典・色。用語は docs/edo/glossary.md にそろえる。
// URL は PLATEAU データカタログ（api.plateau.reearth.io/datacatalog/plateau-datasets、2026-11-17 調査）による。ハッシュ入りで、データ更新時に変わり得る。

/** 建物 LOD1 の 3D Tiles（文京区 2025）。LOD2 はコースの範囲で約 4% の棟にしかないので、すべての棟がある LOD1 を使う（docs/edo/reports/impl.md） */
export const BLDG_LOD1 = "https://assets.cms.plateau.reearth.io/assets/2a/2e5263-b983-44aa-838d-ad12a80e438a/13105_bunkyo-ku_pref_2025_citygml_1_op_bldg_3dtiles_13105_bunkyo-ku_lod1/tileset.json";
export const GSI_PALE = "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png";

export const ATTR = {
  gsi: "地理院タイル（淡色地図）",
  gsiUrl: "https://maps.gsi.go.jp/development/ichiran.html",
  plateau: "3D都市モデル（Project PLATEAU）文京区（2025年度）（国土交通省）を加工して作成",
  plateauTerrain: "PLATEAU 文京区 地形（dem）",
  plateauUrl: "https://www.geospatial.jp/ckan/dataset/plateau-13105-bunkyo-ku-2025",
  edo: "国立国会図書館デジタルコレクション『江戸切絵図』（尾張屋版）／位置合わせ：CODH 江戸マップ・日本版 Map Warper",
};

export const NOTICE = "古地図は数十mずれることがあります。1本ずつではなく区域の割合で見てください。";

/** 土地の種類の色（Tools/edo/classify_edo.py の COLORS と同じ） */
export const LANDUSE_LEGEND: [string, string][] = [
  ["武家地", "rgb(250,250,250)"], ["寺社", "rgb(214,50,40)"], ["町屋", "rgb(110,110,110)"],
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

export const LICENSE = [
  {
    head: "江戸切絵図",
    lines: [
      "国立国会図書館デジタルコレクション『〔江戸切絵図〕. 本郷湯島絵図』（尾張屋清七、嘉永2〜文久2年刊、doi:10.11501/1286676）ほか、尾張屋版9枚を使いました。",
      "国立国会図書館デジタルコレクションで、保護期間満了としてインターネット公開されている画像です（IIIF の表示はパブリックドメイン・マーク）。申し込みなしで使えます。",
      "位置合わせ：ROIS-DS 人文学オープンデータ共同利用センター（CODH）「江戸マップ」が日本版 Map Warper で位置を合わせた画像を使いました。CODH のサイトは CC BY-SA 4.0 と表示しています。これに従い、出典を示し、色を読み取った画像も同じ条件で扱います。",
      "切絵図には当時の表記がそのまま含まれます。現代では適切でない表現を含むことがあります。",
    ],
  },
  {
    head: "PLATEAU",
    lines: [
      "3D都市モデル（Project PLATEAU）文京区（2025年度）（国土交通省）を加工して作成。建物（3D Tiles・CityGML）、道路、地形、都市計画決定情報を使いました。",
    ],
  },
  { head: "背景地図", lines: ["地理院タイル（淡色地図、国土地理院）。"] },
  {
    head: "読み取りと集計",
    lines: [
      "切絵図の色から土地の種類を読み取る処理と、区域ごとの集計は、この作品で行いました。結果は人による確認をしていません。",
    ],
  },
];
