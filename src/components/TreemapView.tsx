import { useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ageDays, clamp, formatBytes, hashColor } from "../domain/format";
import { squarifyLayout } from "../domain/treemapLayout";
import { dominantTag, findNode, pruneChildren, type TreeNode } from "../domain/tree";
import { getSkin } from "../theme/skins";
import { useAppStore } from "../state/store";

interface TmDatum {
  name: string;
  value: number;
  node?: TreeNode;
  othersCount?: number;
}

interface SnappedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface NestedChild {
  d: TmDatum;
  rect: SnappedRect;
}

interface LayoutItem {
  d: TmDatum;
  rect: SnappedRect;
  dirHeaderH: number;
  nested?: NestedChild[];
}

function snapRect(x: number, y: number, w: number, h: number): SnappedRect {
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  const x1 = Math.round(x + w);
  const y1 = Math.round(y + h);
  return {
    x: x0,
    y: y0,
    w: Math.max(0, x1 - x0),
    h: Math.max(0, y1 - y0),
  };
}

/**
 * Estimate rendered text width in px and truncate with ellipsis when it
 * exceeds `maxPx`, so SVG labels don't get chopped mid-character by clipPath.
 */
function truncateLabel(text: string, maxPx: number, charPx = 6.6): string {
  if (maxPx <= 12) return "";
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i) ?? 0;
    const cw = code > 0x2e7f ? charPx * 1.68 : charPx;
    if (w + cw > maxPx) {
      let cut = i;
      while (cut > 0 && w + charPx > maxPx) {
        cut--;
        const c = text.codePointAt(cut) ?? 0;
        w -= c > 0x2e7f ? charPx * 1.68 : charPx;
      }
      return cut > 0 ? `${text.slice(0, cut)}…` : "";
    }
    w += cw;
  }
  return text;
}

function paletteColor(palette: string[], key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + (key.codePointAt(i) ?? 0)) >>> 0;
  return palette[h % palette.length]!;
}

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [Number.parseInt(h.slice(0, 2), 16), Number.parseInt(h.slice(2, 4), 16), Number.parseInt(h.slice(4, 6), 16)];
}

function lerpColor(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexRgb(a);
  const [r2, g2, b2] = hexRgb(b);
  const c = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `rgb(${c(r1, r2)},${c(g1, g2)},${c(b1, b2)})`;
}

/** Age heat: fresh cyan -> green -> amber -> stale red (absolute scale). */
function ageColor(mtime: number): string {
  const days = ageDays(mtime);
  const stops: [number, string][] = [
    [0, "#38bdf8"],
    [90, "#84cc16"],
    [365, "#f59e0b"],
    [1095, "#dc2626"],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (days <= stops[i]![0]) {
      const [d0, c0] = stops[i - 1]!;
      const [d1, c1] = stops[i]!;
      return lerpColor(c0, c1, clamp((days - d0) / Math.max(1, d1 - d0), 0, 1));
    }
  }
  return "#991b1b";
}

const TYPE_BUCKETS: { tags: string[]; exts: string[] }[] = [
  { tags: ["video", "audio", "image"], exts: [] },
  { tags: ["code"], exts: [] },
  { tags: ["archive"], exts: [] },
  { tags: ["document"], exts: [] },
  { tags: ["database"], exts: [] },
  { tags: ["executable"], exts: [] },
];

const DIR_HEADER_H = 19;
const NESTED_MIN_W = 84;
const NESTED_MIN_H = 56;
const NESTED_MAX_CHILDREN = 28;

