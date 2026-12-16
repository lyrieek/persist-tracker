import { baseName, extOf, parentOf } from "./format";
import type { FsEntry, Snapshot } from "./types";

export interface TreeNode {
  entry: FsEntry;
  /** Aggregated size (files: own size; dirs: sum of descendants). */
  size: number;
  fileCount: number;
  children: TreeNode[];
  /**
   * Per-tag byte totals over all descendant files (including self when a
   * file). Filled by {@link annotateTagBytes}; drives dominant-tag colouring.
   */
  tagBytes?: Map<string, number>;
}

function synthesizeRoot(entries: FsEntry[]): FsEntry {
  const root = entries.find((e) => e.depth === 0) ?? entries.find((e) => e.parent === "");
  if (root) return root;
  const first = entries[0];
  const path = first ? parentOf(first.path) || "/" : "/";
  return {
    path,
    parent: "",
    name: baseName(path) || path,
    isDir: true,
    size: 0,
    ext: "",
    mtime: 0,
    depth: 0,
  };
}

/** Build a tree from flat entries; directory sizes bubble up from files. */
export function buildTree(entries: FsEntry[]): TreeNode {
  const rootEntry = synthesizeRoot(entries);
  const byPath = new Map<string, TreeNode>();
  const root: TreeNode = { entry: rootEntry, size: 0, fileCount: 0, children: [] };
  byPath.set(rootEntry.path, root);

  // Pass 1: create nodes, attach to parents (creating implicit parents).
  for (const entry of entries) {
    if (entry.path === rootEntry.path) continue;
    const node: TreeNode = { entry, size: entry.isDir ? 0 : entry.size, fileCount: entry.isDir ? 0 : 1, children: [] };
    byPath.set(entry.path, node);
  }
  for (const node of byPath.values()) {
    if (node === root) continue;
    const parentPath = node.entry.parent || parentOf(node.entry.path);
    const parent = byPath.get(parentPath) ?? root;
    parent.children.push(node);
  }

  // Pass 2: sort + aggregate bottom-up.
  const sortChildren = (n: TreeNode) => {
    n.children.sort((a, b) => b.size - a.size || a.entry.name.localeCompare(b.entry.name));
    for (const c of n.children) sortChildren(c);
  };
  sortChildren(root);

  const aggregate = (n: TreeNode): void => {
    for (const c of n.children) aggregate(c);
    if (!n.entry.isDir) return;
    let size = 0;
    let files = 0;
    for (const c of n.children) {
      size += c.size;
      files += c.fileCount;
    }
    n.size = size;
    n.fileCount = files;
  };
  aggregate(root);
  return root;
}

export function findNode(root: TreeNode, path: string): TreeNode | undefined {
  if (root.entry.path === path) return root;
  for (const c of root.children) {
    const hit = findNode(c, path);
    if (hit) return hit;
  }
  return undefined;
}

/** Ancestor chain from root down to `path` (inclusive), for breadcrumbs. */
export function ancestorChain(root: TreeNode, path: string): TreeNode[] {
  const chain: TreeNode[] = [root];
  if (path === root.entry.path) return chain;
  const segments = path.slice(root.entry.path.length).split("/").filter(Boolean);
  let cur = root;
  let acc = root.entry.path;
  for (const seg of segments) {
    acc = acc.endsWith("/") ? acc + seg : `${acc}/${seg}`;
    const target = acc;
    const next = cur.children.find((c) => c.entry.path === target);
    if (!next) break;
    chain.push(next);
    cur = next;
  }
  return chain;
}

export interface PrunedChildren {
  /** Top children kept for rendering (sorted by size desc). */
  items: TreeNode[];
  othersCount: number;
  othersSize: number;
  hasOthers: boolean;
}

/**
 * Visual pruning: keep the largest `maxNodes` children, merge the rest
 * into a single "Others" bucket so one screen never needs > maxNodes rects.
 */
export function pruneChildren(children: TreeNode[], maxNodes: number): PrunedChildren {
  const sorted = children.toSorted((a, b) => b.size - a.size);
  if (sorted.length <= maxNodes) {
    return { items: sorted, othersCount: 0, othersSize: 0, hasOthers: false };
  }
  const keep = Math.max(1, maxNodes - 1); // reserve one slot for Others
  const items = sorted.slice(0, keep);
  const rest = sorted.slice(keep);
  return {
    items,
    othersCount: rest.length,
    othersSize: rest.reduce((s, n) => s + n.size, 0),
    hasOthers: true,
  };
}

export interface VisibleRow {
  node: TreeNode;
  depth: number;
}

/** Pre-order flattening honouring the expanded-dir set (virtual tree rows). */
export function flattenVisible(root: TreeNode, expanded: ReadonlySet<string>): VisibleRow[] {
  const rows: VisibleRow[] = [];
  const walk = (n: TreeNode, depth: number) => {
    rows.push({ node: n, depth });
    if (n.entry.isDir && expanded.has(n.entry.path)) {
      for (const c of n.children) walk(c, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

export interface ExtStat {
  ext: string;
  files: number;
  bytes: number;
}

/** Extension histogram over files, biggest first. '' ext shown as (none). */
export function extStats(entries: FsEntry[]): ExtStat[] {
  const map = new Map<string, ExtStat>();
  for (const e of entries) {
    if (e.isDir) continue;
    const ext = e.ext || extOf(e.name);
    const s = map.get(ext) ?? { ext, files: 0, bytes: 0 };
    s.files += 1;
    s.bytes += e.size;
    map.set(ext, s);
  }
  return [...map.values()].toSorted((a, b) => b.bytes - a.bytes);
}

/**
 * Bottom-up per-tag byte annotation. `tagsOfEntry` must return the file's
 * effective tags (manual + auto, ignores already applied).
 */
export function annotateTagBytes(node: TreeNode, tagsOfEntry: (e: FsEntry) => string[]): Map<string, number> {
  const total = new Map<string, number>();
  if (!node.entry.isDir) {
    for (const id of tagsOfEntry(node.entry)) {
      total.set(id, (total.get(id) ?? 0) + node.entry.size);
    }
  } else {
    for (const child of node.children) {
      const sub = annotateTagBytes(child, tagsOfEntry);
      for (const [id, bytes] of sub) total.set(id, (total.get(id) ?? 0) + bytes);
    }
  }
  node.tagBytes = total;
  return total;
}

/** The tag owning the most bytes under a node (colouring priority tie-break). */
export function dominantTag(node: TreeNode, priority: Map<string, number>): string | undefined {
  const map = node.tagBytes;
  if (!map || map.size === 0) return undefined;
  let best: string | undefined;
  let bestBytes = -1;
  let bestPrio = Infinity;
  for (const [id, bytes] of map) {
    const prio = priority.get(id) ?? 999;
    if (bytes > bestBytes || (bytes === bestBytes && prio < bestPrio)) {
      best = id;
      bestBytes = bytes;
      bestPrio = prio;
    }
  }
  return best;
}

/** Convenience: snapshot entries -> tree (used by loaders and server). */
export function snapshotTree(snapshot: Snapshot): TreeNode {
  return buildTree(snapshot.entries);
}

/**
 * Entries remaining after removing `target` and its whole subtree.
 * Used for incremental updates after a file operation (e.g. trash):
 * the snapshot is patched instead of rescanning.
 */
export function filterEntriesUnder(entries: FsEntry[], target: string): FsEntry[] {
  const t = target.replace(/\/+$/, "");
  return entries.filter((e) => e.path !== t && !e.path.startsWith(`${t}/`));
}
