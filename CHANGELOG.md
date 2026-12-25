# Changelog

All notable changes to ChartMelogne (`chartmelogne-rs` and `@wtrmlnv1/chartmln`) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.3.1...HEAD
[1.3.1]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/WTRMLNv1/ChartMelogne/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/WTRMLNv1/ChartMelogne/releases/tag/v1.0.0
