// 数のカードと場面の文の数が、numbers.json と同じであることを確かめる（画面に数を手で書かない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CARD_KEYS, cardsFrom, fmt, verdictOf } from "../src/cards.ts";
import { buildStops } from "../src/stops.ts";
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
  fake.metrics[0].machiVsBuke = "武家地の跡が大きい";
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
