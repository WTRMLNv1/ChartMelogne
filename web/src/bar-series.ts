/**
 * Standalone signed bar series (Canvas2D minimal mode, no pan/zoom/HUD/axes).
 * Designed for PnL per day / per stock without requiring timestamps or OHLC.
 */

import {
  MINIMAL_DEFAULT_PADDING,
  type Padding,
  type PlotRect,
  insetRect,
  isPlotRectEmpty,
  paddingToPhysical,
  plotRectContains,
} from './padding.js';

export type RgbaColor = [number, number, number, number];

export const ZERO_STUB_HEIGHT_PX = 2;
export const DEFAULT_MIN_SLOT_PX = 4;

export type AggregateFn = 'sum' | 'mean' | 'last';

export type BarOverflow =
  | { mode: 'minmax' }
  | { mode: 'aggregate'; func: AggregateFn; minSlotPx?: number };

export type BarBucketValue =
  | { kind: 'missing' }
  | { kind: 'single'; value: number }
  | { kind: 'minmax'; low: number; high: number };

export interface BarBucket {
  slot: number;
  startIndex: number;
  endIndex: number;
  value: BarBucketValue;
}

export interface BarBuckets {
  isBucketed: boolean;
  isMinmaxColumns: boolean;
  buckets: BarBucket[];
  range: BarRange;
}

export interface BarSeriesData {
  values: ArrayLike<number>;
  /** Optional category labels (must match `values.length` when provided). */
  labels?: string[];
}

export interface BarStyle {
  /** Normalized RGBA color (0..1) for values > 0. */
  positive: RgbaColor;
  /** Normalized RGBA color (0..1) for values < 0. */
  negative: RgbaColor;
  /** Normalized RGBA color (0..1) for the 2px flat stub drawn at value === 0. */
  zeroStubColor: RgbaColor;
  /** Share of each slot left empty, e.g. `0.2`. Clamped to `[0, 0.999]`. */
  gapRatio: number;
  /** Whether to draw the 1px zero baseline. */
  showZeroLine: boolean;
  /** Whether hovering highlights the bar and reports/shows a tooltip. */
  showTooltip: boolean;
  /** Logical-pixel inset padding around the bars. Defaults to `8px` all sides. */
  padding: Padding;
  /** Strategy for handling more values than fit in the physical plot width. */
  overflow: BarOverflow;
}

export const DEFAULT_BAR_STYLE: BarStyle = {
  positive: [0.0314, 0.6, 0.506, 1.0], // #089981
  negative: [0.937, 0.325, 0.314, 1.0], // #ef5350
  zeroStubColor: [0.471, 0.482, 0.525, 0.85], // #787b86
  gapRatio: 0.2,
  showZeroLine: true,
  showTooltip: true,
  padding: { ...MINIMAL_DEFAULT_PADDING },
  overflow: { mode: 'minmax' },
};

export interface BarRange {
  min: number;
  max: number;
}

export interface BarRect {
  index: number;
  value: number;
  x: number;
  y: number;
  width: number;
  height: number;
  isPositive: boolean;
  isZeroStub: boolean;
}

export interface BarSeriesLayout {
  widthPx: number;
  heightPx: number;
  plotRect: PlotRect;
  range: BarRange;
  zeroY: number;
  slotWidth: number;
  barWidth: number;
  totalSlots: number;
  isBucketed: boolean;
  isMinmaxColumns: boolean;
  buckets: BarBuckets;
  bars: BarRect[];
}

export interface BarHoverInfo {
  /** Slot index in the bucketed series (equals raw index when unbucketed). */
  index: number;
  startIndex: number;
  endIndex: number;
  isBucketed: boolean;
  mode: 'none' | 'minmax' | 'aggregate';
  /** Single or aggregated value (present when `mode !== 'minmax'` or `low === high`). */
  value?: number;
  /** Lowest finite value (present in `minmax` mode). */
  low?: number;
  /** Highest finite value (present in `minmax` mode). */
  high?: number;
  /** Formatted label (single label, `first – last`, or `#start–end` when unlabeled). */
  label?: string;
  firstLabel?: string;
  lastLabel?: string;
  xCss: number;
  yCss: number;
}

