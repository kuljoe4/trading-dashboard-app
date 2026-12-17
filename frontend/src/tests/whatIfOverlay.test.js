import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FILTER_WHAT_IF,
  isFilterWhatIfModified,
  extractWhatIfCapabilities,
  computeAlternateExitPrice,
  detectDrawdownForkPoints,
  evaluateTradeUnderFilterWhatIf,
  computeFilterWhatIfSeries,
  buildMarketReplayOverlaySeries,
  parseConfigMarkerToWhatIf,
  getMarketReplaySignalGroups,
} from '../utils/whatIfReplay.js';
import { buildTradeChartMarkers } from '../utils/candlestickIndicators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const sampleTrades = [
  {
    id: 't1',
    symbol: 'BTCUSDT',
    direction: 'LONG',
    pnl: 120,
    exit_rr: 2.4,
    initial_risk_usdt: 50,
    max_rr_achieved: 2.8,
    min_rr_achieved: -0.3,
    time_to_mfe_ms: 120000,
    time_to_mae_ms: 30000,
    entry_ts_ms: 1700000000000,
    exit_ts_ms: 1700003600000,
    entry_signal_snapshot: {
      cap_respected: true,
      candidate_score: 82,
      config: { enabled_signals: ['macd_divergence', 'adx'] },
      signalResult: {
        firedSignals: ['macd_divergence', 'adx'],
        signals: {
          macd_divergence: { fired: true },
          adx: { fired: true },
        },
      },
    },
  },
  {
    id: 't2',
    symbol: 'ETHUSDT',
    direction: 'SHORT',
    pnl: -50,
    exit_rr: -1.0,
    initial_risk_usdt: 50,
    max_rr_achieved: 1.2,
    min_rr_achieved: -1.0,
    time_to_mfe_ms: 60000,
    time_to_mae_ms: 180000,
    entry_ts_ms: 1700007200000,
    exit_ts_ms: 1700010800000,
    entry_signal_snapshot: {
      cap_respected: false,
      candidate_score: 54,
      config: { enabled_signals: ['macd_divergence', 'adx'] },
      signalResult: {
        firedSignals: ['macd_divergence'],
        signals: {
          macd_divergence: { fired: true },
          adx: { fired: false },
        },
      },
    },
  },
  {
    id: 't3',
    symbol: 'BTCUSDT',
    direction: 'LONG',
    pnl: 150,
    exit_rr: 3.0,
    initial_risk_usdt: 50,
    max_rr_achieved: 3.1,
    min_rr_achieved: -0.8,
    time_to_mfe_ms: 200000,
    time_to_mae_ms: 40000,
    entry_ts_ms: 1700014400000,
    exit_ts_ms: 1700018000000,
    entry_signal_snapshot: {
      cap_respected: true,
      candidate_score: 76,
      config: { enabled_signals: ['macd_divergence', 'adx'] },
      signalResult: {
        firedSignals: ['adx'],
        signals: {
          macd_divergence: { fired: false },
          adx: { fired: true },
        },
      },
    },
  },
];

test('isFilterWhatIfModified returns false on defaults and true on any override', () => {
  assert.equal(isFilterWhatIfModified(DEFAULT_FILTER_WHAT_IF), false);
  assert.equal(isFilterWhatIfModified({ ...DEFAULT_FILTER_WHAT_IF, signalLogic: 'all' }), true);
  assert.equal(isFilterWhatIfModified({ ...DEFAULT_FILTER_WHAT_IF, requiredSignals: ['adx'] }), true);
  assert.equal(isFilterWhatIfModified({ ...DEFAULT_FILTER_WHAT_IF, tpCapR: 2 }), true);
  assert.equal(isFilterWhatIfModified({ ...DEFAULT_FILTER_WHAT_IF, riskMultiplier: 1.5 }), true);
});

test('extractWhatIfCapabilities discovers signals, topSymbols by frequency, metadata counts, and time span', () => {
  const caps = extractWhatIfCapabilities(sampleTrades);
  assert.equal(caps.totalTrades, 3);
  assert.equal(caps.snapshotCount, 3);
  assert.equal(caps.rDataCount, 3);
  assert.equal(caps.mfeMaeCount, 3);
  assert.equal(caps.capDataCount, 3);
  assert.equal(caps.scoreDataCount, 3);
  assert.deepEqual(caps.topSymbols, ['BTCUSDT', 'ETHUSDT']);
  assert.equal(caps.minTs, 1700000000000);
  assert.equal(caps.maxTs, 1700018000000);
  assert.equal(caps.observedSignals.length, 2);
});

