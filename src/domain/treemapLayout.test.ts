import { describe, expect, it } from "vitest";
import { squarifyLayout } from "./treemapLayout";

describe("squarifyLayout", () => {
  it("packs the full area without overlap", () => {
    const values = [600, 300, 200, 100, 50, 25, 10];
    const rects = squarifyLayout(values, 800, 600, 0);
    expect(rects).toHaveLength(values.length);
    const area = rects.reduce((s, r) => s + r.w * r.h, 0);
    expect(area).toBeCloseTo(800 * 600, 0);
    // No centre of one rect inside another.
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
    }
  });

  it("keeps the largest item the largest rect", () => {
    const rects = squarifyLayout([900, 50, 50], 400, 400, 0);
    const areas = rects.map((r) => r.w * r.h);
    expect(areas[0]).toBeGreaterThan(areas[1]!);
    expect(areas[0]).toBeGreaterThan(areas[2]!);
  });

  it("handles empty and zero inputs", () => {
    expect(squarifyLayout([], 100, 100)).toEqual([]);
    const zero = squarifyLayout([0, 0], 100, 100);
    expect(zero).toHaveLength(2);
    expect(zero[0]!.w).toBe(0);
  });
});
