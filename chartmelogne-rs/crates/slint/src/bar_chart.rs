//! Minimal Slint controller for standalone signed bar series (`BarChartWidget`).

use crate::{rgba_to_slint_color, to_fixed, BarChartWindow, ComponentHandle};
use chartmelogne_core::bar_series::{
    BarBucket, BarBucketValue, BarSeries, BarSeriesError, BarSeriesLayout, BarStyle,
};
use chartmelogne_render::BarRenderer;
use slint::wgpu_30::wgpu;
use std::cell::RefCell;
use std::rc::Rc;

/// Snapshot pushed to Slint whenever the hovered bar changes.
#[derive(Debug, Clone, Default)]
pub struct BarTooltipUiState {
    pub visible: bool,
    pub x: f32,
    pub y: f32,
    pub label: String,
    pub value: String,
    pub color: [f32; 4],
}

const NEUTRAL_TOOLTIP_COLOR: [f32; 4] = [0.820, 0.831, 0.863, 1.0]; // #d1d4dc

struct BarChartState {
    series: BarSeries,
    style: BarStyle,
    background: [f32; 4],
    layout_dirty: bool,
    style_dirty: bool,
    hover_dirty: bool,
    render_dirty: bool,
    hovered_index: Option<usize>,
    last_layout: Option<BarSeriesLayout>,
    last_dpr: f32,
}

/// Handle returned by [`attach_bar_chart`] exposing `set_data` and `set_style` for live updates.
#[derive(Clone)]
pub struct BarChartController {
    state: Rc<RefCell<BarChartState>>,
    request_redraw: Rc<dyn Fn()>,
}

fn format_bar_value(v: f64) -> String {
    if v == 0.0 {
        "0".to_string()
    } else if v > 0.0 {
        format!("+{}", to_fixed(v, 2))
    } else {
        to_fixed(v, 2)
    }
}

fn color_for_value(v: f64, style: &BarStyle) -> [f32; 4] {
    if v > 0.0 {
        style.positive
    } else if v < 0.0 {
        style.negative
    } else {
        style.zero_stub_color
    }
}

/// Format tooltip `(label, value, color)` for a hovered [`BarBucket`].
///
/// - Single-bar buckets use the bar's label (or `""` if none) and formatted value.
/// - Multi-bar buckets show `"{first} – {last}"` when labeled, or `"#{start+1}–{end}"` when unlabeled.
/// - `MinMax` buckets show `"{low} / {high}"` (or one value when `low == high`).
pub fn format_bucket_tooltip(
    series: &BarSeries,
    bucket: &BarBucket,
    style: &BarStyle,
) -> Option<(String, String, [f32; 4])> {
    let label = if bucket.len() <= 1 {
        series.label(bucket.start_index).unwrap_or("").to_string()
    } else {
        let last_idx = bucket.end_index - 1;
        match (series.label(bucket.start_index), series.label(last_idx)) {
            (Some(first), Some(last)) => format!("{first} – {last}"),
            _ => format!("#{}–{}", bucket.start_index + 1, bucket.end_index),
        }
    };

    match bucket.value {
        BarBucketValue::Missing => None,
        BarBucketValue::Single(v) => Some((label, format_bar_value(v), color_for_value(v, style))),
        BarBucketValue::MinMax { low, high } => {
            if (high - low).abs() == 0.0 {
                Some((label, format_bar_value(low), color_for_value(low, style)))
            } else {
                let value = format!("{} / {}", format_bar_value(low), format_bar_value(high));
                let color = if low < 0.0 && high > 0.0 {
                    NEUTRAL_TOOLTIP_COLOR
                } else if high > 0.0 {
                    style.positive
                } else if low < 0.0 {
                    style.negative
                } else {
                    style.zero_stub_color
                };
                Some((label, value, color))
            }
        }
    }
}

impl BarChartController {
    /// Replace the bar series values and optional labels.
    /// Rejects mismatched label lengths without mutating current state.
    pub fn set_data(&self, series: BarSeries) -> Result<(), BarSeriesError> {
        series.validate()?;
        {
            let mut st = self.state.borrow_mut();
            st.series = series;
            st.hovered_index = None;
            st.layout_dirty = true;
            st.hover_dirty = true;
            st.render_dirty = true;
        }
        (self.request_redraw)();
        Ok(())
    }

