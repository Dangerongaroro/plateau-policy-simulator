// 候補の評価を別スレッドで回す（候補 195 件を並列に。1 スレッドで都市データを 1 回だけ読む）。
import { parentPort, workerData } from "node:worker_threads";
import { RuleSpec } from "@pls/schema";
import { loadCity, screenCity } from "../city.ts";
import { DEFAULT_BEHAVIOR } from "../defaults.ts";
import { draftSpec, parseKnobsId } from "./draft.ts";
import { cityMetrics } from "./explore.ts";

const { dataDir, baseline } = workerData as { dataDir: string; baseline: unknown };
const gold = RuleSpec.parse(baseline);
const city = loadCity(dataDir);
const before = screenCity(city, gold, gold, DEFAULT_BEHAVIOR);
parentPort!.on("message", (msg: { id: string }) => {
  try {
    const k = parseKnobsId(msg.id);
    if (!k) throw new Error(`候補の id が読めない: ${msg.id}`);
    parentPort!.postMessage({ id: msg.id, metrics: cityMetrics(city, draftSpec(gold, k), gold, DEFAULT_BEHAVIOR, before) });
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: (e as Error).message });
  }
});
parentPort!.postMessage({ ready: true });
