//! Phase 1 benchmark: scrolling grid of small charts (half line, half signed bars)
//! in minimal mode using seeded random data.
//!
//! Run interactively:
//!   cargo run --release --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example small_charts_grid -- --count 50
//!
//! Run automated benchmark (prints `BENCH_RESULT:{...}` JSON and exits):
//!   cargo run --release --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example small_charts_grid -- --count 50 --bench

use chartmelogne_core::bar_series::{BarSeries, BarStyle};
use chartmelogne_core::candle_store::CandleStore;
use chartmelogne_core::padding::Padding;
use chartmelogne_core::synthetic::{generate_synthetic_candles, Mulberry32, SyntheticDataOptions};
use chartmelogne_core::types::ChartType;
use chartmelogne_render::{
    BarRenderer, ChartRenderer, SharedBarResources, SharedChartResources, ViewParams,
};
use std::sync::Arc;
use chartmelogne_slint::{ComponentHandle, ModelRc, VecModel};
use serde::Serialize;
use slint::wgpu_30::wgpu;
use slint::Model;
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

const CARD_W: f32 = 296.0;
const CARD_H: f32 = 140.0;
const CHART_W: f32 = 280.0;
const CHART_H: f32 = 112.0;
const COLS: usize = 4;
const GAP: f32 = 12.0;
const OUTER_PAD: f32 = 16.0;
const LINE_BARS: usize = 200;
const SIGNED_BARS: usize = 60;
const SCROLL_FRAMES: usize = 120;
const IDLE_SETTLE_MS: u64 = 200;
const IDLE_MEASURE_MS: u64 = 2000;

slint::slint! {
    export struct ChartTile {
        title: string,
        kind: string,
        tex: image,
    }

    export component SmallChartsGridWindow inherits Window {
        title: "ChartMelogne - Small Charts Grid Benchmark";
        width: 1280px;
        height: 720px;
        background: #0d1117;

        in-out property <[ChartTile]> tiles: [];
        in-out property <int> grid_cols: 4;
        in-out property <length> card_w: 296px;
        in-out property <length> card_h: 140px;
        in-out property <length> gap: 12px;
        in-out property <length> outer_pad: 16px;
        in-out property <length> grid_height: 140px;
        in-out property <length> scroll_pos_y: 0px;
        in-out property <string> status_text: "";

        out property <length> viewport_height_px: flick.height;
        out property <length> max_scroll_y: Math.max(0px, root.grid_height - flick.height);

        flick := Flickable {
            x: 0px;
            y: 0px;
            width: parent.width;
            height: parent.height;
            content-width: parent.width;
            content-height: root.grid_height;
            content-y: -root.scroll_pos_y;

            for tile[idx] in root.tiles : Rectangle {
                x: root.outer_pad + Math.mod(idx, root.grid_cols) * (root.card_w + root.gap);
                y: root.outer_pad + Math.floor(idx / root.grid_cols) * (root.card_h + root.gap);
                width: root.card_w;
                height: root.card_h;
                background: #131722;
                border-width: 1px;
                border-color: #252a36;
                border-radius: 6px;
                clip: true;

                Text {
                    x: 8px;
                    y: 4px;
                    text: tile.title;
                    color: #8c94a6;
                    font-size: 10px;
                }

                Image {
                    x: 8px;
                    y: 20px;
                    width: parent.width - 16px;
                    height: parent.height - 28px;
                    source: tile.tex;
                }
            }
        }
    }
}

enum ChartItem {
    Line {
        renderer: ChartRenderer,
        store: CandleStore,
        view_base: ViewParams,
    },
    Bar {
        renderer: BarRenderer,
        series: BarSeries,
    },
}

