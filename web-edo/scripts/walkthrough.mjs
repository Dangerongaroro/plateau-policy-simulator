// デモの筋書きを最初から最後まで通し、場面ごとに写真を撮る（Playwright）。
// 使い方：node scripts/walkthrough.mjs <写真の出力先> [URL] [幅x高さ ...]
//   例：node scripts/walkthrough.mjs /tmp/shots http://127.0.0.1:5192/ 1440x900 768x1024 375x812
// Playwright は環境変数 PLAYWRIGHT_DIR（既定 ~/Desktop/卒論/zoomラン/node_modules/playwright）から読む。
// GPU=1 で画面のあるブラウザを使う（既定はヘッドレス＋SwiftShader）。
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ?? join(homedir(), "Desktop/卒論/zoomラン/node_modules/playwright"));
const [out, url = "http://127.0.0.1:5192/", ...sizes] = process.argv.slice(2);
if (!out) { console.error("出力先を指定してください"); process.exit(2); }
mkdirSync(out, { recursive: true });
const numbers = JSON.parse(readFileSync(new URL("../public/data/numbers.json", import.meta.url), "utf-8"));
const VIEWS = (sizes.length ? sizes : ["1440x900"]).map((s) => s.split("x").map(Number));

const browser = await chromium.launch({
  headless: process.env.GPU !== "1",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const report = { url, views: [] };
let failed = false;
for (const [w, h] of VIEWS) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-next]", { timeout: 60000 });
  const total = Number((await page.textContent(".count")).split("/")[1]);
  const view = { size: `${w}x${h}`, stops: [], errors };
  for (let i = 0; i < total; i++) {
    if (i > 0) await page.click("[data-next]");
    await page.waitForFunction((n) => document.querySelector(".app")?.getAttribute("data-stop-index") === String(n), i);
    const t0 = Date.now();
    let mapState = "timeout";
    try {
      await page.waitForFunction(() => document.documentElement.dataset.map === "ready" || document.documentElement.dataset.map === "error", null, { timeout: 45000 });
      mapState = await page.evaluate(() => document.documentElement.dataset.map);
    } catch { /* 時間切れも記録する */ }
    await page.waitForTimeout(800);
    const title = await page.textContent(".panel h2");
    const shot = join(out, `${w}x${h}_${String(i + 1).padStart(2, "0")}.png`);
    await page.screenshot({ path: shot });
    const st = { i: i + 1, title, mapState, waitMs: Date.now() - t0, shot, tiles: await page.evaluate(() => document.documentElement.dataset.tiles ?? null) };
    if (await page.$(".cards")) {
      const shown = await page.$$eval(".card", (els) => els.map((e) => ({ key: e.getAttribute("data-key"), buke: e.querySelector('[data-zone="buke"]').textContent, machi: e.querySelector('[data-zone="machi"]').textContent })));
      st.cardsMatch = shown.every((c) => {
        const m = numbers.metrics.find((x) => x.key === c.key);
        return c.buke === `${m.values.buke.toFixed(1)}${m.unit}` && c.machi === `${m.values.machi.toFixed(1)}${m.unit}`;
      });
      st.cards = shown.length;
      if (!st.cardsMatch) failed = true;
    }
    if (mapState !== "ready") failed = true;
    view.stops.push(st);
    console.log(`${w}x${h} ${i + 1}/${total} ${title} map=${mapState} ${st.waitMs}ms${st.cards ? ` cards=${st.cards} match=${st.cardsMatch}` : ""}`);
  }
  // 出典とライセンスの画面
  await page.click("button.link");
  await page.waitForSelector(".dialog");
  await page.screenshot({ path: join(out, `${w}x${h}_license.png`) });
  view.license = await page.$eval(".dialog", (e) => e.textContent.includes("国立国会図書館") && e.textContent.includes("CODH") && e.textContent.includes("PLATEAU") && e.textContent.includes("地理院"));
  view.notice = await page.$eval(".notice", (e) => e.textContent);
  view.hscroll = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (!view.license || view.hscroll) failed = true;
  const real = errors.filter((e) => !/favicon/.test(e));
  if (real.length) failed = true;
  console.log(`${w}x${h} license=${view.license} hscroll=${view.hscroll} consoleErrors=${real.length}`);
  real.slice(0, 5).forEach((e) => console.log("  error:", e.slice(0, 300)));
  report.views.push(view);
  await page.close();
}
await browser.close();
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 1));
console.log(failed ? "NG" : "OK");
process.exit(failed ? 1 : 0);