export interface SignedBarChartOptions {
  style?: Partial<BarStyle>;
  background?: string;
  zeroLineColor?: string;
  dpr?: number;
  onHover?: (info: BarHoverInfo | null) => void;
}

export function validateBarSeries(data: BarSeriesData): void {
  if (data.labels !== undefined && data.labels.length !== data.values.length) {
    throw new Error(
      `BarSeries label length (${data.labels.length}) does not match values length (${data.values.length})`
    );
  }
}

export function computeBarRange(values: ArrayLike<number>): BarRange {
  let min = 0;
  let max = 0;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }

  if (min === 0 && max === 0) {
    max = 1;
  }

  return { min, max };
}

/**
 * Compute the zero-anchored value range from bucketed values.
 * Empty, all-zero, and all-missing buckets return `{ min: 0, max: 1 }`.
 */
export function computeBucketRange(buckets: readonly BarBucket[]): BarRange {
  let min = 0;
  let max = 0;

  for (let i = 0; i < buckets.length; i++) {
    const bv = buckets[i].value;
    if (bv.kind === 'missing') continue;
    if (bv.kind === 'single') {
      if (!Number.isFinite(bv.value)) continue;
      if (bv.value < min) min = bv.value;
      if (bv.value > max) max = bv.value;
    } else {
      if (Number.isFinite(bv.low) && bv.low < min) min = bv.low;
      if (Number.isFinite(bv.high) && bv.high > max) max = bv.high;
    }
  }

  if (min === 0 && max === 0) {
    max = 1;
  }

  return { min, max };
}

/**
 * Pure bucketing function shared by layout, Canvas2D rendering, and hit-testing.
 * `plotWidthPx` must be the inner plot width in **physical** pixels (after DPR-scaled padding).
 * When values already fit without overflowing, no bucketing is performed and slots map 1:1.
 */
export function bucketBarValues(
  values: ArrayLike<number>,
  plotWidthPx: number,
  overflow: BarOverflow = { mode: 'minmax' }
): BarBuckets {
  const n = values.length;
  if (n === 0) {
    return {
      isBucketed: false,
      isMinmaxColumns: false,
      buckets: [],
      range: { min: 0, max: 1 },
    };
  }

  const makeUnbucketed = (): BarBuckets => {
    const buckets: BarBucket[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const v = values[i];
      buckets[i] = {
        slot: i,
        startIndex: i,
        endIndex: i + 1,
        value: Number.isFinite(v) ? { kind: 'single', value: v } : { kind: 'missing' },
      };
    }
    return {
      isBucketed: false,
      isMinmaxColumns: false,
      buckets,
      range: computeBucketRange(buckets),
    };
  };

  if (!Number.isFinite(plotWidthPx) || plotWidthPx <= 0) {
    return makeUnbucketed();
  }

  if (overflow.mode === 'minmax') {
    const maxCols = Math.max(1, Math.floor(plotWidthPx));
    if (n <= maxCols) {
      return makeUnbucketed();
    }

    const buckets: BarBucket[] = new Array(maxCols);
    for (let col = 0; col < maxCols; col++) {
      const start = Math.floor((col * n) / maxCols);
      const end = Math.floor(((col + 1) * n) / maxCols);

      let low = Number.POSITIVE_INFINITY;
      let high = Number.NEGATIVE_INFINITY;
      let hasFinite = false;

      for (let i = start; i < end; i++) {
        const v = values[i];
        if (!Number.isFinite(v)) continue;
        hasFinite = true;
        if (v < low) low = v;
        if (v > high) high = v;
      }

      buckets[col] = {
        slot: col,
        startIndex: start,
        endIndex: end,
        value: hasFinite ? { kind: 'minmax', low, high } : { kind: 'missing' },
      };
    }

    return {
      isBucketed: true,
      isMinmaxColumns: true,
      buckets,
      range: computeBucketRange(buckets),
    };
  }

  const rawMinSlot = overflow.minSlotPx;
  const minSlot =
    rawMinSlot !== undefined && Number.isFinite(rawMinSlot) && rawMinSlot > 0
      ? rawMinSlot
      : DEFAULT_MIN_SLOT_PX;
  const maxSlots = Math.max(1, Math.floor(plotWidthPx / minSlot));
  if (n <= maxSlots) {
    return makeUnbucketed();
  }

  const bucketSize = Math.ceil(n / maxSlots);
  const bucketCount = Math.ceil(n / bucketSize);
  const buckets: BarBucket[] = new Array(bucketCount);

  for (let b = 0; b < bucketCount; b++) {
    const start = b * bucketSize;
    const end = Math.min(n, start + bucketSize);

    let sum = 0;
    let count = 0;
    let last = 0;

    for (let i = start; i < end; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      sum += v;
      count += 1;
      last = v;
    }

    let value: BarBucketValue;
    if (count === 0) {
      value = { kind: 'missing' };
    } else if (overflow.func === 'sum') {
      value = { kind: 'single', value: sum };
    } else if (overflow.func === 'mean') {
      value = { kind: 'single', value: sum / count };
    } else {
      value = { kind: 'single', value: last };
    }

    buckets[b] = {
      slot: b,
      startIndex: start,
      endIndex: end,
      value,
    };
  }

  return {
    isBucketed: true,
    isMinmaxColumns: false,
    buckets,
    range: computeBucketRange(buckets),
  };
}

