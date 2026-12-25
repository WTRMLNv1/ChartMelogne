/**
 * Shared inset padding and padded plot rectangle utilities (logical pixels by default).
 */

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PlotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function paddingAll(v: number): Padding {
  return { top: v, right: v, bottom: v, left: v };
}

export function paddingSymmetric(vertical: number, horizontal: number): Padding {
  return { top: vertical, right: horizontal, bottom: vertical, left: horizontal };
}

export const ZERO_PADDING: Padding = paddingAll(0);
export const MINIMAL_DEFAULT_PADDING: Padding = paddingAll(8);

function cleanNonNegative(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export function sanitizePadding(p: Padding): Padding {
  return {
    top: cleanNonNegative(p.top),
    right: cleanNonNegative(p.right),
    bottom: cleanNonNegative(p.bottom),
    left: cleanNonNegative(p.left),
  };
}

export function paddingToPhysical(p: Padding, dpr: number): Padding {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const s = sanitizePadding(p);
  return {
    top: s.top * scale,
    right: s.right * scale,
    bottom: s.bottom * scale,
    left: s.left * scale,
  };
}

export function paddingAtLeast(p: Padding, minPx: number): Padding {
  const m = cleanNonNegative(minPx);
  const s = sanitizePadding(p);
  return {
    top: Math.max(s.top, m),
    right: Math.max(s.right, m),
    bottom: Math.max(s.bottom, m),
    left: Math.max(s.left, m),
  };
}

/**
 * Compute the inner drawable rectangle inside `(widthPx, heightPx)`.
 * If padding exceeds the available size, the corresponding dimension clamps to `0`.
 */
export function insetRect(p: Padding, widthPx: number, heightPx: number): PlotRect {
  const s = sanitizePadding(p);
  const w = cleanNonNegative(widthPx);
  const h = cleanNonNegative(heightPx);

  return {
    x: Math.min(s.left, w),
    y: Math.min(s.top, h),
    width: Math.max(0, w - s.left - s.right),
    height: Math.max(0, h - s.top - s.bottom),
  };
}

export function isPlotRectEmpty(rect: PlotRect): boolean {
  return rect.width <= 0 || rect.height <= 0;
}

export function plotRectContains(rect: PlotRect, px: number, py: number): boolean {
  return (
    !isPlotRectEmpty(rect) &&
    px >= rect.x &&
    px < rect.x + rect.width &&
    py >= rect.y &&
    py < rect.y + rect.height
  );
}
