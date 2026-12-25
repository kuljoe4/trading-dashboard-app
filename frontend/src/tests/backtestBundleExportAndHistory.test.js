import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeBacktestParity,
  buildBacktestReviewBundle,
  buildBacktestPasteBundle,
  buildBacktestJsonBundle,
  buildBacktestAnalysisReport,
} from '../utils/backtestAnalysisExport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const makeSampleRun = (overrides = {}) => {
  const baseConfig = {
    strategy_label: overrides.strategyLabel || 'VWAP Pullback 15m',
    scan_interval: overrides.scanInterval || '15m',
    global_scanner_enabled: overrides.liveScanner ?? true,
    scan_pct_threshold: overrides.scanPct ?? 2.0,
    scan_lookback: 3,
    entry_side: 'both',
    risk_pct_per_trade: overrides.riskPct ?? 1.0,
    max_total_risk_pct: 5,
    max_open_trades: 5,
    sl_type: 'fixed',
    sl_distance_pct: 1.0,
    tp_mode: 'fixed',
    tp_ratio: 2.0,
    enabled_signals: overrides.enabledSignals || ['vwap_filter', 'ema_dual_cross'],
    signal_params: {
      vwap_filter_mode: overrides.vwapMode || 'reclaim',
    },
    ...(overrides.config || {}),
  };

  const trades = overrides.trades || [
    {
      symbol: 'BTCUSDT',
      direction: 'LONG',
      entry_price: 60000,
      exit_price: 61200,
      initial_sl: 59400,
      final_sl: 60300,
      tp_price: 61200,
      entry_ts: 1_700_000_000_000,
      exit_ts: 1_700_007_200_000,
      holding_duration_ms: 7_200_000,
      qty: 0.16,
      pnl: 184.2,
      pnl_pct: 1.92,
      realized_fee: 7.75,
      rr: 1.84,
      peak_rr: 2.35,
      initial_risk_usdt: 100,
      exit_reason: 'TAKE_PROFIT',
    },
    {
      symbol: 'ETHUSDT',
      direction: 'SHORT',
      entry_price: 3000,
      exit_price: 3030,
      initial_sl: 3030,
      final_sl: 3030,
      tp_price: 2940,
      entry_ts: 1_700_010_000_000,
      exit_ts: 1_700_013_600_000,
      holding_duration_ms: 3_600_000,
      qty: 3.33,
      pnl: -108.0,
      pnl_pct: -1.08,
      realized_fee: 8.0,
      rr: -1.08,
      peak_rr: 0.45,
      initial_risk_usdt: 100,
      exit_reason: 'STOP_LOSS',
    },
  ];

  const diagnostics = overrides.diagnostics || {
    schemaVersion: 'bt_diag_v1',
    scanInterval: overrides.scanInterval || '15m',
    stepInterval: overrides.stepInterval || '5m',
    useGlobalScanner: overrides.useGlobalScanner ?? true,
    takerFeeRatePerSide: 0.0004,
    fundingModeled: false,
    slippageModeledPct: 0,
    requestedSymbols: overrides.symbols || ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    loadedSymbols: ['BTCUSDT', 'ETHUSDT'],
    skippedSymbols: overrides.skippedSymbols || ['SOLUSDT: 20/101 candles on 5m'],
    requiredTimeframes: ['5m', '15m', '1h'],
    timeline: { bars: 1200, startTs: 1_700_000_000_000, endTs: 1_700_500_000_000 },
    symbolCoverage: [
      { symbol: 'BTCUSDT', candles: 1300, warmup: 100, simBars: 1200, firstTs: 1_699_900_000_000, lastTs: 1_700_500_000_000 },
      { symbol: 'ETHUSDT', candles: 1300, warmup: 100, simBars: 1200, firstTs: 1_699_900_000_000, lastTs: 1_700_500_000_000 },
    ],
    entryFunnel: {
      barsEvaluated: 2400,
      scannerBlocked: 1850,
      tradingWindowBlocked: 0,
      frequencyCapBlocked: 0,
      totalSlGuardBlocked: 0,
      totalRiskCeilingBlocked: 0,
      maxOpenTradesBlocked: 12,
      cooldownBlocked: 40,
      afterOpportunityBlocked: 0,
      signalBlocked: 490,
      mtfSyncBlocked: 0,
      mtfCorrBlocked: 0,
      signalScoreBlocked: 0,
      equityDepletedBlocked: 0,
      slBoundsBlocked: 2,
      feeDragBlocked: 4,
      sizingBlocked: 0,
      entriesOpened: 2,
    },
    exitEvents: {
      slHits: 1,
      slBreakevenHits: 0,
      tpHits: 1,
      timeStopHits: 0,
      exitSignalCloses: 0,
      exitSignalSlLocks: 0,
      forceCloses: 0,
    },
  };

  return {
    id: overrides.id || 'bt-run-1',
    savedAt: overrides.savedAt || 1_700_600_000_000,
    strategyLabel: baseConfig.strategy_label,
    sourceType: overrides.sourceType || 'preset',
    days: overrides.days || 14,
    scanInterval: baseConfig.scan_interval,
    startingBalance: 10000,
    useGlobalScanner: overrides.useGlobalScanner ?? true,
    symbols: overrides.symbols || ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    config: baseConfig,
    result: {
      totalTrades: trades.length,
      wins: trades.filter((t) => t.pnl > 0).length,
      losses: trades.filter((t) => t.pnl <= 0).length,
      winRate: trades.length > 0 ? Number(((trades.filter((t) => t.pnl > 0).length / trades.length) * 100).toFixed(1)) : 0,
      totalPnl: Number(trades.reduce((s, t) => s + t.pnl, 0).toFixed(2)),
      pnlPct: Number(((trades.reduce((s, t) => s + t.pnl, 0) / 10000) * 100).toFixed(2)),
      profitFactor: 1.71,
      maxDrawdown: 108,
      maxDrawdownPct: 1.08,
      sharpeRatio: 0.45,
      expectancy: 38.1,
      avgWin: 184.2,
      avgLoss: 108,
      startingBalance: 10000,
      endingBalance: 10076.2,
      totalFees: 15.75,
      executionTimeMs: 310,
      symbolPerformance: [
        { symbol: 'BTCUSDT', totalTrades: 1, wins: 1, losses: 0, winRate: 100, totalPnl: 184.2, profitFactor: 99.99, isRecommended: true },
        { symbol: 'ETHUSDT', totalTrades: 1, wins: 0, losses: 1, winRate: 0, totalPnl: -108, profitFactor: 0, isRecommended: false },
      ],
      trades,
      diagnostics,
    },
  };
};

