import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanDirectory } from "./scan";

describe("scanDirectory (integration)", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "persist-tracker-scan-"));
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "node_modules", "react"), { recursive: true });
    mkdirSync(join(root, ".git", "objects"), { recursive: true });
    writeFileSync(join(root, "src", "index.ts"), "x".repeat(100));
    writeFileSync(join(root, "node_modules", "react", "index.js"), "y".repeat(50));
    writeFileSync(join(root, ".git", "config"), "[core]");
    writeFileSync(join(root, "readme.md"), "# hi");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("scans everything by default", async () => {
    const { entries } = await scanDirectory(root, () => {}, new AbortController().signal);
    const names = entries.map((en) => en.path);
    expect(names.some((p) => p.endsWith("index.ts"))).toBe(true);
    expect(names.some((p) => p.includes("node_modules"))).toBe(true);
    expect(entries.find((en) => en.path.endsWith("index.ts"))?.size).toBe(100);
  });

  it("honours the skip-name list and counts skips", async () => {
    const signal = new AbortController().signal;
    const { entries, skipped } = await scanDirectory(root, () => {}, signal, new Set(["node_modules", ".git"]));
    const names = entries.map((en) => en.path);
    expect(names.some((p) => p.includes("node_modules"))).toBe(false);
    expect(names.some((p) => p.includes(".git"))).toBe(false);
    expect(names.some((p) => p.endsWith("readme.md"))).toBe(true);
    expect(skipped).toBeGreaterThanOrEqual(2);
  });

  it("returns partial entries when aborted", async () => {
    const controller = new AbortController();
    const promise = scanDirectory(root, () => controller.abort(), controller.signal);
    const { entries } = await promise;
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0]?.depth).toBe(0);
  });

  it("honours skipPaths, maxDepth, minFileSize, and skipHidden options", async () => {
    mkdirSync(join(root, "deep", "nested"), { recursive: true });
    writeFileSync(join(root, "deep", "nested", "big.bin"), "a".repeat(500));
    writeFileSync(join(root, ".hidden-file"), "secret");

    const signal = new AbortController().signal;
    const { entries } = await scanDirectory(root, () => {}, signal, {
      skipPaths: new Set([join(root, "node_modules")]),
      skipHidden: true,
      minFileSize: 50,
      maxDepth: 2,
      concurrency: 4,
    });
    const paths = entries.map((en) => en.path);
    expect(paths.some((p) => p.includes("node_modules"))).toBe(false);
    expect(paths.some((p) => p.includes(".git"))).toBe(false);
    expect(paths.some((p) => p.endsWith(".hidden-file"))).toBe(false);
    expect(paths.some((p) => p.endsWith("readme.md"))).toBe(false); // < 50 bytes
    expect(paths.some((p) => p.endsWith("index.ts"))).toBe(true); // 100 bytes, depth 2
    expect(paths.some((p) => p.endsWith("big.bin"))).toBe(false); // depth 3 > maxDepth 2
  });
});
