export { Chart, createChart } from './chart.js';
export {
  DEFAULT_BAR_STYLE,
  DEFAULT_MIN_SLOT_PX,
  SignedBarChart,
  ZERO_STUB_HEIGHT_PX,
  bucketBarValues,
  computeBarLayout,
  computeBarLayoutFromBuckets,
  computeBarRange,
  computeBucketRange,
  createBarChart,
  hitTestBar,
  hitTestBucket,
  validateBarSeries,
  type AggregateFn,
  type BarBucket,
  type BarBucketValue,
  type BarBuckets,
  type BarHoverInfo,
  type BarOverflow,
  type BarRange,
  type BarRect,
  type BarSeriesData,
  type BarSeriesLayout,
  type BarStyle,
  type SignedBarChartOptions,
} from './bar-series.js';
export {
  MINIMAL_DEFAULT_PADDING,
  ZERO_PADDING,
  insetRect,
  isPlotRectEmpty,
  paddingAll,
  paddingAtLeast,
  paddingSymmetric,
  paddingToPhysical,
  plotRectContains,
  sanitizePadding,
  type Padding,
  type PlotRect,
} from './padding.js';
export { CandleSeries } from './series/candle-series.js';
export { CandleStore, validateCandleData } from './data/candle-store.js';
export {
  algoPaletteColor,
  appendSeriesValue,
  applyStreamEvent,
  parseCandlesCsv,
  parseManifestToml,
  parseMarkerKind,
  parseMarkersCsv,
  parseNdjsonLine,
  parseRawBinaryCandles,
  parseSeriesCsv,
  parseSeriesSpec,
  parseTimestampMs,
  RAW_HEADER_SIZE,
  RAW_MAGIC,
  type Manifest,
  type SeriesKind,
  type SeriesPane,
  type SeriesSpec,
  type StreamBatchResult,
  type StreamEvent,
} from './data/loaders.js';
export { generateSyntheticCandles, createRng, computeSMA, computeEMA } from './data/synthetic.js';
export { naiveDecimate, type DecimatedCandle } from './data/naive-decimator.js';
export { Canvas2dReferenceRenderer, type Canvas2dRenderParams } from './render/canvas2d-reference-renderer.js';
export { StaticAxisRenderer, type ChartLayout, type StaticRenderParams } from './render/static-axis-renderer.js';
export { OverlayRenderer, type CrosshairState, type OverlayRenderParams } from './render/overlay-renderer.js';
export { generatePriceTicks, getNicePriceStep, type PriceTick, type PriceTickOptions } from './axis/price-axis.js';
export { TimeAxis, type TimeTick, type TimeAxisOptions, type SessionCalendarHook } from './axis/time-axis.js';
export { Viewport } from './viewport/viewport.js';
export { darkTheme, lightTheme } from './themes.js';
export * from './types.js';
