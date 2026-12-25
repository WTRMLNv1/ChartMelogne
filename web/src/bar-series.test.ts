import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  SignedBarChart,
  computeBarLayout,
  computeBarRange,
  hitTestBar,
  validateBarSeries,
  type BarHoverInfo,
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

  test('500 bars in 460px card stay visible and in bounds', () => {
    const values = Array.from({ length: 500 }, (_, i) =>
      i % 50 === 0 ? 0 : Math.sin(i * 0.37) * 1000
    );
    const layout = computeBarLayout(values, 460, 220, { padding: paddingAll(8) });
    assert.strictEqual(layout.bars.length, 500);
    for (const b of layout.bars) {
      assert.ok(b.width >= 1);
      assert.ok(b.height >= 1);
      assert.ok(b.x >= layout.plotRect.x && b.x + b.width <= layout.plotRect.x + layout.plotRect.width);
      assert.ok(b.y >= layout.plotRect.y && b.y + b.height <= layout.plotRect.y + layout.plotRect.height);
    }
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

  test('SignedBarChart setData/setStyle/hover draws via fillRect and brightens hovered bar', () => {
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
    const basePosColor = calls[2].fillStyle;
    assert.strictEqual(calls.length, 4); // bg + zero line + 2 bars

    // Hover bar 0 -> brightens color and emits label + value
    calls.length = 0;
    const hit = chart.hoverAt(50, 50);
    assert.deepStrictEqual(hit, { index: 0, value: 10, label: 'Mon', xCss: 50, yCss: 50 });
    assert.deepStrictEqual(lastHover, hit);
    assert.notStrictEqual(calls[2].fillStyle, basePosColor);

    // Disable tooltip -> clears hover and stops brightening
    calls.length = 0;
    chart.setStyle({ showZeroLine: false, showTooltip: false });
    assert.strictEqual(lastHover, null);
    assert.strictEqual(calls.length, 3); // bg + 2 bars
    assert.strictEqual(calls[1].fillStyle, basePosColor);

    assert.throws(() => chart.setData({ values: [1, 2], labels: ['only-one'] }));
  });
});
