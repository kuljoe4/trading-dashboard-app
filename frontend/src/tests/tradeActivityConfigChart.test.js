import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  alignComparisonStrategySeries,
  buildStrategyTradeActivitySeries,
  summarizeActivityStrategies,
} from '../utils/tradeActivitySeries.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC = path.resolve(__dirname, '..');

const DAY = 86_400_000;
const BASE_TS = Date.parse('2026-06-01T12:00:00Z');

function makeTrade({ dayOffset = 0, hourOffset = 0, strategy = 'Scalp Engulfing', pnl = 10, status = 'CLOSED' } = {}) {
  const ts = BASE_TS + dayOffset * DAY + hourOffset * 3_600_000;
  return {
    strategy_label: strategy,
    entry_ts_ms: ts,
    exit_ts_ms: ts + 600_000,
    pnl,
    status,
  };
}

function makeConfigEvent({
  id = 'cfg-1',
  dayOffset = 3,
  hourOffset = 0,
  strategy = 'Scalp Engulfing',
  mode = 'paper',
  action = 'config_change',
  summary = 'Entry cooldown updated',
  changes = [{ field: 'min_trade_interval_min', label: 'Min Trade Interval', category: 'signals', before: '0m', after: '15m' }],
} = {}) {
  return {
    id,
    action,
    timestamp: BASE_TS + dayOffset * DAY + hourOffset * 3_600_000,
    strategy_label: strategy,
    mode,
    summary,
    changes,
  };
}

test('summarizeActivityStrategies groups trade counts and config changes per strategy and mode', () => {
  const trades = [
    makeTrade({ dayOffset: 0, strategy: 'Alpha' }),
    makeTrade({ dayOffset: 1, strategy: 'Alpha' }),
    makeTrade({ dayOffset: 2, strategy: 'Beta' }),
  ];
  const events = [
    makeConfigEvent({ id: 'e1', strategy: 'Alpha', mode: 'paper' }),
    makeConfigEvent({ id: 'e2', strategy: 'Alpha', mode: 'live' }),
    makeConfigEvent({ id: 'e3', strategy: 'Beta', mode: 'paper' }),
  ];

  const paperSummary = summarizeActivityStrategies(trades, events, 'paper');
  assert.equal(paperSummary.length, 2);
  assert.equal(paperSummary[0].strategyLabel, 'Alpha');
  assert.equal(paperSummary[0].tradeCount, 2);
  assert.equal(paperSummary[0].configChangeCount, 1);
  assert.equal(paperSummary[1].strategyLabel, 'Beta');
  assert.equal(paperSummary[1].configChangeCount, 1);
});

