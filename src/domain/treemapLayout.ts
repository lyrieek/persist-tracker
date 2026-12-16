export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Squarified treemap layout (Bruls et al., as used by d3/@visx): greedily
 * packs rows along the shorter side of the remaining rectangle, choosing
 * row breaks that keep rectangles as square as possible.
 *
 * Input values must be in descending order for best results.
 * Returns one rect per value, inset by `padding` on every side.
 */
export function squarifyLayout(values: number[], width: number, height: number, padding = 1): Rect[] {
  const n = values.length;
  if (n === 0 || width <= 0 || height <= 0) return [];
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => ({ x: padding, y: padding, w: 0, h: 0 }));

  const scale = (width * height) / total;
  const areas = values.map((v) => Math.max(0, v) * scale);
  const rects: Rect[] = Array.from({ length: n });

  let x = 0;
  let y = 0;
  let w = width;
  let h = height;

  let rowStart = 0;
  let rowArea = 0;

  const worstAspect = (start: number, end: number, area: number, side: number): number => {
    if (area <= 0 || side <= 0) return Infinity;
    let min = Infinity;
    let max = 0;
    for (let i = start; i < end; i++) {
      const a = areas[i]!;
      if (a > 0) {
        if (a < min) min = a;
        if (a > max) max = a;
      }
    }
    if (!Number.isFinite(min)) return Infinity;
    const s2 = side * side;
    return Math.max((s2 * max) / (area * area), (area * area) / (s2 * min));
  };

  const flushRow = (end: number) => {
    if (end <= rowStart) return;
    if (w <= h) {
      // Horizontal strip across the top.
      const stripH = rowArea / w;
      let cx = x;
      for (let i = rowStart; i < end; i++) {
        const cw = stripH > 0 ? areas[i]! / stripH : 0;
        rects[i] = { x: cx, y, w: cw, h: stripH };
        cx += cw;
      }
      y += stripH;
      h -= stripH;
    } else {
      // Vertical strip down the left.
      const stripW = rowArea / h;
      let cy = y;
      for (let i = rowStart; i < end; i++) {
        const ch = stripW > 0 ? areas[i]! / stripW : 0;
        rects[i] = { x, y: cy, w: stripW, h: ch };
        cy += ch;
      }
      x += stripW;
      w -= stripW;
    }
    rowStart = end;
    rowArea = 0;
  };

  for (let i = 0; i < n; i++) {
    const side = Math.min(w, h);
    const before = worstAspect(rowStart, i, rowArea, side);
    const after = worstAspect(rowStart, i + 1, rowArea + areas[i]!, side);
    if (rowArea > 0 && after > before) {
      flushRow(i);
    }
    rowArea += areas[i]!;
  }
  flushRow(n);

  return rects.map((r) => ({
    x: r.x + padding,
    y: r.y + padding,
    w: Math.max(0, r.w - padding * 2),
    h: Math.max(0, r.h - padding * 2),
  }));
}
