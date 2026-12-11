import type {
  Bar,
  CandleData,
  ChartMarker,
  HostIndicator,
  MarkerDirection,
} from '../types.js';
import type { CandleStore } from './candle-store.js';

export const RAW_MAGIC = 'CMLN';
export const RAW_HEADER_SIZE = 24;

export type SeriesPane = 'overlay' | 'pane';
export type SeriesKind = 'line' | 'histogram' | 'step';

export interface SeriesSpec {
  path: string;
  pane: SeriesPane;
  color: [number, number, number, number];
  colorName: string;
  kind: SeriesKind;
  column?: string;
}

export interface Manifest {
  title?: string;
  symbol?: string;
  candles: { path: string };
  markers: Array<{ path: string }>;
  series: Array<{
    path: string;
    column?: string;
    pane?: string;
    color?: string;
    kind?: string;
  }>;
}

export type StreamEvent =
  | { type: 'candle'; bar: Bar }
  | {
      type: 'marker';
      timeMs: number;
      direction: MarkerDirection;
      price?: number;
      text?: string;
    }
  | { type: 'series'; id: string; value: number | null };

export interface StreamBatchResult {
  candleAppended: boolean;
  candleUpdatedLast: boolean;
  markersChanged: boolean;
  seriesChanged: boolean;
}

function hexRgb(r: number, g: number, b: number): [number, number, number, number] {
  return [r / 255, g / 255, b / 255, 1.0];
}

/**
 * AlgoMLN accent palette:
 * grey #BDBDBD, green #65FF65, red #FF6565, yellow #FFC965, blue #7CAADE
 */
export function algoPaletteColor(name: string): [number, number, number, number] {
  switch (name.toLowerCase()) {
    case 'grey':
    case 'gray':
      return hexRgb(0xbd, 0xbd, 0xbd);
    case 'green':
      return hexRgb(0x65, 0xff, 0x65);
    case 'red':
      return hexRgb(0xff, 0x65, 0x65);
    case 'yellow':
      return hexRgb(0xff, 0xc9, 0x65);
    case 'blue':
      return hexRgb(0x7c, 0xaa, 0xde);
    default:
      throw new Error(
        `Invalid series color '${name}'. Allowed AlgoMLN palette colours: grey, green, red, yellow, blue`,
      );
  }
}

function splitPathAndOpts(raw: string): [string, string | undefined] {
  const searchStart =
    raw.length >= 2 && /[a-zA-Z]/.test(raw[0]) && raw[1] === ':' ? 2 : 0;
  const relIdx = raw.indexOf(':', searchStart);
  if (relIdx >= 0) {
    return [raw.slice(0, relIdx), raw.slice(relIdx + 1)];
  }
  return [raw, undefined];
}

export function parseSeriesSpec(raw: string): SeriesSpec {
  const [pathStr, optsStr] = splitPathAndOpts(raw);
  if (!pathStr) {
    throw new Error('Missing file path in --series');
  }

  let pane: SeriesPane = 'overlay';
  let colorName = 'blue';
  let color = algoPaletteColor('blue');
  let kind: SeriesKind = 'line';
  let column: string | undefined;

  if (optsStr !== undefined) {
    for (const token of optsStr.split(',')) {
      if (!token) continue;
      const eq = token.indexOf('=');
      if (eq >= 0) {
        const k = token.slice(0, eq).toLowerCase();
        const v = token.slice(eq + 1);
        if (k === 'color') {
          color = algoPaletteColor(v);
          colorName = v.toLowerCase();
        } else if (k === 'kind') {
          const kl = v.toLowerCase();
          if (kl === 'line' || kl === 'histogram' || kl === 'step') {
            kind = kl;
          } else {
            throw new Error(
              `Invalid series kind '${v}', expected line|histogram|step`,
            );
          }
        } else if (k === 'column' || k === 'col') {
          if (!v) throw new Error('Empty column= value in --series');
          column = v;
        } else if (k === 'pane') {
          const pl = v.toLowerCase();
          if (pl === 'overlay' || pl === 'pane') {
            pane = pl;
          } else {
            throw new Error(`Invalid series pane '${v}', expected overlay|pane`);
          }
        } else {
          throw new Error(`Unknown --series option '${k}'`);
        }
      } else {
        const tl = token.toLowerCase();
        if (tl === 'overlay' || tl === 'pane') {
          pane = tl;
        } else {
          throw new Error(`Unknown --series option '${token}'`);
        }
      }
    }
  }

  return { path: pathStr, pane, color, colorName, kind, column };
}