export function computeBarLayoutFromBuckets(
  buckets: BarBuckets,
  widthPx: number,
  heightPx: number,
  style?: Partial<BarStyle>,
  dpr = 1
): BarSeriesLayout {
  const range = buckets.range;
  const span =
    range.max - range.min > 0 && Number.isFinite(range.max - range.min) ? range.max - range.min : 1;
  const pad = paddingToPhysical(style?.padding ?? DEFAULT_BAR_STYLE.padding, dpr);
  const plotRect = insetRect(pad, widthPx, heightPx);
  const totalSlots = buckets.buckets.length;
  const isBucketed = buckets.isBucketed;
  const isMinmaxColumns = buckets.isMinmaxColumns;

  if (totalSlots === 0 || isPlotRectEmpty(plotRect)) {
    const rawZero = plotRect.y + (range.max / span) * plotRect.height;
    return {
      widthPx,
      heightPx,
      plotRect,
      range,
      zeroY: Math.min(plotRect.y + plotRect.height, Math.max(plotRect.y, Math.round(rawZero))),
      slotWidth: 0,
      barWidth: 0,
      totalSlots,
      isBucketed,
      isMinmaxColumns,
      buckets,
      bars: [],
    };
  }

  const rawGap = style?.gapRatio ?? DEFAULT_BAR_STYLE.gapRatio;
  const gap = Number.isFinite(rawGap) ? Math.min(0.999, Math.max(0, rawGap)) : 0;

  const slotWidth = isMinmaxColumns ? 1 : plotRect.width / totalSlots;
  const rawBarWidth = isMinmaxColumns ? 1 : slotWidth * (1 - gap);
  const plotTop = plotRect.y;
  const plotBottom = plotRect.y + plotRect.height;
  const plotLeft = plotRect.x;
  const plotRight = plotRect.x + plotRect.width;

  const zeroY = Math.min(
    plotBottom,
    Math.max(plotTop, plotTop + Math.round((range.max / span) * plotRect.height))
  );

  const computeSegment = (
    value: number
  ): { y: number; height: number; isZeroStub: boolean } => {
    if (value > 0) {
      const rawTop = Math.min(
        plotBottom,
        Math.max(plotTop, plotTop + Math.round(((range.max - value) / span) * plotRect.height))
      );
      let top = Math.min(zeroY, Math.max(plotTop, rawTop));
      let bottom = zeroY;
      if (bottom - top < 1) {
        if (bottom >= plotTop + 1) {
          top = bottom - 1;
        } else {
          top = plotTop;
          bottom = Math.min(plotBottom, plotTop + 1);
        }
      }
      return { y: top, height: bottom - top, isZeroStub: false };
    }
    if (value < 0) {
      const rawBottom = Math.min(
        plotBottom,
        Math.max(plotTop, plotTop + Math.round(((range.max - value) / span) * plotRect.height))
      );
      let top = zeroY;
      let bottom = Math.min(plotBottom, Math.max(zeroY, rawBottom));
      if (bottom - top < 1) {
        if (top + 1 <= plotBottom) {
          bottom = top + 1;
        } else {
          bottom = plotBottom;
          top = Math.max(plotTop, plotBottom - 1);
        }
      }
      return { y: top, height: bottom - top, isZeroStub: false };
    }
    const stubH = Math.min(ZERO_STUB_HEIGHT_PX, plotRect.height);
    const maxTop = Math.max(plotTop, plotBottom - stubH);
    const y = Math.min(maxTop, Math.max(plotTop, zeroY - Math.floor(stubH * 0.5)));
    return { y, height: stubH, isZeroStub: true };
  };

  const bars: BarRect[] = [];
  for (let i = 0; i < totalSlots; i++) {
    const bucket = buckets.buckets[i];
    if (bucket.value.kind === 'missing') continue;

    let x0: number;
    let width: number;
    if (isMinmaxColumns) {
      const maxX0 = Math.max(plotLeft, plotRight - 1);
      x0 = Math.min(maxX0, Math.max(plotLeft, plotLeft + bucket.slot));
      const x1 = Math.min(plotRight, x0 + 1);
      width = Math.max(plotRect.width >= 1 ? 1 : 0, x1 - x0);
    } else {
      const rawX0 = plotLeft + bucket.slot * slotWidth + slotWidth * gap * 0.5;
      const maxX0 = Math.max(plotLeft, plotRight - 1);
      x0 = Math.min(maxX0, Math.max(plotLeft, Math.round(rawX0)));
      const x1 = Math.min(plotRight, Math.max(x0 + 1, Math.round(rawX0 + rawBarWidth)));
      width = Math.max(plotRect.width >= 1 ? 1 : 0, x1 - x0);
    }

    if (bucket.value.kind === 'single') {
      const seg = computeSegment(bucket.value.value);
      bars.push({
        index: bucket.slot,
        value: bucket.value.value,
        x: x0,
        y: seg.y,
        width,
        height: seg.height,
        isPositive: bucket.value.value >= 0,
        isZeroStub: seg.isZeroStub,
      });
    } else {
      const { low, high } = bucket.value;
      if (high > 0) {
        const seg = computeSegment(high);
        bars.push({
          index: bucket.slot,
          value: high,
          x: x0,
          y: seg.y,
          width,
          height: seg.height,
          isPositive: true,
          isZeroStub: seg.isZeroStub,
        });
      }
      if (low < 0) {
        const seg = computeSegment(low);
        bars.push({
          index: bucket.slot,
          value: low,
          x: x0,
          y: seg.y,
          width,
          height: seg.height,
          isPositive: false,
          isZeroStub: seg.isZeroStub,
        });
      }
      if (low === 0 && high === 0) {
        const seg = computeSegment(0);
        bars.push({
          index: bucket.slot,
          value: 0,
          x: x0,
          y: seg.y,
          width,
          height: seg.height,
          isPositive: true,
          isZeroStub: seg.isZeroStub,
        });
      }
    }
  }

  return {
    widthPx,
    heightPx,
    plotRect,
    range,
    zeroY,
    slotWidth,
    barWidth: rawBarWidth,
    totalSlots,
    isBucketed,
    isMinmaxColumns,
    buckets,
    bars,
  };
}

