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
      if (!expectedBytesHint) {
        void resolveExpectedBytes(path, seq, scanSeqRef, (bytes, source) => {
          setScanExpectedBytes(bytes);
          setScanExpectedSource(source);
        });
      }
    }
    setRecentScans(saveRecentScan(path));
    const initProgress = { found: 0, bytes: 0, currentPath: path, dirs: 1, files: 0, skipped: 0 };
    setScanning(true, initProgress);
    const { skipNames, skipPaths } = buildScanFilters(skipDeps, skipVcs, excludeDirs);
    let handle: ScanHandle;
    try {
      handle = startServerScan(
        path,
        (p) => {
          setLastScanProgress(p);
          setScanning(true, p);
        },
        {
          skipNames,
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
        setLastScanProgress(summarizeSnapshotProgress(snap));
        loadSnapshot(snap);
      })
      .catch((e: unknown) => {
        setScanFinishedAt(Date.now());
        const msg = e instanceof Error ? e.message : String(e);
        if (cancelledRef.current) setScanning(false, null, t("scan.cancelled"));
        else if (/\(50[234]\)|backend-offline|Failed to fetch|NetworkError/i.test(msg)) setScanning(false, null, t("scan.serverOffline"));
        else setScanning(false, null, t("errors.scanFailed", { msg }));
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
  const progressPct = computeProgressPct(scanProgress, scanExpectedBytes);

  return (
    <div className="toolbar">
      <ToolbarPrimaryRow
        scanPath={scanPath}
        setScanPath={setScanPath}
        recentScans={recentScans}
        scanning={scanning}
        skipDeps={skipDeps}
        setSkipDeps={setSkipDeps}
        skipVcs={skipVcs}
        setSkipVcs={setSkipVcs}
        excludeCount={excludeDirs.length}
        autoRescanSec={autoRescanSec}
        setAutoRescanSec={setAutoRescanSec}
        hasSnapshot={Boolean(snapshot)}
        scanProgress={scanProgress}
        progressPct={progressPct}
        scanError={scanError}
        importError={importError}
        onScan={() => runScan(scanPath)}
        onCancel={cancelScan}
        onOpenDiskModal={() => setDiskModalOpen(true)}
        onOpenHistoryModal={() => setHistoryModalOpen(true)}
        onOpenProgressModal={() => setProgressModalOpen(true)}
        onExport={() => snapshot && downloadSnapshot({ ...snapshot, manualTags })}
        onImportFile={(file) => void onImportFile(file)}
      />
      <ToolbarViewRow
        crumbs={crumbs}
        currentNode={currentNode}
        colorMode={colorMode}
        maxNodes={maxNodes}
        cushion={cushion}
        navigate={navigate}
        setColorMode={setColorMode}
        setMaxNodes={setMaxNodes}
        setCushion={setCushion}
      />
      {!STATIC_MODE && (
        <ToolbarScanModals
          diskModalOpen={diskModalOpen}
          historyModalOpen={historyModalOpen}
          progressModalOpen={progressModalOpen}
          scanPath={scanPath}
          recentScans={recentScans}
          activeSnapshotId={snapshot?.id}
          scanTarget={scanTarget}
          scanExpectedBytes={scanExpectedBytes}
          scanExpectedSource={scanExpectedSource}
          scanning={scanning}
          scanProgress={scanProgress ?? lastScanProgress}
          scanError={scanError}
          scanStartedAt={scanStartedAt}
          scanFinishedAt={scanFinishedAt}
          onCloseDisk={() => setDiskModalOpen(false)}
          onStartScan={(nextPath, expectedBytes) => {
            setScanPath(nextPath);
            void runScan(nextPath, true, expectedBytes);
          }}
          onCloseHistory={() => setHistoryModalOpen(false)}
          onLoadSnapshot={(snap) => {
            setScanPath(snap.root);
            loadSnapshot(snap);
          }}
          onCloseProgress={() => setProgressModalOpen(false)}
          onCancelScan={cancelScan}
        />
      )}
    </div>
  );
}

interface ToolbarScanModalsProps {
  diskModalOpen: boolean;
  historyModalOpen: boolean;
  progressModalOpen: boolean;
  scanPath: string;
  recentScans: string[];
  activeSnapshotId?: string;
  scanTarget: string;
  scanExpectedBytes: number | null;
  scanExpectedSource: "disk" | "history" | null;
  scanning: boolean;
  scanProgress: ReturnType<typeof useAppStore.getState>["scanProgress"];
  scanError: string | null;
  scanStartedAt: number;
  scanFinishedAt: number | null;
  onCloseDisk: () => void;
  onStartScan: (nextPath: string, expectedBytes?: number) => void;
  onCloseHistory: () => void;
  onLoadSnapshot: (snap: Parameters<ReturnType<typeof useAppStore.getState>["loadSnapshot"]>[0]) => void;
  onCloseProgress: () => void;
  onCancelScan: () => void;
}

function ToolbarScanModals(p: ToolbarScanModalsProps) {
  return (
    <>
      <ScanDiskModal
        open={p.diskModalOpen}
        initialPath={p.scanPath}
        recentScans={p.recentScans}
        onClose={p.onCloseDisk}
        onStartScan={p.onStartScan}
      />
      <ScanHistoryModal
        open={p.historyModalOpen}
        activeSnapshotId={p.activeSnapshotId}
        onClose={p.onCloseHistory}
        onLoadSnapshot={p.onLoadSnapshot}
      />
      <ScanProgressModal
        open={p.progressModalOpen}
        targetPath={p.scanTarget}
        expectedBytes={p.scanExpectedBytes}
        expectedSource={p.scanExpectedSource}
        scanning={p.scanning}
        scanProgress={p.scanProgress}
        scanError={p.scanError}
        startedAt={p.scanStartedAt}
        finishedAt={p.scanFinishedAt}
        onMinimize={p.onCloseProgress}
        onCancel={p.onCancelScan}
        onClose={p.onCloseProgress}
      />
    </>
  );
}

function computeProgressPct(scanProgress: { bytes: number } | null, scanExpectedBytes: number | null) {
  if (!scanProgress) return 0;
  if (scanExpectedBytes && scanExpectedBytes > 0) return Math.min(99, Math.max(2, Math.round((scanProgress.bytes / scanExpectedBytes) * 100)));
  return 35;
}

function buildScanFilters(skipDeps: boolean, skipVcs: boolean, excludeDirs: string[]) {
  const skipNamesSet = new Set<string>([...(skipDeps ? DEP_SKIP_NAMES : []), ...(skipVcs ? VCS_SKIP_NAMES : [])]);
  const skipPaths: string[] = [];
  for (const item of excludeDirs) {
    if (isPathExclusion(item)) skipPaths.push(item);
    else skipNamesSet.add(item);
  }
  return { skipNames: [...skipNamesSet], skipPaths };
}

function summarizeSnapshotProgress(snap: { root: string; skipped?: number; entries: { isDir: boolean; size: number; ext: string }[] }) {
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
  return { found: snap.entries.length, bytes: totalBytes, currentPath: snap.root, dirs, files, skipped: snap.skipped ?? 0, windowExt: topExt };
}

async function resolveExpectedBytes(
  path: string,
  seq: number,
  scanSeqRef: React.RefObject<number>,
  onResolved: (bytes: number, source: "disk" | "history") => void,
) {
  const norm = path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  try {
    const diskRes = await fetchDisks();
    if (scanSeqRef.current !== seq) return;
    const disk = diskRes.disks.find((d) => d.path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === norm);
    if (disk && disk.usedBytes > 0) {
      onResolved(disk.usedBytes, "disk");
      return;
    }
  } catch {
    /* ignore */
  }
  try {
    const histRes = await fetchScanHistory();
    if (scanSeqRef.current !== seq) return;
    const prev = histRes.scans.find((s) => s.root.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === norm && s.totalBytes > 0);
    if (prev) onResolved(prev.totalBytes, "history");
  } catch {
    /* ignore */
  }
}

interface ToolbarPrimaryRowProps {
  scanPath: string;
  setScanPath: (p: string) => void;
  recentScans: string[];
  scanning: boolean;
  skipDeps: boolean;
  setSkipDeps: (v: boolean) => void;
  skipVcs: boolean;
  setSkipVcs: (v: boolean) => void;
  excludeCount: number;
  autoRescanSec: number;
  setAutoRescanSec: (v: number) => void;
  hasSnapshot: boolean;
  scanProgress: ReturnType<typeof useAppStore.getState>["scanProgress"];
  progressPct: number;
  scanError: string | null;
  importError: string | null;
  onScan: () => void;
  onCancel: () => void;
  onOpenDiskModal: () => void;
  onOpenHistoryModal: () => void;
  onOpenProgressModal: () => void;
  onExport: () => void;
  onImportFile: (file: File | undefined) => void;
}

function ToolbarPrimaryRow(p: ToolbarPrimaryRowProps) {
  const { t } = useTranslation();
  return (
    <div className="toolbar-row">
      {STATIC_MODE ? (
        <span className="hint">{t("scan.staticHint")}</span>
      ) : (
        <>
          <input
            className="input grow"
            placeholder={t("toolbar.scanPath")}
            value={p.scanPath}
            list="persist-tracker-recent-scans"
            onChange={(e) => p.setScanPath(e.target.value)}
            disabled={p.scanning}
            aria-label={t("toolbar.scanPath")}
          />
          <datalist id="persist-tracker-recent-scans">
            {p.recentScans.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
          <label className="check">
            <input type="checkbox" checked={p.skipDeps} onChange={(e) => p.setSkipDeps(e.target.checked)} disabled={p.scanning} />
            {t("scan.skipDeps")}
          </label>
          <label className="check">
            <input type="checkbox" checked={p.skipVcs} onChange={(e) => p.setSkipVcs(e.target.checked)} disabled={p.scanning} />
            {t("scan.skipVcs")}
          </label>
          {p.scanning ? (
            <button type="button" className="btn danger" onClick={p.onCancel}>
              {t("toolbar.cancel")}
            </button>
          ) : (
            <ToolbarScanButtons
              excludeCount={p.excludeCount}
              onScan={p.onScan}
              onOpenDiskModal={p.onOpenDiskModal}
              onOpenHistoryModal={p.onOpenHistoryModal}
            />
          )}
          <label className="check">
            {t("toolbar.autoRescan")}
            <select
              className="input"
              value={p.autoRescanSec}
              onChange={(e) => p.setAutoRescanSec(Number(e.target.value))}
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
      <button type="button" className="btn" disabled={!p.hasSnapshot} onClick={p.onExport}>
        {t("toolbar.export")}
      </button>
      <label className="btn" style={{ display: "inline-flex", alignItems: "center" }}>
        {t("toolbar.import")}
        <input
          type="file"
          accept=".json,.zip,.tar,application/json,application/zip,application/x-tar"
          style={{ display: "none" }}
          onChange={(e) => {
            p.onImportFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </label>
      {p.scanning && (
        <button type="button" className="scan-inline-trigger" onClick={p.onOpenProgressModal} title={t("scanProgress.expandHint")}>
          <div className="progress" role="progressbar">
            <i style={{ width: `${Math.max(4, p.progressPct)}%` }} />
          </div>
          <span className="scan-meta">
            {t("scan.scanning")} {t("scan.found", { count: p.scanProgress?.found ?? 0 })} · {formatBytes(p.scanProgress?.bytes ?? 0)}
            {p.scanProgress?.currentPath ? ` · ${p.scanProgress.currentPath}` : ""}
          </span>
        </button>
      )}
      {(p.scanError || p.importError) && (
        <span className="error-text" role="alert">
          {p.importError ?? p.scanError}
        </span>
      )}
    </div>
  );
}

interface ToolbarScanButtonsProps {
  excludeCount: number;
  onScan: () => void;
  onOpenDiskModal: () => void;
  onOpenHistoryModal: () => void;
}

function ToolbarScanButtons({ excludeCount, onScan, onOpenDiskModal, onOpenHistoryModal }: ToolbarScanButtonsProps) {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" className="btn primary" onClick={onScan}>
        {t("toolbar.scan")}
      </button>
      <button type="button" className="btn scan-disk-btn" onClick={onOpenDiskModal} title={t("scanDisk.subtitle")}>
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
        {excludeCount > 0 && <span className="scan-disk-badge">{excludeCount}</span>}
      </button>
      <button type="button" className="btn scan-history-btn" onClick={onOpenHistoryModal} title={t("scanHistory.subtitle")}>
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
  );
}

interface ToolbarViewRowProps {
  crumbs: ReturnType<typeof ancestorChain>;
  currentNode: ReturnType<typeof findNode>;
  colorMode: ColorMode;
  maxNodes: number;
  cushion: boolean;
  navigate: (path: string) => void;
  setColorMode: (mode: ColorMode) => void;
  setMaxNodes: (n: number) => void;
  setCushion: (v: boolean) => void;
}

function ToolbarViewRow({ crumbs, currentNode, colorMode, maxNodes, cushion, navigate, setColorMode, setMaxNodes, setCushion }: ToolbarViewRowProps) {
  const { t } = useTranslation();
  return (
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
  );
}
