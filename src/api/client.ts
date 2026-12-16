import type { ScanRatePoint, Snapshot } from "../domain/types";
import type { SnapshotDiff } from "../domain/diff";
import type { ScanProgress } from "../state/store";

/**
 * Compile-time mode gate. Vite replaces `__STATIC_MODE__` with a boolean
 * literal at build time, so in `--mode static` builds every function below
 * is dead-code eliminated and the shipped bundle contains no scan/fetch
 * path at all — it can be hosted on any static file server.
 */
export const STATIC_MODE: boolean = typeof __STATIC_MODE__ !== "undefined" ? __STATIC_MODE__ : false;

export interface Health {
  mode: "server";
  duckdb: boolean;
  watch?: boolean;
  watchRoot?: string | null;
}

export async function fetchHealth(): Promise<Health | null> {
  if (STATIC_MODE) return null;
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return null;
    return (await res.json()) as Health;
  } catch {
    return null;
  }
}

export type DriveKind = "fixed" | "removable" | "network" | "cdrom" | "ram" | "unknown";

export interface DiskInfo {
  path: string;
  name: string;
  label: string;
  fsType: string;
  driveType: DriveKind;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
}

export interface DiskListResponse {
  disks: DiskInfo[];
  cwd: string;
  home: string;
}

export async function fetchDisks(): Promise<DiskListResponse> {
  if (STATIC_MODE) {
    throw new Error("Disk listing is unavailable in static mode");
  }
  const res = await fetch("/api/disks");
  if (!res.ok) {
    throw new Error(`disk list failed (${res.status})`);
  }
  return (await res.json()) as DiskListResponse;
}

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

export interface ScanHistoryResponse {
  mode: "duckdb" | "memory";
  dbPath: string | null;
  dbSizeBytes: number | null;
  scans: ScanRecord[];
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

export interface DbSchemaResponse {
  mode: "duckdb" | "memory";
  dbPath: string | null;
  dbSizeBytes: number | null;
  tables: DbTableInfo[];
}

export async function fetchDbSchema(): Promise<DbSchemaResponse> {
  if (STATIC_MODE) {
    throw new Error("DB schema is unavailable in static mode");
  }
  const res = await fetch("/api/db/schema");
  if (!res.ok) {
    throw new Error(`db schema failed (${res.status})`);
  }
  return (await res.json()) as DbSchemaResponse;
}

export async function fetchScanHistory(): Promise<ScanHistoryResponse> {
  if (STATIC_MODE) {
    throw new Error("Scan history is unavailable in static mode");
  }
  const res = await fetch("/api/scans");
  if (!res.ok) {
    throw new Error(`scan history failed (${res.status})`);
  }
  return (await res.json()) as ScanHistoryResponse;
}

export async function loadSavedScan(id: string): Promise<Snapshot> {
  if (STATIC_MODE) {
    throw new Error("Scan history is unavailable in static mode");
  }
  const res = await fetch(`/api/scans/${encodeURIComponent(id)}`);
  if (!res.ok) {
    throw new Error(`load scan failed (${res.status})`);
  }
  return (await res.json()) as Snapshot;
}

export async function fetchScanDiff(prevId: string, currId: string): Promise<SnapshotDiff> {
  if (STATIC_MODE) {
    throw new Error("Scan history is unavailable in static mode");
  }
  const params = new URLSearchParams({ prev: prevId, curr: currId });
  const res = await fetch(`/api/scans/diff?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`diff scans failed (${res.status})`);
  }
  return (await res.json()) as SnapshotDiff;
}

export async function deleteSavedScan(id: string): Promise<void> {
  if (STATIC_MODE) {
    throw new Error("Scan history is unavailable in static mode");
  }
  const res = await fetch(`/api/scans/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`delete scan failed (${res.status})`);
  }
}

export interface ScanHandle {
  jobId: string;
  cancel: () => Promise<void>;
  done: Promise<Snapshot>;
}

/**
 * Server-mode scan over SSE: POST /api/scan -> jobId, stream progress from
 * /api/scan/:id/events, then fetch the materialised snapshot.
 */
export interface ScanOptions {
  /** Directory base-names to skip entirely during the scan. */
  skipNames?: string[];
  /** Directory paths to skip entirely during the scan. */
  skipPaths?: string[];
  /** Maximum directory depth to descend (0 = unlimited). */
  maxDepth?: number;
  /** Minimum file size in bytes to include (0 = all). */
  minFileSize?: number;
  /** Skip hidden dot-entries and system hidden dirs. */
  skipHidden?: boolean;
  /** Follow symbolic links with cycle detection. */
  followSymlinks?: boolean;
  /** Worker concurrency (1..32). */
  concurrency?: number;
}

