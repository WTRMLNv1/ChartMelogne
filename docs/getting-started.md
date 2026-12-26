# Getting Started with ChartMelogne v1.4.0

This guide explains how to integrate ChartMelogne into your application, whether you are building a web application with **TypeScript/JavaScript** or a native desktop application with **Rust**.

---

## 1. TypeScript Web Getting Started

### Installation

```bash
npm install @wtrmlnv1/chartmln
```

### Minimal Setup

In your HTML:
```html
<div id="chart-container" style="width: 100vw; height: 100vh;"></div>
```

In your TypeScript/JavaScript application:
```typescript
import { createChart, darkTheme, computeEMA } from '@wtrmlnv1/chartmln';

// 1. Create the chart
const container = document.getElementById('chart-container') as HTMLElement;
const chart = createChart(container, {
  theme: darkTheme,
  priceDecimals: 2,
  chartType: 'candlestick', // 'candlestick' | 'line' | 'area'
  showVolume: true,
  showIndicators: true,
  showMarkers: true,
  showAxes: true,
  utcOffsetMinutes: 330, // UTC+5:30 (IST). Use 0 for UTC or -300 for EST
});

// 2. Add a candle series
const candles = chart.addCandles({ capacity: 500_000 });

// 3. Load historical bars
candles.setData({
  time: new Float64Array([1700000000000, 1700000060000, 1700000120000]),
  open: new Float64Array([100.5, 101.2, 102.8]),
  high: new Float64Array([102.0, 103.5, 104.0]),
  low: new Float64Array([99.8, 100.9, 102.0]),
  close: new Float64Array([101.2, 102.8, 103.5]),
  volume: new Uint32Array([1500, 2400, 1800]),
});

// 4. Stream real-time live ticks (< 1 µs CPU time per tick)
candles.updateLast({
  time: 1700000120000,
  open: 102.8,
  high: 104.5,
  low: 102.0,
  close: 104.2,
  volume: 1950,
});

// 5. Append a new bar on candle close
candles.append({
  time: 1700000180000,
  open: 104.2,
  high: 105.0,
  low: 103.8,
  close: 104.9,
  volume: 220,
});

// 6. Register a host indicator (e.g. EMA 20)
const closePrices = candles.getStore().ohlc;
const ema20Values = computeEMA(closePrices, 20);
chart.addIndicator({
  id: 'ema_20',
  name: 'EMA 20',
  color: [0.94, 0.72, 0.04, 1.0],
  lineWidth: 1.5,
  values: ema20Values,
});

// 7. Add trade signal markers (up/buy or down/sell)
chart.addMarker({
  candleIndex: 1,
  direction: 'up',
  text: 'BUY',
});
```

---

## 2. Rust Desktop Getting Started

### Adding Dependencies to `Cargo.toml`

Depending on your architecture, add the specific crates:

#### Option A: Pure Math, Store & Viewport (No GPU / No UI)
For backtesting engines, strategy runners, or CLI tools:
```toml
[dependencies]
chartmelogne-core = { path = "path/to/chartmelogne-rs/crates/core" }
```

#### Option B: GPU Rendering (`wgpu 30`)
For native engines, custom windowing (Winit, Egui, Iced), or offscreen exports:
```toml
[dependencies]
chartmelogne-core = { path = "path/to/chartmelogne-rs/crates/core" }
chartmelogne-render = { path = "path/to/chartmelogne-rs/crates/render" }
wgpu = "30"
pollster = "0.4"
```

#### Option C: Turnkey Desktop GUI with Slint
For a complete, interactive desktop charting application:
```toml
[dependencies]
chartmelogne-core = "1.4.0"
chartmelogne-render = "1.4.0"
chartmelogne-slint = "1.4.0"
slint = { version = "~1.18", features = ["backend-winit", "renderer-femtovg-wgpu", "unstable-wgpu-30"] }
```

When embedding `chart_widget.slint` or `bar_widget.slint` from crates.io, `chartmelogne-slint` exports its `ui/` directory via `DEP_CHARTMELOGNE_SLINT_UI_DIR` for `slint_build::CompilerConfiguration::with_include_paths`. See [slint-integration.md](slint-integration.md#1-in-your-buildrs) and [signed-bars.md](signed-bars.md).

### Recommended Compiler Optimization Profile
In your workspace root `Cargo.toml`, enable Link-Time Optimization (LTO):
```toml
[profile.release]
opt-level = 3
lto = "fat"
codegen-units = 1
panic = "abort"
strip = true
```

### Complete Slint Desktop Application

```rust
use chartmelogne_core::{
    synthetic::{compute_ema, generate_synthetic_candles, SyntheticDataOptions},
    types::{ChartMarker, ChartType, HostIndicator},
};
use chartmelogne_slint::{run_chart_app, ChartAppConfig};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 1. Generate or load market data
    let candle_data = generate_synthetic_candles(SyntheticDataOptions {
        count: 450_000,
        start_price: 1000.0,
        seed: 42,
        ..Default::default()
    });

    // 2. Pre-calculate indicators
    let ema20 = compute_ema(&candle_data.close, 20);
    let indicators = vec![HostIndicator::new("EMA 20", [0.94, 0.72, 0.04, 1.0], ema20)];

    // 3. Configure trade markers
    let markers = vec![
        ChartMarker::up(50).with_text("BUY"),
        ChartMarker::down(120).with_text("SELL"),
    ];

    // 4. Configure app settings
    let config = ChartAppConfig {
        candle_data,
        chart_type: ChartType::Candlestick,
        show_volume: true,
        show_indicators: true,
        indicators,
        show_markers: true,
        markers,
        allow_zoom: true,
        allow_pan: true,
        show_crosshair: true,
        show_axes: true,
        ..Default::default()
    };

    // 5. Run the Slint application window
    run_chart_app(config)?;
    Ok(())
}
```

### Running the Pre-built Rust Desktop CLI
```bash
# Build the native release binary
cargo build --release --manifest-path chartmelogne-rs/Cargo.toml

# Open CSV or CMLN raw binary candles with markers and indicator series
./chartmelogne-rs/target/release/chartmelogne SBIN.csv \
  --markers trades.csv \
  --series ema20.csv:overlay,color=blue,column=ema \
  --title "SBIN 1m"

# Load from a TOML manifest (relative paths resolved from manifest folder)
./chartmelogne-rs/target/release/chartmelogne chart.toml

# Stream live NDJSON from stdin
./chartmelogne-rs/target/release/chartmelogne -

# Render a headless PNG screenshot and exit
./chartmelogne-rs/target/release/chartmelogne SBIN.csv --screenshot out.png --backend dx12

# Run multi-pane trading dashboard
./chartmelogne-rs/target/release/chartmelogne chart.toml --dashboard
```

### TypeScript Data Loaders & Node CLI (`chartmln`)
```typescript
import { parseCandlesCsv, parseMarkersCsv, parseSeriesCsv, parseSeriesSpec } from '@wtrmlnv1/chartmln';

const candleData = parseCandlesCsv(csvBytes);
candles.setData(candleData);

const markers = parseMarkersCsv(tradesCsv, candles.getStore());
chart.setMarkers(markers);

const spec = parseSeriesSpec('ema20.csv:overlay,color=blue,column=ema');
chart.addIndicator(parseSeriesCsv(emaCsv, spec, candles.getStore()));
```
