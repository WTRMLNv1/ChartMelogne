import type {
  Bar,
  CandleData,
  ChartMarker,
  HostIndicator,
  MarkerGpuInstance,
  ValidationError,
} from '../types.js';
import { DEFAULT_MARKER_DOWN_COLOR, DEFAULT_MARKER_UP_COLOR } from '../types.js';

export { ValidationError };

export function validateCandleData(data: CandleData, count: number): ValidationError | null {
  const { time, open, high, low, close } = data;
  const n = Math.min(count, time.length);
  for (let i = 0; i < n; i++) {
    const t = time[i];
    const o = open[i];
    const h = high[i];
    const l = low[i];
    const c = close[i];

    if (Number.isNaN(o) || Number.isNaN(h) || Number.isNaN(l) || Number.isNaN(c)) {
      return { index: i, reason: `NaN value in OHLC at index ${i}` };
    }
    if (i > 0 && t <= time[i - 1]) {
      return { index: i, reason: `Timestamp not strictly increasing at index ${i}: ${t} <= ${time[i - 1]}` };
    }
    const maxOC = o > c ? o : c;
    const minOC = o < c ? o : c;
    if (h < maxOC) {
      return { index: i, reason: `High (${h}) < max(Open, Close) (${maxOC}) at index ${i}` };
    }
    if (l > minOC) {
      return { index: i, reason: `Low (${l}) > min(Open, Close) (${minOC}) at index ${i}` };
    }
  }
  return null;
}

export class CandleStore {
  private _capacity: number;
  private _count: number = 0;
  private _basePrice: number = 0;

  utcOffsetMinutes: number;
  dayStarts: Uint32Array;
  dayCount: number = 0;
  private lastLocalDay: number = -Infinity;

  // Block summaries for O(blocks) visible min/max queries (block size 256)
  readonly blockSize: number = 256;
  blockMin: Float64Array;
  blockMax: Float64Array;
  blockMaxVol: Uint32Array;
  blockCount: number = 0;
  private _minMaxResult = { min: 0, max: 1 };

  time: Float64Array;
  volume: Uint32Array;
  flags: Uint8Array;

  // Single CPU copy of OHLC: interleaved f32 relative to basePrice (16 bytes per candle)
  // Format per candle: [open - base, high - base, low - base, close - base]
  ohlc: Float32Array;

  // Interleaved f32 buffer for volume histogram (8 bytes per bar): [volume as f32, is_up (1.0 or 0.0)]
  volumeInstances: Float32Array;

  // Small reused scratch array for subdata uploads on append/updateLast (zero allocations)
  scratchInstance = new Float32Array(4);

  // Technical indicators and trade signal markers
  indicators: HostIndicator[] = [];
  markers: ChartMarker[] = [];

  constructor(initialCapacity: number = 1024, utcOffsetMinutes: number = 330) {
    this._capacity = Math.max(initialCapacity, 64);
    this.utcOffsetMinutes = utcOffsetMinutes;
    this.time = new Float64Array(this._capacity);
    this.volume = new Uint32Array(this._capacity);
    this.flags = new Uint8Array(this._capacity);
    this.ohlc = new Float32Array(this._capacity * 4);
    this.volumeInstances = new Float32Array(this._capacity * 2);

    this.dayStarts = new Uint32Array(Math.max(64, Math.ceil(this._capacity / 100)));
    this.dayCount = 0;

    const blockCap = Math.max(16, Math.ceil(this._capacity / 256));
    this.blockMin = new Float64Array(blockCap);
    this.blockMax = new Float64Array(blockCap);
    this.blockMaxVol = new Uint32Array(blockCap);
    this.blockCount = 0;
  }

  get count(): number {
    return this._count;
  }

  get capacity(): number {
    return this._capacity;
  }

  get basePrice(): number {
    return this._basePrice;
  }

  // Price getters reconstructing prices with basePrice
  getOpen(i: number): number {
    return this._basePrice + this.ohlc[i * 4];
  }

  getHigh(i: number): number {
    return this._basePrice + this.ohlc[i * 4 + 1];
  }

  getLow(i: number): number {
    return this._basePrice + this.ohlc[i * 4 + 2];
  }

  getClose(i: number): number {
    return this._basePrice + this.ohlc[i * 4 + 3];
  }

