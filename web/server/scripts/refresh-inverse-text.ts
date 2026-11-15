// 探索の結果（data/inverse/explore.json）の文だけを、今の explore.ts（GOALS）と draft.ts（keyPoints・planName）に合わせて書き直す。
// 数値・並び・AI の読み返しは変えない（探索をやり直さずに、画面に出る文だけを直すため。2026-11-15）。
// 使い方: npx tsx scripts/refresh-inverse-text.ts
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GOALS } from "../src/inverse/explore.ts";
import { keyPoints, parseKnobsId, planName } from "../src/inverse/draft.ts";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "inverse", "explore.json");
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
// 元のファイルと同じ書き方（インデントの有無）で書く
const indent = raw.startsWith("{\n") ? (raw.match(/^\{\n( +)/)?.[1].length ?? 1) : undefined;
writeFileSync(FILE, JSON.stringify(d, null, indent) + (raw.endsWith("\n") ? "\n" : ""));
console.log(`目標 ${goals} 件・案の要点 ${points} 件を書き直した`);