    /// Update visual styling (colors, gap ratio, padding, tooltip, zero baseline, overflow).
    pub fn set_style(&self, style: BarStyle) {
        {
            let mut st = self.state.borrow_mut();
            let affects_layout = style.padding != st.style.padding
                || style.gap_ratio != st.style.gap_ratio
                || style.overflow != st.style.overflow;
            st.style = style;
            if affects_layout {
                st.hovered_index = None;
                st.layout_dirty = true;
                st.hover_dirty = true;
            }
            if !style.show_tooltip {
                st.hovered_index = None;
                st.hover_dirty = true;
            }
            st.style_dirty = true;
            st.render_dirty = true;
        }
        (self.request_redraw)();
    }

    /// Clone the currently stored [`BarSeries`].
    pub fn series(&self) -> BarSeries {
        self.state.borrow().series.clone()
    }

    /// Return the currently configured [`BarStyle`].
    pub fn style(&self) -> BarStyle {
        self.state.borrow().style
    }

    #[doc(hidden)]
    #[allow(clippy::too_many_arguments)]
    pub fn new_with_window<W>(
        ui: &W,
        initial_series: BarSeries,
        initial_style: BarStyle,
        background: [f32; 4],
        get_size: impl Fn(&W) -> (f32, f32) + 'static,
        set_texture: impl Fn(&W, slint::Image) + 'static,
        set_show_tooltip: impl Fn(&W, bool) + 'static,
        set_tooltip: impl Fn(&W, BarTooltipUiState) + 'static,
    ) -> Result<(Self, Rc<dyn Fn(f32, f32)>, Rc<dyn Fn()>), slint::SetRenderingNotifierError>
    where
        W: ComponentHandle + 'static,
    {
        set_show_tooltip(ui, initial_style.show_tooltip);

        let state = Rc::new(RefCell::new(BarChartState {
            series: initial_series,
            style: initial_style,
            background,
            layout_dirty: true,
            style_dirty: true,
            hover_dirty: true,
            render_dirty: true,
            hovered_index: None,
            last_layout: None,
            last_dpr: 1.0,
        }));
        let renderer_slot: Rc<RefCell<Option<BarRenderer>>> = Rc::new(RefCell::new(None));

        let ui_weak_redraw = ui.as_weak();
        let request_redraw: Rc<dyn Fn()> = Rc::new(move || {
            if let Some(ui) = ui_weak_redraw.upgrade() {
                ui.window().request_redraw();
            }
        });

        let set_tooltip = Rc::new(set_tooltip);
        let set_show_tooltip = Rc::new(set_show_tooltip);

        let on_pointer_moved: Rc<dyn Fn(f32, f32)> = {
            let st_rc = Rc::clone(&state);
            let ui_weak = ui.as_weak();
            let set_tooltip = Rc::clone(&set_tooltip);
            Rc::new(move |x_log: f32, y_log: f32| {
                let Some(ui) = ui_weak.upgrade() else { return };
                let mut st = st_rc.borrow_mut();
                if !st.style.show_tooltip {
                    return;
                }
                let dpr = st.last_dpr.max(0.5);
                let (hit_slot, tooltip_data, widget_w, widget_h) = {
                    let Some(ref layout) = st.last_layout else {
                        return;
                    };
                    let bucket = layout.hit_test_bucket(x_log * dpr, y_log * dpr);
                    let tt = bucket.and_then(|b| format_bucket_tooltip(&st.series, b, &st.style));
                    (
                        bucket.map(|b| b.slot),
                        tt,
                        layout.width_px / dpr,
                        layout.height_px / dpr,
                    )
                };

                let changed = hit_slot != st.hovered_index;
                st.hovered_index = hit_slot;

                if let Some((label, value, color)) = tooltip_data {
                    // Keep tooltip inside widget bounds (logical pixels)
                    let text_chars = label.chars().count() + value.chars().count();
                    let est_w = (28.0_f32 + (text_chars as f32 * 6.5)).max(84.0);
                    let est_h = 26.0_f32;
                    let tx = if x_log + 12.0 + est_w <= widget_w - 4.0 {
                        x_log + 12.0
                    } else {
                        (x_log - 12.0 - est_w).max(4.0)
                    };
                    let ty = (y_log - est_h - 6.0)
                        .max(4.0)
                        .min((widget_h - est_h - 4.0).max(4.0));

                    set_tooltip(
                        &ui,
                        BarTooltipUiState {
                            visible: true,
                            x: tx,
                            y: ty,
                            label,
                            value,
                            color,
                        },
                    );
                } else if changed {
                    set_tooltip(&ui, BarTooltipUiState::default());
                }

                if changed {
                    st.hover_dirty = true;
                    st.render_dirty = true;
                    ui.window().request_redraw();
                }
            })
        };

        let on_pointer_left: Rc<dyn Fn()> = {
            let st_rc = Rc::clone(&state);
            let ui_weak = ui.as_weak();
            let set_tooltip = Rc::clone(&set_tooltip);
            Rc::new(move || {
                let mut st = st_rc.borrow_mut();
                if st.hovered_index.is_some() {
                    st.hovered_index = None;
                    st.hover_dirty = true;
                    st.render_dirty = true;
                    if let Some(ui) = ui_weak.upgrade() {
                        set_tooltip(&ui, BarTooltipUiState::default());
                        ui.window().request_redraw();
                    }
                }
            })
        };

        let st_rc = Rc::clone(&state);
        let r_rc = Rc::clone(&renderer_slot);
        let ui_weak = ui.as_weak();
        let set_tooltip_render = Rc::clone(&set_tooltip);
        let set_show_tooltip_render = Rc::clone(&set_show_tooltip);

        ui.window().set_rendering_notifier(move |render_state, api| {
            let slint::GraphicsAPI::WGPU30 { device, queue, .. } = api else {
                return;
            };

            match render_state {
                slint::RenderingState::RenderingSetup => {
                    let mut renderer =
                        BarRenderer::new(device, queue, wgpu::TextureFormat::Rgba8Unorm);
                    let mut st = st_rc.borrow_mut();
                    renderer.set_style(st.style);
                    renderer.set_background(wgpu::Color {
                        r: st.background[0] as f64,
                        g: st.background[1] as f64,
                        b: st.background[2] as f64,
                        a: st.background[3] as f64,
                    });
                    st.layout_dirty = true;
                    st.style_dirty = false;
                    st.hover_dirty = false;
                    st.render_dirty = true;
                    *r_rc.borrow_mut() = Some(renderer);
                }
                slint::RenderingState::BeforeRendering => {
                    let Some(ui) = ui_weak.upgrade() else { return };
                    let mut r_slot = r_rc.borrow_mut();
                    let Some(renderer) = r_slot.as_mut() else {
                        return;
                    };

                    let dpr = ui.window().scale_factor();
                    let (lw, lh) = get_size(&ui);
                    let phys_w = ((lw.max(1.0) as f64) * dpr as f64).round() as u32;
                    let phys_h = ((lh.max(1.0) as f64) * dpr as f64).round() as u32;

                    let mut st = st_rc.borrow_mut();
                    let dpr_changed = (st.last_dpr - dpr).abs() > 1e-4;
                    st.last_dpr = dpr;
                    renderer.set_dpr(dpr);

                    if st.style_dirty {
                        renderer.set_style(st.style);
                        set_show_tooltip_render(&ui, st.style.show_tooltip);
                        if !st.style.show_tooltip {
                            set_tooltip_render(&ui, BarTooltipUiState::default());
                        }
                        st.style_dirty = false;
                        st.render_dirty = true;
                    }

                    let resized = renderer.plot_width() != phys_w || renderer.plot_height() != phys_h;
                    if resized {
                        renderer.resize(phys_w, phys_h);
                        if let Ok(img) = slint::Image::try_from(renderer.texture().clone()) {
                            set_texture(&ui, img);
                        }
                        st.render_dirty = true;
                    }

                    // Recompute buckets + layout ONLY when data, width, DPR, or layout options change (never on hover).
                    if st.layout_dirty || resized || dpr_changed {
                        let layout = st.series.compute_layout_at_dpr(
                            phys_w as f32,
                            phys_h as f32,
                            dpr,
                            &st.style,
                        );
                        renderer.set_buckets(&layout.buckets);
                        st.last_layout = Some(layout);
                        st.layout_dirty = false;
                        st.render_dirty = true;
                        set_tooltip_render(&ui, BarTooltipUiState::default());
                    }

                    if st.hover_dirty {
                        renderer.set_hovered_index(st.hovered_index);
                        st.hover_dirty = false;
                        st.render_dirty = true;
                    }

                    if st.render_dirty {
                        let mut encoder =
                            device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                                label: Some("Signed Bar Frame Encoder"),
                            });
                        renderer.render(&mut encoder);
                        queue.submit(Some(encoder.finish()));
                        st.render_dirty = false;
                    }
                }
                slint::RenderingState::RenderingTeardown => {
                    *r_rc.borrow_mut() = None;
                }
                _ => {}
            }
        })?;

        Ok((
            Self {
                state,
                request_redraw,
            },
            on_pointer_moved,
            on_pointer_left,
        ))
    }
}

