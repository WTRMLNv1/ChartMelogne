#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { CandleStore, validateCandleData } from './data/candle-store.js';
import {
  algoPaletteColor,
  applyStreamEvent,
  parseCandlesCsv,
  parseManifestToml,
  parseMarkersCsv,
  parseNdjsonLine,
  parseSeriesCsv,
  parseSeriesSpec,
  type SeriesKind,
  type SeriesPane,
  type SeriesSpec,
} from './data/loaders.js';
import type { CandleData, ChartType } from './types.js';

export const EXIT_OK = 0;
export const EXIT_BAD_ARGS = 2;
export const EXIT_BAD_DATA = 3;
export const EXIT_GPU_FAILED = 4;

export type InputSource =
  | { kind: 'stdin' }
  | { kind: 'manifest'; path: string }
  | { kind: 'candles'; path: string };

export interface CliArgs {
  input: InputSource;
  markers: string[];
  series: SeriesSpec[];
  backend: 'auto' | 'dx12' | 'vulkan';
  title?: string;
  screenshot?: string;
  symbol?: string;
  quiet: boolean;
  chartType?: ChartType;
  showVolume?: boolean;
  showIndicators?: boolean;
  showCrosshair?: boolean;
  showAxes?: boolean;
  allowZoom?: boolean;
  allowPan?: boolean;
  bars?: number;
  from?: number;
}

