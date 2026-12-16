// oxlint-disable max-lines-per-function
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { BUILTIN_TAGS, appendTagHistory, computeTagStats, diffTagStats, makeTagContext, tagsOf } from "../domain/tags";
import { parentOf } from "../domain/format";
import { annotateTagBytes, buildTree, extStats, filterEntriesUnder, findNode, type ExtStat, type TreeNode } from "../domain/tree";
import type { Snapshot, TagDef, TagDelta, TagHistoryPoint, TagStats } from "../domain/types";
import { getSkin, type SkinId } from "../theme/skins";

export type ColorMode = "tag" | "ext" | "age" | "type";
export type DensityMode = "compact" | "comfortable";

export interface ScanProgress {
  found: number;
  bytes: number;
  currentPath: string;
  dirs?: number;
  files?: number;
  skipped?: number;
  windowExt?: string;
}

export interface ScanPrefs {
  maxDepth: number;
  minFileSize: number;
  skipHidden: boolean;
  followSymlinks: boolean;
  concurrency: number;
}

const DEFAULT_SCAN_PREFS: ScanPrefs = {
  maxDepth: 0,
  minFileSize: 0,
  skipHidden: false,
  followSymlinks: false,
  concurrency: 16,
};

interface Derived {
  tree: TreeNode | null;
  entryTags: Record<string, string[]>;
  extList: ExtStat[];
  statsByTag: Record<string, TagStats>;
  deltas: TagDelta[];
}

const NO_DERIVED: Derived = { tree: null, entryTags: {}, extList: [], statsByTag: {}, deltas: [] };

interface AppState extends Derived {
  skin: SkinId;
  density: DensityMode;
  cushion: boolean;
  colorMode: ColorMode;
  maxNodes: number;

  snapshot: Snapshot | null;
  currentPath: string;
  selectedPath: string | null;
  expanded: string[];

  customTags: TagDef[];
  manualTags: Record<string, string[]>;
  ignoredTags: string[];
  watchedTags: string[];
  disabledTags: string[];
  tagHistory: Record<string, TagHistoryPoint[]>;

  scanning: boolean;
  scanProgress: ScanProgress | null;
  scanError: string | null;
  diskModalOpen: boolean;
  autoRescanSec: number;
  excludeDirs: string[];
  scanPrefs: ScanPrefs;

  /** Transient cross-view hover linkage (not persisted). */
  hoverPath: string | null;
  hoverExt: string | null;
  /** Persistent Treemap filter: only files with this ext stay bright. */
  extFilter: string | null;

  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;

  /** All tag definitions: builtins + customs (minus locally disabled). */
  allDefs: () => TagDef[];
  defOf: (id: string) => TagDef | undefined;

  setSkin: (skin: SkinId) => void;
  setDensity: (d: DensityMode) => void;
  setCushion: (v: boolean) => void;
  setColorMode: (m: ColorMode) => void;
  setMaxNodes: (n: number) => void;
  setAutoRescanSec: (n: number) => void;
  setExcludeDirs: (dirs: string[]) => void;
  addExcludeDir: (dir: string) => void;
  removeExcludeDir: (dir: string) => void;
  setScanPrefs: (patch: Partial<ScanPrefs>) => void;

  loadSnapshot: (snapshot: Snapshot) => void;
  navigate: (path: string) => void;
  select: (path: string | null) => void;
  toggleExpand: (path: string) => void;
  expandTo: (path: string) => void;

  upsertCustomTag: (tag: TagDef) => void;
  deleteCustomTag: (id: string) => void;
  addManualTag: (path: string, tagId: string) => void;
  removeManualTag: (path: string, tagId: string) => void;
  toggleIgnore: (tagId: string) => void;
  toggleWatch: (tagId: string) => void;
  toggleEnabled: (tagId: string) => void;

  setScanning: (v: boolean, progress?: ScanProgress | null, error?: string | null) => void;
  setDiskModalOpen: (open: boolean) => void;
  setHoverPath: (path: string | null) => void;
  setHoverExt: (ext: string | null) => void;
  /** Toggle the Treemap extension filter (same value clears it). */
  setExtFilter: (ext: string | null) => void;
  setPanelWidth: (side: "left" | "right", width: number) => void;
  setPanelCollapsed: (side: "left" | "right", collapsed: boolean) => void;
  /** Remove a subtree from the snapshot in place (post file-operation). */
  removeSubtree: (target: string) => void;