/**
 * Parse epoch seconds, epoch milliseconds, or ISO-8601 into epoch milliseconds.
 */
export function parseTimestampMs(raw: string): number {
  const s = raw.trim();
  if (!s) throw new Error('Empty timestamp');

  if (/^[+-]?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) throw new Error(`Invalid timestamp '${s}'`);
    return Math.abs(n) < 100_000_000_000 ? Math.round(n * 1000) : Math.round(n);
  }

  return parseIso8601Ms(s);
}

function parseIso8601Ms(s: string): number {
  if (s.length < 10 || s[4] !== '-' || s[7] !== '-') {
    throw new Error(`Invalid timestamp '${s}'`);
  }
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    throw new Error(`Out-of-range date in '${s}'`);
  }

  const days = daysFromCivil(year, month, day);
  let rest = s.slice(10);
  if (!rest) return days * 86_400_000;

  if (rest[0] === 'T' || rest[0] === 't' || rest[0] === ' ') {
    rest = rest.slice(1);
  } else {
    throw new Error(`Invalid ISO-8601 separator in '${s}'`);
  }

  let timePart = rest;
  let tzOffsetMs = 0;
  if (rest.endsWith('Z') || rest.endsWith('z')) {
    timePart = rest.slice(0, -1);
  } else {
    const tzPos = Math.max(rest.lastIndexOf('+'), rest.lastIndexOf('-'));
    if (tzPos >= 0) {
      const tz = rest.slice(tzPos);
      const sign = tz[0] === '-' ? -1 : 1;
      const digits = tz.slice(1);
      let th = 0;
      let tm = 0;
      if (digits.includes(':')) {
        const [h, m] = digits.split(':');
        th = Number(h);
        tm = Number(m);
      } else if (digits.length === 4) {
        th = Number(digits.slice(0, 2));
        tm = Number(digits.slice(2, 4));
      } else if (digits.length === 2) {
        th = Number(digits);
      } else {
        throw new Error(`Invalid timezone in '${s}'`);
      }
      if (!Number.isInteger(th) || !Number.isInteger(tm)) {
        throw new Error(`Invalid timezone in '${s}'`);
      }
      tzOffsetMs = sign * (th * 3600 + tm * 60) * 1000;
      timePart = rest.slice(0, tzPos);
    }
  }

  let hms = timePart;
  let fracMs = 0;
  const dot = timePart.indexOf('.');
  if (dot >= 0) {
    hms = timePart.slice(0, dot);
    const frac = timePart.slice(dot + 1).slice(0, 3).padEnd(3, '0');
    fracMs = Number(frac);
    if (!Number.isInteger(fracMs)) {
      throw new Error(`Invalid fractional seconds in '${s}'`);
    }
  }

  const [hStr, mStr = '0', sStr = '0'] = hms.split(':');
  const hour = Number(hStr);
  const minute = Number(mStr);
  const second = Number(sStr);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 60
  ) {
    throw new Error(`Out-of-range time in '${s}'`);
  }

  return (
    days * 86_400_000 +
    (hour * 3600 + minute * 60 + second) * 1000 +
    fracMs -
    tzOffsetMs
  );
}

function daysFromCivil(y: number, m: number, d: number): number {
  const yr = y - (m <= 2 ? 1 : 0);
  const era = Math.floor((yr >= 0 ? yr : yr - 399) / 400);
  const yoe = yr - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function toText(input: string | Uint8Array): string {
  if (typeof input === 'string') return input;
  return new TextDecoder('utf-8').decode(input);
}

function splitLines(text: string): string[] {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = clean.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function parseRawBinaryCandles(
  bytes: Uint8Array,
  onWarn?: (msg: string) => void,
  fileName = '<binary>',
): CandleData {
  if (bytes.byteLength < RAW_HEADER_SIZE) {
    throw new Error(`${fileName}: truncated raw binary header`);
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== RAW_MAGIC) {
    throw new Error(`${fileName}: invalid raw binary header (expected 'CMLN' magic)`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`${fileName}: unsupported raw binary version ${version}`);
  }
  const countBig = view.getBigUint64(8, true);
  const count = Number(countBig);
  const hasVolume = bytes[16] !== 0;
  if (count === 0) {
    throw new Error(`${fileName}: file contains 0 candles`);
  }

  const rowStride = 8 + 4 * 4 + (hasVolume ? 4 : 0);
  const expected = RAW_HEADER_SIZE + count * rowStride;
  if (bytes.byteLength < expected) {
    throw new Error(
      `${fileName}: truncated raw binary file (expected ${expected} bytes, got ${bytes.byteLength})`,
    );
  }

  let offset = RAW_HEADER_SIZE;
  const time = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    time[i] = Number(view.getBigInt64(offset, true));
    offset += 8;
  }

  const readF32Col = (): Float32Array => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = view.getFloat32(offset, true);
      offset += 4;
    }
    return out;
  };

  const open = readF32Col();
  const high = readF32Col();
  const low = readF32Col();
  const close = readF32Col();

  const volume = new Uint32Array(count);
  if (hasVolume) {
    for (let i = 0; i < count; i++) {
      volume[i] = view.getUint32(offset, true);
      offset += 4;
    }
  }

  return normalizeAndValidateCandles(
    fileName,
    time,
    open,
    high,
    low,
    close,
    volume,
    count,
    onWarn,
  );
}

