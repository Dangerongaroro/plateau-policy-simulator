// 交差点（intersections.json）を Intersection の zod で検査し、統計を表示する。
//   node --experimental-strip-types web/data/city/check-intersections.ts [intersections.json] [roads.json]
// 問題があれば終了コード 1。
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Intersection } from "../../packages/schema/src/city.ts";

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, "intersections.json");
const roadsFile = process.argv[3] ?? join(dirname(file), "roads.json");

const quant = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const q = (f: number) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
  return s.length ? `最小 ${s[0].toFixed(1)} / 10% ${q(0.1).toFixed(1)} / 中央 ${q(0.5).toFixed(1)} / 90% ${q(0.9).toFixed(1)} / 最大 ${s[s.length - 1].toFixed(1)}` : "-";
};

let failed = 0;
const ng = (msg: string) => { failed++; if (failed <= 15) console.log(`NG ${msg}`); };
const raw = JSON.parse(readFileSync(file, "utf-8"));
if (!Array.isArray(raw)) { console.error(`${file}: 配列ではない`); process.exit(1); }

const roads = existsSync(roadsFile) ? JSON.parse(readFileSync(roadsFile, "utf-8")) as any[] : null;
const linkById = new Map<string, any>((roads ?? []).map((l) => [l.id, l]));
const items: Intersection[] = [];
const ids = new Set<string>();
const usedEnds = new Set<string>();
for (const [i, item] of raw.entries()) {
  const r = Intersection.safeParse(item);
  if (!r.success) {
    ng(`[${i}] ${item?.id ?? "?"}: zod ${r.error.issues.slice(0, 3).map((x) => `${x.path.join(".")}: ${x.message}`).join(" / ")}`);
    continue;
  }
  const x = r.data;
  if (ids.has(x.id)) ng(`${x.id}: id が重複`);
  ids.add(x.id);
  const appIds = new Set(x.approaches.map((a) => a.linkId));
  for (const a of x.approaches) {
    const key = `${a.linkId}:${a.end}`;
    if (usedEnds.has(key)) ng(`${x.id}: 区間の端 ${key} が 2 つの交差点につながる`);
    usedEnds.add(key);
    if (roads) {
      const l = linkById.get(a.linkId);
      if (!l) ng(`${x.id}: roads.json にない区間 ${a.linkId}`);
      else if (l.elevated) ng(`${x.id}: 高架の区間 ${a.linkId} がつながる`);
      else if (Math.abs(l.roadwayWidthM - a.roadwayWidthM) > 1e-9) ng(`${x.id}: ${a.linkId} の車道幅が roads.json と違う`);
    }
  }
  for (const c of x.corners) {
    if (!c.between.every((id) => appIds.has(id))) ng(`${x.id}: 角の枝が approaches にない`);
    if (roads) for (const s of c.sides) {
      const side = linkById.get(s.linkId)?.sides.find((t: any) => t.side === s.side);
      if (!side || Math.abs(side.effectiveSidewalkWidthM - s.effectiveSidewalkWidthM) > 1e-9) ng(`${x.id}: 角の側 ${s.linkId}/${s.side} の有効幅員が roads.json と違う`);
    }
    if (c.sight) {
      if (c.sight.distanceM > 40 || (c.sight.capped && c.sight.distanceM !== 40)) ng(`${x.id}: 見通しの値が範囲外`);
      if (Math.min(...Object.values(c.sight.byEyeHeightM)) !== c.sight.distanceM) ng(`${x.id}: distanceM が目の高さごとの最小でない`);
      // 都市設備・植生を足した版: 見通しは建物だけのときより長くならない。さえぎった物は、40m まで見通せたときだけ null
      if (c.sight.buildingOnlyM != null && c.sight.distanceM > c.sight.buildingOnlyM) ng(`${x.id}: 見通しが建物だけのときより長い`);
      if (c.sight.blockedBy !== undefined && (c.sight.blockedBy === null) !== c.sight.capped) ng(`${x.id}: さえぎった物と、40m まで見通せたかが合わない`);
      if (c.sight.blockedBy && c.sight.blockedBy !== "building" && !c.sight.blockerId) ng(`${x.id}: 建物以外がさえぎったのに gml:id がない`);
    } else if (!c.sightNote) ng(`${x.id}: 見通しが null なのに理由がない`);
  }
  items.push(x);
}

const corners = items.flatMap((x) => x.corners);
const withSight = corners.filter((c) => c.sight);
const both = withSight.filter((c) => c.sight!.paths.every((p) => p === "sidewalk"));
const edge = withSight.filter((c) => !c.sight!.paths.every((p) => p === "sidewalk"));
const deg = new Map<number, number>();
for (const x of items) deg.set(x.approaches.length, (deg.get(x.approaches.length) ?? 0) + 1);
const groundLinks = (roads ?? []).filter((l) => !l.elevated);

console.log(`# ${file}`);
console.log(`zod: ${items.length}/${raw.length} 件が Intersection に合格`);
console.log(`交差点: ${items.length}  面積 [m²]: ${quant(items.map((x) => x.areaM2))}`);
console.log(`つながる区間の数: ${[...deg].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}本:${v}`).join(" ")}`);
if (roads) console.log(`地上の区間の端 ${groundLinks.length * 2} のうち交差点につながる ${usedEnds.size}（${(100 * usedEnds.size / (groundLinks.length * 2)).toFixed(1)}%）`);
console.log(`角: ${corners.length}（見通しあり ${withSight.length}・なし ${corners.length - withSight.length}）  角の歩道のたまり [m²]（0 を除く）: ${quant(corners.map((c) => c.sidewalkAreaM2).filter((v) => v > 0))}`);
console.log(`見通し [m]（両側とも歩道）${both.length} 角: ${quant(both.map((c) => c.sight!.distanceM))}`);
console.log(`見通し [m]（どちらかが車道の端）${edge.length} 角: ${quant(edge.map((c) => c.sight!.distanceM))}`);
const bins = [0, 2, 5, 10, 20, 40];
console.log(`見通しの分布: ${bins.map((a, i) => {
  const b = bins[i + 1];
  const n = withSight.filter((c) => c.sight!.distanceM >= a && (b === undefined ? true : c.sight!.distanceM < b)).length;
  return `${a}${b === undefined ? "m 以上" : `〜${b}m`} ${n}`;
}).join(" / ")}（40m 以上は打ち切り ${withSight.filter((c) => c.sight!.capped).length}）`);
console.log(`目の高さ 1.0m と 1.5m で値が違う角: ${withSight.filter((c) => new Set(Object.values(c.sight!.byEyeHeightM)).size > 1).length}`);
const by = new Map<string, number>();
for (const c of withSight) { const k = c.sight!.blockedBy === undefined ? "（種類なし: 前の版）" : c.sight!.blockedBy ?? "なし（40m 以上）"; by.set(k, (by.get(k) ?? 0) + 1); }
console.log(`さえぎった物: ${[...by].map(([k, v]) => `${k} ${v}`).join(" / ")}`);
const shorter = withSight.filter((c) => c.sight!.buildingOnlyM != null && c.sight!.distanceM < c.sight!.buildingOnlyM);
console.log(`建物だけのときより見通しが短い角: ${shorter.length}${shorter.length ? `（${shorter.map((c) => `${c.sight!.blockerLabel ?? c.sight!.blockedBy} ${c.sight!.buildingOnlyM}→${c.sight!.distanceM}m`).join("、")}）` : ""}`);

console.log(failed ? `\n${failed} 件の問題あり` : "\nすべて OK");
process.exit(failed ? 1 : 0);