  getBar(i: number): Bar {
    if (i < 0 || i >= this._count) {
      throw new Error(`Index ${i} out of bounds for CandleStore with count ${this._count}`);
    }
    const off = i * 4;
    return {
      time: this.time[i],
      open: this._basePrice + this.ohlc[off],
      high: this._basePrice + this.ohlc[off + 1],
      low: this._basePrice + this.ohlc[off + 2],
      close: this._basePrice + this.ohlc[off + 3],
      volume: this.volume[i],
      flags: this.flags[i],
    };
  }

  // Technical Indicator management
  addIndicator(indicator: HostIndicator): void {
    const existingIdx = this.indicators.findIndex((ind) => ind.id === indicator.id);
    if (existingIdx >= 0) {
      this.indicators[existingIdx] = indicator;
    } else {
      this.indicators.push(indicator);
    }
  }

  removeIndicator(id: string): boolean {
    const idx = this.indicators.findIndex((ind) => ind.id === id);
    if (idx >= 0) {
      this.indicators.splice(idx, 1);
      return true;
    }
    return false;
  }

  clearIndicators(): void {
    this.indicators = [];
  }

  getIndicatorRelativeF32(indicator: HostIndicator): Float32Array {
    const vals = indicator.values;
    const len = vals.length;
    const out = new Float32Array(len);
    const base = this._basePrice;
    for (let i = 0; i < len; i++) {
      const v = vals[i];
      if (v === null || v === undefined || Number.isNaN(v)) {
        out[i] = NaN;
      } else {
        out[i] = (v as number) - base;
      }
    }
    return out;
  }

  // Signal Marker management
  addMarker(marker: ChartMarker): void {
    this.markers.push(marker);
  }

  setMarkers(markers: ChartMarker[]): void {
    this.markers = markers.slice();
  }

  clearMarkers(): void {
    this.markers = [];
  }

