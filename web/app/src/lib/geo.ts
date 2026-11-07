// 区間の中心線と、シミュレーションの座標（x: 中心線に沿った距離、y: 建物側からの横位置）を地図の経緯度に写す。
// 横断面は進行方向の左が建物側（RoadSection の定義・tools/sections の出力）。
// 中心線が横断面のどこにあるか（yRef）は、区間の source に「片側の車道の中心線」とあれば車道の中央、なければ横断面の中央とする。
import { sectionTotalWidth, type RoadSection } from "@pls/schema";

const R = 6378137;

export interface Track {
  lon0: number; lat0: number; kx: number; ky: number;
  pts: { e: number; n: number; s: number }[];
  length: number;
  /** 中心線の横断面上の位置（建物側からの距離 [m]） */
  yRef: number;
  /** シミュレーションの区間長と中心線の長さの比 */
  scale: number;
}

export function centerlineRef(section: RoadSection): number {
  const W = sectionTotalWidth(section);
  if (/片側の車道の中心線|車道の中心線/.test(section.source)) {
    let y = 0;
    for (const z of section.zones) {
      if (z.zone === "roadway") return y + z.widthM / 2;
      y += z.widthM;
    }
  }
  return W / 2;
}

export function makeTrack(section: RoadSection): Track | null {
  const cl = section.centerline;
  if (!cl || cl.length < 2) return null;
  const [lon0, lat0] = cl[0];
  const ky = (Math.PI / 180) * R;
  const kx = ky * Math.cos((lat0 * Math.PI) / 180);
  let s = 0;
  const pts = cl.map(([lon, lat], i) => {
    const e = (lon - lon0) * kx, n = (lat - lat0) * ky;
    if (i > 0) { const p = cl[i - 1]; s += Math.hypot(e - (p[0] - lon0) * kx, n - (p[1] - lat0) * ky); }
    return { e, n, s };
  });
  return { lon0, lat0, kx, ky, pts, length: s, yRef: centerlineRef(section), scale: s / section.lengthM };
}

/** 区間内の (x, y) → [経度, 緯度]。x は区間長で折り返す */
export function toLonLat(t: Track, x: number, y: number, L: number): [number, number] {
  const xm = ((x % L) + L) % L;
  const s = xm * t.scale;
  const pts = t.pts;
  let i = 1;
  while (i < pts.length - 1 && pts[i].s < s) i++;
  const a = pts[i - 1], b = pts[i];
  const seg = b.s - a.s || 1;
  const f = Math.min(1, Math.max(0, (s - a.s) / seg));
  const te = (b.e - a.e) / seg, tn = (b.n - a.n) / seg;
  // 進行方向の左の法線（東・北の座標で反時計回りに 90°）
  const ne = -tn, nn = te;
  const off = t.yRef - y;
  const e = a.e + (b.e - a.e) * f + ne * off;
  const n = a.n + (b.n - a.n) * f + nn * off;
  return [t.lon0 + e / t.kx, t.lat0 + n / t.ky];
}

/** 横断面の帯（y0〜y1）を中心線に沿った多角形にする */
export function bandPolygon(t: Track, y0: number, y1: number, L: number, steps = 40): [number, number][] {
  const left: [number, number][] = [], right: [number, number][] = [];
  for (let k = 0; k <= steps; k++) {
    const x = (L * k) / steps - (k === steps ? 1e-6 : 0);
    left.push(toLonLat(t, x, y0, L));
    right.push(toLonLat(t, x, y1, L));
  }
  return [...left, ...right.reverse()];
}
