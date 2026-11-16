// デモ（既定はすべて）と区内の主な数値を、サーバを立てずに計算して表にする（較正の前後比較と感度分析）。
// 使い方（web/ で）: npx tsx tools/calib/measure.ts OUT.json [--ped 0.5,1,2] [--reaction 1,1.5,2,2.5] [--seeds 20] [--samples id1,id2]
//   --ped      : 歩行者の量に掛ける倍率（較正した値を 1 とする）。複数書くと感度分析
//   --reaction : 停止距離の反応時間 [秒] をすべての車両系でこの値にする（感度分析）。書かなければ主体ごとの既定値
// 出力: OUT.json（行ごとに デモ・条件・止まりきれない角・簡易危険度・通りの 3 指標）。標準出力にも表を出す。
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RuleSpec, SimConfig, type Demand, type RoadSection, type ScenarioResult } from "@pls/schema";
import { aggregate, seedFor, withDefaults } from "@pls/sim";
import { loadCity, type CityOptions } from "../../server/src/city.ts";
import { DEFAULT_BEHAVIOR, DEFAULT_DEMAND, DEFAULT_METRIC_CONFIG } from "../../server/src/defaults.ts";
import { runAmendment } from "../../server/src/run.ts";
import { SimPool } from "../../server/src/simPool.ts";

const WEB = join(import.meta.dirname, "..", "..");
const DATA = join(WEB, "data");
const args = process.argv.slice(2);
const out = args[0];
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const peds = (opt("--ped") ?? "1").split(",").map(Number);
const reactions = (opt("--reaction") ?? "").split(",").filter(Boolean).map(Number);
const seeds = Number(opt("--seeds") ?? 20);
const conds: CityOptions[] = [...peds.map((k) => ({ pedScaleMult: k })), ...reactions.map((r) => ({ reactionS: r }))];

const articles = JSON.parse(readFileSync(join(DATA, "baseline", "current-law.articles.json"), "utf8"));
// デモは --samples で id を選ぶ（既定は data/samples のすべてを order の順に。2026-11-15 の統合でデモ 3 が加わった）
const sampleIds = opt("--samples")?.split(",");
const samples = readdirSync(join(DATA, "samples")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(DATA, "samples", f), "utf8")))
  .filter((s) => !sampleIds || sampleIds.includes(s.id)).sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
const pool = new SimPool();

async function simulate(spec: RuleSpec, section: RoadSection, demand: Demand, reactionS?: number): Promise<ScenarioResult> {
  const simCfg = withDefaults(SimConfig.parse({ seeds, seedOffset: 1, ...(reactionS != null ? { reactionS } : {}) }));
  const ss = Array.from({ length: simCfg.seeds }, (_, i) => seedFor(i, simCfg.seedOffset));
  const runs = await Promise.all(ss.map((seed) => pool.run({ rules: spec, section, demand, behavior: DEFAULT_BEHAVIOR, metricCfg: DEFAULT_METRIC_CONFIG, simCfg, seed })));
  return aggregate(runs, simCfg, ss) as ScenarioResult;
}

const rows: any[] = [];
for (const c of conds) {
  const city = loadCity(DATA, c);
  const pedTotal = [...city.demand.values()].reduce((s, d) => s + d.pedLeft + d.pedRight, 0) * city.assumptions.pedScale;
  for (const s of samples) {
    const r = await runAmendment({
      provider: null as any, interpreter: null as any, city, baseArticles: articles, newArticles: s.newArticles,
      behavior: DEFAULT_BEHAVIOR, baseDemand: DEFAULT_DEMAND,
      fixed: { base: RuleSpec.parse(s.fixed.base), amended: RuleSpec.parse(s.fixed.amended), changedPaths: s.fixed.changedPaths },
      simulate: (spec, section, demand) => simulate(spec, section, demand, c.reactionS), onStage: () => {},
      street: s.street, // デモの定義の通り（デモ 3 はデモ 1 と同じ通り。2026-11-15）
    });
    const sc = r.summary.city, st = r.summary.street;
    const m = (k: string) => { const x = (st?.metrics as any)?.[k]; return x ? { before: +x.before.toFixed(3), after: +x.after.toFixed(3), diff: +x.diff.toFixed(3), ci95: +x.ci95.toFixed(3), significant: x.significant } : null; };
    const row = {
      sample: s.order, sampleId: s.id, cond: c, pedScale: +city.assumptions.pedScale.toFixed(4), pedTotalPerHour: Math.round(pedTotal),
      corners: sc.corners, riskUp: sc.riskUp, riskDown: sc.riskDown, changedLinks: sc.changedLinks,
      street: st ? { name: st.name, linkId: st.linkId, side: st.side, pedPerHour: st.pedPerHour,
        corner_conflict: m("corner_conflict"), ped_conflict_near_miss: m("ped_conflict_near_miss"), ped_conflict_severe: m("ped_conflict_severe") } : null,
    };
    rows.push(row);
    const f = (x: any) => x ? `${x.before}→${x.after}${x.significant ? "*" : ""}` : "-";
    console.log([`デモ${s.order}`, JSON.stringify(c), `ped×${row.pedScale}`, `角 ${sc.corners?.dangerBefore}→${sc.corners?.dangerAfter}`, `危険度 ▲${sc.riskUp} ▼${sc.riskDown}`,
      `通り ${st?.name ?? st?.linkId}`, `角の出会い頭 ${f(row.street?.corner_conflict)}`, `ヒヤリ ${f(row.street?.ped_conflict_near_miss)}`, `重大 ${f(row.street?.ped_conflict_severe)}`].join(" | "));
  }
}
await pool.close();
if (out) writeFileSync(out, JSON.stringify(rows, null, 1));