/// Attach a [`BarRenderer`] and optional hover tooltip to a [`BarChartWindow`].
pub fn attach_bar_chart(
    ui: &BarChartWindow,
    series: BarSeries,
    style: BarStyle,
) -> Result<BarChartController, slint::PlatformError> {
    let background = [0.0745, 0.0902, 0.1333, 1.0];
    ui.set_bar_background(rgba_to_slint_color(background));
    let (controller, on_move, on_leave) = BarChartController::new_with_window(
        ui,
        series,
        style,
        background,
        |w| (w.get_bar_plot_width(), w.get_bar_plot_height()),
        |w, img| w.set_bar_texture(img),
        |w, show| w.set_bar_show_tooltip(show),
        |w, tt| {
            w.set_bar_tooltip_visible(tt.visible);
            if tt.visible {
                w.set_bar_tooltip_x(tt.x);
                w.set_bar_tooltip_y(tt.y);
                w.set_bar_tooltip_label(tt.label.into());
                w.set_bar_tooltip_value(tt.value.into());
                w.set_bar_tooltip_value_color(rgba_to_slint_color(tt.color));
            }
        },
    )
    .map_err(|e| slint::PlatformError::from(format!("Failed to attach bar renderer: {e:?}")))?;

    ui.on_bar_pointer_moved(move |x, y| on_move(x, y));
    ui.on_bar_pointer_left(move || on_leave());

    Ok(controller)
}