test('evaluateTradeUnderFilterWhatIf enforces ALL logic, required/excluded signals, side, cap, score, and R overrides', () => {
  // signalLogic: 'all' keeps only t1 where both macd_divergence & adx fired
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[0], { ...DEFAULT_FILTER_WHAT_IF, signalLogic: 'all' }).kept, true);
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[1], { ...DEFAULT_FILTER_WHAT_IF, signalLogic: 'all' }).kept, false);
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[2], { ...DEFAULT_FILTER_WHAT_IF, signalLogic: 'all' }).kept, false);

  // entrySide + cap + minScore
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[1], { ...DEFAULT_FILTER_WHAT_IF, entrySide: 'LONG' }).kept, false);
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[1], { ...DEFAULT_FILTER_WHAT_IF, requireCapRespected: true }).kept, false);
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[1], { ...DEFAULT_FILTER_WHAT_IF, minScore: 70 }).kept, false);

  // excludedSignals drops trade only when no other non-excluded signal fired
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[1], { ...DEFAULT_FILTER_WHAT_IF, excludedSignals: ['macd_divergence'] }).kept, false);
  assert.equal(evaluateTradeUnderFilterWhatIf(sampleTrades[0], { ...DEFAULT_FILTER_WHAT_IF, excludedSignals: ['macd_divergence'] }).kept, true);

  // TP cap clamps t1 from 2.4R ($120) -> 2.0R ($100)
  const tpRes = evaluateTradeUnderFilterWhatIf(sampleTrades[0], { ...DEFAULT_FILTER_WHAT_IF, tpCapR: 2.0 });
  assert.equal(tpRes.kept, true);
  assert.equal(tpRes.r, 2.0);
  assert.equal(tpRes.pnl, 100);

  // Breakeven ratchet rescues t2 (max_rr 1.2 >= 1.0, origR -1.0 -> 0R, $0)
  const beRes = evaluateTradeUnderFilterWhatIf(sampleTrades[1], { ...DEFAULT_FILTER_WHAT_IF, breakevenTriggerR: 1.0 });
  assert.equal(beRes.kept, true);
  assert.equal(beRes.r, 0);
  assert.equal(beRes.pnl, 0);

  // Tie-break between tight SL (-0.5R) and TP cap (2.0R) on t3: time_to_mae (40s) < time_to_mfe (200s) -> SL triggers first!
  const tieRes = evaluateTradeUnderFilterWhatIf(sampleTrades[2], { ...DEFAULT_FILTER_WHAT_IF, slCapR: -0.5, tpCapR: 2.0 });
  assert.equal(tieRes.r, -0.5);
  assert.equal(tieRes.pnl, -25);

  // Risk multiplier scales PnL linearly
  const scaleRes = evaluateTradeUnderFilterWhatIf(sampleTrades[0], { ...DEFAULT_FILTER_WHAT_IF, riskMultiplier: 0.5 });
  assert.equal(scaleRes.pnl, 60);
});

test('computeFilterWhatIfSeries aligns raw and grouped bucket points accurately and stays O(N) on 5000 trades', () => {
  const rawItems = sampleTrades.map((t) => ({ trade: t, exitTs: t.exit_ts_ms, entryTs: t.entry_ts_ms }));

  // Grouped into 2 buckets: [0..2) and [2..3)
  const grouped = computeFilterWhatIfSeries(
    rawItems,
    { ...DEFAULT_FILTER_WHAT_IF, signalLogic: 'all' },
    [{ startIdx: 0, endIdx: 2 }, { startIdx: 2, endIdx: 3 }]
  );
  assert.equal(grouped.alignedPoints.length, 2);
  assert.equal(grouped.alignedPoints[0].chunkKept, 1);
  assert.equal(grouped.alignedPoints[0].chunkDropped, 1);
  assert.equal(grouped.alignedPoints[0].cumPnl, 120);
  assert.equal(grouped.alignedPoints[1].chunkKept, 0);
  assert.equal(grouped.alignedPoints[1].chunkDropped, 1);
  assert.equal(grouped.alignedPoints[1].cumPnl, 120);
  assert.equal(grouped.summary.keptTrades, 1);
  assert.equal(grouped.summary.droppedTrades, 2);
  assert.equal(grouped.summary.deltaPnl, 120 - 220);

  // Performance budget check on 5,000 trades
  const bigItems = new Array(5000);
  for (let i = 0; i < 5000; i++) {
    const base = sampleTrades[i % sampleTrades.length];
    bigItems[i] = { trade: base, exitTs: 1700000000000 + i * 60000, entryTs: 1700000000000 + i * 60000 - 30000 };
  }
  const t0 = performance.now();
  const bigRes = computeFilterWhatIfSeries(bigItems, { ...DEFAULT_FILTER_WHAT_IF, signalLogic: 'all', tpCapR: 2.0 });
  const elapsedMs = performance.now() - t0;
  assert.equal(bigRes.alignedPoints.length, 5000);
  assert.ok(elapsedMs < 150, `Expected 5,000-trade filter replay <150ms, took ${elapsedMs.toFixed(1)}ms`);
});

