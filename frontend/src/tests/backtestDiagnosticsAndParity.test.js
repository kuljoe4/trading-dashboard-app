import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBacktestEquityCurveSeries,
  analyzeBacktestIntegrity,
} from '../utils/backtestDiagnostics.js';
import { buildBacktestAnalysisReport } from '../utils/backtestAnalysisExport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

describe('buildBacktestEquityCurveSeries', () => {
  it('plots mark-to-market equity rather than flat realized balance during long open holds', () => {
    const results = {
      startingBalance: 10000,
      totalPnl: 2831.37,
      equityCurve: [
        { timestamp: 1000, balance: 10000, equity: 10000 },
        { timestamp: 2000, balance: 8598.35, equity: 9200.0 },
        { timestamp: 3000, balance: 8598.35, equity: 11250.5 },
        { timestamp: 4000, balance: 12831.37, equity: 12831.37 },
      ],
      trades: [
        { exit_ts: 2000, pnl: -1401.65, rr: -14.0, exit_reason: 'TIME_STOP_MFE' },
        { exit_ts: 4000, pnl: 4233.02, rr: 47.9, exit_reason: 'BACKTEST_END_FORCE_CLOSE' },
      ],
    };

    const { equityCurveData, usesMarkToMarket, reconciledTerminalPoint } = buildBacktestEquityCurveSeries(results);
    assert.equal(usesMarkToMarket, true);
    assert.equal(reconciledTerminalPoint, false);
    assert.equal(equityCurveData.length, 4);
    assert.equal(equityCurveData[1].pnl, -800);
    assert.equal(equityCurveData[2].pnl, 1250.5);
    assert.equal(equityCurveData[3].pnl, 2831.37);
  });

  it('reconciles terminal point on legacy/cached runs where equityCurve ended before force-close', () => {
    const legacyResults = {
      startingBalance: 10000,
      totalPnl: 2831.37,
      equityCurve: [
        { timestamp: 1000, balance: 10000 },
        { timestamp: 2000, balance: 8598.35 },
        { timestamp: 3000, balance: 8598.35 },
      ],
      trades: [
        { exit_ts: 2000, pnl: -1401.65, rr: -14.0, exit_reason: 'STOP_LOSS' },
        { exit_ts: 3500, pnl: 4233.02, rr: 47.9, exit_reason: 'BACKTEST_END_FORCE_CLOSE' },
      ],
    };

    const { equityCurveData, reconciledTerminalPoint, btTotalR } = buildBacktestEquityCurveSeries(legacyResults);
    assert.equal(reconciledTerminalPoint, true);
    assert.equal(equityCurveData[equityCurveData.length - 1].pnl, 2831.37);
    assert.equal(equityCurveData[equityCurveData.length - 1].ts, 3500);
    assert.equal(Number(btTotalR.toFixed(1)), 33.9);
  });
});