export function parseCandlesCsv(
  input: string | Uint8Array,
  onWarn?: (msg: string) => void,
  fileName = '<csv>',
): CandleData {
  if (input instanceof Uint8Array && input.byteLength >= RAW_HEADER_SIZE) {
    if (
      input[0] === 0x43 &&
      input[1] === 0x4d &&
      input[2] === 0x4c &&
      input[3] === 0x4e
    ) {
      return parseRawBinaryCandles(input, onWarn, fileName);
    }
  }

  const lines = splitLines(toText(input));
  if (lines.length === 0) {
    throw new Error(`${fileName}: missing CSV header`);
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const iTime = headers.findIndex((h) =>
    h === 'time' || h === 'timestamp' || h === 'date' || h === 'datetime',
  );
  const iOpen = headers.findIndex((h) => h === 'open' || h === 'o');
  const iHigh = headers.findIndex((h) => h === 'high' || h === 'h');
  const iLow = headers.findIndex((h) => h === 'low' || h === 'l');
  const iClose = headers.findIndex((h) => h === 'close' || h === 'c');
  const iVol = headers.findIndex(
    (h) => h === 'volume' || h === 'vol' || h === 'v',
  );

  if (iTime < 0) throw new Error(`${fileName}: row 1: missing 'time' column`);
  if (iOpen < 0) throw new Error(`${fileName}: row 1: missing 'open' column`);
  if (iHigh < 0) throw new Error(`${fileName}: row 1: missing 'high' column`);
  if (iLow < 0) throw new Error(`${fileName}: row 1: missing 'low' column`);
  if (iClose < 0) throw new Error(`${fileName}: row 1: missing 'close' column`);

  const minCols =
    Math.max(iTime, iOpen, iHigh, iLow, iClose, iVol >= 0 ? iVol : 0) + 1;

  let cap = Math.max(64, lines.length - 1);
  let time = new Float64Array(cap);
  let open = new Float32Array(cap);
  let high = new Float32Array(cap);
  let low = new Float32Array(cap);
  let close = new Float32Array(cap);
  let volume = new Uint32Array(cap);
  let count = 0;

  for (let li = 1; li < lines.length; li++) {
    const line = lines[li];
    if (!line.trim()) continue;
    const rowNum = li + 1;
    const fields = line.split(',');
    if (fields.length < minCols) {
      throw new Error(
        `${fileName}: row ${rowNum}: expected at least ${minCols} columns, got ${fields.length}`,
      );
    }

    let tMs: number;
    try {
      tMs = parseTimestampMs(fields[iTime]);
    } catch (e) {
      throw new Error(`${fileName}: row ${rowNum}: ${(e as Error).message}`);
    }

    const o = Number(fields[iOpen].trim());
    const h = Number(fields[iHigh].trim());
    const l = Number(fields[iLow].trim());
    const c = Number(fields[iClose].trim());

    if (
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c)
    ) {
      throw new Error(`${fileName}: row ${rowNum}: non-finite OHLC value`);
    }
    if (h < Math.max(o, c) || l > Math.min(o, c)) {
      throw new Error(
        `${fileName}: row ${rowNum}: invalid OHLC relationship (o=${o}, h=${h}, l=${l}, c=${c})`,
      );
    }

    let v = 0;
    if (iVol >= 0) {
      const vs = fields[iVol].trim();
      if (vs) {
        const parsedVol = Number(vs);
        if (!Number.isFinite(parsedVol)) {
          throw new Error(`${fileName}: row ${rowNum}: invalid volume '${vs}'`);
        }
        v = Math.max(0, Math.round(parsedVol));
      }
    }

    if (count >= cap) {
      cap *= 2;
      const nt = new Float64Array(cap);
      nt.set(time);
      time = nt;
      const no = new Float32Array(cap);
      no.set(open);
      open = no;
      const nh = new Float32Array(cap);
      nh.set(high);
      high = nh;
      const nl = new Float32Array(cap);
      nl.set(low);
      low = nl;
      const nc = new Float32Array(cap);
      nc.set(close);
      close = nc;
      const nv = new Uint32Array(cap);
      nv.set(volume);
      volume = nv;
    }

    time[count] = tMs;
    open[count] = o;
    high[count] = h;
    low[count] = l;
    close[count] = c;
    volume[count] = v >>> 0;
    count++;
  }

  if (count === 0) {
    throw new Error(`${fileName}: no candle rows found`);
  }

  return normalizeAndValidateCandles(
    fileName,
    time.subarray(0, count),
    open.subarray(0, count),
    high.subarray(0, count),
    low.subarray(0, count),
    close.subarray(0, count),
    volume.subarray(0, count),
    count,
    onWarn,
  );
}