test('buildMarketReplayOverlaySeries aligns mismatched trade counts in both time and trade modes and caps SVG points', () => {
  const minTs = 1700000000000;
  const maxTs = 1700100000000;
  const actualPoints = [
    { x: 0, ts: minTs, cumPnl: 10, hitRate: 100 },
    { x: 50, ts: minTs + 50000000, cumPnl: 40, hitRate: 66.7 },
    { x: 100, ts: maxTs, cumPnl: 80, hitRate: 75 },
  ];

  // Generate 250 simulated trades with different timestamps
  const simTrades = Array.from({ length: 250 }, (_, i) => ({
    exit_ts: minTs + Math.floor(((i + 1) / 250) * (maxTs - minTs)),
    pnl: i % 3 === 0 ? -5 : 10,
    rr: i % 3 === 0 ? -0.5 : 1.0,
  }));

  const timeRes = buildMarketReplayOverlaySeries({ trades: simTrades, maxDrawdown: 25 }, actualPoints, minTs, maxTs, 'time');
  assert.ok(timeRes.plotPoints.length <= 62, `SVG plot points should be capped <= 62, got ${timeRes.plotPoints.length}`);
  assert.equal(timeRes.alignedAtActual.length, actualPoints.length);
  assert.equal(timeRes.summary.totalTrades, 250);
  assert.equal(timeRes.summary.maxDrawdown, 25);

  const tradeRes = buildMarketReplayOverlaySeries({ trades: simTrades }, actualPoints, minTs, maxTs, 'trade');
  assert.ok(tradeRes.plotPoints.length <= 62);
  assert.equal(tradeRes.alignedAtActual.length, actualPoints.length);
  assert.ok(tradeRes.plotPoints.every((p) => p.x >= 0 && p.x <= 100));
});

test('parseConfigMarkerToWhatIf extracts signal_logic, entry_side, tp_ratio, and structured rawChanges', () => {
  const parsed = parseConfigMarkerToWhatIf({
    diffs: ['Entry Signal Logic: ANY → ALL', 'Entry Side: BOTH → LONG', 'TP Ratio: 2.0 → 3.0'],
    rawChanges: [
      { field: 'enabled_signals', before: ['macd_divergence'], after: ['macd_divergence', 'adx'] },
    ],
  });
  assert.equal(parsed.filterPatch.signalLogic, 'all');
  assert.equal(parsed.filterPatch.entrySide, 'LONG');
  assert.equal(parsed.filterPatch.tpCapR, 3);
  assert.equal(parsed.configPatch.signal_logic, 'all');
  assert.deepEqual(parsed.configPatch.enabled_signals, ['macd_divergence', 'adx']);
});

test('getMarketReplaySignalGroups excludes trigger_candle_exit and preserves exclusive groups', () => {
  const groups = getMarketReplaySignalGroups();
  assert.ok(groups.length >= 5);
  const allKeys = groups.flatMap((g) => g.signals.map((s) => s.key));
  assert.ok(!allKeys.includes('trigger_candle_exit'));
  assert.ok(allKeys.includes('adx'));
  assert.ok(allKeys.includes('macd_divergence'));
});

