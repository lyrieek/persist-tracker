import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../../domain/format";
import type { SkinDef } from "../../theme/skins";
import { COLS, drawRoundedRect, formatRulerBytes, lookupCellMeta, type FileCategory, type GridUnitScale, type ProgressCheckpoint } from "./utils";

const RULER_W = 68;
const PAD_X = 14;
const PAD_Y = 12;
const GAP = 5;

interface HoveredCell {
  index: number;
  x: number;
  y: number;
  isFilled: boolean;
  isActive: boolean;
  fraction: number;
  meta: ProgressCheckpoint | null;
}

interface DrawGridState {
  viewportSize: { width: number; height: number };
  totalRows: number;
  totalVisibleCells: number;
  rowStep: number;
  cellSize: number;
  fullCells: number;
  activeFraction: number;
  unitBytes: GridUnitScale;
  skin: SkinDef;
  categoryColors: Record<FileCategory, string>;
  scanning: boolean;
  activeCategory: FileCategory | null;
}

function drawFilledCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  idx: number,
  s: DrawGridState,
  checkpoints: ProgressCheckpoint[],
  accent: string,
) {
  const meta = lookupCellMeta(checkpoints, idx, s.unitBytes);
  const cat: FileCategory = meta ? meta.category : "other";
  const fill = meta ? s.categoryColors[cat] : accent;
  const dimmed = s.activeCategory !== null && s.activeCategory !== cat;

  ctx.globalAlpha = dimmed ? 0.16 : 1;
  ctx.fillStyle = fill;
  drawRoundedRect(ctx, x, y, s.cellSize, s.cellSize, 5);
  ctx.fill();

  if (!dimmed) {
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    drawRoundedRect(ctx, x + 1, y + 1, s.cellSize - 2, Math.max(3, s.cellSize * 0.22), 4);
    ctx.fill();
    if (s.activeCategory === cat) {
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 1.25;
      drawRoundedRect(ctx, x + 0.5, y + 0.5, s.cellSize - 1, s.cellSize - 1, 5);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawActiveCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  idx: number,
  s: DrawGridState,
  checkpoints: ProgressCheckpoint[],
  colors: { emptyFill: string; accent: string },
  pulse: number,
) {
  const meta = lookupCellMeta(checkpoints, idx, s.unitBytes);
  const fill = s.scanning ? colors.accent : meta ? s.categoryColors[meta.category] : colors.accent;

  ctx.fillStyle = colors.emptyFill;
  drawRoundedRect(ctx, x, y, s.cellSize, s.cellSize, 5);
  ctx.fill();

  if (s.activeFraction > 0) {
    const fillW = Math.max(4, Math.round(s.cellSize * s.activeFraction));
    ctx.save();
    drawRoundedRect(ctx, x, y, s.cellSize, s.cellSize, 5);
    ctx.clip();
    ctx.fillStyle = fill;
    ctx.globalAlpha = s.scanning ? 0.85 : 0.95;
    ctx.fillRect(x, y, fillW, s.cellSize);
    ctx.restore();
  }

  ctx.strokeStyle = s.scanning ? colors.accent : fill;
  ctx.lineWidth = s.scanning ? 1.6 : 1;
  ctx.globalAlpha = s.scanning ? pulse : 0.8;
  drawRoundedRect(ctx, x + 0.5, y + 0.5, s.cellSize - 1, s.cellSize - 1, 5);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawEmptyCell(ctx: CanvasRenderingContext2D, x: number, y: number, cellSize: number, emptyFill: string, borderCol: string) {
  ctx.fillStyle = emptyFill;
  ctx.globalAlpha = 0.5;
  drawRoundedRect(ctx, x, y, cellSize, cellSize, 5);
  ctx.fill();
  ctx.globalAlpha = 0.7;
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawGridFrame(canvas: HTMLCanvasElement, scroller: HTMLDivElement, s: DrawGridState, checkpoints: ProgressCheckpoint[], time: number) {
  const dpr = window.devicePixelRatio || 1;
  const w = s.viewportSize.width;
  const h = s.viewportSize.height;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const scrollTop = scroller.scrollTop;
  const firstRow = Math.max(0, Math.floor((scrollTop - PAD_Y) / s.rowStep));
  const lastRow = Math.min(s.totalRows - 1, Math.floor((scrollTop + h - PAD_Y) / s.rowStep));

  const borderCol = s.skin.vars["--border"] ?? "#24344f";
  const emptyFill = s.skin.vars["--panel2"] ?? "#16233c";
  const mutedText = s.skin.vars["--muted"] ?? "#8fa3bf";
  const accent = s.skin.vars["--accent"] ?? "#38bdf8";

  const gridLeft = RULER_W + PAD_X;
  const pulse = 0.55 + 0.45 * Math.sin(time / 220);

  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";

  for (let r = firstRow; r <= lastRow; r++) {
    const y = PAD_Y + r * s.rowStep - scrollTop;
    const rowStartBytes = r * COLS * s.unitBytes;
    const isRowActiveOrFilled = r * COLS <= s.fullCells && (s.fullCells > 0 || s.activeFraction > 0);
    ctx.fillStyle = isRowActiveOrFilled ? (s.skin.vars["--text"] ?? "#e6edf7") : mutedText;
    ctx.globalAlpha = isRowActiveOrFilled ? 0.85 : 0.45;
    ctx.fillText(formatRulerBytes(rowStartBytes), RULER_W - 2, y + s.cellSize / 2);
    ctx.globalAlpha = 1;

    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c;
      const x = gridLeft + c * (s.cellSize + GAP);

      if (idx < s.fullCells) {
        drawFilledCell(ctx, x, y, idx, s, checkpoints, accent);
      } else if (idx === s.fullCells && (s.scanning || s.activeFraction > 0)) {
        drawActiveCell(ctx, x, y, idx, s, checkpoints, { emptyFill, accent }, pulse);
      } else if (s.scanning && idx < s.totalVisibleCells) {
        drawEmptyCell(ctx, x, y, s.cellSize, emptyFill, borderCol);
      }
    }
  }

  ctx.restore();
}

export interface ScanProgressGridProps {
  open: boolean;
  startedAt: number;
  scanning: boolean;
  bytes: number;
  fullCells: number;
  activeFraction: number;
  usedCells: number;
  totalVisibleCells: number;
  totalRows: number;
  unitBytes: GridUnitScale;
  skin: SkinDef;
  checkpointsRef: React.RefObject<ProgressCheckpoint[]>;
}

interface HitTestParams {
  cellSize: number;
  rowStep: number;
  totalRows: number;
  fullCells: number;
  scanning: boolean;
  activeFraction: number;
  unitBytes: GridUnitScale;
  checkpoints: ProgressCheckpoint[];
}

function hitTestGridCell(clientX: number, clientY: number, rect: DOMRect, scrollTop: number, p: HitTestParams): HoveredCell | null {
  const mx = clientX - rect.left;
  const my = clientY - rect.top + scrollTop;
  const gridLeft = RULER_W + PAD_X;
  const col = Math.floor((mx - gridLeft) / (p.cellSize + GAP));
  const row = Math.floor((my - PAD_Y) / p.rowStep);
  if (col < 0 || col >= COLS || row < 0 || row >= p.totalRows) return null;
  const cellX = gridLeft + col * (p.cellSize + GAP);
  const cellY = PAD_Y + row * p.rowStep;
  if (mx > cellX + p.cellSize || my > cellY + p.cellSize) return null;
  const index = row * COLS + col;
  if (index > p.fullCells || (index === p.fullCells && !p.scanning && p.activeFraction === 0)) return null;
  return {
    index,
    x: clientX - rect.left,
    y: clientY - rect.top,
    isFilled: index < p.fullCells,
    isActive: index === p.fullCells,
    fraction: index < p.fullCells ? 1 : p.activeFraction,
    meta: lookupCellMeta(p.checkpoints, index, p.unitBytes),
  };
}

interface ScanGridLegendProps {
  countsByCategory: Record<FileCategory, number>;
  categoryColors: Record<FileCategory, string>;
  selectedCategory: FileCategory | null;
  activeCategory: FileCategory | null;
  onHover: (cat: FileCategory | null) => void;
  onToggle: (cat: FileCategory) => void;
}

function ScanGridLegend({ countsByCategory, categoryColors, selectedCategory, activeCategory, onHover, onToggle }: ScanGridLegendProps) {
  const { t } = useTranslation();
  const items = [
    ["media", t("scanProgress.catMedia")],
    ["code", t("scanProgress.catCode")],
    ["archive", t("scanProgress.catArchive")],
    ["docs", t("scanProgress.catDocs")],
    ["binary", t("scanProgress.catBinary")],
    ["other", t("scanProgress.catOther")],
  ] as const;

  return (
    <div className="scan-grid-legend" role="group" aria-label={t("scanProgress.legendLabel")}>
      {items.map(([cat, label]) => {
        const count = countsByCategory[cat];
        const isSelected = selectedCategory === cat;
        const isDimmed = activeCategory !== null && activeCategory !== cat;
        return (
          <button
            key={cat}
            type="button"
            className={`scan-legend-item ${isSelected ? "active" : ""} ${isDimmed ? "dimmed" : ""}`}
            aria-pressed={isSelected}
            onMouseEnter={() => onHover(cat)}
            onMouseLeave={() => onHover(null)}
            onClick={() => onToggle(cat)}
            title={t("scanProgress.legendFilterHint")}
          >
            <i className="scan-legend-dot" style={{ background: categoryColors[cat] }} />
            <span>{label}</span>
            {count > 0 && <span className="scan-legend-count">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

function ScanGridTooltip({ hovered, unitBytes, viewportWidth }: { hovered: HoveredCell; unitBytes: GridUnitScale; viewportWidth: number }) {
  const { t } = useTranslation();
  return (
    <div
      className="scan-grid-tooltip"
      style={{
        left: Math.min(viewportWidth - 230, Math.max(12, hovered.x + 14)),
        top: Math.max(10, hovered.y - 12),
      }}
    >
      <div className="scan-tooltip-title">
        #{hovered.index + 1} · {formatBytes(hovered.index * unitBytes)} – {formatBytes((hovered.index + 1) * unitBytes)}
      </div>
      {hovered.isActive && <div className="scan-tooltip-row">{t("scanProgress.fillingPct", { pct: Math.round(hovered.fraction * 100) })}</div>}
      {hovered.meta && (
        <>
          <div className="scan-tooltip-row">
            {t("scanProgress.dominantExt")}: <strong>{hovered.meta.ext || "(none)"}</strong>
          </div>
          <div className="scan-tooltip-path">{hovered.meta.path}</div>
        </>
      )}
    </div>
  );
}

/** Interactive category legend and virtualized 20-column canvas block grid. */
export function ScanProgressGrid({
  open,
  startedAt,
  scanning,
  bytes,
  fullCells,
  activeFraction,
  usedCells,
  totalVisibleCells,
  totalRows,
  unitBytes,
  skin,
  checkpointsRef,
}: ScanProgressGridProps) {
  const { t } = useTranslation();
  const [autoFollow, setAutoFollow] = useState(true);
  const [hovered, setHovered] = useState<HoveredCell | null>(null);
  const [hoverCategory, setHoverCategory] = useState<FileCategory | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<FileCategory | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 780, height: 340 });

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCategory = hoverCategory ?? selectedCategory;

  useEffect(() => {
    setAutoFollow(true);
    setHovered(null);
    setHoverCategory(null);
    setSelectedCategory(null);
  }, [startedAt]);

  const categoryColors = useMemo<Record<FileCategory, string>>(
    () => ({
      media: skin.palette[5] ?? "#dc2626",
      code: skin.palette[0] ?? "#2563eb",
      archive: skin.palette[4] ?? "#d97706",
      docs: skin.palette[2] ?? "#059669",
      binary: skin.palette[6] ?? "#9333ea",
      other: skin.palette[1] ?? "#0891b2",
    }),
    [skin],
  );

  const gridAvailW = Math.max(240, viewportSize.width - RULER_W - PAD_X * 2);
  const cellSize = Math.max(14, Math.min(40, Math.floor((gridAvailW - GAP * (COLS - 1)) / COLS)));
  const rowStep = cellSize + GAP;
  const totalHeight = PAD_Y * 2 + totalRows * rowStep - GAP;

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    const updateSize = () => {
      setViewportSize({ width: el.clientWidth || 780, height: el.clientHeight || 340 });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open || !autoFollow) return;
    const el = scrollRef.current;
    if (!el) return;
    const activeRow = Math.max(0, Math.ceil(Math.max(1, usedCells) / COLS) - 1);
    const activeBottom = PAD_Y + (activeRow + 1) * rowStep - GAP + PAD_Y;
    const targetTop = Math.max(0, activeBottom - el.clientHeight);
    if (targetTop > el.scrollTop) el.scrollTop = targetTop;
  }, [open, autoFollow, usedCells, rowStep]);

  const countsByCategory = useMemo(() => {
    const counts: Record<FileCategory, number> = { media: 0, code: 0, archive: 0, docs: 0, binary: 0, other: 0 };
    const cps = checkpointsRef.current;
    if (cps.length === 0 || fullCells === 0) return counts;
    let cpIdx = 0;
    for (let i = 0; i < fullCells; i++) {
      const targetByte = i * unitBytes + unitBytes * 0.5;
      while (cpIdx < cps.length - 1 && cps[cpIdx]!.bytes < targetByte) cpIdx += 1;
      counts[cps[cpIdx]!.category] += 1;
    }
    return counts;
  }, [fullCells, unitBytes, bytes, checkpointsRef]);

  const drawStateRef = useRef<DrawGridState>({
    viewportSize,
    totalRows,
    totalVisibleCells,
    rowStep,
    cellSize,
    fullCells,
    activeFraction,
    unitBytes,
    skin,
    categoryColors,
    scanning,
    activeCategory,
  });
  drawStateRef.current = {
    viewportSize,
    totalRows,
    totalVisibleCells,
    rowStep,
    cellSize,
    fullCells,
    activeFraction,
    unitBytes,
    skin,
    categoryColors,
    scanning,
    activeCategory,
  };

  const redrawNow = (time: number) => {
    const canvas = canvasRef.current;
    const scroller = scrollRef.current;
    if (canvas && scroller) drawGridFrame(canvas, scroller, drawStateRef.current, checkpointsRef.current, time);
  };

  useEffect(() => {
    if (!open) return;
    redrawNow(performance.now());
  }, [open, scanning, fullCells, activeFraction, totalRows, totalVisibleCells, unitBytes, viewportSize, skin, categoryColors, activeCategory]);

  useEffect(() => {
    if (!open || !scanning) return;
    let rafId = 0;
    let lastDraw = 0;
    const tick = (time: number) => {
      if (time - lastDraw >= 50) {
        lastDraw = time;
        redrawNow(time);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [open, scanning]);

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const scroller = scrollRef.current;
    if (!canvas || !scroller) return;
    setHovered(
      hitTestGridCell(e.clientX, e.clientY, canvas.getBoundingClientRect(), scroller.scrollTop, {
        cellSize,
        rowStep,
        totalRows,
        fullCells,
        scanning,
        activeFraction,
        unitBytes,
        checkpoints: checkpointsRef.current,
      }),
    );
  };

  return (
    <>
      <ScanGridLegend
        countsByCategory={countsByCategory}
        categoryColors={categoryColors}
        selectedCategory={selectedCategory}
        activeCategory={activeCategory}
        onHover={setHoverCategory}
        onToggle={(cat) => setSelectedCategory((cur) => (cur === cat ? null : cat))}
      />

      <div className="scan-grid-wrap">
        <div
          ref={scrollRef}
          className="scan-grid-scroller"
          onScroll={(e) => {
            redrawNow(performance.now());
            const el = e.currentTarget;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
            if (!nearBottom && autoFollow) setAutoFollow(false);
            else if (nearBottom && !autoFollow) setAutoFollow(true);
          }}
        >
          <div style={{ height: totalHeight, position: "relative" }}>
            <canvas
              ref={canvasRef}
              className="scan-grid-canvas"
              style={{ width: viewportSize.width, height: viewportSize.height }}
              onMouseMove={handleCanvasMove}
              onMouseLeave={() => setHovered(null)}
            />
          </div>
        </div>

        {!autoFollow && scanning && (
          <button
            type="button"
            className="btn scan-follow-btn"
            onClick={() => {
              setAutoFollow(true);
              const el = scrollRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
          >
            {t("scanProgress.jumpToLatest")}
          </button>
        )}

        {hovered && <ScanGridTooltip hovered={hovered} unitBytes={unitBytes} viewportWidth={viewportSize.width} />}
      </div>
    </>
  );
}
