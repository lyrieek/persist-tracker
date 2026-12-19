// oxlint-disable require-await
import type { FsEntry, ScanRatePoint, Snapshot } from "../src/domain/types";
import { computeSnapshotDiff, type SnapshotDiff } from "../src/domain/diff";

export interface ScanRecord {
  id: string;
  root: string;
  label: string;
  generatedAt: number;
  partial: boolean;
  skipped: number;
  entryCount: number;
  fileCount: number;
  dirCount: number;
  totalBytes: number;
  maxDepth: number;
  durationMs?: number;
  rateSamples?: ScanRatePoint[];
  estimatedBytes?: number;
  estimatedPct?: number;
}

export interface SaveScanMeta {
  durationMs?: number;
  rateSamples?: ScanRatePoint[];
}

export function downsampleRateSamples(samples: ScanRatePoint[], maxPoints = 100): ScanRatePoint[] {
  if (samples.length === 0) return [];
  if (samples.length <= maxPoints) {
    return samples.map((s) => ({
      t: Math.max(0, Math.round(s.t)),
      bps: Math.max(0, Math.round(s.bps)),
      fps: Math.max(0, Math.round(s.fps)),
    }));
  }
  const minT = samples[0]!.t;
  const maxT = samples.at(-1)!.t;
  const span = Math.max(1, maxT - minT);
  const buckets = Array.from({ length: maxPoints }, () => ({
    count: 0,
    sumT: 0,
    sumBps: 0,
    sumFps: 0,
  }));
  for (const s of samples) {
    const idx = Math.min(maxPoints - 1, Math.max(0, Math.floor(((s.t - minT) / span) * maxPoints)));
    const b = buckets[idx]!;
    b.count += 1;
    b.sumT += s.t;
    b.sumBps += s.bps;
    b.sumFps += s.fps;
  }
  const out: ScanRatePoint[] = [];
  for (const b of buckets) {
    if (b.count === 0) continue;
    out.push({
      t: Math.max(0, Math.round(b.sumT / b.count)),
      bps: Math.max(0, Math.round(b.sumBps / b.count)),
      fps: Math.max(0, Math.round(b.sumFps / b.count)),
    });
  }
  return out;
}

export interface DbColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
  descKey: string;
}

export interface DbTableInfo {
  name: string;
  titleKey: string;
  descKey: string;
  rowCount: number;
  estimatedBytes: number;
  columns: DbColumnInfo[];
}

export interface EntryStore {
  mode: "duckdb" | "memory";
  dbPath: string | null;
  getDbSizeBytes(): number | null;
  getSchemaInfo(): Promise<DbTableInfo[]>;
  init(): Promise<void>;
  replaceAll(entries: FsEntry[]): Promise<void>;
  saveScan(snapshot: Snapshot, meta?: SaveScanMeta): Promise<ScanRecord>;
  listScans(): Promise<ScanRecord[]>;
  loadScan(id: string): Promise<Snapshot | null>;
  diffScans(prevId: string, currId: string): Promise<SnapshotDiff | null>;
  deleteScan(id: string): Promise<boolean>;
  /** Delete one path and its subtree (incremental update after trash). */
  deleteSubtree(path: string): Promise<number>;
  count(): Promise<number>;
  extStats(): Promise<{ ext: string; files: number; bytes: number }[]>;
  childrenOf(path: string): Promise<FsEntry[]>;
  close?(): Promise<void>;
}

