# Signed Bar Series

A minimal, standalone bar chart series for signed values such as daily PnL or per-stock returns. It lives outside `CandleStore` because bars do not need timestamps or OHLC data, and uses the same minimal display mode as bare line charts: **no pan, zoom, crosshair, axes, or HUD**.

- **Above zero:** positive color (default emerald `#089981`)
- **Below zero:** negative color (default coral red `#ef5350`)
- **Zero (`0.0`):** `2px` grey stub (`zero_stub_color`, default `#787b86`) so "flat day" reads differently from missing data
- **`NaN` / non-finite values:** skipped (nothing drawn, no tooltip)
- **Zero baseline:** optional `1px` horizontal line snapped to a whole device pixel
- **Hover tooltip:** optional (`show_tooltip`, default `true`) — shows label + formatted value and brightens the hovered bar
- **Inset padding:** configurable logical-pixel `Padding` (default `Padding::all(8.0)`)

---

## Shared `Padding` Type

Both Rust (`chartmelogne-core::Padding`) and TypeScript (`Padding` in `chartmln`) use the same logical-pixel inset type:

```rust
pub struct Padding {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

impl Padding {
    pub fn all(v: f32) -> Self { ... }
    pub fn symmetric(vertical: f32, horizontal: f32) -> Self { ... }
}
```

- **Defaults:** `Padding::all(8.0)` for signed bar charts (and minimal-mode line charts). Candlesticks keep zero padding by default via `ChartRenderer::render` so existing layouts do not change.
- **Tiny rects:** If padding consumes the entire width or height, the inner plot size clamps to `0` and nothing is drawn (never negative sizes passed to the GPU).
- **Line & area protection:** `ChartRenderer::render_with_padding` always enforces at least half the line stroke width internally so peaks are never clipped even when `Padding::all(0.0)` is passed.
- **Hit-testing:** Hover tooltips always test against the padded plot rectangle.

---

## Layout Math

1. **Zero-anchored range:** `min = min(0, lowest_finite)`, `max = max(0, highest_finite)`. If both are zero (empty, all-zero, or all-`NaN`), the range falls back to `[0, 1]`.
2. **Slot geometry:** `slot_width = plot_width / n`, `bar_width = slot_width * (1 - gap_ratio)`. `gap_ratio` is clamped to `[0, 0.999]`.
3. **Pixel snapping:** Bar edges and the zero line are rounded to whole device pixels and clamped inside the padded plot area so 500 bars inside a `460px` card stay visible and in bounds.
4. **Minimum visibility:** Non-zero finite values get at least `1px` of height; `0.0` gets a `2px` grey stub.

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
    pub zero_stub_color: [f32; 4],
    pub gap_ratio: f32,      // share of each slot left empty, e.g. 0.2
    pub show_zero_line: bool,
    pub show_tooltip: bool,
    pub padding: Padding,    // default: Padding::all(8.0)
}
```

- `BarSeries::new(values, labels)` and `series.set_data(values, labels)` return `Err(BarSeriesError::LabelLengthMismatch { values, labels })` on length mismatch.
- `series.compute_layout_at_dpr(width_px, height_px, dpr, &style)` computes pixel-snapped `BarRect`s (`is_zero_stub` distinguishes `0.0` from non-zero bars).
- `series.hit_test_in_layout(&layout, px, py)` hit-tests against the padded plot rect and skips `NaN` slots.

### GPU Renderer (`chartmelogne-render`)

`BarRenderer` draws one instanced quad per bar via `bar.wgsl`, applying `Padding` (scaled by `dpr`), `2px` zero stubs, and brightening `hovered_index`.

```rust
let mut renderer = BarRenderer::new(device, queue, wgpu::TextureFormat::Rgba8Unorm);
renderer.set_dpr(dpr);
renderer.set_data(&series);
renderer.set_style(style);
renderer.set_hovered_index(Some(2));
renderer.resize(phys_w, phys_h);
renderer.render(&mut encoder);
```

### Slint Widget (`chartmelogne-slint`)

- `BarChartWidget` (`crates/slint/ui/bar_widget.slint`) renders the texture `Image`, a `TouchArea` for hover, and an edge-clamped tooltip rectangle gated by `show_tooltip`.
- `attach_bar_chart(&ui, series, style)` returns a `BarChartController` exposing `set_data(series)` and `set_style(style)`.

Try the example (including extreme cases):

```sh
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- neg
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- one
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- 500
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- no-tooltip
```

---

## TypeScript / Web API (`chartmln`)

`SignedBarChart` renders on Canvas2D using `fillRect`, applies `padding` (scaled by DPR), draws `2px` grey zero stubs, brightens the hovered bar, and fires `onHover` with `{ index, value, label, xCss, yCss }` (or `null`).

```ts
import { createBarChart, paddingAll } from '@wtrmlnv1/chartmln';

const canvas = document.getElementById('pnl-bars') as HTMLCanvasElement;
const chart = createBarChart(canvas, {
  onHover: (info) => {
    // Show/hide your tooltip using info.label and info.value
  },
});

chart.resize(460, 220);
chart.setData({
  values: [1240, -480, 0, Number.NaN, 2100],
  labels: ['Mon', 'Tue', 'Flat', 'Missing', 'Fri'],
});
chart.setStyle({
  padding: paddingAll(8),
  gapRatio: 0.2,
  showZeroLine: true,
  showTooltip: true,
});
```

Exported helpers: `validateBarSeries`, `computeBarRange`, `computeBarLayout`, `hitTestBar`, `paddingAll`, `paddingSymmetric`, `insetRect`.
