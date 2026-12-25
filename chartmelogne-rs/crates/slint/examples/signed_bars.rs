//! Minimal example: standalone signed bar series (PnL per day) embedded as a
//! rectangle inside a Slint window with no pan, zoom, crosshair, axes, or HUD.
//!
//! Run with:
//!   cargo run --manifest-path chartmelogne-rs/Cargo.toml -p chartmelogne-slint --example signed_bars

use chartmelogne_slint::{run_bar_chart_app, BarSeries, BarStyle};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let series = BarSeries::new(
        vec![
            1240.0, -480.0, 860.0, 120.0, -1530.0, 2100.0, 0.0, -290.0, 640.0, 1120.0,
        ],
        Some(vec![
            "Mon", "Tue", "Wed", "Thu", "Fri", "Mon2", "Tue2", "Wed2", "Thu2", "Fri2",
        ]
        .into_iter()
        .map(String::from)
        .collect()),
    )?;

    let style = BarStyle {
        gap_ratio: 0.2,
        show_zero_line: true,
        ..Default::default()
    };

    run_bar_chart_app(series, style)?;
    Ok(())
}
