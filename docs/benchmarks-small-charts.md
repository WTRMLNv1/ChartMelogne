# Small Charts Grid Benchmark (Phase 1 & Phase 2 Before / After)

Measures how ChartMelogne performs with **0, 1, 50, and 200** small charts (half line, half signed bars) in minimal mode on both **Rust (`wgpu 30` + Slint)** and **Web (`WebGL2` + `Canvas2D` in Edge)**.

All reported values are **median `(min–max)`** across **5 independent cold-start runs** per configuration.

---

## Targets Check (at 200 charts: 100 line + 100 signed bars)

| Target | Rust Before | Rust After (`2f5ae25`) | Web Before | Web After (`c0bc7b1` / `2df6105`) |
| :--- | :--- | :--- | :--- | :--- |
| **No blank charts** | 200/200 drawn (all rendered every frame) | **PASS** — `200/200` drawn, `0` blank on 5/5 runs | **FAIL** — `84/100` line charts lost WebGL2 context | **PASS** — `1/1` live WebGL2 context, `0` lost on 5/5 runs *(Canvas2D opt-in: `0/0` lost)* |
| **Scroll render p99 < 16 ms** | **FAIL** — `268.05 ms` (`213.77–282.34`) | **PASS** — **`6.81 ms`** (`5.27–8.60`, max `9.37`) | *N/A — not comparable (84 lost)* | *Note: Web compositor scroll does not re-render charts; scroll **interval** p99 is `24.90 ms` (shared WebGL2) vs `184.40 ms` (Canvas2D) at 60 Hz (`16.7 ms` p50).* |

---

## Test Environment

| Property | Value |
| :--- | :--- |
| **OS** | Windows (`x86_64`) |
| **CPU** | 11th Gen Intel(R) Core(TM) i5-1145G7 @ 2.60GHz (8 logical processors) |
| **RAM** | 7.4 GB |
| **GPU** | Intel(R) Iris(R) Xe Graphics (`IntegratedGpu`, `0x00009A49`) |
| **Rust backend** | `wgpu 30` — **Vulkan** (release build: `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`) |
| **Web backend** | Headless Microsoft Edge — `ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)` (hardware acceleration verified on every run; zero software fallbacks) |
| **DPR** | `1` (both Rust and Web) |
| **Grid layout** | 4 columns, card `296×140` px, inner chart plot `280×112` px, `1280×720` viewport |
| **Data (seeded)** | Line (`i` even): 200 OHLC bars via `Mulberry32` (`seed = 1000 + i`). Signed bars (`i` odd): 60 values via `Mulberry32` (`seed = 2000 + i`, 1 zero + 1 NaN, tooltip off). |
| **GPU memory measurement** | Windows `\GPU Process Memory(*)\Shared Usage` and `\Dedicated Usage`, sampled **during the steady-state idle window** (after startup and scrolling complete) for **both** before and after runs. |

---

## Rust Scroll Spike Root-Cause Profile (Before Phase 2 Fixes)

