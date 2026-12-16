import { unzipSync } from "fflate";
import { normalizePath, parentOf, baseName, extOf } from "../domain/format";
import type { FsEntry, Snapshot } from "../domain/types";

function normalizeEntry(raw: Partial<FsEntry>, index: number): FsEntry {
  const path = normalizePath(String(raw.path ?? `entry-${index}`));
  const parent = raw.parent ? normalizePath(String(raw.parent)) : parentOf(path);
  const name = String(raw.name ?? baseName(path));
  const depth = typeof raw.depth === "number" ? raw.depth : Math.max(0, path.split("/").filter(Boolean).length - 1);
  return {
    path,
    parent,
    name,
    isDir: Boolean(raw.isDir),
    size: Math.max(0, Number(raw.size ?? 0) || 0),
    ext: String(raw.ext ?? extOf(name)).toLowerCase(),
    mtime: Number(raw.mtime ?? 0) || 0,
    depth,
  };
}

/** Parse + validate snapshot JSON text. Throws on anything unrecognisable. */
export function parseSnapshotText(text: string): Snapshot {
  const data = JSON.parse(text) as Record<string, unknown>;
  const rawEntries = data.entries;
  if (!Array.isArray(rawEntries)) {
    throw new TypeError("missing entries[]");
  }
  const entries = rawEntries.map((e, i) => normalizeEntry(e as Partial<FsEntry>, i));
  const root = data.root ? normalizePath(String(data.root)) : (entries[0]?.path ?? "/");
  const rootEntry = entries.find((e) => e.depth === 0) ?? entries.find((e) => e.path === root);
  if (rootEntry) rootEntry.depth = 0;
  return {
    format: "persist-tracker@1",
    id: String(data.id ?? `imported-${Date.now()}`),
    label: String(data.label ?? baseName(root)),
    root,
    generatedAt: Number(data.generatedAt ?? Date.now()) || Date.now(),
    source: (data.source as Snapshot["source"]) ?? "static",
    entries,
    manualTags: (data.manualTags as Record<string, string[]>) ?? undefined,
  };
}

/** Load a dropped file: `.json` snapshot, or `.zip` containing one. */
export async function parseSnapshotFile(file: File): Promise<Snapshot> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isZip = file.name.toLowerCase().endsWith(".zip") || (buf[0] === 0x50 && buf[1] === 0x4b); // PK
  if (isZip) {
    const files = unzipSync(buf);
    const names = Object.keys(files);
    const pick = names.find((n) => /(?:^|\/)snapshot\.json$/i.test(n)) ?? names.find((n) => n.toLowerCase().endsWith(".json"));
    if (!pick) throw new Error("zip contains no .json snapshot");
    const text = new TextDecoder().decode(files[pick]);
    return parseSnapshotText(text);
  }
  return parseSnapshotText(new TextDecoder().decode(buf));
}

export function serializeSnapshot(snapshot: Snapshot): string {
  return JSON.stringify(snapshot);
}

/** Trigger a browser download of the current snapshot (static-mode export). */
export function downloadSnapshot(snapshot: Snapshot): void {
  const blob = new Blob([serializeSnapshot(snapshot)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `persist-tracker-${snapshot.label.replaceAll(/[^\w.-]+/g, "_")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
