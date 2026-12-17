import { describe, expect, it } from "vitest";
import type { FsEntry } from "../src/domain/types";
import { buildTerminalSummary, formatTerminalSummaryText, parseCliArgs } from "./cli";

describe("parseCliArgs", () => {
  it("parses help, version, port, host, top, json, and positional path", () => {
    const opts = parseCliArgs(["D:/work", "-p", "9090", "--host=0.0.0.0", "--top=5", "--json", "--no-save"], {});
    expect(opts.rootPath).toBe("D:/work");
    expect(opts.port).toBe(9090);
    expect(opts.host).toBe("0.0.0.0");
    expect(opts.top).toBe(5);
    expect(opts.json).toBe(true);
    expect(opts.noSave).toBe(true);
  });

  it("handles --help, --version, and --summary defaults", () => {
    expect(parseCliArgs(["-h"], {}).help).toBe(true);
    expect(parseCliArgs(["--version"], {}).version).toBe(true);
    expect(parseCliArgs(["--summary"], {}).top).toBe(15);
  });
});

describe("buildTerminalSummary", () => {
  it("aggregates directory sizes, top children, and tag breakdown", () => {
    const entries: FsEntry[] = [
      { path: "/root", parent: "", name: "root", isDir: true, size: 0, ext: "", mtime: 0, depth: 0 },
      { path: "/root/src", parent: "/root", name: "src", isDir: true, size: 0, ext: "", mtime: 0, depth: 1 },
      { path: "/root/src/app.ts", parent: "/root/src", name: "app.ts", isDir: false, size: 2048, ext: "ts", mtime: 0, depth: 2 },
      { path: "/root/video.mp4", parent: "/root", name: "video.mp4", isDir: false, size: 8192, ext: "mp4", mtime: 0, depth: 1 },
    ];

    const summary = buildTerminalSummary(entries, 1, 12, 10);
    expect(summary.totalBytes).toBe(10240);
    expect(summary.files).toBe(2);
    expect(summary.dirs).toBe(2);
    expect(summary.topChildren[0]?.name).toBe("video.mp4");
    expect(summary.topChildren[1]?.name).toBe("src");
    expect(summary.topChildren[1]?.size).toBe(2048);

    const text = formatTerminalSummaryText(summary);
    expect(text).toContain("Root:  /root");
    expect(text).toContain("video.mp4");
    expect(text).toContain("Tags:");
  });
});
