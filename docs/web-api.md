# ChartMelogne TypeScript Web API Documentation

**ChartMelogne Web (`chartmln`)** is a zero-dependency, GPU-accelerated financial charting library written in TypeScript. It renders **450,000+ candlestick bars at a locked 60 FPS** using a multi-layer stacked architecture: WebGL2 for dynamic series rendering (candlesticks, volume histogram, line/mountain series, indicators, signal markers) and Canvas2D for static axes, grid lines, and interactive overlays.

---

## Architecture Overview

ChartMelogne Web organizes charting into three synchronized layers:

```
┌────────────────────────────────────────────────────────┐
│   Overlay Layer (Canvas2D)                             │
│   • Snapping crosshair, price/time badges, last price   │
│   • OHLCV info bar, indicator HUD list, marker tags    │
├────────────────────────────────────────────────────────┤
│   Series Layer (WebGL2)                                │
│   • Instanced triangles (12 vertices/candle)           │
│   • Volume histogram (instanced quads + alpha blend)   │
│   • Line & Area series, technical indicator lines      │
│   • Trade signal markers (up/down triangles)           │
├────────────────────────────────────────────────────────┤
│   Static Layer (Canvas2D)                              │
│   • Background, price & time grid lines, axis labels   │
└────────────────────────────────────────────────────────┘
```

---

## 1. Installation

```bash
# In your project (GitHub Packages, scope @wtrmlnv1):
npm install @wtrmlnv1/chartmln
```

Or reference locally in a monorepo / workspace:
```bash
npm install ../path/to/ChartMelogne/web
```

---

## 2. Quick Start Example

```typescript
import { createChart, darkTheme, computeEMA } from '@wtrmlnv1/chartmln';

// 1. Initialize the chart container
const container = document.getElementById('chart') as HTMLElement;
const chart = createChart(container, {
  theme: darkTheme,
  priceDecimals: 2,
  chartType: 'candlestick',
  showVolume: true,
  showIndicators: true,
  showMarkers: true,
  utcOffsetMinutes: 330, // UTC+5:30 (IST). Use 0 for UTC or -300 for EST
});

// 2. Add candle series
const series = chart.addCandles({ capacity: 500_000 });

// 3. Populate historical data
series.setData({
  time: new Float64Array([1700000000000, 1700000060000, ...]),
  open: new Float64Array([100.5, 101.2, ...]),
  high: new Float64Array([102.0, 103.5, ...]),
  low: new Float64Array([99.8, 100.9, ...]),
  close: new Float64Array([101.2, 102.8, ...]),
  volume: new Uint32Array([1500, 2400, ...]),
});

// 4. Register a host indicator
const ema20 = computeEMA(series.getStore().ohlc, 20);
chart.addIndicator({
  id: 'ema_20',
  name: 'EMA 20',
  color: [0.94, 0.72, 0.04, 1.0],
  lineWidth: 1.5,
  values: ema20,
});

// 5. Add buy / sell signal markers
chart.addMarker({
  candleIndex: 50,
  direction: 'up',
  text: 'BUY',
});
```

---

## 3. Core API Reference

### `createChart(container: HTMLElement, options?: ChartOptions): Chart`
Factory function to construct a `Chart` instance attached to a DOM container.

#### `ChartOptions`
| Property | Type | Default | Description |
|---|---|---|---|
| `theme` | `Theme` | `darkTheme` | Visual color palette and font settings |
| `chartType` | `'candlestick' \| 'line' \| 'area' \| 'none'` | `'candlestick'` | Main price plot visualization style |
| `showVolume` | `boolean` | `true` | Show or hide the volume histogram pane |
| `showIndicators` | `boolean` | `false` | Enable or disable host technical indicator rendering |
| `showMarkers` | `boolean` | `true` | Enable or disable trade signal markers |
| `showAxes` | `boolean` | `true` | Show or hide price and time axes (fills 100% of container if false) |
| `showCrosshair` | `boolean` | `true` | Show or hide cursor crosshair and axis badges |
| `allowZoom` | `boolean` | `true` | Enable or disable mouse wheel / pinch zooming |
| `allowPan` | `boolean` | `true` | Enable or disable mouse drag / touch panning |
| `utcOffsetMinutes` | `number` | `330` | Timezone offset in minutes for calendar days |
| `priceDecimals` | `number` | `2` | Fallback price decimal precision |
| `dpr` | `number` | `window.devicePixelRatio` | Device pixel ratio override |

---

### `Chart` Methods

#### Viewport & Data Navigation
- **`setVisibleRange(fromIndex: number, toIndex: number): void`**: Jump viewport to an index span.
- **`fitContent(): void`**: Reset zoom and fit all historical candles with padding.
- **`getViewport(): Viewport`**: Access the underlying viewport transform model.
- **`panYByPixels(deltaScreenPy: number): void`**: Pan the price axis vertically.
- **`zoomYAt(cursorScreenPy: number, zoomFactor: number): void`**: Zoom the price axis vertically anchored at cursor.
- **`setViewportMode(mode: 'auto' | 'manual'): void`**: Toggle auto-scaling vs fixed Y-axis scale.

#### Chart Type & Feature Toggles
- **`setChartType(type: ChartType): void`**: Switch between `'candlestick'`, `'line'`, `'area'`, or `'none'`.
- **`setShowVolume(show: boolean): void`**: Toggle volume histogram.
- **`setShowIndicators(show: boolean): void`**: Toggle technical indicator lines.
- **`setShowMarkers(show: boolean): void`**: Toggle signal markers.
- **`setShowAxes(show: boolean): void`**: Toggle price and time axes.
- **`setShowCrosshair(show: boolean): void`**: Toggle crosshair lines and axis badges.
- **`setAllowZoom(allow: boolean): void`**: Enable or disable zooming.
- **`setAllowPan(allow: boolean): void`**: Enable or disable panning.
- **`setTheme(theme: Theme): void`**: Switch theme dynamically.