  /** Recompute derived data after tag prefs change (ignore/manual/custom). */
  recomputeTags: () => void;
}

function allDefsOf(custom: TagDef[], disabled: string[]): TagDef[] {
  const off = new Set(disabled);
  return [...BUILTIN_TAGS, ...custom].filter((d) => !off.has(d.id));
}

function toggleInList(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => {
      const computeDerived = (snapshot: Snapshot | null, patch: Partial<AppState>): Derived => {
        if (!snapshot || snapshot.entries.length === 0) return NO_DERIVED;
        const state = get();
        const customTags = patch.customTags ?? state.customTags;
        const manualTags = { ...(patch.manualTags ?? state.manualTags) };
        if (snapshot.manualTags) {
          for (const [path, ids] of Object.entries(snapshot.manualTags)) {
            const existing = new Set(manualTags[path]);
            for (const id of ids) existing.add(id);
            manualTags[path] = [...existing];
          }
        }
        const ignoredTags = patch.ignoredTags ?? state.ignoredTags;
        const disabledTags = patch.disabledTags ?? state.disabledTags;
        const defs = allDefsOf(customTags, disabledTags);
        const ctx = makeTagContext(defs, manualTags, ignoredTags);
        const entryTags: Record<string, string[]> = {};
        for (const e of snapshot.entries) entryTags[e.path] = tagsOf(e, ctx);
        const tree = buildTree(snapshot.entries);
        annotateTagBytes(tree, (e) => entryTags[e.path] ?? []);
        const stats = computeTagStats(snapshot.entries, ctx);
        const statsByTag: Record<string, TagStats> = {};
        for (const [id, s] of stats) statsByTag[id] = s;
        const extList = extStats(snapshot.entries);
        return { tree, entryTags, extList, statsByTag, deltas: [] };
      };

      return {
        ...NO_DERIVED,
        skin: "midnight",
        density: "comfortable",
        cushion: true,
        colorMode: "tag",
        maxNodes: 400,
        snapshot: null,
        currentPath: "",
        selectedPath: null,
        expanded: [],
        customTags: [],
        manualTags: {},
        ignoredTags: [],
        watchedTags: [],
        disabledTags: [],
        tagHistory: {},
        scanning: false,
        scanProgress: null,
        scanError: null,
        diskModalOpen: false,
        autoRescanSec: 0,
        excludeDirs: ["$RECYCLE.BIN", "System Volume Information"],
        scanPrefs: DEFAULT_SCAN_PREFS,
        hoverPath: null,
        hoverExt: null,
        extFilter: null,
        leftWidth: 300,
        rightWidth: 430,
        leftCollapsed: false,
        rightCollapsed: false,

        allDefs: () => allDefsOf(get().customTags, get().disabledTags),
        defOf: (id) =>
          get()
            .allDefs()
            .find((d) => d.id === id),

        setSkin: (skin) => {
          const def = getSkin(skin);
          set({ skin, cushion: def.defaultCushion ?? get().cushion });
        },
        setDensity: (density) => set({ density }),
        setCushion: (v) => set({ cushion: v }),
        setColorMode: (m) => set({ colorMode: m }),
        setMaxNodes: (n) => set({ maxNodes: n }),
        setAutoRescanSec: (n) => set({ autoRescanSec: n }),
        setExcludeDirs: (dirs) => set({ excludeDirs: dirs }),
        addExcludeDir: (dir) => {
          const trimmed = dir.trim();
          if (!trimmed) return;
          const prev = get().excludeDirs;
          if (prev.includes(trimmed)) return;
          set({ excludeDirs: [...prev, trimmed] });
        },
        removeExcludeDir: (dir) => set({ excludeDirs: get().excludeDirs.filter((d) => d !== dir) }),
        setScanPrefs: (patch) => set({ scanPrefs: { ...get().scanPrefs, ...patch } }),

        loadSnapshot: (snapshot) => {
          const state = get();
          const derived = computeDerived(snapshot, {});
          // Merge snapshot-carried manual tags into the persisted map.
          const manualTags = { ...state.manualTags };
          if (snapshot.manualTags) {
            for (const [path, ids] of Object.entries(snapshot.manualTags)) {
              const existing = new Set(manualTags[path]);
              for (const id of ids) existing.add(id);
              manualTags[path] = [...existing];
            }
          }
          const ts = Date.now();
          // Delta vs the last recorded history point (before appending).
          const prevStats = new Map<string, TagStats>();
          for (const id of state.watchedTags) {
            const series = state.tagHistory[id];
            const last = series?.at(-1);
            if (last) {
              prevStats.set(id, { tagId: id, bytes: last.bytes, files: last.files, dirs: 0 });
            }
          }
          const currStats = new Map<string, TagStats>(Object.entries(derived.statsByTag));
          const deltas = diffTagStats(prevStats, currStats, state.watchedTags);
          const tagHistory = appendTagHistory(state.tagHistory, currStats, state.watchedTags, ts);
          set({
            snapshot: { ...snapshot, manualTags },
            ...derived,
            manualTags,
            currentPath: snapshot.root,
            selectedPath: snapshot.root,
            expanded: [snapshot.root],
            extFilter: null,
            hoverPath: null,
            hoverExt: null,
            deltas,
            tagHistory,
            scanning: false,
            scanProgress: null,
            scanError: null,
          });
        },

        navigate: (path) => set({ currentPath: path, selectedPath: path }),
        select: (path) => set({ selectedPath: path }),
        toggleExpand: (path) => {
          const expanded = get().expanded;
          set({ expanded: expanded.includes(path) ? expanded.filter((p) => p !== path) : [...expanded, path] });
        },
        expandTo: (path) => {
          const snapshot = get().snapshot;
          if (!snapshot) return;
          const root = snapshot.root;
          const chain: string[] = [root];
          let acc = root;
          for (const seg of path.slice(root.length).split("/").filter(Boolean)) {
            acc = acc.endsWith("/") ? acc + seg : `${acc}/${seg}`;
            chain.push(acc);
          }
          set((s) => ({ expanded: [...new Set([...s.expanded, ...chain])] }));
        },

        upsertCustomTag: (tag) => {
          const state = get();
          const exists = state.customTags.some((t) => t.id === tag.id);
          const customTags = exists ? state.customTags.map((t) => (t.id === tag.id ? tag : t)) : [...state.customTags, tag];
          set({ customTags });
          get().recomputeTags();
        },
        deleteCustomTag: (id) => {
          const state = get();
          const manualTags: Record<string, string[]> = {};
          for (const [path, ids] of Object.entries(state.manualTags)) {
            const kept = ids.filter((x) => x !== id);
            if (kept.length > 0) manualTags[path] = kept;
          }
          set({
            customTags: state.customTags.filter((t) => t.id !== id),
            manualTags,
            watchedTags: state.watchedTags.filter((t) => t !== id),
            ignoredTags: state.ignoredTags.filter((t) => t !== id),
          });
          get().recomputeTags();
        },
        addManualTag: (path, tagId) => {
          const state = get();
          const existing = new Set(state.manualTags[path]);
          if (existing.has(tagId)) return;
          existing.add(tagId);
          set({ manualTags: { ...state.manualTags, [path]: [...existing] } });
          get().recomputeTags();
        },
        removeManualTag: (path, tagId) => {
          const state = get();
          const kept = (state.manualTags[path] ?? []).filter((x) => x !== tagId);
          let manualTags: Record<string, string[]>;
          if (kept.length > 0) {
            manualTags = { ...state.manualTags, [path]: kept };
          } else {
            const { [path]: _removed, ...rest } = state.manualTags;
            manualTags = rest;
          }
          set({ manualTags });
          get().recomputeTags();
        },
        toggleIgnore: (tagId) => {
          set((s) => ({ ignoredTags: toggleInList(s.ignoredTags, tagId) }));
          get().recomputeTags();
        },
        toggleWatch: (tagId) => {
          const state = get();
          const watchedTags = toggleInList(state.watchedTags, tagId);
          // Seed history immediately so the delta has a baseline.
          let tagHistory = state.tagHistory;
          if (watchedTags.includes(tagId)) {
            const curr = new Map<string, TagStats>(Object.entries(state.statsByTag));
            tagHistory = appendTagHistory(tagHistory, curr, [tagId], Date.now());
          }
          set({ watchedTags, tagHistory });
        },
        toggleEnabled: (tagId) => {
          set((s) => ({ disabledTags: toggleInList(s.disabledTags, tagId) }));
          get().recomputeTags();
        },

        setScanning: (v, progress, error) => set({ scanning: v, scanProgress: progress ?? null, scanError: error ?? null }),
        setDiskModalOpen: (open) => set({ diskModalOpen: open }),
        setHoverPath: (path) => set({ hoverPath: path }),
        setHoverExt: (ext) => set({ hoverExt: ext }),
        setExtFilter: (ext) => set((s) => ({ extFilter: s.extFilter === ext ? null : ext })),
        setPanelWidth: (side, width) => set(side === "left" ? { leftWidth: width } : { rightWidth: width }),
        setPanelCollapsed: (side, collapsed) => set(side === "left" ? { leftCollapsed: collapsed } : { rightCollapsed: collapsed }),

        removeSubtree: (target) => {
          const state = get();
          if (!state.snapshot || !state.tree) return;
          const entries = filterEntriesUnder(state.snapshot.entries, target);
          const t = target.replace(/\/+$/, "");
          const manualTags: Record<string, string[]> = {};
          for (const [path, ids] of Object.entries(state.manualTags)) {
            if (path !== t && !path.startsWith(`${t}/`)) manualTags[path] = ids;
          }
          const nextSnapshot: Snapshot = { ...state.snapshot, entries, manualTags };
          const derived = computeDerived(nextSnapshot, { manualTags });
          const clampPath = (p: string | null): string | null => {
            if (!p || !derived.tree) return p;
            if (findNode(derived.tree, p)) return p;
            let a = parentOf(p);
            while (a && !findNode(derived.tree, a)) a = parentOf(a);
            return a || derived.tree.entry.path;
          };
          const ts = Date.now();
          const prevStats = new Map<string, TagStats>();
          for (const id of state.watchedTags) {
            const series = state.tagHistory[id];
            const last = series?.at(-1);
            if (last) prevStats.set(id, { tagId: id, bytes: last.bytes, files: last.files, dirs: 0 });
          }
          const currStats = new Map<string, TagStats>(Object.entries(derived.statsByTag));
          const deltas = diffTagStats(prevStats, currStats, state.watchedTags);
          const tagHistory = appendTagHistory(state.tagHistory, currStats, state.watchedTags, ts);
          set({
            snapshot: nextSnapshot,
            ...derived,
            manualTags,
            currentPath: clampPath(state.currentPath) ?? nextSnapshot.root,
            selectedPath: clampPath(state.selectedPath),
            expanded: state.expanded.filter((p) => p !== t && !p.startsWith(`${t}/`)),
            deltas,
            tagHistory,
          });
        },

        recomputeTags: () => {
          const state = get();
          if (!state.snapshot) return;
          const derived = computeDerived(state.snapshot, {});
          // Keep deltas/history stale-but-honest: they refer to the last load.
          set({ ...derived, deltas: state.deltas });
        },
      };
    },
    {
      name: "persist-tracker:store",
      partialize: (s) => ({
        skin: s.skin,
        density: s.density,
        cushion: s.cushion,
        colorMode: s.colorMode,
        maxNodes: s.maxNodes,
        customTags: s.customTags,
        manualTags: s.manualTags,
        ignoredTags: s.ignoredTags,
        watchedTags: s.watchedTags,
        disabledTags: s.disabledTags,
        tagHistory: s.tagHistory,
        autoRescanSec: s.autoRescanSec,
        excludeDirs: s.excludeDirs,
        scanPrefs: s.scanPrefs,
        leftWidth: s.leftWidth,
        rightWidth: s.rightWidth,
        leftCollapsed: s.leftCollapsed,
        rightCollapsed: s.rightCollapsed,
      }),
    },
  ),
);
