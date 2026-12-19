import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchDisks, type DiskInfo, type DriveKind } from "../api/client";
import { formatBytes } from "../domain/format";
import { useAppStore } from "../state/store";

export interface ScanDiskModalProps {
  open: boolean;
  initialPath: string;
  recentScans: string[];
  onClose: () => void;
  onStartScan: (path: string, expectedBytes?: number) => void;
}

interface ExcludePreset {
  id: string;
  labelKey: string;
  names: string[];
}

export const EXCLUDE_PRESETS: ExcludePreset[] = [
  {
    id: "deps",
    labelKey: "scanDisk.presetDeps",
    names: ["node_modules", ".pnpm-store", "venv", ".venv", "__pycache__"],
  },
  {
    id: "vcs",
    labelKey: "scanDisk.presetVcs",
    names: [".git", ".hg", ".svn"],
  },
  {
    id: "build",
    labelKey: "scanDisk.presetBuild",
    names: ["dist", "build", "target", ".next", "out"],
  },
  {
    id: "system",
    labelKey: "scanDisk.presetSystem",
    names: ["$RECYCLE.BIN", "System Volume Information", "Recovery"],
  },
];

const DEPTH_OPTIONS = [0, 3, 5, 10, 20];
const MIN_SIZE_OPTIONS = [
  { value: 0, labelKey: "scanDisk.sizeAll" },
  { value: 100 * 1024, label: "≥ 100 KB" },
  { value: 1024 * 1024, label: "≥ 1 MB" },
  { value: 10 * 1024 * 1024, label: "≥ 10 MB" },
  { value: 100 * 1024 * 1024, label: "≥ 100 MB" },
];
const CONCURRENCY_OPTIONS = [8, 16, 32];

export function isPathExclusion(entry: string): boolean {
  return entry.includes("/") || entry.includes("\\") || /^[a-zA-Z]:/.test(entry);
}

function DriveIcon({ kind }: { kind: DriveKind }) {
  if (kind === "removable") {
    return (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <rect x="6" y="3" width="12" height="14" rx="2" />
        <path d="M9 17v4h6v-4" />
        <path d="M10 7h4" />
      </svg>
    );
  }
  if (kind === "network") {
    return (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <rect x="3" y="4" width="18" height="8" rx="2" />
        <path d="M12 12v4" />
        <path d="M5 16h14" />
        <circle cx="12" cy="19" r="2" />
      </svg>
    );
  }
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M3 14h18" />
      <circle cx="17.5" cy="16.5" r="1" fill="currentColor" />
      <path d="M7 16.5h5" />
    </svg>
  );
}

function usageTone(pct: number): "normal" | "warn" | "danger" {
  if (pct >= 90) return "danger";
  if (pct >= 75) return "warn";
  return "normal";
}

