// シミュレーションを別スレッドで回す（サーバの応答を止めないため）
import { parentPort } from "node:worker_threads";
import { runScenario } from "@pls/sim";

parentPort!.on("message", (msg: { id: number; args: Parameters<typeof runScenario> }) => {
  try {
    const result = runScenario(...msg.args);
    parentPort!.postMessage({ id: msg.id, result });
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: (e as Error).message });
  }
});
