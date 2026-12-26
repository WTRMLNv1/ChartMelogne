//! Minimal example: standalone signed bar series (PnL per day) embedded as a
//! rectangle inside a Slint window with configurable padding, 2px grey zero stubs,
//! hover highlight, and toggleable tooltip (no pan, zoom, crosshair, axes, or HUD).
//!
//! Run with:
//!   cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars
//!   cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- neg
//!   cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- one
//!   cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- 500
//!   cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars -- no-tooltip

use chartmelogne_core::synthetic::Mulberry32;
use chartmelogne_slint::{
    rgba_to_slint_color, run_bar_chart_app, AggregateFn, BarChartController, BarSeries, BarStyle,
    ComponentHandle, Overflow, Padding,
};

slint::slint! {
    import { BarChartWidget } from "ui/bar_widget.slint";

    export component SignedBarsOverflowDemo inherits Window {
        title: "ChartMelogne - Signed Bars (500 values)";
        width: 640px;
        height: 400px;
        background: #0d1117;

        in-out property <image> bar_texture <=> bars.bar_texture;
        in-out property <color> bar_background <=> bars.background_color;
        in-out property <bool> bar_show_tooltip <=> bars.show_tooltip;
        in-out property <bool> bar_tooltip_visible <=> bars.tooltip_visible;
        in-out property <length> bar_tooltip_x <=> bars.tooltip_x;
        in-out property <length> bar_tooltip_y <=> bars.tooltip_y;
        in-out property <string> bar_tooltip_label <=> bars.tooltip_label;
        in-out property <string> bar_tooltip_value <=> bars.tooltip_value;
        in-out property <color> bar_tooltip_value_color <=> bars.tooltip_value_color;
        out property <length> bar_plot_width <=> bars.plot_width;
        out property <length> bar_plot_height <=> bars.plot_height;

        in-out property <string> overflow_mode: "minmax";

        callback bar_pointer_moved(length, length);
        callback bar_pointer_left();
        callback select_overflow_mode(string);

        VerticalLayout {
            alignment: center;
            spacing: 12px;

            HorizontalLayout {
                alignment: center;
                spacing: 6px;

                Text {
                    text: "Overflow:";
                    color: #8c94a6;
                    font-size: 11px;
                    font-weight: 600;
                    vertical-alignment: center;
                }

                for opt in [
                    { id: "minmax", label: "MinMax" },
                    { id: "sum", label: "Aggregate: Sum" },
                    { id: "mean", label: "Mean" },
                    { id: "last", label: "Last" },
                ] : Rectangle {
                    height: 24px;
                    width: btn_text.preferred-width + 18px;
                    border-radius: 4px;
                    background: root.overflow_mode == opt.id ? #2962ff : #21262d;
                    border-width: 1px;
                    border-color: root.overflow_mode == opt.id ? #3b82f6 : #30363d;

                    btn_text := Text {
                        text: opt.label;
                        color: #ffffff;
                        font-size: 11px;
                        font-weight: 600;
                        horizontal-alignment: center;
                        vertical-alignment: center;
                    }

                    TouchArea {
                        mouse-cursor: pointer;
                        clicked => {
                            root.overflow_mode = opt.id;
                            root.select_overflow_mode(opt.id);
                        }
                    }
                }
            }

            HorizontalLayout {
                alignment: center;

                Rectangle {
                    width: 460px;
                    height: 220px;
                    clip: true;
                    border-radius: 8px;
                    border-width: 1px;
                    border-color: #30363d;

                    bars := BarChartWidget {
                        width: 100%;
                        height: 100%;
                        pointer_moved(x, y) => { root.bar_pointer_moved(x, y); }
                        pointer_left() => { root.bar_pointer_left(); }
                    }
                }
            }
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mode = std::env::args().nth(1).unwrap_or_default();

    if mode == "500" {
        let series = seeded_500_series()?;
        let style = BarStyle {
            gap_ratio: 0.2,
            show_zero_line: true,
            show_tooltip: true,
            padding: Padding::all(8.0),
            overflow: Overflow::MinMax,
            ..Default::default()
        };
        let ui = SignedBarsOverflowDemo::new()?;
        let background = [0.0745, 0.0902, 0.1333, 1.0];
        ui.set_bar_background(rgba_to_slint_color(background));

        let (controller, on_move, on_leave) = BarChartController::new_with_window(
            &ui,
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
        .map_err(|e| format!("Failed to attach bar renderer: {e:?}"))?;

        ui.on_bar_pointer_moved(move |x, y| on_move(x, y));
        ui.on_bar_pointer_left(move || on_leave());
        ui.on_select_overflow_mode(move |opt| {
            let mut next_style = controller.style();
            next_style.overflow = match opt.as_str() {
                "sum" => Overflow::aggregate(AggregateFn::Sum),
                "mean" => Overflow::aggregate(AggregateFn::Mean),
                "last" => Overflow::aggregate(AggregateFn::Last),
                _ => Overflow::MinMax,
            };
            controller.set_style(next_style);
        });

        ui.run()?;
        return Ok(());
    }

    let (series, show_tooltip) = match mode.as_str() {
        "neg" => (
            BarSeries::new(
                vec![-120.0, -480.0, -90.0, -1530.0, -640.0, -290.0, 0.0, -820.0],
                Some(
                    vec!["D1", "D2", "D3", "D4", "D5", "D6", "Flat", "D8"]
                        .into_iter()
                        .map(String::from)
                        .collect(),
                ),
            )?,
            true,
        ),
        "one" => (
            BarSeries::new(vec![1240.0], Some(vec!["Only Day".into()]))?,
            true,
        ),
        "no-tooltip" => (default_series()?, false),
        _ => (default_series()?, true),
    };

    let style = BarStyle {
        gap_ratio: 0.2,
        show_zero_line: true,
        show_tooltip,
        padding: Padding::all(8.0),
        ..Default::default()
    };

    run_bar_chart_app(series, style)?;
    Ok(())
}

fn seeded_500_series() -> Result<BarSeries, Box<dyn std::error::Error>> {
    let mut rng = Mulberry32::new(42);
    let values: Vec<f64> = (0..500)
        .map(|i| {
            if i == 120 || i == 370 {
                0.0
            } else if i == 250 {
                f64::NAN
            } else {
                (rng.next_f64() * 2.0 - 1.0) * 1000.0
            }
        })
        .collect();
    let labels: Vec<String> = (0..500).map(|i| format!("Day {}", i + 1)).collect();
    Ok(BarSeries::new(values, Some(labels))?)
}

fn default_series() -> Result<BarSeries, Box<dyn std::error::Error>> {
    Ok(BarSeries::new(
        vec![
            1240.0, -480.0, 860.0, 120.0, -1530.0, 2100.0, 0.0, f64::NAN, -290.0, 640.0, 1120.0,
        ],
        Some(
            vec![
                "Mon", "Tue", "Wed", "Thu", "Fri", "Mon2", "Flat", "Missing", "Wed2", "Thu2",
                "Fri2",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
        ),
    )?)
}
