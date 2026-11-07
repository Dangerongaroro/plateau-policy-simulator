import { describe, expect, it } from "vitest";
import { Rng, losMode, meanCi95, walkwayLos } from "../src/index.ts";

describe("統計と乱数", () => {
  it("95% 区間は t 分布（n=10 なら t=2.262）", () => {
    const { mean, ci95 } = meanCi95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(mean).toBe(5.5);
    expect(ci95).toBeCloseTo((2.262 * Math.sqrt(9.1666667)) / Math.sqrt(10), 4);
  });
  it("歩道 LOS は HCM の閾値どおりで、指標は最頻値", () => {
    expect(walkwayLos(10, 5)).toBe(1);
    expect(walkwayLos(3, 5)).toBe(3);
    expect(walkwayLos(10, 40)).toBe(4);
    expect(walkwayLos(0.5, 5)).toBe(6);
    expect(losMode([5, 9, 0, 0, 0, 0])).toBe(2);
    expect(losMode([0, 0, 0, 0, 0, 0])).toBe(1);
  });
  it("Rng はシードで決まる", () => {
    const a = new Rng(42);
    const b = new Rng(42);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });
});
