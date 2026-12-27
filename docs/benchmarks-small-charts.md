# Small Charts Grid Benchmark (Phase 1 Baseline)

Measures how ChartMelogne performs with **0, 1, 50, and 200** small charts (half line, half signed bars) in minimal mode on both **Rust (`wgpu 30` + Slint)** and **Web (`WebGL2` + `Canvas2D` in Edge)**.

> **Phase 1 only — no optimisations applied.** All numbers are medians with `(min–max)` spread across **5 independent runs** per configuration.

---

## Test Environment

| Property | Value |
| :--- | :--- |
| **OS** | Windows (`x86_64`) |
| **CPU** | 11th Gen Intel(R) Core(TM) i5-1145G7 @ 2.60GHz (8 logical processors) |
| **RAM** | 7.4 GB |
| **GPU** | Intel(R) Iris(R) Xe Graphics (`IntegratedGpu`, `0x00009A49`) |
| **Rust backend** | `wgpu 30` — **Vulkan** (release build: `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`) |
| **Web backend** | Headless Microsoft Edge — `ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)` (verified hardware acceleration, non-software) |
| **DPR** | `1` (both Rust and Web) |
| **Grid layout** | 4 columns, card `296×140` px, inner chart plot `280×112` px, `1280×720` viewport |
| **Data (seeded)** | Line (`i` even): 200 OHLC bars via `Mulberry32` (`seed = 1000 + i`, minimal mode). Signed bars (`i` odd): 60 values via `Mulberry32` (`seed = 2000 + i`, 1 zero + 1 NaN, tooltip off). |
| **Chart split** | `0` = 0/0, `1` = 1 line / 0 bar, `50` = 25 line / 25 bar, `200` = 100 line / 100 bar |
| **Raw data** | [small-charts-rust.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-rust.json), [small-charts-web.json](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/results/small-charts-web.json) |

---

## Rust Results (`chartmelogne-slint` + `wgpu 30`, release)

Benchmark example: [small_charts_grid.rs](file:///C:/Users/ansh/Documents/Github/ChartMelogne/chartmelogne-rs/crates/slint/examples/small_charts_grid.rs).  
Single Slint `Window` with one shared `wgpu::Device` / `wgpu::Queue`; each chart creates its own `ChartRenderer` or `BarRenderer`.

| Metric | 0 charts (baseline) | 1 chart (1L / 0B) | 50 charts (25L / 25B) | 200 charts (100L / 100B) |
| :--- | ---: | ---: | ---: | ---: |
| **Startup → 1st frame (ms)** | 868.04 (847.66–1344.25) | 873.01 (796.47–1501.26) | 1261.20 (1137.42–1330.19) | 1961.55 (1686.60–2140.95) |
| *Δ Startup vs 0-chart (ms)* | *0.00* | *+4.97* | *+393.16* | *+1093.51* |
| **Renderer create total (ms)** | 0.00 (0.00–0.00) | 10.92 (10.22–14.21) | 283.63 (252.44–375.42) | 954.66 (736.67–983.48) |
| ↳ Line `ChartRenderer::new` (ms) | 0.00 (0.00–0.00) | 10.92 (10.22–14.21) | 201.96 (176.20–266.63) | 668.52 (517.78–692.54) |
| ↳ Bar `BarRenderer::new` (ms) | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | 81.67 (76.24–111.34) | 286.14 (218.89–304.72) |
| **Data upload + resize (ms)** | 0.00 (0.00–0.01) | 1.97 (1.63–2.16) | 10.88 (8.34–16.95) | 18.06 (9.93–35.96) |
| **First render + GPU poll (ms)** | 0.00 (0.00–0.00) | 3.42 (2.46–4.14) | 69.08 (38.36–90.77) | 142.33 (131.88–282.63) |
| **Scroll render p50 (ms)** | 0.00 (0.00–0.00) | 0.30 (0.29–0.33) | 2.29 (2.24–2.67) | 8.63 (8.00–9.66) |
| **Scroll render p99 (ms)** | 0.00 (0.00–0.00) | 2.40 (1.10–3.71) | 85.72 (45.73–118.01) | 229.73 (164.01–808.35) |
| **Scroll frame interval p50 (ms)** | 16.09 (15.95–16.48) | 16.95 (16.33–18.03) | 20.85 (17.17–21.98) | 26.03 (24.41–31.04) |
| **Scroll frame interval p99 (ms)** | 21.02 (19.67–26.93) | 25.08 (19.67–28.29) | 96.45 (59.99–136.96) | 248.67 (175.40–857.38) |
| **Working set (MB)** | 119.20 (119.11–130.10) | 137.70 (137.20–148.62) | 219.99 (209.73–240.83) | 510.38 (483.57–567.13) |
| **Peak working set (MB)** | 125.09 (124.84–135.98) | 144.23 (143.98–155.27) | 219.99 (209.88–240.83) | 510.49 (487.29–567.14) |
| **Private bytes (MB)** | 74.33 (74.30–74.44) | 91.36 (91.11–91.91) | 174.45 (164.49–195.69) | 467.79 (444.63–524.62) |
| *Δ Private bytes vs 0-chart (MB)* | *0.00* | *+17.03* | *+100.12 (~2.0 MB/chart)* | *+393.46 (~1.97 MB/chart)* |
| **GPU shared usage (MB)\*** | 141.42 (126.98–148.72) | 157.61 (143.14–157.69) | 185.88 (171.62–196.98) | 190.62 (148.36–201.48) |
| **GPU dedicated usage (MB)** | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) |
| **Idle CPU % (1 core = 100%)** | 0.78 (0.00–2.34) | 0.00 (0.00–2.34) | 0.78 (0.00–1.56) | 0.00 (0.00–1.56) |
| **Idle CPU % (all 8 cores)** | 0.10 (0.00–0.29) | 0.00 (0.00–0.29) | 0.10 (0.00–0.20) | 0.00 (0.00–0.20) |

