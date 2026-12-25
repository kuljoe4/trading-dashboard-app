import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatCompactAxisValue,
  computeLinearYAxisTicks,
  computeDivergingYAxisScale,
  buildSeriesXAxisLayout,
  TOD_HOUR_GROUPS,
} from '../utils/chartAxes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Unified Chart Y-Axis & Grouped X-Axis Utilities and Wiring', () => {
  test('formatCompactAxisValue formats USD, R, Profit Factor, and Percentage ticks cleanly', () => {
    assert.equal(formatCompactAxisValue(0, { unit: 'usd' }), '$0');
    assert.equal(formatCompactAxisValue(1500, { unit: 'usd', step: 500 }), '+$1.5k');
    assert.equal(formatCompactAxisValue(-250, { unit: 'usd', step: 100 }), '-$250');

    assert.equal(formatCompactAxisValue(0, { unit: 'r' }), '0R');
    assert.equal(formatCompactAxisValue(2.5, { unit: 'r', step: 0.5 }), '+2.5R');
    assert.equal(formatCompactAxisValue(-1, { unit: 'r', step: 1 }), '-1R');

    assert.equal(formatCompactAxisValue(50, { unit: 'pct', step: 10 }), '50%');
    assert.equal(formatCompactAxisValue(62.5, { unit: 'pct', step: 0.5 }), '62.5%');

    assert.equal(formatCompactAxisValue(0, { unit: 'pf' }), '0');
    assert.equal(formatCompactAxisValue(1.5, { unit: 'pf', step: 0.5 }), '1.5');
    assert.equal(formatCompactAxisValue(2, { unit: 'pf', step: 0.5 }), '2');
  });

  test('computeLinearYAxisTicks emits 2-5 aligned ticks inside [min, max] for USD, R, PF, and %', () => {
    const usd = computeLinearYAxisTicks({ min: -200, max: 750, unit: 'usd' });
    assert.ok(usd.ticks.length >= 2 && usd.ticks.length <= 5);
    assert.ok(usd.ticks.some((t) => t.isZero && t.label === '$0'));
    for (const t of usd.ticks) {
      assert.ok(t.pctFromTop >= 0 && t.pctFromTop <= 100);
    }

    const pf = computeLinearYAxisTicks({ min: 0, max: 2.6, unit: 'pf', signed: false });
    assert.ok(pf.ticks.length >= 2 && pf.ticks.length <= 5);
    assert.ok(pf.ticks.some((t) => t.value === 1 && t.label === '1'));

    const pct = computeLinearYAxisTicks({ min: 35, max: 75, unit: 'pct', signed: false });
    assert.ok(pct.ticks.length >= 2 && pct.ticks.length <= 5);
    assert.ok(pct.ticks.some((t) => t.label.endsWith('%')));
  });

  test('computeDivergingYAxisScale supports both USD and Avg R with zero-baseline alignment', () => {
    const usdMixed = computeDivergingYAxisScale([120, -45, 0, 310], { unit: 'usd' });
    assert.equal(usdMixed.isAllZero, false);
    assert.ok(usdMixed.ticks.some((t) => t.isZero && t.label === '$0'));
    assert.ok(usdMixed.zeroPctFromTop > 0 && usdMixed.zeroPctFromTop < 100);

    const rPosOnly = computeDivergingYAxisScale([0, 0.8, 1.9], { unit: 'r' });
    assert.equal(rPosOnly.min, 0);
    assert.equal(rPosOnly.zeroPctFromTop, 100);
    assert.ok(rPosOnly.ticks[rPosOnly.ticks.length - 1].label === '0R');

    const rZero = computeDivergingYAxisScale([0, 0], { unit: 'r' });
    assert.equal(rZero.isAllZero, true);
    assert.equal(rZero.ticks[rZero.ticks.length - 1].label, '0R');
  });

  test('buildSeriesXAxisLayout groups multi-day curves by Month, multi-month curves by Year, and falls back to Trd', () => {
    // Multi-day spanning Nov 28 -> Dec 5, 2026
    const dayPts = Array.from({ length: 8 }, (_, i) => ({
      x: (i / 7) * 100,
      ts: new Date(2026, 10, 28 + i, 12, 0, 0).getTime(),
      cumTrades: i + 1,
    }));
    const dayAxis = buildSeriesXAxisLayout(dayPts, { maxTicks: 5 });
    assert.equal(dayAxis.axisUnit, 'Day');
    assert.equal(dayAxis.ticks.length, 5);
    assert.deepEqual(dayAxis.groups.map((g) => g.label), ['Nov', 'Dec']);

    // Multi-month spanning Oct 2025 -> Mar 2026
    const monthPts = Array.from({ length: 6 }, (_, i) => ({
      x: (i / 5) * 100,
      ts: new Date(2025, 9 + i, 15, 12, 0, 0).getTime(),
    }));
    const monthAxis = buildSeriesXAxisLayout(monthPts, { maxTicks: 5 });
    assert.equal(monthAxis.axisUnit, 'Mo');
    assert.deepEqual(monthAxis.groups.map((g) => g.label), ['2025', '2026']);

    // Missing timestamps -> clean Trd fallback
    const noTsPts = Array.from({ length: 10 }, (_, i) => ({
      x: (i / 9) * 100,
      tradeIndex: i + 1,
    }));
    const trdAxis = buildSeriesXAxisLayout(noTsPts, { maxTicks: 5 });
    assert.equal(trdAxis.axisUnit, 'Trd');
    assert.equal(trdAxis.ticks[0].label, '#1');
    assert.equal(trdAxis.ticks[trdAxis.ticks.length - 1].label, '#10');
  });

  test('TOD_HOUR_GROUPS partitions 24 hours evenly into 4 6-hour bands and Analytics.jsx wires all 4 charts', () => {
    assert.equal(TOD_HOUR_GROUPS.length, 4);
    assert.equal(TOD_HOUR_GROUPS.reduce((sum, g) => sum + g.count, 0), 24);

    const analyticsSrc = fs.readFileSync(path.join(__dirname, '../components/Analytics.jsx'), 'utf8');
    for (const marker of [
      'data-testid="equity-y-axis"',
      'data-testid="equity-x-axis"',
      'data-testid="equity-x-axis-groups"',
      'data-testid="rr-y-axis"',
      'data-testid="rr-x-axis"',
      'data-testid="hitrate-y-axis"',
      'data-testid="hitrate-x-axis"',
      'data-testid="tod-y-axis"',
      'data-testid="tod-x-axis"',
      'data-testid="tod-x-axis-groups"',
    ]) {
      assert.ok(analyticsSrc.includes(marker), `Analytics.jsx must render ${marker}`);
    }
  });
});
