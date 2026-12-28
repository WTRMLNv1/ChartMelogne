# ChartMelogne Rust

The `chartmelogne-rs` workspace contains ChartMelogne's native Rust implementation,
including core data structures, GPU rendering, a Slint desktop application, and
benchmark tools.

## Workspace Crates

| Crate | Purpose |
| --- | --- |
| `chartmelogne-core` | Candle storage, viewport, axes, padding, markers, indicators, and synthetic data |
| `chartmelogne-render` | `wgpu` 30 and WGSL renderers for charts, bars, lines, volumes, and markers |
| `chartmelogne-slint` | Native desktop UI, loaders, streaming, screenshots, and the `chartmelogne` CLI |
| `chartmelogne-bench` | Performance benchmark executable |

## Development

Run commands from this directory:

```bash
cargo build --workspace
cargo test --workspace
cargo run -p chartmelogne-slint --bin chartmelogne -- --help
```

Release builds use the workspace optimization profile in `Cargo.toml`.

## Desktop App and CLI

Run the native app with synthetic data:

```bash
cargo run -p chartmelogne-slint --bin chartmelogne
```

Load data or generate a screenshot:

```bash
cargo run -p chartmelogne-slint --bin chartmelogne -- SBIN.csv
cargo run -p chartmelogne-slint --bin chartmelogne -- SBIN.csv --screenshot out.png
cargo run -p chartmelogne-slint --bin chartmelogne -- chart.toml
```

Install the CLI binary:

```bash
cargo install chartmelogne-slint
```

## Library Usage

Add the crates needed by the host application:

```toml
[dependencies]
chartmelogne-core = "1.5.0"
chartmelogne-render = "1.5.0"
chartmelogne-slint = "1.5.0"
```

Open a Slint chart with synthetic candles:

```rust
use chartmelogne_core::synthetic::{generate_synthetic_candles, SyntheticDataOptions};
use chartmelogne_slint::{run_chart_app, ChartAppConfig};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let candle_data = generate_synthetic_candles(SyntheticDataOptions {
        count: 10_000,
        ..Default::default()
    });

    run_chart_app(ChartAppConfig {
        candle_data,
        ..Default::default()
    })?;

    Ok(())
}
```

## Documentation

- [Getting started](../docs/getting-started.md)
- [Core API](../docs/core-api.md)
- [Renderer](../docs/render-api.md)
- [Slint integration](../docs/slint-integration.md)
- [Signed bars](../docs/signed-bars.md)
- [Repository overview](../README.md)