/// Launch the minimal [`BarChartWindow`] with a signed bar series inside a rectangle.
pub fn run_bar_chart_app(
    series: BarSeries,
    style: BarStyle,
) -> Result<(), slint::PlatformError> {
    let ui = BarChartWindow::new()?;
    let _controller = attach_bar_chart(&ui, series, style)?;
    ui.run()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bucket_tooltip_formats_labeled_and_unlabeled_buckets() {
        let style = BarStyle::default();
        let unlabeled = BarSeries::new(vec![1.0; 100], None).unwrap();
        let b_unlabeled = BarBucket {
            slot: 16,
            start_index: 80,
            end_index: 85,
            value: BarBucketValue::Single(123.4),
        };
        let (lbl, val, col) = format_bucket_tooltip(&unlabeled, &b_unlabeled, &style).unwrap();
        assert_eq!(lbl, "#81–85");
        assert_eq!(val, "+123.40");
        assert_eq!(col, style.positive);

        let labels: Vec<String> = (1..=100).map(|i| format!("Day {i}")).collect();
        let labeled = BarSeries::new(vec![1.0; 100], Some(labels)).unwrap();
        let b_minmax = BarBucket {
            slot: 16,
            start_index: 80,
            end_index: 85,
            value: BarBucketValue::MinMax {
                low: -40.5,
                high: 90.0,
            },
        };
        let (lbl, val, col) = format_bucket_tooltip(&labeled, &b_minmax, &style).unwrap();
        assert_eq!(lbl, "Day 81 – Day 85");
        assert_eq!(val, "-40.50 / +90.00");
        assert_eq!(col, NEUTRAL_TOOLTIP_COLOR);

        let b_missing = BarBucket {
            slot: 0,
            start_index: 0,
            end_index: 5,
            value: BarBucketValue::Missing,
        };
        assert!(format_bucket_tooltip(&labeled, &b_missing, &style).is_none());

        // Single unbucketed bar keeps existing label behavior (empty string when unlabeled)
        let b_single = BarBucket {
            slot: 0,
            start_index: 0,
            end_index: 1,
            value: BarBucketValue::Single(-12.0),
        };
        let (lbl, val, col) = format_bucket_tooltip(&unlabeled, &b_single, &style).unwrap();
        assert_eq!(lbl, "");
        assert_eq!(val, "-12.00");
        assert_eq!(col, style.negative);
    }
}