### Key Rust Findings
- **Pipeline / shader creation dominates startup:** At 200 charts, `ChartRenderer::new` + `BarRenderer::new` takes **954.66 ms** — **87% of the +1,093.51 ms startup delta** over the 0-chart baseline. (`ChartRenderer::new` compiles 6 shaders/pipelines even in minimal `Line` mode, costing ~6.7 ms/chart vs ~2.9 ms/chart for `BarRenderer::new`.)
- **Massive RAM duplication (~2.0 MB per chart):** Private bytes jump from **74.33 MB (0)** → **174.45 MB (50)** → **467.79 MB (200)** (**+393.46 MB**). Each chart's offscreen texture is only `280×112×4 = 122.5 KiB` (~24 MB total for 200 charts), so the vast majority of the **~393 MB** is duplicated driver/pipeline/shader state (700 shader modules, 700 BGLs, 800 render pipelines).
- **Scrolling exceeds 60 fps budget when redrawing every chart:** At 200 charts, median frame interval is **26.03 ms (~38 fps)** and p99 spikes to **229.73 ms** (worst run **857.38 ms**).
- **Idle CPU is already negligible:** ~0–0.78% of one core across all counts.
- **\*Measurement caveat (GPU shared usage):** The external PowerShell runner sampled `\GPU Process Memory(*)\Shared Usage` at 1.2 s after process launch. For `count = 200` (startup median 1.96 s), that sample landed mid-startup on some runs, so `190.62 MB` under-reports steady-state GPU memory for 200 charts. Phase 2 will sample after the idle window starts.
- **\*Methodology note (Rust scroll):** Phase 1 calls `renderer.render(...)` for all `N` charts on every scroll frame (`120` frames) because `ChartRenderer::render` and `BarRenderer::render` do not track dirtiness internally.

---

## Web Results (Headless Edge, D3D11 ANGLE, Vite release build)

