import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FsEntry } from "../src/domain/types";
import { extOf, isPathInside, normalizePath } from "../src/domain/format";

export interface ScanProgressEvent {
  currentPath: string;
  found: number;
  bytes: number;
  dirs?: number;
  files?: number;
  skipped?: number;
  windowExt?: string;
}

interface QueueItem {
  dir: string;
  depth: number;
}

const DEFAULT_CONCURRENCY = 16;

export interface ScanResult {
  entries: FsEntry[];
  skipped: number;
}

export interface ScanDirectoryOptions {
  /** Directory base-names to skip entirely (neither entered nor recorded). */
  skipNames?: ReadonlySet<string>;
  /** Normalized directory paths (exact or prefix) to skip entirely. */
  skipPaths?: ReadonlySet<string>;
  /** Maximum directory depth to descend (0 or undefined = unlimited). */
  maxDepth?: number;
  /** Minimum file size in bytes to include in results (0 = all files). */
  minFileSize?: number;
  /** Skip hidden dot-entries (starting with '.') and system hidden dirs. */
  skipHidden?: boolean;
  /** Follow symbolic links with cycle detection (default false). */
  followSymlinks?: boolean;
  /** Worker concurrency (1..32, default 16). */
  concurrency?: number;
}

const SYSTEM_HIDDEN_NAMES = new Set(["$RECYCLE.BIN", "System Volume Information"]);

function normalizeSkipPath(p: string): string {
  return normalizePath(p).replace(/\/+$/, "").toLowerCase();
}

function isExcludedPath(posixPath: string, normalizedSkipPaths: string[]): boolean {
  if (normalizedSkipPaths.length === 0) return false;
  const candidate = posixPath.toLowerCase();
  for (const sp of normalizedSkipPaths) {
    if (candidate === sp || isPathInside(candidate, sp)) return true;
  }
  return false;
}

/**
 * Bounded-concurrency directory walker. Symlinks are skipped by default
 * (or followed with cycle protection when `followSymlinks` is enabled),
 * unreadable entries are skipped (permission safety), hardlinks are counted
 * per-path like WinDirStat does. Directories matching `skipNames` or `skipPaths`
 * are neither entered nor recorded.
 * Progress is reported throttled. On abort, returns the partial result.
 */
