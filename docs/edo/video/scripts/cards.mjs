// タイトルカード・エンドカード・字幕の画像（1920×1080 PNG、字幕は透過）をヘッドレス Chromium で描く。
// 道の条文ラボの cards.mjs を写して直した。字幕は地図の側（左 1320px）の下に置き、右の説明欄を隠さない。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, W, H, WORK } from "./lib.mjs";

const SUBS = join(WORK, "subs"), CARDS = join(WORK, "cards");
mkdirSync(SUBS, { recursive: true }); mkdirSync(CARDS, { recursive: true });
const timing = JSON.parse(readFileSync(join(WORK, "audio/timing.json"), "utf8"));
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const FONT = `font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif;`;
const MAPW = 1300; // 字幕を置く幅（地図の側）

/** 長い字幕は、真ん中に近い読点・句点で 2 行に分ける */
function wrap(text) {
  if ([...text].length <= 30 || text.includes("\n")) return text;
  const mid = text.length / 2;
  let best = -1;
  for (let i = 0; i < text.length - 1; i++) if ("、。".includes(text[i]) && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  if (best < 0 || Math.abs(best - mid) > text.length * 0.3) return text;
  return text.slice(0, best + 1) + "\n" + text.slice(best + 1).trim();
}
const subHtml = (text) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:${W}px;height:${H}px;background:transparent;overflow:hidden}
.band{position:absolute;left:10px;width:fit-content;margin-left:calc((${MAPW}px - var(--w, 0px)) / 2);bottom:118px;max-width:${MAPW}px;box-sizing:border-box;padding:10px 26px 12px;
  background:rgba(0,0,0,.70);border-radius:10px;color:#fff;${FONT}font-weight:600;font-size:38px;line-height:1.45;
  text-align:center;white-space:pre-wrap;line-break:strict;text-shadow:0 1px 2px rgba(0,0,0,.5)}
</style></head><body><div class="band">${esc(wrap(text))}</div></body></html>`;

const cardBase = `html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#fff;color:#1a1a1c;${FONT}}`;
const titleHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${cardBase}
.wrap{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:0 200px}
.kicker{font-size:30px;color:#0031d8;font-weight:700;letter-spacing:.08em;margin-bottom:26px}
h1{margin:0;font-size:120px;font-weight:800;line-height:1.15;white-space:nowrap;letter-spacing:.04em}
.line{width:140px;height:8px;background:#0031d8;margin:44px 0 40px}
.sub{font-size:46px;line-height:1.6;color:#333;font-weight:500}
.foot{position:absolute;left:200px;top:80px;font-size:26px;color:#666}
</style></head><body><div class="wrap">
<div class="kicker">デモ動画（約3分・デモ版）</div>
<h1>江戸の地割り</h1>
<div class="line"></div>
<div class="sub">切絵図とPLATEAUを重ねて、街の形を語る<br><span style="font-size:34px;color:#555">コース：本郷台地と菊坂（東京都文京区）</span></div>
</div><div class="foot">画面は実物の操作の録画です（地図の読み込みの待ち時間は省略）</div></body></html>`;

const endHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${cardBase}
.wrap{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:0 170px}
h1{margin:0;font-size:76px;font-weight:800;line-height:1.15;letter-spacing:.04em}
.line{width:120px;height:7px;background:#0031d8;margin:30px 0 34px}
h2{margin:0 0 14px;font-size:30px;color:#0031d8;font-weight:700;letter-spacing:.06em}
ul{margin:0;padding:0;list-style:none}
li{font-size:26px;line-height:1.42;margin:0 0 10px;padding-left:1.1em;text-indent:-1.1em;color:#222}
li::before{content:"・"}
.url{font-size:23px;color:#555}
</style></head><body><div class="wrap">
<h1>江戸の地割り</h1>
<div class="line"></div>
<h2>出典</h2>
<ul>
<li>江戸切絵図：国立国会図書館デジタルコレクションより（『本郷湯島絵図』を含む尾張屋版の9枚。9枚ともパブリックドメイン）<br><span class="url">https://dl.ndl.go.jp/pid/1286676</span></li>
<li>位置合わせ：人文学オープンデータ共同利用センター（CODH）「江戸マップ」・日本版 Map Warper<span style="white-space:nowrap">（CC BY-SA 4.0）</span></li>
<li>3D都市モデル（Project PLATEAU）文京区（2025年度）（国土交通省）を加工して作成<br><span class="url">https://www.geospatial.jp/ckan/dataset/plateau-13105-bunkyo-ku-2025</span></li>
<li>地理院タイル（淡色地図、国土地理院）</li>
<li>この動画の切絵図を含む画面と区画の色分けは、CC BY-SA 4.0 として扱う考えです（位置合わせ画像の条件は未確認で、公開の前に確かめます）</li>
<li>切絵図には当時の表記がそのまま含まれます。色の読み取りと集計はこの作品で行い、人による確認はしていません</li>
</ul></div></body></html>`;

const browser = await launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
let warn = 0;
const shot = async (html, path, transparent) => {
  await page.setContent(html); await page.evaluate(() => document.fonts.ready);
  const info = await page.evaluate(() => { const b = document.querySelector(".band"); if (!b) return null;
    b.style.setProperty("--w", b.getBoundingClientRect().width + "px"); const r = b.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), lines: Math.round((r.height - 22) / (38 * 1.45)) }; });
  if (info && (info.right > 1320 || info.lines > 2)) { warn++; console.log("!!! 字幕がはみ出す・3 行", path, JSON.stringify(info)); }
  await page.screenshot({ path, omitBackground: transparent });
};
await shot(titleHtml, join(CARDS, "title.png"), false);
await shot(endHtml, join(CARDS, "end.png"), false);
const list = [];
for (const s of timing) for (const [i, c] of s.cues.entries()) {
  const f = join(SUBS, `s${s.id}-${i + 1}.png`);
  await shot(subHtml(c.sub), f, true);
  list.push(f);
}
writeFileSync(join(SUBS, "list.txt"), list.join("\n"));
await browser.close();
console.log("字幕", list.length, "枚", warn ? `警告 ${warn}` : "警告なし");
for (const s of timing) for (const c of s.cues) console.log(JSON.stringify(wrap(c.sub)));
