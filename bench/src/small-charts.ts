import { createBarChart, createChart, type CandleData, type Chart, type SignedBarChart } from '@wtrmlnv1/chartmln';

const LINE_BARS = 200;
const SIGNED_BARS = 60;
const SCROLL_FRAMES = 120;
const IDLE_SETTLE_MS = 200;
const IDLE_MEASURE_MS = 2000;

interface TrackedContext {
  chartIndex: number;
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  lost: boolean;
  lostEvents: number;
  restoredEvents: number;
}

class Mulberry32 {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  nextF64(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

function makeSeededCandles(seed: number): CandleData {
  const rng = new Mulberry32(seed);
  const time = new Float64Array(LINE_BARS);
  const open = new Float64Array(LINE_BARS);
  const high = new Float64Array(LINE_BARS);
  const low = new Float64Array(LINE_BARS);
  const close = new Float64Array(LINE_BARS);
  const volume = new Uint32Array(LINE_BARS);

  let price = 100 + (seed % 50) * 10;
  const startTime = 1577870100000;
  for (let i = 0; i < LINE_BARS; i++) {
    const o = price;
    const ret = (rng.nextF64() - 0.5) * 0.03;
    const c = Math.max(1, o * (1 + ret));
    const h = Math.max(o, c) * (1 + rng.nextF64() * 0.01);
    const l = Math.min(o, c) * (1 - rng.nextF64() * 0.01);
    time[i] = startTime + i * 60000;
    open[i] = o;
    high[i] = h;
    low[i] = l;
    close[i] = c;
    volume[i] = Math.floor(1000 + rng.nextF64() * 5000);
    price = c;
  }
  return { time, open, high, low, close, volume };
}

function makeSeededBars(seed: number): number[] {
  const rng = new Mulberry32(seed);
  const values: number[] = new Array(SIGNED_BARS);
  for (let i = 0; i < SIGNED_BARS; i++) {
    if (i === 15) values[i] = 0;
    else if (i === 35) values[i] = NaN;
    else values[i] = (rng.nextF64() * 2 - 1) * 1000;
  }
  return values;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 1000) / 1000;
}

function isSoftwareRenderer(renderer: string): boolean {
  return /swiftshader|llvmpipe|software|microsoft basic render|warp/i.test(renderer);
}

// --- Benchmark-only instrumentation (does NOT touch web/src) ---
const trackedContexts: TrackedContext[] = [];
let currentChartIndex = -1;
let shaderCompileMs = 0;
let shaderCompileCount = 0;
let programLinkMs = 0;
let programLinkCount = 0;
let shaderSyncWaitMs = 0;
let webglVendor = 'none';
let webglRenderer = 'none';
let glWrapped = false;

const origGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (
  this: HTMLCanvasElement,
  contextId: string,
  options?: unknown
): RenderingContext | null {
  const ctx = origGetContext.call(this, contextId as '2d', options as CanvasRenderingContext2DSettings);
  if ((contextId === 'webgl2' || contextId === 'webgl') && ctx) {
    const gl = ctx as WebGL2RenderingContext;
    const entry: TrackedContext = {
      chartIndex: currentChartIndex,
      canvas: this,
      gl,
      lost: gl.isContextLost(),
      lostEvents: 0,
      restoredEvents: 0,
    };
    this.addEventListener('webglcontextlost', () => {
      entry.lost = true;
      entry.lostEvents++;
    });
    this.addEventListener('webglcontextrestored', () => {
      entry.lost = false;
      entry.restoredEvents++;
    });
    trackedContexts.push(entry);

    if (webglRenderer === 'none' && !gl.isContextLost()) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        webglVendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL));
        webglRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
      } else {
        webglVendor = String(gl.getParameter(gl.VENDOR));
        webglRenderer = String(gl.getParameter(gl.RENDERER));
      }
    }

    if (!glWrapped && typeof WebGL2RenderingContext !== 'undefined') {
      glWrapped = true;
      const origCompile = WebGL2RenderingContext.prototype.compileShader;
      WebGL2RenderingContext.prototype.compileShader = function (shader: WebGLShader) {
        const t0 = performance.now();
        origCompile.call(this, shader);
        shaderCompileMs += performance.now() - t0;
        shaderCompileCount++;
      };
      const origLink = WebGL2RenderingContext.prototype.linkProgram;
      WebGL2RenderingContext.prototype.linkProgram = function (program: WebGLProgram) {
        const t0 = performance.now();
        origLink.call(this, program);
        programLinkMs += performance.now() - t0;
        programLinkCount++;
      };
      const origGetProgramParam = WebGL2RenderingContext.prototype.getProgramParameter;
      WebGL2RenderingContext.prototype.getProgramParameter = function (program: WebGLProgram, pname: number) {
        const t0 = performance.now();
        const res = origGetProgramParam.call(this, program, pname);
        shaderSyncWaitMs += performance.now() - t0;
        return res;
      };
      const origGetShaderParam = WebGL2RenderingContext.prototype.getShaderParameter;
      WebGL2RenderingContext.prototype.getShaderParameter = function (shader: WebGLShader, pname: number) {
        const t0 = performance.now();
        const res = origGetShaderParam.call(this, shader, pname);
        shaderSyncWaitMs += performance.now() - t0;
        return res;
      };
    }
  }
  return ctx;
} as typeof HTMLCanvasElement.prototype.getContext;