describe('Backtest Parity Audit & Multi-Run Review Bundle Export', () => {
  it('flags scanner mismatch, VWAP velocity tension, skipped warmup pairs, and funnel bottlenecks', () => {
    const run = makeSampleRun({
      liveScanner: true,
      useGlobalScanner: false,
      vwapMode: 'reclaim',
      scanPct: 2.0,
    });

    const parity = analyzeBacktestParity(run.result, run.config, {
      days: run.days,
      scanInterval: run.scanInterval,
      useGlobalScanner: run.useGlobalScanner,
      symbols: run.symbols,
    });

    const ids = parity.warnings.map((w) => w.id);
    assert.ok(ids.includes('scanner_gate_mismatch'), 'should flag live vs backtest scanner gate mismatch');
    assert.ok(ids.includes('skipped_symbols_warmup'), 'should flag skipped warmup symbols');
    assert.ok(ids.includes('heavy_fee_drag_rejections'), 'should flag heavy fee drag rejections');
    assert.equal(parity.timeframes.multiTfStepping, true);
    assert.equal(parity.topBottlenecks[0].gate, 'scannerBlocked');
    assert.ok(parity.funnelSummary.includes('Evaluated 2,400 idle symbol-bars'));
  });

  it('flags VWAP reclaim + high scanner velocity tension when scanner gate is enabled', () => {
    const run = makeSampleRun({
      liveScanner: true,
      useGlobalScanner: true,
      vwapMode: 'reclaim',
      scanPct: 2.0,
    });
    const parity = analyzeBacktestParity(run.result, run.config, {
      days: run.days,
      scanInterval: run.scanInterval,
      useGlobalScanner: true,
      symbols: run.symbols,
    });
    assert.ok(parity.warnings.some((w) => w.id === 'vwap_velocity_tension'));
  });

  it('builds a multi-run review bundle with cross-run leaderboard, config diffs, peak R efficiency, and pasteable Markdown+JSON', () => {
    const runA = makeSampleRun({ id: 'bt-1', strategyLabel: 'Variant A', riskPct: 1.0, scanPct: 2.0 });
    const runB = makeSampleRun({
      id: 'bt-2',
      strategyLabel: 'Variant B',
      riskPct: 1.5,
      scanPct: 1.0,
      vwapMode: 'trend_side',
      skippedSymbols: [],
    });

    const bundle = buildBacktestReviewBundle([runA, runB], { mode: 'compact' });
    assert.equal(bundle.schema, 'momentum_backtest_review_bundle_v1');
    assert.equal(bundle.runCount, 2);
    assert.equal(bundle.crossRunComparison.leaderboard.length, 2);

    const diffKeys = bundle.crossRunComparison.configDiffs.map((d) => d.key);
    assert.ok(diffKeys.includes('risk_pct_per_trade'), 'should highlight risk_pct_per_trade diff');
    assert.ok(diffKeys.includes('scan_pct_threshold'), 'should highlight scan_pct_threshold diff');
    assert.ok(bundle.runs[0].breakdowns.streaksAndEfficiency.avgPeakR > 0, 'should compute avgPeakR');
    assert.ok(bundle.runs[0].breakdowns.streaksAndEfficiency.avgGivebackR !== null, 'should compute avgGivebackR');
    assert.equal(bundle.runs[0].trades[0].finalSl, 60300);
    assert.equal(bundle.runs[0].trades[0].peakRr, 2.35);

    const pasteText = buildBacktestPasteBundle([runA, runB], { mode: 'compact' });
    assert.ok(pasteText.includes('## Selected Runs Comparison'));
    assert.ok(pasteText.includes('## Config Differences Across Selected Runs'));
    assert.ok(pasteText.includes('## Parity, Integrity & Funnel Highlights'));
    assert.ok(pasteText.includes('momentum_backtest_review_bundle_v1'));

    const mdSingle = buildBacktestAnalysisReport({
      strategyTitle: runA.strategyLabel,
      config: runA.config,
      simulation: { days: runA.days, scanInterval: runA.scanInterval, useGlobalScanner: runA.useGlobalScanner, symbols: runA.symbols },
      results: runA.result,
    });
    assert.ok(mdSingle.includes('## Live vs Backtest Parity Checks'));
    assert.ok(mdSingle.includes('## Entry Gate Funnel'));
  });

  it('bounds trades in compact paste mode while keeping all trades and symbolCoverage in full JSON download mode', () => {
    const manyTrades = Array.from({ length: 60 }, (_, i) => ({
      symbol: 'BTCUSDT',
      direction: i % 2 === 0 ? 'LONG' : 'SHORT',
      entry_price: 50000,
      exit_price: 50500,
      initial_sl: 49500,
      final_sl: 49800,
      entry_ts: 1_700_000_000_000 + i * 3_600_000,
      exit_ts: 1_700_000_000_000 + i * 3_600_000 + 1_800_000,
      holding_duration_ms: 1_800_000,
      qty: 0.1,
      pnl: i === 59 ? 500 : (i % 3 === 0 ? -50 : 60),
      pnl_pct: 0.5,
      realized_fee: 4,
      rr: i % 3 === 0 ? -0.5 : 0.6,
      peak_rr: 1.1,
      exit_reason: i === 59 ? 'BACKTEST_END_FORCE_CLOSE' : 'TAKE_PROFIT',
    }));
    const run = makeSampleRun({ trades: manyTrades });

    const compact = buildBacktestReviewBundle([run], { mode: 'compact' });
    assert.equal(compact.runs[0].tradesMeta.totalCount, 60);
    assert.equal(compact.runs[0].trades.length, 35);
    assert.equal(compact.runs[0].tradesMeta.omittedCount, 25);
    assert.ok(compact.runs[0].trades.some((t) => t.reason === 'BACKTEST_END_FORCE_CLOSE'), 'compact mode must always retain force-closed trades');
    assert.equal(compact.runs[0].engineDiagnostics.symbolCoverage, undefined);

    const { filename, bundle: full, jsonText } = buildBacktestJsonBundle([run]);
    assert.ok(filename.endsWith('.json'));
    assert.equal(full.bundleMode, 'full');
    assert.equal(full.runs[0].trades.length, 60);
    assert.equal(full.runs[0].tradesMeta.omittedCount, 0);
    assert.equal(full.runs[0].engineDiagnostics.symbolCoverage.length, 2);
    assert.ok(JSON.parse(jsonText).schema === 'momentum_backtest_review_bundle_v1');
  });
});