export const TABLE_DOCS: Record<string, { titleKey: string; descKey: string; pks: Set<string>; cols: Record<string, string> }> = {
  scans: {
    titleKey: "dbSchema.tables.scans.title",
    descKey: "dbSchema.tables.scans.desc",
    pks: new Set(["scan_seq"]),
    cols: {
      scan_seq: "dbSchema.cols.scan_seq",
      id: "dbSchema.cols.scan_id",
      root: "dbSchema.cols.root",
      label: "dbSchema.cols.label",
      generated_at: "dbSchema.cols.generated_at",
      partial: "dbSchema.cols.partial",
      skipped: "dbSchema.cols.skipped",
      entry_count: "dbSchema.cols.entry_count",
      file_count: "dbSchema.cols.file_count",
      dir_count: "dbSchema.cols.dir_count",
      total_bytes: "dbSchema.cols.total_bytes",
      max_depth: "dbSchema.cols.max_depth",
    },
  },
  ext_dict: {
    titleKey: "dbSchema.tables.ext_dict.title",
    descKey: "dbSchema.tables.ext_dict.desc",
    pks: new Set(["ext_id"]),
    cols: {
      ext_id: "dbSchema.cols.ext_id",
      ext: "dbSchema.cols.ext",
    },
  },
  scan_dirs: {
    titleKey: "dbSchema.tables.scan_dirs.title",
    descKey: "dbSchema.tables.scan_dirs.desc",
    pks: new Set(),
    cols: {
      scan_seq: "dbSchema.cols.scan_seq",
      dir_id: "dbSchema.cols.dir_id",
      parent_dir_id: "dbSchema.cols.parent_dir_id",
      name: "dbSchema.cols.name",
      mtime_sec: "dbSchema.cols.mtime",
      depth: "dbSchema.cols.depth",
    },
  },
  scan_files: {
    titleKey: "dbSchema.tables.scan_files.title",
    descKey: "dbSchema.tables.scan_files.desc",
    pks: new Set(),
    cols: {
      scan_seq: "dbSchema.cols.scan_seq",
      dir_id: "dbSchema.cols.dir_id",
      ext_id: "dbSchema.cols.ext_id",
      name: "dbSchema.cols.name",
      size: "dbSchema.cols.size",
      mtime_sec: "dbSchema.cols.mtime",
    },
  },
  scan_ext_stats: {
    titleKey: "dbSchema.tables.scan_ext_stats.title",
    descKey: "dbSchema.tables.scan_ext_stats.desc",
    pks: new Set(["scan_seq", "ext_id"]),
    cols: {
      scan_seq: "dbSchema.cols.scan_seq",
      ext_id: "dbSchema.cols.ext_id",
      file_count: "dbSchema.cols.file_count",
      total_bytes: "dbSchema.cols.total_bytes",
    },
  },
  entries: {
    titleKey: "dbSchema.tables.entries.title",
    descKey: "dbSchema.tables.entries.desc",
    pks: new Set(),
    cols: {
      path: "dbSchema.cols.path",
      parent: "dbSchema.cols.parent",
      name: "dbSchema.cols.name",
      is_dir: "dbSchema.cols.is_dir",
      size: "dbSchema.cols.size",
      ext: "dbSchema.cols.ext",
      mtime: "dbSchema.cols.mtime",
      depth: "dbSchema.cols.depth",
    },
  },
};

export function toEpochSec(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(0xffffffff, Math.floor(ms / 1000));
}

export function toDepthU16(depth: number): number {
  if (!Number.isFinite(depth) || depth <= 0) return 0;
  return Math.min(0xffff, Math.floor(depth));
}

export function rowsToEntries(rows: Record<string, unknown>[]): FsEntry[] {
  return rows.map((r) => ({
    path: String(r.path),
    parent: String(r.parent),
    name: String(r.name),
    isDir: Boolean(r.is_dir) || r.is_dir === 1 || r.is_dir === "true",
    size: Number(r.size ?? 0),
    ext: String(r.ext ?? ""),
    mtime: Number(r.mtime ?? 0),
    depth: Number(r.depth ?? 0),
  }));
}

export function summarizeSnapshot(snapshot: Snapshot): ScanRecord {
  let fileCount = 0;
  let dirCount = 0;
  let totalBytes = 0;
  let maxDepth = 0;
  for (const e of snapshot.entries) {
    if (e.depth > maxDepth) maxDepth = e.depth;
    if (e.isDir) {
      dirCount += 1;
    } else {
      fileCount += 1;
      totalBytes += e.size;
    }
  }
  return {
    id: snapshot.id,
    root: snapshot.root,
    label: snapshot.label,
    generatedAt: snapshot.generatedAt,
    partial: Boolean(snapshot.partial),
    skipped: snapshot.skipped ?? 0,
    entryCount: snapshot.entries.length,
    fileCount,
    dirCount,
    totalBytes,
    maxDepth,
  };
}

export class MemoryStore implements EntryStore {
  mode = "memory" as const;
  dbPath = null;
  private entries: FsEntry[] = [];
  private scans = new Map<string, { record: ScanRecord; snapshot: Snapshot }>();

