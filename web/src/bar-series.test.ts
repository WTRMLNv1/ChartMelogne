import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  SignedBarChart,
  bucketBarValues,
  computeBarLayout,
  computeBarRange,
  hitTestBar,
  validateBarSeries,
  type BarHoverInfo,
  type BarOverflow,
} from './bar-series.js';
import { paddingAll, paddingSymmetric } from './padding.js';

function isSnapped(v: number): boolean {
  return Math.abs(v - Math.round(v)) < 1e-5;
}

describe('Signed bar series layout', () => {
  test('rejects mismatched label length', () => {
    assert.throws(
      () => validateBarSeries({ values: [1, 2], labels: ['a'] }),
      /label length/
    );
  });

  test('empty series and oversized padding clamp to zero', () => {
    const empty = computeBarLayout([], 200, 100, { padding: paddingAll(0) });
    assert.deepStrictEqual(empty.range, { min: 0, max: 1 });
    assert.strictEqual(empty.zeroY, 100);
    assert.strictEqual(empty.bars.length, 0);

    const tiny = computeBarLayout([10, -10], 10, 10, { padding: paddingAll(8) });
    assert.strictEqual(tiny.plotRect.width, 0);
    assert.strictEqual(tiny.plotRect.height, 0);
    assert.strictEqual(tiny.bars.length, 0);
  });

  test('all-zero uses unit range and 2px grey stubs', () => {
    const range = computeBarRange([0, 0, 0]);
    assert.deepStrictEqual(range, { min: 0, max: 1 });
    const layout = computeBarLayout([0, 0, 0], 300, 100, { padding: paddingAll(0) });
    assert.strictEqual(layout.bars.length, 3);
    assert.ok(layout.bars.every((b) => b.isZeroStub && b.height === 2));
  });

  test('all-positive anchors zero at bottom', () => {
    const layout = computeBarLayout([10, 20, 40], 300, 100, { padding: paddingAll(0) });
    assert.deepStrictEqual(layout.range, { min: 0, max: 40 });
    assert.strictEqual(layout.zeroY, 100);
    for (const b of layout.bars) {
      assert.strictEqual(b.isPositive, true);
      assert.ok(isSnapped(b.x) && isSnapped(b.y) && isSnapped(b.width) && isSnapped(b.height));
      assert.strictEqual(b.y + b.height, layout.zeroY);
    }
    assert.strictEqual(layout.bars[0].height, 25);
    assert.strictEqual(layout.bars[1].height, 50);
    assert.strictEqual(layout.bars[2].height, 100);
  });

  test('all-negative anchors zero at top with padding', () => {
    const layout = computeBarLayout([-5, -20], 460, 220, { padding: paddingSymmetric(8, 8) });
    assert.deepStrictEqual(layout.range, { min: -20, max: 0 });
    assert.strictEqual(layout.zeroY, 8);
    for (const b of layout.bars) {
      assert.strictEqual(b.isPositive, false);
      assert.strictEqual(b.y, 8);
      assert.ok(isSnapped(b.x) && isSnapped(b.y) && isSnapped(b.width) && isSnapped(b.height));
      assert.ok(b.y + b.height <= 212);
    }
    assert.strictEqual(layout.bars[1].y + layout.bars[1].height, 212);
  });

  test('mixed values split around zero baseline', () => {
    const layout = computeBarLayout([-50, 50, -25, 0], 400, 100, { padding: paddingAll(0) });
    assert.deepStrictEqual(layout.range, { min: -50, max: 50 });
    assert.strictEqual(layout.zeroY, 50);
    assert.strictEqual(layout.bars[0].y, 50);
    assert.strictEqual(layout.bars[0].height, 50);
    assert.strictEqual(layout.bars[1].y, 0);
    assert.strictEqual(layout.bars[1].height, 50);
    assert.strictEqual(layout.bars[2].y, 50);
    assert.strictEqual(layout.bars[2].height, 25);
    assert.strictEqual(layout.bars[3].isZeroStub, true);
    assert.strictEqual(layout.bars[3].height, 2);
  });

  test('single-value input', () => {
    const layout = computeBarLayout([42], 100, 80, { gapRatio: 0.2, padding: paddingAll(0) });
    assert.strictEqual(layout.bars.length, 1);
    assert.strictEqual(layout.bars[0].x, 10);
    assert.strictEqual(layout.bars[0].width, 80);
    assert.strictEqual(layout.bars[0].y, 0);
    assert.strictEqual(layout.bars[0].height, 80);
  });

  test('500 bars in 460px card bucket into 444 minmax columns in bounds', () => {
    const values = Array.from({ length: 500 }, (_, i) =>
      i % 50 === 0 ? 0 : Math.sin(i * 0.37) * 1000
    );
    const layout = computeBarLayout(values, 460, 220, { padding: paddingAll(8) });
    assert.strictEqual(layout.isBucketed, true);
    assert.strictEqual(layout.isMinmaxColumns, true);
    assert.strictEqual(layout.totalSlots, 444);
    assert.strictEqual(layout.buckets.buckets[0].startIndex, 0);
    assert.strictEqual(layout.buckets.buckets[443].endIndex, 500);
    for (const b of layout.bars) {
      assert.strictEqual(b.width, 1);
      assert.ok(b.height >= 1);
      assert.ok(b.x >= layout.plotRect.x && b.x + b.width <= layout.plotRect.x + layout.plotRect.width);
      assert.ok(b.y >= layout.plotRect.y && b.y + b.height <= layout.plotRect.y + layout.plotRect.height);
    }
  });

  test('exact fit and one more than fits in both minmax and aggregate modes', () => {
    const vals100 = Array.from({ length: 100 }, (_, i) => i + 1);
    const vals101 = Array.from({ length: 101 }, (_, i) => i + 1);

    // MinMax: width 100 -> 100 fits, 101 overflows into 100 columns
    const exactMM = computeBarLayout(vals100, 100, 80, { padding: paddingAll(0) });
    assert.strictEqual(exactMM.isBucketed, false);
    assert.strictEqual(exactMM.bars.length, 100);

    const overMM = computeBarLayout(vals101, 100, 80, { padding: paddingAll(0) });
    assert.strictEqual(overMM.isBucketed, true);
    assert.strictEqual(overMM.isMinmaxColumns, true);
    assert.strictEqual(overMM.totalSlots, 100);
    assert.strictEqual(overMM.buckets.buckets[99].endIndex, 101);

    // Aggregate: width 400, default minSlotPx 4 -> 100 fits, 101 overflows into 51 buckets (50x2 + 1x1)
    const agg: BarOverflow = { mode: 'aggregate', func: 'sum' };
    const exactAgg = computeBarLayout(vals100, 400, 80, { padding: paddingAll(0), overflow: agg });
    assert.strictEqual(exactAgg.isBucketed, false);
    assert.strictEqual(exactAgg.totalSlots, 100);

    const overAgg = computeBarLayout(vals101, 400, 80, { padding: paddingAll(0), overflow: agg });
    assert.strictEqual(overAgg.isBucketed, true);
    assert.strictEqual(overAgg.isMinmaxColumns, false);
    assert.strictEqual(overAgg.totalSlots, 51);
    assert.ok(overAgg.slotWidth >= 4);
    const last = overAgg.buckets.buckets[50];
    assert.strictEqual(last.endIndex - last.startIndex, 1);
    assert.deepStrictEqual(last.value, { kind: 'single', value: 101 });
    assert.deepStrictEqual(overAgg.range, { min: 0, max: 199 }); // max sum = 99 + 100
  });

  test('aggregate_fn (sum, mean, last), all-NaN missing, and all-negative', () => {
    const values = [10, Number.NaN, 20, Number.NaN, Number.NaN, Number.NaN];
    const sumB = bucketBarValues(values, 8, { mode: 'aggregate', func: 'sum' });
    assert.deepStrictEqual(sumB.buckets[0].value, { kind: 'single', value: 30 });
    assert.deepStrictEqual(sumB.buckets[1].value, { kind: 'missing' });
    assert.deepStrictEqual(sumB.range, { min: 0, max: 30 });

    const meanB = bucketBarValues(values, 8, { mode: 'aggregate', func: 'mean' });
    assert.deepStrictEqual(meanB.buckets[0].value, { kind: 'single', value: 15 });
    assert.deepStrictEqual(meanB.buckets[1].value, { kind: 'missing' });
    assert.deepStrictEqual(meanB.range, { min: 0, max: 15 });

    const lastB = bucketBarValues(values, 8, { mode: 'aggregate', func: 'last' });
    assert.deepStrictEqual(lastB.buckets[0].value, { kind: 'single', value: 20 });
    assert.deepStrictEqual(lastB.buckets[1].value, { kind: 'missing' });
    assert.deepStrictEqual(lastB.range, { min: 0, max: 20 });

    const allNan = Array.from({ length: 10 }, () => Number.NaN);
    for (const ov of [
      { mode: 'minmax' } as BarOverflow,
      { mode: 'aggregate', func: 'sum' } as BarOverflow,
      { mode: 'aggregate', func: 'mean' } as BarOverflow,
      { mode: 'aggregate', func: 'last' } as BarOverflow,
    ]) {
      const l = computeBarLayout(allNan, 4, 50, { padding: paddingAll(0), overflow: ov });
      assert.strictEqual(l.bars.length, 0);
      assert.deepStrictEqual(l.range, { min: 0, max: 1 });
      assert.strictEqual(hitTestBar(allNan, l, 2, 25), null);
    }

    const neg = [-10, -40, -20, -5];
    const lNeg = computeBarLayout(neg, 2, 100, { padding: paddingAll(0) });
    assert.deepStrictEqual(lNeg.range, { min: -40, max: 0 });
    assert.strictEqual(lNeg.zeroY, 0);
    assert.ok(lNeg.bars.every((b) => !b.isPositive && b.y === 0));
  });

  test('physical plot width scales properly at DPR 1.5 and 2', () => {
    const values = Array.from({ length: 500 }, (_, i) => (i % 2 === 0 ? 100 : -50));
    const pad = paddingAll(8);

    // Logical 460x220 at DPR 1.0 -> plotWidth 444 -> MinMax buckets to 444
    const l1 = computeBarLayout(values, 460, 220, { padding: pad, overflow: { mode: 'minmax' } }, 1);
    assert.strictEqual(l1.plotRect.width, 444);
    assert.strictEqual(l1.isBucketed, true);
    assert.strictEqual(l1.totalSlots, 444);

    // Logical 460x220 at DPR 1.5 -> 690x330, plotWidth 666 -> 500 fits in MinMax
    const l15MM = computeBarLayout(values, 690, 330, { padding: pad, overflow: { mode: 'minmax' } }, 1.5);
    assert.strictEqual(l15MM.plotRect.width, 666);
    assert.strictEqual(l15MM.isBucketed, false);
    assert.strictEqual(l15MM.totalSlots, 500);

    // Logical 460x220 at DPR 1.5, Aggregate minSlotPx 4 -> maxSlots 166, size 4 -> 125 buckets
    const l15Agg = computeBarLayout(
      values,
      690,
      330,
      { padding: pad, overflow: { mode: 'aggregate', func: 'mean' } },
      1.5
    );
    assert.strictEqual(l15Agg.isBucketed, true);
    assert.strictEqual(l15Agg.totalSlots, 125);
    assert.ok(l15Agg.slotWidth >= 4);

    // Logical 460x220 at DPR 2.0 -> 920x440, plotWidth 888 -> Aggregate maxSlots 222, size 3 -> 167 buckets
    const l2Agg = computeBarLayout(
      values,
      920,
      440,
      { padding: pad, overflow: { mode: 'aggregate', func: 'sum' } },
      2
    );
    assert.strictEqual(l2Agg.plotRect.width, 888);
    assert.strictEqual(l2Agg.isBucketed, true);
    assert.strictEqual(l2Agg.totalSlots, 167);
    assert.ok(l2Agg.slotWidth >= 4);
  });

  test('hit-test uses padded plot area and skips NaN', () => {
    const values = [10, Number.NaN, 0, -20];
    const layout = computeBarLayout(values, 120, 60, { padding: paddingAll(10) });
    assert.strictEqual(hitTestBar(values, layout, 5, 30), null);
    assert.strictEqual(hitTestBar(values, layout, 115, 30), null);
    assert.strictEqual(hitTestBar(values, layout, 20, 5), null);
    assert.strictEqual(hitTestBar(values, layout, 20, 30), 0);
    assert.strictEqual(hitTestBar(values, layout, 45, 30), null);
    assert.strictEqual(hitTestBar(values, layout, 70, 30), 2);
    assert.strictEqual(hitTestBar(values, layout, 95, 30), 3);
  });

  test('SignedBarChart setData/setStyle/hover caches layout across hover and reports bucket info', () => {
    const calls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
    const ctx = {
      fillStyle: '',
      fillRect(x: number, y: number, w: number, h: number) {
        calls.push({ x, y, w, h, fillStyle: this.fillStyle });
      },
    };
    const canvas = {
      width: 200,
      height: 100,
      clientWidth: 200,
      clientHeight: 100,
      getContext(type: string) {
        return type === '2d' ? ctx : null;
      },
    } as unknown as HTMLCanvasElement;

    let lastHover: BarHoverInfo | null = null;
    const chart = new SignedBarChart(canvas, {
      dpr: 1,
      style: { padding: paddingAll(0) },
      onHover: (info) => {
        lastHover = info;
      },
    });
    chart.setData({ values: [10, -10], labels: ['Mon', 'Tue'] });
    const initialLayout = chart.getLayout();
    const basePosColor = calls[2].fillStyle;
    assert.strictEqual(calls.length, 4); // bg + zero line + 2 bars

    // Hover bar 0 -> brightens color, emits label + value, does NOT recompute layout
    calls.length = 0;
    const hit = chart.hoverAt(50, 50);
    assert.strictEqual(chart.getLayout(), initialLayout);
    assert.deepStrictEqual(hit, {
      index: 0,
      startIndex: 0,
      endIndex: 1,
      isBucketed: false,
      mode: 'none',
      value: 10,
      label: 'Mon',
      firstLabel: 'Mon',
      lastLabel: 'Mon',
      xCss: 50,
      yCss: 50,
    });
    assert.deepStrictEqual(lastHover, hit);
    assert.notStrictEqual(calls[2].fillStyle, basePosColor);

    // Disable tooltip -> clears hover and stops brightening
    calls.length = 0;
    chart.setStyle({ showZeroLine: false, showTooltip: false });
    assert.strictEqual(lastHover, null);
    assert.strictEqual(calls.length, 3); // bg + 2 bars
    assert.strictEqual(calls[1].fillStyle, basePosColor);

    // Bucketed minmax tooltip (unlabeled -> #start–end, low/high)
    chart.setStyle({ showTooltip: true, overflow: { mode: 'minmax' } });
    chart.setData({ values: [-50, 80, -30, 10] });
    canvas.width = 2;
    chart.resize(2, 100);
    const mmHit = chart.hoverAt(0.5, 50);
    assert.strictEqual(mmHit?.mode, 'minmax');
    assert.strictEqual(mmHit?.label, '#1–2');
    assert.strictEqual(mmHit?.low, -50);
    assert.strictEqual(mmHit?.high, 80);

    // Bucketed aggregate tooltip (labeled -> first – last, combined value)
    chart.resize(8, 100);
    chart.setStyle({ overflow: { mode: 'aggregate', func: 'sum' } });
    chart.setData({ values: [10, 20, 30, 40], labels: ['D1', 'D2', 'D3', 'D4'] });
    const aggHit = chart.hoverAt(2, 50);
    assert.strictEqual(aggHit?.mode, 'aggregate');
    assert.strictEqual(aggHit?.label, 'D1 – D2');
    assert.strictEqual(aggHit?.value, 30);

    assert.throws(() => chart.setData({ values: [1, 2], labels: ['only-one'] }));
  });
});