Benchmark page: [small-charts.html](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/small-charts.html), [small-charts.ts](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/src/small-charts.ts), runner: [run-small-charts-bench.js](file:///C:/Users/ansh/Documents/Github/ChartMelogne/bench/src/run-small-charts-bench.js).  
All 5 runs at `1`, `50`, and `200` used hardware **Intel(R) Iris(R) Xe Graphics (D3D11)** — zero software-renderer fallbacks.

| Metric | 0 charts (baseline) | 1 chart (1L / 0B) | 50 charts (25L / 25B) | 200 charts (100L / 100B) |
| :--- | ---: | ---: | ---: | ---: |
| **Comparability** | **OK** | **OK** | **NOT COMPARABLE (9/25 lost)** | **NOT COMPARABLE (84/100 lost)** |
| **WebGL2 contexts (live / total / lost)** | 0 / 0 / 0 | 1 / 1 / 0 | **16 / 25 / 9** *(all 5 runs)* | **16 / 100 / 84** *(all 5 runs)* |
| **Renderer per chart (L live / L lost / B 2D)** | 0 / 0 / 0 | 1 / 0 / 0 | 16 / 9 / 25 | 16 / 84 / 100 |
| **Startup → 1st frame (ms)** | 13.10 (7.60–21.10) | 213.30 (210.20–318.90) | 1669.90 (1617.20–1743.80) | 4841.40 (4615.90–5360.10) |
| ↳ Line `createChart` (ms) | 0.00 (0.00–0.00) | 166.70 (161.50–221.60) | 1491.30 (1434.70–1543.50) | 4449.30 (4226.80–4878.80) |
| ↳ Bar `createBarChart` + resize (ms) | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | 11.40 (10.00–17.40) | 38.90 (35.90–69.50) |
| ↳ Shader compile calls (async ms) | 0 (0.00) | 10 (0.00–0.10) | 250 (0.80, 0.60–0.90) | 1000 (3.40, 3.20–4.20) |
| ↳ Program link calls (async ms) | 0 (0.00) | 5 (0.20, 0.00–2.50) | 125 (1.60, 1.00–2.30) | 500 (6.30, 5.30–8.70) |
| ↳ Shader/link sync wait (ms)\* | 0.00 (0.00–0.00) | 125.20 (110.50–140.10) | 974.50 (621.00–1037.40) | 2171.00 (1953.30–2559.20) |
| **Data upload (ms)** | 0.00 (0.00–0.00) | 2.00 (1.70–6.30) | 17.50 (13.90–18.80) | 39.50 (37.70–46.90) |
| **First render (ms)** | 0.00 (0.00–0.00) | 32.10 (30.50–58.90) | 70.80 (70.30–76.50) | 154.10 (139.00–197.30) |
| **Scroll frame interval p50 (ms)** | 16.70 (16.70–16.70) | 16.70 (16.60–16.70) | 16.70 (16.60–16.70) † | 16.70 (16.60–16.70) † |
| **Scroll frame interval p99 (ms)** | 24.50 (19.80–91.70) | 22.20 (20.80–60.20) | 19.10 (17.10–21.30) † | 22.70 (18.60–28.60) † |
| **JS heap used (MB)** | 1.03 (1.03–1.03) | 1.26 (1.25–1.26) | 2.56 (2.55–2.58) † | 3.79 (3.77–4.27) † |
| **Edge process-tree WS (MB)** | 727.43 (625.99–782.42) | 873.75 (870.84–898.51) | 873.30 (742.33–965.13) † | 835.10 (794.06–886.61) † |
| **Edge process-tree private (MB)** | 420.29 (409.27–430.77) | 432.11 (424.66–444.62) | 532.70 (521.98–545.53) † | 608.43 (599.93–612.32) † |
| **Edge GPU shared usage (MB)** | 44.58 (32.02–46.60) | 52.83 (51.59–57.39) | 86.75 (84.77–87.23) † | 140.58 (132.90–140.93) † |
| **Edge GPU dedicated usage (MB)** | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) | 0.00 (0.00–0.00) † | 0.00 (0.00–0.00) † |
| **Idle CPU % (1 core = 100%)‡** | 41.15 (12.89–72.38) | 33.39 (17.96–119.54) | 114.08 (78.87–144.79) † | 10.49 (7.77–16.28) † |

