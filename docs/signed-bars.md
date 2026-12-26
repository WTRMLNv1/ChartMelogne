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

1. **Physical plot width:** Logical padding is scaled by `dpr`, and the inner `plot_rect.width` is computed in **physical device pixels** in both Rust and TypeScript.
2. **Overflow bucketing (pure, shared across renderers):**
   - **No-bucketing guarantee:** If the bars already fit (`n <= floor(plot_width_px)` in `MinMax`, or `n <= floor(plot_width_px / min_slot_px)` in `Aggregate`), no bucketing occurs and output matches 1:1 layout exactly.
   - **`MinMax` (default):** Partitions values contiguously into one gapless `1px`-wide column per physical pixel. Each column draws from `min(0, low)` to `max(0, high)` using the positive color above zero and the negative color below zero (or a `2px` grey stub when `low == 0 && high == 0`).
   - **`Aggregate`:** Groups consecutive values into equal-sized buckets (the last bucket may be smaller) so each slot (bar + gap) meets `min_slot_px` physical pixels (default `4.0`). Requires an explicit `func` (`Sum`, `Mean`, or `Last`) with **no default**.
   - **`NaN` handling:** Non-finite values are ignored inside a bucket; an all-`NaN` bucket is `Missing` (nothing drawn, no tooltip), never zero.
3. **Zero-anchored range (from bucketed values):** `min = min(0, lowest_finite_bucket)`, `max = max(0, highest_finite_bucket)`. If both are zero (empty, all-zero, or all-missing), the range falls back to `[0, 1]`.
4. **Slot geometry:** Unbucketed and `Aggregate` modes use `slot_width = plot_width / total_slots`, `bar_width = slot_width * (1 - gap_ratio)` (`gap_ratio` clamped to `[0, 0.999]`). `MinMax` overflow columns use `1px` width with no gap.
5. **Pixel snapping & minimum visibility:** Non-zero finite values get at least `1px` of height; `0.0` gets a `2px` grey stub.
6. **Caching:** Buckets and layout are recomputed only when data, width, DPR, or layout options (`padding`, `gap_ratio`, `overflow`) change — never on hover. In Rust, `BarChartController` owns bucketing and passes precomputed `&BarBuckets` to `BarRenderer::set_buckets`.

---

## Tooltip Behavior

- **Single / unbucketed bar:** Shows the bar's label (or `""` when unlabeled) and formatted value.
- **Multi-value bucket:**
  - Label: `"{first} – {last}"` when labels are present, or `"#{start+1}–{end}"` (1-based, e.g. `"#81–85"`) when unlabeled.
  - Value: combined value in `Aggregate` mode; `"{low} / {high}"` in `MinMax` mode (neutral text color when spanning both sides of zero).
- Hover highlight and hit-testing operate on buckets (highlighting both positive and negative segments of a hovered `MinMax` column) and skip all-`NaN` missing buckets.

---

## Rust API

### Data Types (`chartmelogne-core`)

```rust
pub const DEFAULT_MIN_SLOT_PX: f32 = 4.0;

pub enum AggregateFn { Sum, Mean, Last } // no Default

pub enum Overflow {
    MinMax, // default
    Aggregate {
        func: AggregateFn,
        min_slot_px: f32,
    },
}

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
    pub overflow: Overflow,  // default: Overflow::MinMax
}
```

- `BarSeries::new(values, labels)` and `series.set_data(values, labels)` return `Err(BarSeriesError::LabelLengthMismatch { values, labels })` on length mismatch.
- `bucket_bar_values(&values, plot_width_px, overflow)` and `compute_bucket_range(&buckets)` provide pure shared bucketing.
- `series.compute_layout_at_dpr(width_px, height_px, dpr, &style)` computes buckets and pixel-snapped `BarRect`s (`compute_layout_from_buckets` reuses precomputed buckets).
- `series.hit_test_in_layout(&layout, px, py)` and `layout.hit_test_bucket(px, py)` hit-test against the padded plot rect and skip missing buckets.

### GPU Renderer (`chartmelogne-render`)

`BarRenderer` draws instanced bar segments via `bar.wgsl`, applying `Padding` (scaled by `dpr`), `2px` zero stubs, gapless `1px` `MinMax` columns, and brightening `hovered_index`.

```rust
let mut renderer = BarRenderer::new(device, queue, wgpu::TextureFormat::Rgba8Unorm);
renderer.set_dpr(dpr);
renderer.set_style(style);
renderer.resize(phys_w, phys_h);
let layout = series.compute_layout_at_dpr(phys_w as f32, phys_h as f32, dpr, &style);
renderer.set_buckets(&layout.buckets);
renderer.set_hovered_index(Some(2));
renderer.render(&mut encoder);
```

(`renderer.set_data(&series)` remains as a convenience wrapper for standalone callers without a controller.)

### Slint Widget (`chartmelogne-slint`)

- `BarChartWidget` (`crates/slint/ui/bar_widget.slint`) renders the texture `Image`, a `TouchArea` for hover, and an edge-clamped tooltip rectangle gated by `show_tooltip`.
- `attach_bar_chart(&ui, series, style)` returns a `BarChartController` exposing `set_data(series)` and `set_style(style)`.
- `format_bucket_tooltip(&series, bucket, &style)` formats single, aggregate, and minmax bucket tooltips.

Try the example (including the seeded 500-value overflow demo with a `MinMax` / `Sum` / `Mean` / `Last` toggle):

```sh
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- neg
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- one
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- 500
cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- no-tooltip
```

---

## TypeScript / Web API (`chartmln`)

`SignedBarChart` renders on Canvas2D using `fillRect`, applies `padding` (scaled by DPR), handles overflow via `BarOverflow`, draws `2px` grey zero stubs, brightens the hovered bar/column, caches buckets and layout across hovers, and fires `onHover` with `BarHoverInfo` (`index`, `startIndex`, `endIndex`, `isBucketed`, `mode`, `value`, `low`, `high`, `label`, `firstLabel`, `lastLabel`, `xCss`, `yCss`) or `null`.

```ts
import { createBarChart, paddingAll } from '@wtrmlnv1/chartmln';

const canvas = document.getElementById('pnl-bars') as HTMLCanvasElement;
const chart = createBarChart(canvas, {
  onHover: (info) => {
    // Show/hide tooltip: info.label, info.value (aggregate/single), or info.low / info.high (minmax)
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
  overflow: { mode: 'aggregate', func: 'sum', minSlotPx: 4 },
});
```

Exported helpers: `DEFAULT_MIN_SLOT_PX`, `bucketBarValues`, `computeBucketRange`, `validateBarSeries`, `computeBarRange`, `computeBarLayout`, `computeBarLayoutFromBuckets`, `hitTestBucket`, `hitTestBar`, `paddingAll`, `paddingSymmetric`, `insetRect`.