export function startServerScan(path: string, onProgress: (p: ScanProgress) => void, options: ScanOptions = {}): ScanHandle {
  if (STATIC_MODE) {
    throw new Error("Scan is unavailable in static mode");
  }
  let jobId = "";
  let events: EventSource | null = null;
  let cancelled = false;

  const fetchResult = async (): Promise<Snapshot> => {
    const r = await fetch(`/api/scan/${jobId}/result`);
    if (!r.ok) throw new Error(`result fetch failed (${r.status})`);
    return r.json() as Promise<Snapshot>;
  };

  const done = (async (): Promise<Snapshot> => {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path,
        skipNames: options.skipNames ?? [],
        skipPaths: options.skipPaths ?? [],
        maxDepth: options.maxDepth ?? 0,
        minFileSize: options.minFileSize ?? 0,
        skipHidden: options.skipHidden ?? false,
        followSymlinks: options.followSymlinks ?? false,
        concurrency: options.concurrency ?? 16,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`scan start failed (${res.status}) ${body}`);
    }
    const data = (await res.json()) as { jobId: string };
    jobId = data.jobId;

    const snapshot = await new Promise<Snapshot>((resolveRaw, rejectRaw) => {
      let settled = false;
      const resolvePromise = (v: Snapshot) => {
        if (!settled) {
          settled = true;
          resolveRaw(v);
        }
      };
      const rejectPromise = (e: unknown) => {
        if (!settled) {
          settled = true;
          rejectRaw(e);
        }
      };
      events = new EventSource(`/api/scan/${jobId}/events`);
      events.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(ev.data) as
            | {
                type: "progress";
                found: number;
                bytes: number;
                currentPath: string;
                dirs?: number;
                files?: number;
                skipped?: number;
                windowExt?: string;
              }
            | { type: "done" }
            | { type: "error"; message: string };
          if (msg.type === "progress") {
            onProgress({
              found: msg.found,
              bytes: msg.bytes,
              currentPath: msg.currentPath,
              dirs: msg.dirs,
              files: msg.files,
              skipped: msg.skipped,
              windowExt: msg.windowExt,
            });
          } else if (msg.type === "error") {
            events?.close();
            if (msg.message === "cancelled" || cancelled) {
              // Keep the partial result instead of discarding the scan.
              void fetchResult().then(resolvePromise, () => rejectPromise(new Error("cancelled")));
            } else {
              rejectPromise(new Error(msg.message));
            }
          } else if (msg.type === "done") {
            events?.close();
            void fetchResult().then(resolvePromise, rejectPromise);
          }
        } catch {
          /* keep-alive comment lines etc. */
        }
      });
      events.addEventListener("error", () => {
        events?.close();
        if (cancelled) {
          // Stream ended after cancellation: fall back to the partial result.
          void fetchResult().then(resolvePromise, () => rejectPromise(new Error("cancelled")));
        } else {
          rejectPromise(new Error("scan event stream closed unexpectedly"));
        }
      });
    });
    return snapshot;
  })();

  return {
    get jobId() {
      return jobId;
    },
    cancel: async () => {
      cancelled = true;
      if (jobId) {
        await fetch(`/api/scan/${jobId}/cancel`, { method: "POST" }).catch(() => {});
      }
    },
    done,
  };
}

/** Error carrying the server's machine-readable code (e.g. 'outside-root'). */
export class FsApiError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "FsApiError";
    this.code = code;
  }
}

async function postFs(path: string, endpoint: string): Promise<void> {
  if (STATIC_MODE) throw new FsApiError("static-unavailable");
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new FsApiError(body.error ?? `http-${res.status}`);
  }
}

/**
 * Reveal/open a local path in the OS file manager (server mode only).
 * Endpoint literals sit behind the STATIC_MODE compile-time flag so they
 * are eliminated from static bundles entirely.
 */
export async function openInExplorer(path: string): Promise<void> {
  await postFs(path, STATIC_MODE ? "" : "/api/fs/open");
}

/** Move a local path to the OS recycle bin (server mode only). */
export async function trashPath(path: string): Promise<void> {
  await postFs(path, STATIC_MODE ? "" : "/api/fs/trash");
}
