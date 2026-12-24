import { extractTradeR } from '../lib/analytics.js';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const FUNDING_INTERVAL_MS = 8 * MS_PER_HOUR;
const DEFAULT_FUNDING_RATE_8H = 0.0001; // 0.01% per 8h standard Binance perpetual baseline

const fmtUsdCompact = (v) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtHoldDays = (ms) => {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '0h';
  if (n >= MS_PER_DAY) return `${(n / MS_PER_DAY).toFixed(1)}d`;
  return `${Math.max(1, Math.round(n / MS_PER_HOUR))}h`;
};

/**
 * Builds the mark-to-market equity curve series (`equity - startingBalance`, falling back
 * to `balance - startingBalance` when `equity` is absent) and reconciles the terminal
 * point against `results.totalPnl` so legacy/cached runs with BACKTEST_END_FORCE_CLOSE
 * trades never display a contradictory cumulative P&L on the chart.
 */
export function buildBacktestEquityCurveSeries(results) {
  const trades = Array.isArray(results?.trades) ? results.trades : [];
  const sortedTrades = trades.length > 0
    ? [...trades].sort((a, b) => Number(a.exit_ts || a.exitTime || 0) - Number(b.exit_ts || b.exitTime || 0))
    : [];

  const reportedTotalTrades = Number.isFinite(Number(results?.totalTrades)) && Number(results.totalTrades) > 0
    ? Number(results.totalTrades)
    : sortedTrades.length;

  let totalR = 0;
  let rCount = 0;
  const tradeRSteps = [];
  const tradeExitTimestamps = new Array(sortedTrades.length);
  for (let i = 0; i < sortedTrades.length; i++) {
    const t = sortedTrades[i];
    const ts = Number(t.exit_ts || t.exitTime || t.timestamp || 0);
    tradeExitTimestamps[i] = ts;
    const rVal = extractTradeR(t);
    if (rVal !== null) {
      totalR += rVal;
      rCount += 1;
      tradeRSteps.push({ ts, r: rVal, cumR: totalR });
    }
  }
  const avgR = rCount > 0 ? totalR / rCount : null;

  if (!Array.isArray(results?.equityCurve) || results.equityCurve.length === 0) {
    return {
      equityCurveData: [],
      btAvgR: avgR,
      btTotalR: rCount > 0 ? totalR : null,
      btRCount: rCount,
      btTotalTrades: reportedTotalTrades,
      usesMarkToMarket: false,
      reconciledTerminalPoint: false,
    };
  }

  const startBal = Number(results.startingBalance) || 0;
  let rIdx = 0;
  let tradeIdx = 0;
  let runningCumR = 0;
  let usesMarkToMarket = false;

  const curveLen = results.equityCurve.length;
  const hasTradeArray = sortedTrades.length > 0;

  const curve = results.equityCurve.map((p, idx) => {
    const ts = Number(p.timestamp || 0);
    let stepR = null;
    while (rIdx < tradeRSteps.length && (tradeRSteps[rIdx].ts <= ts || tradeRSteps[rIdx].ts === 0)) {
      runningCumR = tradeRSteps[rIdx].cumR;
      stepR = tradeRSteps[rIdx].r;
      rIdx += 1;
    }
    let cumTrades;
    if (typeof p.cumTrades === 'number' && Number.isFinite(p.cumTrades)) {
      cumTrades = p.cumTrades;
    } else if (hasTradeArray) {
      while (tradeIdx < tradeExitTimestamps.length && (tradeExitTimestamps[tradeIdx] <= ts || tradeExitTimestamps[tradeIdx] === 0)) {
        tradeIdx += 1;
      }
      cumTrades = tradeIdx;
    } else if (reportedTotalTrades > 0 && curveLen > 1) {
      cumTrades = Math.round((idx / (curveLen - 1)) * reportedTotalTrades);
    } else {
      cumTrades = reportedTotalTrades;
    }

    const hasEquity = Number.isFinite(Number(p.equity));
    if (hasEquity) usesMarkToMarket = true;
    const rawValue = hasEquity ? Number(p.equity) : Number(p.balance ?? startBal);
    const realizedBal = Number.isFinite(Number(p.balance)) ? Number(p.balance) : rawValue;
    const pnl = Number((rawValue - startBal).toFixed(2));
    const realizedPnl = Number((realizedBal - startBal).toFixed(2));
    return rCount > 0
      ? { ts: p.timestamp, pnl, realizedPnl, cumR: runningCumR, r: stepR, cumTrades }
      : { ts: p.timestamp, pnl, realizedPnl, cumTrades };
  });

  // Reconcile terminal point against results.totalPnl and total closed trades
  // (covers legacy saved runs where force-close happened after the last curve snapshot)
  let reconciledTerminalPoint = false;
  const reportedTotalPnl = Number(results.totalPnl);
  const finalCumTrades = Math.max(reportedTotalTrades, sortedTrades.length);
  if (curve.length > 0 && Number.isFinite(reportedTotalPnl)) {
    const lastPt = curve[curve.length - 1];
    const diff = Math.abs(reportedTotalPnl - Number(lastPt.pnl || 0));
    const hasRemainingR = rIdx < tradeRSteps.length;
    const hasRemainingTrades = hasTradeArray && (Number(lastPt.cumTrades || 0) < finalCumTrades);
    if (diff > 1.0 || hasRemainingR || hasRemainingTrades) {
      while (rIdx < tradeRSteps.length) {
        runningCumR = tradeRSteps[rIdx].cumR;
        rIdx += 1;
      }
      const lastTradeTs = sortedTrades.length > 0
        ? Number(sortedTrades[sortedTrades.length - 1].exit_ts || sortedTrades[sortedTrades.length - 1].exitTime || 0)
        : 0;
      const terminalTs = Math.max(Number(lastPt.ts || 0), lastTradeTs);
      const terminalPoint = rCount > 0
        ? {
            ts: terminalTs,
            pnl: Number(reportedTotalPnl.toFixed(2)),
            realizedPnl: Number(reportedTotalPnl.toFixed(2)),
            cumR: runningCumR,
            r: null,
            cumTrades: finalCumTrades,
          }
        : {
            ts: terminalTs,
            pnl: Number(reportedTotalPnl.toFixed(2)),
            realizedPnl: Number(reportedTotalPnl.toFixed(2)),
            cumTrades: finalCumTrades,
          };
      if (terminalTs === Number(lastPt.ts || 0)) {
        curve[curve.length - 1] = terminalPoint;
      } else {
        curve.push(terminalPoint);
      }
      reconciledTerminalPoint = true;
    }
  }

  return {
    equityCurveData: curve,
    btAvgR: avgR,
    btTotalR: rCount > 0 ? totalR : null,
    btRCount: rCount,
    btTotalTrades: finalCumTrades,
    usesMarkToMarket,
    reconciledTerminalPoint,
  };
}