describe('analyzeBacktestIntegrity', () => {
  it('flags force-close P&L flip, unbounded exp_rr_seq exit trap, and multi-week funding drag', () => {
    const DAY = 86_400_000;
    const trades = [
      ...Array.from({ length: 20 }, (_, i) => ({
        symbol: 'BTCUSDT',
        direction: 'LONG',
        entry_price: 80000,
        exit_price: 79500,
        qty: 0.125,
        pnl: -70.08,
        rr: -0.7,
        entry_ts: 1_700_000_000_000 + i * DAY,
        exit_ts: 1_700_000_000_000 + i * DAY + 4 * 3_600_000,
        holding_duration_ms: 4 * 3_600_000,
        exit_reason: 'TIME_STOP_MFE (16c < 0.3R)',
      })),
      {
        symbol: 'BTCUSDT',
        direction: 'SHORT',
        entry_price: 90000,
        exit_price: 75000,
        qty: 0.28,
        pnl: 4233.02,
        rr: 42.3,
        entry_ts: 1_700_000_000_000,
        exit_ts: 1_700_000_000_000 + 45 * DAY,
        holding_duration_ms: 45 * DAY,
        exit_reason: 'BACKTEST_END_FORCE_CLOSE',
      },
    ];

    const results = {
      startingBalance: 10000,
      totalPnl: 2831.42,
      totalTrades: trades.length,
      trades,
    };
    const config = {
      tp_mode: 'exp_rr_seq',
      trailing_stop_enabled: false,
      exit_signals: [],
    };

    const report = analyzeBacktestIntegrity(results, config);
    assert.equal(report.forceClosedTradesCount, 1);
    assert.equal(report.closedOnlyTradesCount, 20);
    assert.equal(report.closedOnlyPnl < 0, true);
    assert.equal(report.forceClosedPnl, 4233.02);
    assert.equal(report.hasHighSeverity, true);

    const ids = report.warnings.map((w) => w.id);
    assert.ok(ids.includes('force_close_pnl_flip'), 'expected force_close_pnl_flip warning');
    assert.ok(ids.includes('unbounded_exp_rr_exit'), 'expected unbounded_exp_rr_exit warning');
    assert.ok(ids.includes('long_hold_funding_drag'), 'expected long_hold_funding_drag warning');
    assert.ok(ids.includes('single_trade_concentration'), 'expected single_trade_concentration warning');
    assert.ok(report.estimatedFundingDragUsdt > 200, 'expected substantial 45d funding drag estimate');
  });

  it('produces zero warnings for a clean strategy with normal exits and trailing stop', () => {
    const trades = Array.from({ length: 24 }, (_, i) => ({
      symbol: i % 2 === 0 ? 'BTCUSDT' : 'ETHUSDT',
      direction: 'LONG',
      entry_price: 100,
      exit_price: i % 3 === 0 ? 98 : 104,
      qty: 10,
      pnl: i % 3 === 0 ? -20 : 40,
      rr: i % 3 === 0 ? -1.0 : 2.0,
      entry_ts: 1_700_000_000_000 + i * 7_200_000,
      exit_ts: 1_700_000_000_000 + i * 7_200_000 + 3_600_000,
      holding_duration_ms: 3_600_000,
      exit_reason: i % 3 === 0 ? 'STOP_LOSS' : 'TAKE_PROFIT',
    }));

    const report = analyzeBacktestIntegrity(
      { startingBalance: 10000, totalPnl: 480, totalTrades: 24, trades },
      { tp_mode: 'exp_rr_seq', trailing_stop_enabled: true, exit_signals: [] },
    );

    assert.equal(report.warnings.length, 0);
    assert.equal(report.hasHighSeverity, false);
    assert.equal(report.forceClosedTradesCount, 0);
  });

  it('includes Closed-Only vs Force-Closed P&L and integrity warnings in exported Markdown report', () => {
    const md = buildBacktestAnalysisReport({
      strategyTitle: 'Quant Noise-Band Breakout',
      config: { tp_mode: 'exp_rr_seq', trailing_stop_enabled: false, exit_signals: [] },
      simulation: { days: 60, scanInterval: '15m', startingBalance: 10000, symbols: ['BTCUSDT'] },
      results: {
        startingBalance: 10000,
        totalPnl: 1200,
        pnlPct: 12,
        winRate: 45,
        wins: 9,
        losses: 11,
        totalTrades: 20,
        profitFactor: 1.8,
        avgWin: 260,
        avgLoss: 100,
        expectancy: 60,
        maxDrawdown: 900,
        maxDrawdownPct: 9,
        sharpeRatio: 0.4,
        totalFees: 80,
        executionTimeMs: 420,
        trades: [
          ...Array.from({ length: 19 }, () => ({
            symbol: 'BTCUSDT',
            direction: 'LONG',
            pnl: -50,
            rr: -0.5,
            exit_reason: 'STOP_LOSS',
          })),
          {
            symbol: 'BTCUSDT',
            direction: 'SHORT',
            pnl: 2150,
            rr: 21.5,
            exit_reason: 'BACKTEST_END_FORCE_CLOSE',
          },
        ],
      },
    });

    assert.ok(md.includes('Realized Closed-Only P&L'), 'report should show closed-only vs force-closed P&L');
    assert.ok(md.includes('## Simulation Integrity Checks'), 'report should include integrity checks section');
    assert.ok(md.includes('[HIGH]'), 'report should mark high severity distortion');
  });
});

