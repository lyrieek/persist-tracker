import { describe, expect, it } from "vitest";
import { BUILTIN_TAGS, appendTagHistory, computeTagStats, diffTagStats, makeTagContext, tagsOf } from "./tags";
import type { FsEntry, TagStats } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function entry(partial: Partial<FsEntry>): FsEntry {
  const path = partial.path ?? "/root/file.bin";
  return {
    path,
    parent: partial.parent ?? path.slice(0, path.lastIndexOf("/")),
    name: partial.name ?? path.slice(path.lastIndexOf("/") + 1),
    isDir: partial.isDir ?? false,
    size: partial.size ?? 0,
    ext: partial.ext ?? "",
    mtime: partial.mtime ?? NOW,
    depth: partial.depth ?? 1,
  };
}

describe("auto tags", () => {
  const ctx = makeTagContext(BUILTIN_TAGS, {}, [], NOW);

  it("tags files inside node_modules via path segment", () => {
    const e = entry({ path: "/root/proj/node_modules/react/index.js", ext: "js", size: 10 });
    expect(tagsOf(e, ctx)).toContain("deps");
    expect(tagsOf(e, ctx)).toContain("code");
  });

  it("tags dist as build-output and large files", () => {
    const e = entry({ path: "/root/proj/dist/bundle.js", ext: "js", size: 150 * 1024 * 1024 });
    const tags = tagsOf(e, ctx);
    expect(tags).toContain("build-output");
    expect(tags).toContain("large");
  });

  it("tags stale files by age", () => {
    const e = entry({ path: "/root/old.pdf", ext: "pdf", size: 10, mtime: NOW - 400 * DAY });
    expect(tagsOf(e, ctx)).toContain("stale");
    expect(tagsOf(e, ctx)).toContain("document");
  });

  it("manual dir tags inherit to subtree", () => {
    const mctx = makeTagContext(BUILTIN_TAGS, { "/root/keep": ["archive"] }, [], NOW);
    const e = entry({ path: "/root/keep/deep/file.txt", ext: "txt", size: 1 });
    expect(tagsOf(e, mctx)).toContain("archive");
  });

  it("ignored tags are excluded everywhere", () => {
    const ictx = makeTagContext(BUILTIN_TAGS, {}, ["video", "stale"], NOW);
    const e = entry({ path: "/root/movie.mkv", ext: "mkv", size: 10, mtime: NOW - 500 * DAY });
    const tags = tagsOf(e, ictx);
    expect(tags).not.toContain("video");
    expect(tags).not.toContain("stale");
  });

  it("stats aggregate bytes per tag over files only", () => {
    const entries = [
      entry({ path: "/r", isDir: true }),
      entry({ path: "/r/a.mp4", ext: "mp4", size: 100 }),
      entry({ path: "/r/b.mp4", ext: "mp4", size: 50 }),
      entry({ path: "/r/c.txt", ext: "txt", size: 5 }),
    ];
    const stats = computeTagStats(entries, ctx);
    expect(stats.get("video")).toMatchObject({ files: 2, bytes: 150 });
    expect(stats.get("document")?.bytes).toBe(5);
  });
});

describe("watch deltas + history", () => {
  it("diffs two snapshots", () => {
    const prev = new Map<string, TagStats>([
      ["video", { tagId: "video", files: 2, bytes: 1000, dirs: 0 }],
      ["cache", { tagId: "cache", files: 1, bytes: 500, dirs: 0 }],
    ]);
    const curr = new Map<string, TagStats>([["video", { tagId: "video", files: 3, bytes: 1500, dirs: 0 }]]);
    const deltas = diffTagStats(prev, curr, ["video", "cache", "audio"]);
    const video = deltas.find((d) => d.tagId === "video");
    expect(video?.deltaBytes).toBe(500);
    expect(video?.deltaPct).toBeCloseTo(0.5);
    const cache = deltas.find((d) => d.tagId === "cache");
    expect(cache?.deltaBytes).toBe(-500);
    const audio = deltas.find((d) => d.tagId === "audio");
    expect(audio?.prevBytes).toBe(0);
    expect(audio?.deltaPct).toBeNull();
  });

  it("appends history points and caps them", () => {
    let history: Record<string, { ts: number; bytes: number; files: number }[]> = {};
    const stats = new Map<string, TagStats>([["video", { tagId: "video", files: 1, bytes: 42, dirs: 0 }]]);
    for (let i = 0; i < 250; i++) {
      history = appendTagHistory(history, stats, ["video"], NOW + i);
    }
    expect(history.video).toHaveLength(200);
    expect(history.video![199]).toMatchObject({ bytes: 42, files: 1 });
  });
});
