# ChartMelogne Web

The `web` package provides the browser and Node.js implementation of ChartMelogne.
It is published as `@wtrmlnv1/chartmln` and uses WebGL2 for chart series and Canvas2D
for axes and overlays.

## Features

- Candlestick, line, area, volume, indicator, and marker rendering
- Pan, zoom, crosshair, OHLCV readouts, and theme switching
- Standalone signed bar charts with overflow aggregation
- CSV, raw binary, TOML, and NDJSON data parsers
- Browser chart API and a Node.js `chartmln` CLI
- Synthetic candle and indicator helpers

## Development

Run commands from the repository root:

```bash
npm install
npm run build
npm test
```

Or work within this package:

```bash
cd web
npm install
npm run build
npm test
```

The build compiles `src/` into `dist/`. The test script type-checks the package and
runs the generated Node test files.

## Package Usage

```bash
npm install @wtrmlnv1/chartmln
```

```typescript
import { createChart, darkTheme, generateSyntheticCandles } from '@wtrmlnv1/chartmln';

const container = document.getElementById('chart') as HTMLElement;
const chart = createChart(container, { theme: darkTheme });
const candles = chart.addCandles({ capacity: 500_000 });

candles.setData(generateSyntheticCandles({ count: 10_000 }));
```

For signed bar charts:

```typescript
import { createBarChart } from '@wtrmlnv1/chartmln';

const bars = createBarChart(document.getElementById('pnl') as HTMLCanvasElement);
bars.resize(460, 220);
bars.setData({
  values: [1240, -480, 0, 2100],
  labels: ['Mon', 'Tue', 'Wed', 'Thu'],
});
```

## Layout

- `src/chart.ts` - chart lifecycle and public chart controller
- `src/series/` - candle and overlay series
- `src/render/` - WebGL2 and Canvas2D renderers
- `src/data/` - stores, loaders, synthetic data, and stream parsing
- `src/axis/` - price and time axes
- `src/viewport/` - pan and zoom state
- `src/bar-series.ts` - standalone signed bar charts
- `src/cli.ts` - Node.js CLI entry point

## Documentation

- [Getting started](../docs/getting-started.md)
- [Web API](../docs/web-api.md)
- [Signed bars](../docs/signed-bars.md)
- [Repository overview](../README.md)