describe('High-Capacity Backtest History (100 Runs + Compact Storage)', () => {
  it('supports >20 runs up to MAX_SAVED_RUNS=100, downsamples equityCurve, deduplicates config, and supports bulk delete', async () => {
    const store = new Map();
    const origStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };

    try {
      const {
        MAX_SAVED_RUNS,
        saveBacktestRun,
        loadBacktestHistory,
        deleteBacktestRuns,
        clearBacktestHistory,
      } = await import('../utils/backtestHistory.js');

      assert.equal(MAX_SAVED_RUNS, 100);
      clearBacktestHistory();

      const bigCurve = Array.from({ length: 450 }, (_, i) => ({
        timestamp: 1_700_000_000_000 + i * 60_000,
        balance: 10000 + i,
        equity: 10000 + i,
      }));

      for (let i = 0; i < 30; i++) {
        saveBacktestRun({
          strategyLabel: `Strat ${i + 1}`,
          sourceType: 'preset',
          symbols: ['BTCUSDT', 'ETHUSDT'],
          days: 14,
          scanInterval: '15m',
          startingBalance: 10000,
          useGlobalScanner: true,
          config: { strategy_label: `Strat ${i + 1}`, scan_interval: '15m' },
          result: {
            totalTrades: 2,
            wins: 1,
            losses: 1,
            winRate: 50,
            totalPnl: i * 10,
            pnlPct: i * 0.1,
            profitFactor: 1.2,
            maxDrawdownPct: 1,
            sharpeRatio: 0.2,
            config: { strategy_label: `Strat ${i + 1}`, scan_interval: '15m' },
            equityCurve: bigCurve,
            trades: [{ symbol: 'BTCUSDT', pnl: 10, candles: [{ t: 1 }] }],
            diagnostics: { schemaVersion: 'bt_diag_v1', stepInterval: '5m' },
          },
        });
      }

      const loaded = loadBacktestHistory();
      assert.equal(loaded.length, 30, 'should retain all 30 runs well past previous 20-run limit');
      assert.equal(loaded[0].result.equityCurve.length, 160, 'should downsample equityCurve to 160 points');
      assert.equal(loaded[0].result.trades[0].candles, undefined, 'should strip trade candles');
      assert.equal(loaded[0].result.diagnostics.stepInterval, '5m', 'should preserve diagnostics');
      assert.equal(loaded[0].result.config.scan_interval, '15m', 'should rehydrate result.config from entry.config');

      const rawSerialized = JSON.parse(store.get('momentum_backtest_history_v1'));
      assert.equal(rawSerialized[0].result.config, undefined, 'serialized payload should omit duplicate result.config');

      const afterBulkDelete = deleteBacktestRuns([loaded[0].id, loaded[1].id]);
      assert.equal(afterBulkDelete.length, 28);
      clearBacktestHistory();
    } finally {
      globalThis.localStorage = origStorage;
    }
  });
});