function normalizeAndValidateCandles(
  fileName: string,
  time: Float64Array,
  open: Float32Array,
  high: Float32Array,
  low: Float32Array,
  close: Float32Array,
  volume: Uint32Array,
  n: number,
  onWarn?: (msg: string) => void,
): CandleData {
  let needsSort = false;
  let hasDups = false;
  for (let i = 1; i < n; i++) {
    if (time[i] < time[i - 1]) {
      needsSort = true;
      break;
    }
    if (time[i] === time[i - 1]) {
      hasDups = true;
    }
  }

  let tArr = new Float64Array(time);
  let oArr = new Float32Array(open);
  let hArr = new Float32Array(high);
  let lArr = new Float32Array(low);
  let cArr = new Float32Array(close);
  let vArr = new Uint32Array(volume);

  if (needsSort) {
    onWarn?.(`${fileName}: candles are not sorted ascending by time; sorting`);
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => tArr[a] - tArr[b] || a - b);

    const st = new Float64Array(n);
    const so = new Float32Array(n);
    const sh = new Float32Array(n);
    const sl = new Float32Array(n);
    const sc = new Float32Array(n);
    const sv = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const idx = order[i];
      st[i] = tArr[idx];
      so[i] = oArr[idx];
      sh[i] = hArr[idx];
      sl[i] = lArr[idx];
      sc[i] = cArr[idx];
      sv[i] = vArr[idx];
    }
    tArr = st;
    oArr = so;
    hArr = sh;
    lArr = sl;
    cArr = sc;
    vArr = sv;

    for (let i = 1; i < n; i++) {
      if (tArr[i] === tArr[i - 1]) {
        hasDups = true;
        break;
      }
    }
  }

  let finalCount = n;
  if (hasDups) {
    let write = 0;
    let dupCount = 0;
    for (let read = 0; read < n; read++) {
      if (write > 0 && tArr[read] === tArr[write - 1]) {
        tArr[write - 1] = tArr[read];
        oArr[write - 1] = oArr[read];
        hArr[write - 1] = hArr[read];
        lArr[write - 1] = lArr[read];
        cArr[write - 1] = cArr[read];
        vArr[write - 1] = vArr[read];
        dupCount++;
      } else {
        if (write !== read) {
          tArr[write] = tArr[read];
          oArr[write] = oArr[read];
          hArr[write] = hArr[read];
          lArr[write] = lArr[read];
          cArr[write] = cArr[read];
          vArr[write] = vArr[read];
        }
        write++;
      }
    }
    finalCount = write;
    onWarn?.(
      `${fileName}: found ${dupCount} duplicate timestamp(s); kept last occurrence`,
    );
  }

  return {
    time: tArr.subarray(0, finalCount),
    open: oArr.subarray(0, finalCount),
    high: hArr.subarray(0, finalCount),
    low: lArr.subarray(0, finalCount),
    close: cArr.subarray(0, finalCount),
    volume: vArr.subarray(0, finalCount),
  };
}

export function parseMarkerKind(raw: string): MarkerDirection {
  const s = raw.trim().toLowerCase();
  if (s === 'up' || s === 'buy') return 'up';
  if (s === 'down' || s === 'sell') return 'down';
  throw new Error(`Invalid marker kind '${raw}', expected up|down|buy|sell`);
}

