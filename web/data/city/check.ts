// 区内の道路区間（roads.json）を RoadLink の zod で検査し、統計を表示する。
// あわせて、既存の 4 区間（../sections/marunouchi.json）の位置に最も近い RoadLink の幅と比べる。
//   node --experimental-strip-types web/data/city/check.ts [roads.json]
// 問題があれば終了コード 1（4 区間との幅の差が ±0.5m を超えるのは警告だけ）。
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { RoadLink } from "../../packages/schema/src/city.ts";

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, "roads.json");
const TOL_M = 0.5;
const LEN_TOL = 0.03; // centerline の長さと lengthM の差の許容（割合）

// 局所平面（m）。千代田区の中心付近の GRS80 の曲率半径
const LAT0 = 35.6895, LON0 = 139.7575;
const KX = 90_590, KY = 110_950; // 1° あたりの m（概算。比較用なので 0.1% の精度で足りる）
const xy = ([lon, lat]: [number, number]): [number, number] => [(lon - LON0) * KX, (lat - LAT0) * KY];

function polyLen(pts: [number, number][]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = xy(pts[i - 1]), [bx, by] = xy(pts[i]);
    s += Math.hypot(bx - ax, by - ay);
  }
  return s;
}

/** 点 p から折れ線への最短距離と、その線分の向き（単位ベクトル）と、p が線の左にあるか */
function nearest(pts: [number, number][], p: [number, number]) {
  const [px, py] = xy(p);
  let best = { d: Infinity, dir: [1, 0] as [number, number], left: true };
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = xy(pts[i - 1]), [bx, by] = xy(pts[i]);
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
    const qx = ax + dx * t, qy = ay + dy * t;
    const d = Math.hypot(px - qx, py - qy);
    if (d < best.d) {
      const L = Math.sqrt(L2);
      best = { d, dir: [dx / L, dy / L], left: dx * (py - ay) - dy * (px - ax) > 0 };
    }
  }
  return best;
}

const quant = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const q = (f: number) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
  return s.length ? `最小 ${s[0].toFixed(2)} / 10% ${q(0.1).toFixed(2)} / 中央 ${q(0.5).toFixed(2)} / 90% ${q(0.9).toFixed(2)} / 最大 ${s[s.length - 1].toFixed(2)}` : "-";
};

let failed = 0;
const raw = JSON.parse(readFileSync(file, "utf-8"));
if (!Array.isArray(raw)) {
  console.error(`${file}: 配列ではない`);
  process.exit(1);
}
const links: RoadLink[] = [];
const ids = new Set<string>();
let lenBad = 0;
for (const [i, item] of raw.entries()) {
  const r = RoadLink.safeParse(item);
  if (!r.success) {
    failed++;
    if (failed <= 10) {
      console.log(`NG [${i}] ${item?.id ?? "?"}: zod`);
      for (const iss of r.error.issues) console.log(`    ${iss.path.join(".")}: ${iss.message}`);
    }
    continue;
  }
  const l = r.data;
  if (ids.has(l.id)) { failed++; console.log(`NG ${l.id}: id が重複`); }
  ids.add(l.id);
  const problems: string[] = [];
  if (Math.abs(polyLen(l.centerline) - l.lengthM) / l.lengthM > LEN_TOL) { problems.push("centerline の長さが lengthM と 3% 以上違う"); lenBad++; }
  for (const s of l.sides) {
    if (Math.abs(s.sidewalkWidthM - s.obstructionWidthM - s.effectiveSidewalkWidthM) > 0.011) problems.push(`${s.side}: 有効幅 ≠ 歩道幅 − 差し引き`);
  }
  if (l.sides.length === 2 && l.sides[0].side === l.sides[1].side) problems.push("sides の左右が重複");
  if (l.lanesEstimated !== Math.max(1, Math.round(l.roadwayWidthM / 3.25))) problems.push("lanesEstimated が 車道幅 ÷ 3.25 の四捨五入でない");
  if (problems.length) {
    failed++;
    if (failed <= 10) console.log(`NG ${l.id}: ${problems.join(" / ")}`);
  }
  links.push(l);
}

