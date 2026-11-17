// 建物の需要データ（buildings-demand.json）を BuildingDemand の zod で検査し、統計を表示する。
//   node --experimental-strip-types web/data/city/check-demand.ts [buildings-demand.json]
// 問題があれば終了コード 1。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { BuildingDemand } from "../../packages/schema/src/city.ts";

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, "buildings-demand.json");
const statsFile = file.replace(/\.json$/, ".stats.json");

// 千代田区のおおよその範囲（外に出る点は座標の取り違え）
const BBOX = { west: 139.72, east: 139.79, south: 35.66, north: 35.71 };

const raw = JSON.parse(readFileSync(file, "utf-8"));
if (!Array.isArray(raw)) { console.error(`${file}: 配列ではない`); process.exit(1); }

let failed = 0;
const warnings: string[] = [];
const ids = new Set<string>();
const byUsage = new Map<string, { n: number; floor: number; ped: number; deliv: number }>();
const bySource = new Map<string, number>();
let floor = 0, ped = 0, deliv = 0, linked = 0;
for (const [i, item] of raw.entries()) {
  const r = BuildingDemand.safeParse(item);
  if (!r.success) {
    failed++;
    if (failed <= 20) {
      console.log(`NG [${i}] ${item?.id ?? "?"}: zod`);
      for (const iss of r.error.issues) console.log(`    ${iss.path.join(".")}: ${iss.message}`);
    }
    continue;
  }
  const b = r.data;
  const problems: string[] = [];
  if (ids.has(b.id)) problems.push("id が重複");
  ids.add(b.id);
  if (b.lon < BBOX.west || b.lon > BBOX.east || b.lat < BBOX.south || b.lat > BBOX.north) problems.push(`千代田区の範囲外 (${b.lon}, ${b.lat})`);
  if (!/^\d{3} |^none /.test(b.usage)) problems.push(`usage が「コード 名称」でない: ${b.usage}`);
  if (b.floorAreaM2 > 300000) warnings.push(`要確認 ${b.id} ${b.usage}: 延床 ${b.floorAreaM2} m²（30 万 m² 超。高さ・LOD2 がなく 足跡×階数×換算係数 のとき過大になりやすい）`);
  if (problems.length) {
    failed++;
    if (failed <= 20) console.log(`NG ${b.id}: ${problems.join(" / ")}`);
  }
  const u = byUsage.get(b.usage) ?? { n: 0, floor: 0, ped: 0, deliv: 0 };
  u.n++; u.floor += b.floorAreaM2; u.ped += b.pedTripsPeakPerHour; u.deliv += b.deliveriesPerDay;
  byUsage.set(b.usage, u);
  bySource.set(b.floorAreaSource, (bySource.get(b.floorAreaSource) ?? 0) + 1);
  floor += b.floorAreaM2; ped += b.pedTripsPeakPerHour; deliv += b.deliveriesPerDay;
  if (b.nearestLinkId) linked++;
}

const fmt = (x: number, d = 0) => x.toLocaleString("ja-JP", { maximumFractionDigits: d });
console.log(`# ${file}`);
console.log(`棟数 ${fmt(raw.length)}（道路区間と結びついた棟 ${fmt(linked)}）`);
console.log(`延床 ${fmt(floor / 1e4, 1)} ha・ピーク時の徒歩 ${fmt(ped)} 人TE/時・配送 ${fmt(deliv)} 件/日`);
console.log(`延床の出どころ: ${[...bySource].map(([k, v]) => `${k} ${fmt(v)}`).join(" / ")}`);
console.log("\n用途                      棟数   延床[ha]  徒歩[人TE/時]  配送[件/日]");
for (const [k, u] of [...byUsage].sort((a, b) => b[1].floor - a[1].floor)) {
  console.log(`${k.padEnd(16, "　")} ${String(u.n).padStart(6)} ${fmt(u.floor / 1e4, 1).padStart(9)} ${fmt(u.ped).padStart(13)} ${fmt(u.deliv).padStart(11)}`);
}

try {
  const st = JSON.parse(readFileSync(statsFile, "utf-8"));
  console.log(`\n# ${statsFile}（JSON から除いた小さい建物も含む合計）`);
  for (const [k, a] of Object.entries<Record<string, number>>(st.areas)) {
    console.log(`${k}: ${fmt(a.count)} 棟・延床 ${fmt(a.floorAreaM2 / 1e4, 1)} ha・発生集中 ${fmt(a.tripsPerDay)} 人TE/日・徒歩 朝 ${fmt(a.pedTripsPerHour_morning)} / 昼 ${fmt(a.pedTripsPerHour_noon)} / 午後 ${fmt(a.pedTripsPerHour_afternoon)} 人TE/時・配送 ${fmt(a.deliveriesPerDay)} 件/日`);
  }
  if (st.buildingsInJson !== raw.length) { failed++; console.log(`NG stats の buildingsInJson (${st.buildingsInJson}) と JSON の件数 (${raw.length}) が違う`); }
} catch (e) {
  console.log(`(stats が読めない: ${(e as Error).message})`);
}

for (const w of warnings) console.log(w);
console.log(failed ? `\n${failed} 件の問題あり` : "\nすべて OK");
process.exit(failed ? 1 : 0);
