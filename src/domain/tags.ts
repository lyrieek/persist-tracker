import type { FsEntry, TagDef, TagDelta, TagHistoryPoint, TagRule, TagStats } from "./types";

/**
 * Built-in auto-tag vocabulary. Rules intentionally match path *segments*
 * for `name` so files inside `node_modules/` inherit the `deps` tag.
 * Colours are part of the identity of a tag and stay stable across skins;
 * skins restyle the chrome, not the data semantics.
 */
export const BUILTIN_TAGS: TagDef[] = [
  {
    id: "video",
    name: "Video",
    nameKey: "tags.video",
    color: "#f43f5e",
    builtin: true,
    priority: 30,
    rule: { kind: "ext", exts: ["mp4", "mkv", "avi", "mov", "webm", "m4v", "wmv", "flv", "mpg", "mpeg", "ts", "m2ts"] },
  },
  {
    id: "audio",
    name: "Audio",
    nameKey: "tags.audio",
    color: "#fb923c",
    builtin: true,
    priority: 31,
    rule: { kind: "ext", exts: ["mp3", "flac", "wav", "ogg", "m4a", "aac", "opus", "aiff"] },
  },
  {
    id: "image",
    name: "Image",
    nameKey: "tags.image",
    color: "#facc15",
    builtin: true,
    priority: 32,
    rule: { kind: "ext", exts: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "heic", "avif", "tiff"] },
  },
  {
    id: "archive",
    name: "Archive",
    nameKey: "tags.archive",
    color: "#a3e635",
    builtin: true,
    priority: 33,
    rule: { kind: "ext", exts: ["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "zst", "iso", "dmg", "cab"] },
  },
  {
    id: "code",
    name: "Code",
    nameKey: "tags.code",
    color: "#38bdf8",
    builtin: true,
    priority: 34,
    rule: {
      kind: "ext",
      exts: [
        "ts",
        "tsx",
        "js",
        "jsx",
        "mjs",
        "cjs",
        "py",
        "rs",
        "go",
        "java",
        "kt",
        "c",
        "h",
        "cpp",
        "hpp",
        "cs",
        "rb",
        "php",
        "swift",
        "scala",
        "sh",
        "ps1",
        "vue",
        "svelte",
        "css",
        "scss",
        "html",
        "json",
        "yaml",
        "yml",
        "toml",
        "xml",
        "sql",
        "lua",
        "pl",
        "r",
        "jl",
      ],
    },
  },
  {
    id: "document",
    name: "Document",
    nameKey: "tags.document",
    color: "#e2e8f0",
    builtin: true,
    priority: 35,
    rule: { kind: "ext", exts: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "md", "txt", "rtf", "odt", "epub", "mobi"] },
  },
  {
    id: "executable",
    name: "Executable",
    nameKey: "tags.executable",
    color: "#c084fc",
    builtin: true,
    priority: 36,
    rule: { kind: "ext", exts: ["exe", "msi", "deb", "rpm", "apk", "appimage", "com", "bat", "cmd", "elf", "so", "dll", "dylib"] },
  },
  {
    id: "database",
    name: "Database",
    nameKey: "tags.database",
    color: "#2dd4bf",
    builtin: true,
    priority: 37,
    rule: { kind: "ext", exts: ["db", "sqlite", "sqlite3", "duckdb", "parquet", "mdb", "leveldb"] },
  },
  {
    id: "deps",
    name: "Dependencies",
    nameKey: "tags.deps",
    color: "#f97316",
    builtin: true,
    priority: 5,
    rule: { kind: "name", names: ["node_modules", ".pnpm-store", "venv", ".venv", "__pycache__", "vendor", "Pods"] },
  },
  {
    id: "build-output",
    name: "Build output",
    nameKey: "tags.buildOutput",
    color: "#94a3b8",
    builtin: true,
    priority: 6,
    rule: { kind: "name", names: ["dist", "build", "target", "out", ".next", ".nuxt", ".output", "bin", "obj", ".gradle"] },
  },
  {
    id: "cache",
    name: "Cache",
    nameKey: "tags.cache",
    color: "#f9a8d4",
    builtin: true,
    priority: 7,
    rule: { kind: "name", names: [".cache", "cache", ".npm", ".yarn", ".pnpm", ".m2", ".cargo", ".rustup", "Caches"] },
  },
  {
    id: "vcs",
    name: "Version control",
    nameKey: "tags.vcs",
    color: "#818cf8",
    builtin: true,
    priority: 8,
    rule: { kind: "name", names: [".git", ".hg", ".svn", ".idea"] },
  },
  {
    id: "log",
    name: "Log",
    nameKey: "tags.log",
    color: "#64748b",
    builtin: true,
    priority: 15,
    rule: { kind: "ext", exts: ["log"] },
  },
  {
    id: "temp",
    name: "Temp",
    nameKey: "tags.temp",
    color: "#fda4af",
    builtin: true,
    priority: 9,
    rule: { kind: "nameContains", substrings: ["tmp", "temp", ".part", "~"] },
  },
  {
    id: "large",
    name: "Large file",
    nameKey: "tags.large",
    color: "#ef4444",
    builtin: true,
    priority: 20,
    rule: { kind: "sizeGte", bytes: 100 * 1024 * 1024 },
  },
  {
    id: "stale",
    name: "Stale (1y+)",
    nameKey: "tags.stale",
    color: "#a8a29e",
    builtin: true,
    priority: 21,
    rule: { kind: "ageGteDays", days: 365 },
  },
];

const DAY_MS = 86_400_000;

/** Case-insensitive path segments, e.g. `a/B.ts` -> `['a', 'b.ts']`. */
function segments(path: string): string[] {
  return path.toLowerCase().split("/").filter(Boolean);
}

