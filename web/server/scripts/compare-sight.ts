// 角の見通し（intersections.json）の版どうしで、見本 1・見本 2 の「止まりきれない角」と見通しの分布を比べる。AI は呼ばない。
// 使い方: npx tsx scripts/compare-sight.ts <前の版の intersections.json> [<新しい版>（既定 data/city/intersections.json）]
import { existsSync, mkdirSync, readFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR } from "../src/defaults.ts";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");
const prev = resolve(process.argv[2] ?? "");
const next = resolve(process.argv[3] ?? join(DATA, "city", "intersections.json"));
if (!existsSync(prev)) throw new Error("前の版の intersections.json を指定してください");

/** data/ と同じ中身で、intersections.json だけを差し替えた一時の data/ */
function dataWith(ix: string): string {
  const d = join(tmpdir(), `pls-sight-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(d, "city"), { recursive: true });
  for (const f of ["roads.json", "road-attrs.json", "road-attrs-jartic.json", "buildings-demand.json", "buildings-demand.stats.json"]) if (existsSync(join(DATA, "city", f))) symlinkSync(join(DATA, "city", f), join(d, "city", f));
  symlinkSync(ix, join(d, "city", "intersections.json"));
  symlinkSync(join(DATA, "calibration"), join(d, "calibration"));
  return d;
}

const samples = ["bike-sidewalk-3m", "bike-sidewalk-3m-6kmh"].map((id) => JSON.parse(readFileSync(join(DATA, "samples", `${id}.json`), "utf8")));
const out: Record<string, unknown> = {};
const sights: Record<string, Map<string, number>> = {};
for (const [name, ix] of [["prev", prev], ["next", next]] as const) {
  const d = dataWith(ix);
  const city = loadCity(d);
  sights[name] = new Map([...city.cornerInfo.values()].map((c) => [c.id, c.sightM]));
  out[name] = samples.map((s, i) => {
    const r = screenCity(city, s.fixed.amended, s.fixed.base, DEFAULT_BEHAVIOR);
    const c = r.corners;
    return { sample: i + 1, assessed: c.assessed, dangerBefore: c.dangerBefore, dangerAfter: c.dangerAfter, newlyDanger: c.newlyDanger, resolved: c.resolved, byMobility: c.byMobility, riskUp: r.summary.riskUp, riskDown: r.summary.riskDown };
  });
  rmSync(d, { recursive: true, force: true });
}
let shorter = 0, longer = 0, same = 0;
for (const [id, a] of sights.prev) {
  const b = sights.next.get(id);
  if (b == null) continue;
  if (b < a) shorter++; else if (b > a) longer++; else same++;
}
console.log(JSON.stringify({ ...out, sightChange: { corners: sights.next.size, shorter, longer, same } }, null, 1));
