// 区間データ（marunouchi.json）を RoadSection v2 の zod で検査し、幅・長さ・中心線を表示する。
//   node --experimental-strip-types web/data/sections/check.ts [file.json ...]
// 問題があれば終了コード 1。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { RoadSection, sectionTotalWidth } from "../../packages/schema/src/sim.ts";

const here = dirname(fileURLToPath(import.meta.url));
const files = process.argv.slice(2).length ? process.argv.slice(2) : [join(here, "marunouchi.json")];

const LENGTH_MIN = 100, LENGTH_MAX = 250;
const CENTERLINE_TOL = 0.02; // centerline の測地距離と lengthM の差の許容（割合）

/** GRS80 楕円体上の測地距離（Vincenty の逆解法）[m] */
function geodesicM([lon1, lat1]: [number, number], [lon2, lat2]: [number, number]): number {
  const a = 6378137.0, f = 1 / 298.257222101, b = a * (1 - f);
  const rad = Math.PI / 180;
  const L = (lon2 - lon1) * rad;
  const U1 = Math.atan((1 - f) * Math.tan(lat1 * rad));
  const U2 = Math.atan((1 - f) * Math.tan(lat2 * rad));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1), sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
  let lambda = L, prev = 0, sinS = 0, cosS = 0, sigma = 0, cos2A = 0, cos2Sm = 0;
  for (let i = 0; i < 200; i++) {
    const sinL = Math.sin(lambda), cosL = Math.cos(lambda);
    sinS = Math.hypot(cosU2 * sinL, cosU1 * sinU2 - sinU1 * cosU2 * cosL);
    if (sinS === 0) return 0;
    cosS = sinU1 * sinU2 + cosU1 * cosU2 * cosL;
    sigma = Math.atan2(sinS, cosS);
    const sinA = (cosU1 * cosU2 * sinL) / sinS;
    cos2A = 1 - sinA * sinA;
    cos2Sm = cos2A !== 0 ? cosS - (2 * sinU1 * sinU2) / cos2A : 0;
    const C = (f / 16) * cos2A * (4 + f * (4 - 3 * cos2A));
    prev = lambda;
    lambda = L + (1 - C) * f * sinA * (sigma + C * sinS * (cos2Sm + C * cosS * (-1 + 2 * cos2Sm * cos2Sm)));
    if (Math.abs(lambda - prev) < 1e-12) break;
  }
  const u2 = (cos2A * (a * a - b * b)) / (b * b);
  const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  const dS = B * sinS * (cos2Sm + (B / 4) * (cosS * (-1 + 2 * cos2Sm * cos2Sm)
    - (B / 6) * cos2Sm * (-3 + 4 * sinS * sinS) * (-3 + 4 * cos2Sm * cos2Sm)));
  return b * A * (sigma - dS);
}

/** 始点から終点への方位 [°]（真北から時計回り、局所平面近似） */
function bearingDeg([lon1, lat1]: [number, number], [lon2, lat2]: [number, number]): number {
  const dx = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const dy = lat2 - lat1;
  return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
}

let failed = 0;
for (const file of files) {
  const raw = JSON.parse(readFileSync(file, "utf-8"));
  if (!Array.isArray(raw)) { console.error(`${file}: 配列ではない`); failed++; continue; }
  console.log(`# ${file}（${raw.length} 区間）`);
  const ids = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const r = RoadSection.safeParse(item);
    if (!r.success) {
      failed++;
      console.log(`NG [${i}] ${item?.id ?? "?"}: zod`);
      for (const iss of r.error.issues) console.log(`    ${iss.path.join(".")}: ${iss.message}`);
      continue;
    }
    const s = r.data;
    const problems: string[] = [];
    if (ids.has(s.id)) problems.push("id が重複");
    ids.add(s.id);
    if (s.lengthM < LENGTH_MIN || s.lengthM > LENGTH_MAX) problems.push(`lengthM が ${LENGTH_MIN}〜${LENGTH_MAX}m の外`);
    if (s.zones[0]?.zone !== "sidewalk") problems.push("zones の最初が sidewalk でない");
    let clLen = NaN;
    if (!s.centerline || s.centerline.length < 2) problems.push("centerline がない");
    else {
      clLen = 0;
      for (let k = 1; k < s.centerline.length; k++) clLen += geodesicM(s.centerline[k - 1], s.centerline[k]);
      if (Math.abs(clLen - s.lengthM) / s.lengthM > CENTERLINE_TOL)
        problems.push(`centerline の長さが lengthM と ${(CENTERLINE_TOL * 100).toFixed(0)}% 以上違う`);
    }
    const zones = s.zones.map((z) => `${z.zone} ${z.widthM.toFixed(2)}`).join(" / ");
    const brg = s.centerline && s.centerline.length >= 2
      ? bearingDeg(s.centerline[0], s.centerline[s.centerline.length - 1]).toFixed(0) + "°" : "-";
    console.log(
      `${problems.length ? "NG" : "OK"} ${s.id}  ${s.name}\n` +
      `    zones: ${zones}  合計 ${sectionTotalWidth(s).toFixed(2)}m  車線 ${s.lanes}  規制速度 ${s.speedLimitKmh}km/h  標識 [${s.signs.join(", ")}]\n` +
      `    lengthM ${s.lengthM}m  centerline ${s.centerline?.length ?? 0} 点・測地距離 ${clLen.toFixed(2)}m` +
      `（差 ${(clLen - s.lengthM).toFixed(2)}m）・進行方位 ${brg}`,
    );
    for (const p of problems) console.log(`    ! ${p}`);
    if (problems.length) failed++;
  }
}
console.log(failed ? `\n${failed} 件の問題あり` : "\nすべて OK");
process.exit(failed ? 1 : 0);
