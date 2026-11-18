// slides.html を 1920×1080 の PDF にし、はみ出しと改行を検査する。
// 使い方: node build-pdf.mjs（道の条文ラボの build-pdf.mjs を写し、Playwright の場所と出力先を直した）
// 2026-11-15: 検査を足した。前の検査は「スライドの外へ出たか」だけを見ていたので、
//   箱（カード・表のます・SVG の四角）の中から隣の箱へはみ出した文字（p7 の SVG の 1 行目）を見逃していた。
//   SVG の <text> は箱の四角（<rect>）と兄弟で、DOM の親子では囲まれていないため、親との比較でも見つからない。
//   いまは (1) スライドの外 (2) 要素の scrollWidth/scrollHeight と clientWidth/clientHeight（中身が箱より広い）
//   (3) 文字の行が、いちばん近い箱（.card .shot .note td th li p）の右端を越える (4) SVG の <text> が、
//   その書き出しの点を含む <rect> の外へ出る (5) 改行の位置（数字や英字の途中・数字と単位の間・最後の行が 1〜2 字）を見る。
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
const HERE0 = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_DIR ?? join(HERE0, "..", "..", "..", "web-edo", "node_modules", "playwright"));
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.OUT ?? join(process.env.EDO_DEMO_DIR ?? join(HERE0, "..", "..", "..", "..", "edo-demo"), "edo-chiwari-slides.pdf");
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
await p.goto(pathToFileURL(join(HERE, process.env.SLIDES ?? "slides.html")).href, { waitUntil: "networkidle" });
await p.evaluate(() => document.fonts.ready);
console.log("fonts:", await p.evaluate(() => [...document.fonts].filter(f => f.status === "loaded").length));
await p.emulateMedia({ media: "print" });
await p.pdf({ path: OUT, width: "1920px", height: "1080px", printBackground: true, preferCSSPageSize: true });
const res = await p.evaluate(() => {
  const name = (e) => e.tagName.toLowerCase() + (typeof e.className === "string" && e.className ? "." + e.className.split(" ").join(".") : "");
  const snip = (e) => (e.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24);
  const BOX = ".card, .shot, .note, td, th, li, p, h1, h2, h3";
  return [...document.querySelectorAll(".slide")].map((s, i) => {
    const r = s.getBoundingClientRect(); const bad = [], warn = [];
    s.querySelectorAll("*").forEach((e) => {
      const q = e.getBoundingClientRect();
      if (q.width && (q.bottom > r.bottom + 1 || q.right > r.right + 1)) bad.push(`スライドの外 ${name(e)}:${Math.round(q.bottom - r.top)}`);
      if (q.bottom > r.top + 1040 && e.matches("p, li, td, table, .cap, .shot") && !e.closest("svg")) warn.push(`下端に近い（1040 より下）${name(e)} 「${snip(e)}」 bottom=${Math.round(q.bottom - r.top)}`);
      if (!(e instanceof SVGElement)) {
        const cs = getComputedStyle(e);
        if (cs.overflow !== "visible" || e.matches(".slide")) {} // overflow:hidden の箱は (3) で見る
        else if (e.clientWidth && e.scrollWidth > e.clientWidth + 1) bad.push(`中身が箱より広い ${name(e)} 「${snip(e)}」 ${e.scrollWidth}>${e.clientWidth}`);
      }
    });
    // (3) 文字の行が箱の右端・下端を越える
    const tw = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
    for (let t; (t = tw.nextNode());) {
      if (!t.textContent.trim() || t.parentElement.closest("svg")) continue;
      const box = t.parentElement.closest(BOX); if (!box) continue;
      const br = box.getBoundingClientRect(); const rg = document.createRange(); rg.selectNodeContents(t);
      for (const lr of rg.getClientRects()) if (lr.width && (lr.right > br.right + 1 || lr.left < br.left - 1)) { bad.push(`文字が箱の外 ${name(box)} 「${t.textContent.trim().slice(0, 20)}」`); break; }
    }
    // (4) SVG の文字と、それを囲む四角
    s.querySelectorAll("svg").forEach((svg) => {
      const rects = [...svg.querySelectorAll("rect")].map((x) => x.getBoundingClientRect());
      svg.querySelectorAll("text").forEach((tx) => {
        const tr = tx.getBoundingClientRect(); const x0 = tr.left + 2, y0 = (tr.top + tr.bottom) / 2;
        const hold = rects.filter((R) => x0 >= R.left && x0 <= R.right && y0 >= R.top && y0 <= R.bottom).sort((a, c) => a.width * a.height - c.width * c.height)[0];
        const outer = svg.getBoundingClientRect();
        const R = hold ?? outer;
        if (tr.right > R.right - 2 || tr.bottom > R.bottom + 1) bad.push(`SVG の文字が${hold ? "四角" : "図"}の外 「${tx.textContent.trim().slice(0, 20)}」 右端 ${Math.round(tr.right - R.right)}px`);
      });
    });
    // (5) 改行の位置
    s.querySelectorAll("p, li, td, th, h1, h2, h3, .cap").forEach((el) => {
      if (el.closest("svg")) return;
      const chars = []; let sp = false;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t; (t = w.nextNode());) for (let k = 0; k < t.length; k++) {
        const c = t.data[k]; if (/\s/.test(c)) { sp = true; continue; }
        const rg = document.createRange(); rg.setStart(t, k); rg.setEnd(t, k + 1); const rr = rg.getClientRects()[0]; if (!rr) continue;
        chars.push({ c, top: rr.top, bottom: rr.bottom, sp }); sp = false;
      }
      if (chars.length < 3) return;
      const lines = []; let cur = [chars[0]];
      for (let k = 1; k < chars.length; k++) { if (chars[k].top >= cur[cur.length - 1].bottom - 4) { lines.push(cur); cur = [chars[k]]; } else cur.push(chars[k]); }
      lines.push(cur);
      // <br> で切った行は、その <br> の前後を見ない
      const brs = el.querySelectorAll("br").length;
      for (let k = 1; k < lines.length; k++) {
        const a = lines[k - 1][lines[k - 1].length - 1].c, z = lines[k][0].c;
        const tail = lines[k - 1].slice(-3).map((x) => x.c).join(""), head = lines[k].slice(0, 3).map((x) => x.c).join("");
        if (lines[k][0].sp) continue; // 空白のところで切れたのはよい
        if (/[0-9A-Za-z.,]/.test(a) && /[0-9A-Za-z]/.test(z)) warn.push(`英数字の途中で改行 「${tail}／${head}」`);
        else if (/[0-9]/.test(a) && /[぀-ヿ一-鿿km%]/.test(z)) warn.push(`数字と単位の間で改行 「${tail}／${head}」`);
      }
      const last = lines[lines.length - 1];
      if (lines.length > 1 && last.length <= 2 && lines.length > brs + 1) warn.push(`最後の行が ${last.length} 字 「${lines[lines.length - 2].slice(-4).map((x) => x.c).join("")}／${last.map((x) => x.c).join("")}」`);
    });
    return { n: i + 1, bad: [...new Set(bad)], warn: [...new Set(warn)] };
  });
});
let nb = 0;
for (const x of res) {
  nb += x.bad.length;
  console.log(`${x.n}: ${x.bad.length ? "NG " + x.bad.slice(0, 6).join(" / ") : "ok"}${x.warn.length ? "\n   注意 " + x.warn.slice(0, 8).join("\n   注意 ") : ""}`);
}
await b.close();
console.log(nb ? `はみ出し ${nb} 件` : "はみ出しなし", OUT);