describe('Backend Backtest Engine Parity & Wiring Regression Guards', () => {
  const serviceSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'backend', 'node', 'src', 'engine', 'backtest.service.ts'),
    'utf8',
  );
  const paritySrc = fs.readFileSync(
    path.join(REPO_ROOT, 'backend', 'node', 'src', 'engine', 'backtest-parity.util.ts'),
    'utf8',
  );

  it('widens bounded slices for day_open noise_band, utc_day/rolling vwap_filter, and atr_percentile', () => {
    assert.ok(paritySrc.includes('export function computeMinHistoryWindowBars('));
    assert.ok(paritySrc.includes("baseType === 'noise_band'"));
    assert.ok(paritySrc.includes("baseType === 'vwap_filter'"));
    assert.ok(paritySrc.includes("baseType === 'atr_percentile'"));
    assert.ok(paritySrc.includes('baseMinWindowBars?: number'));
    assert.ok(serviceSrc.includes('computeMinHistoryWindowBars('));
  });

  it('tracks lastCloseBySymbol for missing-bar mark-to-market equity and reconciles post-force-close equityCurve', () => {
    assert.ok(serviceSrc.includes('lastCloseBySymbol.set(symbol, candles[i].close)'));
    assert.ok(serviceSrc.includes('Reconcile final realized balance & drawdown onto equityCurve after force-closing remaining positions'));
    assert.ok(serviceSrc.includes('const maskedByForceClose = sp.forceClosedTrades > 0 && sp.closedOnlyTrades > 0 && symClosedOnlyPnl <= 0;'));
    assert.ok(serviceSrc.includes('baseStepInterval?: string'));
    assert.ok(serviceSrc.includes('addIfValid(config.scan_interval);'));
    assert.ok(serviceSrc.includes('let slDistPct = config.sl_distance_pct ?? 0.8;'));
  });

  it('guards 180d-730d backtests with batch progress, rate-limit window waits, safe caching, candle capping, and stream keepalives', () => {
    const controllerSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'backend', 'node', 'src', 'trading', 'session.controller.ts'),
      'utf8',
    );
    const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'server.ts'), 'utf8');

    assert.ok(serviceSrc.includes('private readonly MAX_TRADES_WITH_CANDLES = 250;'));
    assert.ok(serviceSrc.includes('private async sleepAbortable('));
    assert.ok(serviceSrc.includes("errMsg.includes('Load shedding active')"));
    assert.ok(serviceSrc.includes('Math.min(Math.ceil(totalCount / 1000), 220)'));
    assert.ok(serviceSrc.includes('!lastErrorMessage && !lastHttpStatus'));
    assert.ok(controllerSrc.includes('type: "ping"'));
    assert.ok(serverSrc.includes("type: 'ping'"));
  });
});

