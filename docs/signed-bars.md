# Signed Bar Series

A minimal, standalone bar chart series for signed values such as daily PnL or per-stock returns. It lives outside `CandleStore` because bars do not need timestamps or OHLC data, and uses the same minimal display mode as bare line charts: **no pan, zoom, crosshair, axes, tooltips, or HUD**.

- **Above zero:** positive color (default emerald `#089981`)
- **Below zero:** negative color (default coral red `#ef5350`)
- **Zero baseline:** optional 1px horizontal line snapped to a whole device pixel
- **Optional labels:** validated to match `values.length`, stored in the series (undrawn in v1)
- **`NaN` / non-finite values:** skipped (nothing drawn)

---

## Layout Math

Both Rust (`chartmelogne-core`) and TypeScript (`chartmln`) share the exact same layout rules:

1. **Zero-anchored range:** `min = min(0, lowest_finite)`, `max = max(0, highest_finite)`. If both are zero (empty, all-zero, or all-`NaN`), the range falls back to `[0, 1]` to avoid dividing by zero.
2. **Slot geometry:** `slot_width = width_px / n`, `bar_width = slot_width * (1 - gap_ratio)`. `gap_ratio` is clamped to `[0, 0.999]`.
3. **Pixel snapping:** Bar horizontal edges, vertical edges, and the zero line are rounded to whole device pixels so edges stay sharp at any DPR.
4. **Minimum visibility:** Any non-zero finite value receives at least `1px` of height so small days do not disappear next to large outliers.

---

## Rust API

### Data Types (`chartmelogne-core`)

```rust
pub struct BarSeries {
    pub values: Vec<f64>,
    pub labels: Option<Vec<String>>, // same length as values
}

pub struct BarStyle {
    pub positive: [f32; 4],
    pub negative: [f32; 4],
    pub gap_ratio: f32,      // share of each slot left empty, e.g. 0.2
    pub show_zero_line: bool,
}
```

- `BarSeries::new(values, labels)` and `series.set_data(values, labels)` return `Err(BarSeriesError::LabelLengthMismatch { values, labels })` if lengths do not match.
- `series.compute_layout(width_px, height_px, &style)` computes pixel-snapped `BarRect` coordinates headless.
- `series.gpu_instances()` packs `[slot_index, value]` pairs (`BarGpuInstance`) for instanced rendering.

### GPU Renderer (`chartmelogne-render`)

`BarRenderer` renders one instanced quad per bar via `bar.wgsl`. Resizing only updates the render target texture and uniforms — pixel snapping and rectangle bounds are computed in the vertex shader.

```rust
let mut renderer = BarRenderer::new(device, queue, wgpu::TextureFormat::Rgba8Unorm);
renderer.set_data(&series);
renderer.set_style(style);
renderer.resize(phys_w, phys_h);
renderer.render(&mut encoder);
```

### Slint Widget (`chartmelogne-slint`)

- `BarChartWidget` (`crates/slint/ui/bar_widget.slint`) is a bare `Rectangle` containing only the rendered texture `Image`.
- `BarChartWindow` embeds `BarChartWidget` as a centered `460x220` rectangle inside a `640x360` window.
- `attach_bar_chart(&ui, series, style)` returns a `BarChartController` with `set_data(series)` and `set_style(style)` for updates.

Run the minimal example:

```sh
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars
```

```rust
use chartmelogne_slint::{run_bar_chart_app, BarSeries, BarStyle};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let series = BarSeries::new(
        vec![1240.0, -480.0, 860.0, 120.0, -1530.0, 2100.0],
        Some(vec!["Mon", "Tue", "Wed", "Thu", "Fri", "Mon2"].into_iter().map(String::from).collect()),
    )?;
    run_bar_chart_app(series, BarStyle::default())?;
    Ok(())
}
```

---

## TypeScript / Web API (`chartmln`)

`SignedBarChart` renders directly on Canvas2D using `fillRect` with zero dependencies.

```ts
import { createBarChart } from '@wtrmlnv1/chartmln';

const canvas = document.getElementById('pnl-bars') as HTMLCanvasElement;
const chart = createBarChart(canvas);

chart.resize(460, 220);
chart.setData({
  values: [1240, -480, 860, 120, -1530, 2100],
  labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Mon2'],
});
chart.setStyle({
  gapRatio: 0.2,
  showZeroLine: true,
});
```

Passing `labels` with a length different from `values` throws an `Error`.

Pure layout helpers are also exported for headless use or custom renderers:
- `validateBarSeries(data)`
- `computeBarRange(values)`
- `computeBarLayout(values, widthPx, heightPx, style)`
