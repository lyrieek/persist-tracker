import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../domain/format";
import type { ScanRatePoint } from "../domain/types";
import { useAppStore, type ScanProgress } from "../state/store";
import { getSkin } from "../theme/skins";
import { ScanProgressGrid } from "./scan-progress/ScanProgressGrid";
import { ScanRateChart } from "./scan-progress/ScanRateChart";
import {
  COLS,
  MB,
  classifyExt,
  formatDuration,
  formatRate,
  formatRulerBytes,
  type GridUnitScale,
  type ProgressCheckpoint,
  type RateSample,
} from "./scan-progress/utils";

export interface ScanProgressModalProps {
  open: boolean;
  targetPath: string;
  expectedBytes?: number | null;
  expectedSource?: "disk" | "history" | null;
  scanning: boolean;
  scanProgress: ScanProgress | null;
  scanError: string | null;
  startedAt: number;
  finishedAt: number | null;
  onMinimize: () => void;
  onCancel: () => void;
  onClose: () => void;
}

export function ScanProgressModal({
  open,
  targetPath,
  expectedBytes = null,
  expectedSource = null,
  scanning,
  scanProgress,
  scanError,
  startedAt,
  finishedAt,
  onMinimize,
  onCancel,
  onClose,
}: ScanProgressModalProps) {
  const { t } = useTranslation();
  const skinId = useAppStore((s) => s.skin);
  const skin = useMemo(() => getSkin(skinId), [skinId]);

  const [unitBytes, setUnitBytes] = useState<GridUnitScale>(104857600);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [chartPoints, setChartPoints] = useState<ScanRatePoint[]>([]);

  const checkpointsRef = useRef<ProgressCheckpoint[]>([]);
  const rateSamplesRef = useRef<RateSample[]>([]);
  const prevRateRef = useRef<{ t: number; bytes: number; files: number }>({
    t: startedAt,
    bytes: 0,
    files: 0,
  });
  const lastRecordedBytesRef = useRef(-1);

  useEffect(() => {
    checkpointsRef.current = [];
    rateSamplesRef.current = [];
    prevRateRef.current = { t: startedAt, bytes: 0, files: 0 };
    lastRecordedBytesRef.current = -1;
    setChartPoints([]);
  }, [startedAt]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (scanning) onMinimize();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, scanning, onMinimize, onClose]);

  useEffect(() => {
    if (!open || !scanning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [open, scanning]);

  useEffect(() => {
    if (!scanProgress) return;
    const now = Date.now();
    const files = scanProgress.files ?? scanProgress.found;

    const samples = rateSamplesRef.current;
    samples.push({ t: now, bytes: scanProgress.bytes, files });
    const cutoff = now - 2500;
    while (samples.length > 2 && samples[0]!.t < cutoff) samples.shift();

    const prev = prevRateRef.current;
    if (scanProgress.bytes !== prev.bytes || files !== prev.files) {
      const dt = Math.max(0.05, (now - prev.t) / 1000);
      const bps = Math.max(0, Math.round((scanProgress.bytes - prev.bytes) / dt));
      const fps = Math.max(0, Math.round((files - prev.files) / dt));
      prevRateRef.current = { t: now, bytes: scanProgress.bytes, files };
      setChartPoints((old) => {
        const next = [...old, { t: Math.max(0, now - startedAt), bps, fps }];
        if (next.length <= 100) return next;
        const thinned: ScanRatePoint[] = [];
        for (let i = 0; i < next.length; i += 2) {
          const a = next[i]!;
          const b = next[i + 1];
          if (!b) thinned.push(a);
          else {
            thinned.push({
              t: Math.round((a.t + b.t) / 2),
              bps: Math.round((a.bps + b.bps) / 2),
              fps: Math.round((a.fps + b.fps) / 2),
            });
          }
        }
        return thinned;
      });
    }

    if (checkpointsRef.current.length === 0 || scanProgress.bytes - lastRecordedBytesRef.current >= 2 * MB) {
      lastRecordedBytesRef.current = scanProgress.bytes;
      const ext = scanProgress.windowExt ?? "";
      checkpointsRef.current.push({
        bytes: scanProgress.bytes,
        ext,
        category: classifyExt(ext),
        path: scanProgress.currentPath,
      });
    }
  }, [scanProgress, startedAt]);

  const {
    bytes,
    filesCount,
    dirsCount,
    skippedCount,
    currentPath,
    fullCells,
    activeFraction,
    usedCells,
    hasExpected,
    expectedCells,
    totalVisibleCells,
    totalRows,
    progressPct,
    missingGapBytes,
    showGapHint,
    elapsedMs,
  } = deriveProgressMetrics(scanProgress, targetPath, unitBytes, expectedBytes, scanning, scanError, finishedAt, nowMs, startedAt);

  const { bytesPerSec, filesPerSec } = useMemo(
    () => computeThroughput(rateSamplesRef.current, bytes, filesCount, elapsedMs),
    [bytes, filesCount, elapsedMs],
  );

  const isSmallFileDense = scanning && filesPerSec > 400 && bytesPerSec < 8 * MB;

  if (!open) return null;

  const scaleLabel = formatRulerBytes(unitBytes);
  const rowScaleLabel = formatRulerBytes(COLS * unitBytes);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="scan-progress-title">
      <div className="modal-card scan-progress-modal" onClick={(e) => e.stopPropagation()}>
        <ScanProgressHeader
          scanning={scanning}
          scanError={scanError}
          targetPath={targetPath}
          unitBytes={unitBytes}
          setUnitBytes={setUnitBytes}
          onMinimize={onMinimize}
          onClose={onClose}
        />

        <div className="scan-progress-body">
          <ScanKpiGrid
            bytes={bytes}
            expectedBytes={expectedBytes}
            hasExpected={hasExpected}
            scanning={scanning}
            fullCells={fullCells}
            expectedCells={expectedCells}
            scaleLabel={scaleLabel}
            rowScaleLabel={rowScaleLabel}
            filesCount={filesCount}
            dirsCount={dirsCount}
            skippedCount={skippedCount}
            bytesPerSec={bytesPerSec}
            filesPerSec={filesPerSec}
            elapsedMs={elapsedMs}
          />

          <div className="scan-current-bar">
            <span className="scan-current-label">{t("scanProgress.currentPath")}</span>
            <span className="scan-current-path" title={currentPath}>
              {currentPath}
            </span>
            {isSmallFileDense && <span className="scan-small-files-pill">{t("scanProgress.smallFilesHint")}</span>}
          </div>

          <ScanProgressGrid
            open={open}
            startedAt={startedAt}
            scanning={scanning}
            bytes={bytes}
            fullCells={fullCells}
            activeFraction={activeFraction}
            usedCells={usedCells}
            totalVisibleCells={totalVisibleCells}
            totalRows={totalRows}
            unitBytes={unitBytes}
            skin={skin}
            checkpointsRef={checkpointsRef}
          />

          <ScanRateChart
            startedAt={startedAt}
            scanning={scanning}
            scanError={scanError}
            bytes={bytes}
            expectedBytes={expectedBytes}
            expectedSource={expectedSource}
            hasExpected={hasExpected}
            progressPct={progressPct}
            showGapHint={showGapHint}
            missingGapBytes={missingGapBytes}
            chartPoints={chartPoints}
          />
        </div>

        <ScanProgressFooter
          scanning={scanning}
          scanError={scanError}
          bytes={bytes}
          filesCount={filesCount}
          elapsedMs={elapsedMs}
          onMinimize={onMinimize}
          onCancel={onCancel}
          onClose={onClose}
        />
      </div>
    </div>
  );
}

