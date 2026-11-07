/// <reference lib="webworker" />
// 地図に主体を動かすための Web Worker。@pls/sim の Simulation を step し、主体の位置をまとめて送る。
import { MOBILITIES, type BehaviorAssumptions, type Demand, type MetricConfig, type RoadSection, type RuleSpec } from "@pls/schema";
import { Simulation } from "@pls/sim";

export type WorkerIn =
  | { type: "init"; spec: RuleSpec; section: RoadSection; demand: Demand; behavior: BehaviorAssumptions | null; metricConfig?: MetricConfig; seed: number }
  | { type: "play" } | { type: "pause" } | { type: "speed"; value: number } | { type: "stop" };
export type WorkerOut =
  | { type: "ready"; warnings: string[]; lengthM: number }
  | { type: "frame"; t: number; n: number; data: Float32Array; measuring: boolean }
  | { type: "error"; message: string };

/** 1 主体あたり: x, y, 主体の番号, 違反（0/1）, 半幅 */
export const STRIDE = 5;

let sim: Simulation | null = null;
let playing = false;
let speed = 1;
let timer: ReturnType<typeof setInterval> | null = null;
const TICK_MS = 50;
const post = (m: WorkerOut, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

function frame() {
  if (!sim) return;
  const a = sim.agents;
  const data = new Float32Array(a.length * STRIDE);
  for (let i = 0; i < a.length; i++) {
    const g = a[i];
    data[i * STRIDE] = g.x;
    data[i * STRIDE + 1] = g.y;
    data[i * STRIDE + 2] = MOBILITIES.indexOf(g.mobility);
    data[i * STRIDE + 3] = g.violating ? 1 : 0;
    data[i * STRIDE + 4] = g.radius;
  }
  post({ type: "frame", t: sim.time, n: a.length, data, measuring: sim.measuring }, [data.buffer]);
}

function tick() {
  if (!sim || !playing) return;
  const dt = sim.config.dt;
  const steps = Math.max(1, Math.round((TICK_MS / 1000) * speed / dt));
  try {
    for (let i = 0; i < steps; i++) sim.step();
  } catch (e) {
    playing = false;
    post({ type: "error", message: `シミュレーションが止まった: ${(e as Error).message}` });
    return;
  }
  frame();
}

self.onmessage = (ev: MessageEvent<WorkerIn>) => {
  const m = ev.data;
  switch (m.type) {
    case "init":
      try {
        sim = new Simulation(m.spec, m.section, m.demand, m.behavior, m.metricConfig, { dt: 0.05, warmUpS: 0, durationS: 1e9, seeds: 1, seedOffset: 1 }, m.seed);
        post({ type: "ready", warnings: sim.warnings, lengthM: m.section.lengthM });
        frame();
      } catch (e) {
        sim = null;
        post({ type: "error", message: `シミュレーションを作れなかった: ${(e as Error).message}` });
      }
      timer ??= setInterval(tick, TICK_MS);
      break;
    case "play": playing = true; break;
    case "pause": playing = false; break;
    case "speed": speed = m.value; break;
    case "stop": playing = false; sim = null; if (timer) clearInterval(timer); timer = null; break;
  }
};
