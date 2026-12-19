// oxlint-disable no-console
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import trash from "trash";
import { isPathInside, normalizePath } from "../src/domain/format";
import { BUILTIN_TAGS, appendTagHistory, computeTagStats, makeTagContext } from "../src/domain/tags";
import type { FsEntry, ScanRatePoint, Snapshot, TagHistoryPoint } from "../src/domain/types";
import { listDisks } from "./disks";
import { scanTarget } from "./archive";
import { formatHelpText, parseCliArgs, readPackageVersion, runTerminalCli } from "./cli";
import type { ScanDirectoryOptions, ScanProgressEvent } from "./scan";
import { createEntryStore, type EntryStore } from "./store";

const gzipAsync = promisify(gzip);

const COMPACT_ENTRY_THRESHOLD = 50_000;
const COMPACT_MIN_FILE_BYTES = 512 * 1024;
const COMPACT_MAX_DIR_DEPTH = 4;

/**
 * Compact huge snapshots (>50k entries) before sending to the browser so
 * neither the network payload nor main-thread JSON parsing / tree building
 * stalls LCP/INP. Preserves all directories up to depth 4, all files >= 512 KB
 * with their ancestor chains, and rolls smaller files into per-directory
 * summary entries so total and directory byte counts remain exact.
 */
function compactSnapshotForBrowser(snap: Snapshot): Snapshot {
  if (snap.entries.length <= COMPACT_ENTRY_THRESHOLD) return snap;

  const dirByPath = new Map<string, FsEntry>();
  for (const e of snap.entries) {
    if (e.isDir) dirByPath.set(e.path, e);
  }

  const keptDirs = new Set<string>([snap.root]);
  for (const e of snap.entries) {
    if (e.isDir && e.depth <= COMPACT_MAX_DIR_DEPTH) {
      keptDirs.add(e.path);
    }
  }

  const keptFiles: FsEntry[] = [];
  for (const e of snap.entries) {
    if (e.isDir || e.size < COMPACT_MIN_FILE_BYTES) continue;
    keptFiles.push(e);
    let p = e.parent;
    while (p && !keptDirs.has(p)) {
      keptDirs.add(p);
      p = dirByPath.get(p)?.parent ?? "";
    }
  }

  const { smallBytesByDir, smallCountByDir } = rollupSmallFiles(snap, dirByPath, keptDirs);

  const result: FsEntry[] = [];
  for (const dirPath of keptDirs) {
    const dir = dirByPath.get(dirPath);
    if (dir) result.push(dir);
  }
  for (const f of keptFiles) {
    result.push(f);
  }
  for (const [dirPath, bytes] of smallBytesByDir) {
    if (bytes <= 0) continue;
    const dir = dirByPath.get(dirPath);
    const count = smallCountByDir.get(dirPath) ?? 0;
    result.push({
      path: dirPath.endsWith("/") ? `${dirPath}__small_files__` : `${dirPath}/__small_files__`,
      parent: dirPath,
      name: `(${count.toLocaleString()} small files)`,
      isDir: false,
      size: bytes,
      ext: "",
      mtime: dir?.mtime ?? 0,
      depth: (dir?.depth ?? 0) + 1,
    });
  }

  return { ...snap, entries: result };
}

function rollupSmallFiles(snap: Snapshot, dirByPath: Map<string, FsEntry>, keptDirs: Set<string>) {
  const smallBytesByDir = new Map<string, number>();
  const smallCountByDir = new Map<string, number>();
  for (const e of snap.entries) {
    if (e.isDir || e.size >= COMPACT_MIN_FILE_BYTES) continue;
    let p = e.parent || snap.root;
    while (p && !keptDirs.has(p)) {
      const parentDir = dirByPath.get(p)?.parent;
      if (!parentDir) {
        p = snap.root;
        break;
      }
      p = parentDir;
    }
    const targetDir = keptDirs.has(p) ? p : snap.root;
    smallBytesByDir.set(targetDir, (smallBytesByDir.get(targetDir) ?? 0) + e.size);
    smallCountByDir.set(targetDir, (smallCountByDir.get(targetDir) ?? 0) + 1);
  }
  return { smallBytesByDir, smallCountByDir };
}

