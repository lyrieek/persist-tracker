import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { normalizePath } from "../src/domain/format";
import { buildTree } from "../src/domain/tree";
import { scanArchiveFile, scanTarget } from "./archive";
import { parseCliArgs, runTerminalCli } from "./cli";

function makeTarSingleFile(name: string, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(512);
  const enc = new TextEncoder();
  header.set(enc.encode(name), 0);
  header.set(enc.encode("0000644\0"), 100);
  header.set(enc.encode("0000000\0"), 108);
  header.set(enc.encode("0000000\0"), 116);
  header.set(enc.encode(`${payload.byteLength.toString(8).padStart(11, "0")}\0`), 124);
  header.set(enc.encode("14360000000\0"), 136);
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // '0'
  header.set(enc.encode("ustar\0"), 257);
  header.set(enc.encode("00"), 263);

  let sum = 0;
  for (const b of header) sum += b;
  header.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);

  const padded = Math.ceil(payload.byteLength / 512) * 512;
  const out = new Uint8Array(512 + padded + 1024);
  out.set(header, 0);
  out.set(payload, 512);
  return out;
}

describe("server archive scanner", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("scans a .zip file on disk via scanTarget", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pt-arch-zip-"));
    dirs.push(dir);
    const zipPath = join(dir, "sample.zip");
    const zipBytes = zipSync({
      "src/main.ts": new TextEncoder().encode("console.log(123);"),
      "docs/readme.md": new Uint8Array(500),
    });
    writeFileSync(zipPath, zipBytes);

    let progressEvents = 0;
    const result = await scanTarget(
      zipPath,
      () => {
        progressEvents += 1;
      },
      new AbortController().signal,
    );

    expect(progressEvents).toBe(1);
    const tree = buildTree(result.entries);
    expect(tree.entry.path).toBe(normalizePath(zipPath));
    expect(tree.fileCount).toBe(2);
    expect(tree.size).toBe(517);
  });

  it("scans a .tar file on disk via scanArchiveFile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pt-arch-tar-"));
    dirs.push(dir);
    const tarPath = join(dir, "bundle.tar");
    writeFileSync(tarPath, makeTarSingleFile("logs/server.log", new Uint8Array(1234)));

    const result = await scanArchiveFile(tarPath);
    const tree = buildTree(result.entries);
    expect(tree.fileCount).toBe(1);
    expect(tree.size).toBe(1234);
  });

  it("rejects unsupported non-archive files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pt-arch-bad-"));
    dirs.push(dir);
    const txtPath = join(dir, "plain.txt");
    writeFileSync(txtPath, "hello world");

    await expect(scanArchiveFile(txtPath)).rejects.toThrow(/Unsupported archive format/);
  });

  it("runs CLI --json against an archive file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pt-arch-cli-"));
    dirs.push(dir);
    const zipPath = join(dir, "cli-test.zip");
    writeFileSync(zipPath, zipSync({ "a/b.bin": new Uint8Array(256) }));

    const opts = parseCliArgs([zipPath, "--json", "--no-save"]);
    let stdout = "";
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
      return true;
    }) as typeof process.stdout.write;

    try {
      const code = await runTerminalCli(opts, null);
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }

    const parsed = JSON.parse(stdout) as { totalBytes: number; files: number };
    expect(parsed.totalBytes).toBe(256);
    expect(parsed.files).toBe(1);
  });
});