function deriveProgressMetrics(
  scanProgress: ScanProgress | null,
  targetPath: string,
  unitBytes: GridUnitScale,
  expectedBytes: number | null,
  scanning: boolean,
  scanError: string | null,
  finishedAt: number | null,
  nowMs: number,
  startedAt: number,
) {
  const bytes = scanProgress?.bytes ?? 0;
  const found = scanProgress?.found ?? 0;
  const filesCount = scanProgress?.files ?? found;
  const dirsCount = scanProgress?.dirs ?? 0;
  const skippedCount = scanProgress?.skipped ?? 0;
  const currentPath = scanProgress?.currentPath ?? targetPath;
  const fullCells = Math.floor(bytes / unitBytes);
  const activeFraction = (bytes % unitBytes) / unitBytes;
  const usedCells = fullCells + (activeFraction > 0 ? 1 : 0);
  const hasExpected = Boolean(expectedBytes && expectedBytes > 0);
  const expectedCells = hasExpected ? Math.max(1, Math.ceil(expectedBytes! / unitBytes)) : 0;
  const totalVisibleCells = scanning
    ? hasExpected
      ? Math.max(expectedCells, usedCells)
      : Math.max(80, (Math.floor(fullCells / COLS) + 2) * COLS)
    : Math.max(0, usedCells);
  const totalRows = Math.max(1, Math.ceil(totalVisibleCells / COLS));
  const progressPct: number | null = !scanning && !scanError ? 100 : hasExpected ? Math.min(99, Math.max(0, (bytes / expectedBytes!) * 100)) : null;
  const missingGapBytes = !scanning && !scanError && hasExpected && expectedBytes! > bytes ? expectedBytes! - bytes : 0;
  const showGapHint = missingGapBytes > Math.max(50 * MB, (expectedBytes ?? 0) * 0.05);
  const elapsedMs = (finishedAt ?? nowMs) - startedAt;
  return {
    bytes,
    filesCount,
    dirsCount,
    skippedCount,
    currentPath,
    fullCells,
    activeFraction,
    usedCells,
    hasExpected,
    expectedCells,
    totalVisibleCells,
    totalRows,
    progressPct,
    missingGapBytes,
    showGapHint,
    elapsedMs,
  };
}