export function parseMarkersCsv(
  input: string | Uint8Array,
  store: CandleStore,
  onWarn?: (msg: string) => void,
  fileName = '<markers>',
): ChartMarker[] {
  const lines = splitLines(toText(input));
  if (lines.length === 0) {
    throw new Error(`${fileName}: missing CSV header`);
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const iTime = headers.findIndex((h) => h === 'time' || h === 'timestamp');
  const iBar = headers.findIndex(
    (h) => h === 'bar' || h === 'bar_index' || h === 'index',
  );
  const iKind = headers.findIndex(
    (h) => h === 'kind' || h === 'direction' || h === 'dir',
  );
  const iPrice = headers.findIndex((h) => h === 'price');
  const iId = headers.findIndex(
    (h) => h === 'id' || h === 'label' || h === 'text',
  );

  const iEntryTime = headers.findIndex(
    (h) => h === 'entry_time' || h === 'entry',
  );
  const iExitTime = headers.findIndex((h) => h === 'exit_time' || h === 'exit');
  const iEntryBar = headers.findIndex((h) => h === 'entry_bar');
  const iExitBar = headers.findIndex((h) => h === 'exit_bar');
  const iEntryPrice = headers.findIndex((h) => h === 'entry_price');
  const iExitPrice = headers.findIndex((h) => h === 'exit_price');
  const iSide = headers.findIndex((h) => h === 'side');

  const isEntryExit =
    (iEntryTime >= 0 || iEntryBar >= 0) && (iExitTime >= 0 || iExitBar >= 0);

  if (!isEntryExit && ((iTime < 0 && iBar < 0) || iKind < 0)) {
    throw new Error(
      `${fileName}: row 1: markers CSV requires (time|bar, kind) or (entry/exit pair)`,
    );
  }

  const candleCount = store.count;
  const firstT = candleCount > 0 ? store.time[0] : 0;
  const lastT = candleCount > 0 ? store.time[candleCount - 1] : 0;
  const out: ChartMarker[] = [];
  let unmatched = 0;

  for (let li = 1; li < lines.length; li++) {
    const line = lines[li];
    if (!line.trim()) continue;
    const rowNum = li + 1;
    const fields = line.split(',');
    const label = iId >= 0 ? fields[iId]?.trim() || undefined : undefined;

    if (isEntryExit) {
      let entryDir: MarkerDirection = 'up';
      let exitDir: MarkerDirection = 'down';
      const sideCol = iSide >= 0 ? iSide : iKind;
      if (sideCol >= 0) {
        const s = (fields[sideCol] ?? '').trim().toLowerCase();
        if (s === 'sell' || s === 'short' || s === 'down') {
          entryDir = 'down';
          exitDir = 'up';
        } else if (s === 'buy' || s === 'long' || s === 'up' || s === '') {
          entryDir = 'up';
          exitDir = 'down';
        } else {
          throw new Error(
            `${fileName}: row ${rowNum}: invalid marker side '${s}'`,
          );
        }
      }

      const entryBar = resolveMarkerBar(
        fileName,
        rowNum,
        fields,
        iEntryBar,
        iEntryTime,
        store,
        candleCount,
        firstT,
        lastT,
      );
      const exitBar = resolveMarkerBar(
        fileName,
        rowNum,
        fields,
        iExitBar,
        iExitTime,
        store,
        candleCount,
        firstT,
        lastT,
      );
      const entryPrice = parseOptPrice(fileName, rowNum, fields, iEntryPrice);
      const exitPrice = parseOptPrice(fileName, rowNum, fields, iExitPrice);

      if (entryBar !== null) {
        out.push({
          candleIndex: entryBar,
          direction: entryDir,
          price: entryPrice,
          text: label,
        });
      } else {
        unmatched++;
      }
      if (exitBar !== null) {
        out.push({
          candleIndex: exitBar,
          direction: exitDir,
          price: exitPrice,
          text: label,
        });
      } else {
        unmatched++;
      }
    } else {
      const kindRaw = fields[iKind];
      if (kindRaw === undefined) {
        throw new Error(`${fileName}: row ${rowNum}: missing 'kind' column`);
      }
      let direction: MarkerDirection;
      try {
        direction = parseMarkerKind(kindRaw);
      } catch (e) {
        throw new Error(`${fileName}: row ${rowNum}: ${(e as Error).message}`);
      }

      const bar = resolveMarkerBar(
        fileName,
        rowNum,
        fields,
        iBar,
        iTime,
        store,
        candleCount,
        firstT,
        lastT,
      );
      const price = parseOptPrice(fileName, rowNum, fields, iPrice);
      if (bar !== null) {
        out.push({
          candleIndex: bar,
          direction,
          price,
          text: label,
        });
      } else {
        unmatched++;
      }
    }
  }

  if (unmatched > 0) {
    onWarn?.(
      `${fileName}: skipped ${unmatched} marker(s) with no matching candle bar`,
    );
  }
  return out;
}

function parseOptPrice(
  fileName: string,
  rowNum: number,
  fields: string[],
  col: number,
): number | undefined {
  if (col < 0) return undefined;
  const s = (fields[col] ?? '').trim();
  if (!s) return undefined;
  const v = Number(s);
  if (!Number.isFinite(v)) {
    throw new Error(`${fileName}: row ${rowNum}: invalid price '${s}'`);
  }
  return v;
}

function resolveMarkerBar(
  fileName: string,
  rowNum: number,
  fields: string[],
  iBar: number,
  iTime: number,
  store: CandleStore,
  candleCount: number,
  firstT: number,
  lastT: number,
): number | null {
  if (iBar >= 0) {
    const s = (fields[iBar] ?? '').trim();
    if (s) {
      const idx = Number(s);
      if (!Number.isInteger(idx) || idx < 0) {
        throw new Error(`${fileName}: row ${rowNum}: invalid bar index '${s}'`);
      }
      return idx < candleCount ? idx : null;
    }
  }
  if (iTime >= 0) {
    const s = (fields[iTime] ?? '').trim();
    if (s) {
      let tMs: number;
      try {
        tMs = parseTimestampMs(s);
      } catch (e) {
        throw new Error(`${fileName}: row ${rowNum}: ${(e as Error).message}`);
      }
      if (candleCount === 0 || tMs < firstT || tMs > lastT) {
        return null;
      }
      return store.findBarIndexByTime(tMs);
    }
  }
  throw new Error(`${fileName}: row ${rowNum}: missing bar or time value`);
}

export function parseSeriesCsv(
  input: string | Uint8Array,
  spec: SeriesSpec,
  store: CandleStore,
  onWarn?: (msg: string) => void,
): HostIndicator {
  const fileName = spec.path;
  const lines = splitLines(toText(input));
  if (lines.length === 0) {
    throw new Error(`${fileName}: missing CSV header`);
  }

  const headers = lines[0].split(',').map((h) => h.trim());
  const iTime = headers.findIndex((h) => {
    const l = h.toLowerCase();
    return l === 'time' || l === 'timestamp' || l === 'date' || l === 'datetime';
  });

  let iVal = -1;
  if (spec.column) {
    const target = spec.column.toLowerCase();
    iVal = headers.findIndex((h) => h.toLowerCase() === target);
    if (iVal < 0) {
      throw new Error(
        `${fileName}: row 1: column '${spec.column}' not found in header`,
      );
    }
  } else {
    iVal = headers.findIndex((_, idx) => idx !== iTime);
    if (iVal < 0) {
      throw new Error(`${fileName}: row 1: no value column found`);
    }
  }

  if (spec.pane === 'pane') {
    onWarn?.(
      `${fileName}: separate indicator panes are not supported by the core renderer; rendering as overlay`,
    );
  }
  if (spec.kind !== 'line') {
    onWarn?.(
      `${fileName}: indicator kind '${spec.kind}' is rendered as a line by the core renderer`,
    );
  }

  const candleCount = store.count;
  const values = new Float64Array(candleCount);
  values.fill(NaN);

  if (iTime >= 0) {
    const firstT = candleCount > 0 ? store.time[0] : 0;
    const lastT = candleCount > 0 ? store.time[candleCount - 1] : 0;
    let unmatched = 0;
    let dataRows = 0;

    for (let li = 1; li < lines.length; li++) {
      const line = lines[li];
      if (!line.trim()) continue;
      const rowNum = li + 1;
      const fields = line.split(',');
      const minC = Math.max(iTime, iVal) + 1;
      if (fields.length < minC) {
        throw new Error(
          `${fileName}: row ${rowNum}: expected at least ${minC} columns, got ${fields.length}`,
        );
      }
      dataRows++;
      let tMs: number;
      try {
        tMs = parseTimestampMs(fields[iTime]);
      } catch (e) {
        throw new Error(`${fileName}: row ${rowNum}: ${(e as Error).message}`);
      }
      const val = parseSeriesValue(fields[iVal], fileName, rowNum);
      if (candleCount === 0 || tMs < firstT || tMs > lastT) {
        unmatched++;
        continue;
      }
      const barIdx = store.findBarIndexByTime(tMs);
      if (barIdx !== null) {
        values[barIdx] = val;
      } else {
        unmatched++;
      }
    }

    if (unmatched > 0) {
      onWarn?.(
        `${fileName}: ${unmatched} series row(s) had timestamps outside candle range`,
      );
    }
    if (dataRows !== candleCount) {
      onWarn?.(
        `${fileName}: series length (${dataRows}) differs from candle count (${candleCount}); aligned by time`,
      );
    }
  } else {
    let idx = 0;
    let totalRows = 0;
    for (let li = 1; li < lines.length; li++) {
      const line = lines[li];
      if (headers.length > 1 && !line.trim()) continue;
      const rowNum = li + 1;
      const fields = line.split(',');
      if (fields.length <= iVal) {
        throw new Error(
          `${fileName}: row ${rowNum}: expected at least ${iVal + 1} columns, got ${fields.length}`,
        );
      }
      totalRows++;
      if (idx < candleCount) {
        values[idx] = parseSeriesValue(fields[iVal], fileName, rowNum);
        idx++;
      }
    }
    if (totalRows !== candleCount) {
      onWarn?.(
        `${fileName}: series length (${totalRows}) != candle count (${candleCount}); ${
          totalRows > candleCount ? 'truncated' : 'NaN-padded'
        }`,
      );
    }
  }

  const colLabel = spec.column ?? headers[iVal];
  const base = spec.path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'series';
  const id = spec.column ? `${base}:${colLabel}` : base;

  return {
    id,
    name: colLabel,
    color: spec.color,
    lineWidth: 1.5,
    values,
    visible: true,
  };
}

function parseSeriesValue(
  raw: string,
  fileName: string,
  rowNum: number,
): number {
  const s = raw.trim();
  if (!s) return NaN;
  const lower = s.toLowerCase();
  if (lower === 'nan' || lower === 'na' || lower === 'null') return NaN;
  const v = Number(s);
  if (Number.isNaN(v)) {
    throw new Error(`${fileName}: row ${rowNum}: invalid series value '${s}'`);
  }
  return v;
}

export function parseNdjsonLine(line: string): StreamEvent {
  const obj = JSON.parse(line) as Record<string, unknown>;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Expected JSON object');
  }

  if (typeof obj.type === 'string') {
    if (obj.type === 'marker') {
      if (obj.t === undefined) throw new Error("Marker missing 't'");
      const timeMs = parseJsonTimeMs(obj.t);
      if (typeof obj.kind !== 'string') throw new Error("Marker missing 'kind'");
      const direction = parseMarkerKind(obj.kind);
      const price = typeof obj.price === 'number' ? obj.price : undefined;
      const text =
        typeof obj.id === 'string'
          ? obj.id
          : typeof obj.text === 'string'
            ? obj.text
            : undefined;
      return { type: 'marker', timeMs, direction, price, text };
    }
    if (obj.type === 'series') {
      if (typeof obj.id !== 'string') throw new Error("Series line missing 'id'");
      const value =
        typeof obj.v === 'number' && Number.isFinite(obj.v) ? obj.v : null;
      return { type: 'series', id: obj.id, value };
    }
    throw new Error(`Unknown NDJSON event type '${obj.type}'`);
  }

  if (obj.t === undefined) throw new Error("Candle missing 't'");
  const time = parseJsonTimeMs(obj.t);
  const open = obj.o;
  const high = obj.h;
  const low = obj.l;
  const close = obj.c;
  if (
    typeof open !== 'number' ||
    typeof high !== 'number' ||
    typeof low !== 'number' ||
    typeof close !== 'number' ||
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close)
  ) {
    throw new Error('Invalid or missing OHLC values in candle');
  }
  if (high < Math.max(open, close) || low > Math.min(open, close)) {
    throw new Error(
      `Invalid OHLC relationship (o=${open}, h=${high}, l=${low}, c=${close})`,
    );
  }
  const volume =
    typeof obj.v === 'number' && Number.isFinite(obj.v)
      ? Math.max(0, Math.round(obj.v))
      : 0;

  return {
    type: 'candle',
    bar: { time, open, high, low, close, volume },
  };
}

