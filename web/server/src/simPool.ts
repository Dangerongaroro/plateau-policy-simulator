// シミュレーション用のスレッドの池。同時に回す数を制限し、時間切れのスレッドは止めて作り直す。
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { RawMetrics } from "@pls/sim";
import type { SeedTask } from "./simWorker.ts";

type Args = SeedTask;
type Result = RawMetrics;

interface Task { args: Args; resolve: (r: Result) => void; reject: (e: Error) => void; timeoutMs: number; }

export class SimPool {
  private idle: Worker[] = [];
  private busy = 0;
  private queue: Task[] = [];
  private seq = 0;
  constructor(private size = Math.max(1, Math.min(8, availableParallelism() - 2))) {}

  private spawn(): Worker {
    // 子スレッドの入口（simWorker.mjs）で tsx を登録してから TypeScript を読む
    return new Worker(new URL("./simWorker.mjs", import.meta.url));
  }

  get stats() { return { size: this.size, busy: this.busy, queued: this.queue.length }; }

  run(args: Args, timeoutMs = 300000): Promise<Result> {
    if (this.queue.length >= 400) return Promise.reject(new Error("シミュレーションの順番待ちがいっぱいです。しばらく待ってから、もう一度実行してください。"));
    return new Promise((resolve, reject) => { this.queue.push({ args, resolve, reject, timeoutMs }); this.pump(); });
  }

  private pump() {
    while (this.busy < this.size && this.queue.length) {
      const task = this.queue.shift()!;
      const w = this.idle.pop() ?? this.spawn();
      this.busy++;
      const id = ++this.seq;
      let done = false;
      const finish = (keep: boolean) => {
        if (done) return; done = true;
        clearTimeout(timer);
        w.removeAllListeners("message"); w.removeAllListeners("error");
        this.busy--;
        if (keep) this.idle.push(w); else void w.terminate();
        this.pump();
      };
      const timer = setTimeout(() => { finish(false); task.reject(new Error(`シミュレーションが${task.timeoutMs / 1000}秒で終わらず、時間切れになりました。`)); }, task.timeoutMs);
      w.on("message", (m: { id: number; result?: Result; error?: string }) => {
        if (m.id !== id) return;
        finish(true);
        if (m.error) task.reject(new Error(m.error)); else task.resolve(m.result!);
      });
      w.once("error", (e) => { finish(false); task.reject(e); });
      w.postMessage({ id, task: task.args });
    }
  }

  async close() { await Promise.all(this.idle.map((w) => w.terminate())); this.idle = []; }
}
