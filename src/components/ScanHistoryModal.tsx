import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { deleteSavedScan, fetchScanDiff, fetchScanHistory, loadSavedScan, type ScanRecord } from "../api/client";
import { applyDiffDedupe, formatSnapshotDiffText, type SnapshotDiff } from "../domain/diff";
import { formatBytes, formatCount } from "../domain/format";
import type { ScanRatePoint, Snapshot } from "../domain/types";
import { DbSchemaModal } from "./DbSchemaModal";
import { HistoryDiffPanel } from "./scan-history/HistoryDiffPanel";
import { copyPathText } from "./fileActions";

function formatScanDuration(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(2)}s`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function formatRateCompact(bps: number): string {
  const GB = 1024 * 1024 * 1024;
  const MB = 1024 * 1024;
  if (bps >= GB) return `${(bps / GB).toFixed(1)} GB/s`;
  if (bps >= MB) return `${(bps / MB).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

function HistoryRateSparkline({
  samples,
  durationMs,
  totalBytes,
  t,
}: {
  samples?: ScanRatePoint[];
  durationMs?: number;
  totalBytes: number;
  t: TFunction;
}) {
  const pts = samples ?? [];
  const avgBps =
    pts.length > 0 ? pts.reduce((a, p) => a + p.bps, 0) / pts.length : durationMs && durationMs > 0 ? totalBytes / (durationMs / 1000) : 0;
  const peakBps = pts.length > 0 ? Math.max(...pts.map((p) => p.bps)) : avgBps;
  const durLabel = durationMs !== undefined ? formatScanDuration(durationMs) : null;
  const titleText = [
    durLabel ? `${t("scanHistory.duration")}: ${durLabel}` : null,
    avgBps > 0 ? `${t("scanProgress.avgRate")}: ${formatRateCompact(avgBps)}` : null,
    peakBps > 0 ? `${t("scanProgress.peakRate")}: ${formatRateCompact(peakBps)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (pts.length < 3) {
    if (!durLabel && avgBps <= 0) return null;
    return (
      <span className="history-instant-rate" title={titleText}>
        {durLabel && <b>{durLabel}</b>}
        {durLabel && avgBps > 0 && " · "}
        {avgBps > 0 && formatRateCompact(avgBps)}
      </span>
    );
  }

  const W = 128;
  const H = 30;
  const PAD = 2;
  const yMax = Math.max(peakBps * 1.12, 1024 * 1024);
  const coords = pts.map((p, i) => {
    const x = (i / (pts.length - 1)) * W;
    const y = H - PAD - (Math.min(yMax, p.bps) / yMax) * (H - PAD * 2);
    return { x, y };
  });
  const line = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const area = `${line} L${W},${H} L0,${H} Z`;

  return (
    <div className="history-spark-wrap" title={titleText}>
      <svg className="history-spark-svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        <path d={area} fill="var(--accent)" opacity="0.18" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <span className="history-spark-meta">
        {durLabel ?? ""} {avgBps > 0 ? `· ${formatRateCompact(avgBps)}` : ""}
      </span>
    </div>
  );
}

function normalizePathKey(p: string): string {
  return p.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function formatRelativeTime(ts: number, now: number, t: TFunction): string {
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return t("scanHistory.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("scanHistory.minutesAgo", { n: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t("scanHistory.hoursAgo", { n: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return t("scanHistory.daysAgo", { n: diffDay });
  const diffMon = Math.floor(diffDay / 30);
  if (diffMon < 12) return t("scanHistory.monthsAgo", { n: diffMon });
  return t("scanHistory.yearsAgo", { n: Math.floor(diffMon / 12) });
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ScanHistoryModalProps {
  open: boolean;
  activeSnapshotId?: string | null;
  onClose: () => void;
  onLoadSnapshot: (snapshot: Snapshot) => void;
}

export function ScanHistoryModal({ open, activeSnapshotId, onClose, onLoadSnapshot }: ScanHistoryModalProps) {
  const { t } = useTranslation();
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [mode, setMode] = useState<"duckdb" | "memory">("duckdb");
  const [dbPath, setDbPath] = useState<string | null>(null);
  const [dbSizeBytes, setDbSizeBytes] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedRoot, setSelectedRoot] = useState<string>("__all__");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [diffLoadingId, setDiffLoadingId] = useState<string | null>(null);
  const [diffCopied, setDiffCopied] = useState(false);
  const [mergeWithinBytes, setMergeWithinBytes] = useState(true);
  const [mergeWithinRatio, setMergeWithinRatio] = useState(true);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement | null>(null);
  const [diffRaw, setDiffRaw] = useState<{
    prev: ScanRecord;
    curr: ScanRecord;
    rawDiff: SnapshotDiff;
  } | null>(null);

  const diffView = useMemo(() => {
    if (!diffRaw) return null;
    const diff = applyDiffDedupe(diffRaw.rawDiff, { mergeWithinBytes, mergeWithinRatio }, 15, 10);
    return { prev: diffRaw.prev, curr: diffRaw.curr, diff };
  }, [diffRaw, mergeWithinBytes, mergeWithinRatio]);

  useEffect(() => {
    if (!filterOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFilterOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [filterOpen]);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchScanHistory();
      setScans(res.scans);
      setMode(res.mode);
      setDbPath(res.dbPath);
      setDbSizeBytes(res.dbSizeBytes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedRoot("__all__");
    setConfirmDeleteId(null);
    setDiffRaw(null);
    setFilterOpen(false);
    void refresh();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const { rootMetaById, rootTabs } = useMemo(() => computeRootMeta(scans), [scans]);

  if (!open) return null;

  const now = Date.now();

  const q = query.trim().toLowerCase();
  const filtered = scans.filter((s) => {
    if (selectedRoot !== "__all__" && normalizePathKey(s.root) !== selectedRoot) {
      return false;
    }
    if (!q) return true;
    return s.root.toLowerCase().includes(q) || s.label.toLowerCase().includes(q) || s.id.toLowerCase().includes(q);
  });

  const handleLoad = async (id: string) => {
    setLoadingId(id);
    setError(null);
    try {
      const snap = await loadSavedScan(id);
      onLoadSnapshot(snap);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setConfirmDeleteId(null);
    try {
      await deleteSavedScan(id);
      if (diffRaw && (diffRaw.curr.id === id || diffRaw.prev.id === id)) {
        setDiffRaw(null);
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCompare = async (curr: ScanRecord, prev: ScanRecord) => {
    setDiffLoadingId(curr.id);
    setDiffCopied(false);
    setFilterOpen(false);
    setError(null);
    try {
      const rawDiff = await fetchScanDiff(prev.id, curr.id);
      setDiffRaw({ prev, curr, rawDiff });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiffLoadingId(null);
    }
  };

  const handleCopyDiff = async () => {
    if (!diffView) return;
    const text = buildDiffClipboardText(diffView, t);
    try {
      await copyPathText(text);
      setDiffCopied(true);
      window.setTimeout(() => setDiffCopied(false), 1800);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-history-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card history-modal">
        <ScanHistoryHeader loading={loading} onOpenSchema={() => setSchemaOpen(true)} onRefresh={() => void refresh()} onClose={onClose} />

        <div className="modal-body">
          {diffView ? (
            <HistoryDiffPanel
              diffView={diffView}
              diffCopied={diffCopied}
              filterOpen={filterOpen}
              filterRef={filterRef}
              mergeWithinBytes={mergeWithinBytes}
              mergeWithinRatio={mergeWithinRatio}
              onBack={() => {
                setDiffRaw(null);
                setDiffCopied(false);
                setFilterOpen(false);
              }}
              onCopy={() => void handleCopyDiff()}
              onToggleFilter={() => setFilterOpen((o) => !o)}
              onSetMergeWithinBytes={setMergeWithinBytes}
              onSetMergeWithinRatio={setMergeWithinRatio}
            />
          ) : (
            <HistoryListView
              scans={scans}
              filtered={filtered}
              rootTabs={rootTabs}
              rootMetaById={rootMetaById}
              selectedRoot={selectedRoot}
              query={query}
              mode={mode}
              dbPath={dbPath}
              dbSizeBytes={dbSizeBytes}
              loading={loading}
              error={error}
              activeSnapshotId={activeSnapshotId}
              loadingId={loadingId}
              diffLoadingId={diffLoadingId}
              confirmDeleteId={confirmDeleteId}
              now={now}
              onSetQuery={setQuery}
              onSetSelectedRoot={setSelectedRoot}
              onLoad={(id) => void handleLoad(id)}
              onCompare={(curr, prev) => void handleCompare(curr, prev)}
              onRequestDelete={setConfirmDeleteId}
              onConfirmDelete={(id) => void handleDelete(id)}
              onCancelDelete={() => setConfirmDeleteId(null)}
            />
          )}
        </div>

        <ScanHistoryFooter count={scans.length} dbSizeBytes={dbSizeBytes} onClose={onClose} />
      </div>
      <DbSchemaModal open={schemaOpen} onClose={() => setSchemaOpen(false)} />
    </div>
  );
}

function buildDiffClipboardText(diffView: { prev: ScanRecord; curr: ScanRecord; diff: SnapshotDiff }, t: TFunction) {
  const title = diffView.curr.label || diffView.curr.root;
  const timeRange = `${new Date(diffView.prev.generatedAt).toLocaleString()} → ${new Date(diffView.curr.generatedAt).toLocaleString()}`;
  return formatSnapshotDiffText(title, timeRange, diffView.diff, {
    sizeDelta: t("scanHistory.diffSizeDelta"),
    added: t("scanHistory.diffAdded"),
    removed: t("scanHistory.diffRemoved"),
    growingDirs: t("scanHistory.diffGrowingDirs"),
    shrinkingDirs: t("scanHistory.diffShrinkingDirs"),
    largestAdded: t("scanHistory.diffLargestAdded"),
    empty: t("scanHistory.diffEmpty"),
    noChange: t("scanHistory.noChange"),
  });
}

function ScanHistoryFooter({ count, dbSizeBytes, onClose }: { count: number; dbSizeBytes: number | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="modal-footer">
      <div className="modal-footer-summary hint">
        {t("scanHistory.count", { count })}
        {dbSizeBytes !== null ? ` · ${t("scanHistory.dbSize")}: ${formatMb(dbSizeBytes)}` : ""}
      </div>
      <div className="modal-footer-actions">
        <button type="button" className="btn" onClick={onClose}>
          {t("common.close")}
        </button>
      </div>
    </div>
  );
}

interface RootMeta {
  seq: number;
  totalForRoot: number;
  deltaBytes: number | null;
  prevRecord: ScanRecord | null;
}

function computeRootMeta(scans: ScanRecord[]) {
  const byRoot = new Map<string, ScanRecord[]>();
  const displayByKey = new Map<string, string>();
  for (const s of scans) {
    const k = normalizePathKey(s.root);
    if (!displayByKey.has(k)) displayByKey.set(k, s.root);
    const list = byRoot.get(k);
    if (list) list.push(s);
    else byRoot.set(k, [s]);
  }
  const map = new Map<string, RootMeta & { isLatestForRoot: boolean }>();
  for (const list of byRoot.values()) {
    const sorted = list.toSorted((a, b) => a.generatedAt - b.generatedAt);
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i]!;
      const prev = i > 0 ? sorted[i - 1]! : null;
      map.set(cur.id, {
        seq: i + 1,
        totalForRoot: sorted.length,
        isLatestForRoot: i === sorted.length - 1,
        deltaBytes: prev ? cur.totalBytes - prev.totalBytes : null,
        prevRecord: prev,
      });
    }
  }
  const tabs = [...byRoot.entries()]
    .map(([key, list]) => ({ key, label: displayByKey.get(key) ?? key, count: list.length }))
    .toSorted((a, b) => b.count - a.count);
  return { rootMetaById: map, rootTabs: tabs };
}

function ScanHistoryHeader({
  loading,
  onOpenSchema,
  onRefresh,
  onClose,
}: {
  loading: boolean;
  onOpenSchema: () => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="modal-header">
      <div className="modal-title-wrap">
        <div className="modal-icon-badge" aria-hidden>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <ellipse cx="12" cy="5" rx="8" ry="3" />
            <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
            <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
          </svg>
        </div>
        <div>
          <h2 id="scan-history-modal-title">{t("scanHistory.title")}</h2>
          <p className="modal-subtitle">{t("scanHistory.subtitle")}</p>
        </div>
      </div>
      <div className="modal-header-actions">
        <button type="button" className="btn sm" onClick={onOpenSchema} title={t("dbSchema.subtitle")}>
          {t("dbSchema.button")}
        </button>
        <button type="button" className="btn sm" onClick={onRefresh} disabled={loading}>
          {loading ? t("scanDisk.refreshing") : `↻ ${t("scanHistory.refresh")}`}
        </button>
        <button type="button" className="modal-close" onClick={onClose} aria-label={t("common.close")}>
          ×
        </button>
      </div>
    </div>
  );
}

interface HistoryListViewProps {
  scans: ScanRecord[];
  filtered: ScanRecord[];
  rootTabs: { key: string; label: string; count: number }[];
  rootMetaById: Map<string, RootMeta>;
  selectedRoot: string;
  query: string;
  mode: "duckdb" | "memory";
  dbPath: string | null;
  dbSizeBytes: number | null;
  loading: boolean;
  error: string | null;
  activeSnapshotId?: string | null;
  loadingId: string | null;
  diffLoadingId: string | null;
  confirmDeleteId: string | null;
  now: number;
  onSetQuery: (q: string) => void;
  onSetSelectedRoot: (root: string) => void;
  onLoad: (id: string) => void;
  onCompare: (curr: ScanRecord, prev: ScanRecord) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
  onCancelDelete: () => void;
}

function HistoryListView(p: HistoryListViewProps) {
  const { t } = useTranslation();
  return (
    <>
      <div className="history-toolbar">
        <div className="history-db-meta">
          <span className={`disk-badge ${p.mode === "duckdb" ? "fs" : ""}`}>{p.mode === "duckdb" ? "DuckDB" : "Memory"}</span>
          {p.dbSizeBytes !== null && (
            <span className="history-db-size" title={`${formatBytes(p.dbSizeBytes)} (${p.dbSizeBytes.toLocaleString()} bytes)`}>
              {t("scanHistory.dbSize")}: <b>{formatMb(p.dbSizeBytes)}</b>
            </span>
          )}
          {p.dbPath && (
            <span className="hint history-db-path" title={p.dbPath}>
              {p.dbPath}
            </span>
          )}
        </div>
        <input
          className="input history-search"
          value={p.query}
          onChange={(e) => p.onSetQuery(e.target.value)}
          placeholder={t("scanHistory.search")}
          aria-label={t("scanHistory.search")}
        />
      </div>

      {p.rootTabs.length > 1 && (
        <div className="history-root-tabs" role="tablist" aria-label={t("scanHistory.filterByRoot")}>
          <button
            type="button"
            role="tab"
            aria-selected={p.selectedRoot === "__all__"}
            className={`history-root-tab ${p.selectedRoot === "__all__" ? "active" : ""}`}
            onClick={() => p.onSetSelectedRoot("__all__")}
          >
            {t("scanHistory.allRoots")} <span className="tab-count">{p.scans.length}</span>
          </button>
          {p.rootTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={p.selectedRoot === tab.key}
              className={`history-root-tab ${p.selectedRoot === tab.key ? "active" : ""}`}
              onClick={() => p.onSetSelectedRoot(tab.key)}
              title={tab.label}
            >
              {tab.label} <span className="tab-count">{tab.count}</span>
            </button>
          ))}
        </div>
      )}

      {p.error && (
        <div className="disk-empty error-text" role="alert">
          {p.error}
        </div>
      )}

      {p.loading && p.scans.length === 0 ? (
        <div className="disk-empty hint">{t("scanHistory.loading")}</div>
      ) : p.filtered.length === 0 ? (
        <div className="disk-empty hint">{p.scans.length === 0 ? t("scanHistory.empty") : t("scanHistory.noMatch")}</div>
      ) : (
        <div className="history-list">
          {p.filtered.map((rec) => (
            <HistoryItemCard
              key={rec.id}
              rec={rec}
              meta={p.rootMetaById.get(rec.id)}
              isActive={p.activeSnapshotId === rec.id}
              isLoadingThis={p.loadingId === rec.id}
              isDiffLoading={p.diffLoadingId === rec.id}
              isConfirmingDelete={p.confirmDeleteId === rec.id}
              now={p.now}
              onLoad={() => p.onLoad(rec.id)}
              onCompare={(prev) => p.onCompare(rec, prev)}
              onRequestDelete={() => p.onRequestDelete(rec.id)}
              onConfirmDelete={() => p.onConfirmDelete(rec.id)}
              onCancelDelete={p.onCancelDelete}
            />
          ))}
        </div>
      )}
    </>
  );
}

interface HistoryItemCardProps {
  rec: ScanRecord;
  meta: RootMeta | undefined;
  isActive: boolean;
  isLoadingThis: boolean;
  isDiffLoading: boolean;
  isConfirmingDelete: boolean;
  now: number;
  onLoad: () => void;
  onCompare: (prev: ScanRecord) => void;
  onRequestDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}

function HistoryItemCard({
  rec,
  meta,
  isActive,
  isLoadingThis,
  isDiffLoading,
  isConfirmingDelete,
  now,
  onLoad,
  onCompare,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: HistoryItemCardProps) {
  const { t } = useTranslation();
  const displayTitle = rec.label?.trim() || rec.root;
  const showSeparateRoot = Boolean(rec.label?.trim()) && normalizePathKey(rec.label) !== normalizePathKey(rec.root);
  const relTime = formatRelativeTime(rec.generatedAt, now, t);
  const absTime = new Date(rec.generatedAt).toLocaleString();

  return (
    <div className={`history-item ${isActive ? "active" : ""}`}>
      <div className="history-item-main">
        <div className="history-item-top">
          <span className="history-label" title={rec.root}>
            {displayTitle}
          </span>
          {meta && meta.totalForRoot > 1 && <span className="history-badge seq">#{meta.seq}</span>}
          {isActive && <span className="history-badge current">{t("scanHistory.current")}</span>}
          {rec.partial && <span className="history-badge partial">{t("scan.partialBadge")}</span>}
        </div>
        {showSeparateRoot && (
          <div className="history-root" title={rec.root}>
            {rec.root}
          </div>
        )}
        <div className="history-time-row">
          <span className="history-rel-time">{relTime}</span>
          <span className="history-time-sep">·</span>
          <span className="history-abs-time">{absTime}</span>
          {meta && meta.deltaBytes !== null && (
            <span className={`history-delta ${meta.deltaBytes > 0 ? "up" : meta.deltaBytes < 0 ? "down" : "flat"}`}>
              {meta.deltaBytes > 0
                ? `+${formatBytes(meta.deltaBytes)}`
                : meta.deltaBytes < 0
                  ? `-${formatBytes(Math.abs(meta.deltaBytes))}`
                  : t("scanHistory.noChange")}
            </span>
          )}
        </div>
        <div className="history-metrics">
          <span>
            {t("scanHistory.size")}: <b>{formatBytes(rec.totalBytes)}</b>
          </span>
          <span>
            {t("status.files")}: <b>{formatCount(rec.fileCount)}</b>
          </span>
          <span>
            {t("status.entries")}: <b>{formatCount(rec.entryCount)}</b>
          </span>
          {rec.skipped > 0 && <span>{t("scan.skippedCount", { count: rec.skipped })}</span>}
          {rec.durationMs !== undefined && (
            <span>
              {t("scanHistory.duration")}: <b>{formatScanDuration(rec.durationMs)}</b>
            </span>
          )}
        </div>
        {(rec.rateSamples?.length || rec.durationMs) && (
          <HistoryRateSparkline samples={rec.rateSamples} durationMs={rec.durationMs} totalBytes={rec.totalBytes} t={t} />
        )}
        {rec.estimatedPct !== undefined && (
          <div className="history-footprint">
            <span className="history-footprint-text">
              {t("scanHistory.estFootprint")}: <b>{formatMb(rec.estimatedBytes ?? 0)}</b> ({rec.estimatedPct.toFixed(1)}%)
            </span>
            <div className="history-footprint-bar" aria-hidden>
              <div className="history-footprint-fill" style={{ width: `${Math.max(2, Math.min(100, rec.estimatedPct))}%` }} />
            </div>
          </div>
        )}
      </div>
      <HistoryItemActions
        prevRecord={meta?.prevRecord ?? null}
        isLoadingThis={isLoadingThis}
        isDiffLoading={isDiffLoading}
        isConfirmingDelete={isConfirmingDelete}
        onLoad={onLoad}
        onCompare={onCompare}
        onRequestDelete={onRequestDelete}
        onConfirmDelete={onConfirmDelete}
        onCancelDelete={onCancelDelete}
      />
    </div>
  );
}

function HistoryItemActions({
  prevRecord,
  isLoadingThis,
  isDiffLoading,
  isConfirmingDelete,
  onLoad,
  onCompare,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  prevRecord: ScanRecord | null;
  isLoadingThis: boolean;
  isDiffLoading: boolean;
  isConfirmingDelete: boolean;
  onLoad: () => void;
  onCompare: (prev: ScanRecord) => void;
  onRequestDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="history-item-actions">
      {prevRecord && !isConfirmingDelete && (
        <button
          type="button"
          className="btn sm"
          disabled={isDiffLoading || isLoadingThis}
          onClick={() => onCompare(prevRecord)}
          title={t("scanHistory.comparePrevHint")}
        >
          {isDiffLoading ? t("scanHistory.comparing") : t("scanHistory.comparePrev")}
        </button>
      )}
      {!isConfirmingDelete && (
        <button type="button" className="btn primary sm" disabled={isLoadingThis} onClick={onLoad}>
          {isLoadingThis ? t("scanHistory.loadingOne") : t("scanHistory.load")}
        </button>
      )}
      {isConfirmingDelete ? (
        <>
          <button type="button" className="btn danger sm" onClick={onConfirmDelete}>
            {t("scanHistory.confirmDelete")}
          </button>
          <button type="button" className="btn sm" onClick={onCancelDelete}>
            {t("toolbar.cancel")}
          </button>
        </>
      ) : (
        <button type="button" className="btn sm" disabled={isLoadingThis} onClick={onRequestDelete} title={t("common.delete")}>
          {t("common.delete")}
        </button>
      )}
    </div>
  );
}
