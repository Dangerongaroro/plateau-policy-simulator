// 数のカードと場面の文の数が、numbers.json と同じであることを確かめる（画面に数を手で書かない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CARD_KEYS, cardsFrom, fmt, verdictOf, verdictText } from "../src/cards.ts";
import { buildStops, circleOverlapShare } from "../src/stops.ts";
import type { Course, Numbers } from "../src/types.ts";

const numbers = JSON.parse(readFileSync(new URL("../public/data/numbers.json", import.meta.url), "utf-8")) as Numbers;
const course = JSON.parse(readFileSync(new URL("../src/config/course.json", import.meta.url), "utf-8")) as Course;

test("カードの値は numbers.json の値と同じ", () => {
  const cards = cardsFrom(numbers);
  assert.equal(cards.length, CARD_KEYS.length);
  for (const c of cards) {
    const m = numbers.metrics.find((x) => x.key === c.key)!;
    assert.equal(c.buke, fmt(m.values.buke, m.unit));
    assert.equal(c.machi, fmt(m.values.machi, m.unit));
    assert.equal(c.bukeRange, `${fmt(m.range.buke![0], m.unit)}〜${fmt(m.range.buke![1], m.unit)}`);
    assert.equal(c.verdict, verdictOf(m));
  }
});

test("ずらすと向きが変わる指標は「はっきりしない」になる", () => {
  for (const m of numbers.metrics) {
    if (!m.stable) assert.equal(verdictOf(m), "unclear");
  }
  const fake = structuredClone(numbers);
  fake.metrics[0].stable = true;
  fake.metrics[0].machiVsBuke = -1;
  assert.equal(verdictOf(fake.metrics[0]), "buke");
});

test("場面の文の数は numbers.json から入る", () => {
  const stops = buildStops(course, numbers);
  const all = stops.flatMap((s) => s.body).join("\n");
  const k = numbers.places.find((p) => p.id === "kikuzaka")!;
  assert.ok(all.includes(fmt(k.narrowRoadShare, "%")));
  assert.ok(all.includes(fmt(numbers.courseTotal.narrowRoadShare, "%")));
  assert.ok(all.includes(fmt(numbers.classify.holdoutAccuracy, "%")));
  // 値を変えると文も変わる
  const fake = structuredClone(numbers);
  fake.places.find((p) => p.id === "kikuzaka")!.narrowRoadShare = 99.9;
  assert.ok(buildStops(course, fake).flatMap((s) => s.body).join("\n").includes("99.9%"));
});

test("立ち寄り点はコースの 4 か所をすべて通る", () => {
  const stops = buildStops(course, numbers);
  const names = new Set(stops.map((s) => s.place).filter(Boolean));
  for (const p of course.places) assert.ok(names.has(p.name), p.name);
  assert.ok(stops.length >= 6);
});

test("fmt は小数 1 桁で単位を付ける", () => {
  assert.equal(fmt(12.345, "%"), "12.3%");
  assert.equal(fmt(null, "m"), "—");
});

test("判定の文は指標ごとの言い方を使う（地面の高さは「高い」）", () => {
  const m = numbers.metrics.find((x) => x.key === "meanElevationM")!;
  if (m.stable) assert.ok(verdictText(m).endsWith("高い（ずらしても同じ）"), verdictText(m));
  const c = numbers.metrics.find((x) => x.key === "coverage")!;
  if (c.stable) assert.ok(verdictText(c).includes("大きい"));
});

test("細い道の場面の文は、データの向きと合う", () => {
  const body = buildStops(course, numbers).find((s) => s.id === "kikuzaka")!.body.join("");
  const nr = numbers.metrics.find((x) => x.key === "narrowRoadShare")!;
  if (!nr.stable) assert.ok(body.includes("灰色と白の区画の跡では、幅4m未満の道の割合に違いははっきりしません"));
  if (nr.jishaStable && nr.jishaVsBuke > 0) assert.ok(body.includes("赤（寺社）の区画の跡は、ずらしても白より幅4m未満の道が多く"));
  // 以前の、データの一部と合わない言い方は使わない（監査 1 の中-2）
  assert.ok(!body.includes("江戸の土地の種類だけで説明することはできません"));
  // 向きを入れ替えた偽のデータでは、文も入れ替わる
  const fake = structuredClone(numbers);
  const f = fake.metrics.find((x) => x.key === "narrowRoadShare")!;
  f.jishaStable = false;
  const b2 = buildStops(course, fake).find((s) => s.id === "kikuzaka")!.body.join("");
  assert.ok(b2.includes("赤（寺社）の区画の跡と白の区画の跡でも、違いははっきりしません"));
});

test("区域は色で呼ぶ（町屋・武家地と断定しない）", () => {
  assert.equal(numbers.zones.machi.name, "灰色の区画の跡");
  assert.equal(numbers.zones.buke.name, "白の区画の跡");
  const all = buildStops(course, numbers).flatMap((s) => s.body).join("");
  assert.ok(!all.includes("町屋の跡"));
  assert.ok(!all.includes("武家地の跡"));
});

test("灰色の区画を組屋敷と言い切らない（監査 2 の中-1）", () => {
  const cards = cardsFrom(numbers);
  const all = cards.map((c) => c.note ?? "").join("") + numbers.zones.machi.legend;
  assert.ok(!all.includes("組屋敷"));
  assert.ok(numbers.zones.machi.legend.includes("未確認"));
});

test("坂の場面は、菊坂の谷と範囲が重なることを書く（監査 2 の中-3）", () => {
  const P = Object.fromEntries(course.places.map((p) => [p.id, p]));
  const share = circleOverlapShare(P.kikuzaka.lat, P.kikuzaka.lon, P.tandan.lat, P.tandan.lon, course.radiusM);
  assert.ok(share > 0.45 && share < 0.55, String(share));
  const body = buildStops(course, numbers).find((s) => s.id === "tandan")!.body.join("");
  assert.ok(body.includes("約5割が重なっています"));
  assert.ok(!body.includes("ここでも"));
  // 離れた 2 点は重ならない
  assert.equal(circleOverlapShare(35.70, 139.75, 35.71, 139.76, 150), 0);
});
