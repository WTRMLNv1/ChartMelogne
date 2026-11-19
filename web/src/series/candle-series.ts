import { CandleStore } from '../data/candle-store.js';
import type { Bar, CandleData, CandleSeriesOptions, ChartMarker, HostIndicator } from '../types.js';

export type SeriesDataChangeType = 'full' | 'append' | 'updateLast' | 'indicator' | 'marker';

export class CandleSeries {
  private store: CandleStore;
  private onDataChanged?: (type: SeriesDataChangeType, index: number) => void;

  constructor(options: CandleSeriesOptions = {}, onDataChanged?: (type: SeriesDataChangeType, index: number) => void) {
    this.store = new CandleStore(options.capacity ?? 1024, options.utcOffsetMinutes ?? 330);
    this.onDataChanged = onDataChanged;
  }

  getStore(): CandleStore {
    return this.store;
  }

  get count(): number {
    return this.store.count;
  }

  setData(data: CandleData): void {
    this.store.setData(data);
    this.onDataChanged?.('full', 0);
  }

  append(bar: Bar): number {
    const idx = this.store.append(bar);
    this.onDataChanged?.('append', idx);
    return idx;
  }

  updateLast(bar: Bar): number {
    const idx = this.store.updateLast(bar);
    this.onDataChanged?.('updateLast', idx);
    return idx;
  }

  addIndicator(indicator: HostIndicator): void {
    this.store.addIndicator(indicator);
    this.onDataChanged?.('indicator', 0);
  }

  removeIndicator(id: string): boolean {
    const res = this.store.removeIndicator(id);
    if (res) {
      this.onDataChanged?.('indicator', 0);
    }
    return res;
  }

  clearIndicators(): void {
    this.store.clearIndicators();
    this.onDataChanged?.('indicator', 0);
  }

  getIndicators(): HostIndicator[] {
    return this.store.indicators;
  }

  addMarker(marker: ChartMarker): void {
    this.store.addMarker(marker);
    this.onDataChanged?.('marker', 0);
  }

  setMarkers(markers: ChartMarker[]): void {
    this.store.setMarkers(markers);
    this.onDataChanged?.('marker', 0);
  }

  clearMarkers(): void {
    this.store.clearMarkers();
    this.onDataChanged?.('marker', 0);
  }

  getMarkers(): ChartMarker[] {
    return this.store.markers;
  }
}
