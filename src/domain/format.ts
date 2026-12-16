const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/** Binary human-readable size, e.g. `1.42 GB`. */
export function formatBytes(bytes: number): string {
  const safeBytes = !Number.isFinite(bytes) || bytes < 0 ? 0 : bytes;
  if (safeBytes < 1024) return `${safeBytes} B`;
  let value = safeBytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(2).replace(/0$/, "");
  return `${text} ${UNITS[unit]}`;
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

export function ageDays(mtime: number, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - mtime) / 86_400_000));
}

/** Extension (lower-case, no dot) of a path's base name. */
export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return "";
  return name.slice(i + 1).toLowerCase();
}

/** Normalise any OS path to POSIX separators and strip trailing slashes. */
export function normalizePath(p: string): string {
  return p.replaceAll("\\", "/").replace(/\/+$/, "") || "/";
}

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : i === 0 ? "/" : path.slice(0, i);
}

export function baseName(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}

/** Deterministic hue-rotation fallback colour for unknown extensions/tags. */
export function hashColor(key: string): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.codePointAt(i) ?? 0;
    h = Math.imul(h, 16777619);
  }
  const hue = (((h >>> 0) % 360) + 360) % 360;
  return `hsl(${hue} 55% 52%)`;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * True when `child` is `root` itself or lives underneath it.
 * Case-insensitive (Windows paths), separator-normalised.
 * Used as the server-side whitelist for file operations.
 */
export function isPathInside(child: string, root: string): boolean {
  const c = normalizePath(child).toLowerCase();
  const r = normalizePath(root).toLowerCase();
  if (c === r) return true;
  const prefix = r.endsWith("/") ? r : `${r}/`;
  return c.startsWith(prefix);
}

/** True when path equals target or is inside target's subtree. */
export function isPathUnder(path: string, target: string): boolean {
  return isPathInside(path, target);
}
