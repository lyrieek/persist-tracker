import { unzipSync } from "fflate";
import { buildArchiveSnapshot, createBlobReader } from "../domain/archive";
import { isTarHeader, readTarEntries } from "../domain/archiveTar";
import { readZipEntries } from "../domain/archiveZip";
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

/**
 * Load a dropped file:
 * - `.json` snapshot
 * - `.zip` containing a `snapshot.json` (or single snapshot `.json`), otherwise parsed as a ZIP archive tree
 * - `.tar` archive parsed into a virtual directory tree
 */
export async function parseSnapshotFile(file: File): Promise<Snapshot> {
  const headBuf = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  const lowerName = file.name.toLowerCase();
  const isZip = lowerName.endsWith(".zip") || (headBuf[0] === 0x50 && headBuf[1] === 0x4b);

  if (isZip) {
    const entries = await readZipEntries(createBlobReader(file));
    const snapshotEntry =
      entries.find((e) => !e.isDir && /(?:^|\/)snapshot\.json$/i.test(e.path)) ??
      (entries.filter((e) => !e.isDir).length <= 3 ? entries.find((e) => !e.isDir && e.path.toLowerCase().endsWith(".json")) : undefined);

    if (snapshotEntry) {
      try {
        const fullBuf = new Uint8Array(await file.arrayBuffer());
        const files = unzipSync(fullBuf, {
          filter: (entry) => entry.name === snapshotEntry.path,
        });
        const matched = files[snapshotEntry.path];
        if (matched) {
          return parseSnapshotText(new TextDecoder().decode(matched));
        }
      } catch {
        // Not a valid persist-tracker snapshot JSON; fall through to archive view.
      }
    }

    return buildArchiveSnapshot(file.name, entries, { source: "static" });
  }

  const isTar = lowerName.endsWith(".tar") || isTarHeader(headBuf);
  if (isTar) {
    const entries = await readTarEntries(createBlobReader(file));
    return buildArchiveSnapshot(file.name, entries, { source: "static" });
  }

  return parseSnapshotText(await file.text());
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
