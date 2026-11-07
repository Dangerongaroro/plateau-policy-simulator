// 経度緯度の簡単な幾何（区内の距離なので平面近似で十分。誤差は 0.1% 程度）
export type LonLat = [number, number];

const R = 6378137;
const D2R = Math.PI / 180;

/** 基準点まわりの平面座標 [m] */
export function toXY([lon, lat]: LonLat, origin: LonLat): [number, number] {
  return [(lon - origin[0]) * D2R * R * Math.cos(origin[1] * D2R), (lat - origin[1]) * D2R * R];
}

export function distM(a: LonLat, b: LonLat): number {
  const [x, y] = toXY(b, a);
  return Math.hypot(x, y);
}

export function polylineLength(line: LonLat[]): number {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += distM(line[i - 1], line[i]);
  return s;
}

/**
 * 点から折れ線への最短距離と、点が折れ線の進行方向の左右どちらにあるか（+1 = 左、-1 = 右）、
 * 折れ線上の位置（始点からの距離）
 */
export function pointToPolyline(p: LonLat, line: LonLat[]): { dist: number; side: 1 | -1; along: number } {
  const o = line[0];
  const P = toXY(p, o);
  let best = { dist: Infinity, side: 1 as 1 | -1, along: 0 };
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const A = toXY(line[i - 1], o), B = toXY(line[i], o);
    const ABx = B[0] - A[0], ABy = B[1] - A[1];
    const len2 = ABx * ABx + ABy * ABy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P[0] - A[0]) * ABx + (P[1] - A[1]) * ABy) / len2));
    const qx = A[0] + t * ABx, qy = A[1] + t * ABy;
    const d = Math.hypot(P[0] - qx, P[1] - qy);
    if (d < best.dist) {
      const cross = ABx * (P[1] - A[1]) - ABy * (P[0] - A[0]);
      best = { dist: d, side: cross >= 0 ? 1 : -1, along: acc + t * Math.sqrt(len2) };
    }
    acc += Math.sqrt(len2);
  }
  return best;
}

/** 折れ線の大まかな向き [度]（北 = 0、東 = 90） */
export function bearing(line: LonLat[]): number {
  const [x, y] = toXY(line[line.length - 1], line[0]);
  return ((Math.atan2(x, y) / D2R) + 360) % 360;
}

/** 2 本の折れ線の向きの差（0〜90 度。向きの逆は同じとみなす） */
export function bearingDiff(a: number, b: number): number {
  let d = Math.abs(a - b) % 180;
  if (d > 90) d = 180 - d;
  return d;
}

/** 空間の格子索引（近傍探索用） */
export class GridIndex<T> {
  private cells = new Map<string, T[]>();
  constructor(private cellDeg = 0.002) {}
  private key(lon: number, lat: number) { return `${Math.floor(lon / this.cellDeg)}:${Math.floor(lat / this.cellDeg)}`; }
  add(item: T, points: LonLat[]) {
    const keys = new Set(points.map(([lon, lat]) => this.key(lon, lat)));
    // 長い線分の途中も拾うため、間を補間する
    for (let i = 1; i < points.length; i++) {
      const n = Math.ceil(distM(points[i - 1], points[i]) / 50);
      for (let k = 1; k < n; k++) {
        const t = k / n;
        keys.add(this.key(points[i - 1][0] + t * (points[i][0] - points[i - 1][0]), points[i - 1][1] + t * (points[i][1] - points[i - 1][1])));
      }
    }
    for (const k of keys) { const a = this.cells.get(k) ?? []; a.push(item); this.cells.set(k, a); }
  }
  near([lon, lat]: LonLat, rings = 1): T[] {
    const cx = Math.floor(lon / this.cellDeg), cy = Math.floor(lat / this.cellDeg);
    const out = new Set<T>();
    for (let dx = -rings; dx <= rings; dx++) for (let dy = -rings; dy <= rings; dy++)
      for (const it of this.cells.get(`${cx + dx}:${cy + dy}`) ?? []) out.add(it);
    return [...out];
  }
}