export function parseCliArgs(argv: string[]): CliArgs | null {
  let positional: string | null = null;
  const markers: string[] = [];
  const series: SeriesSpec[] = [];
  let backend: 'auto' | 'dx12' | 'vulkan' = 'auto';
  let title: string | undefined;
  let screenshot: string | undefined;
  let symbol: string | undefined;
  let quiet = false;
  let chartType: ChartType | undefined;
  let showVolume: boolean | undefined;
  let showIndicators: boolean | undefined;
  let showCrosshair: boolean | undefined;
  let showAxes: boolean | undefined;
  let allowZoom: boolean | undefined;
  let allowPan: boolean | undefined;
  let bars: number | undefined;
  let from: number | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return null;
    if (arg === '-') {
      if (positional !== null) {
        throw new Error("Unexpected extra positional argument '-'");
      }
      positional = '-';
      continue;
    }
    if (arg === '--quiet' || arg === '-q') {
      quiet = true;
      continue;
    }
    if (arg === '--markers') {
      const val = argv[++i];
      if (!val) throw new Error('--markers requires a file path');
      markers.push(val);
      continue;
    }
    if (arg.startsWith('--markers=')) {
      const val = arg.slice('--markers='.length);
      if (!val) throw new Error('--markers requires a file path');
      markers.push(val);
      continue;
    }
    if (arg === '--series') {
      const val = argv[++i];
      if (!val) throw new Error('--series requires a spec');
      series.push(parseSeriesSpec(val));
      continue;
    }
    if (arg.startsWith('--series=')) {
      series.push(parseSeriesSpec(arg.slice('--series='.length)));
      continue;
    }
    if (arg === '--backend') {
      const val = argv[++i]?.toLowerCase();
      if (val !== 'dx12' && val !== 'vulkan') {
        throw new Error(`Invalid --backend '${val ?? ''}', expected 'dx12' or 'vulkan'`);
      }
      backend = val;
      continue;
    }
    if (arg.startsWith('--backend=')) {
      const val = arg.slice('--backend='.length).toLowerCase();
      if (val !== 'dx12' && val !== 'vulkan') {
        throw new Error(`Invalid --backend '${val}', expected 'dx12' or 'vulkan'`);
      }
      backend = val;
      continue;
    }
    if (arg === '--title') {
      const val = argv[++i];
      if (val === undefined) throw new Error('--title requires a string');
      title = val;
      continue;
    }
    if (arg.startsWith('--title=')) {
      title = arg.slice('--title='.length);
      continue;
    }
    if (arg === '--screenshot') {
      const val = argv[++i];
      if (!val) throw new Error('--screenshot requires an output PNG path');
      screenshot = val;
      continue;
    }
    if (arg.startsWith('--screenshot=')) {
      const val = arg.slice('--screenshot='.length);
      if (!val) throw new Error('--screenshot requires an output PNG path');
      screenshot = val;
      continue;
    }
    if (arg === '--symbol') {
      const val = argv[++i];
      if (val === undefined) throw new Error('--symbol requires a name');
      symbol = val;
      continue;
    }
    if (arg.startsWith('--symbol=')) {
      symbol = arg.slice('--symbol='.length);
      continue;
    }
    if (arg === '--chart-type' || arg === '--type') {
      const val = argv[++i]?.toLowerCase();
      if (val === 'candlestick' || val === 'line' || val === 'area' || val === 'none') {
        chartType = val;
      } else {
        throw new Error(`Unknown chart type '${val ?? ''}'`);
      }
      continue;
    }
    if (arg === '--candlestick' || arg === '--candles') {
      chartType = 'candlestick';
      continue;
    }
    if (arg === '--line') {
      chartType = 'line';
      continue;
    }
    if (arg === '--area') {
      chartType = 'area';
      continue;
    }
    if (arg === '--show-volume' || arg === '--volume') {
      showVolume = true;
      continue;
    }
    if (arg === '--no-volume' || arg === '--hide-volume') {
      showVolume = false;
      continue;
    }
    if (arg === '--show-indicators' || arg === '--indicators') {
      showIndicators = true;
      continue;
    }
    if (arg === '--no-indicators') {
      showIndicators = false;
      continue;
    }
    if (arg === '--show-crosshair' || arg === '--crosshair') {
      showCrosshair = true;
      continue;
    }
    if (arg === '--no-crosshair' || arg === '--hide-crosshair') {
      showCrosshair = false;
      continue;
    }
    if (arg === '--show-axes' || arg === '--axes') {
      showAxes = true;
      continue;
    }
    if (arg === '--no-axes' || arg === '--hide-axes') {
      showAxes = false;
      continue;
    }
    if (arg === '--allow-zoom' || arg === '--zoom') {
      allowZoom = true;
      continue;
    }
    if (arg === '--no-zoom' || arg === '--disable-zoom') {
      allowZoom = false;
      continue;
    }
    if (arg === '--allow-pan' || arg === '--pan') {
      allowPan = true;
      continue;
    }
    if (arg === '--no-pan' || arg === '--disable-pan') {
      allowPan = false;
      continue;
    }
    if (arg === '--bars' || arg === '--visible-bars') {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error('--bars requires a positive number');
      }
      bars = n;
      continue;
    }
    if (arg === '--from') {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error('--from requires a non-negative number');
      }
      from = n;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unrecognized flag '${arg}'. Use --help for usage.`);
    }
    if (positional !== null) {
      throw new Error(
        `Unexpected extra positional argument '${arg}'. Only one candles/manifest input is allowed.`,
      );
    }
    positional = arg;
  }

  if (positional === null) {
    throw new Error(
      "Missing input argument (<candles.csv>, <manifest.toml>, or '-'). Use --help for usage.",
    );
  }

  const input: InputSource =
    positional === '-'
      ? { kind: 'stdin' }
      : positional.toLowerCase().endsWith('.toml')
        ? { kind: 'manifest', path: positional }
        : { kind: 'candles', path: positional };

  return {
    input,
    markers,
    series,
    backend,
    title,
    screenshot,
    symbol,
    quiet,
    chartType,
    showVolume,
    showIndicators,
    showCrosshair,
    showAxes,
    allowZoom,
    allowPan,
    bars,
    from,
  };
}

function printHelp(): void {
  console.log(`ChartMelogne Web/Node CLI (chartmln)

