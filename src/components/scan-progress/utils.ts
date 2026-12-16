export const COLS = 20;
export const MB = 1024 * 1024;
export const GB = 1024 * MB;

export type GridUnitScale = 10485760 | 104857600 | 1073741824; // 10MB | 100MB | 1GB

export type FileCategory = "media" | "code" | "archive" | "docs" | "binary" | "other";

export interface ProgressCheckpoint {
  bytes: number;
  ext: string;
  category: FileCategory;
  path: string;
}

export interface RateSample {
  t: number;
  bytes: number;
  files: number;
}

const MEDIA_EXTS = new Set([
  "mp4",
  "mkv",
  "avi",
  "mov",
  "webm",
  "flv",
  "wmv",
  "m4v",
  "mp3",
  "flac",
  "wav",
  "aac",
  "ogg",
  "m4a",
  "opus",
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "svg",
  "bmp",
  "heic",
  "raw",
  "psd",
  "ico",
]);

const CODE_EXTS = new Set([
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
  "c",
  "cpp",
  "cc",
  "h",
  "hpp",
  "cs",
  "rb",
  "php",
  "swift",
  "kt",
  "json",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "css",
  "scss",
  "md",
  "sql",
  "sh",
  "ps1",
]);

const ARCHIVE_EXTS = new Set(["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "zst", "iso", "dmg", "img", "cab"]);

const DOCS_EXTS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "csv",
  "rtf",
  "epub",
  "parquet",
  "duckdb",
  "db",
  "sqlite",
  "log",
]);

const BINARY_EXTS = new Set(["exe", "dll", "so", "dylib", "bin", "msi", "pkg", "deb", "rpm", "apk", "wasm", "node", "o", "a"]);

/** Map a file extension to a coarse visual category for the scan block grid. */
export function classifyExt(ext?: string): FileCategory {
  if (!ext || ext === "(none)") return "other";
  const clean = ext.startsWith(".") ? ext.slice(1).toLowerCase() : ext.toLowerCase();
  if (MEDIA_EXTS.has(clean)) return "media";
  if (CODE_EXTS.has(clean)) return "code";
  if (ARCHIVE_EXTS.has(clean)) return "archive";
  if (DOCS_EXTS.has(clean)) return "docs";
  if (BINARY_EXTS.has(clean)) return "binary";
  return "other";
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatRate(bytesPerSec: number): string {
  if (bytesPerSec >= GB) return `${(bytesPerSec / GB).toFixed(1)} GB/s`;
  if (bytesPerSec >= MB) return `${(bytesPerSec / MB).toFixed(1)} MB/s`;
  if (bytesPerSec >= 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytesPerSec)} B/s`;
}

export function formatRulerBytes(bytes: number): string {
  if (bytes === 0) return "0 GB";
  if (bytes >= GB) {
    const g = bytes / GB;
    return `${Number.isInteger(g) ? g : g.toFixed(1)} GB`;
  }
  const m = bytes / MB;
  return `${Math.round(m)} MB`;
}

export function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function lookupCellMeta(checkpoints: ProgressCheckpoint[], cellIdx: number, unitBytes: number): ProgressCheckpoint | null {
  if (checkpoints.length === 0) return null;
  const targetByte = cellIdx * unitBytes + unitBytes * 0.5;
  let lo = 0;
  let hi = checkpoints.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (checkpoints[mid]!.bytes < targetByte) lo = mid + 1;
    else hi = mid;
  }
  return checkpoints[lo] ?? checkpoints.at(-1) ?? null;
}