test('computeAlternateExitPrice projects exact counterfactual exit price for BE, initial_sl, and origR fallback', () => {
  // Breakeven exit equals entry price
  const bePrice = computeAlternateExitPrice(
    { direction: 'LONG', entry_price: 100, exit_price: 95, initial_sl: 95 },
    0,
    -1
  );
  assert.equal(bePrice, 100);

  // LONG with initial_sl=95 (risk=5): +2R => 110
  const longTp = computeAlternateExitPrice(
    { direction: 'LONG', entry_price: 100, exit_price: 115, initial_sl: 95 },
    2.0,
    3.0
  );
  assert.equal(longTp, 110);

  // SHORT without initial_sl using origR ratio fallback: entry 200, exit 180 (+2R) -> +1R => 190
  const shortFallback = computeAlternateExitPrice(
    { direction: 'SHORT', entry_price: 200, exit_price: 180 },
    1.0,
    2.0
  );
  assert.equal(shortFallback, 190);
});

test('detectDrawdownForkPoints detects peak before worst drawdown, trough, and distinct loss streak start', () => {
  const mkItem = (idx, pnl, symbol = 'BTCUSDT') => ({
    trade: { id: `d${idx}`, symbol, pnl, direction: 'LONG' },
    exitTs: 1700000000000 + idx * 3600000,
    entryTs: 1700000000000 + idx * 3600000 - 1800000,
  });
  // Worst DD: peak at idx 0 (+200), drops to 0 at idx 2 (DD=200), recovers at idx 3 (+300),
  // then a separate 3-loss streak at idx 4..6 (-10, -10, -10), recovery at idx 7 (+50)
  const items = [
    mkItem(0, 200, 'BTCUSDT'),
    mkItem(1, -120, 'ETHUSDT'),
    mkItem(2, -80, 'SOLUSDT'),
    mkItem(3, 300, 'BTCUSDT'),
    mkItem(4, -10, 'ETHUSDT'),
    mkItem(5, -10, 'SOLUSDT'),
    mkItem(6, -10, 'BTCUSDT'),
    mkItem(7, 50, 'BTCUSDT'),
  ];
  const dd = detectDrawdownForkPoints(items);
  assert.equal(dd.maxDrawdownUsd, 200);
  assert.equal(dd.peakIdx, 0);
  assert.equal(dd.troughIdx, 2);

  const ids = dd.presets.map((p) => p.id);
  assert.ok(ids.includes('drawdown_start'));
  assert.ok(ids.includes('drawdown_trough'));
  assert.ok(ids.includes('loss_streak'));

  const ddStart = dd.presets.find((p) => p.id === 'drawdown_start');
  assert.equal(ddStart.rawIndex, 1);
  assert.equal(ddStart.ts, items[1].exitTs);

  const streak = dd.presets.find((p) => p.id === 'loss_streak');
  assert.equal(streak.rawIndex, 4);
  assert.equal(streak.ts, items[4].exitTs);
});

test('computeFilterWhatIfSeries locks pre-fork trades to Actuals and collects symbolBreakdown + tradeDiffs with compareTrade', () => {
  const richTrades = sampleTrades.map((t, i) => ({
    ...t,
    entry_price: i === 1 ? 2000 : 30000,
    exit_price: i === 1 ? 2050 : (i === 0 ? 31200 : 31500),
    initial_sl: i === 1 ? 2050 : 29500,
  }));
  const rawItems = richTrades.map((t) => ({ trade: t, exitTs: t.exit_ts_ms, entryTs: t.entry_ts_ms }));

  // Branch starting at t2 (rawItems[1].exitTs): t1 stays locked to Actual (+120), t2 & t3 evaluated post-fork
  const forkTs = rawItems[1].exitTs;
  const res = computeFilterWhatIfSeries(
    rawItems,
    { ...DEFAULT_FILTER_WHAT_IF, entrySide: 'LONG', tpCapR: 2.0 },
    null,
    { forkTs, collectDetails: true }
  );

  // Pre-fork trade t1 is locked to Actual (+120, untouched by tpCapR=2.0!)
  assert.equal(res.alignedPoints[0].cumPnl, 120);
  // Post-fork t2 (SHORT) is skipped -> cumPnl stays 120
  assert.equal(res.alignedPoints[1].cumPnl, 120);
  // Post-fork t3 (LONG, orig 3.0R $150) is clamped to 2.0R ($100) -> cumPnl = 220
  assert.equal(res.alignedPoints[2].cumPnl, 220);

  // Post-fork symbol breakdown includes both ETHUSDT (t2) and BTCUSDT (t3) with exact deltas
  assert.equal(res.symbolBreakdown.length, 2);
  const ethRow = res.symbolBreakdown.find((s) => s.symbol === 'ETHUSDT');
  assert.equal(ethRow.actualPnl, -50);
  assert.equal(ethRow.altPnl, 0);
  assert.equal(ethRow.deltaPnl, 50);
  assert.equal(ethRow.skippedTrades, 1);

  const btcRow = res.symbolBreakdown.find((s) => s.symbol === 'BTCUSDT');
  assert.equal(btcRow.actualPnl, 150);
  assert.equal(btcRow.altPnl, 100);
  assert.equal(btcRow.modifiedTrades, 1);

  // Post-fork trade diffs contain candlestick compareTrade payloads for t2 (skipped) and t3 (modified)
  assert.equal(res.tradeDiffs.length, 2);
  assert.equal(res.tradeDiffs[0].status, 'skipped');
  assert.equal(res.tradeDiffs[0].compareTrade.status, 'skipped');
  assert.equal(res.tradeDiffs[1].status, 'modified');
  assert.equal(res.tradeDiffs[1].compareTrade.status, 'modified');
  assert.equal(res.tradeDiffs[1].compareTrade.exit_price, 31000); // 30000 + 2 * 500
});

