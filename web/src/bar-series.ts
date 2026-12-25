/**
 * Standalone signed bar series (Canvas2D minimal mode, no pan/zoom/HUD/axes).
 * Designed for PnL per day / per stock without requiring timestamps or OHLC.
 */

export type RgbaColor = [number, number, number, number];

export interface BarSeriesData {
  values: ArrayLike<number>;
  /** Optional category labels (must match `values.length` when provided; stored, undrawn in v1). */
  labels?: string[];
}

export interface BarStyle {
  /** Normalized RGBA color (0..1) for values >= 0. */
  positive: RgbaColor;
  /** Normalized RGBA color (0..1) for values < 0. */
  negative: RgbaColor;
  /** Share of each slot left empty, e.g. `0.2`. Clamped to `[0, 0.999]`. */
  gapRatio: number;
  /** Whether to draw the 1px zero baseline. */
  showZeroLine: boolean;
}

export const DEFAULT_BAR_STYLE: BarStyle = {
  positive: [0.0314, 0.6, 0.506, 1.0], // #089981
  negative: [0.937, 0.325, 0.314, 1.0], // #ef5350
  gapRatio: 0.2,
  showZeroLine: true,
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
}

export interface BarSeriesLayout {
  widthPx: number;
  heightPx: number;
  range: BarRange;
  zeroY: number;
  slotWidth: number;
  barWidth: number;
  bars: BarRect[];
}

export interface SignedBarChartOptions {
  style?: Partial<BarStyle>;
  background?: string;
  zeroLineColor?: string;
  dpr?: number;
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
  style?: Partial<BarStyle>
): BarSeriesLayout {
  const range = computeBarRange(values);
  const span = range.max - range.min > 0 && Number.isFinite(range.max - range.min) ? range.max - range.min : 1;
  const n = values.length;

  if (n === 0 || widthPx <= 0 || heightPx <= 0) {
    return {
      widthPx,
      heightPx,
      range,
      zeroY: Math.round((range.max / span) * Math.max(0, heightPx)),
      slotWidth: 0,
      barWidth: 0,
      bars: [],
    };
  }

  const rawGap = style?.gapRatio ?? DEFAULT_BAR_STYLE.gapRatio;
  const gap = Number.isFinite(rawGap) ? Math.min(0.999, Math.max(0, rawGap)) : 0;

  const slotWidth = widthPx / n;
  const rawBarWidth = slotWidth * (1 - gap);
  const zeroY = Math.min(heightPx, Math.max(0, Math.round((range.max / span) * heightPx)));

  const bars: BarRect[] = [];
  for (let i = 0; i < n; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;

    const rawX0 = i * slotWidth + slotWidth * gap * 0.5;
    const x0 = Math.round(rawX0);
    const x1 = Math.max(x0 + 1, Math.round(rawX0 + rawBarWidth));
    const width = x1 - x0;

    let y = zeroY;
    let height = 0;

    if (value > 0) {
      const rawTop = Math.round(((range.max - value) / span) * heightPx);
      let top = Math.min(zeroY, Math.max(0, rawTop));
      let bottom = zeroY;
      if (bottom - top < 1) {
        if (bottom >= 1) {
          top = bottom - 1;
        } else {
          top = 0;
          bottom = Math.min(1, heightPx);
        }
      }
      y = top;
      height = bottom - top;
    } else if (value < 0) {
      const rawBottom = Math.round(((range.max - value) / span) * heightPx);
      let top = zeroY;
      let bottom = Math.min(heightPx, Math.max(zeroY, rawBottom));
      if (bottom - top < 1) {
        if (top + 1 <= heightPx) {
          bottom = top + 1;
        } else {
          bottom = heightPx;
          top = Math.max(0, heightPx - 1);
        }
      }
      y = top;
      height = bottom - top;
    }

    bars.push({
      index: i,
      value,
      x: x0,
      y,
      width,
      height,
      isPositive: value >= 0,
    });
  }

  return {
    widthPx,
    heightPx,
    range,
    zeroY,
    slotWidth,
    barWidth: rawBarWidth,
    bars,
  };
}

function rgbaToCss(c: RgbaColor): string {
  const r = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
  const g = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
  const b = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
  const a = Math.min(1, Math.max(0, c[3]));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Minimal Canvas2D signed bar chart rendered with `fillRect`.
 * No pan, zoom, crosshair, axes, tooltips, or HUD.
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
    };
    this.background = options.background ?? '#131722';
    this.zeroLineColor = options.zeroLineColor ?? 'rgba(120, 123, 134, 0.55)';
    this.dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  }

  setData(data: BarSeriesData): void {
    validateBarSeries(data);
    this.values = Array.from(data.values);
    this.labels = data.labels ? data.labels.slice() : undefined;
    this.render();
  }

  setStyle(style: Partial<BarStyle>): void {
    this.style = {
      ...this.style,
      ...style,
    };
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
      gapRatio: this.style.gapRatio,
      showZeroLine: this.style.showZeroLine,
    };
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

    const layout = computeBarLayout(this.values, w, h, this.style);

    const posColor = rgbaToCss(this.style.positive);
    const negColor = rgbaToCss(this.style.negative);

    for (const bar of layout.bars) {
      if (bar.height <= 0) continue;
      ctx.fillStyle = bar.isPositive ? posColor : negColor;
      ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
    }

    if (this.style.showZeroLine && h > 0) {
      const zy = Math.min(h - 1, Math.max(0, layout.zeroY));
      ctx.fillStyle = this.zeroLineColor;
      ctx.fillRect(0, zy, w, 1);
    }
  }
}

export function createBarChart(
  canvas: HTMLCanvasElement,
  options?: SignedBarChartOptions
): SignedBarChart {
  return new SignedBarChart(canvas, options);
}