export function computeBarLayout(
  values: ArrayLike<number>,
  widthPx: number,
  heightPx: number,
  style?: Partial<BarStyle>,
  dpr = 1
): BarSeriesLayout {
  const pad = paddingToPhysical(style?.padding ?? DEFAULT_BAR_STYLE.padding, dpr);
  const plotRect = insetRect(pad, widthPx, heightPx);
  const overflow = style?.overflow ?? DEFAULT_BAR_STYLE.overflow;
  const buckets = bucketBarValues(values, plotRect.width, overflow);
  return computeBarLayoutFromBuckets(buckets, widthPx, heightPx, style, dpr);
}

/**
 * Hit-test a device-pixel coordinate against the padded plot area of `layout`,
 * returning the non-missing [`BarBucket`] (or `null` outside the plot rect or on missing buckets).
 */
export function hitTestBucket(layout: BarSeriesLayout, px: number, py: number): BarBucket | null {
  if (layout.totalSlots === 0 || layout.slotWidth <= 0 || !plotRectContains(layout.plotRect, px, py)) {
    return null;
  }
  const slot = Math.min(
    layout.totalSlots - 1,
    Math.max(0, Math.floor((px - layout.plotRect.x) / layout.slotWidth))
  );
  const bucket = layout.buckets.buckets[slot];
  if (!bucket || bucket.value.kind === 'missing') {
    return null;
  }
  return bucket;
}

