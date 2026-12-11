import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCliArgs } from '../cli.js';
import { CandleStore } from './candle-store.js';
import {
  algoPaletteColor,
  applyStreamEvent,
  parseCandlesCsv,
  parseManifestToml,
  parseMarkersCsv,
  parseNdjsonLine,
  parseRawBinaryCandles,
  parseSeriesCsv,
  parseSeriesSpec,
  parseTimestampMs,
  RAW_MAGIC,
} from './loaders.js';

describe('TS Parity Loaders & CLI', () => {
  it('parses CLI args, series options, and AlgoMLN palette', () => {
    const args = parseCliArgs([
      'SBIN.csv',
      '--markers',
      'trades.csv',
      '--series',
      'C:\\data\\ema20.csv:overlay,color=blue,kind=line,column=ema',
      '--backend',
      'vulkan',
      '--title',
      'SBIN 1m',
      '--screenshot',
      'out.png',
      '--symbol',
      'SBIN',
      '--quiet',
    ]);
    assert.ok(args);
    assert.deepEqual(args.input, { kind: 'candles', path: 'SBIN.csv' });
    assert.deepEqual(args.markers, ['trades.csv']);
    assert.equal(args.series.length, 1);
    assert.equal(args.series[0].path, 'C:\\data\\ema20.csv');
    assert.equal(args.series[0].pane, 'overlay');
    assert.equal(args.series[0].kind, 'line');
    assert.equal(args.series[0].column, 'ema');
    assert.equal(args.backend, 'vulkan');
    assert.equal(args.title, 'SBIN 1m');
    assert.equal(args.screenshot, 'out.png');
    assert.equal(args.symbol, 'SBIN');
    assert.equal(args.quiet, true);

    assert.deepEqual(parseCliArgs(['run.toml'])?.input, {
      kind: 'manifest',
      path: 'run.toml',
    });
    assert.deepEqual(parseCliArgs(['-'])?.input, { kind: 'stdin' });
    assert.throws(() => parseCliArgs(['--quiet']));
    assert.throws(() => parseSeriesSpec('ema.csv:color=purple'));

    for (const c of ['grey', 'green', 'red', 'yellow', 'blue']) {
      assert.equal(algoPaletteColor(c).length, 4);
    }
  });

  it('normalizes epoch s, epoch ms, and ISO-8601 timestamps', () => {
    assert.equal(parseTimestampMs('1700000000'), 1_700_000_000_000);
    assert.equal(parseTimestampMs('1700000000123'), 1_700_000_000_123);
    assert.equal(parseTimestampMs('2024-01-01T00:00:00Z'), 1_704_067_200_000);
    assert.equal(
      parseTimestampMs('2024-01-01T05:30:00+05:30'),
      1_704_067_200_000,
    );
  });

  it('sorts, deduplicates, and validates CSV candles', () => {
    const warnings: string[] = [];
    const data = parseCandlesCsv(
      'Time,Open,HIGH,low,Close\n' +
        '1700000120,102,105,101,104\n' +
        '1700000060,100,102,99,101\n' +
        '1700000060,100,103,99,102\n',
      (w) => warnings.push(w),
      'candles.csv',
    );
    assert.equal(data.time.length, 2);
    assert.equal(data.time[0], 1_700_000_060_000);
    assert.equal(data.close[0], 102);
    assert.equal(data.time[1], 1_700_000_120_000);
    assert.deepEqual(Array.from(data.volume), [0, 0]);
    assert.equal(warnings.length, 2);

    assert.throws(
      () =>
        parseCandlesCsv(
          'time,open,high,low,close\n1700000000,100,95,90,92\n',
          undefined,
          'bad.csv',
        ),
      /row 2/,
    );
  });

  it('parses CMLN raw binary candles', () => {
    const buf = new ArrayBuffer(24 + 2 * (8 + 16 + 4));
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    for (let i = 0; i < 4; i++) bytes[i] = RAW_MAGIC.charCodeAt(i);
    view.setUint32(4, 1, true);
    view.setBigUint64(8, 2n, true);
    bytes[16] = 1;

    let off = 24;
    view.setBigInt64(off, 1_700_000_000_000n, true);
    off += 8;
    view.setBigInt64(off, 1_700_000_060_000n, true);
    off += 8;
    for (const v of [100, 101, 105, 106, 99, 100, 101, 104]) {
      view.setFloat32(off, v, true);
      off += 4;
    }
    view.setUint32(off, 500, true);
    off += 4;
    view.setUint32(off, 800, true);

    const data = parseRawBinaryCandles(bytes);
    assert.equal(data.time.length, 2);
    assert.deepEqual(Array.from(data.open), [100, 101]);
    assert.deepEqual(Array.from(data.volume), [500, 800]);
  });

  it('parses markers, series, and TOML manifest', () => {
    const data = parseCandlesCsv(
      'time,open,high,low,close,volume\n' +
        '1700000000,100,102,99,101,1000\n' +
        '1700000060,101,104,100,103,1200\n' +
        '1700000120,103,105,102,104,900\n',
    );
    const store = new CandleStore(3, 330);
    store.setData(data);

    const markerWarnings: string[] = [];
    const markers = parseMarkersCsv(
      'entry_time,exit_time,side,id\n' +
        '1700000000,1700000120,buy,T1\n' +
        '1700000060,1800000000,sell,T2\n',
      store,
      (w) => markerWarnings.push(w),
      'trades.csv',
    );
    assert.equal(markers.length, 3);
    assert.equal(markers[0].candleIndex, 0);
    assert.equal(markers[0].direction, 'up');
    assert.equal(markers[1].candleIndex, 2);
    assert.equal(markers[1].direction, 'down');
    assert.equal(markers[2].candleIndex, 1);
    assert.equal(markers[2].direction, 'down');
    assert.equal(markers[0].time, undefined);
    assert.equal(markerWarnings.length, 1);

    const spec = parseSeriesSpec('ema20.csv:overlay,color=blue,column=ema');
    const ind = parseSeriesCsv('ema\n\n101.5\n', spec, store);
    assert.equal(ind.values.length, 3);
    assert.ok(Number.isNaN(ind.values[0] as number));
    assert.equal(ind.values[1], 101.5);
    assert.ok(Number.isNaN(ind.values[2] as number));

    const m = parseManifestToml(`
title = "SBIN Test"
[candles]
path = "SBIN.csv"

[[markers]]
path = "trades.csv"

[[series]]
path = "ema20.csv"
column = "ema"
pane = "overlay"
color = "blue"
`);
    assert.equal(m.title, 'SBIN Test');
    assert.equal(m.candles.path, 'SBIN.csv');
    assert.equal(m.markers.length, 1);
    assert.equal(m.series.length, 1);
  });

  it('handles NDJSON stream events', () => {
    const store = new CandleStore(16, 330);
    const ev1 = parseNdjsonLine(
      '{"t":1700000000,"o":100,"h":105,"l":99,"c":102,"v":500}',
    );
    const r1 = applyStreamEvent(store, ev1);
    assert.equal(store.count, 1);
    assert.equal(r1.candleAppended, true);

    const ev2 = parseNdjsonLine(
      '{"t":1700000000,"o":100,"h":106,"l":99,"c":104,"v":700}',
    );
    const r2 = applyStreamEvent(store, ev2);
    assert.equal(store.count, 1);
    assert.equal(store.getClose(0), 104);
    assert.equal(r2.candleUpdatedLast, true);

    const evOld = parseNdjsonLine(
      '{"t":1699999940,"o":98,"h":99,"l":97,"c":98,"v":100}',
    );
    applyStreamEvent(store, evOld);
    assert.equal(store.count, 1);

    const evM = parseNdjsonLine('{"type":"marker","t":1700000000,"kind":"up"}');
    applyStreamEvent(store, evM);
    assert.equal(store.markers.length, 1);

    const evS = parseNdjsonLine('{"type":"series","id":"ema20","v":101.25}');
    applyStreamEvent(store, evS);
    assert.equal(store.indicators.length, 1);
    assert.deepEqual(store.indicators[0].values, [101.25]);
  });
});
