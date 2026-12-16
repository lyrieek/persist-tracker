import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Header } from "./components/Header";
import { SelectionInfo } from "./components/SelectionInfo";
import { SidePanel } from "./components/SidePanel";
import { Toolbar } from "./components/Toolbar";
import { TreePanel } from "./components/TreePanel";
import { TreemapView } from "./components/TreemapView";
import { STATIC_MODE, fetchScanHistory, loadSavedScan } from "./api/client";
import { parseSnapshotFile } from "./data/snapshot";
import { clamp, formatBytes, formatCount, parentOf } from "./domain/format";
import { findNode } from "./domain/tree";
import { useAppStore } from "./state/store";
import { getSkin, skinCssVars } from "./theme/skins";
import "./i18n";

export default function App() {
  const { t } = useTranslation();
  const skin = useAppStore((s) => s.skin);
  const density = useAppStore((s) => s.density);
  const snapshot = useAppStore((s) => s.snapshot);
  const loadSnapshot = useAppStore((s) => s.loadSnapshot);
  const setDiskModalOpen = useAppStore((s) => s.setDiskModalOpen);
  const leftWidth = useAppStore((s) => s.leftWidth);
  const rightWidth = useAppStore((s) => s.rightWidth);
  const leftCollapsed = useAppStore((s) => s.leftCollapsed);
  const rightCollapsed = useAppStore((s) => s.rightCollapsed);
  const setPanelWidth = useAppStore((s) => s.setPanelWidth);
  const setPanelCollapsed = useAppStore((s) => s.setPanelCollapsed);
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const dragDepth = useRef(0);
  const bootedRef = useRef(false);

  // Esc climbs one directory level (breadcrumb equivalent).
  useEffect(() => {
    const vars = skinCssVars(getSkin(skin)) as Record<string, string>;
    const rootStyle = document.documentElement.style;
    for (const [k, v] of Object.entries(vars)) {
      rootStyle.setProperty(k, v);
    }
  }, [skin]);

  // Esc climbs one directory level (breadcrumb equivalent).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const s = useAppStore.getState();
      if (!s.snapshot || !s.tree || s.currentPath === s.snapshot.root) return;
      let parent: string | undefined = parentOf(s.currentPath);
      while (parent && !findNode(s.tree, parent)) parent = parentOf(parent) || undefined;
      s.navigate(parent && parent !== s.currentPath ? parent : s.snapshot.root);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const startResize = (side: "left" | "right") => (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = side === "left" ? leftWidth : rightWidth;
    const el = e.currentTarget as HTMLElement;
    el.classList.add("dragging");
    const move = (ev: PointerEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      setPanelWidth(side, Math.round(clamp(startW + delta, 200, 640)));
    };
    const up = () => {
      el.classList.remove("dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // On startup in server mode, load the latest saved scan from scans.duckdb;
  // if no scans exist (e.g. scans.duckdb is missing/empty), open the scan disk modal.
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    if (STATIC_MODE || useAppStore.getState().snapshot) return;

    void (async () => {
      try {
        const history = await fetchScanHistory();
        if (useAppStore.getState().snapshot) return;
        if (history.scans.length > 0) {
          const latest = await loadSavedScan(history.scans[0]!.id);
          if (!useAppStore.getState().snapshot) {
            loadSnapshot(latest);
          }
          return;
        }
        setDiskModalOpen(true);
      } catch {
        // Backend offline or latest scan failed to load; leave empty drop state.
      }
    })();
  }, [loadSnapshot, setDiskModalOpen]);

  const onDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current += 1;
    if (e.dataTransfer.types.includes("Files")) setDragging(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current -= 1;
    if (dragDepth.current <= 0) setDragging(false);
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    setDropError(null);
    void parseSnapshotFile(file)
      .then((snap) => loadSnapshot(snap))
      .catch(() => setDropError(t("drop.invalid")));
  };

  const totalFiles = snapshot?.entries.filter((e) => !e.isDir).length ?? 0;
  let totalBytes = 0;
  if (snapshot) {
    for (const e of snapshot.entries) {
      if (!e.isDir) totalBytes += e.size;
    }
  }

  return (
    <div
      className="app"
      data-density={density}
      style={skinCssVars(getSkin(skin))}
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <Header />
      <Toolbar />
      <main className="main">
        {leftCollapsed ? (
          <button
            type="button"
            className="panel-rail"
            title={t("common.expand")}
            aria-label={t("common.expand")}
            onClick={() => setPanelCollapsed("left", false)}
          >
            {t("tree.title")} »
          </button>
        ) : (
          <>
            <div className="col left-col" style={{ width: leftWidth, flex: "none" }}>
              <TreePanel />
              <SelectionInfo />
            </div>
            <div className="resize-handle" onPointerDown={startResize("left")} aria-hidden />
          </>
        )}
        <div className="center-col" style={{ flex: 1 }}>
          <TreemapView />
        </div>
        {rightCollapsed ? (
          <button
            type="button"
            className="panel-rail right"
            title={t("common.expand")}
            aria-label={t("common.expand")}
            onClick={() => setPanelCollapsed("right", false)}
          >
            « {t("tags.title")}
          </button>
        ) : (
          <>
            <div className="resize-handle" onPointerDown={startResize("right")} aria-hidden />
            <div className="col right-col" style={{ width: rightWidth, flex: "none" }}>
              <SidePanel />
            </div>
          </>
        )}
      </main>
      <footer className="statusbar">
        <span>
          {t("status.source")}: <b>{snapshot ? snapshot.source : "—"}</b>
          {snapshot?.partial && (
            <span className="delta-badge up" style={{ marginLeft: 6 }}>
              {t("scan.partialBadge")}
            </span>
          )}
          {snapshot?.skipped ? (
            <span className="hint" style={{ marginLeft: 6 }}>
              {t("scan.skippedCount", { count: snapshot.skipped })}
            </span>
          ) : null}
        </span>
        <span>
          {t("status.entries")}: <b>{formatCount(snapshot?.entries.length ?? 0)}</b>
        </span>
        <span>
          {t("status.files")}: <b>{formatCount(totalFiles)}</b>
        </span>
        <span>
          {t("status.totalSize")}: <b>{formatBytes(totalBytes)}</b>
        </span>
        <span>
          {t("status.snapshotAt")}: <b>{snapshot ? new Date(snapshot.generatedAt).toLocaleString() : "—"}</b>
        </span>
        {dropError && (
          <span className="error-text" role="alert">
            {dropError}
          </span>
        )}
      </footer>
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-box">
            <h2>{t("drop.title")}</h2>
            <p>{t("drop.subtitle")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