`†` **Not comparable:** Chromium/Edge evicted WebGL2 contexts beyond 16, leaving blank line charts that cost less to composite/hold.  
`\*` `compileShader` and `linkProgram` return asynchronously in ANGLE; the real stall happens inside `getShaderParameter` / `getProgramParameter(LINK_STATUS)` (`gl-utils.ts`), which is measured separately as **Shader/link sync wait**.  
`‡` Edge idle CPU % covers the **entire fresh-profile browser process tree** (15–17 processes). Background first-run browser tasks caused high variance at `0`/`1`/`50` and had mostly finished by the time `200`'s ~4.8 s startup completed.

### Key Web Findings
- **Hard correctness failure at > 16 line charts:** Edge caps live WebGL2 contexts at **16**. On **every** run:
  - `50` charts (25 line): **16 live, 9 lost** (36% of line charts blank)
  - `200` charts (100 line): **16 live, 84 lost** (84% of line charts blank)
  - All signed bar charts use `Canvas2D` (`25/25` and `100/100`), so they never hit context loss and initialize in **11.4 ms (25)** / **38.9 ms (100)**.
- **Startup cost is overwhelmingly WebGL2 context + shader creation:**
  - `200` charts took **4,841.40 ms** to first frame, with **`createChart` taking 4,449.30 ms** (**92%** of startup).
  - Shader/link sync wait alone was **2,171.00 ms** for 1,000 shader compiles + 500 program links.
- **Process private & GPU shared memory climb steeply even with 84 contexts evicted:** +188 MB private and +96 MB GPU shared from `0` → `200` charts (plus every `Chart` creates 3 canvases — static 2D, WebGL2, overlay 2D — even in minimal mode).

---

## Recommendations (Pending Approval for Phase 2)

The numbers strongly justify sharing GPU resources on **both** Rust and Web:

1. **Rust (`chartmelogne-render`):**
   - Share `ShaderModule`s, `BindGroupLayout`s, `PipelineLayout`s, `RenderPipeline`s, and static unit vertex buffers (`UNIT_VERTICES`, `HISTOGRAM_UNIT_VERTICES`, `BAR_UNIT_QUAD`) **once per `(wgpu::Device, wgpu::TextureFormat)`** (e.g., via an internal/public cache keeping `ChartRenderer::new` and `BarRenderer::new` backwards compatible).
   - Keep uniform buffers, bind groups, dynamic instance buffers, and textures per chart.
   - Add dirty-tracking so `render` / `render_with_padding` only redraws when data, size, DPR, style, or view parameters change (and fix the Phase 2 Rust runner to sample GPU shared memory after the idle settle window).
   - **Expected impact:** Eliminate ~90%+ of the **955 ms** renderer-creation time and most of the **+393 MB** private memory overhead at 200 charts, plus bring scroll render time down near 0 ms when data isn't changing.

2. **Web (`web/src`):**
   - **Do NOT leave 1 WebGL2 context per `Chart`:** beyond 16 charts, the browser forcibly evicts contexts and breaks rendering.
   - Recommend either a **shared offscreen WebGL2 renderer** blitted into each chart's 2D canvas (or a **Canvas2D fallback/minimal renderer** for small `line`/`area`/`bar` sparklines), which solves both the **16-context hard cap** and the **~4.4 s startup / 1,000 shader compiles** at 200 charts.
   - In minimal mode (`showAxes: false, showCrosshair: false`), avoid creating unused `staticCanvas` / `overlayCanvas` layers if compatible with the public API.
   - Cache `gl.getAttribLocation(...)` once on program link instead of calling it every draw.

*No optimisation changes have been made yet. Stopping here for your approval before Phase 2.*