async function sendJsonMaybeGzip(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<FastifyReply> {
  const json = JSON.stringify(payload);
  const accept = req.headers["accept-encoding"] ?? "";
  if (json.length > 16384 && accept.includes("gzip")) {
    const gz = await gzipAsync(json);
    return reply
      .header("Content-Type", "application/json; charset=utf-8")
      .header("Content-Encoding", "gzip")
      .header("Vary", "Accept-Encoding")
      .send(gz);
  }
  return reply.header("Content-Type", "application/json; charset=utf-8").send(json);
}

function findPackageRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}

const PKG_ROOT = findPackageRoot(import.meta.dirname);
const cli = parseCliArgs(process.argv.slice(2));
const isProd = cli.prod || process.env.NODE_ENV === "production";
const DATA_DIR = process.env.PERSIST_TRACKER_DATA_DIR
  ? resolve(process.env.PERSIST_TRACKER_DATA_DIR)
  : join(isProd ? homedir() : PKG_ROOT, ".persist-tracker");
const HISTORY_FILE = join(DATA_DIR, "server-tag-history.json");
const DB_FILE = join(DATA_DIR, "scans.duckdb");

interface Job {
  id: string;
  root: string;
  status: "running" | "done" | "error" | "cancelled";
  entries: FsEntry[];
  skipped: number;
  generatedAt: number;
  error?: string;
  abort: AbortController;
  listeners: Set<(msg: Record<string, unknown>) => void>;
}

const jobs = new Map<string, Job>();
/** Roots the fs whitelist accepts operations under. */
const allowedRoots = new Set<string>();
let store: EntryStore;
const watchSec = cli.watchSec;
let watchRoot: string | undefined;

function broadcast(job: Job, msg: Record<string, unknown>) {
  for (const fn of job.listeners) {
    try {
      fn(msg);
    } catch {
      /* listener gone */
    }
  }
}

function createJob(root: string, options: ScanDirectoryOptions): Job {
  const id = Math.random().toString(36).slice(2, 10);
  const job: Job = {
    id,
    root,
    status: "running",
    entries: [],
    skipped: 0,
    generatedAt: Date.now(),
    abort: new AbortController(),
    listeners: new Set(),
  };
  jobs.set(id, job);
  allowedRoots.add(normalizePath(resolve(root)).toLowerCase());
  void handleScan(job, options);
  return job;
}

