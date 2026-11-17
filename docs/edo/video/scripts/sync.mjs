// screencast のフレーム（JPEG と時刻）を 30fps の動画 WORK/work/main.mp4 にし、印を動画の時刻に直して WORK/work/vmarks-main.json に書く。
// 道の条文ラボの sync.mjs を写して置き場所を直した。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORK, FF } from "./lib.mjs";
const name = process.argv[2] ?? "main";
const DIR = join(WORK, "frames", name);
const { frames, end } = JSON.parse(readFileSync(join(DIR, "frames.json"), "utf8"));
const marks = JSON.parse(readFileSync(join(WORK, "work", "marks.json"), "utf8"));
const t0 = frames[0].t;
const lines = [];
frames.forEach((f, i) => { const nx = i + 1 < frames.length ? frames[i + 1].t : end; lines.push(`file '${f.file}'`, `duration ${Math.max(0.001, nx - f.t).toFixed(4)}`); });
lines.push(`file '${frames[frames.length - 1].file}'`);
const list = join(DIR, "concat.txt");
writeFileSync(list, lines.join("\n"));
const out = join(WORK, "work", `${name}.mp4`);
execFileSync(FF, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-vf", "fps=30,scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p", "-c:v", "libx264", "-preset", "fast", "-crf", "14", out]);
const gaps = frames.slice(1).map((f, i) => f.t - frames[i].t);
console.log(`${name}: ${frames.length} フレーム、${(end - t0).toFixed(1)} 秒、平均 ${(frames.length / (end - t0)).toFixed(1)} fps、最大の間 ${Math.max(...gaps).toFixed(2)} 秒`);
const v = marks.map((m) => ({ name: m.name, t: +(m.t - t0).toFixed(3) }));
writeFileSync(join(WORK, "work", `vmarks-${name}.json`), JSON.stringify(v, null, 2));
console.log(v.map((x) => `${x.name} ${x.t}`).join("  "));
