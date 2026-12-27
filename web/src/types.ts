/**
 * Core type definitions for ChartMelogne.
 */

export interface CandleData {
  time: Float64Array;
  open: Float64Array | Float32Array;
  high: Float64Array | Float32Array;
  low: Float64Array | Float32Array;
  close: Float64Array | Float32Array;
  volume: Uint32Array | Float64Array;
  flags?: Uint8Array;
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  flags?: number;
}

export type ViewportMode = 'auto' | 'manual';

export interface ViewportState {
  fromIndex: number;
  barsVisible: number;
  yMin: number;
  yMax: number;
  yMode?: ViewportMode;
}

export interface Theme {
  background: string;
  grid: string;
  axisText: string;
  crosshair: string;
  upColor: [number, number, number, number];    // RGBA in 0..1
  downColor: [number, number, number, number];  // RGBA in 0..1
  upColorHex?: string;
  downColorHex?: string;
  fontFamily: string;
  fontSize: number;
}

export type ChartType = 'candlestick' | 'line' | 'area' | 'none';

export type ChartRendererMode = 'auto' | 'webgl2' | 'canvas2d';

export interface ChartOptions {
  theme?: Theme;
  utcOffsetMinutes?: number;
  priceDecimals?: number;
  dpr?: number;
  allowZoom?: boolean;
  allowPan?: boolean;
  showCrosshair?: boolean;
  showAxes?: boolean;
  chartType?: ChartType;
  showVolume?: boolean;
  showIndicators?: boolean;
  showMarkers?: boolean;
  /** Rendering backend selection. `'auto'` uses shared WebGL2 (best scroll p99 in benchmarks; pass `'canvas2d'` to opt into plain Canvas2D for small line charts with zero WebGL contexts). */
  renderer?: ChartRendererMode;
}

export interface CandleSeriesOptions {
  capacity?: number;
  pane?: number;
  utcOffsetMinutes?: number;
}

export interface ValidationError {
  index: number;
  reason: string;
}

/**
 * Host-calculated technical indicator series.
 */
export interface HostIndicator {
  id: string;
  name: string;
  color: [number, number, number, number];
  lineWidth?: number;
  values: Array<number | null | undefined> | Float64Array;
  visible?: boolean;
}

export type MarkerDirection = 'up' | 'down';

export const DEFAULT_MARKER_UP_COLOR: [number, number, number, number] = [0.149, 0.651, 0.604, 1.0]; // Emerald Green (#26a69a)
export const DEFAULT_MARKER_DOWN_COLOR: [number, number, number, number] = [0.937, 0.325, 0.314, 1.0]; // Coral Red (#ef5350)

/**
 * A visual signal or trade marker placed at a specific candle index or timestamp.
 * Upwards triangles anchor below the LOW of the candle.
 * Downwards triangles anchor above the HIGH of the candle.
 * Multiple triangles on the same candle are stacked with spacing.
 */
export interface ChartMarker {
  candleIndex?: number;
  time?: number;
  price?: number;
  direction: MarkerDirection;
  color?: [number, number, number, number];
  size?: number; // visual size in logical pixels (default: 10.0)
  text?: string;
}

/**
 * GPU instance layout for instanced marker triangles
 */
export interface MarkerGpuInstance {
  x: number;           // Candle index (float)
  yRel: number;        // Candle low (for Up) or candle high (for Down) relative to basePrice
  dir: number;         // 0.0 = Up, 1.0 = Down
  size: number;        // Marker visual size in logical pixels
  stackIndex: number;  // Stacking level (0.0, 1.0, 2.0...) on this candle
  color: [number, number, number, number]; // RGBA
}