USAGE:
    chartmln <candles> [--markers <file>] [--series <file>[:opts]]... [FLAGS]
    chartmln <manifest.toml> [FLAGS]
    chartmln - [FLAGS]                    Read live NDJSON stream from stdin`);
}

function warn(quiet: boolean, msg: string): void {
  if (!quiet) {
    console.error(`warning: ${msg}`);
  }
}

function fail(code: number, msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(code);
}

async function runCli(): Promise<void> {
  let args: CliArgs | null;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    fail(EXIT_BAD_ARGS, (e as Error).message);
  }

  if (args === null) {
    printHelp();
    process.exit(EXIT_OK);
  }

  const onWarn = (msg: string) => warn(args.quiet, msg);

  if (args.input.kind === 'stdin') {
    if (args.screenshot) {
      fail(EXIT_BAD_ARGS, "--screenshot cannot be used with stdin '-' stream");
    }
    const store = new CandleStore(1024, 330);
    const rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    });
    let row = 0;
    for await (const line of rl) {
      row++;
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const ev = parseNdjsonLine(trimmed);
        applyStreamEvent(store, ev, onWarn);
      } catch (e) {
        onWarn(`stdin row ${row}: ${(e as Error).message}`);
      }
    }
    if (store.count === 0) {
      fail(EXIT_BAD_DATA, 'stdin closed without receiving any candle data');
    }
    fail(
      EXIT_GPU_FAILED,
      'Node CLI validated stream data, but WebGL2 rendering requires a browser or native chartmelogne.exe',
    );
  }

  let candlesPath: string;
  let markerPaths = args.markers.slice();
  let seriesSpecs = args.series.slice();

  if (args.input.kind === 'manifest') {
    try {
      const raw = fs.readFileSync(args.input.path, 'utf8');
      const m = parseManifestToml(raw);
      const baseDir = path.dirname(args.input.path);
      const resolve = (p: string) => (path.isAbsolute(p) ? p : path.join(baseDir, p));
      candlesPath = resolve(m.candles.path);
      if (markerPaths.length === 0) {
        markerPaths = m.markers.map((mk) => resolve(mk.path));
      }
      if (seriesSpecs.length === 0) {
        seriesSpecs = m.series.map((s) => ({
          path: resolve(s.path),
          pane: (s.pane?.toLowerCase() === 'pane' ? 'pane' : 'overlay') as SeriesPane,
          color: algoPaletteColor(s.color ?? 'blue'),
          colorName: (s.color ?? 'blue').toLowerCase(),
          kind: ((s.kind?.toLowerCase() as SeriesKind) || 'line'),
          column: s.column,
        }));
      }
    } catch (e) {
      fail(EXIT_BAD_DATA, `${args.input.path}: ${(e as Error).message}`);
    }
  } else {
    candlesPath = args.input.path;
  }

  let candleData: CandleData;
  try {
    const bytes = fs.readFileSync(candlesPath);
    candleData = parseCandlesCsv(bytes, onWarn, candlesPath);
  } catch (e) {
    fail(EXIT_BAD_DATA, (e as Error).message);
  }

  const valErr = validateCandleData(candleData, candleData.time.length);
  if (valErr) {
    fail(EXIT_BAD_DATA, `Candle validation failed at bar ${valErr.index}: ${valErr.reason}`);
  }

  const store = new CandleStore(candleData.time.length, 330);
  store.setData(candleData);

  for (const mp of markerPaths) {
    try {
      const bytes = fs.readFileSync(mp);
      const ms = parseMarkersCsv(bytes, store, onWarn, mp);
      store.setMarkers([...store.markers, ...ms]);
    } catch (e) {
      fail(EXIT_BAD_DATA, (e as Error).message);
    }
  }

  for (const sp of seriesSpecs) {
    try {
      const bytes = fs.readFileSync(sp.path);
      const ind = parseSeriesCsv(bytes, sp, store, onWarn);
      store.addIndicator(ind);
    } catch (e) {
      fail(EXIT_BAD_DATA, (e as Error).message);
    }
  }

  fail(
    EXIT_GPU_FAILED,
    'Node CLI validated input data, but WebGL2 window/screenshot rendering requires a browser or native chartmelogne.exe',
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  void runCli();
}