Per-frame timing added to [small_charts_grid.rs](file:///C:/Users/ansh/Documents/Github/ChartMelogne/chartmelogne-rs/crates/slint/examples/small_charts_grid.rs) (without altering rendering) isolated the `p99` scroll spikes:

| Count | Worst-frame total (ms) | `line_encode_ms` | `bar_encode_ms` | **`encoder.finish()` (ms)** | `queue.submit()` (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.58–1.42 | 0.06–0.81 | 0.00 | 0.06–0.52 | 0.11–0.95 |
| 50 | 43.34–64.86 | 0.19–0.31 | 0.13–0.26 | **42.11–62.46** (96–97%) | 0.73–1.83 |
| 200 | 218.79–324.99 | 0.63–3.31 | 0.55–2.24 | **211.52–321.93** (97–99%) | 1.63–2.20 |

**Root cause:** **97–99% of every p99 spike occurred inside `wgpu::CommandEncoder::finish()`** — not draw encoding (`< 3.5 ms`) and not `queue.submit()` (`~1–2 ms`). Encoding 200 separate `RenderPass`es (and 200 texture barriers) into one `CommandEncoder` on every frame forced `wgpu-core`/Vulkan validation and resource tracking across all 200 textures on every scroll tick, including ~180 offscreen charts and charts whose data had not changed.

Spikes hit both early frames (`f = 1, 2, 3` on every 200-chart run) and random mid-scroll frames (`f = 10, 14, 17, 19, 22, 23, 40, 42, 44, 58, 75`). Sharing pipelines alone (Fix 1) did **not** reduce `encoder.finish()` spikes (`268 ms → 278 ms`), confirming that eliminating redundant/offscreen render passes (Fix 2) was required.

---

## Rust Results: Before vs Fix 1 vs After (`200` charts side-by-side)

Raw JSON: [small-charts-rust-before.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-rust-before.json), [small-charts-rust-fix1-shared.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-rust-fix1-shared.json), [small-charts-rust-after.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-rust-after.json).

| Metric (`200` charts, median `(min–max)`) | Before (`34a156a`) | Fix 1: Shared only (`7e82900`) | After: Shared + dirty + cull (`2f5ae25`) | Total Δ |
| :--- | ---: | ---: | ---: | ---: |
| **Startup → 1st frame (ms)** | 1005.43 (958.99–1054.19) | 538.20 (465.00–567.82) | 921.70 (749.48–1047.23)\* | -8.3% *(Δ vs 0-chart: -68.0%)* |
| *Δ Startup vs 0-chart baseline (ms)* | *+586.08* | *+196.66* | *+187.34* | **-68.0%** |
| **Renderer create (ms)** | 427.86 (375.12–457.58) | 13.14 (12.06–16.36) | 35.32 (26.54–47.96)\*\* | **-91.7%** |
| ↳ Line create (ms) | 298.11 (261.42–318.16) | 9.71 (8.85–12.40) | 24.62 (19.07–35.20) | **-91.7%** |
| ↳ Bar create (ms) | 129.75 (113.70–139.41) | 3.21 (2.94–3.96) | 9.79 (7.47–12.76) | **-92.5%** |
| **Data upload + resize (ms)** | 9.59 (7.63–10.60) | 7.43 (6.14–10.15) | 17.13 (9.18–26.57) | — |
| **First render + GPU poll (ms)** | 207.29 (126.50–234.66) | 174.04 (102.23–202.13) | 27.77 (14.86–43.83) | **-86.6%** |
| **Scroll render p50 (ms)** | 7.17 (6.94–7.39) | 4.33 (4.16–5.22) | **0.01 (0.01–0.01)** | **-99.9%** |
| **Scroll render p99 (ms)** | 268.05 (213.77–282.34) | 278.24 (164.69–325.22) | **6.81 (5.27–8.60)** | **-97.5%** |
| **Scroll interval p50 (ms)** | 18.91 (16.99–19.99) | 18.41 (18.10–20.46) | 20.09 (17.62–23.87) | — |
| **Scroll interval p99 (ms)** | 291.90 (262.57–347.54) | 295.68 (193.72–353.50) | 53.63 (47.46–481.68) | **-81.6%** |
| **Working set (MB)** | 622.13 (574.88–644.78) | 516.19 (482.81–566.14) | **335.28 (334.43–335.88)** | **-46.1%** |
| **Private bytes (MB)** | 579.89 (532.32–602.68) | 470.85 (437.73–520.96) | **289.29 (288.46–289.67)** | **-50.1%** (-290.6 MB) |
| **GPU shared usage (MB)** | 381.72 (319.70–392.36) | 374.34 (357.23–380.55) | **309.66 (298.88–316.93)** | **-18.9%** (-72.1 MB) |
| **GPU dedicated usage (MB)** | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | — |
| **Idle CPU % (1 core = 100%)** | 0.78 (0.00–0.78) | 0.78 (0.00–0.78) | 0.78 (0.00–1.56) | flat |
| **Charts rendered / blank** | 200 / 0 | 200 / 0 | **200 / 0 (5/5 runs)** | PASS |

`\*` The 0-chart baseline startup shifted between the earlier sweep (`419.35 ms`) and the final sweep (`734.36 ms`) due to system/CPU clock variance after compilation, so **Δ vs 0-chart baseline** (`+586.08 ms → +187.34 ms`, **-68.0%**) is the reliable comparison.  
`\*\*` Includes the one-time `SharedChartResources::new` + `SharedBarResources::new` creation (so pipeline/shader compilation time is not hidden outside `renderer_create_ms`).

### Rust Scaling Summary (`0, 1, 50, 200` charts — Final After `2f5ae25`)

| Metric | 0 charts | 1 chart (1L/0B) | 50 charts (25L/25B) | 200 charts (100L/100B) |
| :--- | ---: | ---: | ---: | ---: |
| Startup → 1st frame (ms) | 734.36 | 744.91 | 757.20 | 921.70 |
| Renderer create (ms) | 0.00 | 10.47 | 21.78 | 35.32 |
| First render (ms) | 0.00 | 3.57 | 22.83 | 27.77 |
| Scroll render p50 / p99 (ms) | 0.00 / 0.00 | 0.00 / 0.01 | 0.01 / 3.21 | **0.01 / 6.81** |
| Private bytes (MB) | 74.47 | 91.16 | 141.21 | 289.29 |
| GPU shared usage (MB) | 130.60 | 143.04 | 183.20 | 309.66 |
| Idle CPU % (1 core) | 0.00 | 0.78 | 0.00 | 0.78 |
| Blank charts | 0 | 0 | 0 | **0 (5/5 runs)** |

---

## Web Results: Before vs Shared WebGL2 + Blit vs Plain Canvas2D

Raw JSON: [small-charts-web.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-web.json), [small-charts-web-fix1-shared-gl.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-web-fix1-shared-gl.json), [small-charts-web-fix2-canvas2d.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-web-fix2-canvas2d.json).

### Side-by-side at `200` charts (100 line + 100 signed bars)

| Metric (median `(min–max)`) | Before: 1 GL/chart (`34a156a`) | Shared WebGL2 + blit (`c0bc7b1`) **`auto` default** | Plain Canvas2D (`2df6105`, opt-in) |
| :--- | ---: | ---: | ---: |
| **Comparability** | **NOT COMPARABLE (84/100 lost)** | **OK** | **OK** |
| **WebGL2 contexts (live / total / lost)** | 16 / 100 / **84** | **1 / 1 / 0** | **0 / 0 / 0** |
| **Startup → 1st frame (ms)** | 4841.40 (4615.90–5360.10) | **703.40 (573.80–801.00)** (-85.5%) | 515.00 (481.80–525.80) (-89.4%) |
| ↳ Line `createChart` (ms) | 4449.30 (4226.80–4878.80) | **295.10 (261.60–352.60)** (-93.4%) | 184.40 (179.30–185.70) |
| ↳ Shader compile calls (async ms) | 1000 (3.40) | **10** | 0 |
| ↳ Program link calls (async ms) | 500 (6.30) | **5** | 0 |
| ↳ Shader/link sync wait (ms) | 2171.00 (1953.30–2559.20) | **103.30 (90.50–138.60)** (-95.2%) | 0.00 |
| **First render (ms)** | 154.10 (139.00–197.30) | 168.50 (153.40–208.30) | 151.10 (146.40–161.30) |
| **Scroll interval p50 (ms)** | 16.70 † | **16.70 (16.60–16.70)** | 16.70 (16.70–16.70) |
| **Scroll interval p99 (ms)** | 22.70 † | **24.90 (20.70–100.10)** | **184.40 (178.90–204.60)** *(7.4× worse)* |
| **JS heap used (MB)** | 3.79 † | 3.32 (3.31–3.58) | 3.15 (3.15–3.15) |
| **Edge process-tree WS (MB)** | 835.10 † | 1111.54 (1068.57–1113.84) | 1005.23 (997.24–1013.11) |
| **Edge process-tree private (MB)** | 608.43 † | 667.68 (650.34–668.46) | 583.62 (574.20–593.36) |
| **Edge GPU shared usage (MB)** | 140.58 † | 165.61 (138.69–178.53) | 137.06 (135.11–138.71) |
| **Edge idle CPU % (1 core)‡** | 10.49 † | 87.11 (68.27–193.95) | 52.73 (44.29–54.89) |

### Side-by-side at `50` charts (25 line + 25 signed bars)

| Metric (median `(min–max)`) | Before: 1 GL/chart | Shared WebGL2 + blit | Plain Canvas2D (opt-in) |
| :--- | ---: | ---: | ---: |
| **WebGL2 contexts (live / total / lost)** | 16 / 25 / **9** *(NOT COMPARABLE)* | **1 / 1 / 0** | **0 / 0 / 0** |
| **Startup → 1st frame (ms)** | 1669.90 (1617.20–1743.80) | **332.20 (322.10–365.10)** | 175.90 (167.50–204.50) |
| **Scroll interval p99 (ms)** | 19.10 † | **23.10 (17.30–40.70)** | **54.60 (51.00–65.10)** *(2.4× worse)* |
| **Edge process-tree private (MB)** | 532.70 † | 497.89 (496.06–501.52) | 475.87 (473.63–504.09) |
| **Edge GPU shared usage (MB)** | 86.75 † | 90.87 (79.45–94.09) | 78.18 (74.98–80.43) |

`†` **Not comparable:** baseline evicted 9/25 (50 charts) and 84/100 (200 charts) WebGL2 contexts, leaving blank charts that cost less memory/compositing.  
`‡` Edge idle CPU % covers all 15–17 fresh-profile browser processes; background first-run browser tasks caused high variance across runs (even at `0` charts: `17.93–98.93%`).

### Why `auto` Keeps Shared WebGL2 + Blit
- **Shared WebGL2 + blit** wins decisively on **scrolling smoothness**: `p99 = 24.90 ms` vs `184.40 ms` (**7.4× smoother**) at 200 charts, and `23.10 ms` vs `54.60 ms` (**2.4× smoother**) at 50 charts. Plain Canvas2D surfaces triggered consistent ~180–205 ms Edge GPU raster/flush stalls on every single 200-chart run.
- **Plain Canvas2D** remains available via `createChart(el, { chartType: 'line', renderer: 'canvas2d', ... })` for apps that want **0 WebGL contexts**, fastest cold startup (`-188 ms`), and lower memory (`-84 MB` private, `-29 MB` GPU shared at 200 charts).
- **Context loss recovery:** `SharedWebGL2Host` (`web/src/render/shared-gl.ts`) handles `webglcontextlost` (`preventDefault()`, clears canvases, pauses GPU calls) and `webglcontextrestored` (recompiles the shared `CandleRenderer`, notifies all live charts to recreate buffers and re-upload data, and triggers redraw).

---

## Per-Commit Breakdown & API Compatibility

| Commit | Change | Measured Effect (at 200 charts) | API Impact |
| :--- | :--- | :--- | :--- |
| `34a156a` | Phase 1 benchmark baseline + steady-state `gpu_shared_mb` timing + spike profiler | Isolated `encoder.finish()` as 97–99% of p99 spikes | None |
| `7e82900` | Rust Fix 1: share shaders, BGLs, pipeline layouts, pipelines, static unit buffers | `renderer_create`: `427.9 → 13.1 ms` (-96.9%), startup Δ: `-66%`, private RAM: `-109 MB`, scroll p50: `-39.6%`; `p99` unchanged (~278 ms) | Backwards compatible |
| `32f80c3` | Rust Fix 2: dirty-tracking (`ChartRenderer`, `BarRenderer`) + offscreen culling in demo | Scroll render p50: `4.33 → 0.20 ms`, p99: `278 → 15.1 ms`, private RAM: `-164 MB` more, GPU shared: `-56 MB` | Backwards compatible (adds `mark_dirty`, `is_dirty`, `needs_render`) |
| `c0bc7b1` | Web Fix 1: single shared offscreen WebGL2 context + blitting + cached attrib locations + `webglcontextlost`/`restored` | Live GL contexts: `16/100 (84 lost) → 1/1 (0 lost)`, startup: `4,841 → 703 ms` (-85.5%), shader sync: `2,171 → 103 ms` (-95.2%) | Backwards compatible (adds `getRendererKind`, `isContextLost`) |
| `2df6105` | Web Fix 2: opt-in `renderer: 'canvas2d'` line path + render-signature dirty skip (`auto` keeps shared WebGL2) | Benchmarked Canvas2D (`515 ms` startup, `184.4 ms` scroll p99) vs shared WebGL2 (`703 ms` startup, `24.9 ms` scroll p99) | Backwards compatible (adds optional `ChartOptions.renderer`) |
| `2f5ae25` | Rust fix: explicit `SharedChartResources` / `SharedBarResources` + `scroll_idx` per frame | Fixes `wgpu 30` cross-`Instance` `Device::eq` collision in parallel tests; final `200/200` drawn (0 blank, 5/5 runs), scroll render p99 **`6.81 ms` (`5.27–8.60`)**, private RAM **`289.3 MB`** | Backwards compatible (`::new` unchanged; adds `Shared*Resources::new` + `::new_with_shared`) |

> **Flagged `wgpu 30` note for published crates:** In `wgpu 30.0.1`, `CoreDevice::PartialEq` compares `DeviceId` without the `wgpu_core` context pointer, so two separate `wgpu::Instance`s can produce equal `wgpu::Device` values (`DeviceId(0,1)`). A hidden global cache keyed on `Device::eq` panicked in parallel `cargo test` (`BindGroupLayoutId(0,1)`). Explicit `SharedChartResources::new(&device, format)` / `SharedBarResources::new(&device, format)` passed to `new_with_shared(...)` avoids that entirely with zero breaking changes to `::new(...)`.

---

## Verification

- **Rust tests:** `cargo test --manifest-path chartmelogne-rs/Cargo.toml --workspace --exclude chartmelogne-bench` — **68 passed, 0 failed**, including `test_golden_pixel_parity`, `test_indicator_rendering_pipeline`, `test_marker_rendering_pipeline`, and `test_buffer_growth_doubling_and_preservation` on hardware Vulkan.
- **Web tests:** `npm run --workspace=web test` — **50 passed, 0 failed** (plus clean `web` and `bench` builds).