function computeThroughput(samples: { t: number; bytes: number; files: number }[], bytes: number, filesCount: number, elapsedMs: number) {
  if (samples.length >= 2) {
    const first = samples[0]!;
    const last = samples.at(-1)!;
    const dt = (last.t - first.t) / 1000;
    if (dt >= 0.2) {
      return {
        bytesPerSec: Math.max(0, (last.bytes - first.bytes) / dt),
        filesPerSec: Math.max(0, (last.files - first.files) / dt),
      };
    }
  }
  const sec = Math.max(0.2, elapsedMs / 1000);
  return { bytesPerSec: bytes / sec, filesPerSec: filesCount / sec };
}

interface ScanProgressHeaderProps {
  scanning: boolean;
  scanError: string | null;
  targetPath: string;
  unitBytes: GridUnitScale;
  setUnitBytes: (v: GridUnitScale) => void;
  onMinimize: () => void;
  onClose: () => void;
}

function ScanProgressHeader({ scanning, scanError, targetPath, unitBytes, setUnitBytes, onMinimize, onClose }: ScanProgressHeaderProps) {
  const { t } = useTranslation();
  return (
    <div className="modal-header">
      <div className="scan-progress-title-wrap">
        <h2 id="scan-progress-title" className="modal-title">
          {scanning ? t("scanProgress.titleScanning") : scanError ? t("scanProgress.titleError") : t("scanProgress.titleDone")}
        </h2>
        <span className="scan-progress-path-badge" title={targetPath}>
          {targetPath}
        </span>
      </div>
      <div className="scan-progress-header-actions">
        <div className="seg" role="group" aria-label={t("scanProgress.scaleLabel")}>
          {(
            [
              [10485760, "10MB"],
              [104857600, "100MB"],
              [1073741824, "1GB"],
            ] as const
          ).map(([val, label]) => (
            <button key={val} type="button" className={`seg-btn ${unitBytes === val ? "active" : ""}`} onClick={() => setUnitBytes(val)}>
              {label}
            </button>
          ))}
        </div>
        {scanning && (
          <button type="button" className="btn" onClick={onMinimize} title={t("scanProgress.minimizeHint")}>
            {t("scanProgress.minimize")}
          </button>
        )}
        <button type="button" className="btn modal-close" onClick={scanning ? onMinimize : onClose} aria-label={t("common.close")}>
          ×
        </button>
      </div>
    </div>
  );
}

