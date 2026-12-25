import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computePeriodicBuckets,
  formatCompactAxisUSD,
  computePeriodicYAxisScale,
  buildPeriodicXAxisLayout,
} from '../utils/periodicPerformance.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Periodic Performance Y-Axis, Grouped X-Axis & Shared Canvas Standard', () => {
  const dashboardViewPath = path.join(__dirname, '../views/DashboardView.jsx');
  const dashboardViewSource = fs.readFileSync(dashboardViewPath, 'utf-8');
  const backtestCardPath = path.join(__dirname, '../components/backtest/BacktestPeriodicPerformanceCard.jsx');
  const backtestCardSource = fs.readFileSync(backtestCardPath, 'utf-8');
  const sharedCanvasPath = path.join(__dirname, '../components/charts/PeriodicBarChartCanvas.jsx');
  const sharedCanvasSource = fs.readFileSync(sharedCanvasPath, 'utf-8');

  test('Both Dashboard MonthlyRevenueChart and BacktestPeriodicPerformanceCard share PeriodicBarChartCanvas', () => {
    assert.ok(
      dashboardViewSource.includes('<PeriodicBarChartCanvas') &&
      backtestCardSource.includes('<PeriodicBarChartCanvas'),
      'Both Dashboard and Backtest Periodic Performance cards must render the shared PeriodicBarChartCanvas'
    );
    assert.ok(
      sharedCanvasSource.includes('data-testid="periodic-y-axis"') &&
      sharedCanvasSource.includes('data-testid="periodic-x-axis"') &&
      sharedCanvasSource.includes('data-testid="periodic-x-axis-groups"'),
      'PeriodicBarChartCanvas must render a left Y-axis rail and two-tier grouped X-axis'
    );
  });

  test('Shared PeriodicBarChartCanvas wraps bar items in Radix Tooltip with Portal and WCAG accessibility', () => {
    assert.ok(
      sharedCanvasSource.includes('<Tooltip key={b.id} content={tooltipCard}>'),
      'Bar items must be wrapped in Radix Tooltip component to avoid clipping at overflow bounds'
    );
    assert.ok(
      sharedCanvasSource.includes('tabIndex={0}') &&
      sharedCanvasSource.includes('role="region"') &&
      sharedCanvasSource.includes('aria-label='),
      'Bar items must enforce keyboard and screen reader accessibility standards'
    );
  });

  test('MonthlyRevenueChart renders Active Selected Period Detail Banner above canvas', () => {
    assert.ok(
      dashboardViewSource.includes('Active Selected Period Detail Banner') || dashboardViewSource.includes('Reserved Period Detail Banner'),
      'MonthlyRevenueChart must render an active period banner showing selected period breakdown'
    );
    assert.ok(
      dashboardViewSource.includes('activeIdx = hoveredIndex !== null ? hoveredIndex : selectedIndex') &&
      (dashboardViewSource.includes('activeIdx === null || !buckets[activeIdx]') || dashboardViewSource.includes('!activeBucket')),
      'MonthlyRevenueChart must display active details when a period bar is hovered or clicked'
    );
  });

  test('formatCompactAxisUSD formats signed currency ticks cleanly without truncation', () => {
    assert.strictEqual(formatCompactAxisUSD(0), '$0');
    assert.strictEqual(formatCompactAxisUSD(250, 100), '+$250');
    assert.strictEqual(formatCompactAxisUSD(-400, 200), '-$400');
    assert.strictEqual(formatCompactAxisUSD(1500, 500), '+$1.5k');
    assert.strictEqual(formatCompactAxisUSD(1250, 250), '+$1.25k');
    assert.strictEqual(formatCompactAxisUSD(-2000, 1000), '-$2k');
    assert.strictEqual(formatCompactAxisUSD(1_500_000, 500_000), '+$1.5M');
    assert.strictEqual(formatCompactAxisUSD(0.5, 0.25), '+$0.50');
    assert.strictEqual(formatCompactAxisUSD(-0.25, 0.25), '-$0.25');
  });

  test('computePeriodicYAxisScale produces 3-5 nice zero-anchored ticks across mixed, positive, negative, and flat series', () => {
    // Mixed positive & negative
    const mixed = computePeriodicYAxisScale([{ pnl: 420 }, { pnl: -180 }, { pnl: 0 }]);
    assert.strictEqual(mixed.isAllZero, false);
    assert.ok(mixed.ticks.length >= 3 && mixed.ticks.length <= 5);
    assert.ok(mixed.ticks.some((t) => t.isZero && t.label === '$0'));
    assert.ok(mixed.zeroPctFromTop > 0 && mixed.zeroPctFromTop < 100);
    assert.ok(mixed.max >= 420 && mixed.min <= -180);

    // All positive -> $0 anchored at bottom (100%)
    const posOnly = computePeriodicYAxisScale([{ pnl: 0 }, { pnl: 310 }, { pnl: 1200 }]);
    assert.strictEqual(posOnly.min, 0);
    assert.strictEqual(posOnly.zeroPctFromTop, 100);
    assert.ok(posOnly.ticks[posOnly.ticks.length - 1].isZero);

    // All negative -> $0 anchored at top (0%)
    const negOnly = computePeriodicYAxisScale([{ pnl: -90 }, { pnl: -350 }]);
    assert.strictEqual(negOnly.max, 0);
    assert.strictEqual(negOnly.zeroPctFromTop, 0);
    assert.ok(negOnly.ticks[0].isZero);

    // All flat zero
    const flat = computePeriodicYAxisScale([{ pnl: 0 }, { pnl: 0 }]);
    assert.strictEqual(flat.isAllZero, true);
    assert.strictEqual(flat.zeroPctFromTop, 100);
  });

  test('buildPeriodicXAxisLayout groups Day/Wk by Month and Mo by Year without repeating prefixes', () => {
    // 7D crossing month boundary (Nov 28 -> Dec 4, 2026)
    const crossMonthTs = new Date(2026, 11, 4, 15, 0, 0).getTime();
    const { buckets: d7 } = computePeriodicBuckets({ trades: [], timeframe: '7D', nowTs: crossMonthTs });
    const d7Axis = buildPeriodicXAxisLayout(d7, '7D');
    assert.strictEqual(d7Axis.axisUnit, 'Day');
    assert.deepStrictEqual(d7Axis.ticks.map((t) => t.tickLabel), ['28', '29', '30', '1', '2', '3', '4']);
    assert.deepStrictEqual(
      d7Axis.groups.map((g) => ({ label: g.label, count: g.count })),
      [{ label: 'Nov', count: 3 }, { label: 'Dec', count: 4 }]
    );

    // 4W uses concise numeric week ticks (1..4) under "Wk" unit with month grouping
    const { buckets: w4 } = computePeriodicBuckets({ trades: [], timeframe: '4W', nowTs: crossMonthTs });
    const w4Axis = buildPeriodicXAxisLayout(w4, '4W');
    assert.strictEqual(w4Axis.axisUnit, 'Wk');
    assert.deepStrictEqual(w4Axis.ticks.map((t) => t.tickLabel), ['1', '2', '3', '4']);
    assert.strictEqual(w4Axis.groups.reduce((s, g) => s + g.count, 0), 4);
    assert.ok(w4Axis.ticks[1].detailTitle === 'Wk 2');

    // 1Y groups months under year spans (2025 | 2026) and provides compact single-letter mobile labels
    const midYearTs = new Date(2026, 5, 15, 12, 0, 0).getTime(); // Jun 2026 -> Jul 2025..Jun 2026
    const { buckets: y1 } = computePeriodicBuckets({ trades: [], timeframe: '1Y', nowTs: midYearTs });
    const y1Axis = buildPeriodicXAxisLayout(y1, '1Y');
    assert.strictEqual(y1Axis.axisUnit, 'Mo');
    assert.strictEqual(y1Axis.ticks[0].tickLabel, 'Jul');
    assert.strictEqual(y1Axis.ticks[0].compactTickLabel, 'J');
    assert.deepStrictEqual(
      y1Axis.groups.map((g) => ({ label: g.label, count: g.count })),
      [{ label: '2025', count: 6 }, { label: '2026', count: 6 }]
    );
  });
});
