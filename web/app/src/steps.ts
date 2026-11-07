// 作品の流れ（① 地区 → ② 条文 → ③ 解釈 → ④ 比較 → ⑤ 都市 → ⑥ 提案 → ⑦ レポート）。ヘッダの進行表示と右パネルのタブを兼ねる。
import type { AppState, TabId } from "./store.ts";

export interface Step { id: TabId; n: number; label: string; hint: string; }

// 手順を足すとき（例: 統括が予定している「都市」＝区内の全道路への当てはめ）は、ここに 1 行足し、store.ts の TabId と App.tsx のタブの表示を足す。
// ヘッダは 1280px 幅で 7 手順まで収まるようにしてある（styles.css の .stepper）。
export const STEPS: Step[] = [
  { id: "road", n: 1, label: "地区", hint: "PLATEAU の実在の道路から区間を選ぶ" },
  { id: "law", n: 2, label: "条文", hint: "現行法の条文を確かめ、改正案を書く" },
  { id: "interpret", n: 3, label: "解釈", hint: "LLM が条文を数値の規則に読む" },
  { id: "compare", n: 4, label: "比較", hint: "規則ごとにシミュレーションして比べる" },
  { id: "city", n: 5, label: "都市", hint: "区内の全道路に条文を当てはめる" },
  { id: "propose", n: 6, label: "提案", hint: "目標から改正条文案を LLM に出させる" },
  { id: "report", n: 7, label: "レポート", hint: "A4 で印刷できる報告" },
];

/** 済んだ手順 */
export function stepDone(id: TabId, s: AppState): boolean {
  switch (id) {
    case "road": return !!s.sectionId;
    case "law": return s.articleSets.some((a) => a.kind === "amendment") || s.runs.length > 0;
    case "interpret": return s.runs.length > 0;
    case "compare": return Object.keys(s.results).length > 0;
    case "propose": return !!s.proposeResult;
    case "city": return !!s.city;
    case "report": return false;
  }
}

/** 手順の番号（タブの見出しに使う） */
export const stepNo = (id: TabId) => STEPS.find((s) => s.id === id)?.n ?? 0;