#[derive(Serialize)]
struct BenchResult {
    runtime: &'static str,
    count: usize,
    line_charts: usize,
    bar_charts: usize,
    adapter_name: String,
    adapter_backend: String,
    adapter_device_type: String,
    dpr: f32,
    chart_phys_w: u32,
    chart_phys_h: u32,
    logical_cpus: usize,
    startup_to_first_frame_ms: f64,
    renderer_create_ms: f64,
    line_create_ms: f64,
    bar_create_ms: f64,
    data_upload_ms: f64,
    first_render_ms: f64,
    scroll_frames: usize,
    scroll_render_p50_ms: f64,
    scroll_render_p99_ms: f64,
    scroll_render_max_ms: f64,
    scroll_interval_p50_ms: f64,
    scroll_interval_p99_ms: f64,
    scroll_interval_max_ms: f64,
    working_set_mb: f64,
    peak_working_set_mb: f64,
    private_bytes_mb: f64,
    gpu_memory_mb: Option<f64>,
    gpu_memory_note: String,
    idle_cpu_pct_single_core: f64,
    idle_cpu_pct_total: f64,
    idle_measure_ms: f64,
    pid: u32,
    note: String,
    charts_rendered_total: usize,
    blank_charts: usize,
    top_scroll_spikes: Vec<ScrollSpike>,
}

#[derive(Serialize, Clone)]
struct ScrollSpike {
    frame_idx: usize,
    scroll_y: f32,
    line_encode_ms: f64,
    bar_encode_ms: f64,
    finish_ms: f64,
    submit_ms: f64,
    total_ms: f64,
    interval_ms: f64,
}

#[derive(Clone, Copy)]
struct MemSnapshot {
    working_set_mb: f64,
    peak_working_set_mb: f64,
    private_bytes_mb: f64,
}

#[cfg(target_os = "windows")]
mod win_metrics {
    use super::MemSnapshot;

    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn to_u64(self) -> u64 {
            ((self.high as u64) << 32) | (self.low as u64)
        }
    }

    #[link(name = "psapi")]
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn K32GetProcessMemoryInfo(
            process: *mut std::ffi::c_void,
            ppsmem_counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetProcessTimes(
            process: *mut std::ffi::c_void,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
    }

    pub fn memory_snapshot() -> MemSnapshot {
        unsafe {
            let mut counters: ProcessMemoryCounters = std::mem::zeroed();
            counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
            if K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) != 0 {
                let to_mb = |b: usize| ((b as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0;
                return MemSnapshot {
                    working_set_mb: to_mb(counters.working_set_size),
                    peak_working_set_mb: to_mb(counters.peak_working_set_size),
                    private_bytes_mb: to_mb(counters.pagefile_usage),
                };
            }
        }
        MemSnapshot {
            working_set_mb: 0.0,
            peak_working_set_mb: 0.0,
            private_bytes_mb: 0.0,
        }
    }

    /// Returns total process CPU time (kernel + user) in microseconds.
    pub fn process_cpu_time_us() -> u64 {
        unsafe {
            let mut c = FileTime::default();
            let mut e = FileTime::default();
            let mut k = FileTime::default();
            let mut u = FileTime::default();
            if GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut k, &mut u) != 0 {
                // FILETIME ticks are 100 nanoseconds each -> / 10 for microseconds
                return (k.to_u64() + u.to_u64()) / 10;
            }
        }
        0
    }
}

#[cfg(not(target_os = "windows"))]
mod win_metrics {
    use super::MemSnapshot;
    pub fn memory_snapshot() -> MemSnapshot {
        MemSnapshot {
            working_set_mb: 0.0,
            peak_working_set_mb: 0.0,
            private_bytes_mb: 0.0,
        }
    }
    pub fn process_cpu_time_us() -> u64 {
        0
    }
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((p / 100.0) * sorted.len() as f64).floor() as usize;
    let clamped = idx.min(sorted.len() - 1);
    (sorted[clamped] * 1000.0).round() / 1000.0
}

