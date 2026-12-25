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
}

export const DEFAULT_BAR_STYLE: BarStyle = {
  positive: [0.0314, 0.6, 0.506, 1.0], // #089981
  negative: [0.937, 0.325, 0.314, 1.0], // #ef5350
  zeroStubColor: [0.471, 0.482, 0.525, 0.85], // #787b86
  gapRatio: 0.2,
  showZeroLine: true,
  showTooltip: true,
  padding: { ...MINIMAL_DEFAULT_PADDING },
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
  bars: BarRect[];
}

export interface BarHoverInfo {
  index: number;
  value: number;
  label?: string;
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

export function computeBarLayout(
  values: ArrayLike<number>,
  widthPx: number,
  heightPx: number,
  style?: Partial<BarStyle>,
  dpr = 1
): BarSeriesLayout {
  const range = computeBarRange(values);
  const span =
    range.max - range.min > 0 && Number.isFinite(range.max - range.min) ? range.max - range.min : 1;
  const pad = paddingToPhysical(style?.padding ?? DEFAULT_BAR_STYLE.padding, dpr);
  const plotRect = insetRect(pad, widthPx, heightPx);
  const n = values.length;

  if (n === 0 || isPlotRectEmpty(plotRect)) {
    const rawZero = plotRect.y + (range.max / span) * plotRect.height;
    return {
      widthPx,
      heightPx,
      plotRect,
      range,
      zeroY: Math.min(plotRect.y + plotRect.height, Math.max(plotRect.y, Math.round(rawZero))),
      slotWidth: 0,
      barWidth: 0,
      totalSlots: n,
      bars: [],
    };
  }

  const rawGap = style?.gapRatio ?? DEFAULT_BAR_STYLE.gapRatio;
  const gap = Number.isFinite(rawGap) ? Math.min(0.999, Math.max(0, rawGap)) : 0;

  const slotWidth = plotRect.width / n;
  const rawBarWidth = slotWidth * (1 - gap);
  const plotTop = plotRect.y;
  const plotBottom = plotRect.y + plotRect.height;
  const plotLeft = plotRect.x;
  const plotRight = plotRect.x + plotRect.width;

  const zeroY = Math.min(
    plotBottom,
    Math.max(plotTop, plotTop + Math.round((range.max / span) * plotRect.height))
  );

  const bars: BarRect[] = [];
  for (let i = 0; i < n; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;

    const rawX0 = plotLeft + i * slotWidth + slotWidth * gap * 0.5;
    const maxX0 = Math.max(plotLeft, plotRight - 1);
    const x0 = Math.min(maxX0, Math.max(plotLeft, Math.round(rawX0)));
    const x1 = Math.min(plotRight, Math.max(x0 + 1, Math.round(rawX0 + rawBarWidth)));
    const width = Math.max(plotRect.width >= 1 ? 1 : 0, x1 - x0);

    let y = zeroY;
    let height = 0;
    let isZeroStub = false;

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
      y = top;
      height = bottom - top;
    } else if (value < 0) {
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
      y = top;
      height = bottom - top;
    } else {
      const stubH = Math.min(ZERO_STUB_HEIGHT_PX, plotRect.height);
      const maxTop = Math.max(plotTop, plotBottom - stubH);
      y = Math.min(maxTop, Math.max(plotTop, zeroY - Math.floor(stubH * 0.5)));
      height = stubH;
      isZeroStub = true;
    }

    bars.push({
      index: i,
      value,
      x: x0,
      y,
      width,
      height,
      isPositive: value >= 0,
      isZeroStub,
    });
  }

  return {
    widthPx,
    heightPx,
    plotRect,
    range,
    zeroY,
    slotWidth,
    barWidth: rawBarWidth,
    totalSlots: n,
    bars,
  };
}

/**
 * Hit-test a device-pixel coordinate against the padded plot area of `layout`.
 * Returns `null` outside the plot rect or over `NaN` / non-finite slots.
 */
export function hitTestBar(
  values: ArrayLike<number>,
  layout: BarSeriesLayout,
  px: number,
  py: number
): number | null {
  if (layout.totalSlots === 0 || layout.slotWidth <= 0 || !plotRectContains(layout.plotRect, px, py)) {
    return null;
  }
  const slot = Math.min(
    layout.totalSlots - 1,
    Math.max(0, Math.floor((px - layout.plotRect.x) / layout.slotWidth))
  );
  const v = values[slot];
  return Number.isFinite(v) ? slot : null;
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

/**
 * Minimal Canvas2D signed bar chart rendered with `fillRect`.
 * Supports configurable padding, 2px grey zero stubs, and optional hover highlight/tooltip.
 * No pan, zoom, crosshair, axes, or HUD.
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
    this.render();
  }

  setStyle(style: Partial<BarStyle>): void {
    this.style = {
      ...this.style,
      ...style,
      padding: style.padding ? { ...style.padding } : this.style.padding,
    };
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
    const idx = hitTestBar(this.values, this.lastLayout, xCss * this.dpr, yCss * this.dpr);
    if (idx === this.hoveredIndex) {
      return idx === null
        ? null
        : { index: idx, value: this.values[idx], label: this.labels?.[idx], xCss, yCss };
    }
    this.hoveredIndex = idx;
    const info =
      idx === null
        ? null
        : { index: idx, value: this.values[idx], label: this.labels?.[idx], xCss, yCss };
    this.onHover?.(info);
    this.render();
    return info;
  }

  clearHover(): void {
    if (this.hoveredIndex === null) return;
    this.hoveredIndex = null;
    this.onHover?.(null);
    this.render();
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
    };
  }

  getLayout(): BarSeriesLayout | null {
    return this.lastLayout;
  }

  resize(widthCss?: number, heightCss?: number, dpr?: number): void {
    if (dpr !== undefined && dpr > 0) {
      this.dpr = dpr;
    }
    const w = widthCss ?? this.canvas.clientWidth ?? this.canvas.width;
    const h = heightCss ?? this.canvas.clientHeight ?? this.canvas.height;
    this.canvas.width = Math.max(1, Math.round(w * this.dpr));
    this.canvas.height = Math.max(1, Math.round(h * this.dpr));
    this.render();
  }

  render(): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    ctx.fillStyle = this.background;
    ctx.fillRect(0, 0, w, h);

    const layout = computeBarLayout(this.values, w, h, this.style, this.dpr);
    this.lastLayout = layout;

    if (isPlotRectEmpty(layout.plotRect)) {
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
      const zy = Math.min(layout.plotRect.y + layout.plotRect.height - 1, Math.max(layout.plotRect.y, layout.zeroY));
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