  getDbSizeBytes(): number | null {
    return null;
  }
  async getSchemaInfo(): Promise<DbTableInfo[]> {
    return [];
  }
  async init(): Promise<void> {
    /* nothing to init */
  }
  async replaceAll(entries: FsEntry[]): Promise<void> {
    this.entries = entries;
  }
  async saveScan(snapshot: Snapshot, meta?: SaveScanMeta): Promise<ScanRecord> {
    const baseRecord = summarizeSnapshot(snapshot);
    const durationMs = meta?.durationMs !== undefined ? Math.max(0, Math.round(meta.durationMs)) : undefined;
    const rateSamples = meta?.rateSamples ? downsampleRateSamples(meta.rateSamples, 100) : [];
    const record: ScanRecord = {
      ...baseRecord,
      durationMs,
      rateSamples,
    };
    this.scans.set(record.id, { record, snapshot });
    return record;
  }
  async listScans(): Promise<ScanRecord[]> {
    return [...this.scans.values()].map((s) => s.record).toSorted((a, b) => b.generatedAt - a.generatedAt);
  }
  async loadScan(id: string): Promise<Snapshot | null> {
    const found = this.scans.get(id);
    if (!found) return null;
    this.entries = found.snapshot.entries;
    return found.snapshot;
  }
  async diffScans(prevId: string, currId: string): Promise<SnapshotDiff | null> {
    const prev = this.scans.get(prevId)?.snapshot;
    const curr = this.scans.get(currId)?.snapshot;
    if (!prev || !curr) return null;
    return computeSnapshotDiff(prev, curr, {
      growingLimit: 500,
      shrinkingLimit: 500,
      addedFilesLimit: 10,
      dedupe: { mergeWithinBytes: false, mergeWithinRatio: false },
    });
  }
  async deleteScan(id: string): Promise<boolean> {
    return this.scans.delete(id);
  }
  async deleteSubtree(path: string): Promise<number> {
    const t = path.replace(/\/+$/, "");
    this.entries = this.entries.filter((e) => e.path !== t && !e.path.startsWith(`${t}/`));
    return this.entries.length;
  }
  async count(): Promise<number> {
    return this.entries.length;
  }
  async extStats() {
    const map = new Map<string, { ext: string; files: number; bytes: number }>();
    for (const e of this.entries) {
      if (e.isDir) continue;
      const s = map.get(e.ext) ?? { ext: e.ext, files: 0, bytes: 0 };
      s.files += 1;
      s.bytes += e.size;
      map.set(e.ext, s);
    }
    return [...map.values()].toSorted((a, b) => b.bytes - a.bytes);
  }
  async childrenOf(path: string): Promise<FsEntry[]> {
    return this.entries.filter((e) => e.parent === path);
  }
}

export interface NormalizedScanRows {
  dirsToInsert: { dirId: number; parentDirId: number; name: string; mtimeSec: number; depth: number }[];
  filesToInsert: { dirId: number; extId: number; name: string; size: number; mtimeSec: number }[];
  extAgg: Map<number, { files: number; bytes: number }>;
}

export function normalizeScanEntries(sorted: FsEntry[], extMap: Map<string, number>): NormalizedScanRows {
  const dirIdByPath = new Map<string, number>();
  let nextDirId = 1;
  const dirsToInsert: NormalizedScanRows["dirsToInsert"] = [];
  const filesToInsert: NormalizedScanRows["filesToInsert"] = [];
  const extAgg: NormalizedScanRows["extAgg"] = new Map();

  for (const e of sorted) {
    if (e.isDir) {
      const dirId = nextDirId++;
      const parentDirId = e.parent ? (dirIdByPath.get(e.parent) ?? 1) : -1;
      dirIdByPath.set(e.path, dirId);
      dirsToInsert.push({ dirId, parentDirId, name: e.name, mtimeSec: toEpochSec(e.mtime), depth: toDepthU16(e.depth) });
    } else {
      const dirId = dirIdByPath.get(e.parent) ?? 1;
      const extId = extMap.get(e.ext) ?? 1;
      filesToInsert.push({ dirId, extId, name: e.name, size: e.size, mtimeSec: toEpochSec(e.mtime) });
      const agg = extAgg.get(extId) ?? { files: 0, bytes: 0 };
      agg.files += 1;
      agg.bytes += e.size;
      extAgg.set(extId, agg);
    }
  }
  return { dirsToInsert, filesToInsert, extAgg };
}

export function buildScanRecord(snapshot: Snapshot, meta?: SaveScanMeta): ScanRecord {
  const baseRecord = summarizeSnapshot(snapshot);
  const durationMs = meta?.durationMs !== undefined ? Math.max(0, Math.round(meta.durationMs)) : undefined;
  const rateSamples = meta?.rateSamples ? downsampleRateSamples(meta.rateSamples, 100) : [];
  return { ...baseRecord, durationMs, rateSamples };
}
