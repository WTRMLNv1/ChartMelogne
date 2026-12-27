import { CandleSeries, type SeriesDataChangeType } from './series/candle-series.js';
import {
  type ChartGpuBuffers,
  getChartGpuBuffersBytes,
} from './render/candle-renderer.js';
import { getSharedWebGL2Host, type SharedWebGL2Host } from './render/shared-gl.js';
import { renderLineCanvas2D } from './render/line-canvas2d.js';
import { StaticAxisRenderer, type ChartLayout } from './render/static-axis-renderer.js';
import { OverlayRenderer, type CrosshairState } from './render/overlay-renderer.js';
import { TimeAxis } from './axis/time-axis.js';
import { Viewport } from './viewport/viewport.js';
import { InteractionHandler } from './input/interaction-handler.js';
import { darkTheme } from './themes.js';
import type {
  ChartOptions,
  ChartRendererMode,
  CandleSeriesOptions,
  ChartMarker,
  ChartType,
  HostIndicator,
  Theme,
  ViewportMode,
  ViewportState,
} from './types.js';

export interface ChartEventMap {
  visibleRangeChange: (state: ViewportState) => void;
  crosshair: (info: { index: number; screenX: number; screenY: number }) => void;
}

export class Chart {
  private container: HTMLElement;
  private options: ChartOptions;
  private theme: Theme;

  // Options & Toggles matching Rust
  private chartType: ChartType;
  private rendererMode: ChartRendererMode;
  private showVolume: boolean;
  private showIndicators: boolean;
  private showMarkers: boolean;
  private showAxes: boolean;
  private allowZoom: boolean;
  private allowPan: boolean;
  private showCrosshair: boolean;

  // Stacked canvas layers
  // 1. Static Layer (Canvas2D) - background, grid, axis labels
  private staticCanvas: HTMLCanvasElement;
  private staticCtx: CanvasRenderingContext2D;
  private staticRenderer: StaticAxisRenderer;

  // 2. Series Layer (Canvas2D direct for small static line charts, or 2D blit target backed by shared WebGL2)
  private seriesCanvas: HTMLCanvasElement;
  private seriesCtx: CanvasRenderingContext2D;
  private sharedGl: SharedWebGL2Host | null = null;
  private gpuBuffers: ChartGpuBuffers | null = null;
  private unsubscribeContextEvents: (() => void) | null = null;
  private contextLost = false;
  private lastRenderSignature = '';
  private dataVersion = 0;

  // 3. Overlay Layer (Canvas2D) - crosshair, badges, last-price line, HUD indicators, marker labels
  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D;
  private overlayRenderer: OverlayRenderer;

  private timeAxis: TimeAxis;
  private viewport: Viewport;
  private interactionHandler: InteractionHandler;
  private resizeObserver: ResizeObserver;

  private layout: ChartLayout = {
    widthPx: 800,
    heightPx: 600,
    plotWidthPx: 735,
    plotHeightPx: 572,
    priceAxisWidthPx: 65,
    timeAxisHeightPx: 28,
    dpr: 1,
  };

  private crosshairState: CrosshairState = {
    screenX: -1,
    screenY: -1,
    active: false,
  };

  private candleSeriesList: CandleSeries[] = [];
  private renderScheduled = false;
  private overlayScheduled = false;
  private eventListeners: { [K in keyof ChartEventMap]?: Array<ChartEventMap[K]> } = {};

  private dpr: number = 1;

