import { useTranslation } from "react-i18next";
import { formatBytes, formatCount } from "../../domain/format";
import type { SnapshotDiff } from "../../domain/diff";
import type { ScanRecord } from "../../api/client";

export interface HistoryDiffPanelProps {
  diffView: { prev: ScanRecord; curr: ScanRecord; diff: SnapshotDiff };
  diffCopied: boolean;
  filterOpen: boolean;
  filterRef: React.RefObject<HTMLDivElement | null>;
  mergeWithinBytes: boolean;
  mergeWithinRatio: boolean;
  onBack: () => void;
  onCopy: () => void;
  onToggleFilter: () => void;
  onSetMergeWithinBytes: (v: boolean) => void;
  onSetMergeWithinRatio: (v: boolean) => void;
}

export function HistoryDiffPanel({
  diffView,
  diffCopied,
  filterOpen,
  filterRef,
  mergeWithinBytes,
  mergeWithinRatio,
  onBack,
  onCopy,
  onToggleFilter,
  onSetMergeWithinBytes,
  onSetMergeWithinRatio,
}: HistoryDiffPanelProps) {
  const { t } = useTranslation();
  return (
    <div className="history-diff-panel">
      <div className="history-diff-head">
        <button type="button" className="btn sm" onClick={onBack}>
          ← {t("scanHistory.backToList")}
        </button>
        <div className="history-diff-title">
          <b>{diffView.curr.label || diffView.curr.root}</b>
          <span className="hint">
            {new Date(diffView.prev.generatedAt).toLocaleString()} → {new Date(diffView.curr.generatedAt).toLocaleString()}
          </span>
        </div>
        <div className="history-diff-actions">
          <button type="button" className="btn sm" onClick={onCopy} title={t("scanHistory.diffCopyHint")}>
            {diffCopied ? `✓ ${t("scanHistory.diffCopied")}` : t("scanHistory.diffCopy")}
          </button>
          <div className="history-diff-filter-wrap" ref={filterRef}>
            <button
              type="button"
              className={`btn sm history-diff-filter-btn${filterOpen ? " active" : ""}`}
              onClick={onToggleFilter}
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
                  <input type="checkbox" checked={mergeWithinBytes} onChange={(e) => onSetMergeWithinBytes(e.target.checked)} />
                  <span>{t("scanHistory.diffMergeWithinBytes")}</span>
                </label>
                <label className="history-diff-filter-option">
                  <input type="checkbox" checked={mergeWithinRatio} onChange={(e) => onSetMergeWithinRatio(e.target.checked)} />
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
  );
}