export async function scanDirectory(
  rootInput: string,
  onProgress: (p: ScanProgressEvent) => void,
  signal: AbortSignal,
  skipOrOptions: ReadonlySet<string> | ScanDirectoryOptions = new Set(),
): Promise<ScanResult> {
  const opts: ScanDirectoryOptions = "has" in skipOrOptions ? { skipNames: skipOrOptions } : skipOrOptions;
  const skipNames = opts.skipNames ?? new Set<string>();
  const skipNamesLower = process.platform === "win32" ? new Set(Array.from(skipNames, (n) => n.toLowerCase())) : null;
  const normalizedSkipPaths = Array.from(opts.skipPaths ?? [], normalizeSkipPath).filter(Boolean);
  const maxDepth = opts.maxDepth && opts.maxDepth > 0 ? opts.maxDepth : 0;
  const minFileSize = opts.minFileSize && opts.minFileSize > 0 ? opts.minFileSize : 0;
  const skipHidden = Boolean(opts.skipHidden);
  const followSymlinks = Boolean(opts.followSymlinks);
  const concurrency = Math.max(1, Math.min(32, Math.round(opts.concurrency ?? DEFAULT_CONCURRENCY)));

  const root = normalizePath(rootInput);
  const info = await stat(rootInput);
  if (!info.isDirectory()) throw new Error(`not a directory: ${rootInput}`);

  const visitedRealDirs = new Set<string>();
  if (followSymlinks) {
    const rp = await realpath(rootInput).catch(() => rootInput);
    visitedRealDirs.add(normalizePath(rp).toLowerCase());
  }

  const entries: FsEntry[] = [
    {
      path: root,
      parent: "",
      name: root.slice(root.lastIndexOf("/") + 1) || root,
      isDir: true,
      size: 0,
      ext: "",
      mtime: info.mtimeMs,
      depth: 0,
    },
  ];

  let found = 1;
  let dirs = 1;
  let files = 0;
  let bytes = 0;
  let skipped = 0;
  let lastReport = 0;
  const windowExtBytes = new Map<string, number>();
  const recordFile = (ext: string, size: number) => {
    files += 1;
    found += 1;
    bytes += size;
    const key = ext || "(none)";
    windowExtBytes.set(key, (windowExtBytes.get(key) ?? 0) + Math.max(1, size));
  };
  const pickWindowExt = (): string | undefined => {
    let bestExt: string | undefined;
    let bestBytes = -1;
    for (const [k, v] of windowExtBytes) {
      if (v > bestBytes) {
        bestBytes = v;
        bestExt = k;
      }
    }
    windowExtBytes.clear();
    return bestExt;
  };
  const report = (currentPath: string) => {
    const now = Date.now();
    if (now - lastReport < 120 && found > 0) return;
    lastReport = now;
    onProgress({
      currentPath,
      found,
      bytes,
      dirs,
      files,
      skipped,
      windowExt: pickWindowExt(),
    });
  };

  const queue: QueueItem[] = [{ dir: rootInput, depth: 0 }];
  let active = 0;

  const shouldSkipName = (name: string): boolean => {
    if (skipNames.has(name)) return true;
    if (skipNamesLower && skipNamesLower.has(name.toLowerCase())) return true;
    if (skipHidden && (name.startsWith(".") || SYSTEM_HIDDEN_NAMES.has(name))) return true;
    return false;
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      if (signal.aborted) return;
      const item = queue.shift();
      if (!item) {
        if (active === 0) return;
        await new Promise<void>((r) => {
          setTimeout(r, 5);
        });
        continue;
      }
      active += 1;
      try {
        const dirents = await readdir(item.dir, { withFileTypes: true }).catch(() => []);
        for (const d of dirents) {
          if (signal.aborted) break;
          const full = join(item.dir, d.name);
          const posix = normalizePath(full);
          const parent = normalizePath(item.dir);

          if (d.isSymbolicLink()) {
            if (!followSymlinks) {
              skipped += 1;
              continue;
            }
            const st = await stat(full).catch(() => null);
            if (!st) {
              skipped += 1;
              continue;
            }
            if (st.isDirectory()) {
              if (shouldSkipName(d.name) || isExcludedPath(posix, normalizedSkipPaths)) {
                skipped += 1;
                continue;
              }
              const rp = await realpath(full).catch(() => null);
              const rpKey = rp ? normalizePath(rp).toLowerCase() : null;
              if (!rpKey || visitedRealDirs.has(rpKey)) {
                skipped += 1;
                continue;
              }
              visitedRealDirs.add(rpKey);
              const nextDepth = item.depth + 1;
              if (!maxDepth || nextDepth < maxDepth) {
                queue.push({ dir: full, depth: nextDepth });
              }
              entries.push({
                path: posix,
                parent,
                name: d.name,
                isDir: true,
                size: 0,
                ext: "",
                mtime: st.mtimeMs,
                depth: nextDepth,
              });
              found += 1;
              dirs += 1;
            } else if (st.isFile()) {
              if (skipHidden && d.name.startsWith(".")) {
                skipped += 1;
                continue;
              }
              if (minFileSize > 0 && st.size < minFileSize) {
                skipped += 1;
                continue;
              }
              const ext = extOf(d.name);
              entries.push({
                path: posix,
                parent,
                name: d.name,
                isDir: false,
                size: st.size,
                ext,
                mtime: st.mtimeMs,
                depth: item.depth + 1,
              });
              recordFile(ext, st.size);
            }
            report(posix);
            continue;
          }

          if (d.isDirectory()) {
            if (shouldSkipName(d.name) || isExcludedPath(posix, normalizedSkipPaths)) {
              skipped += 1;
              continue;
            }
            const nextDepth = item.depth + 1;
            if (!maxDepth || nextDepth < maxDepth) {
              queue.push({ dir: full, depth: nextDepth });
            }
            const st = await stat(full).catch(() => null);
            entries.push({
              path: posix,
              parent,
              name: d.name,
              isDir: true,
              size: 0,
              ext: "",
              mtime: st?.mtimeMs ?? 0,
              depth: nextDepth,
            });
            found += 1;
            dirs += 1;
          } else if (d.isFile()) {
            if (skipHidden && d.name.startsWith(".")) {
              skipped += 1;
              continue;
            }
            const st = await stat(full).catch(() => null);
            if (!st) continue;
            if (minFileSize > 0 && st.size < minFileSize) {
              skipped += 1;
              continue;
            }
            const ext = extOf(d.name);
            entries.push({
              path: posix,
              parent,
              name: d.name,
              isDir: false,
              size: st.size,
              ext,
              mtime: st.mtimeMs,
              depth: item.depth + 1,
            });
            recordFile(ext, st.size);
          }
          report(posix);
        }
      } finally {
        active -= 1;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  // Cancelled scans return whatever was collected so far (partial result).
  onProgress({
    currentPath: root,
    found,
    bytes,
    dirs,
    files,
    skipped,
    windowExt: pickWindowExt(),
  });
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { entries, skipped };
}