test('buildStrategyTradeActivitySeries isolates strategy, preserves zero-trade days, and computes Before/After rate shift', () => {
  // Days 0-2: 4 trades/day before config tightening; Day 3: config change; Days 4-6: 1 trade/day after (with Day 5 zero trades)
  const trades = [
    // Before config change (days 0, 1, 2 -> 12 trades)
    ...Array.from({ length: 4 }, (_, h) => makeTrade({ dayOffset: 0, hourOffset: h, strategy: 'Scalp Engulfing', pnl: -5 })),
    ...Array.from({ length: 4 }, (_, h) => makeTrade({ dayOffset: 1, hourOffset: h, strategy: 'Scalp Engulfing', pnl: 8 })),
    ...Array.from({ length: 4 }, (_, h) => makeTrade({ dayOffset: 2, hourOffset: h, strategy: 'Scalp Engulfing', pnl: -4 })),
    // After config change (days 4 and 6 -> 2 trades, leaving days 3 & 5 as zero-trade buckets)
    makeTrade({ dayOffset: 4, hourOffset: 1, strategy: 'Scalp Engulfing', pnl: 20 }),
    makeTrade({ dayOffset: 6, hourOffset: 1, strategy: 'Scalp Engulfing', pnl: 25 }),
    // Unrelated strategy that must NOT leak into Scalp Engulfing
    makeTrade({ dayOffset: 5, hourOffset: 2, strategy: 'Breakout Trend', pnl: 50 }),
  ];

  const events = [
    makeConfigEvent({ id: 'cfg-tighten', dayOffset: 3, strategy: 'Scalp Engulfing', mode: 'paper' }),
    makeConfigEvent({ id: 'cfg-other-strat', dayOffset: 2, strategy: 'Breakout Trend', mode: 'paper' }),
    makeConfigEvent({ id: 'cfg-other-mode', dayOffset: 4, strategy: 'Scalp Engulfing', mode: 'live' }),
  ];

  const series = buildStrategyTradeActivitySeries({
    trades,
    promotionEvents: events,
    strategyLabel: 'Scalp Engulfing',
    mode: 'paper',
    rangePreset: 'ALL',
  });

  assert.ok(series);
  assert.equal(series.strategyLabel, 'Scalp Engulfing');
  assert.equal(series.totalTrades, 14);
  assert.equal(series.bucketUnitLabel, 'day');
  assert.equal(series.buckets.length, 7);
  // Zero-trade days are preserved honestly
  assert.equal(series.buckets[5].count, 0);
  // Cumulative matches total trades
  assert.equal(series.buckets[series.buckets.length - 1].cumulative, 14);

  // Only the matching strategy + mode config change is projected
  assert.equal(series.markers.length, 1);
  assert.equal(series.configChangeCount, 1);
  assert.equal(series.markers[0].events[0].id, 'cfg-tighten');

  // Before/After rate shift reflects sharp drop in daily trade frequency after tightening
  const rateShift = series.markers[0].events[0].rateShift;
  assert.ok(rateShift);
  assert.ok(rateShift.beforePerDay > rateShift.afterPerDay);
  assert.ok(rateShift.pctChange < 0);
});

test('nearby config changes coalesce into a single marker to prevent chart clutter', () => {
  const trades = Array.from({ length: 15 }, (_, d) =>
    makeTrade({ dayOffset: d * 2, strategy: 'Scalp Engulfing' })
  );
  // Two edits 1 hour apart inside a 30-day span (< 2.5% X width)
  const events = [
    makeConfigEvent({ id: 'c1', dayOffset: 10, hourOffset: 0, strategy: 'Scalp Engulfing' }),
    makeConfigEvent({ id: 'c2', dayOffset: 10, hourOffset: 1, strategy: 'Scalp Engulfing' }),
    makeConfigEvent({ id: 'c3', dayOffset: 22, hourOffset: 0, strategy: 'Scalp Engulfing' }),
  ];

  const series = buildStrategyTradeActivitySeries({
    trades,
    promotionEvents: events,
    strategyLabel: 'Scalp Engulfing',
    mode: 'paper',
  });

  assert.ok(series);
  assert.equal(series.configChangeCount, 3);
  assert.equal(series.markers.length, 2);
  assert.equal(series.markers[0].count, 2);
  assert.equal(series.markers[1].count, 1);
});

test('1W range preset filters visible trades and markers to last 7 days', () => {
  const trades = Array.from({ length: 30 }, (_, d) =>
    makeTrade({ dayOffset: d, strategy: 'Scalp Engulfing' })
  );
  const events = [
    makeConfigEvent({ id: 'old-cfg', dayOffset: 5, strategy: 'Scalp Engulfing' }),
    makeConfigEvent({ id: 'recent-cfg', dayOffset: 26, strategy: 'Scalp Engulfing' }),
  ];

  const series = buildStrategyTradeActivitySeries({
    trades,
    promotionEvents: events,
    strategyLabel: 'Scalp Engulfing',
    rangePreset: '1W',
  });

  assert.ok(series);
  assert.ok(series.totalTrades <= 8);
  assert.equal(series.markers.length, 1);
  assert.equal(series.markers[0].events[0].id, 'recent-cfg');
});