#### Technical Indicators & Trade Markers
- **`addIndicator(indicator: HostIndicator): void`**: Register or update an indicator line.
- **`removeIndicator(id: string): boolean`**: Remove an indicator by its ID.
- **`clearIndicators(): void`**: Remove all registered indicators.
- **`addMarker(marker: ChartMarker): void`**: Place a trade signal marker.
- **`setMarkers(markers: ChartMarker[]): void`**: Replace all active markers.
- **`clearMarkers(): void`**: Remove all markers.

#### Event Handling
- **`on('visibleRangeChange', (state) => void)`**: Triggered when the visible index range changes.
- **`on('crosshair', ({ index, screenX, screenY }) => void)`**: Triggered on cursor move.
- **`destroy(): void`**: Unbind listeners, clean up WebGL buffers, and remove DOM canvas elements.

---

## 4. Technical Indicators (`HostIndicator`)

ChartMelogne follows the principle that host applications (or backtesting engines) calculate indicators, while ChartMelogne renders them with hardware acceleration:

```typescript
export interface HostIndicator {
  id: string;                                   // Unique series ID
  name: string;                                 // Human-readable label for HUD
  color: [number, number, number, number];      // RGBA in 0.0..1.0
  lineWidth?: number;                           // Width in logical pixels (default: 1.5)
  values: Array<number | null | undefined> | Float64Array; // Warmup entries should be null/NaN
  visible?: boolean;                            // Visibility toggle
}
```

Built-in mathematical helpers are exported for convenience:
- `computeSMA(values: ArrayLike<number>, period: number): Array<number | null>`
- `computeEMA(values: ArrayLike<number>, period: number): Array<number | null>`

---

## 5. Signal Markers (`ChartMarker`)

Trade markers provide visual cues for entries, exits, and signals:

```typescript
export interface ChartMarker {
  candleIndex?: number;                         // Pre-mapped candle index
  time?: number;                                // Epoch timestamp (auto-mapped to closest candle)
  price?: number;                               // Optional execution price
  direction: 'up' | 'down';                     // 'up' = Buy (green), 'down' = Sell (red)
  color?: [number, number, number, number];      // Optional RGBA override
  size?: number;                                // Visual size in pixels (default: 10.0)
  text?: string;                                // Text badge label (e.g. "BUY", "SELL")
}
```

- **Placement**: Upward triangles are positioned slightly below the candle's LOW wick; downward triangles are positioned slightly above the HIGH wick.
- **Stacking**: Multiple markers at the same candle automatically stack vertically with spacing.
- **Time Mapping**: If `time` is specified instead of `candleIndex`, `CandleStore.findBarIndexByTime()` maps it via binary search in $O(\log n)$.

---

## Data Loaders & Node CLI (`chartmln`)

`chartmln` includes zero-dependency parsers in `web/src/data/loaders.ts` (re-exported from the package root) for browser and Node hosts:

- `parseCandlesCsv(input, onWarn?, fileName?)`: Parses CSV (or `CMLN` raw binary `Uint8Array`) directly into `CandleData` typed arrays, normalizing epoch seconds/ms or ISO-8601 timestamps to epoch ms, sorting unsorted bars, and deduplicating timestamps (keeping the last).
- `parseRawBinaryCandles(bytes, onWarn?, fileName?)`: Parses the 24-byte `CMLN` header + columnar `i64` time, `f32` OHLC, and optional `u32` volume buffers.
- `parseMarkersCsv(input, store, onWarn?, fileName?)`: Parses `time|bar` + `kind` (`up|down|buy|sell`) or `entry`/`exit` pair columns, resolving timestamps via `store.findBarIndexByTime()`.
- `parseSeriesSpec(raw)` / `parseSeriesCsv(input, spec, store, onWarn?)`: Parses `:overlay|pane`, `,color=grey|green|red|yellow|blue` (AlgoMLN palette), `,kind=line|histogram|step`, `,column=<name>`, aligning by `time` or row index.
- `parseManifestToml(raw)`: Parses `[candles]`, `[[markers]]`, `[[series]]`, `title`, and `symbol` from a TOML manifest.
- `parseNdjsonLine(line)` / `applyStreamEvent(store, ev, onWarn?)` / `appendSeriesValue(store, id, value)`: Parses and applies live NDJSON candle, marker, and series events.

The Node CLI (`chartmln`, `web/src/cli.ts`) mirrors the Rust `chartmelogne` CLI flags and exit codes (`0` ok, `2` bad args, `3` bad input data, `4` GPU/backend unavailable).

---

## Signed Bar Charts & Shared Padding

For standalone signed values (such as daily PnL or returns) without timestamps or OHLC, `@wtrmlnv1/chartmln` exports `SignedBarChart` / `createBarChart`, `BarOverflow` (`{ mode: 'minmax' }` or `{ mode: 'aggregate', func: 'sum' | 'mean' | 'last', minSlotPx?: number }`), `bucketBarValues`, `computeBucketRange`, `computeBarLayout`, `computeBarLayoutFromBuckets`, `hitTestBucket`, `hitTestBar`, and `Padding` helpers (`paddingAll`, `paddingSymmetric`, `insetRect`).

See [signed-bars.md](signed-bars.md) for the full API, overflow rules, caching behavior, and examples.
