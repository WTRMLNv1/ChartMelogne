# ChartMelogne v1.3.1 Documentation

**ChartMelogne** is a high-performance, GPU-accelerated financial charting engine available in two synchronized implementations:
1. **TypeScript Web (`chartmln`)**: Zero-dependency library for browser and Electron apps using WebGL2 and Canvas2D.
2. **Rust (`chartmelogne-rs`)**: Native desktop engine using `wgpu 30` and `Slint 1.18` declarative UI.

Both versions share the exact same mathematical foundation, columnar SoA data architecture, sub-millisecond tick latency, and 60 FPS rendering over **450,000+ candlestick bars** with a tiny memory footprint under 20 MB.

---

## Documentation Directory

### 🌐 TypeScript Web (`chartmln`)
| Guide | Description |
|---|---|
| [**TypeScript Web API Reference**](web-api.md) | `createChart`, `Chart`, series options, feature toggles, WebGL2 pipelines, Canvas2D overlays, and events. |
| [**Web Getting Started Guide**](getting-started.md#1-typescript-web-getting-started) | Installing via npm, minimal setup, live streaming, indicators, and trade markers in web applications. |

### 🦀 Rust Desktop (`chartmelogne-rs`)
| Guide | Description |
|---|---|
| [**Rust Getting Started Guide**](getting-started.md#2-rust-desktop-getting-started) | Cargo dependencies, standalone core, custom wgpu renderers, and Slint desktop integration. |
| [**Core API Reference (`chartmelogne-core`)**](core-api.md) | Columnar data store (`CandleStore`), 256-block min/max index, coordinate math (`Viewport`), price & time axes, formatting. |
| [**Renderer API Reference (`chartmelogne-render`)**](render-api.md) | `wgpu 30` pipelines, WGSL shaders (candle, volume, line/area, indicator, marker), VBO management, and target textures. |
| [**Slint UI Integration Guide (`chartmelogne-slint`)**](slint-integration.md) | Embedding in Slint desktop applications, zero-copy texture sharing, event routing, HUD components, and CLI flags. |
| [**Signed Bar Series**](signed-bars.md) | Standalone signed bar charts (PnL per day / per stock) in core, Canvas2D web, wgpu 30, and Slint. |

---

## Architectural Comparison

| Feature | TypeScript Web (`chartmln`) | Rust (`chartmelogne-rs`) |
|---|---|---|
| **Primary Target** | Browsers, Electron, React/Vue/Svelte | Native desktop (Windows, macOS, Linux) |
| **GPU Backend** | WebGL2 (instanced arrays) | `wgpu 30` (Vulkan, DirectX 12, Metal) |
| **UI & Overlays** | Canvas2D (static axis + overlay layers) | Slint 1.18 (declarative UI & widgets) |
| **Data Memory** | Columnar SoA (`Float64Array`, `Float32Array`) | Columnar SoA (`Vec<f64>`, `Vec<f32>`) |
| **Shader Languages** | GLSL 300 es | WGSL |
| **Chart Types** | Candlestick, Line, Area, None | Candlestick, Line, Area, None |
| **Volume Histogram** | Instanced quads + alpha blend | Instanced quads + alpha blend |
| **Host Indicators** | Built-in SMA/EMA + host-provided lines | Built-in SMA/EMA + host-provided lines |
| **Trade Markers** | Up/down triangles, auto-time mapping, stacking | Up/down triangles, auto-time mapping, stacking |
| **CLI & Data Loaders** | `chartmln` CLI + CSV, `CMLN` binary, TOML, NDJSON | `chartmelogne` CLI + CSV, `CMLN` binary, TOML, NDJSON, `--screenshot` |
| **External Dependencies** | **0 (Zero)** | `wgpu 30`, `slint 1.18`, `bytemuck` |

---

## Design Principles

1. **Strict Separation of Concerns**: Core data structures and coordinate projection have zero GPU or windowing dependencies and can be tested purely headless.
2. **Columnar SoA Storage**: Timestamps (`f64`), volumes (`u32`), and flags (`u8`) are stored in contiguous memory columns. Prices are stored in a packed interleaved `f32` buffer (`[open, high, low, close]` relative to `base_price`), serving as both the CPU store and the direct GPU vertex upload source.
3. **Zero Heap Allocation in Steady State**: Panning, zooming, and cursor hovering produce zero dynamic heap allocations. Precomputed string tables and reusable buffers ensure consistent 60 FPS frame times.
4. **Hardware Acceleration**: Candle bodies, wicks, volume bars, line segments, indicators, and marker triangles are drawn in instanced GPU draw calls, skipping CPU-side mesh construction.
