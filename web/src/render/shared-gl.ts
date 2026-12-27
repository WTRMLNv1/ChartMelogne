import {
  CandleRenderer,
  type CandleRenderParams,
  type ChartGpuBuffers,
  createChartGpuBuffers,
  destroyChartGpuBuffers,
} from './candle-renderer.js';

export interface ContextLifecycleListener {
  onContextLost: () => void;
  onContextRestored: () => void;
}

/**
 * Owns a single shared offscreen WebGL2 context and [`CandleRenderer`] for all
 * WebGL-backed [`Chart`] instances on the page, avoiding Chromium's ~16-context
 * eviction cap and redundant shader/program compilation.
 *
 * Each chart keeps its own [`ChartGpuBuffers`] (VBOs) and blits the rendered
 * plot rectangle into its own 2D canvas via `drawImage`.
 */
export class SharedWebGL2Host {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  private renderer: CandleRenderer;
  private lost = false;
  private readonly listeners = new Set<ContextLifecycleListener>();
  private readonly maxDim: number;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1;
    this.canvas.height = 1;

    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported on this device/browser');
    }
    this.gl = gl;
    this.maxDim = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    this.renderer = new CandleRenderer(gl);

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      for (const listener of this.listeners) {
        listener.onContextLost();
      }
    });

    this.canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.renderer = new CandleRenderer(this.gl);
      for (const listener of this.listeners) {
        listener.onContextRestored();
      }
    });
  }

  isLost(): boolean {
    return this.lost || this.gl.isContextLost();
  }

  getRenderer(): CandleRenderer {
    return this.renderer;
  }

  subscribe(listener: ContextLifecycleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  createBuffers(): ChartGpuBuffers {
    return createChartGpuBuffers(this.gl);
  }

  destroyBuffers(buffers: ChartGpuBuffers): void {
    if (!this.isLost()) {
      destroyChartGpuBuffers(this.gl, buffers);
    }
  }

  ensureSize(widthPx: number, heightPx: number): void {
    const targetW = Math.min(this.maxDim, Math.max(this.canvas.width, widthPx));
    const targetH = Math.min(this.maxDim, Math.max(this.canvas.height, heightPx));
    if (targetW !== this.canvas.width) this.canvas.width = targetW;
    if (targetH !== this.canvas.height) this.canvas.height = targetH;
  }

  renderAndBlit(
    targetCtx: CanvasRenderingContext2D,
    buffers: ChartGpuBuffers,
    params: CandleRenderParams
  ): boolean {
    if (this.isLost()) {
      return false;
    }

    const w = Math.max(1, Math.min(this.maxDim, params.viewportWidthPx));
    const h = Math.max(1, Math.min(this.maxDim, params.viewportHeightPx));
    this.ensureSize(w, h);

    const gl = this.gl;
    gl.enable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, w, h);
    gl.scissor(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.renderer.renderWithBuffers(buffers, params);

    // WebGL origin is bottom-left; Canvas2D source origin is top-left.
    const sy = this.canvas.height - h;
    targetCtx.clearRect(0, 0, w, h);
    targetCtx.drawImage(this.canvas, 0, sy, w, h, 0, 0, w, h);
    return true;
  }

  finish(): void {
    if (!this.isLost()) {
      this.gl.finish();
    }
  }
}

let sharedHost: SharedWebGL2Host | null = null;

export function getSharedWebGL2Host(): SharedWebGL2Host {
  if (!sharedHost) {
    sharedHost = new SharedWebGL2Host();
  }
  return sharedHost;
}
