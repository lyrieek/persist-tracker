import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { formatBytes, formatCount, normalizePath } from "../src/domain/format";
import { BUILTIN_TAGS, computeTagStats, makeTagContext } from "../src/domain/tags";
import { buildTree } from "../src/domain/tree";
import type { FsEntry, Snapshot } from "../src/domain/types";
import { scanDirectory } from "./scan";
import type { EntryStore } from "./store";

export interface CliOptions {
  rootPath?: string;
  open: boolean;
  watchSec: number;
  prod: boolean;
  port: number;
  host: string;
  help: boolean;
  version: boolean;
  top?: number;
  json: boolean;
  noSave: boolean;
}

const DEFAULT_TOP_N = 15;

function parseArgValue(arg: string, argv: string[], index: number): { value: string | undefined; nextIndex: number } {
  const eq = arg.indexOf("=");
  if (eq !== -1) return { value: arg.slice(eq + 1), nextIndex: index };
  return { value: argv[index + 1], nextIndex: index + 1 };
}

function applyFlag(opts: CliOptions, arg: string, argv: string[], index: number): number {
  if (arg === "--help" || arg === "-h") opts.help = true;
  else if (arg === "--version" || arg === "-v") opts.version = true;
  else if (arg === "--open") opts.open = true;
  else if (arg === "--no-open") opts.open = false;
  else if (arg === "--prod") opts.prod = true;
  else if (arg === "--json") opts.json = true;
  else if (arg === "--summary") opts.top ??= DEFAULT_TOP_N;
  else if (arg === "--no-save") opts.noSave = true;
  else if (arg === "-p" || arg === "--port" || arg.startsWith("--port=")) {
    const { value, nextIndex } = parseArgValue(arg, argv, index);
    opts.port = Number(value) || opts.port;
    return nextIndex;
  } else if (arg === "--host" || arg.startsWith("--host=")) {
    const { value, nextIndex } = parseArgValue(arg, argv, index);
    if (value) opts.host = value;
    return nextIndex;
  } else if (arg === "--watch" || arg.startsWith("--watch=")) {
    const { value, nextIndex } = parseArgValue(arg, argv, index);
    opts.watchSec = Number(value) || 0;
    return nextIndex;
  } else if (arg === "--top" || arg.startsWith("--top=")) {
    const { value, nextIndex } = parseArgValue(arg, argv, index);
    opts.top = parsePositiveInt(value, DEFAULT_TOP_N);
    return nextIndex;
  }
  return index;
}