/**
 * Hit-test a device-pixel coordinate against the padded plot area of `layout`.
 * Returns the bucket/slot index, or `null` outside the plot rect or over missing buckets.
 */
export function hitTestBar(
  _values: ArrayLike<number>,
  layout: BarSeriesLayout,
  px: number,
  py: number
): number | null {
  return hitTestBucket(layout, px, py)?.slot ?? null;
}

function buildHoverInfo(
  bucket: BarBucket,
  layout: BarSeriesLayout,
  labels: string[] | undefined,
  xCss: number,
  yCss: number
): BarHoverInfo | null {
  if (bucket.value.kind === 'missing') {
    return null;
  }
  const isSingle = bucket.endIndex - bucket.startIndex <= 1;
  const firstLabel = labels?.[bucket.startIndex];
  const lastLabel = labels?.[bucket.endIndex - 1];
  const label = isSingle
    ? firstLabel
    : firstLabel !== undefined && lastLabel !== undefined
      ? `${firstLabel} – ${lastLabel}`
      : `#${bucket.startIndex + 1}–${bucket.endIndex}`;

  const mode: BarHoverInfo['mode'] = !layout.isBucketed
    ? 'none'
    : layout.isMinmaxColumns
      ? 'minmax'
      : 'aggregate';

  if (bucket.value.kind === 'single') {
    return {
      index: bucket.slot,
      startIndex: bucket.startIndex,
      endIndex: bucket.endIndex,
      isBucketed: layout.isBucketed,
      mode,
      value: bucket.value.value,
      label,
      firstLabel,
      lastLabel,
      xCss,
      yCss,
    };
  }

  const { low, high } = bucket.value;
  return {
    index: bucket.slot,
    startIndex: bucket.startIndex,
    endIndex: bucket.endIndex,
    isBucketed: layout.isBucketed,
    mode,
    value: low === high ? low : undefined,
    low,
    high,
    label,
    firstLabel,
    lastLabel,
    xCss,
    yCss,
  };
}

function rgbaToCss(c: RgbaColor): string {
  const r = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
  const g = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
  const b = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
  const a = Math.min(1, Math.max(0, c[3]));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function brighten(c: RgbaColor, amount = 0.22): RgbaColor {
  return [
    c[0] + (1 - c[0]) * amount,
    c[1] + (1 - c[1]) * amount,
    c[2] + (1 - c[2]) * amount,
    c[3],
  ];
}

function overflowEquals(a: BarOverflow, b: BarOverflow): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === 'minmax' && b.mode === 'minmax') return true;
  if (a.mode === 'aggregate' && b.mode === 'aggregate') {
    return a.func === b.func && a.minSlotPx === b.minSlotPx;
  }
  return false;
}

function paddingEquals(a: Padding, b: Padding): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}

