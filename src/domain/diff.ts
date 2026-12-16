import type { FsEntry, Snapshot } from "./types";
import { formatBytes, formatCount } from "./format";

export interface DirDiffItem {
  path: string;
  prevBytes: number;
  currBytes: number;
  deltaBytes: number;
}

export interface FileDiffItem {
  path: string;
  name: string;
  size: number;
}

export interface SnapshotDiff {
  prevBytes: number;
  currBytes: number;
  deltaBytes: number;
  prevFiles: number;
  currFiles: number;
  deltaFiles: number;
  addedFilesCount: number;
  addedBytes: number;
  removedFilesCount: number;
  removedBytes: number;
  growingDirs: DirDiffItem[];
  shrinkingDirs: DirDiffItem[];
  largestAddedFiles: FileDiffItem[];
}

function aggregateByDir(entries: FsEntry[]): {
  dirSizes: Map<string, number>;
  existingDirs: Set<string>;
  filesByPath: Map<string, FsEntry>;
  totalBytes: number;
  totalFiles: number;
} {
  const dirSizes = new Map<string, number>();
  const existingDirs = new Set<string>();
  const filesByPath = new Map<string, FsEntry>();
  let totalBytes = 0;
  let totalFiles = 0;

  for (const e of entries) {
    if (e.isDir) {
      existingDirs.add(normalizeDirKey(e.path));
      continue;
    }
    totalFiles += 1;
    totalBytes += e.size;
    filesByPath.set(e.path, e);

    let p = e.parent;
    while (p) {
      dirSizes.set(p, (dirSizes.get(p) ?? 0) + e.size);
      existingDirs.add(normalizeDirKey(p));
      const idx = p.lastIndexOf("/");
      if (idx <= 0) break;
      const next = p.slice(0, idx);
      // Stop cleanly at Windows drive root like "J:"
      if (next.endsWith(":")) {
        const driveRoot = `${next}/`;
        if (driveRoot !== p) {
          dirSizes.set(driveRoot, (dirSizes.get(driveRoot) ?? 0) + e.size);
          existingDirs.add(normalizeDirKey(driveRoot));
        }
        break;
      }
      p = next;
    }
  }

  return { dirSizes, existingDirs, filesByPath, totalBytes, totalFiles };
}

export const DEFAULT_MERGE_BYTES_THRESHOLD = 0.05 * 1024 ** 3;
export const DEFAULT_MERGE_RATIO_THRESHOLD = 0.05;

export interface DiffDedupeOptions {
  /** Drop ancestor when |ancestor.delta - child.delta| <= bytesThreshold (default true, 0.05 GB). */
  mergeWithinBytes?: boolean;
  /** Drop ancestor when |ancestor.delta - child.delta| <= |ancestor.delta| * ratioThreshold (default true, 5%). */
  mergeWithinRatio?: boolean;
  bytesThreshold?: number;
  ratioThreshold?: number;
}

export interface ComputeDiffOptions {
  growingLimit?: number;
  shrinkingLimit?: number;
  addedFilesLimit?: number;
  dedupe?: DiffDedupeOptions;
}

export function normalizeDirKey(p: string): string {
  return p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() || "/";
}

function forEachAncestor(path: string, visitor: (ancPath: string) => void): void {
  let cur = path.replaceAll("\\", "/").replace(/\/+$/, "");
  while (true) {
    const idx = cur.lastIndexOf("/");
    if (idx === -1) break;
    if (idx === 0) {
      visitor("/");
      break;
    }
    const next = cur.slice(0, idx);
    if (next.endsWith(":")) {
      visitor(`${next}/`);
      break;
    }
    visitor(next);
    cur = next;
  }
}

/**
 * For shrinking directories: if an ancestor directory itself no longer exists
 * in the current snapshot, keep the deleted ancestor and drop its descendants.
 */
