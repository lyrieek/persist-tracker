import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STATIC_MODE, openInExplorer } from "../api/client";
import { formatBytes, parentOf } from "../domain/format";
import { findNode, flattenVisible, type TreeNode } from "../domain/tree";
import type { FsEntry } from "../domain/types";
import { useAppStore } from "../state/store";
import { confirmAndTrash, copyPathText, fsErrorMessage } from "./fileActions";

const ROW_H = 26;

interface Row {
  node: TreeNode;
  depth: number;
}

function collectNodes(root: TreeNode): Map<string, TreeNode> {
  const map = new Map<string, TreeNode>();
  const walk = (n: TreeNode) => {
    map.set(n.entry.path, n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return map;
}

interface TreeContextMenuProps {
  menu: { x: number; y: number; path: string };
  onClose: () => void;
  onAction: (action: "open" | "copy" | "trash") => void;
}

function TreeContextMenu({ menu, onClose, onAction }: TreeContextMenuProps) {
  const { t } = useTranslation();
  return (
    <>
      <div
        style={{ position: "fixed", inset: 0, zIndex: 59 }}
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div className="context-menu" style={{ left: menu.x, top: menu.y }} role="menu">
        <button type="button" disabled={STATIC_MODE} title={STATIC_MODE ? t("fs.staticUnavailable") : undefined} onClick={() => onAction("open")}>
          {t("fs.open")}
        </button>
        <button type="button" onClick={() => onAction("copy")}>
          {t("fs.copyPath")}
        </button>
        <button
          type="button"
          className="danger"
          disabled={STATIC_MODE}
          title={STATIC_MODE ? t("fs.staticUnavailable") : undefined}
          onClick={() => onAction("trash")}
        >
          {t("fs.trash")}
        </button>
      </div>
    </>
  );
}

export function TreePanel() {
  const { t } = useTranslation();
  const tree = useAppStore((s) => s.tree);
  const snapshot = useAppStore((s) => s.snapshot);
  const expandedList = useAppStore((s) => s.expanded);
  const selectedPath = useAppStore((s) => s.selectedPath);
  const select = useAppStore((s) => s.select);
  const navigate = useAppStore((s) => s.navigate);
  const toggleExpand = useAppStore((s) => s.toggleExpand);
  const expandTo = useAppStore((s) => s.expandTo);
  const setHoverPath = useAppStore((s) => s.setHoverPath);
  const hoverPath = useAppStore((s) => s.hoverPath);
  const removeSubtree = useAppStore((s) => s.removeSubtree);
  const setPanelCollapsed = useAppStore((s) => s.setPanelCollapsed);
  const entryTags = useAppStore((s) => s.entryTags);
  const defOf = useAppStore((s) => s.defOf);

  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(400);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const expanded = useMemo(() => new Set(expandedList), [expandedList]);
  const nodeMap = useMemo(() => (tree ? collectNodes(tree) : new Map()), [tree]);

  const rows: Row[] = useMemo(() => {
    if (!tree || !snapshot) return [];
    const q = query.trim().toLowerCase();
    if (q) {
      const hits: Row[] = [];
      for (const e of snapshot.entries as FsEntry[]) {
        if (!e.path.toLowerCase().includes(q)) continue;
        const node = nodeMap.get(e.path);
        if (node) hits.push({ node, depth: e.depth });
      }
      return hits.toSorted((a, b) => b.node.size - a.node.size).slice(0, 5000);
    }
    return flattenVisible(tree, expanded);
  }, [tree, snapshot, query, expanded, nodeMap]);

  // Keep the selected/hovered row visible when it changes from another view.
  useEffect(() => {
    const target = selectedPath ?? hoverPath;
    if (!target || query) return;
    const idx = rows.findIndex((r) => r.node.entry.path === target);
    const el = scrollRef.current;
    if (idx === -1 || !el) return;
    const top = idx * ROW_H;
    if (top < el.scrollTop || top + ROW_H > el.scrollTop + el.clientHeight) {
      el.scrollTop = top - el.clientHeight / 2;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPath, hoverPath]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(id);
  }, [notice]);

  const moveTo = (path: string) => {
    select(path);
    expandTo(parentOf(path));
  };

  const onRowKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0 || !selectedPath) return;
    const idx = rows.findIndex((r) => r.node.entry.path === selectedPath);
    const cur = idx !== -1 ? rows[idx]!.node : undefined;
    if (e.key === "ArrowDown" && idx !== -1 && idx < rows.length - 1) {
      e.preventDefault();
      moveTo(rows[idx + 1]!.node.entry.path);
    } else if (e.key === "ArrowUp" && idx > 0) {
      e.preventDefault();
      moveTo(rows[idx - 1]!.node.entry.path);
    } else if (e.key === "ArrowRight" && cur?.entry.isDir) {
      e.preventDefault();
      if (!expanded.has(cur.entry.path)) toggleExpand(cur.entry.path);
      else if (cur.children.length > 0) moveTo(cur.children[0]!.entry.path);
    } else if (e.key === "ArrowLeft" && cur) {
      e.preventDefault();
      if (cur.entry.isDir && expanded.has(cur.entry.path)) toggleExpand(cur.entry.path);
      else {
        const parent = parentOf(cur.entry.path);
        if (parent && rows.some((r) => r.node.entry.path === parent)) moveTo(parent);
      }
    } else if (e.key === "Enter" && cur?.entry.isDir) {
      e.preventDefault();
      navigate(cur.entry.path);
    }
  };

  const runMenuAction = async (action: "open" | "copy" | "trash") => {
    if (!menu) return;
    const path = menu.path;
    setMenu(null);
    try {
      if (action === "open") {
        await openInExplorer(path);
        setNotice({ kind: "ok", text: t("fs.open") });
      } else if (action === "copy") {
        await copyPathText(path);
        setNotice({ kind: "ok", text: t("fs.copied") });
      } else {
        const node = findNode(tree!, path);
        const result = await confirmAndTrash(t, path, node?.size ?? 0);
        if (result === "trashed") {
          removeSubtree(path);
          setNotice({ kind: "ok", text: t("fs.trashed") });
        } else if (result !== "cancelled") {
          setNotice({ kind: "error", text: result });
        }
      }
    } catch (err) {
      setNotice({ kind: "error", text: fsErrorMessage(t, err) });
    }
  };

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 4);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewportH) / ROW_H) + 4);
  const visible = rows.slice(start, end);

  const tagColorOf = (node: TreeNode): string => {
    const first = (entryTags[node.entry.path] ?? [])[0];
    return first ? (defOf(first)?.color ?? "var(--muted)") : node.entry.isDir ? "var(--accent2)" : "var(--muted)";
  };

  return (
    <section className="panel left" style={{ flex: 1 }}>
      <div className="panel-head">
        <span>{t("tree.title")}</span>
        <input
          className="input"
          placeholder={t("tree.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t("tree.search")}
        />
        <button
          type="button"
          className="icon-btn"
          title={t("common.collapse")}
          aria-label={t("common.collapse")}
          onClick={() => setPanelCollapsed("left", true)}
        >
          «
        </button>
      </div>
      <div className="hint" style={{ padding: "4px 10px 0" }}>
        {t("tree.keyboardHint")}
      </div>
      {notice && (
        <div className={`fs-notice ${notice.kind === "error" ? "error" : ""}`} style={{ padding: "0 10px" }} role="status">
          {notice.text}
        </div>
      )}
      <div
        className="tree-scroll"
        ref={scrollRef}
        tabIndex={0}
        onKeyDown={onRowKeyDown}
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop);
          setViewportH(e.currentTarget.clientHeight);
        }}
      >
        {rows.length === 0 ? (
          <div className="hint" style={{ padding: 12 }}>
            {!tree ? t("tree.empty") : t("treemap.empty")}
          </div>
        ) : (
          <div style={{ height: rows.length * ROW_H, position: "relative" }}>
            {visible.map((row, i) => {
              const idx = start + i;
              const node = row.node;
              const isDir = node.entry.isDir;
              const isOpen = expanded.has(node.entry.path);
              const selected = selectedPath === node.entry.path;
              const hovered = hoverPath === node.entry.path && !selected;
              return (
                <div
                  key={node.entry.path}
                  className={`tree-row ${selected ? "selected" : ""} ${hovered ? "hovered" : ""}`}
                  style={{ top: idx * ROW_H, height: ROW_H, paddingLeft: 6 + row.depth * 14 }}
                  title={node.entry.path}
                  onClick={() => select(node.entry.path)}
                  onMouseEnter={() => setHoverPath(node.entry.path)}
                  onMouseLeave={() => setHoverPath(null)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    select(node.entry.path);
                    setMenu({ x: e.clientX, y: e.clientY, path: node.entry.path });
                  }}
                  onDoubleClick={() => {
                    if (isDir) {
                      navigate(node.entry.path);
                      if (!isOpen) toggleExpand(node.entry.path);
                    }
                  }}
                >
                  {isDir ? (
                    <button
                      type="button"
                      className="caret"
                      aria-label={isOpen ? "collapse" : "expand"}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpand(node.entry.path);
                      }}
                    >
                      {isOpen ? "▾" : "▸"}
                    </button>
                  ) : (
                    <span className="caret" />
                  )}
                  <span className={`kind ${isDir ? "dir" : ""}`} style={isDir ? undefined : { background: tagColorOf(node) }} />
                  <span className="name">{node.entry.name}</span>
                  <span className="sz">{formatBytes(node.size)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {menu && <TreeContextMenu menu={menu} onClose={() => setMenu(null)} onAction={(action) => void runMenuAction(action)} />}
    </section>
  );
}

export function selectedTreeNode(): TreeNode | undefined {
  const s = useAppStore.getState();
  return s.tree && s.selectedPath ? findNode(s.tree, s.selectedPath) : undefined;
}