test('buildMarketReplayOverlaySeries anchors pre-fork equity to Actuals and pairs modified/new/skipped trade diffs', () => {
  const t0 = 1700000000000;
  const actualRawItems = [
    {
      trade: { id: 'a1', symbol: 'BTCUSDT', direction: 'LONG', pnl: 100, entry_price: 30000, exit_price: 30500, entry_ts_ms: t0, exit_ts_ms: t0 + 3600000 },
      entryTs: t0,
      exitTs: t0 + 3600000,
    },
    {
      trade: { id: 'a2', symbol: 'ETHUSDT', direction: 'SHORT', pnl: -60, entry_price: 2000, exit_price: 2040, entry_ts_ms: t0 + 7200000, exit_ts_ms: t0 + 10800000 },
      entryTs: t0 + 7200000,
      exitTs: t0 + 10800000,
    },
    {
      trade: { id: 'a3', symbol: 'SOLUSDT', direction: 'LONG', pnl: -40, entry_price: 50, exit_price: 48, entry_ts_ms: t0 + 14400000, exit_ts_ms: t0 + 18000000 },
      entryTs: t0 + 14400000,
      exitTs: t0 + 18000000,
    },
  ];
  const actualPoints = [
    { x: 0, ts: t0 + 3600000, cumPnl: 100, hitRate: 100 },
    { x: 50, ts: t0 + 10800000, cumPnl: 40, hitRate: 50 },
    { x: 100, ts: t0 + 18000000, cumPnl: 0, hitRate: 33.3 },
  ];

  // Replay branches starting at a2 (t0 + 10800000): a1 stays anchored at +100, simulates better ETHUSDT (overlapping a2) + new AVAXUSDT (skips SOLUSDT)
  const replayResult = {
    trades: [
      { symbol: 'ETHUSDT', direction: 'SHORT', pnl: 80, rr: 1.6, entry_price: 2010, exit_price: 1960, entry_ts: t0 + 7500000, exit_ts: t0 + 10900000 },
      { symbol: 'AVAXUSDT', direction: 'LONG', pnl: 50, rr: 1.0, entry_price: 20, exit_price: 21, entry_ts: t0 + 15000000, exit_ts: t0 + 17500000 },
    ],
    maxDrawdown: 10,
  };

  const res = buildMarketReplayOverlaySeries(
    replayResult,
    actualPoints,
    t0 + 3600000,
    t0 + 18000000,
    'time',
    { forkTs: t0 + 10800000, actualRawItems }
  );

  // Pre-fork actual point stays anchored at +100; final equity = 100 + 80 + 50 = 230
  assert.equal(res.alignedAtActual[0].cumPnl, 100);
  assert.equal(res.summary.totalPnl, 230);
  assert.equal(res.summary.deltaPnl, 230);

  // Trade diffs should classify ETHUSDT as modified, AVAXUSDT as new, SOLUSDT as skipped
  const ethDiff = res.tradeDiffs.find((d) => d.symbol === 'ETHUSDT');
  const avaxDiff = res.tradeDiffs.find((d) => d.symbol === 'AVAXUSDT');
  const solDiff = res.tradeDiffs.find((d) => d.symbol === 'SOLUSDT');
  assert.equal(ethDiff?.status, 'modified');
  assert.equal(ethDiff?.deltaPnl, 140);
  assert.equal(avaxDiff?.status, 'new');
  assert.equal(solDiff?.status, 'skipped');
  assert.ok(res.symbolBreakdown.length >= 3);
});