export function preferDeletedParents(items: DirDiffItem[], currExistingDirs: Set<string>): DirDiffItem[] {
  if (items.length <= 1) return items;

  const shrinkingKeys = new Set<string>();
  for (const item of items) {
    shrinkingKeys.add(normalizeDirKey(item.path));
  }

  return items.filter((item) => {
    let hasDeletedAncestor = false;
    forEachAncestor(item.path, (ancPath) => {
      if (hasDeletedAncestor) return;
      const ancKey = normalizeDirKey(ancPath);
      if (shrinkingKeys.has(ancKey) && !currExistingDirs.has(ancKey)) {
        hasDeletedAncestor = true;
      }
    });
    return !hasDeletedAncestor;
  });
}

/**
 * Drop any ancestor directory whose delta is within the configured byte or
 * percentage thresholds of a descendant directory, keeping the child instead.
 */
export function dedupeAncestorDirs(items: DirDiffItem[], options: DiffDedupeOptions = {}): DirDiffItem[] {
  const mergeWithinBytes = options.mergeWithinBytes ?? true;
  const mergeWithinRatio = options.mergeWithinRatio ?? true;
  if ((!mergeWithinBytes && !mergeWithinRatio) || items.length <= 1) {
    return items;
  }

  const bytesThreshold = options.bytesThreshold ?? DEFAULT_MERGE_BYTES_THRESHOLD;
  const ratioThreshold = options.ratioThreshold ?? DEFAULT_MERGE_RATIO_THRESHOLD;

  const byPath = new Map<string, DirDiffItem>();
  for (const item of items) {
    byPath.set(normalizeDirKey(item.path), item);
  }

  const dropped = new Set<string>();
  for (const item of items) {
    forEachAncestor(item.path, (ancPath) => {
      const ancKey = normalizeDirKey(ancPath);
      if (dropped.has(ancKey)) return;
      const anc = byPath.get(ancKey);
      if (!anc) return;
      const diff = Math.abs(anc.deltaBytes - item.deltaBytes);
      const withinBytes = mergeWithinBytes && diff <= bytesThreshold;
      const withinRatio = mergeWithinRatio && diff <= Math.abs(anc.deltaBytes) * ratioThreshold;
      if (withinBytes || withinRatio) {
        dropped.add(ancKey);
      }
    });
  }

  return items.filter((item) => !dropped.has(normalizeDirKey(item.path)));
}

export function applyDiffDedupe(raw: SnapshotDiff, options: DiffDedupeOptions = {}, growingLimit = 15, shrinkingLimit = 10): SnapshotDiff {
  return {
    ...raw,
    growingDirs: dedupeAncestorDirs(raw.growingDirs, options).slice(0, growingLimit),
    shrinkingDirs: dedupeAncestorDirs(raw.shrinkingDirs, options).slice(0, shrinkingLimit),
  };
}

