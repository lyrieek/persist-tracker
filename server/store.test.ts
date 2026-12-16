import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Snapshot } from "../src/domain/types";
import { createEntryStore, downsampleRateSamples } from "./store";

describe("DuckDB persistent scan store", () => {
  let dir: string;
  let dbPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "persist-tracker-duckdb-"));
    dbPath = join(dir, "scans.duckdb");
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("persists scans to a duckdb file and reloads them across instances", async () => {
    const snap: Snapshot = {
      format: "persist-tracker@1",
      id: "scan-abc123",
      label: "project",
      root: "G:/project",
      generatedAt: 1700000000000,
      source: "server",
      skipped: 2,
      entries: [
        { path: "G:/project", parent: "", name: "project", isDir: true, size: 0, ext: "", mtime: 1700000010000, depth: 0 },
        { path: "G:/project/src", parent: "G:/project", name: "src", isDir: true, size: 0, ext: "", mtime: 1700000015000, depth: 1 },
        { path: "G:/project/src/a.ts", parent: "G:/project/src", name: "a.ts", isDir: false, size: 512, ext: "ts", mtime: 1700000020000, depth: 2 },
      ],
    };

    const store1 = await createEntryStore(dbPath);
    expect(store1.mode).toBe("duckdb");
    expect(store1.dbPath).toBe(dbPath);
    const rawPoints = Array.from({ length: 350 }, (_, i) => ({
      t: i * 100,
      bps: (i + 1) * 1000,
      fps: i + 10,
    }));
    const downsampled = downsampleRateSamples(rawPoints, 100);
    expect(downsampled.length).toBeLessThanOrEqual(100);
    expect(downsampled.length).toBeGreaterThan(50);

    const saved = await store1.saveScan(snap, {
      durationMs: 35000,
      rateSamples: rawPoints,
    });
    expect(saved.fileCount).toBe(1);
    expect(saved.dirCount).toBe(2);
    expect(saved.maxDepth).toBe(2);
    expect(saved.totalBytes).toBe(512);
    expect(saved.durationMs).toBe(35000);
    expect(saved.rateSamples?.length).toBeLessThanOrEqual(100);
    await store1.close?.();

    const store2 = await createEntryStore(dbPath);
    expect(store2.getDbSizeBytes()).toBeGreaterThan(0);
    const schema = await store2.getSchemaInfo();
    expect(schema.map((t) => t.name)).toEqual(expect.arrayContaining(["scans", "scan_dirs", "scan_files", "ext_dict", "scan_ext_stats", "entries"]));
    const list = await store2.listScans();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe("scan-abc123");
    expect(list[0]?.skipped).toBe(2);
    expect(list[0]?.estimatedPct).toBeCloseTo(100, 1);
    expect(list[0]?.estimatedBytes).toBeGreaterThan(0);
    expect(list[0]?.durationMs).toBe(35000);
    expect(list[0]?.rateSamples?.length).toBe(downsampled.length);

    const loaded = await store2.loadScan("scan-abc123");
    expect(loaded).not.toBeNull();
    expect(loaded?.entries).toHaveLength(3);
    const fileEntry = loaded?.entries.find((e) => e.name === "a.ts");
    expect(fileEntry?.path).toBe("G:/project/src/a.ts");
    expect(fileEntry?.parent).toBe("G:/project/src");
    expect(fileEntry?.size).toBe(512);
    expect(fileEntry?.depth).toBe(2);
    expect(fileEntry?.mtime).toBe(1700000020000);

    // Working temp table `entries` should work without bloating disk file
    expect(await store2.count()).toBe(3);
    const entriesInfo = (await store2.getSchemaInfo()).find((t) => t.name === "entries");
    expect(entriesInfo?.estimatedBytes).toBe(0);

    const deleted = await store2.deleteScan("scan-abc123");
    expect(deleted).toBe(true);
    expect(await store2.listScans()).toHaveLength(0);
    await store2.close?.();
  });

  it("diffs two persisted scans directly in DuckDB", async () => {
    const store = await createEntryStore(dbPath);
    const snap1: Snapshot = {
      format: "persist-tracker@1",
      id: "diff-1",
      label: "project",
      root: "G:/project",
      generatedAt: 1700000000000,
      source: "server",
      entries: [
        { path: "G:/project", parent: "", name: "project", isDir: true, size: 0, ext: "", mtime: 0, depth: 0 },
        { path: "G:/project/old", parent: "G:/project", name: "old", isDir: true, size: 0, ext: "", mtime: 0, depth: 1 },
        { path: "G:/project/old/sub", parent: "G:/project/old", name: "sub", isDir: true, size: 0, ext: "", mtime: 0, depth: 2 },
        { path: "G:/project/old/sub/x.bin", parent: "G:/project/old/sub", name: "x.bin", isDir: false, size: 500, ext: "bin", mtime: 0, depth: 3 },
      ],
    };
    const snap2: Snapshot = {
      format: "persist-tracker@1",
      id: "diff-2",
      label: "project",
      root: "G:/project",
      generatedAt: 1700000100000,
      source: "server",
      entries: [
        { path: "G:/project", parent: "", name: "project", isDir: true, size: 0, ext: "", mtime: 0, depth: 0 },
        { path: "G:/project/new", parent: "G:/project", name: "new", isDir: true, size: 0, ext: "", mtime: 0, depth: 1 },
        { path: "G:/project/new/y.bin", parent: "G:/project/new", name: "y.bin", isDir: false, size: 1200, ext: "bin", mtime: 0, depth: 2 },
      ],
    };

    await store.saveScan(snap1);
    await store.saveScan(snap2);

    const diff = await store.diffScans("diff-1", "diff-2");
    expect(diff).not.toBeNull();
    expect(diff?.deltaBytes).toBe(700);
    expect(diff?.addedFilesCount).toBe(1);
    expect(diff?.addedBytes).toBe(1200);
    expect(diff?.removedFilesCount).toBe(1);
    expect(diff?.removedBytes).toBe(500);
    expect(diff?.growingDirs[0]).toMatchObject({ path: "G:/project/new", deltaBytes: 1200 });
    // G:/project/old was completely deleted in snap2, so preferDeletedParents keeps G:/project/old
    expect(diff?.shrinkingDirs.map((d) => d.path)).toEqual(["G:/project/old"]);
    expect(diff?.largestAddedFiles[0]).toMatchObject({ path: "G:/project/new/y.bin", size: 1200 });

    await store.deleteScan("diff-1");
    await store.deleteScan("diff-2");
    await store.close?.();
  });
});