export function TreemapView() {
  const { t } = useTranslation();
  const tree = useAppStore((s) => s.tree);
  const currentPath = useAppStore((s) => s.currentPath);
  const selectedPath = useAppStore((s) => s.selectedPath);
  const colorMode = useAppStore((s) => s.colorMode);
  const maxNodes = useAppStore((s) => s.maxNodes);
  const setMaxNodes = useAppStore((s) => s.setMaxNodes);
  const cushion = useAppStore((s) => s.cushion);
  const skinId = useAppStore((s) => s.skin);
  const navigate = useAppStore((s) => s.navigate);
  const select = useAppStore((s) => s.select);
  const expandTo = useAppStore((s) => s.expandTo);
  const hoverPath = useAppStore((s) => s.hoverPath);
  const setHoverPath = useAppStore((s) => s.setHoverPath);
  const hoverExt = useAppStore((s) => s.hoverExt);
  const extFilter = useAppStore((s) => s.extFilter);
  const snapshot = useAppStore((s) => s.snapshot);
  const entryTags = useAppStore((s) => s.entryTags);
  const defOf = useAppStore((s) => s.defOf);
  const allDefs = useAppStore((s) => s.allDefs);

  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<{ x: number; y: number; node?: TreeNode; others?: number } | null>(null);

  const skin = getSkin(skinId);
  const current = useMemo(() => (tree ? (findNode(tree, currentPath) ?? tree) : undefined), [tree, currentPath]);
  const hasCurrent = Boolean(tree && current);

  useEffect(() => {
    if (!hasCurrent) return;
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasCurrent]);

  const customTags = useAppStore((s) => s.customTags);
  const disabledTags = useAppStore((s) => s.disabledTags);
  const priority = useMemo(
    () => new Map(allDefs().map((d) => [d.id, d.priority])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customTags, disabledTags],
  );
  const defColor = (id: string) => defOf(id)?.color;

  const colorOf = (node: TreeNode): string => {
    const own = entryTags[node.entry.path] ?? [];
    if (colorMode === "tag") {
      const dom = node.entry.isDir ? dominantTag(node, priority) : own[0];
      const c = dom ? defColor(dom) : undefined;
      if (c) return c;
      return paletteColor(skin.palette, node.entry.ext || node.entry.name);
    }
    if (colorMode === "ext") {
      return node.entry.isDir
        ? paletteColor(skin.palette, dominantTag(node, priority) ?? node.entry.name)
        : paletteColor(skin.palette, node.entry.ext || "(none)");
    }
    if (colorMode === "age") return ageColor(node.entry.mtime);
    const dom = node.entry.isDir ? dominantTag(node, priority) : own[0];
    if (dom) {
      const idx = TYPE_BUCKETS.findIndex((b) => b.tags.includes(dom));
      if (idx !== -1) return skin.palette[idx % skin.palette.length]!;
      const c = defColor(dom);
      if (c) return c;
    }
    return hashColor(node.entry.ext || node.entry.name);
  };

  const activeExt = hoverExt ?? extFilter;
  /** All ancestor dir paths containing at least one file of the active ext. */
  const extAncestorSet = useMemo(() => {
    const set = new Set<string>();
    if (!activeExt || !snapshot) return set;
    for (const e of snapshot.entries) {
      if (e.isDir || (e.ext || "") !== activeExt) continue;
      let p: string | undefined = e.parent;
      while (p) {
        set.add(p);
        const i = p.lastIndexOf("/");
        p = i > 0 ? p.slice(0, i) : undefined;
      }
    }
    return set;
  }, [snapshot, activeExt]);

  const isDimmed = (node: TreeNode): boolean => {
    if (!activeExt) return false;
    if (node.entry.isDir) return !extAncestorSet.has(node.entry.path);
    return (node.entry.ext || "") !== activeExt;
  };

  const layout = useMemo(() => computeTreemapLayout(current, maxNodes, size, t), [current, maxNodes, size, t]);

  if (!tree || !current) {
    return (
      <div className="empty-state">
        <div className="drop-box">
          <h2>{t("drop.title")}</h2>
          <p>{t("drop.subtitle")}</p>
        </div>
      </div>
    );
  }

  const parentSize = Math.max(1, current.size);
  const strokeCol = skin.vars["--bg2"] ?? "rgba(6, 10, 18, 0.7)";
  const legend = computeTreemapLegend(current, colorMode, skin, priority, entryTags, defOf, defColor, t);

  const handleMouseMove = (e: React.MouseEvent, node?: TreeNode, others?: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setHoverPath(node?.entry.path ?? null);
    setHover({
      x: e.clientX - rect.left + 14,
      y: e.clientY - rect.top + 14,
      node,
      others,
    });
  };

  const tileCtx: TileContext = {
    selectedPath,
    hoverPath,
    isDimmed,
    colorOf,
    othersColor: skin.othersColor,
    strokeCol,
    parentSize,
    cushion,
    maxNodes,
    onMouseMove: handleMouseMove,
    onSelect: (path) => {
      select(path);
      expandTo(path);
    },
    onNavigate: navigate,
    onExpandOthers: () => setMaxNodes(Math.min(20000, maxNodes * 4)),
  };

  return (
    <>
      <div
        className="treemap-wrap"
        ref={wrapRef}
        onMouseLeave={() => {
          setHover(null);
          setHoverPath(null);
        }}
      >
        {layout && layout.items.length === 0 && <div className="treemap-empty">{t("treemap.empty")}</div>}
        {size.w > 0 && size.h > 0 && layout && layout.items.length > 0 && (
          <svg className="treemap-svg" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`}>
            <defs>
              <linearGradient id="tm-cushion-grad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.28" />
                <stop offset="45%" stopColor="#ffffff" stopOpacity="0.03" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0.32" />
              </linearGradient>
            </defs>
            {layout.items.map((item, idx) => {
              const { d, rect, nested } = item;
              if (rect.w <= 0 || rect.h <= 0) return null;
              const node = d.node;
              const baseKey = node ? node.entry.path : `others-${d.othersCount}`;
              if (!nested || !node) {
                return <TreemapTile key={baseKey} clipId={`tm-c-${idx}`} d={d} rect={rect} isNested={false} ctx={tileCtx} />;
              }
              return <TreemapDirGroup key={baseKey} idx={idx} d={d} node={node} rect={rect} nested={nested} ctx={tileCtx} />;
            })}
          </svg>
        )}
        {hover && (hover.node || hover.others !== undefined) && (
          <TreemapTooltip hover={hover} size={size} parentSize={parentSize} entryTags={entryTags} defOf={defOf} defColor={defColor} />
        )}
      </div>
      <TreemapFooter layout={layout} colorMode={colorMode} legend={legend} />
    </>
  );
}

interface TileContext {
  selectedPath: string | null;
  hoverPath: string | null;
  isDimmed: (node: TreeNode) => boolean;
  colorOf: (node: TreeNode) => string;
  othersColor: string;
  strokeCol: string;
  parentSize: number;
  cushion: boolean;
  maxNodes: number;
  onMouseMove: (e: React.MouseEvent, node?: TreeNode, others?: number) => void;
  onSelect: (path: string) => void;
  onNavigate: (path: string) => void;
  onExpandOthers: () => void;
}

function computeTreemapLayout(current: TreeNode | undefined, maxNodes: number, size: { w: number; h: number }, t: TFunction) {
  if (!current || size.w < 10 || size.h < 10) return null;
  const visible = current.children.filter((c) => c.size > 0);
  const pruned = pruneChildren(visible, maxNodes);
  const children: TmDatum[] = pruned.items.map((n) => ({ name: n.entry.name, value: Math.max(1, n.size), node: n }));
  if (pruned.hasOthers) {
    children.push({
      name: t("treemap.others", { count: pruned.othersCount }),
      value: Math.max(1, pruned.othersSize),
      othersCount: pruned.othersCount,
    });
  }
  if (children.length === 0) return { items: [] as LayoutItem[], pruned };

  const rects = squarifyLayout(
    children.map((c) => c.value),
    size.w,
    size.h,
    0,
  );
  const items: LayoutItem[] = children.map((d, i) => {
    const r = rects[i]!;
    const rect = snapRect(r.x, r.y, r.w, r.h);
    const node = d.node;
    if (node && node.entry.isDir && node.children.length > 0 && rect.w >= NESTED_MIN_W && rect.h >= NESTED_MIN_H) {
      const innerVis = node.children.filter((c) => c.size > 0);
      if (innerVis.length > 0) {
        const innerPruned = pruneChildren(innerVis, NESTED_MAX_CHILDREN);
        const innerData: TmDatum[] = innerPruned.items.map((cn) => ({ name: cn.entry.name, value: Math.max(1, cn.size), node: cn }));
        if (innerPruned.hasOthers) {
          innerData.push({
            name: t("treemap.others", { count: innerPruned.othersCount }),
            value: Math.max(1, innerPruned.othersSize),
            othersCount: innerPruned.othersCount,
          });
        }
        const innerW = Math.max(0, rect.w - 4);
        const innerH = Math.max(0, rect.h - DIR_HEADER_H - 2);
        if (innerW >= 16 && innerH >= 16) {
          const innerRects = squarifyLayout(
            innerData.map((c) => c.value),
            innerW,
            innerH,
            0,
          );
          const nested: NestedChild[] = innerData.map((cd, j) => {
            const ir = innerRects[j]!;
            return { d: cd, rect: snapRect(rect.x + 2 + ir.x, rect.y + DIR_HEADER_H + ir.y, ir.w, ir.h) };
          });
          return { d, rect, dirHeaderH: DIR_HEADER_H, nested };
        }
      }
    }
    return { d, rect, dirHeaderH: 0 };
  });
  return { items, pruned };
}

function computeTreemapLegend(
  current: TreeNode,
  colorMode: string,
  skin: { palette: string[] },
  priority: Map<string, number>,
  entryTags: Record<string, string[]>,
  defOf: (id: string) => { nameKey?: string; name: string } | undefined,
  defColor: (id: string) => string | undefined,
  t: TFunction,
) {
  if (colorMode === "age") return null;
  if (colorMode === "ext") {
    const byExt = new Map<string, number>();
    for (const c of current.children) {
      if (c.entry.isDir) continue;
      byExt.set(c.entry.ext || "", (byExt.get(c.entry.ext || "") ?? 0) + c.size);
    }
    return [...byExt.entries()]
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([ext]) => ({ key: ext || "(none)", label: ext ? `.${ext}` : t("ext.none"), color: paletteColor(skin.palette, ext || "(none)") }));
  }
  const byTag = new Map<string, number>();
  for (const c of current.children) {
    const dom = c.entry.isDir ? dominantTag(c, priority) : (entryTags[c.entry.path] ?? [])[0];
    if (dom) byTag.set(dom, (byTag.get(dom) ?? 0) + c.size);
  }
  return [...byTag.entries()]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([id]) => ({ key: id, label: defOf(id) ? t(defOf(id)!.nameKey ?? defOf(id)!.name) : id, color: defColor(id) ?? hashColor(id) }));
}

function TreemapTile({ clipId, d, rect, isNested, ctx }: { clipId: string; d: TmDatum; rect: SnappedRect; isNested: boolean; ctx: TileContext }) {
  if (rect.w <= 0 || rect.h <= 0) return null;
  const isOthers = d.othersCount !== undefined;
  const node = d.node;
  const selected = node ? ctx.selectedPath === node.entry.path : false;
  const hovered = node ? ctx.hoverPath === node.entry.path && !selected : false;
  const dimmed = node ? ctx.isDimmed(node) : false;
  const bg = isOthers ? ctx.othersColor : node ? ctx.colorOf(node) : ctx.othersColor;
  const pct = Math.round((d.value / ctx.parentSize) * 1000) / 10;
  const showLabel = rect.w > 46 && rect.h > 20;
  const showSub = rect.w > 84 && rect.h > 36;

  return (
    <g
      className={`treemap-node ${selected ? "selected" : ""} ${hovered ? "hovered" : ""} ${dimmed ? "dimmed" : ""}`}
      onMouseMove={(e) => {
        e.stopPropagation();
        ctx.onMouseMove(e, node, d.othersCount);
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (node) ctx.onSelect(node.entry.path);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (node?.entry.isDir) ctx.onNavigate(node.entry.path);
        else if (isOthers && !isNested) ctx.onExpandOthers();
      }}
    >
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={bg} stroke={ctx.strokeCol} strokeWidth={isNested ? 0.75 : 1} />
      {ctx.cushion && rect.w > 3 && rect.h > 3 && (
        <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill="url(#tm-cushion-grad)" pointerEvents="none" />
      )}
      {showLabel && (
        <>
          <clipPath id={clipId}>
            <rect x={rect.x + 3} y={rect.y + 2} width={Math.max(0, rect.w - 6)} height={Math.max(0, rect.h - 4)} />
          </clipPath>
          <g clipPath={`url(#${clipId})`} pointerEvents="none">
            <text x={rect.x + 6} y={rect.y + 14} className="treemap-svg-lbl">
              {truncateLabel(isOthers ? d.name : node!.entry.name, rect.w - 12)}
            </text>
            {showSub && (
              <text x={rect.x + 6} y={rect.y + 27} className="treemap-svg-sub">
                {truncateLabel(`${formatBytes(d.value)} · ${pct}%`, rect.w - 12, 6.0)}
              </text>
            )}
          </g>
        </>
      )}
      {(selected || hovered) && (
        <rect
          x={rect.x + 1.5}
          y={rect.y + 1.5}
          width={Math.max(0, rect.w - 3)}
          height={Math.max(0, rect.h - 3)}
          fill="none"
          className="treemap-highlight"
          pointerEvents="none"
        />
      )}
    </g>
  );
}

function TreemapDirGroup({
  idx,
  d,
  node,
  rect,
  nested,
  ctx,
}: {
  idx: number;
  d: TmDatum;
  node: TreeNode;
  rect: SnappedRect;
  nested: NestedChild[];
  ctx: TileContext;
}) {
  const selected = ctx.selectedPath === node.entry.path;
  const hovered = ctx.hoverPath === node.entry.path && !selected;
  const dimmed = ctx.isDimmed(node);
  const dirColor = ctx.colorOf(node);
  const pct = Math.round((d.value / ctx.parentSize) * 1000) / 10;
  const dirClipId = `tm-dc-${idx}`;

  return (
    <g className={`treemap-dir-group ${dimmed ? "dimmed" : ""}`}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={dirColor} stroke={ctx.strokeCol} strokeWidth={1} />
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill="#000000" fillOpacity={0.28} pointerEvents="none" />
      <g
        className="treemap-dir-head"
        onMouseMove={(e) => {
          e.stopPropagation();
          ctx.onMouseMove(e, node);
        }}
        onClick={(e) => {
          e.stopPropagation();
          ctx.onSelect(node.entry.path);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          ctx.onNavigate(node.entry.path);
        }}
      >
        <rect x={rect.x + 1} y={rect.y + 1} width={Math.max(0, rect.w - 2)} height={DIR_HEADER_H - 1} fill="transparent" />
        <clipPath id={dirClipId}>
          <rect x={rect.x + 4} y={rect.y + 1} width={Math.max(0, rect.w - 8)} height={DIR_HEADER_H - 2} />
        </clipPath>
        <text x={rect.x + 6} y={rect.y + 13} clipPath={`url(#${dirClipId})`} className="treemap-svg-dir-lbl" pointerEvents="none">
          {truncateLabel(`📁 ${node.entry.name} · ${formatBytes(d.value)} (${pct}%)`, rect.w - 12, 6.8)}
        </text>
      </g>
      {nested.map((child, j) => {
        const cKey = child.d.node ? child.d.node.entry.path : `${node.entry.path}-others-${j}`;
        return <TreemapTile key={cKey} clipId={`tm-nc-${idx}-${j}`} d={child.d} rect={child.rect} isNested={true} ctx={ctx} />;
      })}
      {(selected || hovered) && (
        <rect
          x={rect.x + 1.5}
          y={rect.y + 1.5}
          width={Math.max(0, rect.w - 3)}
          height={Math.max(0, rect.h - 3)}
          fill="none"
          className="treemap-highlight"
          pointerEvents="none"
        />
      )}
    </g>
  );
}

function TreemapTooltip({
  hover,
  size,
  parentSize,
  entryTags,
  defOf,
  defColor,
}: {
  hover: { x: number; y: number; node?: TreeNode; others?: number };
  size: { w: number; h: number };
  parentSize: number;
  entryTags: Record<string, string[]>;
  defOf: (id: string) => { nameKey?: string; name: string } | undefined;
  defColor: (id: string) => string | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="treemap-tooltip"
      style={{
        left: Math.min(hover.x, Math.max(0, size.w - 350)),
        top: Math.min(hover.y, Math.max(0, size.h - 140)),
      }}
    >
      {hover.node ? (
        <>
          <div className="tt-name">{hover.node.entry.name}</div>
          <div className="tt-path">{hover.node.entry.path}</div>
          <div style={{ marginTop: 4 }}>
            {formatBytes(hover.node.size)} ·{" "}
            {t("treemap.shareOfParent", {
              pct: Math.round((hover.node.size / parentSize) * 1000) / 10,
            })}
            {hover.node.entry.mtime > 0 && <> · {new Date(hover.node.entry.mtime).toLocaleDateString()}</>}
          </div>
          <div className="chips" style={{ marginTop: 5 }}>
            {(entryTags[hover.node.entry.path] ?? []).slice(0, 5).map((id) => (
              <span key={id} className="chip">
                <span className="dot" style={{ background: defColor(id) ?? "#888" }} />
                {defOf(id) ? t(defOf(id)!.nameKey ?? defOf(id)!.name) : id}
              </span>
            ))}
            {hover.node.entry.isDir && (entryTags[hover.node.entry.path] ?? []).length === 0 && <span className="hint">—</span>}
          </div>
        </>
      ) : (
        <div className="tt-name">{t("treemap.others", { count: hover.others ?? 0 })}</div>
      )}
    </div>
  );
}

function TreemapFooter({
  layout,
  colorMode,
  legend,
}: {
  layout: ReturnType<typeof computeTreemapLayout>;
  colorMode: string;
  legend: { key: string; label: string; color: string }[] | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="treemap-foot">
      <span>{t("treemap.clickHint")}</span>
      <span>{t("treemap.backHint")}</span>
      {layout?.pruned.hasOthers && (
        <span>
          {t("treemap.others", { count: layout.pruned.othersCount })} · {formatBytes(layout.pruned.othersSize)}
        </span>
      )}
      <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        {t("treemap.legend")}:
        {colorMode === "age" ? (
          <span className="age-bar" title={t("toolbar.byAge")} />
        ) : (
          (legend ?? []).map((item) => (
            <span key={item.key} className="chip" style={{ padding: "1px 7px" }}>
              <span className="dot" style={{ background: item.color }} />
              {item.label}
            </span>
          ))
        )}
      </span>
    </div>
  );
}
