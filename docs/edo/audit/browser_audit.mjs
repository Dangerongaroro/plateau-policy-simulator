// 監査用：静的版（5192）を PC・タブレット・スマホの幅で最初から最後まで通し、実装の walkthrough.mjs とは別の観点で確かめる。
//  - 読み込みの失敗（requestfailed・HTTP 400 以上）、コンソールのエラーと警告
//  - 各場面の本文・数・注意書き・出典の欄（Cesium の credit）が画面に見えているか、要素の重なり、横スクロール
//  - 操作：キーボードの → ←、スライダー、切り替え、出典の画面（Esc で閉じる）
// 使い方：node docs/edo/audit/browser_audit.mjs <出力先> [URL]
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ?? join(homedir(), "Desktop/卒論/zoomラン/node_modules/playwright"));
const [out, url = "http://127.0.0.1:5192/"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const VIEWS = [[1440, 900], [768, 1024], [375, 812]];
const browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const report = [];
for (const [w, h] of VIEWS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: w < 800 });
  const page = await ctx.newPage();
  const v = { size: `${w}x${h}`, console: [], failed: [], http: [], stops: [] };
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) v.console.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => v.console.push(`pageerror: ${String(e).slice(0, 300)}`));
  page.on("requestfailed", (r) => v.failed.push(`${r.url().slice(0, 160)} ${r.failure()?.errorText}`));
  page.on("response", (r) => { if (r.status() >= 400) v.http.push(`${r.status()} ${r.url().slice(0, 160)}`); });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-next]", { timeout: 60000 });
  const total = Number((await page.textContent(".count")).split("/")[1]);
  for (let i = 0; i < total; i++) {
    if (i > 0) await page.keyboard.press("ArrowRight");
    await page.waitForFunction((n) => document.querySelector(".app")?.getAttribute("data-stop-index") === String(n), i);
    const t0 = Date.now();
    let st = "timeout";
    try { await page.waitForFunction(() => ["ready", "error"].includes(document.documentElement.dataset.map), null, { timeout: 45000 }); st = await page.evaluate(() => document.documentElement.dataset.map); } catch {}
    await page.waitForTimeout(1500);
    const info = await page.evaluate(() => {
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom }; };
      const credits = document.querySelector(".cesium-widget-credits");
      const cr = credits?.getBoundingClientRect();
      const notice = document.querySelector(".notice")?.getBoundingClientRect();
      const panel = document.querySelector(".panel");
      return {
        title: document.querySelector(".panel h2")?.textContent,
        body: [...document.querySelectorAll(".panel > p")].map((p) => p.textContent),
        badge: document.querySelector(".badge")?.textContent ?? null,
        tiles: document.documentElement.dataset.tiles ?? null,
        credits: credits?.textContent ?? null,
        creditsBox: cr ? { top: cr.top, bottom: cr.bottom, h: cr.height } : null,
        noticeBox: notice ? { top: notice.top, bottom: notice.bottom } : null,
        noticeVisible: notice ? notice.bottom <= window.innerHeight + 1 : false,
        map: r(".map-wrap"), panel: r(".panel"), panelScroll: panel ? panel.scrollHeight - panel.clientHeight : null,
        hscroll: document.documentElement.scrollWidth > window.innerWidth,
        legend: [...document.querySelectorAll(".legend-title")].map((e) => e.textContent),
        cards: [...document.querySelectorAll(".card")].map((c) => ({ k: c.dataset.key, t: c.querySelector("h3").textContent, b: c.querySelector('[data-zone="buke"]').textContent, m: c.querySelector('[data-zone="machi"]').textContent, v: c.querySelector(".verdict").textContent })),
        smallFont: [...document.querySelectorAll(".panel *, .notice")].filter((e) => e.childElementCount === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 12).map((e) => e.textContent.slice(0, 30)),
      };
    });
    await page.screenshot({ path: join(out, `${w}x${h}_${String(i + 1).padStart(2, "0")}.png`) });
    v.stops.push({ i: i + 1, st, waitMs: Date.now() - t0, ...info });
    console.log(`${w}x${h} ${i + 1} ${info.title} ${st} ${Date.now() - t0}ms tiles=${info.tiles}`);
  }
  // ← で戻れるか
  await page.keyboard.press("ArrowLeft");
  v.backOk = await page.evaluate(() => document.querySelector(".app")?.getAttribute("data-stop-index"));
  // 切り替えとスライダー（7 場面目）
  const cb = page.locator(".controls input[type=checkbox]");
  v.checkboxes = await cb.count();
  if (v.checkboxes) { await cb.nth(1).check(); await page.waitForTimeout(500); v.buildingsLegend = await page.locator(".legend-title").allTextContents(); await page.locator(".seg input").nth(1).check().catch(() => {}); await page.waitForTimeout(300); v.heightLegend = await page.locator(".legend-title").allTextContents(); v.badgeAfterBuildings = await page.locator(".badge").textContent().catch(() => null); }
  await page.locator("input[type=range]").fill("0.2");
  v.range = await page.locator("input[type=range]").inputValue();
  await page.screenshot({ path: join(out, `${w}x${h}_toggles.png`) });
  // 出典
  await page.click("button.link");
  await page.waitForSelector(".dialog");
  v.license = await page.$eval(".dialog", (e) => e.innerText);
  v.dialogFits = await page.$eval(".dialog", (e) => { const b = e.getBoundingClientRect(); return b.width <= window.innerWidth && b.top >= 0; });
  await page.screenshot({ path: join(out, `${w}x${h}_license.png`), fullPage: false });
  await page.keyboard.press("Escape");
  v.dialogClosed = (await page.$(".dialog")) === null;
  report.push(v);
  console.log(`${w}x${h} console=${v.console.length} failed=${v.failed.length} http=${v.http.length}`);
  await ctx.close();
}
await browser.close();
writeFileSync(join(out, "audit-report.json"), JSON.stringify(report, null, 1));
