// 字幕なしの場面の映像（WORK/clips/sN-video.mp4）から 1920×1080 の静止画を書き出す → EDO_DEMO_DIR/stills/
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { WORK, OUTDIR, FF } from "./lib.mjs";
const OUT = join(OUTDIR, "stills"); mkdirSync(OUT, { recursive: true });
const picks = [
  ["01-bunkyo.png", 1, 3.0], ["02-terrain.png", 2, 6.0], ["03-landuse.png", 3, 12.0], ["04-buildings.png", 4, 6.0],
  ["05-cards.png", 5, 14.0], ["06-narrow.png", 6, 8.0], ["07-slope.png", 7, 8.0], ["08-limits.png", 8, 14.0],
];
for (const [name, s, t] of picks) {
  execFileSync(FF, ["-v", "error", "-y", "-ss", String(t), "-i", join(WORK, "clips", `s${s}-video.mp4`), "-frames:v", "1", join(OUT, name)]);
  console.log(name);
}
