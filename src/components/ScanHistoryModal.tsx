import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { deleteSavedScan, fetchScanDiff, fetchScanHistory, loadSavedScan, type ScanRecord } from "../api/client";
import { applyDiffDedupe, formatSnapshotDiffText, type SnapshotDiff } from "../domain/diff";
import { formatBytes, formatCount } from "../domain/format";
import type { ScanRatePoint, Snapshot } from "../domain/types";
import { DbSchemaModal } from "./DbSchemaModal";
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

  // Compute per-root scan sequence, previous scan ref, and size delta
  const { rootMetaById, rootTabs } = useMemo(() => {
    const byRoot = new Map<string, ScanRecord[]>();
    const displayByKey = new Map<string, string>();
    for (const s of scans) {
      const k = normalizePathKey(s.root);
      if (!displayByKey.has(k)) displayByKey.set(k, s.root);
      const list = byRoot.get(k);
      if (list) list.push(s);
      else byRoot.set(k, [s]);
    }
    const map = new Map<
      string,
      {
        seq: number;
        totalForRoot: number;
        isLatestForRoot: boolean;
        deltaBytes: number | null;
        prevRecord: ScanRecord | null;
      }
    >();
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
      .map(([key, list]) => ({
        key,
        label: displayByKey.get(key) ?? key,
        count: list.length,
      }))
      .toSorted((a, b) => b.count - a.count);
    return { rootMetaById: map, rootTabs: tabs };
  }, [scans]);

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
    const title = diffView.curr.label || diffView.curr.root;
    const timeRange = `${new Date(diffView.prev.generatedAt).toLocaleString()} → ${new Date(diffView.curr.generatedAt).toLocaleString()}`;
    const text = formatSnapshotDiffText(title, timeRange, diffView.diff, {
      sizeDelta: t("scanHistory.diffSizeDelta"),
      added: t("scanHistory.diffAdded"),
      removed: t("scanHistory.diffRemoved"),
      growingDirs: t("scanHistory.diffGrowingDirs"),
      shrinkingDirs: t("scanHistory.diffShrinkingDirs"),
      largestAdded: t("scanHistory.diffLargestAdded"),
      empty: t("scanHistory.diffEmpty"),
      noChange: t("scanHistory.noChange"),
    });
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
            <button type="button" className="btn sm" onClick={() => setSchemaOpen(true)} title={t("dbSchema.subtitle")}>
              {t("dbSchema.button")}
            </button>
            <button type="button" className="btn sm" onClick={() => void refresh()} disabled={loading}>
              {loading ? t("scanDisk.refreshing") : `↻ ${t("scanHistory.refresh")}`}
            </button>
            <button type="button" className="modal-close" onClick={onClose} aria-label={t("common.close")}>
              ×
            </button>
          </div>
        </div>

        <div className="modal-body">
          {diffView ? (
            <div className="history-diff-panel">
              <div className="history-diff-head">
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setDiffRaw(null);
                    setDiffCopied(false);
                    setFilterOpen(false);
                  }}
                >
                  ← {t("scanHistory.backToList")}
                </button>
                <div className="history-diff-title">
                  <b>{diffView.curr.label || diffView.curr.root}</b>
                  <span className="hint">
                    {new Date(diffView.prev.generatedAt).toLocaleString()} → {new Date(diffView.curr.generatedAt).toLocaleString()}
                  </span>
                </div>
                <div className="history-diff-actions">
                  <button type="button" className="btn sm" onClick={() => void handleCopyDiff()} title={t("scanHistory.diffCopyHint")}>
                    {diffCopied ? `✓ ${t("scanHistory.diffCopied")}` : t("scanHistory.diffCopy")}
                  </button>
                  <div className="history-diff-filter-wrap" ref={filterRef}>
                    <button
                      type="button"
                      className={`btn sm history-diff-filter-btn${filterOpen ? " active" : ""}`}
                      onClick={() => setFilterOpen((o) => !o)}
                      title={t("scanHistory.diffFilter")}
                      aria-label={t("scanHistory.diffFilter")}
                      aria-expanded={filterOpen}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden
                      >
                        <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                      </svg>
                    </button>
                    {filterOpen && (
                      <div className="history-diff-popover" role="dialog" aria-label={t("scanHistory.diffFilterTitle")}>
                        <div className="history-diff-popover-title">{t("scanHistory.diffFilterTitle")}</div>
                        <label className="history-diff-filter-option">
                          <input type="checkbox" checked={mergeWithinBytes} onChange={(e) => setMergeWithinBytes(e.target.checked)} />
                          <span>{t("scanHistory.diffMergeWithinBytes")}</span>
                        </label>
                        <label className="history-diff-filter-option">
                          <input type="checkbox" checked={mergeWithinRatio} onChange={(e) => setMergeWithinRatio(e.target.checked)} />
                          <span>{t("scanHistory.diffMergeWithinRatio")}</span>
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="history-diff-kpis">
                <div className="history-diff-kpi">
                  <span>{t("scanHistory.diffSizeDelta")}</span>
                  <b className={diffView.diff.deltaBytes > 0 ? "up" : diffView.diff.deltaBytes < 0 ? "down" : ""}>
                    {diffView.diff.deltaBytes > 0
                      ? `+${formatBytes(diffView.diff.deltaBytes)}`
                      : diffView.diff.deltaBytes < 0
                        ? `-${formatBytes(Math.abs(diffView.diff.deltaBytes))}`
                        : t("scanHistory.noChange")}
                  </b>
                </div>
                <div className="history-diff-kpi">
                  <span>{t("scanHistory.diffAdded")}</span>
                  <b className="up">
                    +{formatCount(diffView.diff.addedFilesCount)} ({formatBytes(diffView.diff.addedBytes)})
                  </b>
                </div>
                <div className="history-diff-kpi">
                  <span>{t("scanHistory.diffRemoved")}</span>
                  <b className="down">
                    -{formatCount(diffView.diff.removedFilesCount)} ({formatBytes(diffView.diff.removedBytes)})
                  </b>
                </div>
              </div>

              <div className="history-diff-sections">
                <section className="history-diff-section">
                  <h4>{t("scanHistory.diffGrowingDirs")}</h4>
                  {diffView.diff.growingDirs.length === 0 ? (
                    <div className="hint">{t("scanHistory.diffEmpty")}</div>
                  ) : (
                    <ul className="history-diff-list">
                      {diffView.diff.growingDirs.map((d) => (
                        <li key={d.path}>
                          <span className="history-diff-path" title={d.path}>
                            {d.path}
                          </span>
                          <span className="history-delta up">+{formatBytes(d.deltaBytes)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="history-diff-section">
                  <h4>{t("scanHistory.diffShrinkingDirs")}</h4>
                  {diffView.diff.shrinkingDirs.length === 0 ? (
                    <div className="hint">{t("scanHistory.diffEmpty")}</div>
                  ) : (
                    <ul className="history-diff-list">
                      {diffView.diff.shrinkingDirs.map((d) => (
                        <li key={d.path}>
                          <span className="history-diff-path" title={d.path}>
                            {d.path}
                          </span>
                          <span className="history-delta down">-{formatBytes(Math.abs(d.deltaBytes))}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {diffView.diff.largestAddedFiles.length > 0 && (
                  <section className="history-diff-section">
                    <h4>{t("scanHistory.diffLargestAdded")}</h4>
                    <ul className="history-diff-list">
                      {diffView.diff.largestAddedFiles.map((f) => (
                        <li key={f.path}>
                          <span className="history-diff-path" title={f.path}>
                            {f.path}
                          </span>
                          <span className="history-delta up">+{formatBytes(f.size)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="history-toolbar">
                <div className="history-db-meta">
                  <span className={`disk-badge ${mode === "duckdb" ? "fs" : ""}`}>{mode === "duckdb" ? "DuckDB" : "Memory"}</span>
                  {dbSizeBytes !== null && (
                    <span className="history-db-size" title={`${formatBytes(dbSizeBytes)} (${dbSizeBytes.toLocaleString()} bytes)`}>
                      {t("scanHistory.dbSize")}: <b>{formatMb(dbSizeBytes)}</b>
                    </span>
                  )}
                  {dbPath && (
                    <span className="hint history-db-path" title={dbPath}>
                      {dbPath}
                    </span>
                  )}
                </div>
                <input
                  className="input history-search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("scanHistory.search")}
                  aria-label={t("scanHistory.search")}
                />
              </div>

              {rootTabs.length > 1 && (
                <div className="history-root-tabs" role="tablist" aria-label={t("scanHistory.filterByRoot")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedRoot === "__all__"}
                    className={`history-root-tab ${selectedRoot === "__all__" ? "active" : ""}`}
                    onClick={() => setSelectedRoot("__all__")}
                  >
                    {t("scanHistory.allRoots")} <span className="tab-count">{scans.length}</span>
                  </button>
                  {rootTabs.map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={selectedRoot === tab.key}
                      className={`history-root-tab ${selectedRoot === tab.key ? "active" : ""}`}
                      onClick={() => setSelectedRoot(tab.key)}
                      title={tab.label}
                    >
                      {tab.label} <span className="tab-count">{tab.count}</span>
                    </button>
                  ))}
                </div>
              )}

              {error && (
                <div className="disk-empty error-text" role="alert">
                  {error}
                </div>
              )}

              {loading && scans.length === 0 ? (
                <div className="disk-empty hint">{t("scanHistory.loading")}</div>
              ) : filtered.length === 0 ? (
                <div className="disk-empty hint">{scans.length === 0 ? t("scanHistory.empty") : t("scanHistory.noMatch")}</div>
              ) : (
                <div className="history-list">
                  {filtered.map((rec) => {
                    const isActive = activeSnapshotId === rec.id;
                    const isLoadingThis = loadingId === rec.id;
                    const isDiffLoading = diffLoadingId === rec.id;
                    const isConfirmingDelete = confirmDeleteId === rec.id;
                    const meta = rootMetaById.get(rec.id);
                    const displayTitle = rec.label?.trim() || rec.root;
                    const showSeparateRoot = Boolean(rec.label?.trim()) && normalizePathKey(rec.label) !== normalizePathKey(rec.root);
                    const relTime = formatRelativeTime(rec.generatedAt, now, t);
                    const absTime = new Date(rec.generatedAt).toLocaleString();

                    return (
                      <div key={rec.id} className={`history-item ${isActive ? "active" : ""}`}>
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
                                <div
                                  className="history-footprint-fill"
                                  style={{
                                    width: `${Math.max(2, Math.min(100, rec.estimatedPct))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="history-item-actions">
                          {meta?.prevRecord && !isConfirmingDelete && (
                            <button
                              type="button"
                              className="btn sm"
                              disabled={isDiffLoading || isLoadingThis}
                              onClick={() => void handleCompare(rec, meta.prevRecord!)}
                              title={t("scanHistory.comparePrevHint")}
                            >
                              {isDiffLoading ? t("scanHistory.comparing") : t("scanHistory.comparePrev")}
                            </button>
                          )}
                          {!isConfirmingDelete && (
                            <button type="button" className="btn primary sm" disabled={isLoadingThis} onClick={() => void handleLoad(rec.id)}>
                              {isLoadingThis ? t("scanHistory.loadingOne") : t("scanHistory.load")}
                            </button>
                          )}
                          {isConfirmingDelete ? (
                            <>
                              <button type="button" className="btn danger sm" onClick={() => void handleDelete(rec.id)}>
                                {t("scanHistory.confirmDelete")}
                              </button>
                              <button type="button" className="btn sm" onClick={() => setConfirmDeleteId(null)}>
                                {t("toolbar.cancel")}
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn sm"
                              disabled={isLoadingThis}
                              onClick={() => setConfirmDeleteId(rec.id)}
                              title={t("common.delete")}
                            >
                              {t("common.delete")}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        <div className="modal-footer">
          <div className="modal-footer-summary hint">
            {t("scanHistory.count", { count: scans.length })}
            {dbSizeBytes !== null ? ` · ${t("scanHistory.dbSize")}: ${formatMb(dbSizeBytes)}` : ""}
          </div>
          <div className="modal-footer-actions">
            <button type="button" className="btn" onClick={onClose}>
              {t("common.close")}
            </button>
          </div>
        </div>
      </div>
      <DbSchemaModal open={schemaOpen} onClose={() => setSchemaOpen(false)} />
    </div>
  );
}
