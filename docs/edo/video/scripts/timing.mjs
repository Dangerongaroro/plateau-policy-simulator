// 字幕ごとの表示時間を字数から決めて WORK/audio/timing.json（場面の長さと字幕の時刻）を書く（声は入れない）。
// 道の条文ラボの timing.mjs と同じ式：1 字 0.13 秒＋0.8 秒、最短 2.4 秒。字幕の間は 0.3 秒。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { HERE, WORK } from "./lib.mjs";
const { scenes } = JSON.parse(readFileSync(join(HERE, "..", "cues.json"), "utf8"));
mkdirSync(join(WORK, "audio"), { recursive: true });
const timing = scenes.map((sc) => {
  let t = sc.lead; const cues = [];
  sc.cues.forEach((c, i) => {
    const n = [...c.sub.replace(/\n/g, "")].length;
    const d = Math.max(2.4, n * 0.13 + 0.8);
    if (i > 0) t += 0.3;
    cues.push({ start: +t.toFixed(3), end: +(t + d).toFixed(3), sub: c.sub });
    t += d;
  });
  return { id: sc.id, name: sc.name, length: +(t + sc.tail).toFixed(3), cues };
});
writeFileSync(join(WORK, "audio/timing.json"), JSON.stringify(timing, null, 2));
for (const s of timing) console.log(`scene ${s.id}: ${s.length.toFixed(2)} s`);
console.log("合計（場面のみ）", timing.reduce((s, x) => s + x.length, 0).toFixed(2));
