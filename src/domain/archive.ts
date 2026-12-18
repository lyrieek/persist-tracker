import { baseName, extOf, normalizePath, parentOf } from "./format";
import type { FsEntry, Snapshot, SnapshotSource } from "./types";

/** Random-access byte source shared by browser (Blob.slice) and Node (fs.read). */
export interface ByteReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** In-memory ByteReader for tests or small buffers. */
export function createBufferReader(buf: Uint8Array): ByteReader {
  return {
    size: buf.byteLength,
    read(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, Math.min(offset, buf.byteLength));
      const end = Math.max(start, Math.min(start + length, buf.byteLength));
      return Promise.resolve(buf.subarray(start, end));
    },
  };
}

/** Browser Blob/File ByteReader — reads only requested byte ranges without loading the whole file. */
export function createBlobReader(blob: Blob): ByteReader {
  return {
    size: blob.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, Math.min(offset, blob.size));
      const end = Math.max(start, Math.min(start + length, blob.size));
      if (start >= end) return new Uint8Array(0);
      const ab = await blob.slice(start, end).arrayBuffer();
      return new Uint8Array(ab);
    },
  };
}

export interface ArchiveEntryInput {
  /** Raw path inside the archive. */
  path: string;
  isDir: boolean;
  /** Uncompressed size in bytes (0 for directories). */
  size: number;
  /** Last-modified time in epoch ms (0 if unknown). */
  mtime: number;
}

export interface BuildArchiveSnapshotOptions {
  root?: string;
  label?: string;
  source?: SnapshotSource;
  id?: string;
  generatedAt?: number;
}

function splitCleanSegments(rawPath: string): string[] {
  const posix = rawPath.replaceAll("\\", "/");
  const out: string[] = [];
  for (const part of posix.split("/")) {
    if (!part || part === "." || part === "..") continue;
    out.push(part);
  }
  return out;
}

function joinArchivePath(root: string, segments: string[]): string {
  if (segments.length === 0) return root;
  const rel = segments.join("/");
  return root === "/" ? `/${rel}` : `${root}/${rel}`;
}

/**
 * Normalise raw archive entries into a complete `Snapshot`:
 * - Synthesises missing intermediate directory `FsEntry` nodes
 * - Deduplicates repeated paths (later entry wins)
 * - Computes `parent`, `depth`, `ext`, and root `FsEntry`
 */
export function buildArchiveSnapshot(
  archiveName: string,
  rawEntries: Iterable<ArchiveEntryInput>,
  options: BuildArchiveSnapshotOptions = {},
): Snapshot {
  const root = normalizePath(options.root ?? archiveName);
  const label = options.label ?? (baseName(root) || root);
  const now = options.generatedAt ?? Date.now();

  const byPath = new Map<string, FsEntry>([
    [
      root,
      {
        path: root,
        parent: "",
        name: baseName(root) || root,
        isDir: true,
        size: 0,
        ext: "",
        mtime: 0,
        depth: 0,
      },
    ],
  ]);

  const ensureDir = (segments: string[], mtime: number) => {
    let currentPath = root;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const nextPath = currentPath === "/" ? `/${seg}` : `${currentPath}/${seg}`;
      const existing = byPath.get(nextPath);
      if (!existing) {
        byPath.set(nextPath, {
          path: nextPath,
          parent: currentPath,
          name: seg,
          isDir: true,
          size: 0,
          ext: "",
          mtime,
          depth: i + 1,
        });
      } else if (mtime > existing.mtime) {
        existing.mtime = mtime;
      }
      currentPath = nextPath;
    }
  };

  for (const raw of rawEntries) {
    const segs = splitCleanSegments(raw.path);
    if (segs.length === 0) continue;

    const mtime = Number.isFinite(raw.mtime) && raw.mtime > 0 ? raw.mtime : 0;
    if (raw.isDir) {
      ensureDir(segs, mtime);
      continue;
    }

    if (segs.length > 1) {
      ensureDir(segs.slice(0, -1), 0);
    }

    const name = segs.at(-1)!;
    const fullPath = joinArchivePath(root, segs);
    const parent = segs.length === 1 ? root : parentOf(fullPath);
    byPath.set(fullPath, {
      path: fullPath,
      parent,
      name,
      isDir: false,
      size: Math.max(0, Number(raw.size) || 0),
      ext: extOf(name),
      mtime,
      depth: segs.length,
    });
  }

  return {
    format: "persist-tracker@1",
    id: options.id ?? `archive-${now.toString(36)}`,
    label,
    root,
    generatedAt: now,
    source: options.source ?? "static",
    entries: [...byPath.values()],
  };
}
