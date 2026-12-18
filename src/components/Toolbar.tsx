import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STATIC_MODE, fetchDisks, fetchHealth, fetchScanHistory, startServerScan, type ScanHandle } from "../api/client";
import { downloadSnapshot, parseSnapshotFile } from "../data/snapshot";
import { formatBytes } from "../domain/format";
import { ancestorChain, findNode } from "../domain/tree";
import { useAppStore, type ColorMode } from "../state/store";
import { ScanDiskModal, isPathExclusion } from "./ScanDiskModal";
import { ScanHistoryModal } from "./ScanHistoryModal";
import { ScanProgressModal } from "./ScanProgressModal";

const MAX_NODE_OPTIONS = [100, 400, 1500, 5000, 20000];

const RECENT_KEY = "persist-tracker:recent-scans";
const DEP_SKIP_NAMES = ["node_modules", ".pnpm-store", "venv", ".venv", "__pycache__"];
const VCS_SKIP_NAMES = [".git", ".hg", ".svn"];

function loadRecentScans(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveRecentScan(path: string): string[] {
  const next = [path, ...loadRecentScans().filter((p) => p !== path)].slice(0, 8);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function Toolbar() {
  const { t } = useTranslation();
  const snapshot = useAppStore((s) => s.snapshot);
  const tree = useAppStore((s) => s.tree);
  const currentPath = useAppStore((s) => s.currentPath);
  const navigate = useAppStore((s) => s.navigate);
  const loadSnapshot = useAppStore((s) => s.loadSnapshot);
  const manualTags = useAppStore((s) => s.manualTags);
  const colorMode = useAppStore((s) => s.colorMode);
  const setColorMode = useAppStore((s) => s.setColorMode);
  const maxNodes = useAppStore((s) => s.maxNodes);
  const setMaxNodes = useAppStore((s) => s.setMaxNodes);
  const cushion = useAppStore((s) => s.cushion);
  const setCushion = useAppStore((s) => s.setCushion);
  const scanning = useAppStore((s) => s.scanning);
  const scanProgress = useAppStore((s) => s.scanProgress);
  const scanError = useAppStore((s) => s.scanError);
  const setScanning = useAppStore((s) => s.setScanning);
  const diskModalOpen = useAppStore((s) => s.diskModalOpen);
  const setDiskModalOpen = useAppStore((s) => s.setDiskModalOpen);
  const autoRescanSec = useAppStore((s) => s.autoRescanSec);
  const setAutoRescanSec = useAppStore((s) => s.setAutoRescanSec);
  const excludeDirs = useAppStore((s) => s.excludeDirs);
  const scanPrefs = useAppStore((s) => s.scanPrefs);

  const [scanPath, setScanPath] = useState(".");
  const [skipDeps, setSkipDeps] = useState(false);
  const [skipVcs, setSkipVcs] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [progressModalOpen, setProgressModalOpen] = useState(false);
  const [scanStartedAt, setScanStartedAt] = useState<number>(() => Date.now());
  const [scanFinishedAt, setScanFinishedAt] = useState<number | null>(null);
  const [scanTarget, setScanTarget] = useState<string>(".");
  const [scanExpectedBytes, setScanExpectedBytes] = useState<number | null>(null);
  const [scanExpectedSource, setScanExpectedSource] = useState<"disk" | "history" | null>(null);
  const [lastScanProgress, setLastScanProgress] = useState<typeof scanProgress>(null);
  const [recentScans, setRecentScans] = useState<string[]>(() => loadRecentScans());
  const [importError, setImportError] = useState<string | null>(null);
  const handleRef = useRef<ScanHandle | null>(null);
  const cancelledRef = useRef(false);
  const lastScanPathRef = useRef<string>("");
  const scanSeqRef = useRef(0);

  const runScan = async (path: string, openProgressModal = true, expectedBytesHint?: number) => {
    const seq = ++scanSeqRef.current;
    lastScanPathRef.current = path;
    cancelledRef.current = false;
    setScanTarget(path);
    setScanStartedAt(Date.now());
    setScanFinishedAt(null);
    if (expectedBytesHint && expectedBytesHint > 0) {
      setScanExpectedBytes(expectedBytesHint);
      setScanExpectedSource("disk");
    } else {
      setScanExpectedBytes(null);
      setScanExpectedSource(null);
    }
    setLastScanProgress({ found: 0, bytes: 0, currentPath: path, dirs: 1, files: 0, skipped: 0 });
    if (openProgressModal) {
      setProgressModalOpen(true);
    }
    // Preflight: without the backend the Vite proxy answers 502 — surface a
    // plain-language hint instead of a raw gateway status code.
    if (!STATIC_MODE) {
      const health = await fetchHealth().catch(() => null);
      if (!health) {
        setScanning(false, null, t("scan.serverOffline"));
        setScanFinishedAt(Date.now());
        return;
      }
      // If caller did not provide disk usedBytes, resolve from disks or previous DuckDB scan
      if (!expectedBytesHint) {
        const norm = path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
        void (async () => {
          try {
            const diskRes = await fetchDisks();
            if (scanSeqRef.current !== seq) return;
            const disk = diskRes.disks.find((d) => d.path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === norm);
            if (disk && disk.usedBytes > 0) {
              setScanExpectedBytes(disk.usedBytes);
              setScanExpectedSource("disk");
              return;
            }
          } catch {
            /* ignore */
          }
          try {
            const histRes = await fetchScanHistory();
            if (scanSeqRef.current !== seq) return;
            const prev = histRes.scans.find((s) => s.root.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === norm && s.totalBytes > 0);
            if (prev) {
              setScanExpectedBytes(prev.totalBytes);
              setScanExpectedSource("history");
            }
          } catch {
            /* ignore */
          }
        })();
      }
    }
    setRecentScans(saveRecentScan(path));
    const initProgress = { found: 0, bytes: 0, currentPath: path, dirs: 1, files: 0, skipped: 0 };
    setScanning(true, initProgress);
    const skipNamesSet = new Set<string>([...(skipDeps ? DEP_SKIP_NAMES : []), ...(skipVcs ? VCS_SKIP_NAMES : [])]);
    const skipPaths: string[] = [];
    for (const item of excludeDirs) {
      if (isPathExclusion(item)) skipPaths.push(item);
      else skipNamesSet.add(item);
    }
    let handle: ScanHandle;
    try {
      handle = startServerScan(
        path,
        (p) => {
          setLastScanProgress(p);
          setScanning(true, p);
        },
        {
          skipNames: [...skipNamesSet],
          skipPaths,
          maxDepth: scanPrefs.maxDepth,
          minFileSize: scanPrefs.minFileSize,
          skipHidden: scanPrefs.skipHidden,
          followSymlinks: scanPrefs.followSymlinks,
          concurrency: scanPrefs.concurrency,
        },
      );
    } catch (e) {
      setScanning(false, null, e instanceof Error ? e.message : String(e));
      return;
    }
    handleRef.current = handle;
    void handle.done
      .then((snap) => {
        setScanFinishedAt(Date.now());
        let totalBytes = 0;
        let files = 0;
        let dirs = 0;
        const extBytes = new Map<string, number>();
        for (const e of snap.entries) {
          if (e.isDir) {
            dirs += 1;
          } else {
            files += 1;
            totalBytes += e.size;
            const k = e.ext || "(none)";
            extBytes.set(k, (extBytes.get(k) ?? 0) + e.size);
          }
        }
        let topExt: string | undefined;
        let topB = -1;
        for (const [k, v] of extBytes) {
          if (v > topB) {
            topB = v;
            topExt = k;
          }
        }
        setLastScanProgress({
          found: snap.entries.length,
          bytes: totalBytes,
          currentPath: snap.root,
          dirs,
          files,
          skipped: snap.skipped ?? 0,
          windowExt: topExt,
        });
        loadSnapshot(snap);
      })
      .catch((e: unknown) => {
        setScanFinishedAt(Date.now());
        const msg = e instanceof Error ? e.message : String(e);
        if (cancelledRef.current) {
          setScanning(false, null, t("scan.cancelled"));
        } else if (/\(50[234]\)|backend-offline|Failed to fetch|NetworkError/i.test(msg)) {
          setScanning(false, null, t("scan.serverOffline"));
        } else {
          setScanning(false, null, t("errors.scanFailed", { msg }));
        }
      })
      .finally(() => {
        handleRef.current = null;
      });
  };

  const cancelScan = () => {
    // The client resolves with the partial snapshot; .then() loads it.
    cancelledRef.current = true;
    void handleRef.current?.cancel();
  };

  // Continuous monitoring: periodically re-scan the watched root (server mode).
  useEffect(() => {
    if (STATIC_MODE || autoRescanSec <= 0) return;
    const id = setInterval(() => {
      if (!useAppStore.getState().scanning && lastScanPathRef.current) {
        void runScan(lastScanPathRef.current, false);
      }
    }, autoRescanSec * 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRescanSec, t]);

  const onImportFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    try {
      const snap = await parseSnapshotFile(file);
      loadSnapshot(snap);
    } catch {
      setImportError(t("drop.invalid"));
    }
  };

  const crumbs = tree && currentPath ? ancestorChain(tree, currentPath) : [];
  const currentNode = tree && currentPath ? findNode(tree, currentPath) : undefined;
  const progressPct =
    scanProgress && scanExpectedBytes && scanExpectedBytes > 0
      ? Math.min(99, Math.max(2, Math.round((scanProgress.bytes / scanExpectedBytes) * 100)))
      : scanProgress
        ? 35
        : 0;

  return (
    <div className="toolbar">
      <div className="toolbar-row">
        {STATIC_MODE ? (
          <span className="hint">{t("scan.staticHint")}</span>
        ) : (
          <>
            <input
              className="input grow"
              placeholder={t("toolbar.scanPath")}
              value={scanPath}
              list="persist-tracker-recent-scans"
              onChange={(e) => setScanPath(e.target.value)}
              disabled={scanning}
              aria-label={t("toolbar.scanPath")}
            />
            <datalist id="persist-tracker-recent-scans">
              {recentScans.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <label className="check">
              <input type="checkbox" checked={skipDeps} onChange={(e) => setSkipDeps(e.target.checked)} disabled={scanning} />
              {t("scan.skipDeps")}
            </label>
            <label className="check">
              <input type="checkbox" checked={skipVcs} onChange={(e) => setSkipVcs(e.target.checked)} disabled={scanning} />
              {t("scan.skipVcs")}
            </label>
            {scanning ? (
              <button type="button" className="btn danger" onClick={cancelScan}>
                {t("toolbar.cancel")}
              </button>
            ) : (
              <>
                <button type="button" className="btn primary" onClick={() => runScan(scanPath)}>
                  {t("toolbar.scan")}
                </button>
                <button type="button" className="btn scan-disk-btn" onClick={() => setDiskModalOpen(true)} title={t("scanDisk.subtitle")}>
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
                    <rect x="3" y="5" width="18" height="14" rx="2.5" />
                    <path d="M3 14h18" />
                    <circle cx="17.5" cy="16.5" r="1" fill="currentColor" />
                  </svg>
                  <span>{t("scanDisk.button")}</span>
                  {excludeDirs.length > 0 && <span className="scan-disk-badge">{excludeDirs.length}</span>}
                </button>
                <button type="button" className="btn scan-history-btn" onClick={() => setHistoryModalOpen(true)} title={t("scanHistory.subtitle")}>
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
                    <ellipse cx="12" cy="5" rx="8" ry="3" />
                    <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
                    <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
                  </svg>
                  <span>{t("scanHistory.button")}</span>
                </button>
              </>
            )}
            <label className="check">
              {t("toolbar.autoRescan")}
              <select
                className="input"
                value={autoRescanSec}
                onChange={(e) => setAutoRescanSec(Number(e.target.value))}
                aria-label={t("toolbar.autoRescan")}
              >
                <option value={0}>{t("common.off")}</option>
                <option value={30}>30{t("common.seconds")}</option>
                <option value={60}>60{t("common.seconds")}</option>
                <option value={300}>300{t("common.seconds")}</option>
              </select>
            </label>
          </>
        )}
        <button type="button" className="btn" disabled={!snapshot} onClick={() => snapshot && downloadSnapshot({ ...snapshot, manualTags })}>
          {t("toolbar.export")}
        </button>
        <label className="btn" style={{ display: "inline-flex", alignItems: "center" }}>
          {t("toolbar.import")}
          <input
            type="file"
            accept=".json,.zip,.tar,application/json,application/zip,application/x-tar"
            style={{ display: "none" }}
            onChange={(e) => {
              void onImportFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
        {scanning && (
          <button type="button" className="scan-inline-trigger" onClick={() => setProgressModalOpen(true)} title={t("scanProgress.expandHint")}>
            <div className="progress" role="progressbar">
              <i style={{ width: `${Math.max(4, progressPct)}%` }} />
            </div>
            <span className="scan-meta">
              {t("scan.scanning")} {t("scan.found", { count: scanProgress?.found ?? 0 })} · {formatBytes(scanProgress?.bytes ?? 0)}
              {scanProgress?.currentPath ? ` · ${scanProgress.currentPath}` : ""}
            </span>
          </button>
        )}
        {(scanError || importError) && (
          <span className="error-text" role="alert">
            {importError ?? scanError}
          </span>
        )}
      </div>
      <div className="toolbar-row">
        <nav className="crumbs" aria-label="breadcrumb">
          {crumbs.map((n, i) => (
            <span key={n.entry.path} style={{ display: "inline-flex", alignItems: "center" }}>
              {i > 0 && <span className="crumb-sep">/</span>}
              <button
                type="button"
                className={`crumb ${i === crumbs.length - 1 ? "current" : ""}`}
                title={n.entry.path}
                onClick={() => navigate(n.entry.path)}
              >
                {i === 0 ? n.entry.name || t("crumb.root") : n.entry.name}
              </button>
            </span>
          ))}
          {currentNode && (
            <span className="hint" style={{ marginLeft: 8 }}>
              {formatBytes(currentNode.size)} · {currentNode.fileCount} {t("status.files")}
            </span>
          )}
        </nav>
        <div className="grow" />
        <span className="hint">{t("toolbar.colorMode")}</span>
        <div className="seg" role="group" aria-label={t("toolbar.colorMode")}>
          {(
            [
              ["tag", t("toolbar.byTag")],
              ["ext", t("toolbar.byExt")],
              ["age", t("toolbar.byAge")],
            ] as [ColorMode, string][]
          ).map(([mode, label]) => (
            <button key={mode} type="button" className={colorMode === mode ? "active" : ""} onClick={() => setColorMode(mode)}>
              {label}
            </button>
          ))}
        </div>
        <label className="check">
          {t("toolbar.maxNodes")}
          <select className="input" value={maxNodes} onChange={(e) => setMaxNodes(Number(e.target.value))} aria-label={t("toolbar.maxNodes")}>
            {MAX_NODE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={cushion} onChange={(e) => setCushion(e.target.checked)} />
          {t("toolbar.cushion")}
        </label>
      </div>
      {!STATIC_MODE && (
        <>
          <ScanDiskModal
            open={diskModalOpen}
            initialPath={scanPath}
            recentScans={recentScans}
            onClose={() => setDiskModalOpen(false)}
            onStartScan={(nextPath, expectedBytes) => {
              setScanPath(nextPath);
              void runScan(nextPath, true, expectedBytes);
            }}
          />
          <ScanHistoryModal
            open={historyModalOpen}
            activeSnapshotId={snapshot?.id}
            onClose={() => setHistoryModalOpen(false)}
            onLoadSnapshot={(snap) => {
              setScanPath(snap.root);
              loadSnapshot(snap);
            }}
          />
          <ScanProgressModal
            open={progressModalOpen}
            targetPath={scanTarget}
            expectedBytes={scanExpectedBytes}
            expectedSource={scanExpectedSource}
            scanning={scanning}
            scanProgress={scanProgress ?? lastScanProgress}
            scanError={scanError}
            startedAt={scanStartedAt}
            finishedAt={scanFinishedAt}
            onMinimize={() => setProgressModalOpen(false)}
            onCancel={cancelScan}
            onClose={() => setProgressModalOpen(false)}
          />
        </>
      )}
    </div>
  );
}