fn probe_adapter_info() -> (String, String, String) {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        flags: wgpu::InstanceFlags::default(),
        memory_budget_thresholds: Default::default(),
        backend_options: Default::default(),
        display: None,
    });
    let adapters = pollster::block_on(instance.enumerate_adapters(wgpu::Backends::PRIMARY));
    if let Some(a) = adapters.first() {
        let info = a.get_info();
        return (
            info.name,
            format!("{:?}", info.backend),
            format!("{:?}", info.device_type),
        );
    }
    ("unknown".into(), "unknown".into(), "unknown".into())
}

fn make_seeded_line_store(seed: u32) -> (CandleStore, ViewParams) {
    let data = generate_synthetic_candles(SyntheticDataOptions {
        count: LINE_BARS,
        start_price: 100.0 + (seed % 50) as f64 * 10.0,
        volatility: 0.015,
        seed,
        ..Default::default()
    });
    let mut store = CandleStore::new(LINE_BARS, 330);
    store.set_data(&data, true).expect("set_data");
    let (y_min, y_max) = store.get_visible_min_max(0.0, LINE_BARS as f64);
    let view_base = ViewParams {
        from_index: 0.0,
        px_per_bar: 1.0,
        y_min: y_min as f32,
        y_max: y_max as f32,
        base_price: store.base_price() as f32,
        count: LINE_BARS,
        dpr: 1.0,
        clear_color: Some(wgpu::Color {
            r: 0.0745,
            g: 0.0902,
            b: 0.1333,
            a: 1.0,
        }),
        grid_color: None,
        horizontal_grid_y: Vec::new(),
        vertical_grid_x: Vec::new(),
        show_volume: false,
        volume_max: 1.0,
        volume_height_ratio: 0.0,
        allow_zoom: false,
        allow_pan: false,
        show_axes: false,
        chart_type: ChartType::Line,
        show_indicators: false,
        show_markers: false,
        ..Default::default()
    };
    (store, view_base)
}

fn make_seeded_bar_series(seed: u32) -> BarSeries {
    let mut rng = Mulberry32::new(seed);
    let values: Vec<f64> = (0..SIGNED_BARS)
        .map(|i| {
            if i == 15 {
                0.0
            } else if i == 35 {
                f64::NAN
            } else {
                (rng.next_f64() * 2.0 - 1.0) * 1000.0
            }
        })
        .collect();
    BarSeries::new(values, None).expect("BarSeries::new")
}

struct BenchState {
    items: Vec<ChartItem>,
    rendered_ever: Vec<bool>,
    tiles_model: Rc<VecModel<ChartTile>>,
    count: usize,
    line_count: usize,
    bar_count: usize,
    is_bench: bool,
    force_visible_redraw: bool,
    start_instant: Instant,
    adapter_name: String,
    adapter_backend: String,
    adapter_device_type: String,
    dpr: f32,
    chart_phys_w: u32,
    chart_phys_h: u32,
    initialized_data: bool,
    first_frame_done: bool,
    startup_to_first_frame_ms: f64,
    renderer_create_ms: f64,
    line_create_ms: f64,
    bar_create_ms: f64,
    data_upload_ms: f64,
    first_render_ms: f64,
    scroll_idx: usize,
    scroll_done: bool,
    scroll_render_ms: Vec<f64>,
    scroll_interval_ms: Vec<f64>,
    scroll_spikes: Vec<ScrollSpike>,
    last_frame_start: Option<Instant>,
    last_interval_ms: f64,
    idle_started: bool,
    idle_timer: Option<slint::Timer>,
    settle_timer: Option<slint::Timer>,
    scroll_timer: Option<slint::Timer>,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let start_instant = Instant::now();