const ground = links.filter((l) => !l.elevated);
const elevated = links.filter((l) => l.elevated);
const km = (v: RoadLink[]) => (v.reduce((a, l) => a + l.lengthM, 0) / 1000).toFixed(1);
const sideVals = (f: (s: RoadLink["sides"][number]) => number) => ground.flatMap((l) => l.sides.map(f));
const noSw = ground.filter((l) => l.sides.every((s) => s.sidewalkWidthM === 0));
const oneSw = ground.filter((l) => l.sides.filter((s) => s.sidewalkWidthM === 0).length === 1);
const obst = ground.flatMap((l) => l.sides).filter((s) => s.obstructionWidthM > 0);

console.log(`# ${file}`);
console.log(`zod: ${links.length}/${raw.length} 件が RoadLink に合格`);
console.log(`区間: ${links.length}（地上 ${ground.length}・高架など ${elevated.length}）  延長: 地上 ${km(ground)}km・高架など ${km(elevated)}km`);
console.log(`区間長 [m]: ${quant(ground.map((l) => l.lengthM))}`);
console.log(`車道幅 [m]: ${quant(ground.map((l) => l.roadwayWidthM))}  分離帯あり ${ground.filter((l) => l.hasMedian).length} 区間  名称あり ${ground.filter((l) => l.name).length} 区間`);
console.log(`歩道幅（左右それぞれ）[m]: ${quant(sideVals((s) => s.sidewalkWidthM))}`);
console.log(`歩道幅（歩道のある側だけ）[m]: ${quant(sideVals((s) => s.sidewalkWidthM).filter((v) => v > 0))}`);
console.log(`有効幅（歩道のある側だけ）[m]: ${quant(sideVals((s) => s.effectiveSidewalkWidthM).filter((v) => v > 0))}`);
console.log(`差し引きのある側: ${obst.length}（植栽など）`);
console.log(`歩道なし: 両側 ${noSw.length} 区間・${km(noSw)}km（延長の ${(100 * Number(km(noSw)) / Number(km(ground))).toFixed(1)}%）  片側だけ ${oneSw.length} 区間・${km(oneSw)}km`);
const lanes = new Map<number, number>();
for (const l of ground) lanes.set(l.lanesEstimated, (lanes.get(l.lanesEstimated) ?? 0) + 1);
console.log(`推定車線数: ${[...lanes].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(" ")}`);
if (lenBad) console.log(`! centerline の長さが合わない区間 ${lenBad}`);

const statsPath = join(dirname(file), "roads.stats.json");
if (existsSync(statsPath)) {
  const st = JSON.parse(readFileSync(statsPath, "utf-8"));
  console.log(`断面が取れなかった区間: ${st.failedLinks?.n}（${st.failedLinks?.lengthM}m）  短くて除いた区間: ${st.network?.ground?.droppedShort?.n}（${Math.round(st.network?.ground?.droppedShort?.lengthM ?? 0)}m）`);
  console.log(`LOD1 だけで区間にしていない道路: ${st.lod1OnlyRoads?.roads} 件・中心線 約 ${((st.lod1OnlyRoads?.centerlineLengthMEstimated ?? 0) / 1000).toFixed(1)}km`);
  console.log(`処理時間: ${st.seconds?.total}s（読み込み ${st.seconds?.load}s・骨格 ${st.seconds?.network}s・断面 ${st.seconds?.sections}s）`);
}

