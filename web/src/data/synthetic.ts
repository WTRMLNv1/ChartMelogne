import type { CandleData } from '../types.js';

/**
 * Fast 32-bit PRNG (Mulberry32) for reproducible synthetic benchmarks.
 */
export function createRng(seed: number = 42): () => number {
  let s = seed | 0;
  return function next(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticDataOptions {
  count?: number;
  startPrice?: number;
  startTimeMs?: number;
  intervalMs?: number;
  volatility?: number;
  seed?: number;
}

/**
 * Generates reproducible synthetic OHLCV data using a seeded random walk.
 */
export function generateSyntheticCandles(options: SyntheticDataOptions = {}): CandleData {
  const {
    count = 450_000,
    startPrice = 1000.0,
    startTimeMs = Date.UTC(2020, 0, 1, 9, 15, 0),
    intervalMs = 60_000, // 1 minute
    volatility = 0.002,
    seed = 1337,
  } = options;

  const rng = createRng(seed);

  const time = new Float64Array(count);
  const open = new Float64Array(count);
  const high = new Float64Array(count);
  const low = new Float64Array(count);
  const close = new Float64Array(count);
  const volume = new Float64Array(count);
  const flags = new Uint8Array(count);

  let currentPrice = startPrice;
  let currentTime = startTimeMs;

  for (let i = 0; i < count; i++) {
    time[i] = currentTime;

    // Normal-ish distribution approximation using Irwin-Hall (sum of 4 uniform)
    const delta = (rng() + rng() + rng() + rng() - 2.0) * volatility * currentPrice;
    const o = currentPrice;
    let c = o + delta;
    if (c <= 1.0) c = 1.0; // avoid negative or zero price

    const maxOC = Math.max(o, c);
    const minOC = Math.min(o, c);

    // Wick expansions
    const upperWick = rng() * volatility * currentPrice * 1.5;
    const lowerWick = rng() * volatility * currentPrice * 1.5;

    const h = maxOC + upperWick;
    const l = Math.max(0.1, minOC - lowerWick);

    open[i] = o;
    high[i] = h;
    low[i] = l;
    close[i] = c;

    // Volume random positive
    volume[i] = Math.floor(100 + rng() * 5000);
    flags[i] = 0;

    currentPrice = c;
    currentTime += intervalMs;
  }

  return { time, open, high, low, close, volume, flags };
}

/**
 * Computes a simple moving average (SMA).
 * The first `period - 1` entries are null.
 */
export function computeSMA(values: ArrayLike<number>, period: number): Array<number | null> {
  const len = values.length;
  const out: Array<number | null> = new Array(len);
  if (period <= 0 || len === 0) {
    out.fill(null);
    return out;
  }
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += values[i];
    if (i + 1 >= period) {
      if (i >= period) {
        sum -= values[i - period];
      }
      out[i] = sum / period;
    } else {
      out[i] = null;
    }
  }
  return out;
}

/**
 * Computes an exponential moving average (EMA).
 * The first `period - 1` entries are null.
 */
export function computeEMA(values: ArrayLike<number>, period: number): Array<number | null> {
  const len = values.length;
  const out: Array<number | null> = new Array(len);
  if (period <= 0 || len === 0) {
    out.fill(null);
    return out;
  }
  const k = 2.0 / (period + 1.0);
  let prevEma: number | null = null;

  for (let i = 0; i < len; i++) {
    const v = values[i];
    if (i + 1 < period) {
      out[i] = null;
    } else if (i + 1 === period) {
      let sum = 0;
      for (let j = 0; j < period; j++) {
        sum += values[j];
      }
      const initial = sum / period;
      prevEma = initial;
      out[i] = initial;
    } else {
      const currentEma: number = (v as number) * k + (prevEma as number) * (1.0 - k);
      prevEma = currentEma;
      out[i] = currentEma;
    }
  }
  return out;
}
