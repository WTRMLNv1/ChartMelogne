import type { ChartLayout } from './static-axis-renderer.js';
import type { TimeAxis } from '../axis/time-axis.js';
import type { CandleStore } from '../data/candle-store.js';
import type { Theme } from '../types.js';

export interface CrosshairState {
  screenX: number; // in device pixels
  screenY: number; // in device pixels (top-down)
  active: boolean;
}

export interface OverlayRenderParams {
  layout: ChartLayout;
  crosshair: CrosshairState;
  store: CandleStore;
  timeAxis: TimeAxis;
  fromIndex: number;
  barsVisible: number;
  yMin: number;
  yMax: number;
  priceDecimals?: number;
  theme: Theme;
  showCrosshair?: boolean;
  showAxes?: boolean;
  showIndicators?: boolean;
  showMarkers?: boolean;
}

export class OverlayRenderer {
  render(ctx: CanvasRenderingContext2D, params: OverlayRenderParams): void {
    const {
      layout,
      crosshair,
      store,
      timeAxis,
      fromIndex,
      barsVisible,
      yMin,
      yMax,
      priceDecimals = 2,
      theme,
      showCrosshair = true,
      showAxes = true,
      showIndicators = true,
      showMarkers = true,
    } = params;

    const { widthPx, heightPx, plotWidthPx, plotHeightPx, dpr } = layout;

    // Clear overlay
    ctx.clearRect(0, 0, widthPx, heightPx);

    if (store.count === 0 || plotWidthPx <= 0 || plotHeightPx <= 0) return;

    const pxPerBar = plotWidthPx / barsVisible;
    const ySpan = yMax - yMin;
    const yScale = ySpan > 0 ? plotHeightPx / ySpan : 1;

    const toScreenY = (price: number) => plotHeightPx - (price - yMin) * yScale;
    const toPrice = (screenY: number) => yMin + (plotHeightPx - screenY) / yScale;

    const lastIdx = store.count - 1;
    const lastClose = store.getClose(lastIdx);
    const lastOpen = store.getOpen(lastIdx);
    const isLastUp = lastClose >= lastOpen;
    const lastColor = isLastUp ? (theme.upColorHex ?? '#089981') : (theme.downColorHex ?? '#f23645');

    // 1. Last Price Line and Badge
    const lastY = Math.floor(toScreenY(lastClose)) + 0.5;
    if (lastY >= 0 && lastY <= plotHeightPx) {
      // Dashed line across plot area
      ctx.save();
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.strokeStyle = lastColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, lastY);
      ctx.lineTo(plotWidthPx, lastY);
      ctx.stroke();
      ctx.restore();

      // Last price badge on price axis (if axes enabled)
      if (showAxes) {
        const badgeH = Math.round(18 * dpr);
        const badgeW = Math.round(56 * dpr);
        const badgeX = plotWidthPx + 2 * dpr;
        const badgeY = Math.round(lastY - badgeH * 0.5);

        ctx.fillStyle = lastColor;
        this.drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 3 * dpr);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.round(10 * dpr)}px ${theme.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lastClose.toFixed(priceDecimals), badgeX + badgeW * 0.5, lastY);
      }
    }

    // Determine active hovered index (or default to last bar)
    let activeBarIndex = lastIdx;
    const isHoverActive =
      showCrosshair &&
      crosshair.active &&
      crosshair.screenX >= 0 &&
      crosshair.screenX <= plotWidthPx &&
      crosshair.screenY >= 0 &&
      crosshair.screenY <= plotHeightPx;

    if (isHoverActive) {
      activeBarIndex = Math.min(
        store.count - 1,
        Math.max(0, Math.round(fromIndex + crosshair.screenX / pxPerBar - 0.5))
      );
      const snappedCenterX = Math.floor((activeBarIndex + 0.5 - fromIndex) * pxPerBar) + 0.5;

      // Crosshair lines
      ctx.save();
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      ctx.strokeStyle = theme.crosshair || '#9598a1';
      ctx.lineWidth = 1;

      // Vertical line
      ctx.beginPath();
      ctx.moveTo(snappedCenterX, 0);
      ctx.lineTo(snappedCenterX, plotHeightPx);
      ctx.stroke();

      // Horizontal line
      ctx.beginPath();
      ctx.moveTo(0, crosshair.screenY);
      ctx.lineTo(plotWidthPx, crosshair.screenY);
      ctx.stroke();
      ctx.restore();

      // Price Badge on Price Axis
      if (showAxes) {
        const hoverPrice = toPrice(crosshair.screenY);
        const pBadgeH = Math.round(18 * dpr);
        const pBadgeW = Math.round(56 * dpr);
        const pBadgeX = plotWidthPx + 2 * dpr;
        const pBadgeY = Math.round(crosshair.screenY - pBadgeH * 0.5);

        ctx.fillStyle = '#363a45';
        this.drawRoundedRect(ctx, pBadgeX, pBadgeY, pBadgeW, pBadgeH, 3 * dpr);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.font = `${Math.round(10 * dpr)}px ${theme.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(hoverPrice.toFixed(priceDecimals), pBadgeX + pBadgeW * 0.5, crosshair.screenY);

        // Time Badge on Time Axis
        const hoverTime = store.time[activeBarIndex];
        const timeParts = timeAxis.getLocalParts(hoverTime);
        const timeLabel = `${timeParts.day} ${timeParts.hours.toString().padStart(2, '0')}:${timeParts.minutes.toString().padStart(2, '0')}`;

        const tBadgeH = Math.round(18 * dpr);
        const tBadgeW = Math.round(70 * dpr);
        const tBadgeX = Math.round(snappedCenterX - tBadgeW * 0.5);
        const tBadgeY = plotHeightPx + 2 * dpr;

        ctx.fillStyle = '#363a45';
        this.drawRoundedRect(ctx, tBadgeX, tBadgeY, tBadgeW, tBadgeH, 3 * dpr);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.font = `${Math.round(10 * dpr)}px ${theme.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(timeLabel, snappedCenterX, tBadgeY + tBadgeH * 0.5);
      }
    }

    // 2. Top-left Candle Info Bar (OHLCV)
    const o = store.getOpen(activeBarIndex);
    const h = store.getHigh(activeBarIndex);
    const l = store.getLow(activeBarIndex);
    const c = store.getClose(activeBarIndex);
    const v = store.volume[activeBarIndex];
    const isUp = c >= o;
    const ohlcColor = isUp ? (theme.upColorHex ?? '#089981') : (theme.downColorHex ?? '#f23645');

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `${Math.round(11 * dpr)}px ${theme.fontFamily}`;

    let textX = 12 * dpr;
    const textY = 10 * dpr;

    const drawLabelVal = (lbl: string, val: string, color: string) => {
      ctx.fillStyle = theme.axisText;
      ctx.fillText(lbl, textX, textY);
      textX += ctx.measureText(lbl).width + 3 * dpr;

      ctx.fillStyle = color;
      ctx.fillText(val, textX, textY);
      textX += ctx.measureText(val).width + 10 * dpr;
    };

    drawLabelVal('O', o.toFixed(priceDecimals), ohlcColor);
    drawLabelVal('H', h.toFixed(priceDecimals), ohlcColor);
    drawLabelVal('L', l.toFixed(priceDecimals), ohlcColor);
    drawLabelVal('C', c.toFixed(priceDecimals), ohlcColor);
    drawLabelVal('Vol', v.toLocaleString(), theme.axisText);

    // 3. Technical Indicator HUD List
    if (showIndicators && store.indicators.length > 0) {
      let indY = textY + 16 * dpr;
      for (const ind of store.indicators) {
        if (ind.visible === false) continue;
        let indX = 12 * dpr;

        // Colored swatch dot
        const dotR = 4 * dpr;
        ctx.fillStyle = `rgba(${Math.round(ind.color[0] * 255)}, ${Math.round(ind.color[1] * 255)}, ${Math.round(ind.color[2] * 255)}, ${ind.color[3]})`;
        ctx.beginPath();
        ctx.arc(indX + dotR, indY + dotR + 1, dotR, 0, Math.PI * 2);
        ctx.fill();

        indX += dotR * 2 + 5 * dpr;

        // Indicator name
        ctx.fillStyle = theme.axisText;
        ctx.fillText(ind.name, indX, indY);
        indX += ctx.measureText(ind.name).width + 5 * dpr;

        // Indicator value at activeBarIndex
        const rawVal = ind.values[activeBarIndex];
        const valStr = rawVal !== null && rawVal !== undefined && !Number.isNaN(rawVal)
          ? (rawVal as number).toFixed(priceDecimals)
          : '—';

        ctx.fillStyle = '#ffffff';
        ctx.fillText(valStr, indX, indY);

        indY += 15 * dpr;
      }
    }

    // 4. Signal Marker Text Labels
    if (showMarkers && store.markers.length > 0) {
      ctx.font = `bold ${Math.round(9 * dpr)}px ${theme.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const m of store.markers) {
        if (!m.text) continue;
        const barIdx = store.resolveMarkerBarIndex(m);
        if (barIdx < fromIndex - 2 || barIdx > fromIndex + barsVisible + 2) continue;

        const anchorX = Math.floor((barIdx + 0.5 - fromIndex) * pxPerBar) + 0.5;
        const isUpMarker = m.direction === 'up';

        // Approximate screen Y position
        const yPrice = isUpMarker ? store.getLow(barIdx) : store.getHigh(barIdx);
        const anchorY = toScreenY(yPrice);
        const size = (m.size ?? 10.0) * dpr;
        const tagY = isUpMarker ? anchorY + size * 1.5 + 4 * dpr : anchorY - size * 1.5 - 4 * dpr;

        const textWidth = ctx.measureText(m.text).width;
        const padX = 4 * dpr;
        const padY = 2 * dpr;
        const pillW = textWidth + padX * 2;
        const pillH = 12 * dpr + padY * 2;

        ctx.fillStyle = isUpMarker ? '#089981' : '#ef5350';
        this.drawRoundedRect(ctx, anchorX - pillW * 0.5, tagY - pillH * 0.5, pillW, pillH, 3 * dpr);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.fillText(m.text, anchorX, tagY);
      }
    }
  }

  private drawRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
