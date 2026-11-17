// 子スレッドの入口。tsx を登録してから TypeScript のワーカー本体を読み込む
import { register } from "tsx/esm/api";
register();
await import("./simWorker.ts");
