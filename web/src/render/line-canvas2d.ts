import type { Theme } from '../types.js';

export interface LineCanvas2DParams {
  ohlc: Float32Array;
  totalBars: number;
  fromIndex: number;
  barsVisible: number;
  yMin: number;
  yMax: number;
  basePrice: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  dpr: number;
  theme: Theme;
  lineWidth?: number;
}

function rgbaToCss(c: [number, number, number, number]): string {
  const r = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
  const g = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
  const b = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
  const a = Math.min(1, Math.max(0, c[3]));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Plain Canvas2D renderer for small, non-interactive line charts.
 * Matches the geometry, color, NaN gap handling, and stroke width of
 * `LINE_VERTEX_SHADER` (`isArea = 0.0`) without touching WebGL2.
 */
export function renderLineCanvas2D(ctx: CanvasRenderingContext2D, params: LineCanvas2DParams): void {
  const {
    ohlc,
    totalBars,
    fromIndex,
    barsVisible,
    yMin,
    yMax,
    basePrice,
    viewportWidthPx,
    viewportHeightPx,
    dpr,
    theme,
    lineWidth = 2.0,
  } = params;

  ctx.clearRect(0, 0, viewportWidthPx, viewportHeightPx);
  if (totalBars < 2 || viewportWidthPx <= 0 || viewportHeightPx <= 0 || barsVisible <= 0) {
    return;
  }

  const firstVisible = Math.max(0, Math.floor(fromIndex - 2));
  const lastVisible = Math.min(totalBars - 1, Math.ceil(fromIndex + barsVisible + 2));
  if (lastVisible <= firstVisible) {
    return;
  }

  const pxPerBar = viewportWidthPx / barsVisible;
  const ySpan = yMax - yMin;
  const yScale = ySpan > 0 ? viewportHeightPx / ySpan : 1.0;
  const yOffset = yMin - basePrice;

  ctx.strokeStyle = rgbaToCss(theme.upColor);
  ctx.lineWidth = Math.max(2.0, lineWidth * dpr);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.beginPath();

  let drawing = false;
  for (let i = firstVisible; i <= lastVisible; i++) {
    const closeRel = ohlc[i * 4 + 3];
    if (Number.isNaN(closeRel)) {
      drawing = false;
      continue;
    }
    const x = (i + 0.5 - fromIndex) * pxPerBar;
    const y = viewportHeightPx - (closeRel - yOffset) * yScale;
    if (!drawing) {
      ctx.moveTo(x, y);
      drawing = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}