  findBarIndexByTime(timestamp: number): number | null {
    if (this._count === 0) return null;
    let low = 0;
    let high = this._count - 1;

    while (low <= high) {
      const mid = (low + high) >> 1;
      const t = this.time[mid];
      if (t === timestamp) {
        return mid;
      } else if (t < timestamp) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (low >= this._count) return this._count - 1;
    if (high < 0) return 0;

    const diffLeft = Math.abs(timestamp - this.time[high]);
    const diffRight = Math.abs(this.time[low] - timestamp);
    return diffLeft <= diffRight ? high : low;
  }

  resolveMarkerBarIndex(marker: ChartMarker): number {
    if (marker.candleIndex !== undefined) {
      return marker.candleIndex;
    } else if (marker.time !== undefined) {
      return this.findBarIndexByTime(marker.time) ?? 0;
    }
    return 0;
  }

  getMarkersGpuInstances(): MarkerGpuInstance[] {
    const base = this._basePrice;
    const instances: MarkerGpuInstance[] = [];

    for (const m of this.markers) {
      const barIdx = this.resolveMarkerBarIndex(m);
      const validIdx = this._count > 0 ? Math.min(barIdx, this._count - 1) : 0;
      const dirF32 = m.direction === 'up' ? 0.0 : 1.0;

      // Count preceding markers at the same candle with the same direction
      let stackCount = 0;
      for (const inst of instances) {
        if (inst.x === validIdx && inst.dir === dirF32) {
          stackCount++;
        }
      }

      let yRel: number;
      if (m.direction === 'up') {
        const low = this._count > 0 ? this.getLow(validIdx) : (m.price ?? 0);
        yRel = low - base;
      } else {
        const high = this._count > 0 ? this.getHigh(validIdx) : (m.price ?? 0);
        yRel = high - base;
      }

      const color = m.color ?? (m.direction === 'up' ? DEFAULT_MARKER_UP_COLOR : DEFAULT_MARKER_DOWN_COLOR);

      instances.push({
        x: validIdx,
        yRel,
        dir: dirF32,
        size: m.size ?? 10.0,
        stackIndex: stackCount,
        color,
      });
    }

    return instances;
  }

  getMemoryUsage(): {
    storeBytes: number;
    cpuInstanceBufferBytes: number;
    totalBytes: number;
    details: {
      timeBytes: number;
      volumeBytes: number;
      flagsBytes: number;
      ohlcBytes: number;
      dayStartsBytes: number;
      blockSummaryBytes: number;
    };
  } {
    const timeBytes = this._capacity * 8; // Float64
    const volumeBytes = this._capacity * 4; // Uint32
    const flagsBytes = this._capacity * 1; // Uint8
    const ohlcBytes = this._capacity * 16; // Float32 x 4
    const dayStartsBytes = this.dayStarts.byteLength;
    const blockSummaryBytes = this.blockMin.byteLength + this.blockMax.byteLength + this.blockMaxVol.byteLength;

    const storeBytes = timeBytes + volumeBytes + flagsBytes + ohlcBytes + dayStartsBytes + blockSummaryBytes;
    return {
      storeBytes,
      cpuInstanceBufferBytes: 0, // ohlc is both store and direct GPU upload buffer
      totalBytes: storeBytes,
      details: {
        timeBytes,
        volumeBytes,
        flagsBytes,
        ohlcBytes,
        dayStartsBytes,
        blockSummaryBytes,
      },
    };
  }

  setData(data: CandleData, debug: boolean = true): void {
    const n = data.time.length;
    if (
      data.open.length !== n ||
      data.high.length !== n ||
      data.low.length !== n ||
      data.close.length !== n ||
      data.volume.length !== n
    ) {
      throw new Error(`Mismatched array lengths in setData: time has ${n}`);
    }

    if (debug) {
      const err = validateCandleData(data, n);
      if (err) {
        throw new Error(`Validation failed at index ${err.index}: ${err.reason}`);
      }
    }

    if (n > this._capacity) {
      let newCap = this._capacity;
      while (newCap < n) {
        newCap *= 2;
      }
      this.reallocate(newCap);
    }

    this._count = n;
    this.time.set(data.time.subarray(0, n));
    this.volume.set(data.volume.subarray(0, n));

    if (data.flags) {
      this.flags.set(data.flags.subarray(0, n));
    } else {
      this.flags.fill(0, 0, n);
    }

    // Set basePrice from first bar's close, or 0 if empty
    const base = n > 0 ? data.close[0] : 0;
    this._basePrice = base;

    const utcOffsetMs = this.utcOffsetMinutes * 60_000;
    const INV_DAY_MS = 1.0 / 86_400_000.0;
    const dayCap = Math.max(128, Math.ceil(n / 100));
    if (this.dayStarts.length < dayCap) {
      this.dayStarts = new Uint32Array(dayCap);
    }

    const numBlocks = Math.ceil(n / 256);
    if (this.blockMin.length < numBlocks) {
      this.blockMin = new Float64Array(numBlocks);
      this.blockMax = new Float64Array(numBlocks);
      this.blockMaxVol = new Uint32Array(numBlocks);
    }
    this.blockCount = numBlocks;

    let days = 0;
    let prevDay = -Infinity;
    let off = 0;
    let vOff = 0;

    // Fused cache-friendly pass over 256-bar blocks:
    for (let b = 0; b < numBlocks; b++) {
      const bStart = b << 8;
      const bEnd = Math.min(n, bStart + 256);
      let bMin = Infinity;
      let bMax = -Infinity;
      let bMaxVol = 0;

      for (let i = bStart; i < bEnd; i++) {
        const o = data.open[i];
        const h = data.high[i];
        const l = data.low[i];
        const c = data.close[i];
        const v = data.volume[i];

        const relO = o - base;
        const relH = h - base;
        const relL = l - base;
        const relC = c - base;

        this.ohlc[off] = relO;
        this.ohlc[off + 1] = relH;
        this.ohlc[off + 2] = relL;
        this.ohlc[off + 3] = relC;

        this.volumeInstances[vOff] = v;
        this.volumeInstances[vOff + 1] = c >= o ? 1.0 : 0.0;
        vOff += 2;

        // Day boundary detection
        const localDay = Math.floor((this.time[i] + utcOffsetMs) * INV_DAY_MS);
        if (localDay !== prevDay) {
          if (days >= this.dayStarts.length) {
            const next = new Uint32Array(this.dayStarts.length * 2);
            next.set(this.dayStarts.subarray(0, days));
            this.dayStarts = next;
          }
          this.dayStarts[days++] = i;
          prevDay = localDay;
        }

        // Block summary accumulation (ignoring hidden bars)
        if ((this.flags[i] & 1) === 0) {
          const storedL = base + this.ohlc[off + 2];
          const storedH = base + this.ohlc[off + 1];
          if (storedL < bMin) bMin = storedL;
          if (storedH > bMax) bMax = storedH;
          if (v > bMaxVol) bMaxVol = v;
        }

        off += 4;
      }

      this.blockMin[b] = bMin === Infinity ? (bStart < n ? base + this.ohlc[bStart * 4 + 2] : 0) : bMin;
      this.blockMax[b] = bMax === -Infinity ? (bStart < n ? base + this.ohlc[bStart * 4 + 1] : 1) : bMax;
      this.blockMaxVol[b] = bMaxVol;
    }

    this.dayCount = days;
    this.lastLocalDay = prevDay;
  }

  append(bar: Bar): number {
    const idx = this._count;
    if (idx >= this._capacity) {
      this.reallocate(this._capacity * 2);
    }

    if (idx === 0) {
      this._basePrice = bar.close;
    }

    const base = this._basePrice;
    this.time[idx] = bar.time;
    this.volume[idx] = bar.volume;
    this.flags[idx] = bar.flags ?? 0;

    const off = idx * 4;
    const relO = bar.open - base;
    const relH = bar.high - base;
    const relL = bar.low - base;
    const relC = bar.close - base;

    this.ohlc[off] = relO;
    this.ohlc[off + 1] = relH;
    this.ohlc[off + 2] = relL;
    this.ohlc[off + 3] = relC;

    const vOff = idx * 2;
    this.volumeInstances[vOff] = bar.volume;
    this.volumeInstances[vOff + 1] = bar.close >= bar.open ? 1.0 : 0.0;

    // Populate reused scratch array for subdata upload
    this.scratchInstance[0] = relO;
    this.scratchInstance[1] = relH;
    this.scratchInstance[2] = relL;
    this.scratchInstance[3] = relC;

    this._count++;

    // Update dayStarts
    const utcOffsetMs = this.utcOffsetMinutes * 60_000;
    const localDay = Math.floor((bar.time + utcOffsetMs) / 86_400_000);
    if (this.dayCount === 0 || localDay !== this.lastLocalDay) {
      if (this.dayCount >= this.dayStarts.length) {
        const next = new Uint32Array(Math.max(128, this.dayStarts.length * 2));
        next.set(this.dayStarts.subarray(0, this.dayCount));
        this.dayStarts = next;
      }
      this.dayStarts[this.dayCount++] = idx;
      this.lastLocalDay = localDay;
    }

    // Update block min/max/vol summaries
    const b = idx >> 8;
    const isHidden = (bar.flags !== undefined && (bar.flags & 1) !== 0);

    if (b >= this.blockCount) {
      if (b >= this.blockMin.length) {
        const nextCap = Math.max(16, this.blockMin.length * 2);
        const nextMin = new Float64Array(nextCap);
        const nextMax = new Float64Array(nextCap);
        const nextMaxVol = new Uint32Array(nextCap);
        nextMin.set(this.blockMin.subarray(0, this.blockCount));
        nextMax.set(this.blockMax.subarray(0, this.blockCount));
        nextMaxVol.set(this.blockMaxVol.subarray(0, this.blockCount));
        this.blockMin = nextMin;
        this.blockMax = nextMax;
        this.blockMaxVol = nextMaxVol;
      }
      if (!isHidden) {
        this.blockMin[b] = bar.low;
        this.blockMax[b] = bar.high;
        this.blockMaxVol[b] = bar.volume;
      } else {
        this.blockMin[b] = Infinity;
        this.blockMax[b] = -Infinity;
        this.blockMaxVol[b] = 0;
      }
      this.blockCount = b + 1;
    } else if (!isHidden) {
      if (bar.low < this.blockMin[b]) this.blockMin[b] = bar.low;
      if (bar.high > this.blockMax[b]) this.blockMax[b] = bar.high;
      if (bar.volume > this.blockMaxVol[b]) this.blockMaxVol[b] = bar.volume;
    }

    return idx;
  }

  updateLast(bar: Bar): number {
    if (this._count === 0) {
      return this.append(bar);
    }
    const idx = this._count - 1;
    const base = this._basePrice;

    const b = idx >> 8;
    const curMin = this.blockMin[b];
    const curMax = this.blockMax[b];
    const curMaxVol = this.blockMaxVol[b];

    const off = idx * 4;
    const prevL = base + this.ohlc[off + 2];
    const prevH = base + this.ohlc[off + 1];
    const prevV = this.volume[idx];

    this.time[idx] = bar.time;
    this.volume[idx] = bar.volume;
    if (bar.flags !== undefined) {
      this.flags[idx] = bar.flags;
    }

    const relO = bar.open - base;
    const relH = bar.high - base;
    const relL = bar.low - base;
    const relC = bar.close - base;

    this.ohlc[off] = relO;
    this.ohlc[off + 1] = relH;
    this.ohlc[off + 2] = relL;
    this.ohlc[off + 3] = relC;

    const vOff = idx * 2;
    this.volumeInstances[vOff] = bar.volume;
    this.volumeInstances[vOff + 1] = bar.close >= bar.open ? 1.0 : 0.0;

    // Populate reused scratch array for subdata upload
    this.scratchInstance[0] = relO;
    this.scratchInstance[1] = relH;
    this.scratchInstance[2] = relL;
    this.scratchInstance[3] = relC;

    // Keep dayStarts consistent
    const utcOffsetMs = this.utcOffsetMinutes * 60_000;
    const localDay = Math.floor((bar.time + utcOffsetMs) / 86_400_000);
    if (this.dayCount > 0 && this.dayStarts[this.dayCount - 1] === idx) {
      this.lastLocalDay = localDay;
    }

    // Fast-path O(1) block summary update with extreme retraction fallback
    const isHidden = (bar.flags !== undefined && (bar.flags & 1) !== 0);
    const extremeRetracted =
      isHidden ||
      (Math.abs(prevL - curMin) <= 1e-5 && bar.low > prevL) ||
      (Math.abs(prevH - curMax) <= 1e-5 && bar.high < prevH) ||
      (prevV === curMaxVol && bar.volume < prevV);

    if (!extremeRetracted && b < this.blockCount) {
      if (!isHidden) {
        if (bar.low < curMin) this.blockMin[b] = bar.low;
        if (bar.high > curMax) this.blockMax[b] = bar.high;
        if (bar.volume > curMaxVol) this.blockMaxVol[b] = bar.volume;
      }
    } else {
      // Fallback: rescan the partial block only if an extreme retracted
      const bStart = b << 8;
      const bEnd = idx + 1;
      let bMin = Infinity;
      let bMax = -Infinity;
      let bMaxVol = 0;
      for (let i = bStart; i < bEnd; i++) {
        if ((this.flags[i] & 1) !== 0) continue;
        const iOff = i * 4;
        const l = base + this.ohlc[iOff + 2];
        const h = base + this.ohlc[iOff + 1];
        const v = this.volume[i];
        if (l < bMin) bMin = l;
        if (h > bMax) bMax = h;
        if (v > bMaxVol) bMaxVol = v;
      }
      this.blockMin[b] = bMin === Infinity ? bar.low : bMin;
      this.blockMax[b] = bMax === -Infinity ? bar.high : bMax;
      this.blockMaxVol[b] = bMaxVol;
    }

    return idx;
  }

  getVisibleMinMax(fromIndex: number, toIndex: number): { min: number; max: number } {
    if (this._count === 0) {
      this._minMaxResult.min = 0;
      this._minMaxResult.max = 1;
      return this._minMaxResult;
    }
    const start = Math.max(0, Math.floor(fromIndex));
    const end = Math.min(this._count, Math.ceil(toIndex));

    if (start >= end) {
      const idx = Math.min(Math.max(0, start), this._count - 1);
      this._minMaxResult.min = this.getLow(idx);
      this._minMaxResult.max = this.getHigh(idx);
      return this._minMaxResult;
    }

    let min = Infinity;
    let max = -Infinity;
    const base = this._basePrice;
    const ohlc = this.ohlc;
    const flags = this.flags;

    const startBlock = Math.ceil(start / 256);
    const endBlock = Math.floor(end / 256);

    if (startBlock >= endBlock) {
      // Small range or within 1-2 blocks: direct scan
      for (let i = start; i < end; i++) {
        if ((flags[i] & 1) !== 0) continue;
        const off = i * 4;
        const l = base + ohlc[off + 2];
        const h = base + ohlc[off + 1];
        if (l < min) min = l;
        if (h > max) max = h;
      }
    } else {
      // 1. Partial head block at the left edge
      const headEnd = startBlock << 8;
      for (let i = start; i < headEnd; i++) {
        if ((flags[i] & 1) !== 0) continue;
        const off = i * 4;
        const l = base + ohlc[off + 2];
        const h = base + ohlc[off + 1];
        if (l < min) min = l;
        if (h > max) max = h;
      }

      // 2. Full blocks in O(1) per block
      const bMin = this.blockMin;
      const bMax = this.blockMax;
      for (let b = startBlock; b < endBlock; b++) {
        const bl = bMin[b];
        const bh = bMax[b];
        if (bl < min) min = bl;
        if (bh > max) max = bh;
      }

      // 3. Partial tail block at the right edge
      const tailStart = endBlock << 8;
      for (let i = tailStart; i < end; i++) {
        if ((flags[i] & 1) !== 0) continue;
        const off = i * 4;
        const l = base + ohlc[off + 2];
        const h = base + ohlc[off + 1];
        if (l < min) min = l;
        if (h > max) max = h;
      }
    }

    if (min === Infinity || max === -Infinity) {
      this._minMaxResult.min = 0;
      this._minMaxResult.max = 1;
    } else {
      this._minMaxResult.min = min;
      this._minMaxResult.max = max;
    }
    return this._minMaxResult;
  }

  getVisibleMaxVolume(fromIndex: number, toIndex: number): number {
    if (this._count === 0) return 1;
    const start = Math.max(0, Math.floor(fromIndex));
    const end = Math.min(this._count, Math.ceil(toIndex));

    if (start >= end) {
      const idx = Math.min(Math.max(0, start), this._count - 1);
      return Math.max(1, this.volume[idx]);
    }

    let maxVol = 1;
    const startBlock = Math.ceil(start / 256);
    const endBlock = Math.floor(end / 256);

    if (startBlock >= endBlock) {
      for (let i = start; i < end; i++) {
        if ((this.flags[i] & 1) !== 0) continue;
        const v = this.volume[i];
        if (v > maxVol) maxVol = v;
      }
    } else {
      // Unaligned left fringe
      const leftEnd = Math.min(end, startBlock << 8);
      for (let i = start; i < leftEnd; i++) {
        if ((this.flags[i] & 1) !== 0) continue;
        const v = this.volume[i];
        if (v > maxVol) maxVol = v;
      }

      // Aligned blocks (256 bars per block)
      for (let b = startBlock; b < endBlock; b++) {
        const bv = this.blockMaxVol[b];
        if (bv > maxVol) maxVol = bv;
      }

      // Unaligned right fringe
      const rightStart = endBlock << 8;
      for (let i = rightStart; i < end; i++) {
        if ((this.flags[i] & 1) !== 0) continue;
        const v = this.volume[i];
        if (v > maxVol) maxVol = v;
      }
    }

    return maxVol;
  }

  private reallocate(newCap: number): void {
    this._capacity = newCap;

    const nextTime = new Float64Array(newCap);
    nextTime.set(this.time.subarray(0, this._count));
    this.time = nextTime;

    const nextVol = new Uint32Array(newCap);
    nextVol.set(this.volume.subarray(0, this._count));
    this.volume = nextVol;

    const nextFlags = new Uint8Array(newCap);
    nextFlags.set(this.flags.subarray(0, this._count));
    this.flags = nextFlags;

    const nextOhlc = new Float32Array(newCap * 4);
    nextOhlc.set(this.ohlc.subarray(0, this._count * 4));
    this.ohlc = nextOhlc;

    const nextVolInstances = new Float32Array(newCap * 2);
    nextVolInstances.set(this.volumeInstances.subarray(0, this._count * 2));
    this.volumeInstances = nextVolInstances;

    const blockCap = Math.max(16, Math.ceil(newCap / 256));
    if (this.blockMin.length < blockCap) {
      const nextBlockMin = new Float64Array(blockCap);
      const nextBlockMax = new Float64Array(blockCap);
      const nextBlockMaxVol = new Uint32Array(blockCap);
      nextBlockMin.set(this.blockMin.subarray(0, this.blockCount));
      nextBlockMax.set(this.blockMax.subarray(0, this.blockCount));
      nextBlockMaxVol.set(this.blockMaxVol.subarray(0, this.blockCount));
      this.blockMin = nextBlockMin;
      this.blockMax = nextBlockMax;
      this.blockMaxVol = nextBlockMaxVol;
    }
  }
}