describe('Saved Backtest History Filtering, Pre-Indexing & Sorting', () => {
  it('indexes runs once and filters accurately by outcome, timeframe, scanner mode, duration, integrity, search, and sort order', async () => {
    const {
      indexSavedBacktestRuns,
      getSavedRunFilterOptions,
      countActiveHistorySecondaryFilters,
      filterAndSortSavedBacktests,
    } = await import('../utils/backtestHistoryFiltering.js');

    const cleanProfit15m = makeSampleRun({
      id: 'r1',
      savedAt: 1_700_600_000_000,
      strategyLabel: 'Alpha Trend 15m',
      scanInterval: '15m',
      days: 14,
      liveScanner: true,
      useGlobalScanner: true,
      vwapMode: 'trend_side',
      skippedSymbols: [],
      diagnostics: {
        schemaVersion: 'bt_diag_v1',
        scanInterval: '15m',
        stepInterval: '15m',
        useGlobalScanner: true,
        skippedSymbols: [],
        entryFunnel: { barsEvaluated: 500, entriesOpened: 10, feeDragBlocked: 0 },
      },
      trades: Array.from({ length: 16 }, () => ({
        symbol: 'BTCUSDT',
        direction: 'LONG',
        pnl: 25,
        rr: 1.0,
        exit_reason: 'TAKE_PROFIT',
        holding_duration_ms: 3_600_000,
      })),
    });
    cleanProfit15m.result.totalPnl = 400;
    cleanProfit15m.result.profitFactor = 2.8;
    cleanProfit15m.result.winRate = 68;
    cleanProfit15m.result.maxDrawdownPct = 2.1;

    const flaggedLoss1h = makeSampleRun({
      id: 'r2',
      savedAt: 1_700_700_000_000,
      strategyLabel: 'Beta Reclaim 1h',
      scanInterval: '1h',
      days: 60,
      liveScanner: true,
      useGlobalScanner: false, // parity mismatch -> flagged!
      skippedSymbols: ['SOLUSDT: 0 candles'],
      trades: [
        { symbol: 'ETHUSDT', direction: 'SHORT', pnl: -150, rr: -1.5, exit_reason: 'STOP_LOSS' },
      ],
    });
    flaggedLoss1h.result.totalPnl = -150;
    flaggedLoss1h.result.profitFactor = 0.4;
    flaggedLoss1h.result.winRate = 25;
    flaggedLoss1h.result.maxDrawdownPct = 8.5;

    const cleanShort5m = makeSampleRun({
      id: 'r3',
      savedAt: 1_700_500_000_000,
      strategyLabel: 'Gamma Scalp 5m',
      scanInterval: '5m',
      days: 5,
      liveScanner: false,
      useGlobalScanner: false,
      vwapMode: 'trend_side',
      skippedSymbols: [],
      diagnostics: {
        schemaVersion: 'bt_diag_v1',
        scanInterval: '5m',
        stepInterval: '5m',
        useGlobalScanner: false,
        skippedSymbols: [],
        entryFunnel: { barsEvaluated: 800, entriesOpened: 20, feeDragBlocked: 0 },
      },
      trades: Array.from({ length: 20 }, () => ({
        symbol: 'SOLUSDT',
        direction: 'LONG',
        pnl: 10,
        rr: 0.5,
        exit_reason: 'TAKE_PROFIT',
        holding_duration_ms: 1_800_000,
      })),
    });
    cleanShort5m.result.totalPnl = 200;
    cleanShort5m.result.profitFactor = 1.9;
    cleanShort5m.result.winRate = 75;
    cleanShort5m.result.maxDrawdownPct = 1.2;

    const indexed = indexSavedBacktestRuns([cleanProfit15m, flaggedLoss1h, cleanShort5m]);
    const selectedSet = new Set(['r1', 'r3']);
    const opts = getSavedRunFilterOptions(indexed, selectedSet);

    assert.deepEqual(opts.timeframes, ['5m', '15m', '1h']);
    assert.deepEqual(opts.durationBuckets, ['short', 'medium', 'long']);
    assert.equal(opts.counts.profitable, 2);
    assert.equal(opts.counts.loss, 1);
    assert.equal(opts.counts.selected, 2);
    assert.equal(opts.counts.flagged, 1);
    assert.equal(opts.counts.clean, 2);

    assert.equal(countActiveHistorySecondaryFilters({ timeframeFilter: '15m', sortBy: 'pnl_desc' }), 2);
    assert.equal(countActiveHistorySecondaryFilters({}), 0);

    // Filter by flagged integrity
    const flagged = filterAndSortSavedBacktests(indexed, { integrityFilter: 'flagged' });
    assert.deepEqual(flagged.map((r) => r.id), ['r2']);

    // Filter by direct scanner + short duration
    const directShort = filterAndSortSavedBacktests(indexed, { scannerFilter: 'direct', durationFilter: 'short' });
    assert.deepEqual(directShort.map((r) => r.id), ['r3']);

    // Filter by selected + sort by highest WR
    const selectedByWr = filterAndSortSavedBacktests(indexed, {
      outcomeFilter: 'selected',
      sortBy: 'wr_desc',
      selectedIdSet: selectedSet,
    });
    assert.deepEqual(selectedByWr.map((r) => r.id), ['r3', 'r1']);

    // Sort by best P&L
    const byPnl = filterAndSortSavedBacktests(indexed, { sortBy: 'pnl_desc' });
    assert.deepEqual(byPnl.map((r) => r.id), ['r1', 'r3', 'r2']);

    // Multi-token search
    const searched = filterAndSortSavedBacktests(indexed, { searchQuery: 'gamma solusdt' });
    assert.deepEqual(searched.map((r) => r.id), ['r3']);
  });
});

