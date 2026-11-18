// 立ち寄り点（場面）の並びと、各場面で見せる層・カメラ・説明の文。
// 文の中の数は、すべて numbers.json（docs/edo/numbers.md と同じ値）から入れる。
import { fmt, placeById } from "./cards.ts";
import type { Course, Numbers } from "./types.ts";

export interface Layers {
  /** 文京区全体の切絵図（導入の場面だけ） */
  bunkyo: boolean;
  /** 本郷の切絵図 */
  edo: boolean;
  landuse: boolean;
  buildings: boolean;
  narrow: boolean;
  /** 地形の高さの強調（1 なら強調なし） */
  exaggeration: number;
}

export interface Camera { lon: number; lat: number; range: number; headingDeg: number; pitchDeg: number }

export interface Stop {
  id: string;
  /** 見出し（体言） */
  title: string;
  /** 場所の名前（場所のない場面は空） */
  place: string;
  body: string[];
  layers: Layers;
  camera: Camera;
  /** 数のカードを出す */
  cards?: boolean;
  /** 限界と出典の場面 */
  limits?: boolean;
}

/** 半径 r の 2 つの円（中心は緯度経度）が重なる面積の、1 つの円に対する割合（0〜1）。監査 2 の中-3 */
export function circleOverlapShare(lat1: number, lon1: number, lat2: number, lon2: number, r: number): number {
  const R = 6378137, rad = Math.PI / 180;
  const dy = (lat2 - lat1) * rad * R, dx = (lon2 - lon1) * rad * R * Math.cos(((lat1 + lat2) / 2) * rad);
  const d = Math.hypot(dx, dy);
  if (d >= 2 * r) return 0;
  const area = 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
  return area / (Math.PI * r * r);
}

const BASE: Layers = { bunkyo: false, edo: true, landuse: false, buildings: false, narrow: false, exaggeration: 2 };

