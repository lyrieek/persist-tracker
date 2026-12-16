/** Flat file-system entry — the unit every snapshot is made of. */
export interface FsEntry {
  /** Normalised POSIX-style path, e.g. `C:/Users/a/project/src/index.ts`. */
  path: string;
  /** Parent path ('' for the root). */
  parent: string;
  /** Base name, e.g. `index.ts`. */
  name: string;
  isDir: boolean;
  /** File size in bytes. Directories carry 0 — sizes are aggregated from files. */
  size: number;
  /** Lower-case extension without dot ('' when none). */
  ext: string;
  /** Last-modified time, epoch milliseconds. */
  mtime: number;
  /** Depth relative to the snapshot root (root = 0). */
  depth: number;
}

export type SnapshotSource = "server" | "static";

/**
 * A portable scan result. This is the ONLY thing the static build consumes:
 * server-mode scans can be exported as JSON (optionally zipped) and opened
 * in a statically hosted page with no backend at all.
 */
export interface Snapshot {
  format: "persist-tracker@1";
  id: string;
  label: string;
  root: string;
  generatedAt: number;
  source: SnapshotSource;
  /** True when this is a partial result (scan cancelled mid-way). */
  partial?: boolean;
  /** Entries skipped during the scan (symlinks, unreadable, excluded names). */
  skipped?: number;
  entries: FsEntry[];
  /** Manual tags keyed by entry path — travels with the snapshot. */
  manualTags?: Record<string, string[]>;
}

/** Declarative auto-tagging rule. Evaluated against every entry. */
export interface ScanRatePoint {
  /** Milliseconds elapsed since scan start */
  t: number;
  /** Throughput in bytes/sec */
  bps: number;
  /** File discovery rate in files/sec */
  fps: number;
}

export type TagRule =
  | { kind: "ext"; exts: string[] }
  | { kind: "name"; names: string[] }
  | { kind: "nameContains"; substrings: string[] }
  | { kind: "pathContains"; substrings: string[] }
  | { kind: "sizeGte"; bytes: number }
  | { kind: "ageGteDays"; days: number }
  | { kind: "regex"; pattern: string };

export interface TagDef {
  id: string;
  /** Literal display name (used for custom tags). */
  name: string;
  /** i18n key for built-in tags, e.g. `tags.video`. */
  nameKey?: string;
  color: string;
  builtin: boolean;
  rule: TagRule;
  /** Lower wins when a node gets several tags (colouring priority). */
  priority: number;
}

export interface TagStats {
  tagId: string;
  files: number;
  bytes: number;
  dirs: number;
}

export interface TagHistoryPoint {
  ts: number;
  bytes: number;
  files: number;
}

export interface TagDelta {
  tagId: string;
  bytes: number;
  files: number;
  prevBytes: number;
  prevFiles: number;
  deltaBytes: number;
  deltaFiles: number;
  /** deltaBytes / prevBytes, null when prevBytes is 0. */
  deltaPct: number | null;
}