/**
 * Minimal Canvas2D signed bar chart rendered with `fillRect`.
 * Supports configurable padding, overflow bucketing (`minmax` / `aggregate`),
 * 2px grey zero stubs, and optional hover highlight/tooltip.
 * Buckets and layout are recomputed only when data, width, DPR, or layout options change — never on hover.
 */
export class SignedBarChart {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private values: number[] = [];
  private labels: string[] | undefined;
  private style: BarStyle;
  private background: string;
  private zeroLineColor: string;
  private dpr: number;
  private lastLayout: BarSeriesLayout | null = null;
  private layoutDirty = true;
  private lastWidthPx = 0;
  private lastHeightPx = 0;
  private lastDpr = 0;
  private hoveredIndex: number | null = null;
  private readonly onHover?: (info: BarHoverInfo | null) => void;
  private readonly handleMouseMove?: (e: MouseEvent) => void;
  private readonly handleMouseLeave?: () => void;

  constructor(canvas: HTMLCanvasElement, options: SignedBarChartOptions = {}) {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to acquire 2D rendering context for SignedBarChart');
    }
    this.canvas = canvas;
    this.ctx = ctx;
    this.style = {
      ...DEFAULT_BAR_STYLE,
      ...options.style,
      padding: { ...(options.style?.padding ?? DEFAULT_BAR_STYLE.padding) },
      overflow: options.style?.overflow ? { ...options.style.overflow } : { ...DEFAULT_BAR_STYLE.overflow },
    };
    this.background = options.background ?? '#131722';
    this.zeroLineColor = options.zeroLineColor ?? 'rgba(120, 123, 134, 0.55)';
    this.dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    this.onHover = options.onHover;