  constructor(container: HTMLElement, options: ChartOptions = {}) {
    this.container = container;
    this.options = options;
    this.theme = options.theme ?? darkTheme;

    this.chartType = options.chartType ?? 'candlestick';
    this.rendererMode = options.renderer ?? 'auto';
    this.showVolume = options.showVolume ?? true;
    this.showIndicators = options.showIndicators ?? false;
    this.showMarkers = options.showMarkers ?? true;
    this.showAxes = options.showAxes ?? true;
    this.allowZoom = options.allowZoom ?? true;
    this.allowPan = options.allowPan ?? true;
    this.showCrosshair = options.showCrosshair ?? true;

    // Apply container styling
    this.container.style.position = 'relative';
    this.container.style.overflow = 'hidden';
    this.container.style.userSelect = 'none';

    // 1. Static canvas (Canvas2D)
    this.staticCanvas = this.createCanvas(1);
    const staticCtx = this.staticCanvas.getContext('2d');
    if (!staticCtx) throw new Error('Failed to create 2D context for static layer');
    this.staticCtx = staticCtx;
    this.staticRenderer = new StaticAxisRenderer();

    // 2. Series canvas (direct Canvas2D for small static line charts, or blit target for shared WebGL2)
    this.seriesCanvas = this.createCanvas(2);
    const seriesCtx = this.seriesCanvas.getContext('2d');
    if (!seriesCtx) throw new Error('Failed to create 2D context for series layer');
    this.seriesCtx = seriesCtx;

    if (!this.shouldUseCanvas2D(0)) {
      this.ensureSharedGl();
    }

    // 3. Overlay canvas (Canvas2D) - covers full chart
    this.overlayCanvas = this.createCanvas(3);
    const overlayCtx = this.overlayCanvas.getContext('2d');
    if (!overlayCtx) throw new Error('Failed to create 2D context for overlay layer');
    this.overlayCtx = overlayCtx;
    this.overlayRenderer = new OverlayRenderer();

    // Viewport, TimeAxis and Interaction
    this.viewport = new Viewport();
    this.timeAxis = new TimeAxis({
      utcOffsetMinutes: options.utcOffsetMinutes ?? 330,
    });
    this.updateDpr();

    this.interactionHandler = new InteractionHandler(
      this.overlayCanvas,
      {
        onPan: (deltaScreenPx) => {
          this.viewport.panByPixels(deltaScreenPx);
          this.emit('visibleRangeChange', this.viewport.getState());
          this.requestRender();
        },
        onPanY: (deltaScreenPy) => {
          this.viewport.panYByPixels(deltaScreenPy);
          this.emit('visibleRangeChange', this.viewport.getState());
          this.requestRender();
        },
        onZoom: (cursorScreenPx, zoomFactor) => {
          this.viewport.zoomAt(cursorScreenPx, zoomFactor);
          this.emit('visibleRangeChange', this.viewport.getState());
          this.requestRender();
        },
        onZoomY: (cursorScreenPy, zoomFactor) => {
          this.viewport.zoomYAt(cursorScreenPy, zoomFactor);
          this.emit('visibleRangeChange', this.viewport.getState());
          this.requestRender();
        },
        onPointerMove: (screenX, screenY) => {
          const topDownY = this.layout.heightPx - screenY;
          this.crosshairState.screenX = screenX;
          this.crosshairState.screenY = topDownY;
          this.crosshairState.active = true;

          const index = Math.round(this.viewport.screenPxToBarIndex(screenX));
          this.emit('crosshair', { index, screenX, screenY: topDownY });
          this.requestOverlayRender();
        },
        onPointerLeave: () => {
          this.crosshairState.active = false;
          this.requestOverlayRender();
        },
        allowPan: () => this.allowPan,
        allowZoom: () => this.allowZoom,
      },
      () => this.dpr
    );

    // ResizeObserver
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);

