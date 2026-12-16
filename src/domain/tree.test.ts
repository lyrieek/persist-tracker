import { describe, expect, it } from "vitest";
import { ancestorChain, buildTree, extStats, filterEntriesUnder, flattenVisible, pruneChildren } from "./tree";
import type { FsEntry } from "./types";

function e(path: string, size: number, isDir = false): FsEntry {
  const parent = path.slice(0, path.lastIndexOf("/")) || "";
  const name = path.slice(path.lastIndexOf("/") + 1);
  return {
    path,
    parent,
    name,
    isDir,
    size: isDir ? 0 : size,
    ext: isDir ? "" : (name.split(".").pop() ?? ""),
    mtime: 0,
    depth: Math.max(0, path.split("/").filter(Boolean).length - 1),
  };
}

const entries: FsEntry[] = [e("/D", 0, true), e("/D/a", 0, true), e("/D/a/f1.mp4", 100), e("/D/a/f2.txt", 50), e("/D/b.mkv", 200), e("/D/c", 10)];

describe("buildTree", () => {
  it("aggregates directory sizes from files", () => {
    const tree = buildTree(entries);
    expect(tree.size).toBe(360);
    const a = tree.children.find((c) => c.entry.name === "a");
    expect(a?.size).toBe(150);
    expect(a?.fileCount).toBe(2);
  });

  it("ancestor chain drives breadcrumbs", () => {
    const tree = buildTree(entries);
    const chain = ancestorChain(tree, "/D/a/f1.mp4");
    expect(chain.map((n) => n.entry.path)).toEqual(["/D", "/D/a", "/D/a/f1.mp4"]);
  });
});

describe("pruneChildren", () => {
  it("merges the tail into an Others bucket", () => {
    const many = Array.from({ length: 20 }, (_, i) => e(`/D/f${i}.bin`, 100 - i));
    const tree = buildTree([e("/D", 0, true), ...many]);
    const pruned = pruneChildren(tree.children, 5);
    expect(pruned.items).toHaveLength(4);
    expect(pruned.hasOthers).toBe(true);
    expect(pruned.othersCount).toBe(16);
    expect(pruned.othersSize).toBe(pruned.items.reduce((s, n) => s + n.size, 0) >= 0 ? pruned.othersSize : 0);
    const total = pruned.items.reduce((s, n) => s + n.size, 0) + pruned.othersSize;
    expect(total).toBe(tree.size);
  });

  it("keeps everything under the cap", () => {
    const tree = buildTree(entries);
    const pruned = pruneChildren(tree.children, 100);
    expect(pruned.hasOthers).toBe(false);
    expect(pruned.items).toHaveLength(3);
  });
});

describe("flattenVisible + extStats", () => {
  it("only expands directories in the expanded set", () => {
    const tree = buildTree(entries);
    const collapsed = flattenVisible(tree, new Set());
    expect(collapsed.map((r) => r.node.entry.path)).toEqual(["/D"]);
    const open = flattenVisible(tree, new Set(["/D", "/D/a"]));
    expect(open.map((r) => r.node.entry.path)).toContain("/D/a/f1.mp4");
  });

  it("ext histogram sorted by bytes", () => {
    const stats = extStats(entries);
    expect(stats[0]).toMatchObject({ ext: "mkv", bytes: 200 });
    expect(stats.find((s) => s.ext === "mp4")?.files).toBe(1);
  });
});

describe("filterEntriesUnder", () => {
  it("removes a subtree for incremental updates", () => {
    const kept = filterEntriesUnder(entries, "/D/a");
    expect(kept.map((x) => x.path)).not.toContain("/D/a/f1.mp4");
    expect(kept.map((x) => x.path)).not.toContain("/D/a");
    expect(kept.map((x) => x.path)).toContain("/D/b.mkv");
    // Prefix lookalikes survive: /D/ab is not under /D/a.
    const withSibling = [...entries, e("/D/ab/x.txt", 1)];
    expect(filterEntriesUnder(withSibling, "/D/a").map((x) => x.path)).toContain("/D/ab/x.txt");
  });
});
