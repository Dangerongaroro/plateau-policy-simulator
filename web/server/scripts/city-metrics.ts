// デモの区内の当てはめの数値（区間数・簡易危険度が上がる/下がる区間数・歩道を通れる延長・止まりきれない角）を出す。
// データ（roads.json・road-attrs.json など）を作り直したときに、前後の数値を比べるために使う。AI は呼ばない。
// 使い方: npx tsx scripts/city-metrics.ts [DATA_DIR]   （既定は web/data）
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR } from "../src/defaults.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = process.argv[2] ?? join(WEB, "data");
const city = loadCity(DATA);
if (!city.ready) throw new Error("data/city/roads.json がない");
const lenOf = new Map(city.links.map((l) => [l.id, l.lengthM]));
const est = new Set(city.links.filter((l) => l.sides.some((s) => s.widthSource === "lod1_estimated")).map((l) => l.id));
const km = (rows: { linkId: string; bicycleSidewalk: boolean }[]) => +(rows.filter((r) => r.bicycleSidewalk).reduce((s, r) => s + (lenOf.get(r.linkId) ?? 0), 0) / 1000).toFixed(1);
const out: Record<string, unknown> = {
  links: city.links.length,
  estimatedLinks: est.size,
  attrsMatched: city.summary.attrsMatched,
  signs: Object.fromEntries(["bicycle_sidewalk_ok", "bike_lane_designated"].map((s) => [s, city.links.filter((l) => l.signs.includes(s as never)).length])),
  oneWay: city.links.filter((l) => l.oneWay === true).length,
  speedLimitKnown: city.links.filter((l) => l.speedLimitKmh != null).length,
};
const samples = readdirSync(join(DATA, "samples")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(DATA, "samples", f), "utf8")))
  .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
for (const s of samples) {
  const base = RuleSpec.parse(s.fixed.base), amended = RuleSpec.parse(s.fixed.amended);
  const cr = screenCity(city, amended, base, DEFAULT_BEHAVIOR);
  const before = screenCity(city, base, base, DEFAULT_BEHAVIOR);
  const up = cr.links.filter((x) => x.riskIndex - x.baseRiskIndex > 0.02);
  out[s.id] = {
    screened: cr.summary.screened, screenedEstimated: cr.links.filter((x) => est.has(x.linkId)).length,
    changedLinks: cr.summary.changedLinks, changedLengthKm: cr.summary.changedLengthKm,
    riskUp: cr.summary.riskUp, riskUpEstimated: up.filter((x) => est.has(x.linkId)).length, riskDown: cr.summary.riskDown,
    bicycleSidewalkKm: { before: km(before.links), after: km(cr.links) },
    corners: { before: cr.corners.dangerBefore, after: cr.corners.dangerAfter, newlyDanger: cr.corners.newlyDanger },
    slope: { links: cr.slope.links, riskUp: cr.slope.riskUp, riskDown: cr.slope.riskDown },
  };
}
console.log(JSON.stringify(out, null, 1));
