// PLATEAU の地形の格子（terrain.bin）から高さを引く。範囲の外は、縁の値から BASE_ORTHO_M へなだらかに寄せる。
import type { TerrainMeta } from "../types.ts";

/** 範囲の外の高さ（標高 m）。範囲の外は平らにし、縁から FADE_M かけて寄せる */
export const BASE_ORTHO_M = 20;
export const FADE_M = 300;
const M_PER_DEG_LAT = 110950;

export class TerrainGrid {
  constructor(readonly meta: TerrainMeta, readonly cm: Int16Array) {
    if (cm.length !== meta.width * meta.height) throw new Error(`terrain.bin の大きさが合いません（${cm.length}）`);
  }

  /** 格子の中の標高（m、双一次補間）。範囲の外は縁の値 */
  private inside(lon: number, lat: number): number {
    const m = this.meta;
    const fx = Math.min(Math.max((lon - m.west) / (m.east - m.west), 0), 1) * (m.width - 1);
    const fy = Math.min(Math.max((m.north - lat) / (m.north - m.south), 0), 1) * (m.height - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(x0 + 1, m.width - 1), y1 = Math.min(y0 + 1, m.height - 1);
    const tx = fx - x0, ty = fy - y0;
    const v = (x: number, y: number) => this.cm[y * m.width + x] / 100;
    return (v(x0, y0) * (1 - tx) + v(x1, y0) * tx) * (1 - ty) + (v(x0, y1) * (1 - tx) + v(x1, y1) * tx) * ty;
  }

  /** 範囲の外までの距離 [m]（中なら 0） */
  private outside(lon: number, lat: number): number {
    const m = this.meta;
    const kx = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
    const dx = lon < m.west ? (m.west - lon) * kx : lon > m.east ? (lon - m.east) * kx : 0;
    const dy = lat < m.south ? (m.south - lat) * M_PER_DEG_LAT : lat > m.north ? (lat - m.north) * M_PER_DEG_LAT : 0;
    return Math.hypot(dx, dy);
  }

  /** 標高（東京湾平均海面からの高さ m） */
  ortho(lon: number, lat: number): number {
    const e = this.inside(lon, lat);
    const d = this.outside(lon, lat);
    if (d <= 0) return e;
    const t = Math.min(d / FADE_M, 1);
    return e + (BASE_ORTHO_M - e) * t;
  }

  /** 楕円体高（Cesium の地形に渡す値） */
  ellipsoidal(lon: number, lat: number): number {
    return this.ortho(lon, lat) + this.meta.geoidM;
  }
}