function parseJsonTimeMs(v: unknown): number {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('Non-finite timestamp');
    return Math.abs(v) < 100_000_000_000 ? Math.round(v * 1000) : Math.round(v);
  }
  if (typeof v === 'string') {
    return parseTimestampMs(v);
  }
  throw new Error('Invalid timestamp type');
}

export function applyStreamEvent(
  store: CandleStore,
  ev: StreamEvent,
  onWarn?: (msg: string) => void,
): StreamBatchResult {
  const res: StreamBatchResult = {
    candleAppended: false,
    candleUpdatedLast: false,
    markersChanged: false,
    seriesChanged: false,
  };

  if (ev.type === 'candle') {
    const count = store.count;
    if (count === 0) {
      store.append(ev.bar);
      res.candleAppended = true;
    } else {
      const lastT = store.time[count - 1];
      if (ev.bar.time === lastT) {
        store.updateLast(ev.bar);
        res.candleUpdatedLast = true;
      } else if (ev.bar.time > lastT) {
        store.append(ev.bar);
        res.candleAppended = true;
      } else {
        onWarn?.(
          `stdin: ignoring out-of-order candle timestamp ${ev.bar.time} < last ${lastT}`,
        );
      }
    }
  } else if (ev.type === 'marker') {
    const count = store.count;
    if (
      count === 0 ||
      ev.timeMs < store.time[0] ||
      ev.timeMs > store.time[count - 1]
    ) {
      onWarn?.(`stdin: marker timestamp ${ev.timeMs} has no matching bar`);
      return res;
    }
    const barIdx = store.findBarIndexByTime(ev.timeMs);
    if (barIdx !== null) {
      store.addMarker({
        candleIndex: barIdx,
        direction: ev.direction,
        price: ev.price,
        text: ev.text,
      });
      res.markersChanged = true;
    }
  } else if (ev.type === 'series') {
    appendSeriesValue(store, ev.id, ev.value);
    res.seriesChanged = true;
  }

  return res;
}

