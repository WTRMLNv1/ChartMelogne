# Changelog

All notable changes to ChartMelogne (`chartmelogne-rs` and `@wtrmlnv1/chartmln`) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.5.0] - 2026-12-27

### Added
- Explicit shared GPU resource APIs in `chartmelogne-render`: `SharedChartResources::new(device, format)`, `ChartRenderer::new_with_shared(...)`, `SharedBarResources::new(device, format)`, and `BarRenderer::new_with_shared(...)` (backwards compatible; `::new` signatures unchanged).
- Single shared offscreen WebGL2 host (`SharedWebGL2Host`) in `@wtrmlnv1/chartmln` with `drawImage` blitting, cached attribute locations, and `webglcontextlost` / `webglcontextrestored` recovery across all live charts.
- Optional `renderer?: 'auto' | 'webgl2' | 'canvas2d'` option on `ChartOptions` (defaults to `'auto'` = shared WebGL2, with opt-in plain Canvas2D for small line charts), plus `Chart.getRendererKind()` and `Chart.isContextLost()`.
- Small-charts grid benchmarks (Rust `small_charts_grid` example and web `bench/small-charts.html`) with before/after results in `docs/benchmarks-small-charts.md`.
- npmjs.org Trusted Publishing (OIDC) job (`publish-npm`) in `.github/workflows/publish.yml`.

### Changed
- Removed hardcoded `publishConfig.registry` from `web/package.json` so CI targets both GitHub Packages and npmjs.org cleanly.

### Performance
- **Rust (200 small charts):** shared pipelines/BGLs/static buffers + dirty-tracking + offscreen culling cut renderer creation `427.9 → 35.3 ms` (-91.7%), startup Δ vs 0-chart `-68.0%`, private RAM `579.9 → 289.3 MB` (-50.1%), GPU shared memory `381.7 → 309.7 MB` (-18.9%), and scroll render p50/p99 `7.17 / 268.05 ms → 0.01 / 6.81 ms` (-99.9% / -97.5%).
- **Web (200 small charts):** shared WebGL2 eliminates Chromium's 16-context eviction (`16/100 live, 84 lost → 1/1 live, 0 lost`), cuts startup `4,841 → 703 ms` (-85.5%), and cuts shader/link sync wait `2,171 → 103 ms` (-95.2%).

## [1.4.0] - 2026-12-26

### Added
- Overflow handling for signed bar charts in `chartmelogne-core`, `chartmelogne-render`, `chartmelogne-slint`, and `@wtrmlnv1/chartmln`:
  - `Overflow::MinMax` (default): one gapless `1px`-wide column per physical pixel spanning `[min(0, low), max(0, high)]` with separate positive/negative segments and dual-segment hover highlight.
  - `Overflow::Aggregate { func, min_slot_px }`: equal-sized consecutive buckets (last may be smaller) when slot width would fall below `min_slot_px` (default `4.0` physical px). Requires explicit `AggregateFn` (`Sum`, `Mean`, or `Last`) with no default.
  - Pure shared bucketing helpers (`bucket_bar_values`, `compute_bucket_range`, `BarSeries::compute_buckets`, `BarSeries::compute_layout_from_buckets`, `BarSeriesLayout::hit_test_bucket`, and TS equivalents `bucketBarValues`, `computeBucketRange`, `computeBarLayoutFromBuckets`, `hitTestBucket`).
  - `BarRenderer::set_buckets(&BarBuckets)` so `BarChartController` owns bucketing in one place without re-bucketing on hover.
  - Bucket tooltip formatting (`format_bucket_tooltip`): `"{first} – {last}"` when labeled, `"#{start+1}–{end}"` when unlabeled, combined value for aggregate mode, and `"{low} / {high}"` for minmax mode.
- Seeded random 500-value `signed_bars` demo (`Mulberry32`) with a demo-only `MinMax` / `Aggregate: Sum` / `Mean` / `Last` toggle.
- DPR `1.5`/`2.0`, exact-fit, overflow, `NaN`, uneven last bucket, aggregate function, tooltip, and caching tests across Rust and TypeScript.

### Changed
- `BarStyle` now includes `overflow` (default `Overflow::MinMax` / `{ mode: 'minmax' }`).
- Buckets and layout are recomputed only when data, width, DPR, or layout options change — never on hover.
- Updated `docs/signed-bars.md`, manifests, and documentation references to `1.4.0`.

## [1.3.2] - 2026-12-26

### Changed
- Exported `chartmelogne-slint`'s `ui/` directory via Cargo `links = "chartmelogne-slint"` (`DEP_CHARTMELOGNE_SLINT_UI_DIR`) so downstream crates can consume `.slint` files directly from crates.io without vendoring `ui/`.
- Updated `docs/slint-integration.md` to use `DEP_CHARTMELOGNE_SLINT_UI_DIR` with `with_include_paths`.
- Made `.github/workflows/publish.yml` skip already-published npm and crates.io versions during tag releases.

## [1.3.1] - 2026-12-25