    let args: Vec<String> = std::env::args().collect();
    let mut count: usize = 50;
    let mut is_bench = false;
    let mut force_visible_redraw = false;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--count" if i + 1 < args.len() => {
                count = args[i + 1].parse()?;
                i += 1;
            }
            "--bench" => {
                is_bench = true;
            }
            "--force-visible-redraw" => {
                force_visible_redraw = true;
            }
            _ => {}
        }
        i += 1;
    }

    let (adapter_name, adapter_backend, adapter_device_type) = probe_adapter_info();

    let ui = SmallChartsGridWindow::new()?;
    ui.set_grid_cols(COLS as i32);
    ui.set_card_w(CARD_W);
    ui.set_card_h(CARD_H);
    ui.set_gap(GAP);
    ui.set_outer_pad(OUTER_PAD);

    let rows = if count == 0 {
        1
    } else {
        (count + COLS - 1) / COLS
    };
    let grid_h = OUTER_PAD * 2.0 + (rows as f32) * CARD_H + ((rows.saturating_sub(1)) as f32) * GAP;
    ui.set_grid_height(grid_h);

    let mut initial_tiles = Vec::with_capacity(count);
    let mut line_count = 0usize;
    let mut bar_count = 0usize;
    for idx in 0..count {
        let (title, kind) = if idx % 2 == 0 {
            line_count += 1;
            (format!("Line #{}", idx + 1), "line")
        } else {
            bar_count += 1;
            (format!("Bars #{}", idx + 1), "bar")
        };
        initial_tiles.push(ChartTile {
            title: title.into(),
            kind: kind.into(),
            tex: slint::Image::default(),
        });
    }
    let tiles_model = Rc::new(VecModel::from(initial_tiles));
    ui.set_tiles(ModelRc::from(tiles_model.clone()));

    let state = Rc::new(RefCell::new(BenchState {
        items: Vec::with_capacity(count),
        rendered_ever: vec![false; count],
        tiles_model,
        count,
        line_count,
        bar_count,
        is_bench,
        force_visible_redraw,
        start_instant,
        adapter_name,
        adapter_backend,
        adapter_device_type,
        dpr: 1.0,
        chart_phys_w: CHART_W as u32,
        chart_phys_h: CHART_H as u32,
        initialized_data: false,
        first_frame_done: false,
        startup_to_first_frame_ms: 0.0,
        renderer_create_ms: 0.0,
        line_create_ms: 0.0,
        bar_create_ms: 0.0,
        data_upload_ms: 0.0,
        first_render_ms: 0.0,
        scroll_idx: 0,
        scroll_done: false,
        scroll_render_ms: Vec::with_capacity(SCROLL_FRAMES),
        scroll_interval_ms: Vec::with_capacity(SCROLL_FRAMES),
        scroll_spikes: Vec::with_capacity(SCROLL_FRAMES),
        last_frame_start: None,
        last_interval_ms: 0.0,
        idle_started: false,
        idle_timer: None,
        settle_timer: None,
        scroll_timer: None,
    }));

    let st_rc = Rc::clone(&state);
    let ui_weak = ui.as_weak();

    ui.window()
        .set_rendering_notifier(move |render_state, api| {
            let slint::GraphicsAPI::WGPU30 { device, queue, .. } = api else {
                return;
            };

            match render_state {
                slint::RenderingState::RenderingSetup => {
                    let mut st = st_rc.borrow_mut();
                    let create_start = Instant::now();
                    let mut line_ms = 0.0;
                    let mut bar_ms = 0.0;
                    let format = wgpu::TextureFormat::Rgba8Unorm;
                    let shared_chart = if st.line_count > 0 {
                        let t0 = Instant::now();
                        let s = SharedChartResources::new(device, format);
                        line_ms += t0.elapsed().as_secs_f64() * 1000.0;
                        Some(s)
                    } else {
                        None
                    };
                    let shared_bar = if st.bar_count > 0 {
                        let t0 = Instant::now();
                        let s = SharedBarResources::new(device, format);
                        bar_ms += t0.elapsed().as_secs_f64() * 1000.0;
                        Some(s)
                    } else {
                        None
                    };

                    for idx in 0..st.count {
                        if idx % 2 == 0 {
                            let t0 = Instant::now();
                            let renderer = ChartRenderer::new_with_shared(
                                device,
                                queue,
                                format,
                                Arc::clone(shared_chart.as_ref().unwrap()),
                            );
                            line_ms += t0.elapsed().as_secs_f64() * 1000.0;
                            let (store, view_base) = make_seeded_line_store(1000 + idx as u32);
                            st.items.push(ChartItem::Line {
                                renderer,
                                store,
                                view_base,
                            });
                        } else {
                            let t0 = Instant::now();
                            let mut renderer = BarRenderer::new_with_shared(
                                device,
                                queue,
                                format,
                                Arc::clone(shared_bar.as_ref().unwrap()),
                            );
                            bar_ms += t0.elapsed().as_secs_f64() * 1000.0;
                            renderer.set_style(BarStyle {
                                gap_ratio: 0.2,
                                show_zero_line: true,
                                show_tooltip: false,
                                padding: Padding::all(6.0),
                                ..Default::default()
                            });
                            renderer.set_background(wgpu::Color {
                                r: 0.0745,
                                g: 0.0902,
                                b: 0.1333,
                                a: 1.0,
                            });
                            let series = make_seeded_bar_series(2000 + idx as u32);
                            st.items.push(ChartItem::Bar { renderer, series });
                        }
                    }

                    st.line_create_ms = line_ms;
                    st.bar_create_ms = bar_ms;
                    st.renderer_create_ms = line_ms + bar_ms;
                    let _ = create_start;
                }
                slint::RenderingState::BeforeRendering => {
                    let Some(ui) = ui_weak.upgrade() else { return };
                    let now = Instant::now();
                    let dpr = ui.window().scale_factor();
                    let phys_w = ((CHART_W as f64) * dpr as f64).round().max(1.0) as u32;
                    let phys_h = ((CHART_H as f64) * dpr as f64).round().max(1.0) as u32;

                    let mut st = st_rc.borrow_mut();
                    st.dpr = dpr;
                    st.chart_phys_w = phys_w;
                    st.chart_phys_h = phys_h;

                    // Record frame interval during scroll phase
                    if st.is_bench && st.first_frame_done && !st.scroll_done {
                        if let Some(prev) = st.last_frame_start {
                            let iv = now.duration_since(prev).as_secs_f64() * 1000.0;
                            st.scroll_interval_ms.push(iv);
                            st.last_interval_ms = iv;
                        } else {
                            st.last_interval_ms = 0.0;
                        }
                        st.last_frame_start = Some(now);
                    }

                    // Initial resize & data upload (once)
                    if !st.initialized_data {
                        let up_start = Instant::now();
                        for idx in 0..st.items.len() {
                            let tex = match &mut st.items[idx] {
                                ChartItem::Line {
                                    renderer,
                                    store,
                                    view_base,
                                } => {
                                    renderer.resize(phys_w, phys_h);
                                    renderer.upload_all(&store.ohlc, store.count());
                                    view_base.dpr = dpr;
                                    view_base.px_per_bar =
                                        (phys_w as f32) / (LINE_BARS.max(1) as f32);
                                    renderer.texture().clone()
                                }
                                ChartItem::Bar { renderer, series } => {
                                    renderer.set_dpr(dpr);
                                    renderer.resize(phys_w, phys_h);
                                    renderer.set_data(series);
                                    renderer.texture().clone()
                                }
                            };
                            if let Ok(img) = slint::Image::try_from(tex) {
                                if let Some(mut tile) = st.tiles_model.row_data(idx) {
                                    tile.tex = img;
                                    st.tiles_model.set_row_data(idx, tile);
                                }
                            }
                        }
                        st.data_upload_ms = up_start.elapsed().as_secs_f64() * 1000.0;
                        st.initialized_data = true;
                    }

                    // Phase 2: cull offscreen charts and skip dirty-clean renderers!
                    let should_render = !st.first_frame_done || !st.is_bench || !st.scroll_done;
                    if should_render && !st.items.is_empty() {
                        let scroll_y = ui.get_scroll_pos_y().max(0.0);
                        let view_h = ui.get_viewport_height_px().max(1.0);
                        let view_bottom = scroll_y + view_h;

                        let r_start = Instant::now();
                        let mut line_encode_ms = 0.0;
                        let mut bar_encode_ms = 0.0;
                        let mut encoder: Option<wgpu::CommandEncoder> = None;
                        let force_vis = st.force_visible_redraw && st.first_frame_done && !st.scroll_done;
                        let num_items = st.items.len();

                        for idx in 0..num_items {
                            let row = idx / COLS;
                            let card_top = OUTER_PAD + (row as f32) * (CARD_H + GAP);
                            let card_bottom = card_top + CARD_H;
                            if card_bottom < scroll_y || card_top > view_bottom {
                                continue;
                            }

                            let needs_draw = match &mut st.items[idx] {
                                ChartItem::Line {
                                    renderer,
                                    view_base,
                                    ..
                                } => {
                                    if force_vis {
                                        renderer.mark_dirty();
                                    }
                                    renderer.needs_render(view_base, None)
                                }
                                ChartItem::Bar { renderer, .. } => {
                                    if force_vis {
                                        renderer.mark_dirty();
                                    }
                                    renderer.is_dirty()
                                }
                            };
                            if !needs_draw {
                                continue;
                            }

                            let enc = encoder.get_or_insert_with(|| {
                                device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                                    label: Some("Small Charts Grid Encoder"),
                                })
                            });
                            match &mut st.items[idx] {
                                ChartItem::Line {
                                    renderer,
                                    view_base,
                                    ..
                                } => {
                                    let t0 = Instant::now();
                                    renderer.render(enc, view_base);
                                    line_encode_ms += t0.elapsed().as_secs_f64() * 1000.0;
                                }
                                ChartItem::Bar { renderer, .. } => {
                                    let t0 = Instant::now();
                                    renderer.render(enc);
                                    bar_encode_ms += t0.elapsed().as_secs_f64() * 1000.0;
                                }
                            }
                            st.rendered_ever[idx] = true;
                        }

                        let (finish_ms, submit_ms) = if let Some(enc) = encoder {
                            let tf = Instant::now();
                            let cmd_buf = enc.finish();
                            let fin = tf.elapsed().as_secs_f64() * 1000.0;
                            let ts = Instant::now();
                            queue.submit(Some(cmd_buf));
                            let sub = ts.elapsed().as_secs_f64() * 1000.0;
                            (fin, sub)
                        } else {
                            (0.0, 0.0)
                        };

                        if !st.first_frame_done {
                            if finish_ms > 0.0 || submit_ms > 0.0 {
                                let _ = device.poll(wgpu::PollType::Wait {
                                    submission_index: None,
                                    timeout: None,
                                });
                            }
                            st.first_render_ms = r_start.elapsed().as_secs_f64() * 1000.0;
                        } else if st.is_bench && !st.scroll_done {
                            let total_ms = r_start.elapsed().as_secs_f64() * 1000.0;
                            st.scroll_render_ms.push(total_ms);
                            let round2 = |v: f64| (v * 1000.0).round() / 1000.0;
                            let fidx = st.scroll_idx;
                            let sy = ui.get_scroll_pos_y();
                            let iv = st.last_interval_ms;
                            st.scroll_spikes.push(ScrollSpike {
                                frame_idx: fidx,
                                scroll_y: sy,
                                line_encode_ms: round2(line_encode_ms),
                                bar_encode_ms: round2(bar_encode_ms),
                                finish_ms: round2(finish_ms),
                                submit_ms: round2(submit_ms),
                                total_ms: round2(total_ms),
                                interval_ms: round2(iv),
                            });
                        }
                    } else if st.is_bench && st.first_frame_done && !st.scroll_done {
                        // 0-chart baseline still records render work (~0 ms)
                        st.scroll_render_ms.push(0.0);
                    }
                }
                slint::RenderingState::AfterRendering => {
                    let Some(ui) = ui_weak.upgrade() else { return };
                    let mut st = st_rc.borrow_mut();

                    if !st.first_frame_done {
                        st.first_frame_done = true;
                        st.startup_to_first_frame_ms =
                            st.start_instant.elapsed().as_secs_f64() * 1000.0;

                        if st.is_bench {
                            // Kick off scroll loop on a 1ms timer (keeps Slint event loop responsive)
                            let st_scroll = Rc::clone(&st_rc);
                            let ui_scroll = ui.as_weak();
                            let timer = slint::Timer::default();
                            timer.start(
                                slint::TimerMode::Repeated,
                                Duration::from_millis(1),
                                move || {
                                    let Some(ui) = ui_scroll.upgrade() else {
                                        return;
                                    };
                                    let mut st = st_scroll.borrow_mut();
                                    if st.scroll_done {
                                        return;
                                    }
                                    if st.scroll_idx >= SCROLL_FRAMES {
                                        st.scroll_done = true;
                                        st.scroll_timer = None;
                                        if !st.idle_started {
                                            st.idle_started = true;
                                            let st_settle = Rc::clone(&st_scroll);
                                            let settle = slint::Timer::default();
                                            settle.start(
                                                slint::TimerMode::SingleShot,
                                                Duration::from_millis(IDLE_SETTLE_MS),
                                                move || {
                                                    println!("BENCH_IDLE_START:{}", std::process::id());
                                                    let _ = std::io::Write::flush(&mut std::io::stdout());
                                                    let cpu_start =
                                                        win_metrics::process_cpu_time_us();
                                                    let wall_start = Instant::now();
                                                    let mem = win_metrics::memory_snapshot();
                                                    let st_done = Rc::clone(&st_settle);
                                                    let measure = slint::Timer::default();
                                                    measure.start(
                                                        slint::TimerMode::SingleShot,
                                                        Duration::from_millis(IDLE_MEASURE_MS),
                                                        move || {
                                                            let cpu_end =
                                                                win_metrics::process_cpu_time_us();
                                                            let wall_us = wall_start
                                                                .elapsed()
                                                                .as_micros()
                                                                as f64;
                                                            let delta_cpu_us =
                                                                cpu_end.saturating_sub(cpu_start)
                                                                    as f64;
                                                            let logical_cpus =
                                                                std::thread::available_parallelism()
                                                                    .map(|n| n.get())
                                                                    .unwrap_or(1);
                                                            let idle_single = if wall_us > 0.0 {
                                                                (delta_cpu_us / wall_us) * 100.0
                                                            } else {
                                                                0.0
                                                            };
                                                            let idle_total =
                                                                idle_single / (logical_cpus as f64);

                                                            let st = st_done.borrow();
                                                            let mut sr =
                                                                st.scroll_render_ms.clone();
                                                            sr.sort_by(|a, b| {
                                                                a.partial_cmp(b)
                                                                    .unwrap_or(std::cmp::Ordering::Equal)
                                                            });
                                                            let mut si =
                                                                st.scroll_interval_ms.clone();
                                                            si.sort_by(|a, b| {
                                                                a.partial_cmp(b)
                                                                    .unwrap_or(std::cmp::Ordering::Equal)
                                                            });

                                                            let mut top_spikes =
                                                                st.scroll_spikes.clone();
                                                            top_spikes.sort_by(|a, b| {
                                                                b.total_ms
                                                                    .partial_cmp(&a.total_ms)
                                                                    .unwrap_or(std::cmp::Ordering::Equal)
                                                            });
                                                            top_spikes.truncate(10);

                                                            let res = BenchResult {
                                                                runtime: "rust-slint-wgpu30",
                                                                count: st.count,
                                                                line_charts: st.line_count,
                                                                bar_charts: st.bar_count,
                                                                adapter_name: st
                                                                    .adapter_name
                                                                    .clone(),
                                                                adapter_backend: st
                                                                    .adapter_backend
                                                                    .clone(),
                                                                adapter_device_type: st
                                                                    .adapter_device_type
                                                                    .clone(),
                                                                dpr: st.dpr,
                                                                chart_phys_w: st.chart_phys_w,
                                                                chart_phys_h: st.chart_phys_h,
                                                                logical_cpus,
                                                                startup_to_first_frame_ms: (st
                                                                    .startup_to_first_frame_ms
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                renderer_create_ms: (st
                                                                    .renderer_create_ms
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                line_create_ms: (st.line_create_ms
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                bar_create_ms: (st.bar_create_ms
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                data_upload_ms: (st.data_upload_ms
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                first_render_ms: (st
                                                                    .first_render_ms
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                scroll_frames: st
                                                                    .scroll_render_ms
                                                                    .len(),
                                                                scroll_render_p50_ms: percentile(
                                                                    &sr, 50.0,
                                                                ),
                                                                scroll_render_p99_ms: percentile(
                                                                    &sr, 99.0,
                                                                ),
                                                                scroll_render_max_ms: percentile(
                                                                    &sr, 100.0,
                                                                ),
                                                                scroll_interval_p50_ms: percentile(
                                                                    &si, 50.0,
                                                                ),
                                                                scroll_interval_p99_ms: percentile(
                                                                    &si, 99.0,
                                                                ),
                                                                scroll_interval_max_ms: percentile(
                                                                    &si, 100.0,
                                                                ),
                                                                working_set_mb: mem.working_set_mb,
                                                                peak_working_set_mb: mem
                                                                    .peak_working_set_mb,
                                                                private_bytes_mb: mem
                                                                    .private_bytes_mb,
                                                                gpu_memory_mb: None,
                                                                gpu_memory_note: "unmeasurable in-process without DXGI/perf counters; runner attempts external GPU Process Memory counter".into(),
                                                                idle_cpu_pct_single_core: (idle_single
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                idle_cpu_pct_total: (idle_total
                                                                    * 100.0)
                                                                    .round()
                                                                    / 100.0,
                                                                idle_measure_ms: (wall_us / 1000.0
                                                                    * 10.0)
                                                                    .round()
                                                                    / 10.0,
                                                                pid: std::process::id(),
                                                                note: if st.force_visible_redraw {
                                                                    "Phase 2: shared GPU resources + offscreen culling (visible charts forced dirty every scroll frame)".into()
                                                                } else {
                                                                    "Phase 2: shared GPU resources + dirty-tracking + offscreen culling".into()
                                                                },
                                                                charts_rendered_total: st.rendered_ever.iter().filter(|&&b| b).count(),
                                                                blank_charts: st.rendered_ever.iter().filter(|&&b| !b).count(),
                                                                top_scroll_spikes: top_spikes,
                                                            };
                                                            println!(
                                                                "BENCH_RESULT:{}",
                                                                serde_json::to_string(&res)
                                                                    .unwrap()
                                                            );
                                                            let _ = slint::quit_event_loop();
                                                        },
                                                    );
                                                    st_settle.borrow_mut().idle_timer =
                                                        Some(measure);
                                                },
                                            );
                                            st.settle_timer = Some(settle);
                                        }
                                        return;
                                    }

                                    let max_scroll = ui.get_max_scroll_y().max(0.0);
                                    let t = (st.scroll_idx as f32) / (SCROLL_FRAMES as f32);
                                    // Triangle wave 0 -> 1 -> 0
                                    let wave = if t < 0.5 { t * 2.0 } else { (1.0 - t) * 2.0 };
                                    ui.set_scroll_pos_y(wave * max_scroll);
                                    ui.window().request_redraw();
                                },
                            );
                            st.scroll_timer = Some(timer);
                        }
                    } else if st.is_bench && !st.scroll_done {
                        // Advance one scroll step per actually rendered frame so no rows are skipped.
                        st.scroll_idx += 1;
                    }
                }
                slint::RenderingState::RenderingTeardown => {
                    st_rc.borrow_mut().items.clear();
                }
                _ => {}
            }
        })
        .map_err(|e| format!("Failed to set rendering notifier: {e:?}"))?;

    ui.run()?;
    Ok(())
}