// ---- 既存の 4 区間との比較
const secPath = join(here, "..", "sections", "marunouchi.json");
const secStatsPath = join(here, "..", "sections", "marunouchi.stats.json");
if (existsSync(secPath) && existsSync(secStatsPath)) {
  const secs = JSON.parse(readFileSync(secPath, "utf-8"));
  const sst = new Map<string, any>(JSON.parse(readFileSync(secStatsPath, "utf-8")).sections.map((s: any) => [s.id, s]));
  console.log(`\n# 既存の 4 区間（sections/marunouchi.json）との比較（目安 ±${TOL_M}m）`);
  for (const sec of secs) {
    const cl: [number, number][] = sec.centerline;
    const mid = cl[Math.floor(cl.length / 2)];
    const sdir = (() => {
      const [ax, ay] = xy(cl[0]), [bx, by] = xy(cl[cl.length - 1]);
      const L = Math.hypot(bx - ax, by - ay);
      return [(bx - ax) / L, (by - ay) / L];
    })();
    // 向きがそろっている（なす角 20° 以内）地上の区間のうち最も近いもの
    let best: { l: RoadLink; d: number; left: boolean } | null = null;
    for (const l of ground) {
      const n = nearest(l.centerline, mid);
      if (Math.abs(n.dir[0] * sdir[0] + n.dir[1] * sdir[1]) < Math.cos((20 * Math.PI) / 180)) continue;
      if (!best || n.d < best.d) best = { l, d: n.d, left: n.left };
    }
    if (!best) { console.log(`NG ${sec.id}: 近くに区間がない`); failed++; continue; }
    const st = sst.get(sec.id);
    const l = best.l;
    const side = l.sides.find((s) => s.side === (best!.left ? "left" : "right"))!;
    const other = l.sides.find((s) => s !== side)!;
    const secSw: number = sec.zones.find((z: any) => z.zone === "sidewalk").widthM;
    // 全幅（島を除く）: 4 区間は 断面全幅 − 島、RoadLink は 歩道 + 車道 + 歩道
    const secTotal: number = st.lod2.totalM.median - (st.lod2.islandM?.median ?? 0);
    const linkTotal = l.roadwayWidthM + side.sidewalkWidthM + other.sidewalkWidthM;
    // 車道: 島のない道路は 4 区間の車道全幅と比べる。島のある道路は 4 区間が片側しか測っていないので、
    // 全幅（島を除く）− 4 区間の歩道 − この区間の反対側の歩道 と比べる（片側 ×2 は左右の車道幅が違うと合わない）
    const island = st.roadwayRule[0] === "island";
    const secRoad: number = island ? secTotal - secSw - other.sidewalkWidthM : st.lod2.roadwayCarriageM.median;
    const dSw = side.sidewalkWidthM - secSw, dTot = linkTotal - secTotal, dRoad = l.roadwayWidthM - secRoad;
    const warn = (d: number) => (Math.abs(d) <= TOL_M ? "" : " !");
    console.log(
      `${sec.id} ↔ ${l.id}（${l.name ?? "名称なし"}・中心線から ${best.d.toFixed(1)}m・${side.side} 側）\n` +
      `    歩道   ${secSw.toFixed(2)} → ${side.sidewalkWidthM.toFixed(2)}（差 ${dSw >= 0 ? "+" : ""}${dSw.toFixed(2)}）${warn(dSw)}` +
      `   反対側の歩道 ${other.sidewalkWidthM.toFixed(2)}\n` +
      `    全幅（島を除く） ${secTotal.toFixed(2)} → ${linkTotal.toFixed(2)}（差 ${dTot >= 0 ? "+" : ""}${dTot.toFixed(2)}）${warn(dTot)}\n` +
      `    車道   ${secRoad.toFixed(2)}${island ? `（全幅から逆算。参考: 4 区間の片側 ${st.lod2.roadwaySideM.median.toFixed(2)} ×2 = ${(st.lod2.roadwaySideM.median * 2).toFixed(2)}）` : ""} → ${l.roadwayWidthM.toFixed(2)}（差 ${dRoad >= 0 ? "+" : ""}${dRoad.toFixed(2)}）${warn(dRoad)}` +
      `  分離帯 ${island ? "あり" : "なし"} → ${l.hasMedian ? "あり" : "なし"}`,
    );
  }
}

console.log(failed ? `\n${failed} 件の問題あり` : "\nすべて OK");
process.exit(failed ? 1 : 0);
