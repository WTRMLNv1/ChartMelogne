# ChartMelogne v1.2

[![Version: v1.2.0](https://img.shields.io/badge/Version-1.2.0-blue.svg)]()
[![License: WTRMLN Non-Commercial v1.0](https://img.shields.io/badge/License-WTRMLN_Non--Commercial_v1.0-blue.svg)](LICENSE)
[![WebGL2](https://img.shields.io/badge/WebGL2-Enabled-success.svg)](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext)
[![wgpu 30](https://img.shields.io/badge/wgpu-30-orange.svg)](https://github.com/gfx-rs/wgpu)
[![Zero Web Dependencies](https://img.shields.io/badge/Web_Dependencies-0-brightgreen.svg)]()

A high-performance, GPU-accelerated financial charting library available in two synchronized implementations:
- **TypeScript Web (`chartmln`)**: Standalone, zero-dependency browser library powered by WebGL2 and Canvas2D.
- **Rust Native (`chartmelogne-rs`)**: Native desktop engine powered by `wgpu 30` and declarative UI via `Slint 1.18`.

Renders **450,000+ candlestick bars at a locked 60 FPS** on standard integrated GPUs with an ultra-compact memory footprint under 21 MB.

---

## ✨ Features (Both Versions)

- **Multiple Chart Types**: Candlestick (12 vertices/bar), Line, and Area (gradient fill) with instant runtime switching.
- **Volume Histogram**: GPU-instanced volume bars with customizable height ratio, up/down coloring, and alpha blending.
- **Host Technical Indicators**: Hardware-accelerated indicator lines (SMA, EMA, custom series) with NaN warmup tolerance and live HUD readouts.
- **Visual Signal Markers**: Upward buy markers anchored below candle lows, downward sell markers above highs, multi-marker vertical stacking, auto timestamp mapping, plus (Rust) opaque marker IDs, structured host tooltips, zero-allocation spatial hit-testing, and hover/click callbacks.
- **Interactive Navigation**: 2D panning, cursor-anchored horizontal zoom, Y-axis vertical zoom, and Auto/Manual Y-scale toggles.
- **Rich Overlay**: Magnetic snapping crosshair, real-time axis badges, dashed last-price line, and header OHLCV bar.
- **Calendar Time Axis**: Zero per-frame date allocation engine (`civilFromDays`) supporting Indian (375-bar), US (360-bar), and 24/7 crypto sessions.
- **Standalone CLI & Data Loaders**: Both `chartmelogne` (Rust) and `chartmln` (TS/Node) accept host-supplied CSV / `CMLN` raw binary candles, `--markers`, `--series` (with AlgoMLN accent palette), TOML manifests, and live NDJSON `stdin` streams, plus headless `--screenshot <out.png>` in Rust.

---

## ⚡ Benchmarks (450,000 1-Minute Bars)

Measured on an **11th Gen Intel Core i5-1145G7** with integrated Intel Iris Xe Graphics:

### TypeScript Web Version (`chartmln` - WebGL2)

| Metric | Target Gate | Measured | Status |
| :--- | :--- | :--- | :--- |
| **`setData` to First Paint** | < 150 ms | **42.10 ms** (includes GPU sync) | **PASSED** |
| **Live Tick to Painted** | < 4.0 ms | **3.10 ms** (0.69 µs CPU time) | **PASSED** |
| **Append Bar Latency** | < 1.0 ms | **0.62 ms** (0.25 µs CPU time) | **PASSED** |
| **Total Memory Footprint** | < 60 MB | **19.36 MB** (Store: 12.49 MB, GPU VBO: 6.87 MB) | **PASSED** |
| **Full Zoom-Out Pan / Zoom** | 60 FPS | **60 FPS** (solid vsync, 0 dropped frames) | **PASSED** |
| **Auto-Y Viewport Query** | < 0.5 ms | **1.3 µs** ($O(\text{blocks})$ summary index) | **PASSED** |

### Rust Native Version (`chartmelogne-rs` - `wgpu 30` + Slint)

| Metric | Target Gate | Measured | Status |
| :--- | :--- | :--- | :--- |
| **`set_data` to First Paint** | < 150 ms | **26.72 ms** (18.46 ms CPU packing) | **PASSED** |
| **Live Tick to Painted** | < 4.0 ms | **0.74 ms** (p95: 0.74 ms, p50: 0.34 ms) | **PASSED** |
| **Append Bar Latency** | < 1.0 ms | **0.65 ms** (p95: 0.65 ms, p50: 0.36 ms) | **PASSED** |
| **Total Memory Footprint** | < 60 MB | **20.49 MB** (Store: 12.49 MB, GPU VBO: 8.00 MB) | **PASSED** |
| **Full Zoom-Out Pan / Zoom** | 60 FPS | **58–60 FPS** (avg frame: 0.91–1.06 ms) | **PASSED** |
| **Auto-Y Viewport Query** | < 0.5 ms | **1.0 µs** ($O(\text{blocks})$ summary index) | **PASSED** |

---

## 📦 Quick Start

### TypeScript Web

```typescript
import { createChart, darkTheme } from 'chartmln';

const chart = createChart(document.getElementById('chart')!, {
  theme: darkTheme,
  chartType: 'candlestick',
  showVolume: true,
});

const candles = chart.addCandles({ capacity: 500_000 });
candles.setData({ time, open, high, low, close, volume });

// Real-time tick update (< 1 µs CPU time)
candles.updateLast({ time, open, high, low, close, volume });
```

### Rust Native

```rust
use chartmelogne_core::types::ChartType;
use chartmelogne_slint::{run_chart_app, ChartAppConfig};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = ChartAppConfig {
        candle_data,
        chart_type: ChartType::Candlestick,
        show_volume: true,
        ..Default::default()
    };
    run_chart_app(config)?;
    Ok(())
}
```

### Standalone CLI (`chartmelogne` / `chartmln`)

```bash
# CSV candles + markers + indicator series
chartmelogne SBIN.csv --markers trades.csv --series ema20.csv:overlay,color=blue,column=ema

# TOML manifest
chartmelogne chart.toml

# Live NDJSON from stdin
chartmelogne -

# Headless PNG screenshot (Rust)
chartmelogne SBIN.csv --markers trades.csv --screenshot out.png --backend dx12
```

---

## 📚 Documentation

Detailed guides and API references are available in the [`docs/`](docs/) directory:

- [**Documentation Home**](docs/index.md)
- [**Getting Started (Web & Rust)**](docs/getting-started.md)
- [**TypeScript Web API Reference**](docs/web-api.md)
- [**Rust Core API Reference**](docs/core-api.md)
- [**Rust Renderer Reference**](docs/render-api.md)
- [**Slint UI Integration Guide**](docs/slint-integration.md)

---

## 📄 License

Licensed under the **WTRMLN Non-Commercial Software License v1.0**. Free for non-commercial use, research, and modification. Commercial use requires prior written permission. See [LICENSE](LICENSE) for details.
