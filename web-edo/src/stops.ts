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

const BASE: Layers = { bunkyo: false, edo: true, landuse: false, buildings: false, narrow: false, exaggeration: 2 };

export function buildStops(c: Course, n: Numbers): Stop[] {
  const P = Object.fromEntries(c.places.map((p) => [p.id, p]));
  const num = (id: string) => placeById(n, id);
  const k = num("kikuzaka"), t = num("tandan"), h3 = num("hongo3");
  const total = n.courseTotal;
  const cam = (id: string, range: number, headingDeg: number, pitchDeg: number): Camera => ({ lon: P[id].lon, lat: P[id].lat, range, headingDeg, pitchDeg });
  return [
    {
      id: "bunkyo", title: "文京区全体", place: "",
      body: [
        "尾張屋版の江戸切絵図（1849〜1862年刊）9枚をつなぎ、今の道（PLATEAUの道路、白）と重ねました。",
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
      id: "landuse", title: "土地の種類", place: P.akamon.name,
      body: [
        "切絵図の色を読み取り、土地の種類で塗り分けました。武家地は白、寺社は赤、町屋は灰、道は黄です。",
        "東の広い白い区域は、加賀藩の上屋敷の跡です。今の東京大学の本郷の敷地にあたります。",
        `読み取りの当たり具合：調整に使っていない${n.classify.holdoutN}点で、目で見た種類との一致は${fmt(n.classify.holdoutAccuracy, "%")}です。寺社は外れが多めです。`,
      ],
      layers: { ...BASE, landuse: true },
      camera: cam("akamon", 900, 200, -45),
    },
    {
      id: "buildings", title: "今の建物", place: P.hongo3.name,
      body: [
        "PLATEAUの今の建物を立て、用途で色分けしました。高さは強調していません。",
        "町屋の跡（灰）と武家地の跡（白）で、建物の様子を比べます。1棟ずつではなく、区域の割合で見てください。",
        `${P.hongo3.name}の周り${c.radiusM}mでは、建物の足元が地面の${fmt(h3?.coverage, "%")}を占めます（コース全体では${fmt(total.coverage, "%")}）。`,
      ],
      layers: { ...BASE, landuse: true, buildings: true, exaggeration: 1 },
      camera: cam("hongo3", 1100, 210, -48),
    },
    {
      id: "cards", title: "数で比べる", place: "",
      body: [
        "切絵図の区域ごとに、今の建物と道を集めました。",
        "切絵図を東西南北に20m・40mずらしても大小の向きが変わらない指標だけを「違いがある」としています。",
      ],
      layers: { ...BASE, landuse: true, buildings: true, exaggeration: 1 },
      camera: cam("hongo3", 1600, 220, -55),
      cards: true,
    },
    {
      id: "kikuzaka", title: "細い道", place: P.kikuzaka.name,
      body: [
        `赤い線は幅4m未満の道です（PLATEAUの道路の形から求めた幅）。`,
        `菊坂の谷の周り${c.radiusM}mでは、道の${fmt(k?.narrowRoadShare, "%")}が幅4m未満です。コース全体の${fmt(total.narrowRoadShare, "%")}より多くなっています。`,
        "ただし、町屋の跡と武家地の跡で比べると、幅4m未満の道の割合に、はっきりした違いはありません。谷の細い道を、江戸の土地の種類だけで説明することはできません。",
      ],
      layers: { ...BASE, narrow: true },
      camera: cam("kikuzaka", 600, 120, -40),
    },
    {
      id: "tandan", title: "坂", place: P.tandan.name,
      body: [
        `台地の縁の坂です。周り${c.radiusM}mの標高は約${fmt(t?.elevMinM, "m")}から約${fmt(t?.elevMaxM, "m")}まであります。高さは${BASE.exaggeration}倍に強調しています。`,
        `ここでも幅4m未満の道が${fmt(t?.narrowRoadShare, "%")}を占めます。`,
        `建物の足元が占める割合は${fmt(t?.coverage, "%")}です。`,
      ],
      layers: { ...BASE, narrow: true },
      camera: cam("tandan", 500, 70, -30),
    },
    {
      id: "limits", title: "限界と出典", place: "",
      body: [
        "古地図は数十mずれることがあります。1本の道や1棟の建物について、江戸の何だったかは言えません。",
        "区域の割合で示し、ずらしても向きが変わらない指標だけを「違いがある」としました。",
        "切絵図には当時の表記がそのまま含まれます。",
      ],
      layers: { ...BASE, landuse: true },
      camera: cam("hongo3", 2200, 230, -50),
      limits: true,
    },
  ];
}