### Added
- Shared logical-pixel `Padding` (`all`, `symmetric`, `zero`, `minimal_default`, `to_physical`, `at_least`, `inset_rect`) and `PlotRect` in `chartmelogne-core` and `@wtrmlnv1/chartmln` (`web/src/padding.ts`).
- `2px` grey stub for `0.0` values (`zero_stub_color`) in signed bar charts to distinguish flat days from missing (`NaN`) data across core, web, and `wgpu`.
- Padded-area hit-testing (`BarSeries::hit_test_in_layout`, `hitTestBar`) skipping `NaN` slots.
- Toggleable hover tooltip and hovered-bar brightening (`show_tooltip` / `showTooltip`, `onHover` callback in web, edge-clamped tooltip in `BarChartWidget`).
- `ChartRenderer::render_with_padding` for optional inset padding while preserving default zero padding on candlesticks and always enforcing at least half stroke width for line/area charts so peaks never clip.
- Extreme-case unit tests and `signed_bars` CLI modes (`neg`, `one`, `500`, `no-tooltip`) covering all-negative, single-bar, oversized padding, and 500 bars inside a `460px` card.

### Changed
- `BarStyle` now defaults to `Padding::all(8.0)` and clamps bar geometry strictly inside the padded plot rect; oversized padding clamps the plot area to zero and draws nothing.

### Documentation
- Updated `docs/signed-bars.md` for `Padding`, zero stubs, hover tooltips, and extreme-case examples.
- Updated version badge, manifests, and documentation references to `1.3.1`.
- Added `CHANGELOG.md` backfilled from `v1.0.0`.

## [1.3.0] - 2026-12-25

### Added
- Standalone signed bar series (`BarSeries`, `BarStyle`, `BarRange`, `BarRect`, `BarSeriesLayout`, `BarGpuInstance`, `BarSeriesError`) with zero-anchored range, `[0, 1]` all-zero fallback, pixel-snapped edges and zero line, minimum `1px` height for non-zero bars, and `NaN` skipping in `chartmelogne-core` with unit tests.
- Canvas2D `SignedBarChart` / `createBarChart` (`setData`, `setStyle`, `resize`, `render`) and pure layout helpers in `@wtrmlnv1/chartmln` with unit tests.
- Instanced `wgpu 30` `BarRenderer` and `bar.wgsl` shader in `chartmelogne-render`.
- Minimal `BarChartWidget`, `BarChartWindow`, `BarChartController`, and `run_bar_chart_app` in `chartmelogne-slint` plus `signed_bars` example.
- `docs/signed-bars.md` guide linked from `docs/index.md`.
- `publish-crates` job in `.github/workflows/publish.yml` to publish `chartmelogne-core`, `chartmelogne-render`, and `chartmelogne-slint` to crates.io on `v*` tags.
- Individual `.crate` archive packaging and upload for GitHub Releases.
- `description` and `repository` metadata on all three publishable crates.
- Branding logo and README badges.

### Changed
- Updated yanked dependencies in `chartmelogne-rs/Cargo.lock` (`owned_ttf_parser`, `pin-project-lite`, `serde`, `serde_core`, `serde_derive`) via patch bumps only.

## [1.2.1] - 2026-12-11

### Fixed
- Shrink-wrapped the Slint marker tooltip rectangle to fit its content cleanly.

## [1.2.0] - 2026-12-11

### Added
- Rust marker tooltips, zero-allocation spatial hit-testing, host hover/click callbacks, and visible-range APIs in `chartmelogne-core` and `chartmelogne-slint`.

### Documentation
- Updated guides and README for v1.2.0.

## [1.1.0] - 2026-12-11

### Added
- Standalone `chartmelogne` CLI with CSV, `CMLN` raw binary, TOML manifest, live NDJSON `stdin` streaming, `--markers`, `--series` (with AlgoMLN palette), and headless `--screenshot <out.png>`.
- Matching CSV/binary/TOML/NDJSON data loaders and `chartmln` CLI in `@wtrmlnv1/chartmln` for parity with Rust.

### Changed
- Temporarily removed Linux release binary builds from `.github/workflows/publish.yml`.

### Documentation
- Updated README and guides for v1.1.0 CLI and data loaders.

## [1.0.0] - 2026-12-07

### Added
- Initial dual-language release with full feature parity between TypeScript Web (`chartmln`, WebGL2 + Canvas2D, zero dependencies) and Rust Desktop (`chartmelogne-rs`, `wgpu 30` + Slint 1.18):
  - Columnar SoA `CandleStore` with 256-block min/max summary index for 450,000+ bars at 60 FPS.
  - Candlestick, Line, and Area chart types with instant runtime switching.
  - GPU-instanced volume histogram, host-provided indicator lines (SMA/EMA/custom), and stacked buy/sell markers with auto timestamp mapping.
  - Interactive 2D panning, cursor-anchored X zoom, Y-axis vertical zoom, Auto/Manual Y-scale toggle, snapping crosshair, last-price line, and OHLCV HUD.
  - Embeddable Slint `ChartWidget`, `DashboardWindow`, customizable themes, and interactive options menu.
  - Benchmark harness (`bench` / `chartmelogne-bench`) and API documentation under `docs/`.
  - GitHub Actions workflow to publish `@wtrmlnv1/chartmln` and attach Windows release binaries.

### Fixed
- Precision, NaN, partial-upload, drag deduplication, and shader edge-case fixes across core, render, Slint, and benchmark harness.

### Performance
- Single-pass `set_data`, O(1) `update_last`, allocation-free tick/volume formatting, persistent grid VBO, and fat-LTO release profile.

[Unreleased]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/WTRMLNv1/ChartMelogne/releases/tag/v1.0.0