interface ScanKpiGridProps {
  bytes: number;
  expectedBytes: number | null;
  hasExpected: boolean;
  scanning: boolean;
  fullCells: number;
  expectedCells: number;
  scaleLabel: string;
  rowScaleLabel: string;
  filesCount: number;
  dirsCount: number;
  skippedCount: number;
  bytesPerSec: number;
  filesPerSec: number;
  elapsedMs: number;
}

function ScanKpiGrid(p: ScanKpiGridProps) {
  const { t } = useTranslation();
  return (
    <div className="scan-kpi-grid">
      <div className="scan-kpi-card">
        <div className="scan-kpi-label">{t("scanProgress.scannedSize")}</div>
        <div className="scan-kpi-value">
          {formatBytes(p.bytes)}
          {p.hasExpected && <span className="scan-kpi-denom"> / {formatBytes(p.expectedBytes!)}</span>}
        </div>
        <div className="scan-kpi-sub">
          {p.hasExpected && p.scanning
            ? t("scanProgress.blocksProgress", { done: p.fullCells, total: p.expectedCells, scale: p.scaleLabel })
            : t("scanProgress.blocksCount", { count: p.fullCells, scale: p.scaleLabel })}
        </div>
      </div>
      <div className="scan-kpi-card">
        <div className="scan-kpi-label">{t("scanProgress.itemsScanned")}</div>
        <div className="scan-kpi-value">{p.filesCount.toLocaleString()}</div>
        <div className="scan-kpi-sub">
          {t("scanProgress.dirsAndSkipped", { dirs: p.dirsCount.toLocaleString(), skipped: p.skippedCount.toLocaleString() })}
        </div>
      </div>
      <div className="scan-kpi-card">
        <div className="scan-kpi-label">{t("scanProgress.throughput")}</div>
        <div className="scan-kpi-value">{formatRate(p.bytesPerSec)}</div>
        <div className="scan-kpi-sub">{Math.round(p.filesPerSec).toLocaleString()} files/s</div>
      </div>
      <div className="scan-kpi-card">
        <div className="scan-kpi-label">{t("scanProgress.elapsed")}</div>
        <div className="scan-kpi-value">{formatDuration(p.elapsedMs)}</div>
        <div className="scan-kpi-sub">{t("scanProgress.gridLegendScale", { cell: p.scaleLabel, row: p.rowScaleLabel })}</div>
      </div>
    </div>
  );
}

interface ScanProgressFooterProps {
  scanning: boolean;
  scanError: string | null;
  bytes: number;
  filesCount: number;
  elapsedMs: number;
  onMinimize: () => void;
  onCancel: () => void;
  onClose: () => void;
}

function ScanProgressFooter({ scanning, scanError, bytes, filesCount, elapsedMs, onMinimize, onCancel, onClose }: ScanProgressFooterProps) {
  const { t } = useTranslation();
  return (
    <div className="modal-footer">
      <div className="modal-footer-summary hint">
        {scanError ||
          (scanning
            ? t("scanProgress.footerScanning")
            : t("scanProgress.footerDone", {
                size: formatBytes(bytes),
                files: filesCount.toLocaleString(),
                elapsed: formatDuration(elapsedMs),
              }))}
      </div>
      <div className="modal-footer-actions">
        {scanning ? (
          <>
            <button type="button" className="btn" onClick={onMinimize}>
              {t("scanProgress.minimize")}
            </button>
            <button type="button" className="btn danger" onClick={onCancel}>
              {t("scanProgress.cancelKeepPartial")}
            </button>
          </>
        ) : (
          <button type="button" className="btn primary" onClick={onClose}>
            {t("scanProgress.enterAnalysis")}
          </button>
        )}
      </div>
    </div>
  );
}
