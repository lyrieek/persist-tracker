import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseSnapshotFile } from "../data/snapshot";
import { buildArchiveSnapshot, createBufferReader } from "./archive";
import { readTarEntries } from "./archiveTar";
import { readZipEntries } from "./archiveZip";
import { buildTree } from "./tree";

function writeOctal(buf: Uint8Array, offset: number, len: number, value: number): void {
  const str = `${value.toString(8).padStart(len - 1, "0")}\0`;
  for (let i = 0; i < str.length && i < len; i++) {
    buf[offset + i] = str.codePointAt(i) ?? 0;
  }
}

function writeAscii(buf: Uint8Array, offset: number, len: number, text: string): void {
  const bytes = new TextEncoder().encode(text);
  buf.set(bytes.subarray(0, len), offset);
}

function makeTarBlock(opts: { name: string; size?: number; mtimeSec?: number; typeFlag?: string; payload?: Uint8Array }): Uint8Array {
  const header = new Uint8Array(512);
  writeAscii(header, 0, 100, opts.name);
  writeOctal(header, 100, 8, opts.typeFlag === "5" ? 0o755 : 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  const size = opts.payload ? opts.payload.byteLength : (opts.size ?? 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, opts.mtimeSec ?? 1_700_000_000);
  header.fill(0x20, 148, 156);
  header[156] = (opts.typeFlag ?? "0").codePointAt(0) ?? 0x30;
  writeAscii(header, 257, 6, "ustar\0");
  writeAscii(header, 263, 2, "00");

  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i]!;
  writeOctal(header, 148, 7, sum);
  header[155] = 0x20;

  if (!opts.payload || opts.payload.byteLength === 0) return header;
  const padded = Math.ceil(opts.payload.byteLength / 512) * 512;
  const out = new Uint8Array(512 + padded);
  out.set(header, 0);
  out.set(opts.payload, 512);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

describe("buildArchiveSnapshot", () => {
  it("synthesises missing parent directories and computes depths", () => {
    const snap = buildArchiveSnapshot("bundle.zip", [
      { path: "./src/nested/app.ts", isDir: false, size: 1200, mtime: 1000 },
      { path: "README.md", isDir: false, size: 300, mtime: 2000 },
    ]);

    expect(snap.root).toBe("bundle.zip");
    expect(snap.source).toBe("static");

    const byPath = new Map(snap.entries.map((e) => [e.path, e]));
    expect(byPath.get("bundle.zip")?.isDir).toBe(true);
    expect(byPath.get("bundle.zip")?.depth).toBe(0);
    expect(byPath.get("bundle.zip/src")?.isDir).toBe(true);
    expect(byPath.get("bundle.zip/src")?.depth).toBe(1);
    expect(byPath.get("bundle.zip/src/nested")?.isDir).toBe(true);
    expect(byPath.get("bundle.zip/src/nested")?.depth).toBe(2);
    expect(byPath.get("bundle.zip/src/nested/app.ts")?.size).toBe(1200);
    expect(byPath.get("bundle.zip/src/nested/app.ts")?.depth).toBe(3);

    const tree = buildTree(snap.entries);
    expect(tree.size).toBe(1500);
    expect(tree.fileCount).toBe(2);
  });
});

describe("readZipEntries", () => {
  it("parses ZIP Central Directory metadata without decompressing", async () => {
    const zipBytes = zipSync({
      "src/index.ts": new TextEncoder().encode("console.log('hi');"),
      "assets/logo.png": new Uint8Array(2048),
      "empty-dir/": new Uint8Array(0),
    });

    const entries = await readZipEntries(createBufferReader(zipBytes));
    const byPath = new Map(entries.map((e) => [e.path, e]));
    expect(byPath.get("src/index.ts")?.size).toBe(18);
    expect(byPath.get("src/index.ts")?.isDir).toBe(false);
    expect(byPath.get("assets/logo.png")?.size).toBe(2048);
    expect(byPath.get("empty-dir/")?.isDir).toBe(true);
  });
});

describe("readTarEntries", () => {
  it("parses USTAR entries and PAX long paths", async () => {
    const longPath = `very/deep/${"segment/".repeat(15)}file.bin`;
    const record = `path=${longPath}\n`;
    const totalLen = record.length + String(record.length).length + 1;
    const paxLine = `${totalLen + (String(totalLen).length - String(record.length).length)} ${record}`;

    const tarBytes = concatBytes(
      makeTarBlock({ name: "dir/", typeFlag: "5" }),
      makeTarBlock({ name: "dir/hello.txt", payload: new TextEncoder().encode("hello tar") }),
      makeTarBlock({ name: "PaxHeader/file", typeFlag: "x", payload: new TextEncoder().encode(paxLine) }),
      makeTarBlock({ name: "short.bin", payload: new Uint8Array(1024) }),
      new Uint8Array(1024),
    );

    const entries = await readTarEntries(createBufferReader(tarBytes));
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ path: "dir/", isDir: true, size: 0 });
    expect(entries[1]).toMatchObject({ path: "dir/hello.txt", isDir: false, size: 9 });
    expect(entries[2]).toMatchObject({ path: longPath, isDir: false, size: 1024 });
  });
});

describe("parseSnapshotFile", () => {
  it("loads snapshot.json inside a ZIP as a snapshot, and normal ZIPs as archive trees", async () => {
    const snapshotJson = JSON.stringify({
      format: "persist-tracker@1",
      id: "snap-1",
      label: "my-disk",
      root: "C:/data",
      generatedAt: 1700000000000,
      source: "server",
      entries: [
        { path: "C:/data", parent: "", name: "data", isDir: true, size: 0, ext: "", mtime: 0, depth: 0 },
        { path: "C:/data/a.txt", parent: "C:/data", name: "a.txt", isDir: false, size: 42, ext: "txt", mtime: 0, depth: 1 },
      ],
    });
    const snapZipBytes = zipSync({ "snapshot.json": new TextEncoder().encode(snapshotJson) });
    const snapFile = new File([new Uint8Array(snapZipBytes)], "export.zip", { type: "application/zip" });
    const loadedSnap = await parseSnapshotFile(snapFile);
    expect(loadedSnap.id).toBe("snap-1");
    expect(loadedSnap.root).toBe("C:/data");

    // A normal ZIP containing a non-snapshot package.json should fall back to archive parsing.
    const normalZipBytes = zipSync({
      "package.json": new TextEncoder().encode('{"name":"demo"}'),
      "src/app.ts": new TextEncoder().encode("export const x = 1;"),
    });
    const normalZipFile = new File([new Uint8Array(normalZipBytes)], "demo.zip", { type: "application/zip" });
    const loadedArchive = await parseSnapshotFile(normalZipFile);
    expect(loadedArchive.root).toBe("demo.zip");
    const tree = buildTree(loadedArchive.entries);
    expect(tree.fileCount).toBe(2);
    expect(tree.size).toBe(15 + 19);
  });

  it("loads a dropped .tar file as an archive snapshot", async () => {
    const tarBytes = concatBytes(makeTarBlock({ name: "logs/app.log", payload: new Uint8Array(600) }), new Uint8Array(1024));
    const tarFile = new File([new Uint8Array(tarBytes)], "logs.tar", { type: "application/x-tar" });
    const snap = await parseSnapshotFile(tarFile);
    expect(snap.root).toBe("logs.tar");
    const tree = buildTree(snap.entries);
    expect(tree.fileCount).toBe(1);
    expect(tree.size).toBe(600);
  });
});