test('buildTradeChartMarkers emits dashed violet alt-entry/alt-exit/alt-skip markers when compareTrade is supplied', () => {
  const candles = [
    { openTime: 1700000000000, open: 100, high: 105, low: 98, close: 103 },
    { openTime: 1700000900000, open: 103, high: 112, low: 102, close: 110 },
    { openTime: 1700001800000, open: 110, high: 116, low: 108, close: 115 },
  ];
  const baseTrade = {
    direction: 'LONG',
    entry_price: 100,
    exit_price: 115,
    initial_sl: 95,
    entry_ts_ms: 1700000000000,
    exit_ts_ms: 1700001800000,
  };

  const modMarkers = buildTradeChartMarkers({
    trade: baseTrade,
    candles,
    compareTrade: {
      status: 'modified',
      direction: 'LONG',
      entry_price: 101,
      exit_price: 110,
      entry_ts_ms: 1700000000000,
      exit_ts_ms: 1700000900000,
      label: 'What-If Exit (TP 2R)',
    },
  });
  assert.ok(modMarkers.levels.some((l) => l.id === 'alt-exit' && l.price === 110 && l.dashed === true));
  assert.ok(modMarkers.pins.some((p) => p.kind === 'alt-exit' && p.price === 110));

  const skipMarkers = buildTradeChartMarkers({
    trade: baseTrade,
    candles,
    compareTrade: {
      status: 'skipped',
      direction: 'LONG',
      entry_price: 100,
      entry_ts_ms: 1700000000000,
      label: 'Skipped by What-If',
    },
  });
  assert.ok(skipMarkers.pins.some((p) => p.kind === 'alt-skip'));
});

test('What-If UI and backend performance wiring checks', () => {
  const analyticsSrc = fs.readFileSync(path.resolve(__dirname, '../components/Analytics.jsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.resolve(__dirname, '../components/WhatIfOverlayDrawer.jsx'), 'utf8');
  const detailSrc = fs.readFileSync(path.resolve(__dirname, '../views/StrategyDetailView.jsx'), 'utf8');
  const candleSrc = fs.readFileSync(path.resolve(__dirname, '../components/TradeCandlestickChart.jsx'), 'utf8');

  // Lazy code-split drawer + compact backend replay + AbortController + LRU cache + fork + multi-timelines
  assert.ok(analyticsSrc.includes("lazyWithRetry(() => import('./WhatIfOverlayDrawer'))"));
  assert.ok(analyticsSrc.includes('includeTradeCandles: false'));
  assert.ok(analyticsSrc.includes('MARKET_REPLAY_LRU_CACHE'));
  assert.ok(analyticsSrc.includes('AbortController'));
  assert.ok(analyticsSrc.includes('perf-whatif-pnl-path'));
  assert.ok(analyticsSrc.includes('perf-config-diff-whatif'));
  assert.ok(analyticsSrc.includes('detectDrawdownForkPoints'));
  assert.ok(analyticsSrc.includes('perf-whatif-fork-marker'));
  assert.ok(analyticsSrc.includes('perf-whatif-pinned-path-'));
  assert.ok(analyticsSrc.includes('perf-whatif-open-candles'));

  // Drawer: branch point, multi-timeline pinning, symbol/timeline tabs, lazy candlestick diff viewer
  assert.ok(drawerSrc.includes('toggleEntrySignalWithExclusivity'));
  assert.ok(drawerSrc.includes('whatif-apply-draft'));
  assert.ok(drawerSrc.includes('whatif-fork-bar'));
  assert.ok(drawerSrc.includes('whatif-pin-timeline'));
  assert.ok(drawerSrc.includes('whatif-tab-symbols'));
  assert.ok(drawerSrc.includes('whatif-tab-timeline'));
  assert.ok(drawerSrc.includes('whatif-candlestick-diff'));
  assert.ok(drawerSrc.includes("lazyWithRetry(() => import('./TradeCandlestickChart'))"));

  // Candlestick diff marker support
  assert.ok(candleSrc.includes('compareTrade = null'));
  assert.ok(candleSrc.includes("pin.kind === 'alt-skip'"));

  // StrategyDetailView wiring
  assert.ok(detailSrc.includes('showWhatIf={showWhatIf}'));
  assert.ok(detailSrc.includes('rawChanges: changes'));
  assert.ok(detailSrc.includes('onApplyWhatIfPatch={handleApplySelectivityPatch}'));
});
