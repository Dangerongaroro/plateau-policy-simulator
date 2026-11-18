// 録画・カードの共通部品。道の条文ラボ（plateau-demo/v8/scripts/lib.mjs）を写して直した。
// 変えた点：Playwright は web-edo の devDependencies（1.64.1）を使う。画面は CSS 1280×720・倍率 1.5 で描き、
// 1920×1080 の画面写真を受け取る（パネルの文字を動画で読める大きさにするため）。出力の置き場所は WORK（Git の外）。
// アプリのコードは変えない（addInitScript で疑似カーソルとクリックの円を足すだけ）。
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "..", "..", "..", "..");
const { chromium } = require(process.env.PLAYWRIGHT_DIR ?? join(REPO, "web-edo", "node_modules", "playwright"));
export { chromium };
export const APP = process.env.APP_URL ?? "http://127.0.0.1:5192/";
export const OUTDIR = process.env.EDO_DEMO_DIR ?? join(REPO, "..", "edo-demo"); // 既定はリポジトリと同じ階層の edo-demo/
export const WORK = join(OUTDIR, "video-work");
export const FF = process.env.FFMPEG ?? "/opt/homebrew/bin/ffmpeg";
export const W = 1920, H = 1080;
export const VW = 1280, VH = 720, DSF = 1.5;

export async function launch() {
  if (process.env.GPU === "1") return chromium.launch({ channel: "chromium", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  return chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
}

const CURSOR = `
(() => {
  const css = \`
  #__demo_cursor{position:fixed;left:0;top:0;width:22px;height:28px;margin:-2px 0 0 -2px;z-index:2147483647;pointer-events:none}
  #__demo_cursor svg{filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))}
  .__demo_ripple{position:fixed;z-index:2147483646;pointer-events:none;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;
    border:3px solid rgba(0,49,216,.85);background:rgba(0,49,216,.18);animation:__demo_rip .6s ease-out forwards}
  @keyframes __demo_rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.25);opacity:0}}\`;
  const add = () => {
    if (document.getElementById("__demo_cursor")) return;
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    const c = document.createElement("div"); c.id = "__demo_cursor";
    c.innerHTML = '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2 L2 22 L7.5 17 L11 25 L14.5 23.5 L11 15.8 L18.5 15.8 Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    c.style.transform = "translate(1000px,400px)";
    document.body.appendChild(c);
    window.addEventListener("mousemove", (e) => { c.style.transform = \`translate(\${e.clientX}px,\${e.clientY}px)\`; }, true);
    window.addEventListener("mousedown", (e) => {
      const r = document.createElement("div"); r.className = "__demo_ripple"; r.style.left = e.clientX + "px"; r.style.top = e.clientY + "px";
      document.body.appendChild(r); setTimeout(() => r.remove(), 700);
    }, true);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add); else add();
})();`;

export async function newPage(browser, dir) {
  const context = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: DSF });
  await context.addInitScript(CURSOR);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  page.on("console", (m) => { if (m.type() === "error") console.log("console.error", m.text().slice(0, 300)); });
  let stop = async () => {};
  if (dir) {
    mkdirSync(dir, { recursive: true });
    const cdp = await context.newCDPSession(page);
    const frames = [];
    cdp.on("Page.screencastFrame", async (f) => {
      const n = frames.length + 1, file = join(dir, `f${String(n).padStart(6, "0")}.jpg`);
      writeFileSync(file, Buffer.from(f.data, "base64"));
      frames.push({ file, t: f.metadata.timestamp });
      try { await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }); } catch {}
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
    stop = async () => {
      const end = Date.now() / 1000;
      await cdp.send("Page.stopScreencast").catch(() => {});
      writeFileSync(join(dir, "frames.json"), JSON.stringify({ frames, end }));
      return frames.length;
    };
  }
  return { context, page, stop };
}
export function marker() {
  const marks = [];
  return { marks, async mark(name) { const t = Date.now() / 1000; marks.push({ name, t }); console.log(`mark ${name} ${new Date(t * 1000).toISOString().slice(11, 23)}`); } };
}
export async function moveTo(page, locator, { steps = 14, dx = 0, dy = 0 } = {}) {
  const b = await locator.boundingBox();
  if (!b) throw new Error("要素が見えない");
  const x = b.x + b.width / 2 + dx, y = b.y + b.height / 2 + dy;
  await page.mouse.move(x, y, { steps });
  return { x, y };
}
export async function clickEl(page, locator, { pause = 300, steps = 14 } = {}) {
  await moveTo(page, locator, { steps });
  await page.waitForTimeout(pause);
  await locator.click({ delay: 80, timeout: 15000 });
}
/** スクロールできる枠の中だけを滑らかにスクロール */
export async function scrollPane(page, selector, y, ms = 900) {
  await page.evaluate(([sel, top, ms]) => new Promise((res) => {
    const e = document.querySelector(sel); if (!e) return res();
    const s = e.scrollTop, t0 = performance.now();
    top = Math.max(0, Math.min(top, e.scrollHeight - e.clientHeight));
    const f = (t) => { const k = Math.min(1, (t - t0) / ms); const q = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; e.scrollTop = s + (top - s) * q; if (k < 1) requestAnimationFrame(f); else res(); };
    requestAnimationFrame(f);
  }), [selector, y, ms]);
}
/** 枠の中で、要素の上端が枠の上から off の位置に来るようスクロール */
export async function scrollPaneTo(page, selector, target, off = 8, ms = 900) {
  const y = await page.evaluate(([sel, tg, off]) => {
    const e = document.querySelector(sel), t = document.querySelector(tg);
    return t.getBoundingClientRect().top - e.getBoundingClientRect().top + e.scrollTop - off;
  }, [selector, target, off]);
  await scrollPane(page, selector, y, ms);
}
