import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  SignedBarChart,
  computeBarLayout,
  computeBarRange,
  validateBarSeries,
} from './bar-series.js';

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

  test('empty series', () => {
    const layout = computeBarLayout([], 200, 100);
    assert.deepStrictEqual(layout.range, { min: 0, max: 1 });
    assert.strictEqual(layout.zeroY, 100);
    assert.strictEqual(layout.bars.length, 0);
  });

  test('all-zero uses unit range', () => {
    const range = computeBarRange([0, 0, 0]);
    assert.deepStrictEqual(range, { min: 0, max: 1 });
    const layout = computeBarLayout([0, 0, 0], 300, 100);
    assert.strictEqual(layout.bars.length, 3);
    assert.ok(layout.bars.every((b) => b.height === 0));
  });

  test('all-positive anchors zero at bottom', () => {
    const layout = computeBarLayout([10, 20, 40], 300, 100);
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

  test('all-negative anchors zero at top', () => {
    const layout = computeBarLayout([-5, -20], 200, 100);
    assert.deepStrictEqual(layout.range, { min: -20, max: 0 });
    assert.strictEqual(layout.zeroY, 0);
    for (const b of layout.bars) {
      assert.strictEqual(b.isPositive, false);
      assert.strictEqual(b.y, 0);
      assert.ok(isSnapped(b.x) && isSnapped(b.y) && isSnapped(b.width) && isSnapped(b.height));
    }
    assert.strictEqual(layout.bars[0].height, 25);
    assert.strictEqual(layout.bars[1].height, 100);
  });

  test('mixed values split around zero baseline', () => {
    const layout = computeBarLayout([-50, 50, -25, 0], 400, 100);
    assert.deepStrictEqual(layout.range, { min: -50, max: 50 });
    assert.strictEqual(layout.zeroY, 50);
    assert.strictEqual(layout.bars[0].y, 50);
    assert.strictEqual(layout.bars[0].height, 50);
    assert.strictEqual(layout.bars[1].y, 0);
    assert.strictEqual(layout.bars[1].height, 50);
    assert.strictEqual(layout.bars[2].y, 50);
    assert.strictEqual(layout.bars[2].height, 25);
    assert.strictEqual(layout.bars[3].height, 0);
  });

  test('single-value input', () => {
    const layout = computeBarLayout([42], 100, 80, { gapRatio: 0.2 });
    assert.strictEqual(layout.bars.length, 1);
    assert.strictEqual(layout.bars[0].x, 10);
    assert.strictEqual(layout.bars[0].width, 80);
    assert.strictEqual(layout.bars[0].y, 0);
    assert.strictEqual(layout.bars[0].height, 80);
  });

  test('NaN skipped and tiny non-zero gets at least 1px', () => {
    const layout = computeBarLayout([1000, Number.NaN, 0.001, -0.001], 400, 100);
    assert.strictEqual(layout.bars.length, 3);
    assert.strictEqual(layout.bars[0].index, 0);
    assert.strictEqual(layout.bars[1].index, 2);
    assert.strictEqual(layout.bars[2].index, 3);
    assert.ok(layout.bars[1].height >= 1);
    assert.ok(layout.bars[2].height >= 1);
  });

  test('SignedBarChart setData/setStyle draws via fillRect', () => {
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

    const chart = new SignedBarChart(canvas, { dpr: 1 });
    chart.setData({ values: [10, -10], labels: ['Mon', 'Tue'] });
    // background + 2 bars + zero line
    assert.strictEqual(calls.length, 4);
    assert.deepStrictEqual(chart.getData().labels, ['Mon', 'Tue']);

    calls.length = 0;
    chart.setStyle({ showZeroLine: false });
    // background + 2 bars (no zero line)
    assert.strictEqual(calls.length, 3);

    assert.throws(() => chart.setData({ values: [1, 2], labels: ['only-one'] }));
  });
});