function normalizeTargetCompare(p: string): string {
  return p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

export function ScanDiskModal({ open, initialPath, recentScans, onClose, onStartScan }: ScanDiskModalProps) {
  const { t } = useTranslation();
  const excludeDirs = useAppStore((s) => s.excludeDirs);
  const setExcludeDirs = useAppStore((s) => s.setExcludeDirs);
  const addExcludeDir = useAppStore((s) => s.addExcludeDir);
  const removeExcludeDir = useAppStore((s) => s.removeExcludeDir);
  const scanPrefs = useAppStore((s) => s.scanPrefs);
  const setScanPrefs = useAppStore((s) => s.setScanPrefs);
  const autoRescanSec = useAppStore((s) => s.autoRescanSec);
  const setAutoRescanSec = useAppStore((s) => s.setAutoRescanSec);

  const [targetPath, setTargetPath] = useState(initialPath || ".");
  const [disks, setDisks] = useState<DiskInfo[]>([]);
  const [cwd, setCwd] = useState("");
  const [home, setHome] = useState("");
  const [loadingDisks, setLoadingDisks] = useState(false);
  const [diskError, setDiskError] = useState<string | null>(null);
  const [newExclude, setNewExclude] = useState("");

  const loadDisks = async () => {
    setLoadingDisks(true);
    setDiskError(null);
    try {
      const res = await fetchDisks();
      setDisks(res.disks);
      setCwd(res.cwd);
      setHome(res.home);
    } catch (e) {
      setDiskError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDisks(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTargetPath(initialPath || ".");
    void loadDisks();
  }, [open, initialPath]);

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

  if (!open) return null;

  const isPresetActive = (preset: ExcludePreset) => preset.names.every((n) => excludeDirs.includes(n));

  const togglePreset = (preset: ExcludePreset) => {
    if (isPresetActive(preset)) {
      const toRemove = new Set(preset.names);
      setExcludeDirs(excludeDirs.filter((d) => !toRemove.has(d)));
    } else {
      const next = new Set(excludeDirs);
      for (const n of preset.names) next.add(n);
      setExcludeDirs([...next]);
    }
  };

  const handleAddExclude = () => {
    const items = newExclude
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const item of items) addExcludeDir(item);
    setNewExclude("");
  };

  const normalizedTarget = normalizeTargetCompare(targetPath);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-disk-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card scan-modal">
        <div className="modal-header">
          <div className="modal-title-wrap">
            <div className="modal-icon-badge" aria-hidden>
              <DriveIcon kind="fixed" />
            </div>
            <div>
              <h2 id="scan-disk-modal-title">{t("scanDisk.title")}</h2>
              <p className="modal-subtitle">{t("scanDisk.subtitle")}</p>
            </div>
          </div>
          <div className="modal-header-actions">
            <button type="button" className="btn sm" onClick={() => void loadDisks()} disabled={loadingDisks}>
              {loadingDisks ? t("scanDisk.refreshing") : `↻ ${t("scanDisk.refresh")}`}
            </button>
            <button type="button" className="modal-close" onClick={onClose} aria-label={t("common.close")}>
              ×
            </button>
          </div>
        </div>

        <div className="modal-body">
          {/* Section 1: Disks Grid */}
          <section className="modal-section">
            <div className="section-head">
              <h3>{t("scanDisk.disksTitle")}</h3>
              <span className="hint">{disks.length > 0 ? t("scanDisk.diskCount", { count: disks.length }) : ""}</span>
            </div>

            {diskError ? (
              <div className="disk-empty error-text">{diskError}</div>
            ) : loadingDisks && disks.length === 0 ? (
              <div className="disk-empty hint">{t("scanDisk.loadingDisks")}</div>
            ) : disks.length === 0 ? (
              <div className="disk-empty hint">{t("scanDisk.noDisks")}</div>
            ) : (
              <div className="disk-grid">
                {disks.map((d) => {
                  const pct = d.totalBytes > 0 ? Math.min(100, Math.max(0, (d.usedBytes / d.totalBytes) * 100)) : 0;
                  const tone = usageTone(pct);
                  const selected = normalizeTargetCompare(d.path) === normalizedTarget;
                  return (
                    <button key={d.path} type="button" className={`disk-card ${selected ? "selected" : ""}`} onClick={() => setTargetPath(d.path)}>
                      <div className="disk-card-top">
                        <div className="disk-ident">
                          <span className={`disk-type-icon ${d.driveType}`}>
                            <DriveIcon kind={d.driveType} />
                          </span>
                          <div className="disk-name-block">
                            <div className="disk-name-row">
                              <span className="disk-letter">{d.name}</span>
                              {d.label && <span className="disk-label">{d.label}</span>}
                            </div>
                            <div className="disk-badges">
                              <span className="disk-badge">{t(`scanDisk.driveType.${d.driveType}`)}</span>
                              {d.fsType && <span className="disk-badge fs">{d.fsType}</span>}
                            </div>
                          </div>
                        </div>
                        <span className={`disk-pct ${tone}`}>{pct.toFixed(1)}%</span>
                      </div>

                      <div className="disk-bar" aria-hidden>
                        <div className={`disk-bar-fill ${tone}`} style={{ width: `${Math.max(2, pct)}%` }} />
                      </div>

                      <div className="disk-metrics">
                        <span>
                          {t("scanDisk.used")}: <b>{formatBytes(d.usedBytes)}</b>
                        </span>
                        <span>
                          {t("scanDisk.free")}: <b>{formatBytes(d.freeBytes)}</b>
                        </span>
                        <span>
                          {t("scanDisk.total")}: <b>{formatBytes(d.totalBytes)}</b>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <TargetPathBox
              targetPath={targetPath}
              setTargetPath={setTargetPath}
              cwd={cwd}
              home={home}
              recentScans={recentScans}
              normalizedTarget={normalizedTarget}
            />
          </section>

          <ScanOptionsSection scanPrefs={scanPrefs} setScanPrefs={setScanPrefs} autoRescanSec={autoRescanSec} setAutoRescanSec={setAutoRescanSec} />

          <ExcludeDirsSection
            excludeDirs={excludeDirs}
            newExclude={newExclude}
            setNewExclude={setNewExclude}
            setExcludeDirs={setExcludeDirs}
            removeExcludeDir={removeExcludeDir}
            isPresetActive={isPresetActive}
            togglePreset={togglePreset}
            onAddExclude={handleAddExclude}
          />
        </div>

        <ScanDiskFooter targetPath={targetPath} excludeCount={excludeDirs.length} disks={disks} onClose={onClose} onStartScan={onStartScan} />
      </div>
    </div>
  );
}

function ScanDiskFooter({
  targetPath,
  excludeCount,
  disks,
  onClose,
  onStartScan,
}: {
  targetPath: string;
  excludeCount: number;
  disks: DiskInfo[];
  onClose: () => void;
  onStartScan: (path: string, expectedBytes?: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="modal-footer">
      <div className="modal-footer-summary hint">
        {t("scanDisk.footerSummary", {
          path: targetPath || ".",
          excludes: excludeCount,
        })}
      </div>
      <div className="modal-footer-actions">
        <button type="button" className="btn" onClick={onClose}>
          {t("toolbar.cancel")}
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!targetPath.trim()}
          onClick={() => {
            const nextPath = targetPath.trim();
            if (!nextPath) return;
            const norm = nextPath.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
            const matchedDisk = disks.find((d) => d.path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === norm);
            onClose();
            onStartScan(nextPath, matchedDisk && matchedDisk.usedBytes > 0 ? matchedDisk.usedBytes : undefined);
          }}
        >
          {t("scanDisk.startScan")}
        </button>
      </div>
    </div>
  );
}

function TargetPathBox({
  targetPath,
  setTargetPath,
  cwd,
  home,
  recentScans,
  normalizedTarget,
}: {
  targetPath: string;
  setTargetPath: (p: string) => void;
  cwd: string;
  home: string;
  recentScans: string[];
  normalizedTarget: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="target-path-box">
      <label className="target-path-label" htmlFor="scan-target-input">
        {t("scanDisk.targetPath")}
      </label>
      <div className="target-path-row">
        <input
          id="scan-target-input"
          className="input grow"
          value={targetPath}
          onChange={(e) => setTargetPath(e.target.value)}
          placeholder={t("toolbar.scanPath")}
        />
        {cwd && (
          <button type="button" className="btn sm" onClick={() => setTargetPath(cwd)} title={cwd}>
            {t("scanDisk.cwd")}
          </button>
        )}
        {home && (
          <button type="button" className="btn sm" onClick={() => setTargetPath(home)} title={home}>
            {t("scanDisk.home")}
          </button>
        )}
      </div>
      {recentScans.length > 0 && (
        <div className="recent-chips">
          <span className="hint">{t("scan.recentScans")}:</span>
          {recentScans.slice(0, 5).map((p) => (
            <button
              key={p}
              type="button"
              className={`chip-btn ${normalizeTargetCompare(p) === normalizedTarget ? "active" : ""}`}
              onClick={() => setTargetPath(p)}
              title={p}
            >
              {p}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface ScanOptionsSectionProps {
  scanPrefs: { maxDepth: number; minFileSize: number; concurrency: number; skipHidden: boolean; followSymlinks: boolean };
  setScanPrefs: (
    patch: Partial<{ maxDepth: number; minFileSize: number; concurrency: number; skipHidden: boolean; followSymlinks: boolean }>,
  ) => void;
  autoRescanSec: number;
  setAutoRescanSec: (sec: number) => void;
}

function ScanOptionsSection({ scanPrefs, setScanPrefs, autoRescanSec, setAutoRescanSec }: ScanOptionsSectionProps) {
  const { t } = useTranslation();
  return (
    <section className="modal-section">
      <div className="section-head">
        <h3>{t("scanDisk.optionsTitle")}</h3>
      </div>
      <div className="options-grid">
        <label className="option-field">
          <span>{t("scanDisk.maxDepth")}</span>
          <select className="input" value={scanPrefs.maxDepth} onChange={(e) => setScanPrefs({ maxDepth: Number(e.target.value) })}>
            {DEPTH_OPTIONS.map((d) => (
              <option key={d} value={d}>
                {d === 0 ? t("scanDisk.unlimited") : t("scanDisk.depthLevels", { count: d })}
              </option>
            ))}
          </select>
        </label>

        <label className="option-field">
          <span>{t("scanDisk.minFileSize")}</span>
          <select className="input" value={scanPrefs.minFileSize} onChange={(e) => setScanPrefs({ minFileSize: Number(e.target.value) })}>
            {MIN_SIZE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.labelKey ? t(opt.labelKey) : opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="option-field">
          <span>{t("scanDisk.concurrency")}</span>
          <select className="input" value={scanPrefs.concurrency} onChange={(e) => setScanPrefs({ concurrency: Number(e.target.value) })}>
            {CONCURRENCY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c} {t(`scanDisk.concurrencyHint.${c}`)}
              </option>
            ))}
          </select>
        </label>

        <label className="option-field">
          <span>{t("toolbar.autoRescan")}</span>
          <select className="input" value={autoRescanSec} onChange={(e) => setAutoRescanSec(Number(e.target.value))}>
            <option value={0}>{t("common.off")}</option>
            <option value={30}>30{t("common.seconds")}</option>
            <option value={60}>60{t("common.seconds")}</option>
            <option value={300}>300{t("common.seconds")}</option>
          </select>
        </label>
      </div>

      <div className="option-toggles">
        <label className="toggle-card">
          <input type="checkbox" checked={scanPrefs.skipHidden} onChange={(e) => setScanPrefs({ skipHidden: e.target.checked })} />
          <div>
            <div className="toggle-title">{t("scanDisk.skipHidden")}</div>
            <div className="toggle-desc">{t("scanDisk.skipHiddenDesc")}</div>
          </div>
        </label>

        <label className="toggle-card">
          <input type="checkbox" checked={scanPrefs.followSymlinks} onChange={(e) => setScanPrefs({ followSymlinks: e.target.checked })} />
          <div>
            <div className="toggle-title">{t("scanDisk.followSymlinks")}</div>
            <div className="toggle-desc">{t("scanDisk.followSymlinksDesc")}</div>
          </div>
        </label>
      </div>
    </section>
  );
}

interface ExcludeDirsSectionProps {
  excludeDirs: string[];
  newExclude: string;
  setNewExclude: (val: string) => void;
  setExcludeDirs: (dirs: string[]) => void;
  removeExcludeDir: (dir: string) => void;
  isPresetActive: (preset: (typeof EXCLUDE_PRESETS)[number]) => boolean;
  togglePreset: (preset: (typeof EXCLUDE_PRESETS)[number]) => void;
  onAddExclude: () => void;
}

function ExcludeDirsSection({
  excludeDirs,
  newExclude,
  setNewExclude,
  setExcludeDirs,
  removeExcludeDir,
  isPresetActive,
  togglePreset,
  onAddExclude,
}: ExcludeDirsSectionProps) {
  const { t } = useTranslation();
  return (
    <section className="modal-section">
      <div className="section-head">
        <h3>{t("scanDisk.excludeTitle")}</h3>
        {excludeDirs.length > 0 && (
          <button type="button" className="btn sm" onClick={() => setExcludeDirs([])}>
            {t("scanDisk.clearAll")}
          </button>
        )}
      </div>
      <p className="hint section-desc">{t("scanDisk.excludeDesc")}</p>

      <div className="preset-row">
        <span className="hint">{t("scanDisk.presets")}:</span>
        {EXCLUDE_PRESETS.map((preset) => {
          const active = isPresetActive(preset);
          return (
            <button
              key={preset.id}
              type="button"
              className={`chip-btn ${active ? "active" : ""}`}
              onClick={() => togglePreset(preset)}
              title={preset.names.join(", ")}
            >
              {active ? "✓ " : "+ "}
              {t(preset.labelKey)}
            </button>
          );
        })}
      </div>

      <div className="exclude-add-row">
        <input
          className="input grow"
          value={newExclude}
          onChange={(e) => setNewExclude(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onAddExclude();
            }
          }}
          placeholder={t("scanDisk.excludePlaceholder")}
        />
        <button type="button" className="btn" onClick={onAddExclude} disabled={!newExclude.trim()}>
          {t("scanDisk.addExclude")}
        </button>
      </div>

      {excludeDirs.length === 0 ? (
        <div className="exclude-empty hint">{t("scanDisk.excludeEmpty")}</div>
      ) : (
        <div className="exclude-list">
          {excludeDirs.map((dir) => {
            const isPath = isPathExclusion(dir);
            return (
              <span key={dir} className="exclude-item">
                <span className={`exclude-kind ${isPath ? "path" : "name"}`}>{isPath ? t("scanDisk.kindPath") : t("scanDisk.kindName")}</span>
                <span className="exclude-val" title={dir}>
                  {dir}
                </span>
                <button type="button" className="exclude-rm" onClick={() => removeExcludeDir(dir)} aria-label={`${t("common.delete")} ${dir}`}>
                  ×
                </button>
              </span>
            );
          })}
        </div>
      )}
    </section>
  );
}