/**
 * Audits a backtest result + strategy config for simulation distortions and structural exit traps
 * across all strategies (force-close P&L masking, unbounded exp_rr_seq holds, unmodeled 8h
 * funding drag, single-trade profit concentration, and low sample size).
 */
export function analyzeBacktestIntegrity(results, config = {}) {
  const trades = Array.isArray(results?.trades) ? results.trades : [];
  const cfg = (config && typeof config === 'object' ? config : results?.config) || {};
  const startingBalance = Number(results?.startingBalance) || 10000;
  const totalPnl = Number(results?.totalPnl) || 0;

  let forceClosedTradesCount = 0;
  let forceClosedPnl = 0;
  let closedOnlyTradesCount = 0;
  let closedOnlyPnl = 0;
  let grossProfit = 0;
  let maxSingleWin = 0;
  let maxSingleWinSymbol = '';
  let totalHoldMs = 0;
  let holdCount = 0;
  let maxHoldMs = 0;
  let estimatedFundingDragUsdt = 0;

  for (const t of trades) {
    const pnl = Number(t.pnl) || 0;
    const isForceClose = String(t.exit_reason || '').toUpperCase() === 'BACKTEST_END_FORCE_CLOSE';
    if (isForceClose) {
      forceClosedTradesCount += 1;
      forceClosedPnl += pnl;
    } else {
      closedOnlyTradesCount += 1;
      closedOnlyPnl += pnl;
    }

    if (pnl > 0) {
      grossProfit += pnl;
      if (pnl > maxSingleWin) {
        maxSingleWin = pnl;
        maxSingleWinSymbol = t.symbol || '';
      }
    }

    const holdMs = Number(t.holding_duration_ms)
      || (t.exit_ts && t.entry_ts ? Math.max(0, Number(t.exit_ts) - Number(t.entry_ts)) : 0);
    if (holdMs > 0) {
      totalHoldMs += holdMs;
      holdCount += 1;
      if (holdMs > maxHoldMs) maxHoldMs = holdMs;

      const fundingPeriods = Math.floor(holdMs / FUNDING_INTERVAL_MS);
      if (fundingPeriods > 0) {
        const notional = Math.abs(Number(t.entry_price || 0) * Number(t.qty || 0));
        if (notional > 0) {
          estimatedFundingDragUsdt += notional * DEFAULT_FUNDING_RATE_8H * fundingPeriods;
        }
      }
    }
  }

  // Fallback to backend-provided totals when trades array is omitted or truncated
  if (trades.length === 0 && Number.isFinite(Number(results?.forceClosedTradesCount))) {
    forceClosedTradesCount = Number(results.forceClosedTradesCount) || 0;
    forceClosedPnl = Number(results.forceClosedPnl) || 0;
    closedOnlyPnl = Number.isFinite(Number(results.closedOnlyPnl))
      ? Number(results.closedOnlyPnl)
      : totalPnl - forceClosedPnl;
    closedOnlyTradesCount = Math.max(0, (Number(results?.totalTrades) || 0) - forceClosedTradesCount);
  }

  forceClosedPnl = Number(forceClosedPnl.toFixed(2));
  closedOnlyPnl = Number(closedOnlyPnl.toFixed(2));
  estimatedFundingDragUsdt = Number(estimatedFundingDragUsdt.toFixed(2));

  const avgHoldMs = holdCount > 0 ? totalHoldMs / holdCount : 0;
  const forceClosePnlSharePct = totalPnl > 0 && forceClosedPnl > 0
    ? Number(((forceClosedPnl / totalPnl) * 100).toFixed(1))
    : 0;
  const topTradeGrossProfitSharePct = grossProfit > 0
    ? Number(((maxSingleWin / grossProfit) * 100).toFixed(1))
    : 0;

  const warnings = [];

  // 1. Force-close P&L distortion (exact failure mode where open positions liquidate at backtest end)
  const flippedFromLoss = forceClosedTradesCount > 0 && closedOnlyTradesCount > 0 && closedOnlyPnl <= 0 && totalPnl > 0;
  const dominatedByForceClose = forceClosedTradesCount > 0 && totalPnl > 0 && forceClosedPnl > 0 && forceClosePnlSharePct >= 50;

  if (flippedFromLoss || dominatedByForceClose) {
    warnings.push({
      id: 'force_close_pnl_flip',
      severity: 'high',
      title: flippedFromLoss
        ? 'Net P&L flipped positive by end-of-test force-closes'
        : `${forceClosePnlSharePct}% of Net P&L came from end-of-test force-closes`,
      detail: `${forceClosedTradesCount} open trade${forceClosedTradesCount === 1 ? '' : 's'} liquidated at backtest end (${fmtUsdCompact(forceClosedPnl)}), while ${closedOnlyTradesCount} normally closed trade${closedOnlyTradesCount === 1 ? '' : 's'} netted ${fmtUsdCompact(closedOnlyPnl)}.`,
      fixHint: 'Enable a trailing stop, fixed TP, or exit signal so winners realize gains cleanly instead of staying open until cutoff.',
    });
  } else if (forceClosedTradesCount > 0 && Math.abs(forceClosedPnl) >= Math.max(25, Math.abs(totalPnl) * 0.15)) {
    warnings.push({
      id: 'force_close_present',
      severity: 'info',
      title: `${forceClosedTradesCount} position${forceClosedTradesCount === 1 ? '' : 's'} still open at backtest end`,
      detail: `End-of-run force-close contributed ${fmtUsdCompact(forceClosedPnl)} (realized closed-only P&L: ${fmtUsdCompact(closedOnlyPnl)}).`,
      fixHint: 'Extend the test window or add an explicit exit rule to confirm edge without cutoff effects.',
    });
  }

  // 2. Unbounded exp_rr_seq exit trap (no trailing stop and no exit signals)
  const isExpRr = cfg.tp_mode === 'exp_rr_seq' || cfg.tp_mode === 'exp_rr_seq_switch';
  const hasTrailing = cfg.trailing_stop_enabled === true || cfg.sl_type === 'trailing';
  const hasExitSignals = (Array.isArray(cfg.exit_signals) && cfg.exit_signals.length > 0) || cfg.trigger_candle_exit_enabled === true;
  if (isExpRr && !hasTrailing && !hasExitSignals) {
    const severe = forceClosedTradesCount > 0 || maxHoldMs >= 7 * MS_PER_DAY;
    warnings.push({
      id: 'unbounded_exp_rr_exit',
      severity: severe ? 'high' : 'medium',
      title: 'No upper profit exit configured on RR Sequence',
      detail: 'Take-profit mode uses RR ratcheting with no Trailing Stop and no Exit Signals. Winners can lock position slots for weeks until a deep retrace or backtest end.',
      fixHint: 'Turn on Trailing Stop (e.g. activate at 2R, trail 1R) or add an exit signal like EMA Dual Cross / Noise Band mean-reversion.',
    });
  }

  // 3. Long-hold perpetual futures funding drag advisory
  const fundingMaterial = estimatedFundingDragUsdt >= Math.max(25, startingBalance * 0.005) || maxHoldMs >= 5 * MS_PER_DAY;
  if (fundingMaterial && estimatedFundingDragUsdt >= 10) {
    warnings.push({
      id: 'long_hold_funding_drag',
      severity: 'medium',
      title: `Long holds (max ${fmtHoldDays(maxHoldMs)}) carry unmodeled funding cost`,
      detail: `Perpetual futures charge 8h funding not deducted from historical klines. Baseline 0.01%/8h estimate: ~${fmtUsdCompact(-estimatedFundingDragUsdt)} across held trades.`,
      fixHint: 'Factor funding drag into multi-day trend strategies or tighten trailing exits on prolonged runners.',
    });
  }

  // 4. Single-trade profit concentration
  if (trades.length >= 5 && topTradeGrossProfitSharePct >= 50) {
    warnings.push({
      id: 'single_trade_concentration',
      severity: 'medium',
      title: `Outlier reliance: 1 trade produced ${topTradeGrossProfitSharePct}% of gross profit`,
      detail: `${maxSingleWinSymbol || 'Top trade'} alone generated ${fmtUsdCompact(maxSingleWin)} of ${fmtUsdCompact(grossProfit)} total gross wins.`,
      fixHint: 'Verify the strategy remains profitable across longer periods and additional pairs without relying on one outlier.',
    });
  }

  // 5. Low closed-trade sample size
  if (closedOnlyTradesCount > 0 && closedOnlyTradesCount < 15) {
    warnings.push({
      id: 'low_sample_size',
      severity: 'info',
      title: `Small sample size (${closedOnlyTradesCount} normally closed trade${closedOnlyTradesCount === 1 ? '' : 's'})`,
      detail: 'Fewer than 15 closed trades has high statistical variance and may overfit the selected date window.',
      fixHint: 'Increase test duration (60–180d) or test across more pairs before deploying live.',
    });
  }

  const hasHighSeverity = warnings.some((w) => w.severity === 'high');
  const hasMediumSeverity = warnings.some((w) => w.severity === 'medium');

  return {
    closedOnlyTradesCount,
    closedOnlyPnl,
    forceClosedTradesCount,
    forceClosedPnl,
    forceClosePnlSharePct,
    avgHoldMs,
    maxHoldMs,
    estimatedFundingDragUsdt,
    topTradeGrossProfitSharePct,
    warnings,
    hasHighSeverity,
    hasMediumSeverity,
  };
}