/** Parse CLI flags and optional positional scan root path. */
export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
  const opts: CliOptions = {
    open: env.PERSIST_TRACKER_OPEN === "1",
    watchSec: Number(env.PERSIST_TRACKER_WATCH) || 0,
    prod: false,
    port: Number(env.PORT ?? 8787) || 8787,
    host: env.HOST ?? "127.0.0.1",
    help: false,
    version: false,
    json: false,
    noSave: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("-") && !opts.rootPath) {
      opts.rootPath = a;
    } else {
      i = applyFlag(opts, a, argv, i);
    }
  }

  if (env.PERSIST_TRACKER_OPEN === "1") opts.open = true;
  if (env.PERSIST_TRACKER_NO_OPEN === "1") opts.open = false;
  return opts;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function readPackageVersion(pkgRoot: string): string {
  try {
    const raw = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")) as { version?: string };
    return raw.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function formatHelpText(version: string): string {
  return `persist-tracker v${version} — Local-first disk usage analyzer

Usage:
  persist-tracker [path] [options]

Options:
  -h, --help          Show this help message and exit
  -v, --version       Show version number and exit
  -p, --port <port>   Server port (default: 8787 or PORT env)
      --host <host>   Server host (default: 127.0.0.1 or HOST env)
      --open          Open browser automatically
      --no-open       Do not open browser automatically
      --watch <sec>   Re-scan every <sec> seconds
      --top [n]       Terminal-only mode: print top N items (default: 15) and exit
      --summary       Alias for --top 15
      --json          Terminal-only mode: print JSON summary and exit
      --no-save       Skip saving terminal scan to DuckDB history

Examples:
  persist-tracker                   Start web UI server
  persist-tracker D:\\project        Start web UI and scan D:\\project
  persist-tracker . --top 20        Print top 20 entries in terminal and exit
  persist-tracker . --json          Print JSON disk & tag summary and exit
`;
}

export interface TerminalSummary {
  root: string;
  totalBytes: number;
  files: number;
  dirs: number;
  skipped: number;
  durationMs: number;
  topChildren: { name: string; path: string; isDir: boolean; size: number; fileCount: number; pct: number }[];
  tags: { id: string; bytes: number; files: number; pct: number }[];
}

export function buildTerminalSummary(entries: FsEntry[], skipped: number, durationMs: number, topN: number): TerminalSummary {
  const tree = buildTree(entries);
  const totalBytes = tree.size;
  let files = 0;
  let dirs = 0;
  for (const e of entries) {
    if (e.isDir) dirs += 1;
    else files += 1;
  }

  const topChildren = tree.children.slice(0, topN).map((node) => ({
    name: node.entry.name || node.entry.path,
    path: node.entry.path,
    isDir: node.entry.isDir,
    size: node.size,
    fileCount: node.fileCount,
    pct: totalBytes > 0 ? Number(((node.size / totalBytes) * 100).toFixed(1)) : 0,
  }));

  const ctx = makeTagContext(BUILTIN_TAGS, {}, []);
  const tagStats = [...computeTagStats(entries, ctx).entries()]
    .filter(([, s]) => s.bytes > 0)
    .toSorted((a, b) => b[1].bytes - a[1].bytes)
    .map(([id, s]) => ({
      id,
      bytes: s.bytes,
      files: s.files,
      pct: totalBytes > 0 ? Number(((s.bytes / totalBytes) * 100).toFixed(1)) : 0,
    }));

  return {
    root: tree.entry.path,
    totalBytes,
    files,
    dirs,
    skipped,
    durationMs,
    topChildren,
    tags: tagStats,
  };
}

export function formatTerminalSummaryText(summary: TerminalSummary): string {
  const lines: string[] = [
    `Root:  ${summary.root}`,
    `Total: ${formatBytes(summary.totalBytes)} (${formatCount(summary.files)} files, ${formatCount(summary.dirs)} dirs, ${summary.skipped} skipped) in ${summary.durationMs}ms`,
    "",
    `Top ${summary.topChildren.length} entries:`,
  ];

  for (const item of summary.topChildren) {
    const kind = item.isDir ? "[dir] " : "[file]";
    const sizeCol = formatBytes(item.size).padStart(10);
    const pctCol = `${item.pct.toFixed(1)}%`.padStart(6);
    lines.push(`  ${sizeCol}  ${pctCol}  ${kind} ${item.name}`);
  }

  if (summary.tags.length > 0) {
    lines.push("", "Tags:");
    for (const tag of summary.tags.slice(0, 10)) {
      const sizeCol = formatBytes(tag.bytes).padStart(10);
      const pctCol = `${tag.pct.toFixed(1)}%`.padStart(6);
      lines.push(`  ${sizeCol}  ${pctCol}  ${tag.id.padEnd(18)} (${formatCount(tag.files)} files)`);
    }
  }

  return lines.join("\n");
}

export async function runTerminalCli(cli: CliOptions, store: EntryStore | null): Promise<number> {
  const target = resolve(cli.rootPath ?? process.cwd());
  if (!existsSync(target)) {
    process.stderr.write(`Error: path not found: ${target}\n`);
    return 1;
  }

  const startedAt = Date.now();
  const { entries, skipped } = await scanDirectory(target, () => {}, new AbortController().signal, {});
  const durationMs = Math.max(1, Date.now() - startedAt);
  const topN = cli.top ?? DEFAULT_TOP_N;
  const summary = buildTerminalSummary(entries, skipped, durationMs, topN);

  if (store && !cli.noSave && entries.length > 0) {
    const rootNorm = normalizePath(target);
    const snap: Snapshot = {
      format: "persist-tracker@1",
      id: `cli-${Date.now().toString(36)}`,
      label: rootNorm.slice(rootNorm.lastIndexOf("/") + 1) || rootNorm,
      root: rootNorm,
      generatedAt: Date.now(),
      source: "server",
      skipped: skipped || undefined,
      entries,
    };
    await store.replaceAll(entries).catch(() => {});
    await store.saveScan(snap, { durationMs }).catch(() => {});
  }

  if (cli.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatTerminalSummaryText(summary)}\n`);
  }
  return 0;
}
