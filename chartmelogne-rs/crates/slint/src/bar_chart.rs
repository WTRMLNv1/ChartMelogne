//! Minimal Slint controller for standalone signed bar series (`BarChartWidget`).

use crate::{rgba_to_slint_color, BarChartWindow, ComponentHandle};
use chartmelogne_core::bar_series::{BarSeries, BarSeriesError, BarStyle};
use chartmelogne_render::BarRenderer;
use slint::wgpu_30::wgpu;
use std::cell::RefCell;
use std::rc::Rc;

struct BarChartState {
    series: BarSeries,
    style: BarStyle,
    background: [f32; 4],
    data_dirty: bool,
    style_dirty: bool,
    render_dirty: bool,
}

/// Handle returned by [`attach_bar_chart`] / [`attach_bar_chart_controller!`]
/// exposing `set_data` and `set_style` for live updates.
#[derive(Clone)]
pub struct BarChartController {
    state: Rc<RefCell<BarChartState>>,
    request_redraw: Rc<dyn Fn()>,
}

impl BarChartController {
    /// Replace the bar series values and optional labels.
    /// Rejects mismatched label lengths without mutating current state.
    pub fn set_data(&self, series: BarSeries) -> Result<(), BarSeriesError> {
        series.validate()?;
        {
            let mut st = self.state.borrow_mut();
            st.series = series;
            st.data_dirty = true;
            st.render_dirty = true;
        }
        (self.request_redraw)();
        Ok(())
    }

    /// Update visual styling (positive/negative colors, gap ratio, zero baseline).
    pub fn set_style(&self, style: BarStyle) {
        {
            let mut st = self.state.borrow_mut();
            st.style = style;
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
    pub fn new_with_window<W>(
        ui: &W,
        initial_series: BarSeries,
        initial_style: BarStyle,
        background: [f32; 4],
        get_size: impl Fn(&W) -> (f32, f32) + 'static,
        set_texture: impl Fn(&W, slint::Image) + 'static,
    ) -> Result<Self, slint::SetRenderingNotifierError>
    where
        W: ComponentHandle + 'static,
    {
        let state = Rc::new(RefCell::new(BarChartState {
            series: initial_series,
            style: initial_style,
            background,
            data_dirty: true,
            style_dirty: true,
            render_dirty: true,
        }));
        let renderer_slot: Rc<RefCell<Option<BarRenderer>>> = Rc::new(RefCell::new(None));

        let ui_weak_redraw = ui.as_weak();
        let request_redraw: Rc<dyn Fn()> = Rc::new(move || {
            if let Some(ui) = ui_weak_redraw.upgrade() {
                ui.window().request_redraw();
            }
        });

        let st_rc = Rc::clone(&state);
        let r_rc = Rc::clone(&renderer_slot);
        let ui_weak = ui.as_weak();

        ui.window().set_rendering_notifier(move |render_state, api| {
            let slint::GraphicsAPI::WGPU30 { device, queue, .. } = api else {
                return;
            };

            match render_state {
                slint::RenderingState::RenderingSetup => {
                    let mut renderer =
                        BarRenderer::new(device, queue, wgpu::TextureFormat::Rgba8Unorm);
                    let mut st = st_rc.borrow_mut();
                    renderer.set_data(&st.series);
                    renderer.set_style(st.style);
                    renderer.set_background(wgpu::Color {
                        r: st.background[0] as f64,
                        g: st.background[1] as f64,
                        b: st.background[2] as f64,
                        a: st.background[3] as f64,
                    });
                    st.data_dirty = false;
                    st.style_dirty = false;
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
                    if st.data_dirty {
                        renderer.set_data(&st.series);
                        st.data_dirty = false;
                        st.render_dirty = true;
                    }
                    if st.style_dirty {
                        renderer.set_style(st.style);
                        st.style_dirty = false;
                        st.render_dirty = true;
                    }

                    if renderer.plot_width() != phys_w || renderer.plot_height() != phys_h {
                        renderer.resize(phys_w, phys_h);
                        if let Ok(img) = slint::Image::try_from(renderer.texture().clone()) {
                            set_texture(&ui, img);
                        }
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

        Ok(Self {
            state,
            request_redraw,
        })
    }
}

/// Attach a [`BarRenderer`] to a [`BarChartWindow`], returning a [`BarChartController`].
pub fn attach_bar_chart(
    ui: &BarChartWindow,
    series: BarSeries,
    style: BarStyle,
) -> Result<BarChartController, slint::PlatformError> {
    let background = [0.0745, 0.0902, 0.1333, 1.0];
    ui.set_bar_background(rgba_to_slint_color(background));
    BarChartController::new_with_window(
        ui,
        series,
        style,
        background,
        |w| (w.get_bar_plot_width(), w.get_bar_plot_height()),
        |w, img| w.set_bar_texture(img),
    )
    .map_err(|e| slint::PlatformError::from(format!("Failed to attach bar renderer: {e:?}")))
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