describe('UI & Backend Wiring Regression Guards for Bundle Export & Performance', () => {
  it('wires memoized windowed SavedBacktestHistoryPanel with easy-nav filters and zero hot WS scanner subscriptions in BacktestPanel', () => {
    const panelSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'BacktestPanel.jsx'),
      'utf8',
    );
    const historyPanelSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'backtest', 'SavedBacktestHistoryPanel.jsx'),
      'utf8',
    );

    // BacktestPanel performance & wiring guards
    assert.ok(panelSrc.includes('hydrateBacktestHistory'), 'BacktestPanel must hydrate IndexedDB history on mount');
    assert.ok(panelSrc.includes('<SavedBacktestHistoryPanel'), 'BacktestPanel must delegate saved history to memoized SavedBacktestHistoryPanel');
    assert.ok(!panelSrc.includes('useTradingStore((state) => state.scannerResults'), 'BacktestPanel must not subscribe reactively to hot WS scannerResults ticks');
    assert.ok(!panelSrc.includes('useTradingStore((state) => state.variantScannerResults'), 'BacktestPanel must not subscribe reactively to hot WS variantScannerResults ticks');
    assert.ok(panelSrc.includes('useDeferredValue(searchQuery)'), 'BacktestPanel must defer trade ledger search');
    assert.ok(panelSrc.includes('data-testid="bt-copy-bundle-btn"'), 'BacktestPanel toolbar must render Copy Review Bundle button');
    assert.ok(panelSrc.includes('data-testid="bt-download-bundle-btn"'), 'BacktestPanel toolbar must render JSON download button');

    // SavedBacktestHistoryPanel filters, bundle export & DOM windowing guards
    assert.ok(historyPanelSrc.includes('React.memo(function SavedBacktestHistoryPanel'), 'SavedBacktestHistoryPanel must be React.memo isolated');
    assert.ok(historyPanelSrc.includes('React.memo(function SavedRunRow'), 'SavedRunRow must be React.memo isolated');
    assert.ok(historyPanelSrc.includes('[content-visibility:auto]'), 'SavedRunRow must use CSS content-visibility containment');
    assert.ok(historyPanelSrc.includes('useDeferredValue(searchText)'), 'History search must use useDeferredValue');
    assert.ok(historyPanelSrc.includes('data-testid="bt-history-outcome-filter"'), 'Must render outcome filter strip');
    assert.ok(historyPanelSrc.includes('data-testid="bt-history-filters-toggle"'), 'Must render progressive filters toggle');
    assert.ok(historyPanelSrc.includes('data-testid="bt-history-filters-drawer"'), 'Must render secondary filters drawer');
    assert.ok(historyPanelSrc.includes('data-testid="bt-history-show-more-btn"'), 'Must window DOM rows with Show more pagination');
    assert.ok(historyPanelSrc.includes('data-testid="bt-bundle-selection-bar"'), 'Must render selection bundle bar');
    assert.ok(historyPanelSrc.includes('data-testid="bt-select-run-checkbox"'), 'Must render per-run selection checkboxes');
    assert.ok(historyPanelSrc.includes('data-testid="bt-copy-selected-bundle-btn"'), 'Must render Copy Paste Bundle button');
    assert.ok(historyPanelSrc.includes('data-testid="bt-download-selected-bundle-btn"'), 'Must render Download JSON button');
  });

  it('wires entryFunnel, exitEvents, symbolCoverage, final_sl, and peak_rr in backend BacktestService', () => {
    const backendSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'backend', 'node', 'src', 'engine', 'backtest.service.ts'),
      'utf8',
    );
    assert.ok(backendSrc.includes("schemaVersion: 'bt_diag_v1'"));
    assert.ok(backendSrc.includes('entryFunnel'));
    assert.ok(backendSrc.includes('exitEvents'));
    assert.ok(backendSrc.includes('symbolCoverage'));
    assert.ok(backendSrc.includes('final_sl: pos.current_sl'));
    assert.ok(backendSrc.includes('peak_rr: roundTo(pos.peak_rr, 2)'));
  });

  it('caps recentRejections at 20 and separates signal misses (max 5) across backend, dev-server, UI, and exports', () => {
    const paritySrc = fs.readFileSync(
      path.join(REPO_ROOT, 'backend', 'node', 'src', 'engine', 'backtest-parity.util.ts'),
      'utf8',
    );
    const backendSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'backend', 'node', 'src', 'engine', 'backtest.service.ts'),
      'utf8',
    );
    const devBtSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'dev-server', 'backtest.ts'),
      'utf8',
    );
    const panelSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'BacktestPanel.jsx'),
      'utf8',
    );
    const cardSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'backtest', 'BacktestRejectionsCard.jsx'),
      'utf8',
    );

    // Ring buffer contract & constants
    assert.ok(paritySrc.includes('export const MAX_RECENT_REJECTIONS = 20;'));
    assert.ok(paritySrc.includes('export const MAX_RECENT_SIGNAL_MISSES = 5;'));
    assert.ok(paritySrc.includes('export class BoundedRejectionBuffer'));
    assert.ok(paritySrc.includes('toNewestFirstArray()'));

    // Backend & dev-server wire separate buffers so signal misses never evict gate rejections
    assert.ok(backendSrc.includes('new BoundedRejectionBuffer(MAX_RECENT_REJECTIONS)'));
    assert.ok(backendSrc.includes('new BoundedRejectionBuffer(MAX_RECENT_SIGNAL_MISSES)'));
    assert.ok(backendSrc.includes('recentRejections: recentRejections.toNewestFirstArray()'));
    assert.ok(backendSrc.includes('recentSignalMisses: recentSignalMisses.toNewestFirstArray()'));
    assert.ok(devBtSrc.includes('new BoundedRejectionBuffer(MAX_RECENT_REJECTIONS)'));
    assert.ok(devBtSrc.includes('new BoundedRejectionBuffer(MAX_RECENT_SIGNAL_MISSES)'));
    assert.ok(!backendSrc.includes("gate: 'scanner'"), 'Scanner pct threshold must not flood recentRejections');
    assert.ok(!devBtSrc.includes("gate: 'scanner'"), 'Dev preview scanner pct threshold must not flood recentRejections');

    // UI wiring
    assert.ok(panelSrc.includes('<BacktestRejectionsCard diagnostics={results?.diagnostics} />'));
    assert.ok(cardSrc.includes('React.memo(function BacktestRejectionsCard'));
    assert.ok(cardSrc.includes("r?.gate !== 'scanner'"));
    assert.ok(cardSrc.includes('data-testid="bt-rejections-card"'));
    assert.ok(cardSrc.includes('data-testid="bt-rejection-row"'));

    // Export caps at 20 gate rejections and 5 signal misses
    const manyGates = Array.from({ length: 28 }, (_, i) => ({
      ts: 1730000000000 + i * 60000,
      symbol: `SYM${i}USDT`,
      direction: i % 2 === 0 ? 'LONG' : 'SHORT',
      gate: 'total_sl_guard',
      reason: 'Total SL guard USDT',
      detail: `$${200 + i} >= $200`,
    }));
    const manyMisses = Array.from({ length: 12 }, (_, i) => ({
      ts: 1730000000000 + i * 60000,
      symbol: `MISS${i}USDT`,
      gate: 'signal',
      reason: 'Entry signals not met',
    }));

    const bundle = buildBacktestReviewBundle([{
      id: 'rej-test',
      strategyLabel: 'Rejection Cap Test',
      days: 30,
      scanInterval: '1h',
      symbols: ['BTCUSDT'],
      result: {
        totalTrades: 5,
        wins: 3,
        losses: 2,
        totalPnl: 100,
        startingBalance: 10000,
        trades: [],
        diagnostics: {
          schemaVersion: 'bt_diag_v1',
          entryFunnel: { barsEvaluated: 100, entriesOpened: 5, totalSlGuardBlocked: 28, signalBlocked: 12 },
          exitEvents: { slHits: 2, tpHits: 3 },
          recentRejections: manyGates,
          recentSignalMisses: manyMisses,
        },
      },
    }], { mode: 'compact' });

    assert.equal(bundle.runs[0].engineDiagnostics.recentRejections.length, 20);
    assert.equal(bundle.runs[0].engineDiagnostics.recentSignalMisses.length, 5);
  });
});

