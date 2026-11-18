// 録画（WORK/work/main.mp4）を印（vmarks-main.json）で切り出し、字幕の時刻に合う速さでつなぎ、
// 字幕・省略の注記・タイトルカード・エンドカードを重ねて 1 本の MP4（無音の AAC）にする。SRT と字幕の原稿も書く。
// 道の条文ラボの edit.mjs を写して、江戸の地割りの 8 場面の EDL に書き直した。
// 出力：EDO_DEMO_DIR/edo-chiwari-demo.mp4・.srt、WORK/narration.txt、WORK/work/edit-report.txt
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, W, H, WORK, OUTDIR, FF } from "./lib.mjs";

const CLIPS = join(WORK, "clips"), SUBS = join(WORK, "subs"), CARDS = join(WORK, "cards");
mkdirSync(CLIPS, { recursive: true });
const FPS = 30, TITLE = 5.0, XF = 0.6, END = 8.0; // 監査 2：エンドカードに利用条件の行を足したので 7 → 8 秒
const timing = JSON.parse(readFileSync(join(WORK, "audio/timing.json"), "utf8"));
const L = Object.fromEntries(timing.map((s) => [s.id, s.length]));
const ff = (args) => execFileSync(FF, ["-hide_banner", "-v", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
const marks = Object.fromEntries(JSON.parse(readFileSync(join(WORK, "work", "vmarks-main.json"), "utf8")).map((m) => [m.name, m.t]));
const SRC = join(WORK, "work", "main.mp4");
const T = (expr) => {
  const m = expr.match(/^([a-z0-9_]+)([+-][\d.]+)?$/);
  const base = marks[m[1]];
  if (base == null) throw new Error(`印がない: ${m[1]}`);
  return base + (m[2] ? Number(m[2]) : 0);
};
// 場面ごとの切り出し：[始まりの印, 終わりの印, 画面での長さ（秒。null は残り）, "cut"＝前の切れ目で地図の読み込みの待ちを省いた]
// 施主の校正（2026-11-18）：字幕 2・12・20・24・31 を消したので、場面 1 の最初を 17.8 秒にし、場面 5 は幅4m未満の道のカードで終え、場面 8 は出典とライセンスの画面を見せない
// 字幕が数値や物を言う時刻に、それが画面に出るよう並べた（場面 5 は字幕 3＝足元のカード、4＝防火地域のカード、5＝幅4m未満の道のカード）
const CLICK = (n) => [`s${n}_click-0.6`, `s${n}_click+0.2`, 0.8];
const EDL = {
  1: { pieces: [["s1_ready", "s1_fade", 17.8], ["s1_fade", "s1_end", null]] },
  2: { pieces: [CLICK(2), ["s2_ready", "s2_end", null, "cut"]], gap: ["s2_click+0.2", "s2_ready"] },
  3: { pieces: [CLICK(3), ["s3_ready", "s3_end", null, "cut"]], gap: ["s3_click+0.2", "s3_ready"] },
  4: { pieces: [CLICK(4), ["s4_ready", "s4_end", null, "cut"]], gap: ["s4_click+0.2", "s4_ready"] },
  5: { pieces: [CLICK(5), ["s5_ready", "s5_cards", 3.4, "cut"], ["s5_cards", "s5_cov", 6.6], ["s5_cov", "s5_fire", 6.6], ["s5_fire", "s5_narrow", 5.6], ["s5_narrow", "s5_top-1.5", null]], gap: ["s5_click+0.2", "s5_ready"] },
  6: { pieces: [CLICK(6), ["s6_ready", "s6_jisha", 11.6, "cut"], ["s6_jisha", "s6_end", null]], gap: ["s6_click+0.2", "s6_ready"] },
  7: { pieces: [CLICK(7), ["s7_ready", "s7_end", null, "cut"]], gap: ["s7_click+0.2", "s7_ready"] },
  8: { pieces: [CLICK(8), ["s8_ready", "s8_notice", 7.5, "cut"], ["s8_notice", "s8_end", null]], gap: ["s8_click+0.2", "s8_ready"] },
};

// ---- 省略の注記（画像）。アプリの倍率の札（地図の左上）と重ならないよう、その下に置く ----
const badges = {};
{
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  for (const [id, e] of Object.entries(EDL)) {
    if (!e.gap) continue;
    const secs = T(e.gap[1]) - T(e.gap[0]);
    const label = `地図の読み込みの待ち時間 約${Math.max(1, Math.round(secs))}秒を省略`;
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:${W}px;height:${H}px;background:transparent}
      div{position:absolute;left:28px;top:150px;padding:10px 20px;border-radius:8px;background:rgba(0,0,0,.7);color:#fff;
      font-family:"Hiragino Sans",sans-serif;font-weight:600;font-size:30px}</style><div>⏩ ${label}</div>`);
    const f = join(SUBS, `gap-${id}.png`);
    await page.screenshot({ path: f, omitBackground: true });
    badges[id] = { f, label, secs };
  }
  await browser.close();
}

const ids = Object.keys(EDL).map(Number);
const report = [];
for (const id of ids) {
  const e = EDL[id];
  const target = id === 1 ? L[1] - TITLE + XF : L[id];
  const fixed = e.pieces.reduce((s, p) => s + (p[2] ?? 0), 0);
  const parts = [];
  let at = 0, gapAt = null;
  e.pieces.forEach((p, i) => {
    const a = T(p[0]), b = T(p[1]);
    const dur = p[2] ?? target - fixed;
    if (b - a <= 0.05) throw new Error(`場面 ${id} の ${i + 1} 番目が短すぎる: ${p[0]}〜${p[1]}`);
    if (dur <= 0.3) throw new Error(`場面 ${id} の残りが短すぎる: ${dur}`);
    if (p[3] === "cut" && gapAt == null) gapAt = at;
    const k = dur / (b - a), speed = (b - a) / dur;
    report.push(`場面 ${id}-${i + 1}（${p[0]}〜${p[1]}）: 録画 ${(b - a).toFixed(2)} s → 画面 ${dur.toFixed(2)} s（${speed.toFixed(2)} 倍速）${speed > 4 || speed < 0.4 ? " ← 速さに注意" : ""}`);
    const out = join(CLIPS, `s${id}-p${i + 1}.mp4`);
    ff(["-ss", a.toFixed(3), "-t", (b - a).toFixed(3), "-i", SRC, "-an",
      "-vf", `setpts=(PTS-STARTPTS)*${k.toFixed(5)},fps=${FPS},trim=duration=${dur.toFixed(3)},tpad=stop_mode=clone:stop_duration=1,trim=duration=${dur.toFixed(3)},format=yuv420p`,
      "-c:v", "libx264", "-preset", "fast", "-crf", "14", out]);
    parts.push(out);
    at += dur;
  });
  const list = join(CLIPS, `s${id}-list.txt`);
  writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n"));
  const joined = join(CLIPS, `s${id}-video.mp4`);
  ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined]);
  let base = joined;
  if (id === 1) {
    base = join(CLIPS, "s1-titled.mp4");
    ff(["-loop", "1", "-t", String(TITLE), "-framerate", String(FPS), "-i", join(CARDS, "title.png"), "-i", joined,
      "-filter_complex", `[0]format=yuv420p,settb=AVTB,fps=${FPS}[t];[1]settb=AVTB,fps=${FPS}[m];[t][m]xfade=transition=fade:duration=${XF}:offset=${TITLE - XF},format=yuv420p`,
      "-c:v", "libx264", "-preset", "fast", "-crf", "14", base]);
  }
  const sc = timing.find((s) => s.id === id);
  const inputs = ["-i", base, "-f", "lavfi", "-t", L[id].toFixed(3), "-i", "anullsrc=r=48000:cl=stereo"];
  let fc = "[0]null[v0]", n = 0, k = 2;
  sc.cues.forEach((c, i) => {
    inputs.push("-i", join(SUBS, `s${id}-${i + 1}.png`));
    fc += `;[v${n}][${k}]overlay=0:0:enable='between(t,${c.start.toFixed(3)},${(c.end + 0.15).toFixed(3)})'[v${n + 1}]`;
    n++; k++;
  });
  if (badges[id] && gapAt != null) {
    inputs.push("-i", badges[id].f);
    fc += `;[v${n}][${k}]overlay=0:0:enable='between(t,${gapAt.toFixed(3)},${(gapAt + 3.2).toFixed(3)})'[v${n + 1}]`;
    n++; k++;
    report.push(`場面 ${id}: 注記「${badges[id].label}」（実際 ${badges[id].secs.toFixed(1)} 秒）を ${gapAt.toFixed(1)} 秒から`);
  }
  ff([...inputs, "-filter_complex", fc, "-map", `[v${n}]`, "-map", "1:a", "-t", L[id].toFixed(3),
    "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-r", String(FPS), "-c:a", "pcm_s16le", "-ar", "48000", join(CLIPS, `scene-${id}.mkv`)]);
  console.log(`scene ${id} done`);
}

ff(["-loop", "1", "-t", String(END), "-framerate", String(FPS), "-i", join(CARDS, "end.png"), "-f", "lavfi", "-t", String(END), "-i", "anullsrc=r=48000:cl=stereo",
  "-vf", `format=yuv420p,fade=t=out:st=${END - 0.8}:d=0.8`, "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-r", String(FPS), "-c:a", "pcm_s16le", "-shortest", join(CLIPS, "scene-end.mkv")]);

const all = [...ids.map((id) => join(CLIPS, `scene-${id}.mkv`)), join(CLIPS, "scene-end.mkv")];
const outMp4 = join(OUTDIR, "edo-chiwari-demo.mp4");
const cat = all.map((_, i) => `[${i}:v][${i}:a]`).join("") + `concat=n=${all.length}:v=1:a=1[v][a0];[a0]aresample=48000[a]`;
ff([...all.flatMap((f) => ["-i", f]), "-filter_complex", cat, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
  "-r", String(FPS), "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", outMp4]);

const ts = (s) => { const ms = Math.round(s * 1000); const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`; };
let off = 0, idx = 0;
const srt = [], txt = ["江戸の地割り デモ動画 字幕の原稿（声なし）", ""], cueTimes = [];
for (const id of ids) {
  const sc = timing.find((s) => s.id === id);
  txt.push(`■ 場面 ${id} ${sc.name}（${ts(off).slice(3, 8)}〜${ts(off + sc.length).slice(3, 8)}）`);
  for (const c of sc.cues) {
    idx++;
    srt.push(`${idx}\n${ts(off + c.start)} --> ${ts(off + c.end + 0.15)}\n${c.sub}\n`);
    cueTimes.push({ n: idx, scene: id, mid: +(off + (c.start + c.end) / 2).toFixed(2), sub: c.sub });
    txt.push(c.sub);
  }
  txt.push("");
  off += sc.length;
}
txt.push(`■ エンドカード（${ts(off).slice(3, 8)}〜${ts(off + END).slice(3, 8)}）出典の表示`);
writeFileSync(join(OUTDIR, "edo-chiwari-demo.srt"), srt.join("\n"));
writeFileSync(join(WORK, "narration.txt"), txt.join("\n") + "\n");
writeFileSync(join(WORK, "work", "cue-times.json"), JSON.stringify(cueTimes, null, 1));
writeFileSync(join(WORK, "work", "edit-report.txt"), report.join("\n") + "\n");
console.log(report.join("\n"));
console.log("出力", outMp4, "長さ", (off + END).toFixed(2), "s");