async function run() {
  const startMs = performance.now();
  const params = new URLSearchParams(window.location.search);
  const count = Math.max(0, parseInt(params.get('count') ?? '50', 10) || 0);
  const isBench = params.get('bench') === '1';
  const rendererParam = (params.get('renderer') ?? 'auto') as 'auto' | 'webgl2' | 'canvas2d';

  const grid = document.getElementById('grid')!;
  const lineCharts: Chart[] = [];
  const barCharts: SignedBarChart[] = [];
  const chartKinds: Array<{ index: number; kind: 'line' | 'bar' }> = [];

  let lineCreateMs = 0;
  let barCreateMs = 0;
  let dataUploadMs = 0;
  let firstRenderMs = 0;

  for (let i = 0; i < count; i++) {
    const card = document.createElement('div');
    card.className = 'card';
    const title = document.createElement('div');
    title.className = 'card-title';
    const host = document.createElement('div');
    host.className = 'chart-host';
    card.appendChild(title);
    card.appendChild(host);
    grid.appendChild(card);

    currentChartIndex = i;
    if (i % 2 === 0) {
      title.textContent = `Line #${i + 1}`;
      const t0 = performance.now();
      const chart = createChart(host, {
        chartType: 'line',
        renderer: rendererParam,
        showAxes: false,
        showVolume: false,
        showIndicators: false,
        showMarkers: false,
        showCrosshair: false,
        allowZoom: false,
        allowPan: false,
      });
      lineCreateMs += performance.now() - t0;

      const candles = makeSeededCandles(1000 + i);
      const tu0 = performance.now();
      const series = chart.addCandles({ capacity: LINE_BARS });
      series.setData(candles);
      dataUploadMs += performance.now() - tu0;

      const tr0 = performance.now();
      chart.renderSync(false);
      firstRenderMs += performance.now() - tr0;

      lineCharts.push(chart);
      chartKinds.push({ index: i, kind: 'line' });
    } else {
      title.textContent = `Bars #${i + 1}`;
      const canvas = document.createElement('canvas');
      canvas.style.width = '280px';
      canvas.style.height = '112px';
      host.appendChild(canvas);

      const t0 = performance.now();
      const bar = createBarChart(canvas, {
        style: {
          gapRatio: 0.2,
          showZeroLine: true,
          showTooltip: false,
          padding: { top: 6, right: 6, bottom: 6, left: 6 },
        },
      });
      bar.resize(280, 112);
      barCreateMs += performance.now() - t0;

      const values = makeSeededBars(2000 + i);
      const tu0 = performance.now();
      bar.setData({ values });
      dataUploadMs += performance.now() - tu0;

      barCharts.push(bar);
      chartKinds.push({ index: i, kind: 'bar' });
    }
  }
  currentChartIndex = -1;

  // Wait 2 animation frames so Chromium flushes first paint & any immediate context evictions
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const startupToFirstFrameMs = performance.now() - startMs;

  if (!isBench) {
    return;
  }

  const countContexts = () => {
    let live = 0;
    let lost = 0;
    for (const entry of trackedContexts) {
      let isLost = entry.lost;
      try {
        isLost = isLost || entry.gl.isContextLost();
      } catch {
        isLost = true;
      }
      if (isLost) lost++;
      else live++;
    }
    return { totalCreated: trackedContexts.length, live, lost };
  };

  const contextsAfterStartup = countContexts();

  // Scroll benchmark: 120 rAF frames smoothly scrolling down and back up
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const frameIntervals: number[] = [];
  let prevFrame = performance.now();
  await new Promise<void>((resolve) => {
    let frame = 0;
    const step = () => {
      const now = performance.now();
      if (frame > 0) frameIntervals.push(now - prevFrame);
      prevFrame = now;
      if (frame >= SCROLL_FRAMES) {
        resolve();
        return;
      }
      const t = frame / SCROLL_FRAMES;
      const wave = t < 0.5 ? t * 2 : (1 - t) * 2;
      window.scrollTo(0, wave * maxScroll);
      frame++;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

  const contextsAfterScroll = countContexts();

  // Idle settle + measure marker for external runner
  await new Promise((r) => setTimeout(r, IDLE_SETTLE_MS));
  console.log('BENCH_IDLE_START');
  await new Promise((r) => setTimeout(r, IDLE_MEASURE_MS));
  console.log('BENCH_IDLE_END');

  const contextsFinal = countContexts();
  const sortedFrames = frameIntervals.slice().sort((a, b) => a - b);

  // Summarize renderer used per chart
  const rendererSummary = {
    webgl2Live: 0,
    webgl2Lost: 0,
    canvas2d: 0,
  };
  let lineIdx = 0;
  for (const ck of chartKinds) {
    if (ck.kind === 'bar') {
      rendererSummary.canvas2d++;
    } else {
      const ch = lineCharts[lineIdx++] as Chart & {
        getRendererKind?: () => 'shared-webgl2' | 'canvas2d';
        isContextLost?: () => boolean;
      };
      const kind = ch.getRendererKind ? ch.getRendererKind() : 'shared-webgl2';
      if (kind === 'canvas2d') {
        rendererSummary.canvas2d++;
      } else if (ch.isContextLost?.()) {
        rendererSummary.webgl2Lost++;
      } else {
        rendererSummary.webgl2Live++;
      }
    }
  }

  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
  const softwareBackend = webglRenderer !== 'none' && isSoftwareRenderer(webglRenderer);
  const contextLossOccurred =
    contextsFinal.lost > 0 ||
    contextsAfterScroll.lost > 0 ||
    contextsAfterStartup.lost > 0 ||
    rendererSummary.webgl2Lost > 0;

  const result = {
    runtime: 'web-edge-headless',
    count,
    lineCharts: lineCharts.length,
    barCharts: barCharts.length,
    dpr: window.devicePixelRatio || 1,
    webglVendor,
    webglRenderer,
    softwareBackend,
    startupToFirstFrameMs: Math.round(startupToFirstFrameMs * 100) / 100,
    lineCreateMs: Math.round(lineCreateMs * 100) / 100,
    barCreateMs: Math.round(barCreateMs * 100) / 100,
    shaderCompileMs: Math.round(shaderCompileMs * 100) / 100,
    shaderCompileCount,
    programLinkMs: Math.round(programLinkMs * 100) / 100,
    programLinkCount,
    shaderSyncWaitMs: Math.round(shaderSyncWaitMs * 100) / 100,
    dataUploadMs: Math.round(dataUploadMs * 100) / 100,
    firstRenderMs: Math.round(firstRenderMs * 100) / 100,
    scrollFrames: frameIntervals.length,
    scrollIntervalP50Ms: percentile(sortedFrames, 50),
    scrollIntervalP99Ms: percentile(sortedFrames, 99),
    scrollIntervalMaxMs: percentile(sortedFrames, 100),
    contextsAfterStartup,
    contextsAfterScroll,
    contextsFinal,
    rendererSummary,
    jsHeapUsedMb: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
    jsHeapTotalMb: mem ? Math.round((mem.totalJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
    comparable: !softwareBackend && !contextLossOccurred,
    comparableNote: softwareBackend
      ? `INVALID: software renderer detected (${webglRenderer})`
      : contextLossOccurred
        ? `NOT COMPARABLE: ${rendererSummary.webgl2Lost}/${lineCharts.length} line charts lost WebGL2 context`
        : 'OK',
  };

  console.log('BENCH_RESULT:' + JSON.stringify(result));
}

run().catch((err) => {
  console.error('BENCH_ERROR:', err);
});
