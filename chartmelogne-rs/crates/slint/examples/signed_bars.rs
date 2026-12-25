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

use chartmelogne_slint::{run_bar_chart_app, BarSeries, BarStyle, Padding};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mode = std::env::args().nth(1).unwrap_or_default();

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
        "500" => {
            let values: Vec<f64> = (0..500)
                .map(|i| {
                    if i % 50 == 0 {
                        0.0
                    } else {
                        ((i as f64 * 0.37).sin()) * 1000.0
                    }
                })
                .collect();
            let labels: Vec<String> = (0..500).map(|i| format!("Day {}", i + 1)).collect();
            (BarSeries::new(values, Some(labels))?, true)
        }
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
