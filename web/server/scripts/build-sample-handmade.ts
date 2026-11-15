// 手で作った読み取りの見本を作る（AI を呼ばない）。見本 3:「見本 1 ＋交差点の手前は時速 4km で徐行」（2026-11-15）。
// 見本 1・2（build-samples.ts）は AI（Opus 5.5）の読み取りを同梱しているが、見本 3 は逆向きの仕組みのひな形（server/src/inverse/draft.ts）で
// 条文を書き起こし、その条文に対応する RuleSpec を基準線に差分を当てて作る。条文 → RuleSpec の対応は checkDraft で決定的に検査する。
// 使い方: npx tsx scripts/build-sample-handmade.ts
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleSpec } from "@pls/schema";
import { articleMap, changedPathsOf, checkDraft, draftArticles, draftSpec, type Knobs } from "../src/inverse/draft.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const articles = JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.articles.json"), "utf8"));
const gold = RuleSpec.parse(JSON.parse(readFileSync(join(WEB, "data/baseline/current-law.rulespec.json"), "utf8")));
const sample1 = JSON.parse(readFileSync(join(WEB, "data/samples/bike-sidewalk-3m.json"), "utf8"));

// street: 通りのシミュレーションをする通り（2026-11-15）。見本 3 は、見本 1 で自動に選ばれる通り（都道402号の右側）で比べる。
// 自動で選ぶと見通しの長い角の通り（国道1号）になり、手前の減速の効き目が角での出会い頭に出ないため。
const samples: { id: string; order: number; title: string; description: string; knobs: Knobs; extends: string; street?: { linkId: string; side: "left" | "right"; reason: string } }[] = [
  {
    id: "bike-sidewalk-3m-corner4kmh", order: 3, extends: "bike-sidewalk-3m",
    title: "広い歩道は自転車が通れるようにし、交差点の手前では時速4キロメートルまでにする",
    description: "見本1と同じく有効幅員3メートル以上の歩道では標識がなくても自転車が通れるようにし、あわせて第63条の4・第17条の2に第3項を加え、交差点の手前30メートル以内の歩道では時速4キロメートル以下で徐行させる改正の試案です。見本1と比べると、交差点の手前で速さを落とす規定の効き目が分かります。通りのシミュレーションも見本1と同じ通りで比べます。",
    knobs: { bicycle: 3, scooter: null, speedKmh: null, approachKmh: 4 },
    street: { linkId: "chiyoda-g04384", side: "right", reason: "見本1と同じ通りで比べる" },
  },
];

for (const s of samples) {
  const d = draftArticles(articles, s.knobs);
  // 見本 1 の条文に、交差点の手前の項を加えただけになっているか
  const base1 = draftArticles(articles, { ...s.knobs, approachKmh: undefined });
  if (articleMap(base1.newArticles) !== articleMap(sample1.newArticles)) throw new Error(`${s.id}: 交差点の手前の項を除いた条文が見本1と違う`);
  const check = checkDraft(articles, gold, s.knobs, d);
  if (!check.ok) throw new Error(`${s.id}: 条文と RuleSpec の対応の検査に通らない ${JSON.stringify(check.issues.slice(0, 3))}`);
  const amended = draftSpec(gold, s.knobs);
  amended.title = s.title;
  writeFileSync(join(WEB, `data/samples/${s.id}.json`), JSON.stringify({
    id: s.id, order: s.order, title: s.title, description: s.description, newArticles: d.newArticles,
    ...(s.street ? { street: s.street } : {}),
    fixed: { base: gold, amended, changedPaths: changedPathsOf(gold, amended) },
    meta: { provider: "human", model: "template（server/src/inverse/draft.ts のひな形。AI は使っていない）", createdAt: new Date().toISOString(), extends: s.extends, check: { ...check, issues: [] } },
  }, null, 1));
  console.log(s.id, "ok", d.rows.map((r) => r.articlePath), changedPathsOf(gold, amended));
}