export function computeSnapshotDiff(prev: Snapshot, curr: Snapshot, options?: number | ComputeDiffOptions): SnapshotDiff {
  const opts: ComputeDiffOptions =
    typeof options === "number" ? { growingLimit: options, shrinkingLimit: options, addedFilesLimit: options } : (options ?? {});
  const growingLimit = opts.growingLimit ?? 15;
  const shrinkingLimit = opts.shrinkingLimit ?? 10;
  const addedFilesLimit = opts.addedFilesLimit ?? 10;
  const dedupeOpts = opts.dedupe ?? {};
  const pAgg = aggregateByDir(prev.entries);
  const cAgg = aggregateByDir(curr.entries);

  const rootNorm = curr.root.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

  const allDirs = new Set<string>([...pAgg.dirSizes.keys(), ...cAgg.dirSizes.keys()]);
  const growing: DirDiffItem[] = [];
  const shrinking: DirDiffItem[] = [];

  for (const dir of allDirs) {
    const dirNorm = dir.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    if (dirNorm === rootNorm) continue;
    const prevBytes = pAgg.dirSizes.get(dir) ?? 0;
    const currBytes = cAgg.dirSizes.get(dir) ?? 0;
    const deltaBytes = currBytes - prevBytes;
    if (deltaBytes > 0) {
      growing.push({ path: dir, prevBytes, currBytes, deltaBytes });
    } else if (deltaBytes < 0) {
      shrinking.push({ path: dir, prevBytes, currBytes, deltaBytes });
    }
  }

  growing.sort((a, b) => b.deltaBytes - a.deltaBytes);
  shrinking.sort((a, b) => a.deltaBytes - b.deltaBytes);

  const addedFiles: FileDiffItem[] = [];
  let addedBytes = 0;
  for (const [path, file] of cAgg.filesByPath) {
    if (!pAgg.filesByPath.has(path)) {
      addedBytes += file.size;
      addedFiles.push({ path, name: file.name, size: file.size });
    }
  }
  addedFiles.sort((a, b) => b.size - a.size);

  let removedFilesCount = 0;
  let removedBytes = 0;
  for (const [path, file] of pAgg.filesByPath) {
    if (!cAgg.filesByPath.has(path)) {
      removedFilesCount += 1;
      removedBytes += file.size;
    }
  }

  const dedupedGrowing = dedupeAncestorDirs(growing, dedupeOpts);
  const shrinkingWithDeletedParents = preferDeletedParents(shrinking, cAgg.existingDirs);
  const dedupedShrinking = dedupeAncestorDirs(shrinkingWithDeletedParents, dedupeOpts);

  return {
    prevBytes: pAgg.totalBytes,
    currBytes: cAgg.totalBytes,
    deltaBytes: cAgg.totalBytes - pAgg.totalBytes,
    prevFiles: pAgg.totalFiles,
    currFiles: cAgg.totalFiles,
    deltaFiles: cAgg.totalFiles - pAgg.totalFiles,
    addedFilesCount: addedFiles.length,
    addedBytes,
    removedFilesCount,
    removedBytes,
    growingDirs: dedupedGrowing.slice(0, growingLimit),
    shrinkingDirs: dedupedShrinking.slice(0, shrinkingLimit),
    largestAddedFiles: addedFiles.slice(0, addedFilesLimit),
  };
}

export interface DiffReportLabels {
  sizeDelta: string;
  added: string;
  removed: string;
  growingDirs: string;
  shrinkingDirs: string;
  largestAdded: string;
  empty: string;
  noChange: string;
}

export function formatSnapshotDiffText(title: string, timeRange: string, diff: SnapshotDiff, labels: DiffReportLabels): string {
  const deltaStr =
    diff.deltaBytes > 0 ? `+${formatBytes(diff.deltaBytes)}` : diff.deltaBytes < 0 ? `-${formatBytes(Math.abs(diff.deltaBytes))}` : labels.noChange;

  const lines: string[] = [
    `${title} (${timeRange})`,
    `${labels.sizeDelta}: ${deltaStr} | ${labels.added}: +${formatCount(diff.addedFilesCount)} (${formatBytes(diff.addedBytes)}) | ${labels.removed}: -${formatCount(diff.removedFilesCount)} (${formatBytes(diff.removedBytes)})`,
    "",
    `${labels.growingDirs}:`,
    ...(diff.growingDirs.length === 0 ? [`- ${labels.empty}`] : diff.growingDirs.map((d) => `- ${d.path}  +${formatBytes(d.deltaBytes)}`)),
    "",
    `${labels.shrinkingDirs}:`,
    ...(diff.shrinkingDirs.length === 0
      ? [`- ${labels.empty}`]
      : diff.shrinkingDirs.map((d) => `- ${d.path}  -${formatBytes(Math.abs(d.deltaBytes))}`)),
  ];

  if (diff.largestAddedFiles.length > 0) {
    lines.push("", `${labels.largestAdded}:`, ...diff.largestAddedFiles.map((f) => `- ${f.path}  +${formatBytes(f.size)}`));
  }

  return lines.join("\n");
}