async function handleScan(job: Job, options: ScanDirectoryOptions) {
  const startedAt = Date.now();
  let prevT = startedAt;
  let prevBytes = 0;
  let prevFiles = 0;
  const rawRateSamples: ScanRatePoint[] = [];

  try {
    const { entries, skipped } = await scanTarget(
      job.root,
      (p: ScanProgressEvent) => {
        const now = Date.now();
        const dt = Math.max(0.05, (now - prevT) / 1000);
        const files = p.files ?? p.found;
        const bps = Math.max(0, Math.round((p.bytes - prevBytes) / dt));
        const fps = Math.max(0, Math.round((files - prevFiles) / dt));
        rawRateSamples.push({ t: now - startedAt, bps, fps });
        prevT = now;
        prevBytes = p.bytes;
        prevFiles = files;

        broadcast(job, {
          type: "progress",
          found: p.found,
          bytes: p.bytes,
          currentPath: p.currentPath,
          dirs: p.dirs,
          files: p.files,
          skipped: p.skipped,
          windowExt: p.windowExt,
        });
      },
      job.abort.signal,
      options,
    );
    const durationMs = Math.max(1, Date.now() - startedAt);
    job.entries = entries;
    job.skipped = skipped;
    job.generatedAt = Date.now();
    job.status = job.abort.signal.aborted ? "cancelled" : "done";
    await store.replaceAll(entries).catch((e) => console.warn("[persist-tracker] store replace failed:", e));
    if (entries.length > 0) {
      await store
        .saveScan(toSnapshot(job), { durationMs, rateSamples: rawRateSamples })
        .catch((e) => console.warn("[persist-tracker] saveScan failed:", e));
    }
    if (job.status === "done" && watchSec > 0) {
      try {
        recordServerTagHistory(entries);
      } catch (e) {
        console.warn("[persist-tracker] watch history failed:", e);
      }
    }
    broadcast(job, {
      type: job.status === "done" ? "done" : "error",
      message: job.status === "cancelled" ? "cancelled" : undefined,
      count: entries.length,
      skipped,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    job.status = "error";
    job.error = message;
    broadcast(job, { type: "error", message });
  }
}

function toSnapshot(job: Job): Snapshot {
  const root = normalizePath(job.root);
  return {
    format: "persist-tracker@1",
    id: `scan-${job.id}`,
    label: root.slice(root.lastIndexOf("/") + 1) || root,
    root,
    generatedAt: job.generatedAt || Date.now(),
    source: "server",
    partial: job.status === "cancelled" || undefined,
    skipped: job.skipped || undefined,
    entries: job.entries,
  };
}

// ---- server-side tag watch history (persisted to disk) ----
type ServerHistory = Record<string, TagHistoryPoint[]>;

function readServerHistory(): ServerHistory {
  try {
    return JSON.parse(readFileSync(HISTORY_FILE, "utf8")) as ServerHistory;
  } catch {
    return {};
  }
}

function recordServerTagHistory(entries: FsEntry[]) {
  const ctx = makeTagContext(BUILTIN_TAGS, {}, []);
  const stats = computeTagStats(entries, ctx);
  const next = appendTagHistory(
    readServerHistory(),
    stats,
    BUILTIN_TAGS.map((d) => d.id),
    Date.now(),
  );
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(HISTORY_FILE, JSON.stringify(next, null, 2));
}

// ---- fs whitelist helpers ----
function resolveInsideRoots(input: string): string | null {
  let abs: string;
  try {
    abs = realpathSync(resolve(input));
  } catch {
    abs = resolve(input);
  }
  for (const root of allowedRoots) {
    if (isPathInside(abs, root)) return abs;
  }
  return null;
}

function openInManager(absPath: string, isDir: boolean) {
  const platform = process.platform;
  let cmd: string;
  let args: string[];
  if (platform === "win32") {
    cmd = "explorer.exe";
    args = isDir ? [absPath] : [`/select,${absPath}`];
  } else if (platform === "darwin") {
    cmd = "open";
    args = isDir ? [absPath] : ["-R", absPath];
  } else {
    cmd = "xdg-open";
    args = [isDir ? absPath : join(absPath, "..")];
  }
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", shell: false });
  child.unref();
}

function openBrowser(url: string) {
  try {
    const platform = process.platform;
    const [cmd, args] =
      platform === "win32"
        ? (["cmd", ["/c", "start", "", url]] as const)
        : platform === "darwin"
          ? (["open", [url]] as const)
          : (["xdg-open", [url]] as const);
    spawn(cmd, [...args], { detached: true, stdio: "ignore" }).unref();
  } catch {
    /* best effort */
  }
}

async function main() {
  if (cli.help) {
    process.stdout.write(formatHelpText(readPackageVersion(PKG_ROOT)));
    return;
  }
  if (cli.version) {
    process.stdout.write(`${readPackageVersion(PKG_ROOT)}\n`);
    return;
  }
  if (cli.top !== undefined || cli.json) {
    const termStore = cli.noSave ? null : await createEntryStore(DB_FILE);
    try {
      const code = await runTerminalCli(cli, termStore);
      if (code !== 0) process.exitCode = code;
    } finally {
      await termStore?.close?.();
    }
    return;
  }

  store = await createEntryStore(DB_FILE);
  const app = Fastify({ logger: false });

  if (isProd) {
    const clientDir = join(PKG_ROOT, "dist", "client");
    if (!existsSync(clientDir)) {
      throw new Error(`Missing production client build at ${clientDir}. Run 'pnpm build' first.`);
    }
    const { default: fastifyStatic } = await import("@fastify/static");
    await app.register(fastifyStatic, {
      root: clientDir,
      prefix: "/",
      wildcard: false,
    });
  } else {
    // Single-process integration: @fastify/vite runs the Vite dev server as
    // middleware in dev (HMR included).
    const { default: fastifyVite } = await import("@fastify/vite");
    await app.register(fastifyVite, {
      root: PKG_ROOT,
      dev: true,
      spa: true,
    });
  }

  app.get("/api/health", (_req, reply) =>
    reply.send({
      mode: "server",
      duckdb: store.mode === "duckdb",
      store: store.mode,
      watch: watchSec > 0,
      watchRoot: watchRoot ?? null,
    }),
  );

  app.get("/api/disks", async () => {
    const disks = await listDisks();
    return {
      disks,
      cwd: process.cwd(),
      home: homedir(),
    };
  });

  app.post<{
    Body: {
      path?: string;
      skipNames?: string[];
      skipPaths?: string[];
      maxDepth?: number;
      minFileSize?: number;
      skipHidden?: boolean;
      followSymlinks?: boolean;
      concurrency?: number;
    };
  }>("/api/scan", (req, reply) => {
    const path = req.body?.path?.trim();
    if (!path) return reply.code(400).send({ error: "missing path" });
    const job = createJob(path, {
      skipNames: new Set(req.body?.skipNames),
      skipPaths: new Set(req.body?.skipPaths),
      maxDepth: req.body?.maxDepth,
      minFileSize: req.body?.minFileSize,
      skipHidden: req.body?.skipHidden,
      followSymlinks: req.body?.followSymlinks,
      concurrency: req.body?.concurrency,
    });
    return reply.send({ jobId: job.id });
  });

  app.get<{ Params: { id: string } }>("/api/scan/:id/events", (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job) return reply.code(404).send({ error: "unknown job" });
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (msg: Record<string, unknown>) => {
      raw.write(`data: ${JSON.stringify(msg)}\n\n`);
    };
    send({ type: "progress", found: job.entries.length, bytes: 0, currentPath: job.root });
    const listener = (msg: Record<string, unknown>) => {
      send(msg);
      if (msg.type === "done" || msg.type === "error") raw.end();
    };
    job.listeners.add(listener);
    if (job.status === "done") {
      send({ type: "done", count: job.entries.length, skipped: job.skipped });
      raw.end();
    } else if (job.status === "cancelled") {
      send({ type: "error", message: "cancelled", count: job.entries.length, skipped: job.skipped });
      raw.end();
    } else if (job.status === "error") {
      send({ type: "error", message: job.error ?? "error" });
      raw.end();
    }
    req.raw.on("close", () => job.listeners.delete(listener));
    return reply;
  });

  app.post<{ Params: { id: string } }>("/api/scan/:id/cancel", (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job) return reply.code(404).send({ error: "unknown job" });
    job.abort.abort();
    return reply.send({ ok: true });
  });

  app.get<{ Params: { id: string }; Querystring: { full?: string } }>("/api/scan/:id/result", (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job) return reply.code(404).send({ error: "unknown job" });
    // Cancelled scans still yield their partial entries.
    if (job.status === "running") return reply.code(409).send({ error: "running" });
    if (job.status === "error") return reply.code(409).send({ error: "error", message: job.error });
    const snap = toSnapshot(job);
    const out = req.query.full === "1" ? snap : compactSnapshotForBrowser(snap);
    return sendJsonMaybeGzip(req, reply, out);
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/api/scan/:id/stats", async (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job) return reply.code(404).send({ error: "unknown job" });
    const [extStats, count] = await Promise.all([store.extStats(), store.count()]);
    const children = req.query.path ? await store.childrenOf(normalizePath(req.query.path)) : undefined;
    return { store: store.mode, count, extStats, children };
  });

  app.get("/api/scans", async () => {
    const scans = await store.listScans();
    return {
      mode: store.mode,
      dbPath: store.dbPath,
      dbSizeBytes: store.getDbSizeBytes(),
      scans,
    };
  });

  app.get<{ Querystring: { prev?: string; curr?: string } }>("/api/scans/diff", async (req, reply) => {
    const prevId = req.query.prev;
    const currId = req.query.curr;
    if (!prevId || !currId) {
      return reply.code(400).send({ error: "prev and curr query params are required" });
    }
    const diff = await store.diffScans(prevId, currId);
    if (!diff) return reply.code(404).send({ error: "scan not found" });
    return diff;
  });

  app.get<{ Params: { id: string }; Querystring: { full?: string } }>("/api/scans/:id", async (req, reply) => {
    const snap = await store.loadScan(req.params.id);
    if (!snap) return reply.code(404).send({ error: "not found" });
    allowedRoots.add(normalizePath(resolve(snap.root)).toLowerCase());
    const out = req.query.full === "1" ? snap : compactSnapshotForBrowser(snap);
    return sendJsonMaybeGzip(req, reply, out);
  });

  app.delete<{ Params: { id: string } }>("/api/scans/:id", async (req, reply) => {
    const ok = await store.deleteScan(req.params.id);
    if (!ok) return reply.code(404).send({ error: "not found" });
    return { ok: true };
  });

  app.get("/api/db/schema", async () => {
    const tables = await store.getSchemaInfo();
    return {
      mode: store.mode,
      dbPath: store.dbPath,
      dbSizeBytes: store.getDbSizeBytes(),
      tables,
    };
  });

  registerFsAndMiscRoutes(app, store, isProd);

  if (!isProd) {
    await app.vite.ready();
  }
  await app.listen({ port: cli.port, host: cli.host });
  const url = `http://${cli.host}:${cli.port}`;
  console.log(`[persist-tracker] server ${url} (store: ${store.mode})`);

  // CLI conveniences: initial scan of a positional path + optional browser open.
  let initialRoot: string | undefined;
  if (cli.rootPath) {
    initialRoot = resolve(cli.rootPath);
    if (existsSync(initialRoot)) {
      watchRoot = initialRoot;
      const job = createJob(initialRoot, {});
      console.log(`[persist-tracker] initial scan ${initialRoot} (job ${job.id})`);
    } else {
      console.warn(`[persist-tracker] path not found: ${initialRoot}`);
    }
  }
  if (watchSec > 0 && watchRoot) {
    console.log(`[persist-tracker] watch mode: re-scan every ${watchSec}s -> ${HISTORY_FILE}`);
    setInterval(() => {
      if (watchRoot) createJob(watchRoot, {});
    }, watchSec * 1000);
  }
  if (cli.open) openBrowser(url);
}