    this.resize();
  }

  private createCanvas(zIndex: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.zIndex = zIndex.toString();
    this.container.appendChild(canvas);
    return canvas;
  }

  private updateDpr(): void {
    this.dpr = this.options.dpr ?? window.devicePixelRatio ?? 1;
  }

  private resize(): void {
    const rect = this.container.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));

    this.updateDpr();
    const widthPx = Math.round(cssW * this.dpr);
    const heightPx = Math.round(cssH * this.dpr);

    const priceAxisWidthPx = this.showAxes ? Math.round(65 * this.dpr) : 0;
    const timeAxisHeightPx = this.showAxes ? Math.round(28 * this.dpr) : 0;
    const plotWidthPx = Math.max(1, widthPx - priceAxisWidthPx);
    const plotHeightPx = Math.max(1, heightPx - timeAxisHeightPx);

    this.layout = {
      widthPx,
      heightPx,
      plotWidthPx,
      plotHeightPx,
      priceAxisWidthPx,
      timeAxisHeightPx,
      dpr: this.dpr,
    };

    // Static and Overlay canvases cover full container
    this.staticCanvas.width = widthPx;
    this.staticCanvas.height = heightPx;
    this.overlayCanvas.width = widthPx;
    this.overlayCanvas.height = heightPx;

    // Series canvas is styled to cover the plot area
    if (this.showAxes) {
      this.seriesCanvas.style.width = `${cssW - 65}px`;
      this.seriesCanvas.style.height = `${cssH - 28}px`;
    } else {
      this.seriesCanvas.style.width = '100%';
      this.seriesCanvas.style.height = '100%';
    }
    this.seriesCanvas.width = plotWidthPx;
    this.seriesCanvas.height = plotHeightPx;

    this.viewport.setSize(plotWidthPx, plotHeightPx, this.dpr);

    this.requestRender();
  }

  addCandles(options: CandleSeriesOptions = {}): CandleSeries {
    const series = new CandleSeries(options, (type: SeriesDataChangeType, index: number) => {
      this.onSeriesDataChanged(series, type, index);
    });
    this.candleSeriesList.push(series);
    return series;
  }

  private shouldUseCanvas2D(_barCount: number): boolean {
    if (this.chartType !== 'line') return false;
    return this.rendererMode === 'canvas2d';
  }

  private ensureSharedGl(): SharedWebGL2Host {
    if (this.sharedGl && this.gpuBuffers) return this.sharedGl;
    const host = getSharedWebGL2Host();
    this.sharedGl = host;
    this.gpuBuffers = host.createBuffers();
    this.unsubscribeContextEvents = host.subscribe({
      onContextLost: () => {
        this.contextLost = true;
        this.lastRenderSignature = '';
        this.seriesCtx.clearRect(0, 0, this.seriesCanvas.width, this.seriesCanvas.height);
      },
      onContextRestored: () => {
        this.contextLost = false;
        this.lastRenderSignature = '';
        if (this.sharedGl) {
          this.gpuBuffers = this.sharedGl.createBuffers();
          this.reuploadAllGpuData();
        }
        this.requestRender();
      },
    });
    this.reuploadAllGpuData();
    return host;
  }

  private reuploadAllGpuData(): void {
    if (
      this.candleSeriesList.length === 0 ||
      this.contextLost ||
      !this.sharedGl ||
      !this.gpuBuffers ||
      this.sharedGl.isLost()
    ) {
      return;
    }
    const store = this.candleSeriesList[0].getStore();
    if (store.count === 0) return;
    const renderer = this.sharedGl.getRenderer();
    renderer.uploadDataTo(this.gpuBuffers, store.ohlc, store.count);
    renderer.uploadVolumeDataTo(this.gpuBuffers, store.volumeInstances, store.count);
    this.syncIndicatorsAndMarkers();
  }

  private onSeriesDataChanged(series: CandleSeries, type: SeriesDataChangeType, index: number): void {
    const store = series.getStore();
    this.viewport.setTotalBars(store.count);
    this.dataVersion++;

    const use2D = this.shouldUseCanvas2D(store.count);
    if (!use2D) {
      const host = this.ensureSharedGl();
      if (!this.contextLost && !host.isLost() && this.gpuBuffers) {
        const renderer = host.getRenderer();
        if (type === 'full') {
          renderer.uploadDataTo(this.gpuBuffers, store.ohlc, store.count);
          renderer.uploadVolumeDataTo(this.gpuBuffers, store.volumeInstances, store.count);
          this.syncIndicatorsAndMarkers();
          this.fitContent();
        } else if (type === 'append') {
          const wasFollowing = this.viewport.isLastBarVisible();
          if (wasFollowing) {
            this.viewport.fromIndex += 1;
          }
          renderer.uploadDataTo(this.gpuBuffers, store.ohlc, store.count);
          renderer.uploadVolumeDataTo(this.gpuBuffers, store.volumeInstances, store.count);
          this.syncIndicatorsAndMarkers();
        } else if (type === 'updateLast') {
          renderer.updateSubDataTo(this.gpuBuffers, store.scratchInstance, index);
          const isUp = store.getClose(index) >= store.getOpen(index) ? 1.0 : 0.0;
          renderer.updateVolumeSubDataTo(this.gpuBuffers, new Float32Array([store.volume[index], isUp]), index);
        } else if (type === 'indicator' || type === 'marker') {
          this.syncIndicatorsAndMarkers();
        }
      } else if (type === 'full') {
        this.fitContent();
      }
    } else if (type === 'full') {
      this.fitContent();
    } else if (type === 'append' && this.viewport.isLastBarVisible()) {
      this.viewport.fromIndex += 1;
    }

    this.requestRender();
  }

  private syncIndicatorsAndMarkers(): void {
    if (
      this.candleSeriesList.length === 0 ||
      this.contextLost ||
      !this.sharedGl ||
      !this.gpuBuffers ||
      this.sharedGl.isLost()
    ) {
      return;
    }
    const store = this.candleSeriesList[0].getStore();
    const renderer = this.sharedGl.getRenderer();

    for (const ind of store.indicators) {
      const rel = store.getIndicatorRelativeF32(ind);
      renderer.uploadIndicatorDataTo(this.gpuBuffers, ind.id, rel);
    }

    const gpuMarkers = store.getMarkersGpuInstances();
    renderer.uploadMarkersDataTo(this.gpuBuffers, gpuMarkers);
  }

  // Feature Toggles and Controls
  setChartType(type: ChartType): void {
    this.chartType = type;
    this.requestRender();
  }

  getChartType(): ChartType {
    return this.chartType;
  }

  setShowVolume(show: boolean): void {
    this.showVolume = show;
    this.requestRender();
  }

  getShowVolume(): boolean {
    return this.showVolume;
  }

  setShowIndicators(show: boolean): void {
    this.showIndicators = show;
    this.requestRender();
  }

  getShowIndicators(): boolean {
    return this.showIndicators;
  }

  setShowMarkers(show: boolean): void {
    this.showMarkers = show;
    this.requestRender();
  }

  getShowMarkers(): boolean {
    return this.showMarkers;
  }

  setShowAxes(show: boolean): void {
    if (this.showAxes !== show) {
      this.showAxes = show;
      this.resize();
    }
  }

  getShowAxes(): boolean {
    return this.showAxes;
  }

  setAllowZoom(allow: boolean): void {
    this.allowZoom = allow;
  }

  getAllowZoom(): boolean {
    return this.allowZoom;
  }

  setAllowPan(allow: boolean): void {
    this.allowPan = allow;
  }

  getAllowPan(): boolean {
    return this.allowPan;
  }

  setShowCrosshair(show: boolean): void {
    this.showCrosshair = show;
    this.requestOverlayRender();
  }

  getShowCrosshair(): boolean {
    return this.showCrosshair;
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.requestRender();
  }

  getTheme(): Theme {
    return this.theme;
  }

  setViewportMode(mode: ViewportMode): void {
    this.viewport.yMode = mode;
  }

  getViewportMode(): ViewportMode {
    return this.viewport.yMode;
  }

  panYByPixels(deltaScreenPy: number): void {
    this.viewport.panYByPixels(deltaScreenPy);
    this.emit('visibleRangeChange', this.viewport.getState());
    this.requestRender();
  }

  zoomYAt(cursorScreenPy: number, zoomFactor: number): void {
    this.viewport.zoomYAt(cursorScreenPy, zoomFactor);
    this.emit('visibleRangeChange', this.viewport.getState());
    this.requestRender();
  }

  addIndicator(indicator: HostIndicator): void {
    if (this.candleSeriesList.length > 0) {
      this.candleSeriesList[0].addIndicator(indicator);
    }
  }

  removeIndicator(id: string): boolean {
    if (this.candleSeriesList.length > 0) {
      if (!this.contextLost && this.sharedGl && this.gpuBuffers && !this.sharedGl.isLost()) {
        this.sharedGl.getRenderer().removeIndicatorDataFrom(this.gpuBuffers, id);
      }
      return this.candleSeriesList[0].removeIndicator(id);
    }
    return false;
  }

  clearIndicators(): void {
    if (this.candleSeriesList.length > 0) {
      this.candleSeriesList[0].clearIndicators();
    }
  }

  addMarker(marker: ChartMarker): void {
    if (this.candleSeriesList.length > 0) {
      this.candleSeriesList[0].addMarker(marker);
    }
  }

  setMarkers(markers: ChartMarker[]): void {
    if (this.candleSeriesList.length > 0) {
      this.candleSeriesList[0].setMarkers(markers);
    }
  }

  clearMarkers(): void {
    if (this.candleSeriesList.length > 0) {
      this.candleSeriesList[0].clearMarkers();
    }
  }

  setVisibleRange(fromIndex: number, toIndex: number): void {
    this.viewport.setVisibleRange(fromIndex, toIndex);
    this.emit('visibleRangeChange', this.viewport.getState());
    this.requestRender();
  }

  fitContent(): void {
    this.viewport.fitContent();
    this.emit('visibleRangeChange', this.viewport.getState());
    this.requestRender();
  }

  getViewport(): Viewport {
    return this.viewport;
  }

  getLayout(): ChartLayout {
    return this.layout;
  }

  getTimeAxis(): TimeAxis {
    return this.timeAxis;
  }

  on<K extends keyof ChartEventMap>(event: K, handler: ChartEventMap[K]): void {
    if (!this.eventListeners[event]) {
      this.eventListeners[event] = [];
    }
    this.eventListeners[event]?.push(handler);
  }

  off<K extends keyof ChartEventMap>(event: K, handler: ChartEventMap[K]): void {
    const list = this.eventListeners[event];
    if (list) {
      this.eventListeners[event] = list.filter((h) => h !== handler) as any;
    }
  }

  private emit<K extends keyof ChartEventMap>(event: K, ...args: Parameters<ChartEventMap[K]>): void {
    const list = this.eventListeners[event];
    if (list) {
      for (const fn of list) {
        (fn as any)(...args);
      }
    }
  }

  requestRender(): void {
    if (!this.renderScheduled) {
      this.renderScheduled = true;
      requestAnimationFrame(() => {
        this.renderScheduled = false;
        this.renderAll();
      });
    }
  }

  requestOverlayRender(): void {
    if (!this.overlayScheduled && !this.renderScheduled) {
      this.overlayScheduled = true;
      requestAnimationFrame(() => {
        this.overlayScheduled = false;
        this.renderOverlay();
      });
    }
  }

  renderSync(waitForGpu: boolean = false): void {
    this.renderAll();
    if (waitForGpu && this.sharedGl) {
      this.sharedGl.finish();
    }
  }

  private renderAll(): void {
    if (this.candleSeriesList.length === 0) return;
    const primarySeries = this.candleSeriesList[0];
    const store = primarySeries.getStore();
    const count = store.count;
    if (count === 0) return;

    const vp = this.viewport;

    // Auto-fit Y from visible range
    const { min, max } = store.getVisibleMinMax(vp.fromIndex, vp.fromIndex + vp.barsVisible);
    vp.updateAutoY(min, max);

    const sig = [
      this.dataVersion,
      this.layout.plotWidthPx,
      this.layout.plotHeightPx,
      this.dpr,
      this.chartType,
      this.showAxes ? 1 : 0,
      this.showVolume ? 1 : 0,
      this.showIndicators ? 1 : 0,
      this.showMarkers ? 1 : 0,
      vp.fromIndex,
      vp.barsVisible,
      vp.yMin,
      vp.yMax,
      this.theme.background,
      this.theme.upColor.join(','),
      this.theme.downColor.join(','),
    ].join('|');
    if (sig === this.lastRenderSignature && !this.contextLost) {
      return;
    }
    this.lastRenderSignature = sig;

    // Visible max volume
    const volMax = store.getVisibleMaxVolume(vp.fromIndex, vp.fromIndex + vp.barsVisible);

    // 1. Static layer (Canvas2D) - background, grid, axes
    this.staticRenderer.render(this.staticCtx, {
      layout: this.layout,
      fromIndex: vp.fromIndex,
      barsVisible: vp.barsVisible,
      yMin: vp.yMin,
      yMax: vp.yMax,
      timeArray: store.time,
      barsCount: count,
      dayStarts: store.dayStarts,
      dayCount: store.dayCount,
      timeAxis: this.timeAxis,
      theme: this.theme,
      showAxes: this.showAxes,
      priceOptions: {
        priceDecimals: this.options.priceDecimals,
      },
    });

    // 2. Series layer (Canvas2D for small static line charts, or shared WebGL2 blitted to 2D)
    if (this.shouldUseCanvas2D(count)) {
      renderLineCanvas2D(this.seriesCtx, {
        ohlc: store.ohlc,
        totalBars: count,
        fromIndex: vp.fromIndex,
        barsVisible: vp.barsVisible,
        yMin: vp.yMin,
        yMax: vp.yMax,
        basePrice: store.basePrice,
        viewportWidthPx: this.layout.plotWidthPx,
        viewportHeightPx: this.layout.plotHeightPx,
        dpr: this.dpr,
        theme: this.theme,
      });
    } else {
      const host = this.ensureSharedGl();
      if (this.gpuBuffers) {
        host.renderAndBlit(this.seriesCtx, this.gpuBuffers, {
          fromIndex: vp.fromIndex,
          barsVisible: vp.barsVisible,
          yMin: vp.yMin,
          yMax: vp.yMax,
          basePrice: store.basePrice,
          totalBars: count,
          viewportWidthPx: this.layout.plotWidthPx,
          viewportHeightPx: this.layout.plotHeightPx,
          dpr: this.dpr,
          theme: this.theme,
          chartType: this.chartType,
          showVolume: this.showVolume,
          volumeMax: volMax,
          showIndicators: this.showIndicators,
          indicators: store.indicators,
          showMarkers: this.showMarkers,
        });
      }
    }

    // 3. Overlay layer (Canvas2D) - crosshair, badges, last-price line, HUD indicators, marker labels
    this.renderOverlay();
  }

  private renderOverlay(): void {
    if (this.candleSeriesList.length === 0) return;
    const store = this.candleSeriesList[0].getStore();
    const vp = this.viewport;

    this.overlayRenderer.render(this.overlayCtx, {
      layout: this.layout,
      crosshair: this.crosshairState,
      store,
      timeAxis: this.timeAxis,
      fromIndex: vp.fromIndex,
      barsVisible: vp.barsVisible,
      yMin: vp.yMin,
      yMax: vp.yMax,
      priceDecimals: this.options.priceDecimals ?? 2,
      theme: this.theme,
      showCrosshair: this.showCrosshair,
      showAxes: this.showAxes,
      showIndicators: this.showIndicators,
      showMarkers: this.showMarkers,
    });
  }

  getMemoryBreakdown(): {
    storeColumnsBytes: number;
    cpuInstanceBufferBytes: number;
    gpuVboBytes: number;
    jsHeapBytes?: number;
    totalEstimatedBytes: number;
  } {
    let storeColumnsBytes = 0;
    for (const s of this.candleSeriesList) {
      const mem = s.getStore().getMemoryUsage();
      storeColumnsBytes += mem.storeBytes;
    }
    const gpuVboBytes = this.gpuBuffers ? getChartGpuBuffersBytes(this.gpuBuffers) : 0;

    let jsHeapBytes: number | undefined;
    if (typeof performance !== 'undefined' && (performance as any).memory?.usedJSHeapSize) {
      jsHeapBytes = (performance as any).memory.usedJSHeapSize;
    }

    const totalEstimatedBytes = storeColumnsBytes + gpuVboBytes;

    return {
      storeColumnsBytes,
      cpuInstanceBufferBytes: 0,
      gpuVboBytes,
      jsHeapBytes,
      totalEstimatedBytes,
    };
  }

  getRendererKind(): 'shared-webgl2' | 'canvas2d' {
    const count = this.candleSeriesList.length > 0 ? this.candleSeriesList[0].getStore().count : 0;
    return this.shouldUseCanvas2D(count) ? 'canvas2d' : 'shared-webgl2';
  }

  isContextLost(): boolean {
    if (this.getRendererKind() === 'canvas2d') return false;
    return this.contextLost || (this.sharedGl ? this.sharedGl.isLost() : false);
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    this.interactionHandler.detach();
    if (this.unsubscribeContextEvents) {
      this.unsubscribeContextEvents();
      this.unsubscribeContextEvents = null;
    }
    if (this.sharedGl && this.gpuBuffers) {
      this.sharedGl.destroyBuffers(this.gpuBuffers);
      this.gpuBuffers = null;
    }
    this.container.innerHTML = '';
  }
}

export function createChart(container: HTMLElement, options?: ChartOptions): Chart {
  return new Chart(container, options);
}
