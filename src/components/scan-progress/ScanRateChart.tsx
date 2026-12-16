import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../../domain/format";
import type { ScanRatePoint } from "../../domain/types";
import { formatRate, MB } from "./utils";

export interface ScanRateChartProps {
  startedAt: number;
  scanning: boolean;
  scanError: string | null;
  bytes: number;
  expectedBytes: number | null;
  expectedSource: "disk" | "history" | null;
  hasExpected: boolean;
  progressPct: number | null;
  showGapHint: boolean;
  missingGapBytes: number;
  chartPoints: ScanRatePoint[];
}

/** Live throughput/file-rate SVG line chart and bottom capacity progress rail. */
export function ScanRateChart({
  startedAt,
  scanning,
  scanError,
  bytes,
  expectedBytes,
  expectedSource,
  hasExpected,
  progressPct,
  showGapHint,
  missingGapBytes,
  chartPoints,
}: ScanRateChartProps) {
  const { t } = useTranslation();
  const [chartMetric, setChartMetric] = useState<"bps" | "fps">("bps");
  const [hoverChartIdx, setHoverChartIdx] = useState<number | null>(null);

  useEffect(() => {
    setHoverChartIdx(null);
  }, [startedAt]);

  const vals = chartPoints.map((p) => (chartMetric === "bps" ? p.bps : p.fps));
  const peak = vals.length > 0 ? Math.max(...vals) : 0;
  let sum = 0;
  for (const v of vals) sum += v;
  const avg = vals.length > 0 ? sum / vals.length : 0;
  const floor = chartMetric === "bps" ? 10 * MB : 100;
  const yMax = Math.max(peak * 1.15, floor);
  const W = 600;
  const H = 68;
  const PAD = 4;
  const coords = chartPoints.map((p, i) => {
    const x = chartPoints.length <= 1 ? W : (i / (chartPoints.length - 1)) * W;
    const v = chartMetric === "bps" ? p.bps : p.fps;
    const y = H - PAD - (Math.min(yMax, v) / yMax) * (H - PAD * 2);
    return { x, y, p, v };
  });
  const linePath = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath = coords.length >= 2 ? `${linePath} L${coords.at(-1)!.x.toFixed(1)},${H} L${coords[0]!.x.toFixed(1)},${H} Z` : "";
  const avgY = H - PAD - (Math.min(yMax, avg) / yMax) * (H - PAD * 2);
  const strokeColor = chartMetric === "bps" ? "var(--accent)" : "var(--ok)";
  const hoveredPt = hoverChartIdx !== null ? coords[hoverChartIdx] : null;
  const fmtVal = (v: number) => (chartMetric === "bps" ? formatRate(v) : `${Math.round(v).toLocaleString()} files/s`);

  return (
    <div className="scan-cap-progress">
      <div className="scan-cap-meta">
        <div className="scan-chart-head-left">
          <span className="scan-cap-label">
            {!scanning && !scanError
              ? t("scanProgress.capDone")
              : hasExpected
                ? expectedSource === "history"
                  ? t("scanProgress.capRefHistory")
                  : t("scanProgress.capRefDisk")
                : t("scanProgress.capUnknown")}
          </span>
          {showGapHint && <span className="scan-cap-gap">· {t("scanProgress.capGapHint", { gap: formatBytes(missingGapBytes) })}</span>}
        </div>
        <div className="scan-chart-head-right">
          <div className="seg" role="group" aria-label={t("scanProgress.rateMetric")}>
            <button type="button" className={`seg-btn ${chartMetric === "bps" ? "active" : ""}`} onClick={() => setChartMetric("bps")}>
              MB/s
            </button>
            <button type="button" className={`seg-btn ${chartMetric === "fps" ? "active" : ""}`} onClick={() => setChartMetric("fps")}>
              files/s
            </button>
          </div>
          <span className="scan-cap-numbers">
            {progressPct !== null ? (
              <>
                <b>{progressPct === 100 ? "100%" : `${progressPct.toFixed(1)}%`}</b>
                {hasExpected && (
                  <span className="scan-cap-ratio">
                    {" "}
                    ({formatBytes(bytes)} / {formatBytes(expectedBytes!)})
                  </span>
                )}
              </>
            ) : (
              <b>{formatBytes(bytes)}</b>
            )}
          </span>
        </div>
      </div>

      <div className="scan-rate-chart-wrap">
        <div className="scan-rate-stats">
          <span>
            {t("scanProgress.peakRate")}: <b>{fmtVal(peak)}</b>
          </span>
          <span>
            {t("scanProgress.avgRate")}: <b>{fmtVal(avg)}</b>
          </span>
          {hoveredPt && (
            <span className="scan-rate-hover-val">
              +{(hoveredPt.p.t / 1000).toFixed(1)}s · <b>{fmtVal(hoveredPt.v)}</b>
            </span>
          )}
        </div>
        <svg
          className="scan-rate-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          onMouseMove={(e) => {
            if (coords.length === 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const idx = Math.min(coords.length - 1, Math.round(relX * (coords.length - 1)));
            setHoverChartIdx(idx);
          }}
          onMouseLeave={() => setHoverChartIdx(null)}
        >
          {vals.length > 0 && <line x1={0} y1={avgY} x2={W} y2={avgY} stroke="var(--muted)" strokeWidth="1" strokeDasharray="4 4" opacity="0.45" />}
          {areaPath && <path d={areaPath} fill={strokeColor} opacity="0.16" />}
          {linePath && <path d={linePath} fill="none" stroke={strokeColor} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
          {hoveredPt && (
            <>
              <line x1={hoveredPt.x} y1={0} x2={hoveredPt.x} y2={H} stroke="var(--text)" strokeWidth="1" opacity="0.35" />
              <circle cx={hoveredPt.x} cy={hoveredPt.y} r="3.5" fill={strokeColor} />
            </>
          )}
        </svg>
      </div>

      <div
        className="scan-cap-track slim"
        role="progressbar"
        aria-valuenow={progressPct !== null ? Math.round(progressPct) : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`scan-cap-fill ${!scanning && !scanError ? "done" : progressPct === null ? "indeterminate" : ""}`}
          style={progressPct !== null ? { width: `${Math.max(progressPct > 0 ? 1.5 : 0, progressPct)}%` } : undefined}
        />
      </div>
    </div>
  );
}