test('buildStrategyTradeActivitySeries processes 5,000 trades + 100 events smoothly in < 120ms', () => {
  const trades = Array.from({ length: 5000 }, (_, i) =>
    makeTrade({ dayOffset: Math.floor(i / 60), hourOffset: i % 24, strategy: i % 2 === 0 ? 'Alpha' : 'Beta' })
  );
  const events = Array.from({ length: 100 }, (_, i) =>
    makeConfigEvent({ id: `e-${i}`, dayOffset: i % 80, strategy: i % 2 === 0 ? 'Alpha' : 'Beta' })
  );

  const start = performance.now();
  const series = buildStrategyTradeActivitySeries({
    trades,
    promotionEvents: events,
    strategyLabel: 'Alpha',
    mode: 'paper',
  });
  const elapsed = performance.now() - start;

  assert.ok(series);
  assert.equal(series.totalTrades, 2500);
  assert.ok(elapsed < 120, `Expected <120ms for 5,000 trades, took ${elapsed.toFixed(1)}ms`);
});

test('alignComparisonStrategySeries aligns a second strategy onto exact primary buckets and tracks PnL/WR%', () => {
  const trades = [
    makeTrade({ dayOffset: 0, strategy: 'Alpha', pnl: 20 }),
    makeTrade({ dayOffset: 1, strategy: 'Alpha', pnl: -10 }),
    makeTrade({ dayOffset: 3, strategy: 'Alpha', pnl: 30 }),
    // Second strategy ("Beta") trades on days 0 and 2
    makeTrade({ dayOffset: 0, strategy: 'Beta', pnl: -5 }),
    makeTrade({ dayOffset: 2, strategy: 'Beta', pnl: 25 }),
    makeTrade({ dayOffset: 2, hourOffset: 2, strategy: 'Beta', pnl: 15 }),
  ];

  const primary = buildStrategyTradeActivitySeries({
    trades,
    strategyLabel: 'Alpha',
    rangePreset: 'ALL',
    granularity: 'day',
  });
  assert.ok(primary);
  assert.equal(primary.netPnl, 40);
  assert.equal(primary.buckets[0].cumPnl, 20);
  assert.equal(primary.buckets[1].cumPnl, 10);
  assert.equal(primary.buckets[1].cumWinRate, 50);
  assert.equal(primary.buckets[3].cumPnl, 40);

  const compared = alignComparisonStrategySeries({
    trades,
    strategyLabel: 'Beta',
    primarySeries: primary,
  });
  assert.ok(compared);
  assert.equal(compared.strategyLabel, 'Beta');
  assert.equal(compared.totalTrades, 3);
  assert.equal(compared.buckets.length, primary.buckets.length);
  assert.equal(compared.buckets[0].count, 1);
  assert.equal(compared.buckets[1].count, 0);
  assert.equal(compared.buckets[2].count, 2);
  assert.equal(compared.netPnl, 35);
});

test('HistoryView and StrategyDetailView wire ON/OFF overlays, Compare selector, mobile & fullscreen support', () => {
  const historySrc = fs.readFileSync(path.join(FRONTEND_SRC, 'views/HistoryView.jsx'), 'utf8');
  const strategyDetailSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'views/StrategyDetailView.jsx'), 'utf8');
  const chartSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'components/TradeActivityConfigChart.jsx'), 'utf8');

  assert.match(historySrc, /lazyWithRetry\(\(\) => import\('\.\.\/components\/TradeActivityConfigChart'\)/);
  assert.match(historySrc, /<TradeActivityConfigChart[\s\S]*promotionEvents=\{promotionEvents\}/);

  assert.match(strategyDetailSrc, /lazyWithRetry\(\(\) => import\('\.\.\/components\/TradeActivityConfigChart'\)/);
  assert.match(strategyDetailSrc, /enabled:\s*activeTab === 'performance'/);
  assert.match(strategyDetailSrc, /data-testid="perf-overlay-toggle-cfg"/);
  assert.match(strategyDetailSrc, /configChanges=\{showConfigMarkers \? strategyConfigOverlayMarkers : \[\]\}/);
  assert.match(strategyDetailSrc, /<LazyTradeActivityConfigChart[\s\S]*strategyLabel=\{s\?\.strategy_label\}/);

  assert.match(chartSrc, /data-testid="overlay-toggle-trades"/);
  assert.match(chartSrc, /data-testid="overlay-toggle-pnl"/);
  assert.match(chartSrc, /data-testid="overlay-toggle-winrate"/);
  assert.match(chartSrc, /data-testid="overlay-toggle-streaks"/);
  assert.match(chartSrc, /data-testid="overlay-toggle-config"/);
  assert.match(chartSrc, /data-testid="overlay-compare-strategy-select"/);
  assert.match(chartSrc, /data-testid="activity-streak-summary"/);
  assert.match(chartSrc, /data-testid="overlay-streaks-series"/);
  assert.match(chartSrc, /data-testid="activity-zoom-in"/);
  assert.match(chartSrc, /data-testid="activity-zoom-out"/);
  assert.match(chartSrc, /data-testid="activity-fullscreen-config-bar"/);
  assert.match(chartSrc, /<clipPath id=\{clipId\}>/);
  assert.match(chartSrc, /w-screen h-\[100dvh\]/);
  assert.match(chartSrc, /createPortal/);
  assert.match(chartSrc, /data-testid="activity-fullscreen-overlay"/);
  assert.match(chartSrc, /data-testid="activity-fullscreen-btn"/);
  assert.match(chartSrc, /data-testid="activity-strategy-mobile-select"/);
  assert.match(chartSrc, /ResizeObserver/);
  assert.match(chartSrc, /\[contain:layout_style\]/);
  assert.match(chartSrc, /tabular-nums/);
});

