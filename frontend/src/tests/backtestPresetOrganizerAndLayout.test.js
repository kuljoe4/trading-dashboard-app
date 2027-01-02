import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { organizeBacktestPresets } from '../utils/backtestPresetOrganizer.js';
import {
  resolvePresetBacktestSettings,
  buildBacktestConfigPayload,
  backtestConfigsMatch,
  buildStrategySnapshotReport,
  buildBacktestAnalysisReport,
  buildBacktestDiffReport,
} from '../utils/backtestAnalysisExport.js';
import {
  computeBacktestComparison,
  computeBacktestRuleSimilarity,
  sortBacktestRunsByRuleSimilarity,
} from '../utils/backtestComparison.js';
import { filterAndSortSavedBacktests } from '../utils/backtestHistoryFiltering.js';
import { sanitizeSessionConfig, sanitizeBacktestConfig } from '../api/client.js';
import {
  computePeriodicBuckets,
  resolveDefaultBacktestPeriodicTimeframe,
  resolveBacktestPeriodicAnchorTs,
} from '../utils/periodicPerformance.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Backtest Preset Organizer, Preset Backtest Configs, Copy Export & Result Diff', () => {
  const nowMs = Date.UTC(2026, 11, 24, 15, 0, 0);
  const samplePresets = [
    {
      name: 'Alpha Old',
      updated_at: new Date(nowMs - 40 * 86400_000).toISOString(),
      config: { scan_interval: '1h', risk_pct_per_trade: 1.0, trading_mode: 'live', enabled_signals: ['ema_dual'] },
    },
    {
      name: '5m Compounder',
      updated_at: new Date(nowMs - 2 * 86400_000).toISOString(),
      config: {
        scan_interval: '5m',
        risk_pct_per_trade: 0.6,
        trading_mode: 'paper',
        enabled_signals: ['momentum_pullback'],
        backtest_config: {
          days: 60,
          starting_balance: 10000,
          scan_interval: '5m',
          use_global_scanner: true,
          symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
        },
      },
    },
    {
      name: '15m Active Base',
      updated_at: new Date(nowMs - 20 * 86400_000).toISOString(),
      config: { scan_interval: '15m', risk_pct_per_trade: 0.5, trading_mode: 'paper', enabled_signals: ['macd_pbc'] },
    },
    {
      name: 'Freshly Tuned',
      updated_at: new Date(nowMs - 3600_000).toISOString(),
      config: { scan_interval: '5m', risk_pct_per_trade: 0.8, trading_mode: 'testnet', enabled_signals: ['engulfing'] },
    },
  ];

  it('organizes presets by recency, timeframe, and mode with accurate filter counts and BT descriptor', () => {
    const res = organizeBacktestPresets(samplePresets, {
      filter: 'all',
      groupBy: 'recency',
      activeBaseLabel: '15m Active Base',
      recentlyUsedNames: ['Alpha Old'],
      savedRuns: [
        { strategyLabel: '5m Compounder', savedAt: nowMs - 600_000 },
      ],
      nowMs,
    });

    assert.equal(res.counts.all, 4);
    assert.equal(res.counts.active, 1);
    assert.equal(res.counts.recent, 3); // 5m Compounder (tested), Alpha Old (used), Freshly Tuned (updated < 7d)
    assert.equal(res.defaultPresetName, '5m Compounder');

    const compounderOpt = res.options.find((o) => o.value === '5m Compounder');
    assert.ok(compounderOpt.description.includes('BT 60d/3p'));
    assert.ok(compounderOpt.description.includes('Tested'));

    const activeOnly = organizeBacktestPresets(samplePresets, {
      filter: 'active',
      activeBaseLabel: '15m Active Base',
      nowMs,
    });
    assert.equal(activeOnly.options.length, 1);
    assert.equal(activeOnly.options[0].value, '15m Active Base');

    const byTf = organizeBacktestPresets(samplePresets, {
      filter: 'all',
      groupBy: 'timeframe',
      nowMs,
    });
    assert.ok(byTf.options[0].group.startsWith('5m Timeframe'));
    assert.ok(byTf.options[byTf.options.length - 1].group.startsWith('1h Timeframe'));

    const byMode = organizeBacktestPresets(samplePresets, {
      filter: 'all',
      groupBy: 'mode',
      nowMs,
    });
    assert.ok(byMode.options.some((o) => o.group.startsWith('Paper Mode')));
    assert.ok(byMode.options.some((o) => o.group.startsWith('Live Mode')));
    assert.ok(byMode.options.some((o) => o.group.startsWith('Testnet Mode')));
  });

  it('separates Recently Added presets into their own filter tab and top group (newest added first)', () => {
    const presetsWithNew = [
      ...samplePresets,
      {
        name: 'Imported Older',
        created_at: new Date(nowMs - 2 * 3600_000).toISOString(),
        config: { scan_interval: '15m', risk_pct_per_trade: 0.75, trading_mode: 'paper', enabled_signals: ['ema_dual'] },
      },
      {
        name: 'Pasted Just Now',
        config: { scan_interval: '5m', risk_pct_per_trade: 1.0, trading_mode: 'paper', enabled_signals: ['macd_pbc'] },
      },
    ];

    const addedTsByName = new Map([['Pasted Just Now', nowMs - 120_000]]);
    const allView = organizeBacktestPresets(presetsWithNew, {
      filter: 'all',
      groupBy: 'recency',
      activeBaseLabel: '15m Active Base',
      recentlyUsedNames: ['Alpha Old'],
      recentlyAddedNames: ['Pasted Just Now'],
      addedTsByName,
      nowMs,
    });

    assert.equal(allView.counts.added, 2);
    // Recently Added must appear right at the top of the dropdown, never mixed into other groups
    assert.equal(allView.options[0].value, 'Pasted Just Now');
    assert.equal(allView.options[0].group, 'Recently Added (2)');
    assert.ok(allView.options[0].description.includes('Added '));
    assert.equal(allView.options[1].value, 'Imported Older');
    assert.equal(allView.options[1].group, 'Recently Added (2)');

    const addedOnly = organizeBacktestPresets(presetsWithNew, {
      filter: 'added',
      groupBy: 'recency',
      activeBaseLabel: '15m Active Base',
      recentlyAddedNames: ['Pasted Just Now'],
      addedTsByName,
      nowMs,
    });
    assert.deepEqual(
      addedOnly.options.map((o) => o.value),
      ['Pasted Just Now', 'Imported Older'],
    );
    assert.ok(addedOnly.options.every((o) => o.group === 'Recently Added (2)'));
  });

  it('sanitizes and normalizes preset backtest_config (including camelCase aliases) while stripping unknown keys', () => {
    const cleaned = sanitizeBacktestConfig({
      days: 9999,
      startingBalance: 25000,
      scanInterval: '15m',
      useGlobalScanner: false,
      symbols: ['btc', 'ETHUSDT', 'btc', 'invalid$$$symbol_too_long_exceeds_twenty_chars'],
      injectedKey: 'evil',
    });

    assert.deepEqual(cleaned, {
      days: 730,
      starting_balance: 25000,
      scan_interval: '15m',
      use_global_scanner: false,
      symbols: ['BTCUSDT', 'ETHUSDT'],
    });
    assert.equal(sanitizeBacktestConfig({}), undefined);

    const sanitizedSession = sanitizeSessionConfig({
      strategy_label: 'Test',
      backtest_config: { days: 45, scanInterval: '30m', symbols: ['sol'] },
      unknown_prop: 123,
    });
    assert.deepEqual(sanitizedSession.backtest_config, {
      days: 45,
      scan_interval: '30m',
      symbols: ['SOLUSDT'],
    });
    assert.equal(sanitizedSession.unknown_prop, undefined);
  });

  it('resolves preset backtest defaults and detects match/dirty states accurately', () => {
    const presetCfg = samplePresets[1].config;
    const resolved = resolvePresetBacktestSettings(presetCfg);
    assert.equal(resolved.hasPresetBacktestConfig, true);
    assert.equal(resolved.days, 60);
    assert.equal(resolved.startingBalance, 10000);
    assert.equal(resolved.scanInterval, '5m');
    assert.equal(resolved.useGlobalScanner, true);
    assert.deepEqual(resolved.symbols, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

    assert.equal(backtestConfigsMatch(presetCfg, resolved), true);
    assert.equal(backtestConfigsMatch(presetCfg, { ...resolved, days: 30 }), false);

    // Fallback when preset has no backtest_config (1d strategy defaults to 365d)
    const fallbackResolved = resolvePresetBacktestSettings({
      scan_interval: '1d',
      global_scanner_enabled: false,
      symbols: ['BNBUSDT'],
    });
    assert.equal(fallbackResolved.hasPresetBacktestConfig, false);
    assert.equal(fallbackResolved.days, 365);
    assert.equal(fallbackResolved.useGlobalScanner, false);
    assert.deepEqual(fallbackResolved.symbols, ['BNBUSDT']);

    const payload = buildBacktestConfigPayload(fallbackResolved);
    assert.equal(payload.days, 365);
    assert.equal(payload.scan_interval, '1d');
    assert.equal(payload.use_global_scanner, false);
  });

  it('generates shareable Markdown strategy snapshot and full analysis reports with config JSON', () => {
    const cfg = samplePresets[1].config;
    const snapshot = buildStrategySnapshotReport({
      strategyTitle: '5m Compounder',
      strategySource: 'Saved Preset',
      config: cfg,
      simulation: { days: 60, scanInterval: '5m', startingBalance: 10000, useGlobalScanner: true, symbols: ['BTCUSDT', 'ETHUSDT'] },
    });
    assert.ok(snapshot.includes('## Strategy Snapshot — 5m Compounder'));
    assert.ok(snapshot.includes('"backtest_config"'));
    assert.ok(snapshot.includes('"days": 60'));

    const report = buildBacktestAnalysisReport({
      strategyTitle: '5m Compounder',
      strategySource: 'Saved Preset',
      config: cfg,
      simulation: { days: 60, scanInterval: '5m', startingBalance: 10000, useGlobalScanner: true, symbols: ['BTCUSDT', 'ETHUSDT'] },
      results: {
        totalTrades: 4,
        wins: 3,
        losses: 1,
        winRate: 75,
        totalPnl: 420.5,
        pnlPct: 4.21,
        profitFactor: 3.1,
        maxDrawdown: 110,
        maxDrawdownPct: 1.1,
        sharpeRatio: 1.4,
        expectancy: 105.12,
        avgWin: 180,
        avgLoss: -120,
        startingBalance: 10000,
        totalFees: 14.5,
        executionTimeMs: 950,
        symbolPerformance: [
          { symbol: 'BTCUSDT', totalTrades: 2, winRate: 100, totalPnl: 360, profitFactor: 9.9, isRecommended: true },
          { symbol: 'ETHUSDT', totalTrades: 2, winRate: 50, totalPnl: 60.5, profitFactor: 1.5, isRecommended: true },
        ],
        trades: [
          { symbol: 'BTCUSDT', direction: 'LONG', pnl: 200, rr: 2.0, exit_reason: 'TP_HIT', holding_duration_ms: 1800000 },
          { symbol: 'BTCUSDT', direction: 'SHORT', pnl: 160, rr: 1.6, exit_reason: 'TRAILING_SL', holding_duration_ms: 900000 },
          { symbol: 'ETHUSDT', direction: 'LONG', pnl: 180.5, rr: 1.8, exit_reason: 'TP_HIT', holding_duration_ms: 1200000 },
          { symbol: 'ETHUSDT', direction: 'SHORT', pnl: -120, rr: -1.0, exit_reason: 'SL_HIT', holding_duration_ms: 600000 },
        ],
      },
    });
    assert.ok(report.includes('# Backtest Report — 5m Compounder'));
    assert.ok(report.includes('## Performance KPIs'));
    assert.ok(report.includes('## Direction Breakdown'));
    assert.ok(report.includes('## Exit Reason Breakdown'));
    assert.ok(report.includes('## Pair Performance (2/2 Recommended)'));
    assert.ok(report.includes('## Strategy Config Snapshot (JSON)'));
  });

  it('computes Before -> After result diffs, config changes, pair impact, and diff report', () => {
    const baseline = {
      id: 'run-a',
      strategyLabel: '5m Compounder v1',
      days: 60,
      scanInterval: '5m',
      startingBalance: 10000,
      useGlobalScanner: true,
      symbols: ['BTCUSDT', 'ETHUSDT'],
      config: { risk_pct_per_trade: 0.6, time_stop_enabled: true, time_stop_candles: 10, time_stop_min_mfe_r: 0.45, enabled_signals: ['momentum_pullback'] },
      result: {
        totalTrades: 167,
        winRate: 38.32,
        totalPnl: -549.79,
        pnlPct: -5.5,
        profitFactor: 0.81,
        maxDrawdownPct: 8.01,
        expectancy: -3.29,
        sharpeRatio: -0.1,
        totalFees: 342.88,
        startingBalance: 10000,
        symbolPerformance: [
          { symbol: 'BTCUSDT', totalTrades: 80, winRate: 40, totalPnl: -200, profitFactor: 0.85 },
          { symbol: 'ETHUSDT', totalTrades: 87, winRate: 36, totalPnl: -349.79, profitFactor: 0.77 },
        ],
        trades: [],
      },
    };

    const current = {
      id: 'run-b',
      strategyLabel: '5m Compounder v2',
      days: 60,
      scanInterval: '15m',
      startingBalance: 10000,
      useGlobalScanner: true,
      symbols: ['BTCUSDT', 'ETHUSDT'],
      config: { risk_pct_per_trade: 0.5, time_stop_enabled: false, enabled_signals: ['momentum_pullback'] },
      result: {
        totalTrades: 140,
        winRate: 51.4,
        totalPnl: 620.1,
        pnlPct: 6.2,
        profitFactor: 1.54,
        maxDrawdownPct: 3.4,
        expectancy: 4.43,
        sharpeRatio: 0.82,
        totalFees: 210.0,
        startingBalance: 10000,
        symbolPerformance: [
          { symbol: 'BTCUSDT', totalTrades: 70, winRate: 54, totalPnl: 410.1, profitFactor: 1.72 },
          { symbol: 'ETHUSDT', totalTrades: 70, winRate: 49, totalPnl: 210.0, profitFactor: 1.35 },
        ],
        trades: [],
      },
    };

    const diff = computeBacktestComparison(baseline, current);
    assert.equal(diff.verdict, 'improved');
    assert.equal(diff.warnings.length, 0);

    const pnlMetric = diff.metrics.find((m) => m.id === 'totalPnl');
    const ddMetric = diff.metrics.find((m) => m.id === 'maxDrawdownPct');
    assert.equal(pnlMetric.direction, 'improved');
    assert.equal(ddMetric.direction, 'improved'); // Lower drawdown is an improvement

    assert.ok(diff.configDiffs.some((c) => c.key === 'scan_interval' && c.before === '5m' && c.after === '15m'));
    assert.ok(diff.configDiffs.some((c) => c.key === 'time_stop' && c.after === 'Off'));
    assert.equal(diff.pairDiffs.length, 2);
    assert.ok(diff.pairDiffs[0].pnlDelta > 0);

    const diffMd = buildBacktestDiffReport(diff);
    assert.ok(diffMd.includes('# Backtest Diff — 5m Compounder v1 → 5m Compounder v2'));
    assert.ok(diffMd.includes('## Strategy & Setup Changes'));
  });

  it('wires searchable BrandedSelect, compact layout, copy actions, diff panel, preset save, and pin target selector in BacktestPanel', () => {
    const selectSrc = fs.readFileSync(path.resolve(__dirname, '../components/ui/BrandedSelect.jsx'), 'utf8');
    const panelSrc = fs.readFileSync(path.resolve(__dirname, '../components/BacktestPanel.jsx'), 'utf8');
    const diffSrc = fs.readFileSync(path.resolve(__dirname, '../components/BacktestDiffCard.jsx'), 'utf8');
    const mobileSheetSrc = fs.readFileSync(path.resolve(__dirname, '../components/backtest/BacktestMobilePresetSheet.jsx'), 'utf8');

    assert.ok(selectSrc.includes('searchable = false'), 'BrandedSelect must support searchable prop');
    assert.ok(selectSrc.includes('item.recencyNote'), 'BrandedSelect must render recencyNote on its own line when provided');
    assert.ok(panelSrc.includes('<BacktestMobilePresetSheet'), 'BacktestPanel must render mobile bottom-sheet preset recency timeline');
    assert.ok(mobileSheetSrc.includes('bt-preset-timeline-sheet') && mobileSheetSrc.includes('shouldIgnoreTapClick'), 'BacktestMobilePresetSheet must expose timeline sheet testid and guard scroll taps');
    assert.ok(panelSrc.includes('bt-preset-filter-') && panelSrc.includes("id: 'added'") && panelSrc.includes("id: 'recent'"), 'BacktestPanel must provide Added and Recent preset filters');
    assert.ok(panelSrc.includes('loadRecentlyAddedPresetEntries') && panelSrc.includes('presets:updated'), 'BacktestPanel must load and live-sync recently added presets');
    assert.ok(panelSrc.includes('bt-preset-group-by'), 'BacktestPanel must provide Group By selector');
    assert.ok(panelSrc.includes('bt-selected-pairs-strip'), 'BacktestPanel must render dense selected pairs chip strip');
    assert.ok(panelSrc.includes('bt-pairs-expand-toggle'), 'BacktestPanel must collapse large selected pair lists');
    assert.ok(panelSrc.includes('bt-toggle-setup'), 'BacktestPanel must allow collapsing setup once results exist');
    assert.ok(panelSrc.includes('bt-copy-snapshot-btn'), 'BacktestPanel must provide Copy Snapshot button');
    assert.ok(panelSrc.includes('bt-copy-results-btn'), 'BacktestPanel must provide Copy Results & Snapshot button');
    assert.ok(panelSrc.includes('bt-save-preset-bt-config'), 'BacktestPanel must allow saving backtest settings onto presets');
    assert.ok(panelSrc.includes('bt-pin-target-select'), 'BacktestPanel must let users see and choose the exact Watchlist pin destination');
    assert.ok(panelSrc.includes('bt-pin-baseline-btn') && panelSrc.includes('<BacktestDiffCard'), 'BacktestPanel must wire Before/After results diff');
    assert.ok(panelSrc.includes('<BacktestPeriodicPerformanceCard'), 'BacktestPanel must render Periodic Performance chart for backtest results');
    assert.ok(panelSrc.includes('@min-[880px]/results:grid-cols-12') && panelSrc.includes('@min-[880px]/backtest:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]') && panelSrc.includes('@min-[560px]/settings:grid-cols-12'), 'BacktestPanel must use the available setup width for two-column layout while preserving side-by-side charts');
    assert.ok(diffSrc.includes('bt-results-diff-card') && diffSrc.includes('bt-copy-diff-btn'), 'BacktestDiffCard must render diff card and copy diff button');
  });

  it('computes Backtest Periodic Performance granularity and end-window anchor for historical runs', () => {
    assert.equal(resolveDefaultBacktestPeriodicTimeframe(7), '7D');
    assert.equal(resolveDefaultBacktestPeriodicTimeframe(14), '14D');
    assert.equal(resolveDefaultBacktestPeriodicTimeframe(30), '4W');
    assert.equal(resolveDefaultBacktestPeriodicTimeframe(90), '6M');
    assert.equal(resolveDefaultBacktestPeriodicTimeframe(365), '1Y');

    // Saved backtest from 2 months ago must anchor to its last trade exit_ts, not Date.now()
    const historicalEnd = Date.UTC(2026, 9, 15, 18, 0, 0);
    const trades = [
      { exit_ts: historicalEnd - 2 * 86400_000, pnl: 120 },
      { exit_ts: historicalEnd - 86400_000, pnl: -40 },
      { exit_ts: historicalEnd, pnl: 85 },
    ];
    const anchor = resolveBacktestPeriodicAnchorTs(trades, [], nowMs);
    assert.equal(anchor, historicalEnd);

    const { buckets } = computePeriodicBuckets({ trades, timeframe: '7D', nowTs: anchor });
    const totalPnl = buckets.reduce((acc, b) => acc + b.pnl, 0);
    const totalCount = buckets.reduce((acc, b) => acc + b.tradesCount, 0);
    assert.equal(totalPnl, 165);
    assert.equal(totalCount, 3);
  });

  it('ranks comparable backtest runs by rule similarity and surfaces expanded exit/risk/timeframe diffs', () => {
    const baseCfg = {
      entry_side: 'both',
      enabled_signals: ['noise_band', 'relative_volume', 'adx'],
      signal_logic: 'all',
      signal_timeframes: { noise_band: '15m', relative_volume: '15m', adx: '1h' },
      signal_params: { noise_band_multiplier: 1.1, rvol_min_multiplier: 1.3, adx_min_threshold: 22 },
      sl_type: 'pct',
      sl_distance_pct: 2.7,
      tp_mode: 'exp_rr_seq',
      live_rr_sequence: [0.55, 1, 1.8],
      exit_rr_sequence: [0.15, 0.55, 1.15],
      trailing_stop_enabled: false,
      time_stop_enabled: true,
      time_stop_candles: 16,
      time_stop_min_mfe_r: 0.35,
      exit_signals: [],
      risk_pct_per_trade: 1,
      risk_scaling_mode: 'fixed',
      max_open_trades: 4,
      max_total_risk_pct: 5,
      total_sl_guard_usdt: 200,
    };

    const makeRun = (id, label, cfgOverrides = {}, extra = {}) => ({
      id,
      strategyLabel: label,
      days: extra.days ?? 60,
      scanInterval: extra.scanInterval ?? '15m',
      useGlobalScanner: extra.useGlobalScanner ?? false,
      symbols: extra.symbols ?? ['BTCUSDT', 'ETHUSDT'],
      savedAt: extra.savedAt ?? 1000,
      config: { ...baseCfg, ...cfgOverrides },
      result: { totalPnl: 100, pnlPct: 1, profitFactor: 1.2, winRate: 50, maxDrawdownPct: 5, expectancy: 10, sharpeRatio: 0.5, totalTrades: 20, totalFees: 10, startingBalance: 10000, trades: [] },
    });

    const ref = makeRun('ref', 'Quant Noise-Band v1');
    const identical = makeRun('same', 'Quant Noise-Band v1 (repeat)', {}, { days: 90, savedAt: 2000 });
    const trailTweak = makeRun('trail', 'Quant Noise-Band v2 (RR Trail)', {
      trailing_stop_enabled: true,
      trailing_stop_type: 'rr',
      trailing_stop_rr: 1.8,
      trailing_activation_rr: 1.8,
      total_sl_guard_usdt: 400,
    }, { savedAt: 3000 });
    const tfTweak = makeRun('tf', 'Quant Noise-Band v3 (4h ADX + Exit)', {
      signal_timeframes: { noise_band: '15m', relative_volume: '15m', adx: '4h' },
      exit_signals: ['ema_cross'],
      max_open_trades: 2,
      time_stop_enabled: false,
    }, { savedAt: 4000 });
    const unrelated = makeRun('other', 'MACD Pullback 5m', {
      enabled_signals: ['macd_divergence', 'ema_cross'],
      signal_timeframes: { macd_divergence: '5m', ema_cross: '15m' },
      signal_params: { macd_div_min_score: 70 },
      sl_type: 'atr_swing',
      tp_mode: 'fixed',
      tp_ratio: 2.5,
      entry_side: 'long',
    }, { scanInterval: '5m', useGlobalScanner: true, savedAt: 5000 });

    const simSame = computeBacktestRuleSimilarity(ref, identical);
    assert.equal(simSame.score, 100);
    assert.equal(simSame.tier, 'exact');
    assert.equal(simSame.diffCount, 0);

    const simTrail = computeBacktestRuleSimilarity(ref, trailTweak);
    assert.ok(simTrail.score > 80 && simTrail.score < 100);
    assert.ok(simTrail.configDiffs.some((d) => d.key === 'trailing_stop'));
    assert.ok(simTrail.configDiffs.some((d) => d.key === 'total_sl_guard_usdt'));

    const simTf = computeBacktestRuleSimilarity(ref, tfTweak);
    assert.ok(simTf.configDiffs.some((d) => d.key === 'signal_timeframes.adx'));
    assert.ok(simTf.configDiffs.some((d) => d.key === 'exit_signals'));
    assert.ok(simTf.configDiffs.some((d) => d.key === 'max_open_trades'));

    const ranked = sortBacktestRunsByRuleSimilarity(ref, [unrelated, tfTweak, trailTweak, identical]);
    assert.deepEqual(ranked.map((r) => r.run.id), ['same', 'trail', 'tf', 'other']);

    const comp = computeBacktestComparison(trailTweak, ref);
    assert.ok(comp.ruleMatch && comp.ruleMatch.score === simTrail.score);
    const md = buildBacktestDiffReport(comp);
    assert.ok(md.includes('**Rule Match**:'));

    // Verify history sorting by rule_match respects similarityById
    const indexed = [unrelated, tfTweak, trailTweak, identical].map((r) => ({
      id: r.id,
      run: r,
      strategyLabel: r.strategyLabel,
      pnl: 0,
      savedAt: r.savedAt,
      timeframe: r.scanInterval,
      scannerMode: 'direct',
      durationBucket: 'long',
      outcome: 'flat',
      isFlagged: false,
      searchHaystack: r.strategyLabel.toLowerCase(),
    }));
    const similarityById = new Map(ranked.map((item) => [item.run.id, item.similarity]));
    const sortedHistory = filterAndSortSavedBacktests(indexed, { sortBy: 'rule_match', similarityById });
    assert.deepEqual(sortedHistory.map((r) => r.id), ['same', 'trail', 'tf', 'other']);
  });
});
