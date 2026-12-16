import { describe, expect, it } from "vitest";
import { computeSnapshotDiff, DEFAULT_MERGE_BYTES_THRESHOLD, DEFAULT_MERGE_RATIO_THRESHOLD, formatSnapshotDiffText } from "./diff";
import type { Snapshot } from "./types";

const GB = 1024 ** 3;

function makeSnap(id: string, files: { path: string; parent: string; size: number }[], root = "J:/"): Snapshot {
  return {
    format: "persist-tracker@1",
    id,
    label: root,
    root,
    generatedAt: Date.now(),
    source: "server",
    entries: [
      { path: root, parent: "", name: root, isDir: true, size: 0, ext: "", mtime: 0, depth: 0 },
      ...files.map((f) => ({
        path: f.path,
        parent: f.parent,
        name: f.path.slice(f.path.lastIndexOf("/") + 1),
        isDir: false,
        size: f.size,
        ext: "",
        mtime: 0,
        depth: 2,
      })),
    ],
  };
}

describe("computeSnapshotDiff", () => {
  it("detects growing dirs, shrinking dirs, and added/removed files", () => {
    const prev = makeSnap("s1", [
      { path: "J:/cache/a.bin", parent: "J:/cache", size: 100 },
      { path: "J:/old/b.bin", parent: "J:/old", size: 500 },
    ]);
    const curr = makeSnap("s2", [
      { path: "J:/cache/a.bin", parent: "J:/cache", size: 100 },
      { path: "J:/cache/c.bin", parent: "J:/cache", size: 900 },
      { path: "J:/old/b.bin", parent: "J:/old", size: 200 },
    ]);

    const diff = computeSnapshotDiff(prev, curr);
    expect(diff.deltaBytes).toBe(600);
    expect(diff.deltaFiles).toBe(1);
    expect(diff.addedFilesCount).toBe(1);
    expect(diff.addedBytes).toBe(900);
    expect(diff.removedFilesCount).toBe(0);
    expect(diff.growingDirs[0]).toMatchObject({ path: "J:/cache", deltaBytes: 900 });
    expect(diff.shrinkingDirs[0]).toMatchObject({ path: "J:/old", deltaBytes: -300 });
    expect(diff.largestAddedFiles[0]).toMatchObject({ path: "J:/cache/c.bin", size: 900 });
  });

  it("drops ancestor dirs within 0.05 GB or 5% of a child and respects filter toggles", () => {
    const prev = makeSnap(
      "s1",
      [
        {
          path: "C:/Program Files (x86)/Microsoft/app.bin",
          parent: "C:/Program Files (x86)/Microsoft",
          size: Math.round(GB),
        },
        {
          path: "C:/Program Files (x86)/Other/other.bin",
          parent: "C:/Program Files (x86)/Other",
          size: Math.round(0.5 * GB),
        },
        {
          path: "C:/BigDir/Main/main.bin",
          parent: "C:/BigDir/Main",
          size: 0,
        },
        {
          path: "C:/BigDir/Side/side.bin",
          parent: "C:/BigDir/Side",
          size: 0,
        },
      ],
      "C:/",
    );

    const curr = makeSnap(
      "s2",
      [
        {
          path: "C:/Program Files (x86)/Microsoft/app.bin",
          parent: "C:/Program Files (x86)/Microsoft",
          size: Math.round(2.23 * GB),
        },
        {
          path: "C:/Program Files (x86)/Other/other.bin",
          parent: "C:/Program Files (x86)/Other",
          size: Math.round(0.54 * GB),
        },
        {
          path: "C:/BigDir/Main/main.bin",
          parent: "C:/BigDir/Main",
          size: Math.round(9.6 * GB),
        },
        {
          path: "C:/BigDir/Side/side.bin",
          parent: "C:/BigDir/Side",
          size: Math.round(0.4 * GB),
        },
      ],
      "C:/",
    );

    expect(DEFAULT_MERGE_BYTES_THRESHOLD).toBeCloseTo(0.05 * GB, 0);
    expect(DEFAULT_MERGE_RATIO_THRESHOLD).toBe(0.05);

    const diffBoth = computeSnapshotDiff(prev, curr);
    const pathsBoth = diffBoth.growingDirs.map((d) => d.path);
    // Program Files (x86) (+1.27 GB) vs Microsoft (+1.23 GB): diff = 0.04 GB <= 0.05 GB -> dropped
    expect(pathsBoth).not.toContain("C:/Program Files (x86)");
    expect(pathsBoth).toContain("C:/Program Files (x86)/Microsoft");
    // BigDir (+10.0 GB) vs Main (+9.6 GB): diff = 0.4 GB (> 0.05 GB), 4% <= 5% -> dropped
    expect(pathsBoth).not.toContain("C:/BigDir");
    expect(pathsBoth).toContain("C:/BigDir/Main");

    // Only bytes rule enabled: BigDir (0.4 GB diff > 0.05 GB) is kept, Program Files (0.04 GB) dropped
    const diffBytesOnly = computeSnapshotDiff(prev, curr, {
      dedupe: { mergeWithinBytes: true, mergeWithinRatio: false },
    });
    expect(diffBytesOnly.growingDirs.map((d) => d.path)).toContain("C:/BigDir");
    expect(diffBytesOnly.growingDirs.map((d) => d.path)).not.toContain("C:/Program Files (x86)");

    // Both rules disabled: all ancestors are kept
    const diffNone = computeSnapshotDiff(prev, curr, {
      dedupe: { mergeWithinBytes: false, mergeWithinRatio: false },
    });
    expect(diffNone.growingDirs.map((d) => d.path)).toContain("C:/Program Files (x86)");
    expect(diffNone.growingDirs.map((d) => d.path)).toContain("C:/BigDir");
  });

  it("keeps deleted parent dir instead of its deleted children in shrinkingDirs", () => {
    const prev = makeSnap(
      "s1",
      [
        {
          path: "C:/OldProject/node_modules/pkg.bin",
          parent: "C:/OldProject/node_modules",
          size: Math.round(2.0 * GB),
        },
        {
          path: "C:/OldProject/src/code.bin",
          parent: "C:/OldProject/src",
          size: Math.round(0.2 * GB),
        },
        {
          path: "C:/Windows/Temp/cache.bin",
          parent: "C:/Windows/Temp",
          size: Math.round(1.5 * GB),
        },
        {
          path: "C:/Windows/System32/keep.bin",
          parent: "C:/Windows/System32",
          size: Math.round(5.0 * GB),
        },
      ],
      "C:/",
    );

    const curr = makeSnap(
      "s2",
      [
        // C:/OldProject is completely gone in curr
        // C:/Windows still exists, only C:/Windows/Temp was emptied/deleted
        {
          path: "C:/Windows/System32/keep.bin",
          parent: "C:/Windows/System32",
          size: Math.round(5.0 * GB),
        },
      ],
      "C:/",
    );

    const diff = computeSnapshotDiff(prev, curr);
    const shrinkingPaths = diff.shrinkingDirs.map((d) => d.path);
    // C:/OldProject was deleted itself -> show parent, drop children
    expect(shrinkingPaths).toContain("C:/OldProject");
    expect(shrinkingPaths).not.toContain("C:/OldProject/node_modules");
    expect(shrinkingPaths).not.toContain("C:/OldProject/src");
    // C:/Windows still exists -> drop parent (diff 0 <= 0.05 GB), show C:/Windows/Temp
    expect(shrinkingPaths).not.toContain("C:/Windows");
    expect(shrinkingPaths).toContain("C:/Windows/Temp");
  });

  it("keeps ancestor dir when its delta exceeds child by more than 0.05 GB and 5%", () => {
    const prev = makeSnap("s1", [], "C:/");
    const curr = makeSnap(
      "s2",
      [
        { path: "C:/Data/A/a.bin", parent: "C:/Data/A", size: Math.round(0.6 * GB) },
        { path: "C:/Data/B/b.bin", parent: "C:/Data/B", size: Math.round(0.5 * GB) },
      ],
      "C:/",
    );

    const diff = computeSnapshotDiff(prev, curr);
    expect(diff.growingDirs.map((d) => d.path)).toEqual(["C:/Data", "C:/Data/A", "C:/Data/B"]);
  });

  it("returns up to 15 growing dirs and 10 shrinking dirs by default", () => {
    const prevFiles = Array.from({ length: 14 }, (_, i) => ({
      path: `C:/Old${i}/Sub/file.bin`,
      parent: `C:/Old${i}/Sub`,
      size: (i + 1) * 1000,
    }));
    const currFiles = Array.from({ length: 18 }, (_, i) => ({
      path: `C:/Group/Sub${i}/Deep/file.bin`,
      parent: `C:/Group/Sub${i}/Deep`,
      size: (i + 1) * 1000,
    }));
    const prev = makeSnap("s1", prevFiles, "C:/");
    const curr = makeSnap("s2", currFiles, "C:/");

    const diff = computeSnapshotDiff(prev, curr);
    expect(diff.growingDirs).toHaveLength(15);
    expect(diff.growingDirs.every((d) => d.path.endsWith("/Deep"))).toBe(true);
    expect(diff.shrinkingDirs).toHaveLength(10);
  });

  it("formats diff report text with title and all sections", () => {
    const prev = makeSnap("s1", [{ path: "C:/old/a.bin", parent: "C:/old", size: 1024 }], "C:/");
    const curr = makeSnap("s2", [{ path: "C:/new/b.bin", parent: "C:/new", size: 2048 }], "C:/");
    const diff = computeSnapshotDiff(prev, curr, 10);

    const text = formatSnapshotDiffText("C:/", "t1 → t2", diff, {
      sizeDelta: "总容量变化",
      added: "新增文件",
      removed: "已删除文件",
      growingDirs: "增长最多的目录",
      shrinkingDirs: "缩减最多的目录",
      largestAdded: "最大的新增文件",
      empty: "无变化",
      noChange: "无变化",
    });

    expect(text).toContain("C:/ (t1 → t2)");
    expect(text).toContain("增长最多的目录:");
    expect(text).toContain("- C:/new  +2.0 KB");
    expect(text).toContain("缩减最多的目录:");
    expect(text).toContain("- C:/old  -1.0 KB");
    expect(text).toContain("最大的新增文件:");
    expect(text).toContain("- C:/new/b.bin  +2.0 KB");
  });
});