test('buildStrategyTradeActivitySeries & alignComparisonStrategySeries compute exact win/loss streaks and per-bucket peak signed streaks', () => {
  // Alpha sequence: W, W, W, L, L, L, L, W (maxWin=3, maxLoss=4, current=+1, avgWin=2, avgLoss=4, winRuns3Plus=1, lossRuns3Plus=1)
  const alphaPnls = [10, 12, 15, -5, -8, -4, -9, 20];
  // Beta sequence: L, L, W, W (maxWin=2, maxLoss=2, current=+2)
  const betaPnls = [-6, -7, 14, 18];

  const trades = [
    ...alphaPnls.map((pnl, i) => makeTrade({ dayOffset: Math.floor(i / 2), hourOffset: (i % 2) * 3, strategy: 'Alpha', pnl })),
    ...betaPnls.map((pnl, i) => makeTrade({ dayOffset: i, hourOffset: 1, strategy: 'Beta', pnl })),
  ];

  const primary = buildStrategyTradeActivitySeries({
    trades,
    strategyLabel: 'Alpha',
    rangePreset: 'ALL',
    granularity: 'day',
  });

  assert.ok(primary?.streaks);
  assert.equal(primary.streaks.maxWinStreak, 3);
  assert.equal(primary.streaks.maxLossStreak, 4);
  assert.equal(primary.streaks.currentStreak, 1);
  assert.equal(primary.streaks.winRuns3Plus, 1);
  assert.equal(primary.streaks.lossRuns3Plus, 1);
  assert.equal(primary.streaks.maxAbsStreak, 4);
  // Day 0 has 2 wins -> endStreak +2, peakSignedStreak +2
  assert.equal(primary.buckets[0].endStreak, 2);
  assert.equal(primary.buckets[0].peakSignedStreak, 2);
  // Day 1 has W then L -> maxWinStreak=3, endStreak=-1, peakSignedStreak=+3
  assert.equal(primary.buckets[1].peakSignedStreak, 3);
  assert.equal(primary.buckets[1].endStreak, -1);
  // Day 2 has L, L -> endStreak=-3, peakSignedStreak=-3
  assert.equal(primary.buckets[2].peakSignedStreak, -3);
  // Day 3 has L (-4), then W (+1) -> peakSignedStreak=-4, endStreak=+1
  assert.equal(primary.buckets[3].peakSignedStreak, -4);
  assert.equal(primary.buckets[3].endStreak, 1);

  const compared = alignComparisonStrategySeries({
    trades,
    strategyLabel: 'Beta',
    primarySeries: primary,
  });

  assert.ok(compared?.streaks);
  assert.equal(compared.streaks.maxWinStreak, 2);
  assert.equal(compared.streaks.maxLossStreak, 2);
  assert.equal(compared.streaks.currentStreak, 2);
  assert.equal(compared.buckets[1].endStreak, -2);
  assert.equal(compared.buckets[3].endStreak, 2);
});