export function ruleMatches(rule: TagRule, entry: FsEntry, now: number): boolean {
  switch (rule.kind) {
    case "ext":
      return !entry.isDir && rule.exts.includes(entry.ext);
    case "name": {
      const names = new Set(rule.names.map((n) => n.toLowerCase()));
      return segments(entry.path).some((s) => names.has(s));
    }
    case "nameContains": {
      const name = entry.name.toLowerCase();
      return rule.substrings.some((s) => name.includes(s.toLowerCase()));
    }
    case "pathContains": {
      const path = entry.path.toLowerCase();
      return rule.substrings.some((s) => path.includes(s.toLowerCase()));
    }
    case "sizeGte":
      return !entry.isDir && entry.size >= rule.bytes;
    case "ageGteDays":
      return now - entry.mtime >= rule.days * DAY_MS;
    case "regex": {
      try {
        return new RegExp(rule.pattern, "i").test(entry.path);
      } catch {
        return false;
      }
    }
  }
}

export interface TagContext {
  defs: TagDef[];
  manual: Record<string, string[]>;
  ignored: ReadonlySet<string>;
  now: number;
}

export function makeTagContext(defs: TagDef[], manual: Record<string, string[]>, ignored: Iterable<string>, now: number = Date.now()): TagContext {
  return { defs, manual, ignored: new Set(ignored), now };
}

function sortByPriority(ids: Iterable<string>, defs: TagDef[]): string[] {
  const prio = new Map(defs.map((d) => [d.id, d.priority]));
  return [...ids].toSorted((a, b) => (prio.get(a) ?? 999) - (prio.get(b) ?? 999));
}

/**
 * All tags of one entry: manual tags first (explicit user intent wins),
 * then auto matches from enabled rules, minus ignored tags.
 * Manual tags inherit downwards: tagging a directory tags its subtree.
 * The returned order is the colouring priority order.
 */
export function tagsOf(entry: FsEntry, ctx: TagContext): string[] {
  const found = new Set<string>();
  for (let p: string | undefined = entry.path; p;) {
    for (const id of ctx.manual[p] ?? []) {
      if (!ctx.ignored.has(id)) found.add(id);
    }
    const i = p.lastIndexOf("/");
    p = i > 0 ? p.slice(0, i) : i === 0 ? undefined : undefined;
    if (p === entry.path) break;
  }
  for (const def of ctx.defs) {
    if (ctx.ignored.has(def.id)) continue;
    if (ruleMatches(def.rule, entry, ctx.now)) found.add(def.id);
  }
  return sortByPriority(found, ctx.defs);
}

/** Aggregate per-tag stats over a flat entry list (files drive bytes). */
export function computeTagStats(entries: FsEntry[], ctx: TagContext): Map<string, TagStats> {
  const stats = new Map<string, TagStats>();
  const ensure = (id: string): TagStats => {
    let s = stats.get(id);
    if (!s) {
      s = { tagId: id, files: 0, bytes: 0, dirs: 0 };
      stats.set(id, s);
    }
    return s;
  };
  for (const entry of entries) {
    for (const id of tagsOf(entry, ctx)) {
      const s = ensure(id);
      if (entry.isDir) s.dirs += 1;
      else {
        s.files += 1;
        s.bytes += entry.size;
      }
    }
  }
  return stats;
}

/** Change of every watched tag between two snapshots. */
export function diffTagStats(prev: ReadonlyMap<string, TagStats>, curr: ReadonlyMap<string, TagStats>, tagIds: Iterable<string>): TagDelta[] {
  const out: TagDelta[] = [];
  for (const id of tagIds) {
    const c = curr.get(id);
    const p = prev.get(id);
    const bytes = c?.bytes ?? 0;
    const files = c?.files ?? 0;
    const prevBytes = p?.bytes ?? 0;
    const prevFiles = p?.files ?? 0;
    out.push({
      tagId: id,
      bytes,
      files,
      prevBytes,
      prevFiles,
      deltaBytes: bytes - prevBytes,
      deltaFiles: files - prevFiles,
      deltaPct: prevBytes > 0 ? (bytes - prevBytes) / prevBytes : null,
    });
  }
  return out.toSorted((a, b) => Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes));
}

export const MAX_HISTORY_POINTS = 200;

/**
 * Append the current stats of watched tags to the persistent history.
 * Returns a new record (input not mutated).
 */
export function appendTagHistory(
  history: Record<string, TagHistoryPoint[]>,
  stats: ReadonlyMap<string, TagStats>,
  watched: Iterable<string>,
  ts: number,
): Record<string, TagHistoryPoint[]> {
  const next: Record<string, TagHistoryPoint[]> = { ...history };
  for (const id of watched) {
    const s = stats.get(id);
    const point: TagHistoryPoint = { ts, bytes: s?.bytes ?? 0, files: s?.files ?? 0 };
    const series = [...(next[id] ?? []), point].slice(-MAX_HISTORY_POINTS);
    next[id] = series;
  }
  return next;
}

/** Human-readable rule description for the tag table (raw, non-localised fallback). */
export function describeRule(rule: TagRule): string {
  switch (rule.kind) {
    case "ext":
      return `.${rule.exts.slice(0, 6).join(" .")}${rule.exts.length > 6 ? " …" : ""}`;
    case "name":
      return rule.names.slice(0, 4).join(", ") + (rule.names.length > 4 ? " …" : "");
    case "nameContains":
      return `name ∋ ${rule.substrings.join(", ")}`;
    case "pathContains":
      return `path ∋ ${rule.substrings.join(", ")}`;
    case "sizeGte":
      return `≥ ${rule.bytes} B`;
    case "ageGteDays":
      return `≥ ${rule.days}d old`;
    case "regex":
      return `/${rule.pattern}/`;
  }
}