export function appendSeriesValue(
  store: CandleStore,
  id: string,
  value: number | null,
): void {
  const targetLen = store.count;
  const existing = store.indicators.find((i) => i.id === id);
  if (existing) {
    const arr = Array.isArray(existing.values)
      ? existing.values
      : Array.from(existing.values);
    while (arr.length + 1 < targetLen) {
      arr.push(null);
    }
    if (arr.length === targetLen && arr.length > 0) {
      arr[arr.length - 1] = value;
    } else {
      arr.push(value);
    }
    existing.values = arr;
  } else {
    const arr: Array<number | null> = new Array(Math.max(0, targetLen - 1)).fill(
      null,
    );
    arr.push(value);
    store.addIndicator({
      id,
      name: id,
      color: algoPaletteColor('blue'),
      lineWidth: 1.5,
      values: arr,
      visible: true,
    });
  }
}

/**
 * Minimal zero-dependency TOML manifest parser for [candles], [[markers]], [[series]], title, symbol.
 */
export function parseManifestToml(raw: string): Manifest {
  const manifest: Manifest = {
    candles: { path: '' },
    markers: [],
    series: [],
  };

  let section: 'root' | 'candles' | 'markers' | 'series' = 'root';
  let currentMarker: { path: string } | null = null;
  let currentSeries: Manifest['series'][number] | null = null;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (line === '[candles]') {
      section = 'candles';
      continue;
    }
    if (line === '[[markers]]') {
      section = 'markers';
      currentMarker = { path: '' };
      manifest.markers.push(currentMarker);
      continue;
    }
    if (line === '[[series]]') {
      section = 'series';
      currentSeries = { path: '' };
      manifest.series.push(currentSeries);
      continue;
    }
    if (line.startsWith('[')) {
      throw new Error(`Unsupported TOML section '${line}'`);
    }

    const eq = line.indexOf('=');
    if (eq < 0) {
      throw new Error(`Invalid TOML line '${line}'`);
    }
    const key = line.slice(0, eq).trim();
    const val = parseTomlString(line.slice(eq + 1).trim());

    if (section === 'root') {
      if (key === 'title') manifest.title = val;
      else if (key === 'symbol') manifest.symbol = val;
    } else if (section === 'candles') {
      if (key === 'path') manifest.candles.path = val;
    } else if (section === 'markers' && currentMarker) {
      if (key === 'path') currentMarker.path = val;
    } else if (section === 'series' && currentSeries) {
      if (key === 'path') currentSeries.path = val;
      else if (key === 'column') currentSeries.column = val;
      else if (key === 'pane') currentSeries.pane = val;
      else if (key === 'color') currentSeries.color = val;
      else if (key === 'kind') currentSeries.kind = val;
    }
  }

  if (!manifest.candles.path) {
    throw new Error('Manifest missing [candles] path');
  }
  return manifest;
}

function stripTomlComment(line: string): string {
  let inQuote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '\\' && inQuote === '"') {
        i++;
      } else if (ch === inQuote) {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlString(raw: string): string {
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1);
  }
  throw new Error(`Expected quoted TOML string, got '${raw}'`);
}