    if (typeof canvas.addEventListener === 'function') {
      this.handleMouseMove = (e: MouseEvent) => {
        if (!this.style.showTooltip) return;
        const rect = canvas.getBoundingClientRect();
        this.hoverAt(e.clientX - rect.left, e.clientY - rect.top);
      };
      this.handleMouseLeave = () => this.clearHover();
      canvas.addEventListener('mousemove', this.handleMouseMove);
      canvas.addEventListener('mouseleave', this.handleMouseLeave);
    }
  }

  destroy(): void {
    if (typeof this.canvas.removeEventListener === 'function') {
      if (this.handleMouseMove) this.canvas.removeEventListener('mousemove', this.handleMouseMove);
      if (this.handleMouseLeave) this.canvas.removeEventListener('mouseleave', this.handleMouseLeave);
    }
  }

  setData(data: BarSeriesData): void {
    validateBarSeries(data);
    this.values = Array.from(data.values);
    this.labels = data.labels ? data.labels.slice() : undefined;
    this.hoveredIndex = null;
    this.layoutDirty = true;
    this.render();
  }

  setStyle(style: Partial<BarStyle>): void {
    const nextPadding = style.padding ? { ...style.padding } : this.style.padding;
    const nextOverflow = style.overflow ? { ...style.overflow } : this.style.overflow;
    const nextGap = style.gapRatio ?? this.style.gapRatio;
    const affectsLayout =
      nextGap !== this.style.gapRatio ||
      !paddingEquals(nextPadding, this.style.padding) ||
      !overflowEquals(nextOverflow, this.style.overflow);

    this.style = {
      ...this.style,
      ...style,
      padding: nextPadding,
      overflow: nextOverflow,
    };
    if (affectsLayout) {
      this.hoveredIndex = null;
      this.layoutDirty = true;
    }
    if (!this.style.showTooltip && this.hoveredIndex !== null) {
      this.hoveredIndex = null;
      this.onHover?.(null);
    }
    this.render();
  }

  /** Test or drive hover state at logical CSS coordinates inside the canvas. */
  hoverAt(xCss: number, yCss: number): BarHoverInfo | null {
    if (!this.style.showTooltip || !this.lastLayout) {
      this.clearHover();
      return null;
    }
    const bucket = hitTestBucket(this.lastLayout, xCss * this.dpr, yCss * this.dpr);
    const info = bucket ? buildHoverInfo(bucket, this.lastLayout, this.labels, xCss, yCss) : null;
    const nextIdx = info?.index ?? null;
    if (nextIdx === this.hoveredIndex) {
      return info;
    }
    this.hoveredIndex = nextIdx;
    this.onHover?.(info);
    this.draw();
    return info;
  }

  clearHover(): void {
    if (this.hoveredIndex === null) return;
    this.hoveredIndex = null;
    this.onHover?.(null);
    this.draw();
  }

  getData(): { values: number[]; labels?: string[] } {
    return {
      values: this.values.slice(),
      labels: this.labels ? this.labels.slice() : undefined,
    };
  }

  getStyle(): BarStyle {
    return {
      positive: [...this.style.positive],
      negative: [...this.style.negative],
      zeroStubColor: [...this.style.zeroStubColor],
      gapRatio: this.style.gapRatio,
      showZeroLine: this.style.showZeroLine,
      showTooltip: this.style.showTooltip,
      padding: { ...this.style.padding },
      overflow: { ...this.style.overflow },
    };
  }

  getLayout(): BarSeriesLayout | null {
    return this.lastLayout;
  }

  resize(widthCss?: number, heightCss?: number, dpr?: number): void {
    if (dpr !== undefined && dpr > 0 && dpr !== this.dpr) {
      this.dpr = dpr;
      this.layoutDirty = true;
    }
    const w = widthCss ?? this.canvas.clientWidth ?? this.canvas.width;
    const h = heightCss ?? this.canvas.clientHeight ?? this.canvas.height;
    const nextW = Math.max(1, Math.round(w * this.dpr));
    const nextH = Math.max(1, Math.round(h * this.dpr));
    if (nextW !== this.canvas.width || nextH !== this.canvas.height) {
      this.canvas.width = nextW;
      this.canvas.height = nextH;
      this.layoutDirty = true;
    }
    this.render();
  }

  render(): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (
      this.layoutDirty ||
      this.lastLayout === null ||
      w !== this.lastWidthPx ||
      h !== this.lastHeightPx ||
      this.dpr !== this.lastDpr
    ) {
      this.lastLayout = computeBarLayout(this.values, w, h, this.style, this.dpr);
      this.lastWidthPx = w;
      this.lastHeightPx = h;
      this.lastDpr = this.dpr;
      this.layoutDirty = false;
    }
    this.draw();
  }

  private draw(): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;
    const layout = this.lastLayout;

    ctx.fillStyle = this.background;
    ctx.fillRect(0, 0, w, h);

    if (!layout || isPlotRectEmpty(layout.plotRect)) {
      return;
    }

    const posColor = rgbaToCss(this.style.positive);
    const negColor = rgbaToCss(this.style.negative);
    const zeroColor = rgbaToCss(this.style.zeroStubColor);
    const posHover = rgbaToCss(brighten(this.style.positive));
    const negHover = rgbaToCss(brighten(this.style.negative));
    const zeroHover = rgbaToCss(brighten(this.style.zeroStubColor));
    const activeHover = this.style.showTooltip ? this.hoveredIndex : null;

    if (this.style.showZeroLine) {
      const zy = Math.min(
        layout.plotRect.y + layout.plotRect.height - 1,
        Math.max(layout.plotRect.y, layout.zeroY)
      );
      ctx.fillStyle = this.zeroLineColor;
      ctx.fillRect(layout.plotRect.x, zy, layout.plotRect.width, 1);
    }

    for (const bar of layout.bars) {
      if (bar.height <= 0) continue;
      const isHovered = activeHover === bar.index;
      if (bar.isZeroStub) {
        ctx.fillStyle = isHovered ? zeroHover : zeroColor;
      } else if (bar.isPositive) {
        ctx.fillStyle = isHovered ? posHover : posColor;
      } else {
        ctx.fillStyle = isHovered ? negHover : negColor;
      }
      ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
    }
  }
}

export function createBarChart(
  canvas: HTMLCanvasElement,
  options?: SignedBarChartOptions
): SignedBarChart {
  return new SignedBarChart(canvas, options);
}
