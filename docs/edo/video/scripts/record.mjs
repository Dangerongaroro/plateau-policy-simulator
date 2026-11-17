// 静的版（web-edo の npm run preview、http://127.0.0.1:5192/）を Playwright で操作し、CDP の screencast で録る。
// 道の条文ラボの record.mjs の作り（印・疑似カーソル・screencast）を写し、江戸の地割りの 8 場面に合わせて書き直した。
// 使い方：GPU=1 node record.mjs → WORK/frames/main/（フレーム）・WORK/work/marks.json（印）
// アプリのコードとデータは変えない。待つ印は html[data-map=ready]・html[data-tiles=loaded]（docs/edo/IMPLEMENTATION.md 6 節）。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP, WORK, launch, newPage, marker, moveTo, clickEl, scrollPane, scrollPaneTo } from "./lib.mjs";

const FR = join(WORK, "frames", "main");
mkdirSync(join(WORK, "work"), { recursive: true });
const browser = await launch();
const { page, stop } = await newPage(browser, FR);
const { marks, mark } = marker();
const W8 = (ms) => page.waitForTimeout(ms);
const waitReady = async (tiles = false) => {
  await page.waitForFunction((t) => document.documentElement.dataset.map === "ready" && (!t || document.documentElement.dataset.tiles === "loaded"), tiles, { timeout: 90000 }).catch(() => console.log("!!! 読み込みの時間切れ"));
  await W8(700);
};
const next = async (n, tiles = false) => {
  await clickEl(page, page.locator("[data-next]"), { pause: 250 });
  await mark(`s${n}_click`);
  await page.waitForFunction((i) => document.querySelector(".app")?.getAttribute("data-stop-index") === String(i), n - 1);
  await page.waitForFunction(() => document.documentElement.dataset.map !== "ready", null, { timeout: 3000 }).catch(() => {});
  await waitReady(tiles);
  await mark(`s${n}_ready`);
};
const MAPC = { x: 440, y: 380 };

try {
  await page.goto(APP, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-next]", { timeout: 60000 });
  await waitReady();
  await page.mouse.move(MAPC.x, MAPC.y);
  await W8(1500);
  // 場面 1：文京区全体。切絵図の濃さを下げて今の道を見せ、戻す
  await mark("s1_ready");
  await W8(6000);
  const slider = page.locator('input[type=range][aria-label="切絵図の濃さ"]');
  const b = await slider.boundingBox();
  const y = b.y + b.height / 2, x85 = b.x + b.width * 0.85, x10 = b.x + b.width * 0.1;
  await page.mouse.move(x85, y, { steps: 16 }); await W8(300);
  await mark("s1_fade");
  await page.mouse.down();
  await page.mouse.move(x10, y, { steps: 40 });
  await page.mouse.up();
  await W8(3500);
  await mark("s1_faded");
  await page.mouse.move(x10, y, { steps: 2 }); await page.mouse.down();
  await page.mouse.move(x85, y, { steps: 30 }); await page.mouse.up();
  await W8(1200);
  await mark("s1_end");

  // 場面 2：台地と谷
  await next(2);
  await moveTo(page, page.locator(".map-wrap"), { dx: -120, dy: 40, steps: 20 });
  await W8(9000);
  await mark("s2_end");

  // 場面 3：区画の色
  await next(3);
  await W8(4000);
  await moveTo(page, page.locator(".legend"), { steps: 20 });
  await W8(4000);
  await moveTo(page, page.locator(".map-wrap"), { dx: 150, dy: -30, steps: 24 });
  await W8(12000);
  await mark("s3_end");

  // 場面 4：今の建物
  await next(4, true);
  await moveTo(page, page.locator(".map-wrap"), { dx: -60, dy: 60, steps: 20 });
  await W8(8000);
  await mark("s4_end");

  // 場面 5：数で比べる。カードを順に見せる
  await next(5, true);
  await W8(5000);
  await mark("s5_head");
  await scrollPaneTo(page, ".panel", ".cards", 6, 1000); await W8(1200);
  await mark("s5_cards");
  await W8(2500);
  await scrollPaneTo(page, ".panel", '.card[data-key="coverage"]', 6, 900); await W8(400);
  await mark("s5_cov");
  await W8(5000);
  await scrollPaneTo(page, ".panel", '.card[data-key="fireDistrictShare"]', 6, 900); await W8(400);
  await mark("s5_fire");
  await W8(5000);
  await scrollPaneTo(page, ".panel", '.card[data-key="narrowRoadShare"]', 6, 900); await W8(400);
  await mark("s5_narrow");
  await W8(5000);
  await scrollPane(page, ".panel", 0, 1000); await W8(400);
  await mark("s5_top");
  await W8(5000);
  await mark("s5_end");

  // 場面 6：細い道（菊坂の谷）
  await next(6);
  await moveTo(page, page.locator(".map-wrap"), { dx: 0, dy: 40, steps: 20 });
  await W8(9000);
  await mark("s6_jisha");
  await moveTo(page, page.locator(".panel p").nth(4), { steps: 20 });
  await W8(7000);
  await mark("s6_end");

  // 場面 7：坂
  await next(7);
  await moveTo(page, page.locator(".map-wrap"), { dx: 60, dy: 0, steps: 20 });
  await W8(15000);
  await mark("s7_end");

  // 場面 8：限界と出典
  await next(8);
  await W8(9000);
  await mark("s8_notice");
  await moveTo(page, page.locator(".notice"), { steps: 20 });
  await W8(4000);
  await scrollPaneTo(page, ".panel", "button.link", 300, 800); await W8(300);
  await clickEl(page, page.locator("button.link"));
  await page.waitForSelector(".dialog");
  await W8(300);
  await mark("s8_lic");
  await W8(3500);
  await page.evaluate(() => { const d = document.querySelector(".dialog"); d.scrollTo({ top: 520, behavior: "smooth" }); });
  await W8(4000);
  await mark("s8_end");
} finally {
  const n = await stop();
  writeFileSync(join(WORK, "work", "marks.json"), JSON.stringify(marks, null, 2));
  console.log("フレーム", n);
  await browser.close();
}
