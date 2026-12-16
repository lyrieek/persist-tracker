import { describe, expect, it } from "vitest";
import { isPathInside } from "./format";

describe("isPathInside (fs whitelist)", () => {
  it("accepts the root itself and descendants", () => {
    expect(isPathInside("D:/project", "D:/project")).toBe(true);
    expect(isPathInside("D:/project/src/a.ts", "D:/project")).toBe(true);
  });

  it("is case-insensitive and separator-normalised", () => {
    expect(isPathInside(String.raw`d:\PROJECT\src`, "D:/project/")).toBe(true);
  });

  it("rejects siblings that share a prefix", () => {
    expect(isPathInside("D:/project-other/file.txt", "D:/project")).toBe(false);
    expect(isPathInside("D:/project2", "D:/project")).toBe(false);
  });

  it("rejects parents and unrelated roots", () => {
    expect(isPathInside("D:/", "D:/project")).toBe(false);
    expect(isPathInside("C:/Users/x", "D:/project")).toBe(false);
  });
});
