import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FsEntry, ScanRatePoint, Snapshot } from "../src/domain/types";
import {
  computeSnapshotDiff,
  normalizeDirKey,
  preferDeletedParents,
  type DirDiffItem,
  type FileDiffItem,
  type SnapshotDiff,
} from "../src/domain/diff";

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

const DEFAULT_DB_PATH = join(process.cwd(), ".persist-tracker", "scans.duckdb");
const SQL_COLS = "path, parent, name, is_dir, size, ext, mtime, depth";

const TABLE_DOCS: Record<string, { titleKey: string; descKey: string; pks: Set<string>; cols: Record<string, string> }> = {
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

function toEpochSec(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(0xffffffff, Math.floor(ms / 1000));
}

function toDepthU16(depth: number): number {
  if (!Number.isFinite(depth) || depth <= 0) return 0;
  return Math.min(0xffff, Math.floor(depth));
}

function rowsToEntries(rows: Record<string, unknown>[]): FsEntry[] {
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

function summarizeSnapshot(snapshot: Snapshot): ScanRecord {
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

/**
 * Normalized multi-table DuckDB store:
 * - `scans`: scan set metadata & totals (integer surrogate `scan_seq`)
 * - `ext_dict`: extension string dictionary (`ext_id` -> `ext`)
 * - `scan_dirs`: directory tree using `parent_dir_id` (eliminates repeated path prefixes)
 * - `scan_files`: file rows referencing `dir_id` & `ext_id` (high columnar compression)
 * - `scan_ext_stats`: pre-aggregated per-scan extension statistics
 * - `entries`: active working snapshot table
 */
class DuckDbStore implements EntryStore {
  mode = "duckdb" as const;
  dbPath: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private db: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private conn: any;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  getDbSizeBytes(): number | null {
    if (this.dbPath === ":memory:") return null;
    let total = 0;
    try {
      if (existsSync(this.dbPath)) total += statSync(this.dbPath).size;
      const wal = `${this.dbPath}.wal`;
      if (existsSync(wal)) total += statSync(wal).size;
    } catch {
      return null;
    }
    return total;
  }

  async init(): Promise<void> {
    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    const { DuckDBInstance } = await import("@duckdb/node-api");
    this.db = await DuckDBInstance.create(this.dbPath);
    this.conn = await this.db.connect();

    // Migrate away from legacy un-normalized schema if present.
    const colCheck = await this.conn.runAndReadAll("SELECT column_name FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = 'scans'");
    const existingScanCols = new Set((colCheck.getRowObjects() as Record<string, unknown>[]).map((r) => String(r.column_name)));
    if (existingScanCols.size > 0 && !existingScanCols.has("scan_seq")) {
      await this.conn.run("DROP TABLE IF EXISTS scan_entries");
      await this.conn.run("DROP TABLE IF EXISTS scans");
    }

    // Drop legacy persistent `entries` table (now a memory-only TEMP table).
    const persistentEntries = await this.conn.runAndReadAll(
      "SELECT 1 FROM duckdb_tables() WHERE schema_name = 'main' AND table_name = 'entries' AND NOT temporary",
    );
    let migrated = false;
    if (persistentEntries.getRowObjects().length > 0) {
      await this.conn.run("DROP TABLE IF EXISTS main.entries");
      migrated = true;
    }

    // Migrate v1 scan_dirs / scan_files (BIGINT mtime, ART PK, redundant scan_files.depth) -> compact v2.
    const dirColsRes = await this.conn.runAndReadAll(
      "SELECT column_name FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = 'scan_dirs'",
    );
    const dirCols = new Set((dirColsRes.getRowObjects() as Record<string, unknown>[]).map((r) => String(r.column_name)));
    if (dirCols.size > 0 && !dirCols.has("mtime_sec")) {
      await this.conn.run(
        `CREATE TABLE scan_dirs_v2 AS
         SELECT scan_seq::INTEGER AS scan_seq,
                dir_id::INTEGER AS dir_id,
                parent_dir_id::INTEGER AS parent_dir_id,
                name::VARCHAR AS name,
                least(4294967295, greatest(0, floor(coalesce(mtime, 0) / 1000)))::UINTEGER AS mtime_sec,
                least(65535, greatest(0, coalesce(depth, 0)))::USMALLINT AS depth
         FROM scan_dirs`,
      );
      await this.conn.run("DROP TABLE scan_dirs");
      await this.conn.run("ALTER TABLE scan_dirs_v2 RENAME TO scan_dirs");
      migrated = true;
    }

    const fileColsRes = await this.conn.runAndReadAll(
      "SELECT column_name FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = 'scan_files'",
    );
    const fileCols = new Set((fileColsRes.getRowObjects() as Record<string, unknown>[]).map((r) => String(r.column_name)));
    if (fileCols.size > 0 && !fileCols.has("mtime_sec")) {
      await this.conn.run(
        `CREATE TABLE scan_files_v2 AS
         SELECT scan_seq::INTEGER AS scan_seq,
                dir_id::INTEGER AS dir_id,
                ext_id::INTEGER AS ext_id,
                name::VARCHAR AS name,
                size::BIGINT AS size,
                least(4294967295, greatest(0, floor(coalesce(mtime, 0) / 1000)))::UINTEGER AS mtime_sec
         FROM scan_files`,
      );
      await this.conn.run("DROP TABLE scan_files");
      await this.conn.run("ALTER TABLE scan_files_v2 RENAME TO scan_files");
      migrated = true;
    }

    await this.conn.run(
      "CREATE TEMP TABLE IF NOT EXISTS entries (path VARCHAR, parent VARCHAR, name VARCHAR, is_dir BOOLEAN, size BIGINT, ext VARCHAR, mtime BIGINT, depth USMALLINT)",
    );
    await this.conn.run(
      "CREATE TABLE IF NOT EXISTS scans (scan_seq INTEGER PRIMARY KEY, id VARCHAR UNIQUE, root VARCHAR, label VARCHAR, generated_at BIGINT, partial BOOLEAN, skipped INTEGER, entry_count INTEGER, file_count INTEGER, dir_count INTEGER, total_bytes BIGINT, max_depth INTEGER, duration_ms BIGINT, rate_samples VARCHAR)",
    );
    await this.conn.run("ALTER TABLE scans ADD COLUMN IF NOT EXISTS duration_ms BIGINT").catch(() => {});
    await this.conn.run("ALTER TABLE scans ADD COLUMN IF NOT EXISTS rate_samples VARCHAR").catch(() => {});
    await this.conn.run("CREATE TABLE IF NOT EXISTS ext_dict (ext_id INTEGER PRIMARY KEY, ext VARCHAR UNIQUE)");
    await this.conn.run(
      "CREATE TABLE IF NOT EXISTS scan_dirs (scan_seq INTEGER, dir_id INTEGER, parent_dir_id INTEGER, name VARCHAR, mtime_sec UINTEGER, depth USMALLINT)",
    );
    await this.conn.run(
      "CREATE TABLE IF NOT EXISTS scan_files (scan_seq INTEGER, dir_id INTEGER, ext_id INTEGER, name VARCHAR, size BIGINT, mtime_sec UINTEGER)",
    );
    await this.conn.run(
      "CREATE TABLE IF NOT EXISTS scan_ext_stats (scan_seq INTEGER, ext_id INTEGER, file_count INTEGER, total_bytes BIGINT, PRIMARY KEY (scan_seq, ext_id))",
    );
    if (migrated) {
      await this.checkpoint();
    }
  }

  private async checkpoint(): Promise<void> {
    if (this.dbPath !== ":memory:") {
      await this.conn.run("CHECKPOINT").catch(() => {});
    }
  }

  private async appendEntries(entries: FsEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const appender = await this.conn.createAppender("entries", "main", "temp");
    try {
      for (const e of entries) {
        appender.appendVarchar(e.path);
        appender.appendVarchar(e.parent);
        appender.appendVarchar(e.name);
        appender.appendBoolean(e.isDir);
        appender.appendBigInt(BigInt(Math.round(e.size)));
        appender.appendVarchar(e.ext);
        appender.appendBigInt(BigInt(Math.round(e.mtime)));
        appender.appendUSmallInt(toDepthU16(e.depth));
        appender.endRow();
      }
      appender.flushSync();
    } finally {
      appender.closeSync();
    }
  }

  async replaceAll(entries: FsEntry[]): Promise<void> {
    await this.conn.run("DELETE FROM temp.main.entries");
    await this.appendEntries(entries);
  }

  private async ensureExtIds(exts: Iterable<string>): Promise<Map<string, number>> {
    const res = await this.conn.runAndReadAll("SELECT ext_id, ext FROM ext_dict");
    const map = new Map<string, number>();
    let nextId = 1;
    for (const row of res.getRowObjects() as Record<string, unknown>[]) {
      const id = Number(row.ext_id);
      map.set(String(row.ext ?? ""), id);
      if (id >= nextId) nextId = id + 1;
    }
    const missing: [number, string][] = [];
    for (const ext of exts) {
      if (!map.has(ext)) {
        map.set(ext, nextId);
        missing.push([nextId, ext]);
        nextId += 1;
      }
    }
    if (missing.length > 0) {
      const app = await this.conn.createAppender("ext_dict");
      try {
        for (const [id, ext] of missing) {
          app.appendInteger(id);
          app.appendVarchar(ext);
          app.endRow();
        }
        app.flushSync();
      } finally {
        app.closeSync();
      }
    }
    return map;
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

    // Collect unique extensions & sort entries by depth so parents precede children.
    const sorted = snapshot.entries.toSorted((a, b) => a.depth - b.depth || a.path.localeCompare(b.path));
    const uniqueExts = new Set<string>();
    for (const e of sorted) {
      if (!e.isDir) uniqueExts.add(e.ext);
    }

    await this.conn.run("BEGIN TRANSACTION");
    try {
      // Remove previous version if same scan id exists.
      const existingStmt = await this.conn.prepare("SELECT scan_seq FROM scans WHERE id = ?");
      existingStmt.bindVarchar(1, record.id);
      const existingRows = (await existingStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];
      if (existingRows.length > 0) {
        const oldSeq = Number(existingRows[0]!.scan_seq);
        await this.deleteScanSeq(oldSeq);
      }

      const seqRes = await this.conn.runAndReadAll("SELECT coalesce(max(scan_seq), 0) + 1 AS next_seq FROM scans");
      const scanSeq = Number((seqRes.getRowObjects()[0] as Record<string, unknown>)?.next_seq ?? 1);

      const extMap = await this.ensureExtIds(uniqueExts);

      const insScan = await this.conn.prepare("INSERT INTO scans VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      insScan.bindInteger(1, scanSeq);
      insScan.bindVarchar(2, record.id);
      insScan.bindVarchar(3, record.root);
      insScan.bindVarchar(4, record.label);
      insScan.bindBigInt(5, BigInt(Math.round(record.generatedAt)));
      insScan.bindBoolean(6, record.partial);
      insScan.bindInteger(7, record.skipped);
      insScan.bindInteger(8, record.entryCount);
      insScan.bindInteger(9, record.fileCount);
      insScan.bindInteger(10, record.dirCount);
      insScan.bindBigInt(11, BigInt(Math.round(record.totalBytes)));
      insScan.bindInteger(12, record.maxDepth);
      insScan.bindBigInt(13, BigInt(durationMs ?? 0));
      insScan.bindVarchar(14, JSON.stringify(rateSamples));
      await insScan.run();

      // Build dir path -> dir_id map and normalize directories + files.
      const dirIdByPath = new Map<string, number>();
      let nextDirId = 1;
      const dirsToInsert: { dirId: number; parentDirId: number; name: string; mtimeSec: number; depth: number }[] = [];
      const filesToInsert: { dirId: number; extId: number; name: string; size: number; mtimeSec: number }[] = [];
      const extAgg = new Map<number, { files: number; bytes: number }>();

      for (const e of sorted) {
        if (e.isDir) {
          const dirId = nextDirId++;
          const parentDirId = e.parent ? (dirIdByPath.get(e.parent) ?? 1) : -1;
          dirIdByPath.set(e.path, dirId);
          dirsToInsert.push({
            dirId,
            parentDirId,
            name: e.name,
            mtimeSec: toEpochSec(e.mtime),
            depth: toDepthU16(e.depth),
          });
        } else {
          const dirId = dirIdByPath.get(e.parent) ?? 1;
          const extId = extMap.get(e.ext) ?? 1;
          filesToInsert.push({
            dirId,
            extId,
            name: e.name,
            size: e.size,
            mtimeSec: toEpochSec(e.mtime),
          });
          const agg = extAgg.get(extId) ?? { files: 0, bytes: 0 };
          agg.files += 1;
          agg.bytes += e.size;
          extAgg.set(extId, agg);
        }
      }

      if (dirsToInsert.length > 0) {
        const dirApp = await this.conn.createAppender("scan_dirs");
        try {
          for (const d of dirsToInsert) {
            dirApp.appendInteger(scanSeq);
            dirApp.appendInteger(d.dirId);
            dirApp.appendInteger(d.parentDirId);
            dirApp.appendVarchar(d.name);
            dirApp.appendUInteger(d.mtimeSec);
            dirApp.appendUSmallInt(d.depth);
            dirApp.endRow();
          }
          dirApp.flushSync();
        } finally {
          dirApp.closeSync();
        }
      }

      if (filesToInsert.length > 0) {
        const fileApp = await this.conn.createAppender("scan_files");
        try {
          for (const f of filesToInsert) {
            fileApp.appendInteger(scanSeq);
            fileApp.appendInteger(f.dirId);
            fileApp.appendInteger(f.extId);
            fileApp.appendVarchar(f.name);
            fileApp.appendBigInt(BigInt(Math.round(f.size)));
            fileApp.appendUInteger(f.mtimeSec);
            fileApp.endRow();
          }
          fileApp.flushSync();
        } finally {
          fileApp.closeSync();
        }
      }

      if (extAgg.size > 0) {
        const statApp = await this.conn.createAppender("scan_ext_stats");
        try {
          for (const [extId, agg] of extAgg) {
            statApp.appendInteger(scanSeq);
            statApp.appendInteger(extId);
            statApp.appendInteger(agg.files);
            statApp.appendBigInt(BigInt(Math.round(agg.bytes)));
            statApp.endRow();
          }
          statApp.flushSync();
        } finally {
          statApp.closeSync();
        }
      }

      await this.conn.run("COMMIT");
    } catch (err) {
      await this.conn.run("ROLLBACK").catch(() => {});
      throw err;
    }
    await this.checkpoint();
    return record;
  }

  private async deleteScanSeq(scanSeq: number): Promise<void> {
    for (const table of ["scan_files", "scan_dirs", "scan_ext_stats", "scans"]) {
      const st = await this.conn.prepare(`DELETE FROM ${table} WHERE scan_seq = ?`);
      st.bindInteger(1, scanSeq);
      await st.run();
    }
  }

  async listScans(): Promise<ScanRecord[]> {
    const r = await this.conn.runAndReadAll(
      "SELECT scan_seq, id, root, label, generated_at, partial, skipped, entry_count, file_count, dir_count, total_bytes, max_depth, duration_ms, rate_samples FROM scans ORDER BY generated_at DESC",
    );
    const dirW = await this.conn.runAndReadAll("SELECT scan_seq, sum(length(name) + 18) AS w FROM scan_dirs GROUP BY scan_seq");
    const fileW = await this.conn.runAndReadAll("SELECT scan_seq, sum(length(name) + 20) AS w FROM scan_files GROUP BY scan_seq");
    const weights = new Map<number, number>();
    for (const row of [...dirW.getRowObjects(), ...fileW.getRowObjects()] as Record<string, unknown>[]) {
      const seq = Number(row.scan_seq);
      weights.set(seq, (weights.get(seq) ?? 0) + Number(row.w ?? 0));
    }
    let totalWeight = 0;
    for (const w of weights.values()) totalWeight += w;
    const dbSize = this.getDbSizeBytes() ?? 0;

    return r.getRowObjects().map((row: Record<string, unknown>) => {
      const seq = Number(row.scan_seq);
      const w = weights.get(seq) ?? 0;
      const estimatedPct = totalWeight > 0 ? (w / totalWeight) * 100 : 0;
      const estimatedBytes = totalWeight > 0 && dbSize > 0 ? Math.round((w / totalWeight) * dbSize) : 0;
      let rateSamples: ScanRatePoint[] | undefined;
      if (typeof row.rate_samples === "string" && row.rate_samples.trim()) {
        try {
          const parsed = JSON.parse(row.rate_samples) as unknown;
          if (Array.isArray(parsed)) rateSamples = parsed as ScanRatePoint[];
        } catch {
          /* ignore malformed */
        }
      }
      const rawDur = Number(row.duration_ms ?? 0);
      return {
        id: String(row.id),
        root: String(row.root),
        label: String(row.label),
        generatedAt: Number(row.generated_at ?? 0),
        partial: Boolean(row.partial) || row.partial === 1 || row.partial === "true",
        skipped: Number(row.skipped ?? 0),
        entryCount: Number(row.entry_count ?? 0),
        fileCount: Number(row.file_count ?? 0),
        dirCount: Number(row.dir_count ?? 0),
        totalBytes: Number(row.total_bytes ?? 0),
        maxDepth: Number(row.max_depth ?? 0),
        durationMs: rawDur > 0 ? rawDur : undefined,
        rateSamples,
        estimatedBytes,
        estimatedPct,
      };
    });
  }

  async loadScan(id: string): Promise<Snapshot | null> {
    const metaStmt = await this.conn.prepare("SELECT scan_seq, id, root, label, generated_at, partial, skipped FROM scans WHERE id = ?");
    metaStmt.bindVarchar(1, id);
    const metaRes = await metaStmt.runAndReadAll();
    const meta = metaRes.getRowObjects()[0] as Record<string, unknown> | undefined;
    if (!meta) return null;

    const scanSeq = Number(meta.scan_seq);
    const root = String(meta.root);

    const dirsStmt = await this.conn.prepare(
      "SELECT dir_id, parent_dir_id, name, mtime_sec, depth FROM scan_dirs WHERE scan_seq = ? ORDER BY dir_id ASC",
    );
    dirsStmt.bindInteger(1, scanSeq);
    const dirRows = (await dirsStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];

    const dirPathById = new Map<number, string>();
    const dirDepthById = new Map<number, number>();
    const entries: FsEntry[] = [];
    for (const d of dirRows) {
      const dirId = Number(d.dir_id);
      const parentDirId = Number(d.parent_dir_id);
      const name = String(d.name);
      const depth = Number(d.depth ?? 0);
      const parent = parentDirId === -1 ? "" : (dirPathById.get(parentDirId) ?? root);
      const path = parentDirId === -1 ? root : parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
      dirPathById.set(dirId, path);
      dirDepthById.set(dirId, depth);
      entries.push({
        path,
        parent,
        name,
        isDir: true,
        size: 0,
        ext: "",
        mtime: Number(d.mtime_sec ?? 0) * 1000,
        depth,
      });
    }

    const filesStmt = await this.conn.prepare(
      "SELECT f.dir_id, d.ext, f.name, f.size, f.mtime_sec FROM scan_files f LEFT JOIN ext_dict d ON f.ext_id = d.ext_id WHERE f.scan_seq = ?",
    );
    filesStmt.bindInteger(1, scanSeq);
    const fileRows = (await filesStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];

    for (const f of fileRows) {
      const dirId = Number(f.dir_id);
      const name = String(f.name);
      const parent = dirPathById.get(dirId) ?? root;
      const path = parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
      entries.push({
        path,
        parent,
        name,
        isDir: false,
        size: Number(f.size ?? 0),
        ext: String(f.ext ?? ""),
        mtime: Number(f.mtime_sec ?? 0) * 1000,
        depth: (dirDepthById.get(dirId) ?? 0) + 1,
      });
    }

    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    await this.replaceAll(entries);

    const partial = Boolean(meta.partial) || meta.partial === 1 || meta.partial === "true";
    const skipped = Number(meta.skipped ?? 0);
    return {
      format: "persist-tracker@1",
      id: String(meta.id),
      label: String(meta.label),
      root,
      generatedAt: Number(meta.generated_at ?? 0),
      source: "server",
      partial: partial || undefined,
      skipped: skipped || undefined,
      entries,
    };
  }

  private async loadDirAggForDiff(
    scanSeq: number,
    root: string,
  ): Promise<{
    dirSizes: Map<string, number>;
    existingDirs: Set<string>;
    totalBytes: number;
    totalFiles: number;
  }> {
    const dirsStmt = await this.conn.prepare("SELECT dir_id, parent_dir_id, name FROM scan_dirs WHERE scan_seq = ? ORDER BY dir_id ASC");
    dirsStmt.bindInteger(1, scanSeq);
    const dirRows = (await dirsStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];

    const dirPathById = new Map<number, string>();
    const parentIdById = new Map<number, number>();
    const existingDirs = new Set<string>();

    for (const d of dirRows) {
      const dirId = Number(d.dir_id);
      const parentDirId = Number(d.parent_dir_id);
      const name = String(d.name);
      const parent = parentDirId === -1 ? "" : (dirPathById.get(parentDirId) ?? root);
      const path = parentDirId === -1 ? root : parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
      dirPathById.set(dirId, path);
      parentIdById.set(dirId, parentDirId);
      existingDirs.add(normalizeDirKey(path));
    }

    const aggStmt = await this.conn.prepare(
      "SELECT dir_id, SUM(size)::DOUBLE AS bytes, COUNT(*)::INTEGER AS files FROM scan_files WHERE scan_seq = ? GROUP BY dir_id",
    );
    aggStmt.bindInteger(1, scanSeq);
    const aggRows = (await aggStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];

    const dirBytesById = new Map<number, number>();
    let totalBytes = 0;
    let totalFiles = 0;
    for (const r of aggRows) {
      const dirId = Number(r.dir_id);
      const bytes = Number(r.bytes ?? 0);
      const files = Number(r.files ?? 0);
      totalBytes += bytes;
      totalFiles += files;
      let cur = dirId;
      while (cur >= 0) {
        dirBytesById.set(cur, (dirBytesById.get(cur) ?? 0) + bytes);
        cur = parentIdById.get(cur) ?? -1;
      }
    }

    const dirSizes = new Map<string, number>();
    for (const [dirId, bytes] of dirBytesById) {
      const p = dirPathById.get(dirId);
      if (p) dirSizes.set(p, bytes);
    }

    return { dirSizes, existingDirs, totalBytes, totalFiles };
  }

  async diffScans(prevId: string, currId: string): Promise<SnapshotDiff | null> {
    const metaStmt = await this.conn.prepare("SELECT scan_seq, id, root FROM scans WHERE id IN (?, ?)");
    metaStmt.bindVarchar(1, prevId);
    metaStmt.bindVarchar(2, currId);
    const metaRows = (await metaStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];
    const prevMeta = metaRows.find((r) => String(r.id) === prevId);
    const currMeta = metaRows.find((r) => String(r.id) === currId);
    if (!prevMeta || !currMeta) return null;

    const prevSeq = Number(prevMeta.scan_seq);
    const currSeq = Number(currMeta.scan_seq);
    const prevRoot = String(prevMeta.root);
    const currRoot = String(currMeta.root);

    const pAgg = await this.loadDirAggForDiff(prevSeq, prevRoot);
    const cAgg = await this.loadDirAggForDiff(currSeq, currRoot);

    const rootNorm = normalizeDirKey(currRoot);
    const allDirs = new Set<string>([...pAgg.dirSizes.keys(), ...cAgg.dirSizes.keys()]);
    const growing: DirDiffItem[] = [];
    const shrinking: DirDiffItem[] = [];

    for (const dir of allDirs) {
      if (normalizeDirKey(dir) === rootNorm) continue;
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
    const shrinkingWithDeleted = preferDeletedParents(shrinking, cAgg.existingDirs);

    const fileStatsCte = `
      WITH RECURSIVE
        p_dirs AS (
          SELECT dir_id, ?::VARCHAR AS path
          FROM scan_dirs WHERE scan_seq = ? AND parent_dir_id = -1
          UNION ALL
          SELECT d.dir_id, CASE WHEN p.path LIKE '%/' THEN p.path || d.name ELSE p.path || '/' || d.name END
          FROM scan_dirs d JOIN p_dirs p ON d.parent_dir_id = p.dir_id
          WHERE d.scan_seq = ?
        ),
        c_dirs AS (
          SELECT dir_id, ?::VARCHAR AS path
          FROM scan_dirs WHERE scan_seq = ? AND parent_dir_id = -1
          UNION ALL
          SELECT d.dir_id, CASE WHEN c.path LIKE '%/' THEN c.path || d.name ELSE c.path || '/' || d.name END
          FROM scan_dirs d JOIN c_dirs c ON d.parent_dir_id = c.dir_id
          WHERE d.scan_seq = ?
        ),
        p_files AS (
          SELECT d.path AS dir_path, f.name, f.size
          FROM scan_files f JOIN p_dirs d ON f.dir_id = d.dir_id
          WHERE f.scan_seq = ?
        ),
        c_files AS (
          SELECT d.path AS dir_path, f.name, f.size
          FROM scan_files f JOIN c_dirs d ON f.dir_id = d.dir_id
          WHERE f.scan_seq = ?
        )
    `;

    const bindCte = (stmt: Awaited<ReturnType<typeof this.conn.prepare>>) => {
      stmt.bindVarchar(1, prevRoot);
      stmt.bindInteger(2, prevSeq);
      stmt.bindInteger(3, prevSeq);
      stmt.bindVarchar(4, currRoot);
      stmt.bindInteger(5, currSeq);
      stmt.bindInteger(6, currSeq);
      stmt.bindInteger(7, prevSeq);
      stmt.bindInteger(8, currSeq);
    };

    const summaryStmt = await this.conn.prepare(`
      ${fileStatsCte}
      SELECT
        COUNT(*) FILTER (WHERE p.name IS NULL)::INTEGER AS added_count,
        COALESCE(SUM(c.size) FILTER (WHERE p.name IS NULL), 0)::DOUBLE AS added_bytes,
        COUNT(*) FILTER (WHERE c.name IS NULL)::INTEGER AS removed_count,
        COALESCE(SUM(p.size) FILTER (WHERE c.name IS NULL), 0)::DOUBLE AS removed_bytes
      FROM p_files p
      FULL OUTER JOIN c_files c
        ON p.dir_path = c.dir_path AND p.name = c.name
    `);
    bindCte(summaryStmt);
    const summaryRow = ((await summaryStmt.runAndReadAll()).getRowObjects()[0] ?? {}) as Record<string, unknown>;

    const topAddedStmt = await this.conn.prepare(`
      ${fileStatsCte}
      SELECT
        CASE WHEN c.dir_path LIKE '%/' THEN c.dir_path || c.name ELSE c.dir_path || '/' || c.name END AS path,
        c.name,
        c.size::DOUBLE AS size
      FROM c_files c
      ANTI JOIN p_files p ON p.dir_path = c.dir_path AND p.name = c.name
      ORDER BY c.size DESC
      LIMIT 10
    `);
    bindCte(topAddedStmt);
    const topAddedRows = (await topAddedStmt.runAndReadAll()).getRowObjects() as Record<string, unknown>[];
    const largestAddedFiles: FileDiffItem[] = topAddedRows.map((r) => ({
      path: String(r.path),
      name: String(r.name),
      size: Number(r.size ?? 0),
    }));

    return {
      prevBytes: pAgg.totalBytes,
      currBytes: cAgg.totalBytes,
      deltaBytes: cAgg.totalBytes - pAgg.totalBytes,
      prevFiles: pAgg.totalFiles,
      currFiles: cAgg.totalFiles,
      deltaFiles: cAgg.totalFiles - pAgg.totalFiles,
      addedFilesCount: Number(summaryRow.added_count ?? 0),
      addedBytes: Number(summaryRow.added_bytes ?? 0),
      removedFilesCount: Number(summaryRow.removed_count ?? 0),
      removedBytes: Number(summaryRow.removed_bytes ?? 0),
      growingDirs: growing.slice(0, 500),
      shrinkingDirs: shrinkingWithDeleted.slice(0, 500),
      largestAddedFiles,
    };
  }

  async deleteScan(id: string): Promise<boolean> {
    const check = await this.conn.prepare("SELECT scan_seq FROM scans WHERE id = ?");
    check.bindVarchar(1, id);
    const rows = (await check.runAndReadAll()).getRowObjects() as Record<string, unknown>[];
    if (rows.length === 0) return false;
    const scanSeq = Number(rows[0]!.scan_seq);

    await this.conn.run("BEGIN TRANSACTION");
    try {
      await this.deleteScanSeq(scanSeq);
      await this.conn.run("COMMIT");
    } catch (err) {
      await this.conn.run("ROLLBACK").catch(() => {});
      throw err;
    }
    await this.checkpoint();
    return true;
  }

  async getSchemaInfo(): Promise<DbTableInfo[]> {
    const tablesRes = await this.conn.runAndReadAll(
      "SELECT table_name, temporary FROM duckdb_tables() WHERE schema_name = 'main' ORDER BY table_name ASC",
    );
    const colsRes = await this.conn.runAndReadAll(
      "SELECT table_name, column_name, data_type, is_nullable FROM duckdb_columns() WHERE schema_name = 'main' ORDER BY table_name, column_index ASC",
    );

    let blockSize = 262144;
    try {
      const sizeRes = await this.conn.runAndReadAll("PRAGMA database_size");
      const bs = Number((sizeRes.getRowObjects()[0] as Record<string, unknown>)?.block_size ?? 0);
      if (bs > 0) blockSize = bs;
    } catch {
      /* ignore in :memory: */
    }

    const colsByTable = new Map<string, DbColumnInfo[]>();
    for (const row of colsRes.getRowObjects() as Record<string, unknown>[]) {
      const tName = String(row.table_name);
      const doc = TABLE_DOCS[tName];
      const colName = String(row.column_name);
      const list = colsByTable.get(tName) ?? [];
      list.push({
        name: colName,
        type: String(row.data_type),
        nullable: Boolean(row.is_nullable),
        pk: doc?.pks.has(colName) ?? false,
        descKey: doc?.cols[colName] ?? "",
      });
      colsByTable.set(tName, list);
    }

    const order = ["scans", "scan_dirs", "scan_files", "ext_dict", "scan_ext_stats", "entries"];
    const tableRows = (tablesRes.getRowObjects() as Record<string, unknown>[]).toSorted((a, b) => {
      const ia = order.indexOf(String(a.table_name));
      const ib = order.indexOf(String(b.table_name));
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    const out: DbTableInfo[] = [];
    for (const t of tableRows) {
      const name = String(t.table_name);
      const isTemp = Boolean(t.temporary);
      const tableRef = isTemp ? `temp.main."${name}"` : `"${name}"`;
      const countRes = await this.conn.runAndReadAll(`SELECT count(*) AS n FROM ${tableRef}`);
      const rowCount = Number((countRes.getRowObjects()[0] as Record<string, unknown>)?.n ?? 0);
      let estimatedBytes = 0;
      if (!isTemp && this.dbPath !== ":memory:") {
        try {
          const blkRes = await this.conn.runAndReadAll(
            `WITH blks AS (
               SELECT block_id AS bid FROM pragma_storage_info('${name}') WHERE block_id >= 0
               UNION
               SELECT unnest(additional_block_ids) AS bid FROM pragma_storage_info('${name}')
             )
             SELECT count(DISTINCT bid) AS n_blocks FROM blks WHERE bid >= 0`,
          );
          const nBlocks = Number((blkRes.getRowObjects()[0] as Record<string, unknown>)?.n_blocks ?? 0);
          estimatedBytes = nBlocks * blockSize;
        } catch {
          estimatedBytes = 0;
        }
      }
      const doc = TABLE_DOCS[name];
      out.push({
        name,
        titleKey: doc?.titleKey ?? name,
        descKey: doc?.descKey ?? "",
        rowCount,
        estimatedBytes,
        columns: colsByTable.get(name) ?? [],
      });
    }
    return out;
  }

  async deleteSubtree(path: string): Promise<number> {
    const stmt = await this.conn.prepare("DELETE FROM entries WHERE path = ? OR path LIKE ? || '/%'");
    stmt.bindVarchar(1, path);
    stmt.bindVarchar(2, path);
    await stmt.run();
    return this.count();
  }

  async count(): Promise<number> {
    const r = await this.conn.runAndReadAll("SELECT count(*) AS n FROM entries");
    return Number(r.getRowObjects()[0]?.n ?? 0);
  }

  async extStats() {
    const r = await this.conn.runAndReadAll(
      "SELECT ext, count(*) files, sum(size) bytes FROM entries WHERE NOT is_dir GROUP BY ext ORDER BY bytes DESC",
    );
    return r.getRowObjects().map((row: Record<string, unknown>) => ({
      ext: String(row.ext ?? ""),
      files: Number(row.files ?? 0),
      bytes: Number(row.bytes ?? 0),
    }));
  }

  async childrenOf(path: string): Promise<FsEntry[]> {
    const stmt = await this.conn.prepare(`SELECT ${SQL_COLS} FROM entries WHERE parent = ? ORDER BY size DESC`);
    stmt.bindVarchar(1, path);
    const r = await stmt.runAndReadAll();
    return rowsToEntries(r.getRowObjects());
  }

  async close(): Promise<void> {
    this.conn?.closeSync?.();
    this.db?.closeSync?.();
  }
}

class MemoryStore implements EntryStore {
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

export async function createEntryStore(dbPath: string = DEFAULT_DB_PATH): Promise<EntryStore> {
  try {
    const store = new DuckDbStore(dbPath);
    await store.init();
    return store;
  } catch (err) {
    // oxlint-disable-next-line no-console
    console.warn("[persist-tracker] DuckDB unavailable, using memory store:", err);
    const store = new MemoryStore();
    await store.init();
    return store;
  }
}
