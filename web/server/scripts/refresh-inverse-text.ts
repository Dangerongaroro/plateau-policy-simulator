// 探索の結果（data/inverse/explore.json）の文だけを、今の explore.ts（GOALS）と draft.ts（keyPoints・planName）に合わせて書き直す。
// 数値・並び・AI の読み返しは変えない（探索をやり直さずに、画面に出る文だけを直すため。2026-11-15）。
// 2026-11-16: 現行法（base）と見本の、主体ごとの止まりきれない角の数（corners.byMobility）がなければ、区内を計算し直して足す（画面の「今は254か所（…）」の内訳に使う）。
// 使い方: npx tsx scripts/refresh-inverse-text.ts
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { loadCity, screenCity } from "../src/city.ts";
import { DEFAULT_BEHAVIOR } from "../src/defaults.ts";
import { cityMetrics, GOALS } from "../src/inverse/explore.ts";
import { keyPoints, parseKnobsId, planName } from "../src/inverse/draft.ts";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");
const FILE = join(DATA, "inverse", "explore.json");
const raw = readFileSync(FILE, "utf8");
const d = JSON.parse(raw);
let goals = 0, points = 0;
for (const g of d.goals) {
  const src = GOALS.find((x) => x.id === g.id);
  if (src && (g.label !== src.label || g.description !== src.description)) { g.label = src.label; g.description = src.description; goals++; }
}
for (const c of d.candidates) {
  if (!c.draft) continue;
  const k = parseKnobsId(c.id);
  if (!k) throw new Error(`案の id が読めない: ${c.id}`);
  const p = keyPoints(k), n = planName(k);
  if (JSON.stringify(p) !== JSON.stringify(c.draft.points) || n !== c.draft.planName) { c.draft.points = p; c.draft.planName = n; points++; }
}
// 現行法と見本の主体ごとの角の数
let mobs = 0;
if (!d.base.corners.byMobility || d.samples.some((x: any) => !x.metrics.corners.byMobility)) {
  const gold = RuleSpec.parse(JSON.parse(readFileSync(join(DATA, "baseline/current-law.rulespec.json"), "utf8")));
  const city = loadCity(DATA + "/");
  const before = screenCity(city, gold, gold, DEFAULT_BEHAVIOR);
  const fill = (m: any, spec: RuleSpec) => {
    const x = cityMetrics(city, spec, gold, DEFAULT_BEHAVIOR, before);
    if (x.corners.after !== m.corners.after || x.corners.before !== m.corners.before) throw new Error(`止まりきれない角の数が探索の結果と違う（${m.corners.after} と ${x.corners.after}）。探索をやり直す必要がある`);
    m.corners.byMobility = x.corners.byMobility; mobs++;
  };
  fill(d.base, gold);
  for (const s of d.samples) fill(s.metrics, RuleSpec.parse(JSON.parse(readFileSync(join(DATA, `samples/${s.id}.json`), "utf8")).fixed.amended));
}
// 元のファイルと同じ書き方（インデントの有無）で書く
const indent = raw.startsWith("{\n") ? (raw.match(/^\{\n( +)/)?.[1].length ?? 1) : undefined;
writeFileSync(FILE, JSON.stringify(d, null, indent) + (raw.endsWith("\n") ? "\n" : ""));
console.log(`目標 ${goals} 件・案の要点 ${points} 件を書き直し、主体ごとの角の数を ${mobs} 件に足した`);
