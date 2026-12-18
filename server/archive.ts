import { open, stat } from "node:fs/promises";
import { buildArchiveSnapshot, type ByteReader } from "../src/domain/archive";
import { isTarHeader, readTarEntries } from "../src/domain/archiveTar";
import { readZipEntries } from "../src/domain/archiveZip";
import { normalizePath } from "../src/domain/format";
import { scanDirectory, type ScanDirectoryOptions, type ScanProgressEvent, type ScanResult } from "./scan";

/** Random-access `ByteReader` backed by a Node `FileHandle`. */
export async function createNodeFileReader(filePath: string): Promise<{
  reader: ByteReader;
  close: () => Promise<void>;
}> {
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const size = info.size;
    const reader: ByteReader = {
      size,
      async read(offset: number, length: number): Promise<Uint8Array> {
        const start = Math.max(0, Math.min(offset, size));
        const toRead = Math.max(0, Math.min(length, size - start));
        if (toRead === 0) return new Uint8Array(0);
        const buf = new Uint8Array(toRead);
        let totalRead = 0;
        while (totalRead < toRead) {
          const { bytesRead } = await handle.read(buf, totalRead, toRead - totalRead, start + totalRead);
          if (bytesRead === 0) break;
          totalRead += bytesRead;
        }
        return totalRead === toRead ? buf : buf.subarray(0, totalRead);
      },
    };
    return { reader, close: () => handle.close() };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}

/**
 * Scan a `.zip` or `.tar` archive file on disk into `ScanResult` (`FsEntry[]`).
 * Reads only archive metadata (ZIP Central Directory / TAR 512B headers).
 */
export async function scanArchiveFile(filePath: string, onProgress?: (p: ScanProgressEvent) => void): Promise<ScanResult> {
  const { reader, close } = await createNodeFileReader(filePath);
  try {
    const head = await reader.read(0, 512);
    const lower = filePath.toLowerCase();
    const isZip = lower.endsWith(".zip") || (head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b);
    const isTar = !isZip && (lower.endsWith(".tar") || isTarHeader(head));

    if (!isZip && !isTar) {
      throw new Error(`Unsupported archive format: ${filePath} (supported: .zip, .tar)`);
    }

    const rawEntries = isZip ? await readZipEntries(reader) : await readTarEntries(reader);
    const snap = buildArchiveSnapshot(filePath, rawEntries, {
      root: normalizePath(filePath),
      source: "server",
    });

    let files = 0;
    let dirs = 0;
    let bytes = 0;
    for (const e of snap.entries) {
      if (e.isDir) dirs += 1;
      else {
        files += 1;
        bytes += e.size;
      }
    }

    onProgress?.({
      currentPath: snap.root,
      found: snap.entries.length,
      bytes,
      dirs,
      files,
      skipped: 0,
    });

    return { entries: snap.entries, skipped: 0 };
  } finally {
    await close();
  }
}

/**
 * Scan either a directory (`scanDirectory`) or a supported archive file (`scanArchiveFile`).
 */
export async function scanTarget(
  rootInput: string,
  onProgress: (p: ScanProgressEvent) => void,
  signal: AbortSignal,
  options: ReadonlySet<string> | ScanDirectoryOptions = new Set(),
): Promise<ScanResult> {
  const info = await stat(rootInput);
  if (info.isFile()) {
    return scanArchiveFile(rootInput, onProgress);
  }
  return scanDirectory(rootInput, onProgress, signal, options);
}
