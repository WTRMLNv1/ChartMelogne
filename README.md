<img src=".github/assets/chartmelogne-logo.svg" alt="ChartMelogne">

[![Version 1.5.0](.github/assets/version.svg)](https://github.com/WTRMLNv1/ChartMelogne/releases/latest)
![TypeScript](.github/assets/ts.svg)
![Rust](.github/assets/rs.svg)

**Fast, GPU-accelerated financial charts for the web and native desktop.**
450,000 candles at 60 fps on integrated graphics, using about 20 MB.

[![Get it on crates.io](.github/assets/btn-crates.svg)](https://crates.io/crates/chartmelogne-slint)
[![Get the npm package](.github/assets/btn-npm.svg)](https://www.npmjs.com/package/@wtrmlnv1/chartmln)
[![Download for Windows](.github/assets/btn-windows.svg)](https://github.com/WTRMLNv1/ChartMelogne/releases/latest)

| | Web | Native |
| :--- | :--- | :--- |
| **Package** | `@wtrmlnv1/chartmln` | `chartmelogne-core`, `-render`, `-slint` |
| **Built with** | TypeScript, WebGL2, Canvas2D | Rust, `wgpu 30`, Slint 1.18 |
| **Dependencies** | None at runtime | Cargo crates |

## What's New in 1.5.0

Version 1.5.0 makes multi-chart applications more efficient and reliable:

- **Web shares one WebGL2 context** across live charts, avoiding browser context
  limits and supporting context-loss recovery. `renderer: 'canvas2d'` is also
  available for line charts; the default `auto` mode uses shared WebGL2.
- **Rust renderers can share GPU resources** through `SharedChartResources` and
  `SharedBarResources`, reducing duplicate pipelines and buffers while keeping
  the existing renderer constructors available.
- **Large chart grids render more efficiently.** In the 200-chart benchmark,
  Rust's scroll-render p99 improved from `268.05 ms` to `6.81 ms`; the web
  benchmark creates one live WebGL2 context instead of losing 84 of 100.

Signed bar charts, added in 1.3 and enhanced in 1.4, also support MinMax and
aggregate overflow handling when there are more bars than pixels.

## Features

- **Charts:** candlestick, line and area charts with volume; chart type and display
  options can be changed at runtime
- **Rendering:** layered axes and overlays with shared WebGL2 on the web, plus
  `wgpu 30` rendering for native Rust applications
- **Signed bars:** PnL and return charts with configurable padding, hover
  tooltips, zero/missing distinction, and MinMax or Sum/Mean/Last overflow buckets
- **Indicators:** host-calculated SMA, EMA or custom series
- **Markers:** stacked buy/sell signals mapped by index or timestamp; Rust also
  supports marker tooltips and hover/click events
- **Navigation:** pan, zoom, auto/manual Y scale, snapping crosshair, visible-range
  controls and OHLCV readout
- **Time axis:** configurable UTC offset and Indian, US and 24/7 sessions
- **Data and CLI:** CSV, CMLN binary, TOML manifests and live NDJSON input; Rust
  can also save headless PNG screenshots
- **Embedding:** Slint chart and signed-bar widgets, including multi-panel layouts

## Quick start

### Web

Install from **[npmjs.com](https://www.npmjs.com/package/@wtrmlnv1/chartmln)** (no token required):

```bash
npm install @wtrmlnv1/chartmln
```

Also available on **[GitHub Packages](https://github.com/WTRMLNv1/ChartMelogne/pkgs/npm/chartmln)**, which requires a [classic token](https://github.com/settings/tokens) with `read:packages` in your `.npmrc`:

```ini
@wtrmlnv1:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Set `GITHUB_TOKEN` in your environment (don't commit the token itself), then run `npm install @wtrmlnv1/chartmln`.

```typescript
import { createChart, darkTheme, generateSyntheticCandles } from '@wtrmlnv1/chartmln';

// The container needs a height, e.g. <div id="chart" style="height: 500px"></div>
const chart = createChart(document.getElementById('chart')!, { theme: darkTheme });

const candles = chart.addCandles({ capacity: 500_000 });
candles.setData(generateSyntheticCandles({ count: 10_000 })); // swap in your data
```

Signed bars draw on a `<canvas>`:

```typescript
import { createBarChart } from '@wtrmlnv1/chartmln';

const bars = createBarChart(document.getElementById('pnl') as HTMLCanvasElement);
bars.resize(460, 220);
bars.setData({ values: [1240, -480, 0, 2100], labels: ['Mon', 'Tue', 'Wed', 'Thu'] });
```

### Rust

```bash
cargo add chartmelogne-core chartmelogne-slint
```

```rust
use chartmelogne_core::synthetic::{generate_synthetic_candles, SyntheticDataOptions};
use chartmelogne_slint::{run_chart_app, ChartAppConfig};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let candle_data = generate_synthetic_candles(SyntheticDataOptions {
        count: 10_000,
        ..Default::default()
    });

    run_chart_app(ChartAppConfig { candle_data, ..Default::default() })?;
    Ok(())
}
```

### Command line

No code needed. Download the Windows zip from [Releases](https://github.com/WTRMLNv1/ChartMelogne/releases/latest), or run `cargo install chartmelogne-slint`.

```bash
chartmelogne SBIN.csv
chartmelogne SBIN.csv --markers trades.csv --series ema20.csv:overlay,color=blue,column=ema
chartmelogne SBIN.csv --screenshot out.png
chartmelogne chart.toml
```

## Performance

450,000 one-minute bars on an Intel i5-1145G7 (Iris Xe):

| Metric | Web | Rust | Target |
| :--- | ---: | ---: | ---: |
| Load to first paint | 42.10 ms | 26.72 ms | < 150 ms |
| Live tick to painted | 3.10 ms | 0.74 ms | < 4 ms |
| Append a bar | 0.62 ms | 0.65 ms | < 1 ms |
| Auto-Y query | 1.3 µs | 1.0 µs | < 500 µs |
| Memory | 19.36 MB | 20.49 MB | < 60 MB |
| Full zoom-out pan/zoom | 60 fps | 58–60 fps | 60 fps |

For the 1.5.0 multi-chart grid results and methodology, see
[Small Charts Grid Benchmark](docs/benchmarks-small-charts.md).

## Docs

[Getting started](docs/getting-started.md) · [Web API](docs/web-api.md) · [Core API](docs/core-api.md) · [Renderer](docs/render-api.md) · [Slint](docs/slint-integration.md) · [Signed bars](docs/signed-bars.md) · [Changelog](CHANGELOG.md)

## License

[WTRMLN Non-Commercial Software License v1.0](LICENSE). Free for non-commercial use, research and modification. Commercial use needs written permission.