export function buildStops(c: Course, n: Numbers): Stop[] {
  const P = Object.fromEntries(c.places.map((p) => [p.id, p]));
  const num = (id: string) => placeById(n, id);
  const k = num("kikuzaka"), t = num("tandan"), h3 = num("hongo3");
  const total = n.courseTotal;
  const ov = Math.round(circleOverlapShare(P.kikuzaka.lat, P.kikuzaka.lon, P.tandan.lat, P.tandan.lon, c.radiusM) * 10);
  const cam = (id: string, range: number, headingDeg: number, pitchDeg: number): Camera => ({ lon: P[id].lon, lat: P[id].lat, range, headingDeg, pitchDeg });
  const nr = n.metrics.find((m) => m.key === "narrowRoadShare");
  const pj = n.classify.precision_jisha;
  const acc = `${fmt(n.classify.holdoutAccuracy, "%")}（誤差を見込んだ幅は${fmt(n.classify.holdoutCi[0], "%")}〜${fmt(n.classify.holdoutCi[1], "%")}）`;
  // 細い道の場面の文は、データの向きから作る（データに合わない文を出さない）
  const narrowZone = nr && nr.stable
    ? `灰色と白の区画の跡では、${nr.machiVsBuke > 0 ? "灰色" : "白"}のほうが幅4m未満の道が多く、ずらしても同じです。`
    : "灰色と白の区画の跡では、幅4m未満の道の割合に違いははっきりしません。";
  const narrowJisha = nr && nr.jishaStable
    ? `赤（寺社）の区画の跡は、ずらしても白より幅4m未満の道が${nr.jishaVsBuke > 0 ? "多く" : "少なく"}なっています。谷の周りの${fmt(k?.zoneShare.jisha, "%")}が赤の区画の跡です。`
      + (pj ? `ただし、赤と読んだ${pj.n}点のうち、正しかったのは${fmt(pj.value, "%")}でした。参考の値です。` : "")
    : "赤（寺社）の区画の跡と白の区画の跡でも、違いははっきりしません。";
  return [
    {
      id: "bunkyo", title: "文京区全体", place: "",
      body: [
        "尾張屋版の江戸切絵図9枚（1850〜1856年ごろの刊）をつなぎ、今の道（白）と重ねました。",
        "今の道・建物・地形は、国土交通省の3D都市モデル「PLATEAU（プラトー）」のデータです。",
        "「切絵図の濃さ」を下げると、今の道が見えます。道筋を見比べてください。",
        `コースは${c.courseName}です。「次へ」で本郷へ寄ります。`,
      ],
      layers: { ...BASE, bunkyo: true, edo: false, exaggeration: 1 },
      camera: { lon: 139.7433, lat: 35.7064, range: 9000, headingDeg: 0, pitchDeg: -89 },
    },
    {
      id: "terrain", title: "台地と谷", place: P.hongo3.name,
      body: [
        `PLATEAUの地形に切絵図を貼りました。高さを${BASE.exaggeration}倍に強調しています。`,
        `本郷三丁目の地面の高さは標高約${fmt(h3?.elevationM, "m")}です。本郷通りは台地の上を通ります。`,
        `西の菊坂の谷は標高約${fmt(k?.elevationM, "m")}で、台地より低くなっています。`,
      ],
      layers: { ...BASE },
      camera: cam("hongo3", 1500, 250, -28),
    },
    {
      id: "landuse", title: "区画の色", place: P.akamon.name,
      body: [
        "切絵図の色を読み取って、区画を塗り分けました。凡例では、白は武家地、灰色は町屋、赤は寺社です。道は黄です。",
        "画面の右（東）の広い白い区画は、加賀藩の上屋敷の跡です。今の東京大学の本郷の敷地にあたります。",
        "灰色の区画には「御中間」「家来屋鋪」と書かれたものもあります。灰色がすべて町人の町だったとは限りません。",
        `色の読み取りを、調整に使っていない${n.classify.holdoutN}点で確かめました。目で見た色との一致は${acc}です。`,
      ],
      layers: { ...BASE, landuse: true },
      camera: cam("akamon", 1000, 0, -55),
    },
    {
      id: "buildings", title: "今の建物", place: P.hongo3.name,
      body: [
        "PLATEAUの今の建物を立て、用途で色分けしました。高さは強調していません。",
        "灰色の区画の跡と白の区画の跡で、建物の様子を比べます。1棟ずつではなく、区域の割合で見てください。",
        `${P.hongo3.name}の周り${c.radiusM}mでは、建物の足元が地面の${fmt(h3?.coverage, "%")}を占めます（コース全体では${fmt(total.coverage, "%")}）。`,
      ],
      layers: { ...BASE, landuse: true, buildings: true, exaggeration: 1 },
      camera: cam("hongo3", 1100, 210, -48),
    },
    {
      id: "cards", title: "数で比べる", place: "",
      body: [
        "切絵図の区画の色ごとに、今の建物と道を集計しました。",
        "切絵図を東西南北に20m・40mずらしても、灰色と白の大小が入れ替わらない指標だけを「違いがある」としています。",
        "数は重なりを示すもので、理由を示すものではありません。",
      ],
      layers: { ...BASE, landuse: true, buildings: true, exaggeration: 1 },
      camera: cam("hongo3", 1600, 220, -55),
      cards: true,
    },
    {
      id: "kikuzaka", title: "細い道", place: P.kikuzaka.name,
      body: [
        `赤い線は幅4m未満の道です（PLATEAUの道路の形から求めた幅）。`,
        `菊坂の谷の周り${c.radiusM}mでは、道の${fmt(k?.narrowRoadShare, "%")}が幅4m未満です。コース全体（${fmt(total.narrowRoadShare, "%")}）より多くなっています。`,
        `道の端にできる短い切れ端を除いても${fmt(k?.narrowRoadShareNoSpur, "%")}で、コース全体の${fmt(total.narrowRoadShareNoSpur, "%")}より多いままです。`,
        narrowZone,
        narrowJisha,
      ],
      layers: { ...BASE, narrow: true },
      camera: cam("kikuzaka", 600, 120, -40),
    },
    {
      id: "tandan", title: "坂", place: P.tandan.name,
      body: [
        `台地の縁の坂です。周り${c.radiusM}mの標高は約${fmt(t?.elevMinM, "m")}から約${fmt(t?.elevMaxM, "m")}まであります。高さは${BASE.exaggeration}倍に強調しています。`,
        `この範囲は、菊坂の谷の周り${c.radiusM}mと約${ov}割が重なっています。そのため、同じ道を一部、二重に数えています。`,
        `重なりを含めて、幅4m未満の道は${fmt(t?.narrowRoadShare, "%")}です（短い切れ端を除くと${fmt(t?.narrowRoadShareNoSpur, "%")}）。`,
        `建物の足元が占める割合は${fmt(t?.coverage, "%")}です。`,
      ],
      layers: { ...BASE, narrow: true },
      camera: cam("tandan", 500, 70, -30),
    },
    {
      id: "limits", title: "限界と出典", place: "",
      body: [
        "古地図は数十mずれることがあります。1本の道や1棟の建物について、江戸の何だったかは言えません。",
        "区域の割合で示し、ずらしても大小が入れ替わらない指標だけを「違いがある」としました。",
        "数は今の街と江戸の区画の重なりを示すもので、街の形の理由を示すものではありません。",
        "切絵図には当時の表記がそのまま含まれます。",
      ],
      layers: { ...BASE, landuse: true },
      camera: cam("hongo3", 2200, 230, -50),
      limits: true,
    },
  ];
}