function registerFsAndMiscRoutes(app: FastifyInstance, entryStore: EntryStore, prodMode: boolean) {
  // ---- local file operations (whitelist: inside a scanned root) ----
  app.post<{ Body: { path?: string } }>("/api/fs/open", (req, reply) => {
    const p = req.body?.path;
    if (!p) return reply.code(400).send({ error: "missing path" });
    const abs = resolveInsideRoots(p);
    if (!abs) return reply.code(403).send({ error: "outside-root" });
    let isDir = false;
    try {
      isDir = statSync(abs).isDirectory();
    } catch {
      return reply.code(404).send({ error: "not-found" });
    }
    openInManager(abs, isDir);
    return reply.send({ ok: true });
  });

  app.post<{ Body: { path?: string } }>("/api/fs/trash", async (req, reply) => {
    const p = req.body?.path;
    if (!p) return reply.code(400).send({ error: "missing path" });
    const abs = resolveInsideRoots(p);
    if (!abs) return reply.code(403).send({ error: "outside-root" });
    // Never trash a scan root itself.
    if (allowedRoots.has(normalizePath(abs).toLowerCase())) {
      return reply.code(403).send({ error: "root-protected" });
    }
    if (!existsSync(abs)) {
      return reply.code(404).send({ error: "not-found" });
    }
    await trash(abs);
    const remaining = await entryStore.deleteSubtree(normalizePath(abs)).catch(() => -1);
    return { ok: true, remaining };
  });

  app.get("/api/watch/history", (_req, reply) => reply.send(readServerHistory()));

  // Unknown /api/* paths stay JSON 404s; everything else is the SPA shell.
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "not found" });
    }
    if (extname(req.url)) return reply.code(404).send({ error: "not found" });
    return prodMode ? reply.sendFile("index.html") : reply.html();
  });
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