describe('EquityCurve Cumulative Trades & Zero-CLS Regression Guards', () => {
  it('computes monotonic cumTrades on every equity curve point and reconciles terminal trade count', () => {
    const out = buildBacktestEquityCurveSeries({
      startingBalance: 10000,
      totalPnl: 1200,
      totalTrades: 4,
      equityCurve: [
        { timestamp: 1000, balance: 10000, equity: 10000 },
        { timestamp: 2000, balance: 9900, equity: 9950 },
        { timestamp: 3000, balance: 10200, equity: 10500 },
        { timestamp: 4000, balance: 10200, equity: 10800 },
      ],
      trades: [
        { exit_ts: 1500, pnl: -100, rr: -1.0, exit_reason: 'STOP_LOSS' },
        { exit_ts: 2500, pnl: 300, rr: 3.0, exit_reason: 'TAKE_PROFIT' },
        { exit_ts: 4500, pnl: 500, rr: 5.0, exit_reason: 'BACKTEST_END_FORCE_CLOSE' },
        { exit_ts: 4500, pnl: 500, rr: 5.0, exit_reason: 'BACKTEST_END_FORCE_CLOSE' },
      ],
    });

    assert.equal(out.btTotalTrades, 4);
    assert.equal(out.equityCurveData[0].cumTrades, 0);
    assert.equal(out.equityCurveData[1].cumTrades, 1);
    assert.equal(out.equityCurveData[2].cumTrades, 2);
    assert.equal(out.equityCurveData[3].cumTrades, 2);
    const last = out.equityCurveData[out.equityCurveData.length - 1];
    assert.equal(last.cumTrades, 4, 'terminal point should reconcile cumulative trades to total closed trades');
    assert.equal(last.pnl, 1200);
  });

  it('enforces zero-CLS geometry and cumulative trades overlay in EquityCurve and host views', () => {
    const analyticsSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'Analytics.jsx'),
      'utf8',
    );
    const backtestSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'BacktestPanel.jsx'),
      'utf8',
    );
    const historySrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'views', 'HistoryView.jsx'),
      'utf8',
    );
    const sessionSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'views', 'history', 'SessionGroup.jsx'),
      'utf8',
    );
    const skeletonsSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'frontend', 'src', 'components', 'ui', 'Skeletons.jsx'),
      'utf8',
    );

    // EquityCurve cumulative trades visuals & header readout
    assert.ok(analyticsSrc.includes('data-testid="equity-cum-trades-layer"'), 'EquityCurve must render cumulative trades SVG overlay');
    assert.ok(analyticsSrc.includes('data-testid="equity-cum-trades-path"'), 'EquityCurve must render cumulative trades path');
    assert.ok(analyticsSrc.includes('data-testid="equity-cum-trades-badge"'), 'EquityCurve must render in-chart cumulative trades badge');
    assert.ok(analyticsSrc.includes('data-testid="equity-header-cum-trades"'), 'EquityCurve must render cumulative trades in header');

    // EquityCurve zero-CLS guarantees
    assert.ok(analyticsSrc.includes('reservedTotalHeight'), 'Insufficient-data fallback must reserve exact header + plot height');
    assert.ok(analyticsSrc.includes('[contain:layout_style]'), 'EquityCurve root must isolate layout containment');
    assert.ok(!analyticsSrc.includes('clipPath={`url(#${gradientId}-clip-above)`} className="transition-all duration-700"'), 'EquityCurve SVG paths must not run layout-churning transition-all');
    assert.ok(analyticsSrc.includes('h-[28px] leading-[28px] flex items-baseline overflow-hidden'), 'Primary value row must have fixed height to prevent hover CLS');

    // Host views zero-CLS fallback matching & totalTrades wiring
    assert.ok(skeletonsSrc.includes('export const AdaptiveRiskSkeleton'), 'Skeletons must export geometry-matched AdaptiveRiskSkeleton');
    assert.ok(backtestSrc.includes('<AdaptiveRiskSkeleton />'), 'BacktestPanel must use AdaptiveRiskSkeleton for Suspense fallback');
    assert.ok(backtestSrc.includes('totalTrades={btTotalTrades}'), 'BacktestPanel must pass btTotalTrades to EquityCurve');
    assert.ok(!backtestSrc.includes('initial={{ opacity: 0, y: 6 }}'), 'BacktestPanel results mount must not apply vertical y-shift');
    assert.ok(historySrc.includes('height={240}') && historySrc.includes('totalTrades={totalTrades}'), 'HistoryView EquityCurve must match ChartSkeleton 340px height (100px header + 240px plot) and pass totalTrades');
    assert.ok(sessionSrc.includes('ChartPanelSkeleton height={260}') && sessionSrc.includes('totalTrades={filteredTrades.length}'), 'SessionGroup must match EquityCurve 260px total height and pass totalTrades');
  });
});

