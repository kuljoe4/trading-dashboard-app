import { CONFIG_LIMITS } from '../constants/configLimits.js';
import { resolveStrategyConfig } from './strategyConfig.js';
import { isClosedValidTrade, getTradeExitMs } from './periodicPerformance.js';
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from './strategySummary.js';
import { ALLOWED_SL_ADJUSTMENT_FIELDS, applySlAdjustmentToConfig } from './slSensitivity.js';
import {
  applySlotAndTuneAdjustmentsToConfig,
  sanitizeSlotAndTunePatch,
} from './strategyTuning.js';

export const PAST_WEEK_WINDOW_DAYS = 7;

const clamp = (val, min, max) => Math.min(max, Math.max(min, val));

export function roundRiskPct(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n * 100) / 100;
}

export function formatRiskPct(value) {
  const rounded = roundRiskPct(value, 0);
  if (Number.isInteger(rounded)) return `${rounded}%`;
  return `${Number(rounded.toFixed(2))}%`;
}

/**
 * Computes scaled (2× promotion or 0.5× demotion) `risk_pct_per_trade` and/or `max_total_risk_pct`
 * (strategy capacity) independently while strictly upholding backend & CONFIG_LIMITS invariants:
 *  - risk_pct_per_trade in [0.01, 100.0]
 *  - max_total_risk_pct in [0.1, 100.0]
 *  - risk_pct_per_trade <= max_total_risk_pct
 *
 * Options:
 *  - scaleRiskPerTrade (default true): scale `risk_pct_per_trade` by `multiplier`
 *  - scaleCapacity (default true): scale `max_total_risk_pct` (strategy capacity) by `multiplier`
 */
export function computeScaledRiskPlan(strategyCfg = {}, multiplier = 2, options = {}) {
  const factor = Number(multiplier) > 0 ? Number(multiplier) : 2;
  const isDemotion = factor < 1;
  const scaleRiskPerTrade = options?.scaleRiskPerTrade !== false;
  const scaleCapacity = options?.scaleCapacity !== false;

  const rawRisk = Number(strategyCfg?.risk_pct_per_trade);
  const rawMax = Number(strategyCfg?.max_total_risk_pct);

  const baselineRisk = Number.isFinite(rawRisk) && rawRisk > 0
    ? rawRisk
    : CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT;
  const baselineMax = Number.isFinite(rawMax) && rawMax > 0
    ? rawMax
    : CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT;

  const currentMaxTotalRisk = clamp(
    roundRiskPct(Math.max(baselineMax, baselineRisk), CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT),
    CONFIG_LIMITS.MAX_TOTAL_RISK_MIN,
    CONFIG_LIMITS.MAX_TOTAL_RISK_MAX
  );
  const currentRiskPerTrade = clamp(
    roundRiskPct(Math.min(baselineRisk, currentMaxTotalRisk), CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT),
    CONFIG_LIMITS.RISK_PER_TRADE_MIN,
    currentMaxTotalRisk
  );

  const uncappedNextMax = scaleCapacity
    ? roundRiskPct(currentMaxTotalRisk * factor, currentMaxTotalRisk)
    : currentMaxTotalRisk;
  const minAllowedMax = (!scaleRiskPerTrade && scaleCapacity)
    ? Math.max(CONFIG_LIMITS.MAX_TOTAL_RISK_MIN, currentRiskPerTrade)
    : CONFIG_LIMITS.MAX_TOTAL_RISK_MIN;
  const nextMaxTotalRisk = clamp(
    uncappedNextMax,
    minAllowedMax,
    CONFIG_LIMITS.MAX_TOTAL_RISK_MAX
  );

  const uncappedNextRisk = scaleRiskPerTrade
    ? roundRiskPct(currentRiskPerTrade * factor, currentRiskPerTrade)
    : currentRiskPerTrade;
  const nextRiskPerTrade = scaleRiskPerTrade
    ? clamp(
        Math.min(uncappedNextRisk, nextMaxTotalRisk),
        CONFIG_LIMITS.RISK_PER_TRADE_MIN,
        nextMaxTotalRisk
      )
    : currentRiskPerTrade;

  const capacityClampedByRiskFloor =
    !scaleRiskPerTrade && scaleCapacity && isDemotion && uncappedNextMax < currentRiskPerTrade;
  const riskClampedByCapacity =
    scaleRiskPerTrade && !scaleCapacity && !isDemotion && uncappedNextRisk > currentMaxTotalRisk;

  const maxRiskClampedByCap =
    scaleCapacity && !isDemotion && uncappedNextMax > CONFIG_LIMITS.MAX_TOTAL_RISK_MAX;
  const riskClampedByCap =
    scaleRiskPerTrade && !isDemotion && uncappedNextRisk > nextMaxTotalRisk;
  const maxRiskClampedByMin =
    scaleCapacity && isDemotion && uncappedNextMax < minAllowedMax;
  const riskClampedByMin =
    scaleRiskPerTrade && isDemotion && (uncappedNextRisk < CONFIG_LIMITS.RISK_PER_TRADE_MIN || uncappedNextRisk > nextMaxTotalRisk);

  const riskChanged = nextRiskPerTrade !== currentRiskPerTrade;
  const capacityChanged = nextMaxTotalRisk !== currentMaxTotalRisk;
  const hasRiskChanges = riskChanged || capacityChanged;

  const canPromote = !isDemotion && (
    nextRiskPerTrade > currentRiskPerTrade || nextMaxTotalRisk > currentMaxTotalRisk
  );
  const canDemote = isDemotion && (
    nextRiskPerTrade < currentRiskPerTrade || nextMaxTotalRisk < currentMaxTotalRisk
  );

  const riskHardeningEnabled = strategyCfg?.risk_hardening_enabled === true;
  const rawSingleCap = Number(strategyCfg?.max_single_trade_risk_pct);
  const maxSingleTradeRiskPct = Number.isFinite(rawSingleCap) && rawSingleCap > 0
    ? rawSingleCap
    : 20.0;
  const hardCapWarning =
    scaleRiskPerTrade && !isDemotion && riskHardeningEnabled && nextRiskPerTrade > maxSingleTradeRiskPct;

  const currentConcurrentSlots = currentRiskPerTrade > 0
    ? Math.floor((currentMaxTotalRisk + 1e-6) / currentRiskPerTrade)
    : 0;
  const nextConcurrentSlots = nextRiskPerTrade > 0
    ? Math.floor((nextMaxTotalRisk + 1e-6) / nextRiskPerTrade)
    : 0;

  return {
    action: isDemotion ? 'demote' : 'promote',
    multiplier: hasRiskChanges ? factor : 1,
    requestedMultiplier: factor,
    scaleRiskPerTrade,
    scaleCapacity,
    riskChanged,
    capacityChanged,
    hasRiskChanges,
    currentRiskPerTrade,
    currentMaxTotalRisk,
    nextRiskPerTrade,
    nextMaxTotalRisk,
    riskClampedByCap,
    riskClampedByCapacity,
    maxRiskClampedByCap,
    riskClampedByMin,
    maxRiskClampedByMin,
    capacityClampedByRiskFloor,
    canPromote,
    canDemote,
    isAtMaxCap: !isDemotion && !canPromote,
    isAtMinCap: isDemotion && !canDemote,
    riskHardeningEnabled,
    maxSingleTradeRiskPct,
    hardCapWarning,
    currentConcurrentSlots,
    nextConcurrentSlots,
  };
}

export function computeDoubledRiskPlan(strategyCfg = {}, options = {}) {
  return computeScaledRiskPlan(strategyCfg, 2, options);
}

export function computeHalvedRiskPlan(strategyCfg = {}, options = {}) {
  return computeScaledRiskPlan(strategyCfg, 0.5, options);
}

/**
 * Summarizes the exact independent changes selected for a promotion or demotion
 * (Risk/Trade, Strategy Capacity, Stop Loss, and/or Pause) for consistent UI buttons,
 * alerts, and timeline notes.
 */
export function summarizePromotionChanges({
  action = 'promote',
  riskPlan = null,
  slAdjustment = null,
  slotPlan = null,
  tunePlan = null,
  pauseStrategy = false,
} = {}) {
  const isDemote = action === 'demote';
  const multLabel = isDemote ? '0.5×' : '2×';
  const riskChanged = Boolean(
    riskPlan &&
    riskPlan.scaleRiskPerTrade !== false &&
    riskPlan.nextRiskPerTrade !== riskPlan.currentRiskPerTrade
  );
  const capacityChanged = Boolean(
    riskPlan &&
    riskPlan.scaleCapacity !== false &&
    riskPlan.nextMaxTotalRisk !== riskPlan.currentMaxTotalRisk
  );
  const slChanged = Boolean(slAdjustment?.hasChange && slAdjustment?.updates && Object.keys(slAdjustment.updates).length > 0);
  const slotChanged = Boolean(slotPlan?.maxTradesChanged);
  const autoAdjustChanged = Boolean(slotPlan?.autoAdjustChanged);
  const tunesChanged = Boolean(tunePlan?.hasChange && tunePlan?.updates && Object.keys(tunePlan.updates).length > 0);
  const pauseChanged = Boolean(isDemote && pauseStrategy);

  const parts = [];
  if (riskChanged && capacityChanged) {
    parts.push(`${multLabel} Risk`);
  } else if (riskChanged) {
    parts.push(`${multLabel} Risk/Trade`);
  } else if (capacityChanged) {
    parts.push(`${multLabel} Capacity`);
  }
  if (slotChanged) {
    parts.push(`Max Open ${slotPlan.currentMaxOpenTrades}→${slotPlan.nextMaxOpenTrades}`);
  }
  if (autoAdjustChanged) {
    parts.push(slotPlan.nextAutoAdjust?.enabled ? 'Auto-Adjust On' : 'Auto-Adjust Off');
  }
  if (slChanged) {
    parts.push(
      slAdjustment.kind === 'lookback' && slAdjustment.shortBadge
        ? slAdjustment.shortBadge
        : `${slAdjustment.scale}× SL`
    );
  }
  if (tunesChanged) {
    const count = tunePlan.count || Object.keys(tunePlan.updates).length;
    parts.push(count === 1 && tunePlan.summary ? tunePlan.summary : `${count} Tunes`);
  }
  if (pauseChanged) {
    parts.push('Pause');
  }

  return {
    riskChanged,
    capacityChanged,
    slChanged,
    slotChanged,
    autoAdjustChanged,
    tunesChanged,
    pauseChanged,
    hasAnyChange: riskChanged || capacityChanged || slChanged || slotChanged || autoAdjustChanged || tunesChanged || pauseChanged,
    parts,
    summaryLabel: parts.join(' + '),
  };
}

function extractTradeFeeUsd(trade) {
  if (!trade || typeof trade !== 'object') return 0;
  for (const key of ['fees', 'fee', 'commission', 'total_fee', 'total_fees']) {
    const val = Number(trade[key]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  const entryFee = Number(trade.entry_fee || 0);
  const exitFee = Number(trade.exit_fee || 0);
  const combined = (Number.isFinite(entryFee) ? Math.max(0, entryFee) : 0) +
    (Number.isFinite(exitFee) ? Math.max(0, exitFee) : 0);
  return combined > 0 ? combined : 0;
}

/**
 * Evaluates whether a strategy's metrics and proposed risk scaling plan are sustainable
 * for promotion (2× Risk/Trade and/or Strategy Capacity), detecting:
 *  - Insufficient sample size
 *  - Single-trade outlier dependency ("one lucky hit")
 *  - Thin profit factor / fragile expectancy
 *  - Deep drawdown / poor recovery factor / losing streaks
 *  - Recent regime decay / negative post-change trajectory
 *  - Heavy fee drag eroding gross edge
 *  - Asymmetric tail risk (large avg loss vs small avg win with thin WR cushion)
 *  - Projected drawdown at next Risk/Trade, Kelly over-sizing, concurrent capacity >25%, & Risk Hardening cap
 */
export function evaluatePromotionSustainability({
  trades = [],
  tradeExitMs = null,
  riskPlan = null,
  action = 'promote',
  netPnl = 0,
  grossProfit = 0,
  grossLoss = 0,
  wins = 0,
  losses = 0,
  profitFactor = 0,
  winRate = 0,
  hasPostChangeWindow = false,
  postChangeTradesCount = 0,
  postChangeNetPnl = 0,
} = {}) {
  const safeTrades = Array.isArray(trades) ? trades : [];
  const rawLen = safeTrades.length;

  // Zero-allocation chronological order detection (fast path for asc or desc trade history)
  let validCount = 0;
  let isAsc = true;
  let isDesc = true;
  let prevTs = null;
  const hasPrecomputedTs = Array.isArray(tradeExitMs) && tradeExitMs.length === rawLen;

  for (let i = 0; i < rawLen; i++) {
    const t = safeTrades[i];
    if (!t || typeof t !== 'object') continue;
    validCount += 1;
    const ts = hasPrecomputedTs ? tradeExitMs[i] : (getTradeExitMs(t) || 0);
    if (prevTs !== null) {
      if (ts < prevTs) isAsc = false;
      if (ts > prevTs) isDesc = false;
    }
    prevTs = ts;
  }

  let orderedIndices = null;
  if (validCount > 1 && !isAsc && !isDesc) {
    const pairs = new Array(validCount);
    let k = 0;
    for (let i = 0; i < rawLen; i++) {
      const t = safeTrades[i];
      if (!t || typeof t !== 'object') continue;
      pairs[k++] = { idx: i, ts: hasPrecomputedTs ? tradeExitMs[i] : (getTradeExitMs(t) || 0) };
    }
    pairs.sort((a, b) => a.ts - b.ts);
    orderedIndices = new Array(validCount);
    for (let i = 0; i < validCount; i++) orderedIndices[i] = pairs[i].idx;
  }

  const tradesCount = validCount > 0 ? validCount : Math.max(0, Number(wins || 0) + Number(losses || 0));
  const resolvedNetPnl = Number.isFinite(Number(netPnl)) ? Number(netPnl) : 0;
  const resolvedGrossProfit = Number.isFinite(Number(grossProfit)) ? Math.max(0, Number(grossProfit)) : 0;
  const resolvedGrossLoss = Number.isFinite(Number(grossLoss)) ? Math.max(0, Number(grossLoss)) : 0;
  const resolvedWins = Math.max(0, Number(wins || 0));
  const resolvedLosses = Math.max(0, Number(losses || 0));
  const resolvedPF = Number.isFinite(Number(profitFactor))
    ? Number(profitFactor)
    : (resolvedGrossLoss > 0 ? resolvedGrossProfit / resolvedGrossLoss : (resolvedGrossProfit > 0 ? 99.99 : 0));
  const resolvedWR = Number.isFinite(Number(winRate))
    ? Number(winRate)
    : (tradesCount > 0 ? (resolvedWins / tradesCount) * 100 : 0);

  const avgWin = resolvedWins > 0 ? resolvedGrossProfit / resolvedWins : 0;
  const avgLoss = resolvedLosses > 0 ? resolvedGrossLoss / resolvedLosses : 0;
  const payoffRatio = avgWin > 0 && avgLoss > 0 ? avgWin / avgLoss : null;
  const breakevenWinRate = payoffRatio !== null && payoffRatio > 0 ? 100 / (1 + payoffRatio) : null;
  const winRateCushion = breakevenWinRate !== null ? resolvedWR - breakevenWinRate : null;

  const decidedTrades = resolvedWins + resolvedLosses;
  const winProb = decidedTrades > 0 ? resolvedWins / decidedTrades : 0;
  const fullKellyPct = payoffRatio !== null && payoffRatio > 0 && decidedTrades > 0
    ? (winProb - (1 - winProb) / payoffRatio) * 100
    : null;
  const halfKellyPct = fullKellyPct !== null ? fullKellyPct / 2 : null;

  const recentCount = validCount >= 6 ? Math.max(3, Math.ceil(validCount * 0.4)) : 0;
  const recentStartStep = recentCount > 0 ? validCount - recentCount : validCount;

  // Single-pass fused accumulator (equity DD, R-DD, loss streak, fees, recent tail, and Welford Sharpe ratio aligned with analytics.js)
  let rollingBalance = Math.max(1, 10000 - resolvedNetPnl);
  let sharpeN = 0;
  let sharpeMean = 0;
  let sharpeM2 = 0;

  let bestWin = 0;
  let totalFees = 0;
  let cumPnl = 0;
  let peakPnl = 0;
  let maxDrawdownUsd = 0;
  let cumR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;
  let hasRData = false;
  let lossStreak = 0;
  let maxConsecutiveLosses = 0;
  let recentNetPnl = 0;

  const processTrade = (t, step) => {
    const pnl = Number(t.pnl || 0);
    if (!Number.isFinite(pnl)) return;

    if (pnl > bestWin) bestWin = pnl;
    totalFees += extractTradeFeeUsd(t);
    if (step >= recentStartStep) recentNetPnl += pnl;

    // Percentage return for Sharpe (matches analytics.js rolling balance model)
    const retPct = rollingBalance > 0 ? (pnl / rollingBalance) * 100 : 0;
    rollingBalance = Math.max(1, rollingBalance + pnl);
    sharpeN += 1;
    const delta = retPct - sharpeMean;
    sharpeMean += delta / sharpeN;
    sharpeM2 += delta * (retPct - sharpeMean);

    cumPnl += pnl;
    if (cumPnl > peakPnl) peakPnl = cumPnl;
    const ddUsd = peakPnl - cumPnl;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;

    if (pnl < 0) {
      lossStreak += 1;
      if (lossStreak > maxConsecutiveLosses) maxConsecutiveLosses = lossStreak;
    } else if (pnl > 0) {
      lossStreak = 0;
    }

    let tradeR = Number(t.exit_rr ?? t.rr);
    if (!Number.isFinite(tradeR)) {
      const riskUsd = Number(t.initial_risk_usdt ?? t.risk_usdt);
      if (Number.isFinite(riskUsd) && riskUsd > 0) {
        tradeR = pnl / riskUsd;
      } else if (avgLoss > 0) {
        tradeR = pnl / avgLoss;
      }
    }
    if (Number.isFinite(tradeR)) {
      hasRData = true;
      cumR += tradeR;
      if (cumR > peakR) peakR = cumR;
      const ddR = peakR - cumR;
      if (ddR > maxDrawdownR) maxDrawdownR = ddR;
    }
  };

  if (orderedIndices) {
    for (let step = 0; step < orderedIndices.length; step++) {
      processTrade(safeTrades[orderedIndices[step]], step);
    }
  } else if (isDesc && !isAsc) {
    let step = 0;
    for (let i = rawLen - 1; i >= 0; i--) {
      const t = safeTrades[i];
      if (!t || typeof t !== 'object') continue;
      processTrade(t, step++);
    }
  } else {
    let step = 0;
    for (let i = 0; i < rawLen; i++) {
      const t = safeTrades[i];
      if (!t || typeof t !== 'object') continue;
      processTrade(t, step++);
    }
  }

  // Population stdDev (M2 / n) matches calculatePerformanceMetrics in lib/analytics.js
  let sharpeRatio = null;
  if (sharpeN > 1) {
    const variance = Math.max(0, sharpeM2 / sharpeN);
    const stdDev = Math.sqrt(variance);
    if (stdDev > 1e-9) {
      sharpeRatio = roundRiskPct(sharpeMean / stdDev, 0);
    } else {
      sharpeRatio = sharpeMean > 0 ? 5.0 : 0;
    }
  }

  const exBestNetPnl = bestWin > 0 ? resolvedNetPnl - bestWin : resolvedNetPnl;
  const bestWinSharePct = resolvedNetPnl > 0 && bestWin > 0 ? (bestWin / resolvedNetPnl) * 100 : 0;
  const recoveryFactor = maxDrawdownUsd > 0
    ? resolvedNetPnl / maxDrawdownUsd
    : (resolvedNetPnl > 0 ? Infinity : 0);
  const feeDragPct = totalFees > 0 && (resolvedNetPnl + totalFees) > 0
    ? (totalFees / (resolvedNetPnl + totalFees)) * 100
    : 0;

  const effectiveDdR = Math.max(hasRData ? maxDrawdownR : 0, maxConsecutiveLosses);
  const nextRisk = Number(riskPlan?.nextRiskPerTrade ?? 0);
  const currentRisk = Number(riskPlan?.currentRiskPerTrade ?? 0);
  const nextCap = Number(riskPlan?.nextMaxTotalRisk ?? 0);
  const currentCap = Number(riskPlan?.currentMaxTotalRisk ?? 0);

  const isIncreasingRisk = Boolean(
    action !== 'demote' &&
    riskPlan &&
    riskPlan.scaleRiskPerTrade !== false &&
    nextRisk > currentRisk
  );
  const isIncreasingCapacity = Boolean(
    action !== 'demote' &&
    riskPlan &&
    riskPlan.scaleCapacity !== false &&
    nextCap > currentCap
  );

  const projectedDrawdownPct = nextRisk > 0 && effectiveDdR > 0
    ? roundRiskPct(effectiveDdR * nextRisk, 0)
    : null;

  const safeRiskCandidates = [];
  if (effectiveDdR >= 1.5) safeRiskCandidates.push(15 / effectiveDdR);
  if (tradesCount >= 8 && halfKellyPct !== null && halfKellyPct > 0) safeRiskCandidates.push(halfKellyPct);
  if (riskPlan?.riskHardeningEnabled && Number(riskPlan?.maxSingleTradeRiskPct) > 0) {
    safeRiskCandidates.push(Number(riskPlan.maxSingleTradeRiskPct));
  }
  const maxSafeRiskPerTrade = safeRiskCandidates.length > 0
    ? roundRiskPct(Math.max(0.05, Math.min(...safeRiskCandidates)), null)
    : null;

  const metrics = {
    tradesCount,
    sharpeRatio,
    bestWin: roundRiskPct(bestWin, 0),
    exBestNetPnl: roundRiskPct(exBestNetPnl, 0),
    bestWinSharePct: Math.round(bestWinSharePct),
    maxDrawdownUsd: roundRiskPct(maxDrawdownUsd, 0),
    maxDrawdownR: roundRiskPct(effectiveDdR, 0),
    maxConsecutiveLosses,
    recoveryFactor: Number.isFinite(recoveryFactor) ? roundRiskPct(recoveryFactor, 0) : null,
    recentCount,
    recentNetPnl: roundRiskPct(recentNetPnl, 0),
    totalFees: roundRiskPct(totalFees, 0),
    feeDragPct: Math.round(feeDragPct),
    payoffRatio: payoffRatio !== null ? roundRiskPct(payoffRatio, 0) : null,
    breakevenWinRate: breakevenWinRate !== null ? roundRiskPct(breakevenWinRate, 0) : null,
    winRateCushion: winRateCushion !== null ? roundRiskPct(winRateCushion, 0) : null,
    fullKellyPct: fullKellyPct !== null ? roundRiskPct(fullKellyPct, 0) : null,
    halfKellyPct: halfKellyPct !== null ? roundRiskPct(halfKellyPct, 0) : null,
    projectedDrawdownPct,
    maxSafeRiskPerTrade,
  };

  // Demoting (cutting risk) is defensive — return diagnostics without blocking flags
  if (action === 'demote') {
    return {
      status: 'sustainable',
      score: 100,
      flags: [],
      criticalCount: 0,
      warningCount: 0,
      primaryReason: null,
      primaryShortLabel: null,
      safeAlternative: null,
      onlyRiskFlags: false,
      onlyScalingFlags: false,
      hasEdgeCritical: false,
      metrics,
    };
  }

  const flags = [];
  const fmtSignedUsd = (v) => (v < 0 ? `-$${Math.abs(v).toFixed(2)}` : `+$${v.toFixed(2)}`);

  // 1. Non-positive edge
  if (resolvedNetPnl <= 0) {
    flags.push({
      code: 'non_positive_edge',
      severity: 'critical',
      affects: 'edge',
      title: 'No positive net profit',
      shortLabel: 'Net P&L ≤ $0',
      metricText: fmtSignedUsd(resolvedNetPnl),
      detail: `Window net P&L is ${fmtSignedUsd(resolvedNetPnl)}; scaling risk amplifies negative expectancy.`,
    });
  }

  // 2. Sample size sufficiency
  if (tradesCount < 4) {
    flags.push({
      code: 'sample_size',
      severity: 'critical',
      affects: 'edge',
      title: 'Sample size too small to scale',
      shortLabel: `Only ${tradesCount} ${tradesCount === 1 ? 'trade' : 'trades'}`,
      metricText: `${tradesCount} / 10 trades`,
      detail: `Only ${tradesCount} closed ${tradesCount === 1 ? 'trade' : 'trades'} in window (need ≥4 minimum, ≥10 reliable before doubling size).`,
    });
  } else if (tradesCount < 10) {
    flags.push({
      code: 'sample_size',
      severity: 'warning',
      affects: 'edge',
      title: 'Small sample size',
      shortLabel: `${tradesCount} trades`,
      metricText: `${tradesCount} / 10 trades`,
      detail: `${tradesCount} trades in window — verify stability over ≥10 trades before aggressive compounding.`,
    });
  }

  // 3. Single-trade outlier dependency ("one lucky hit")
  if (tradesCount >= 3 && resolvedNetPnl > 0 && bestWin > 0) {
    if (exBestNetPnl <= 0) {
      flags.push({
        code: 'outlier_dependency',
        severity: 'critical',
        affects: 'edge',
        title: 'Profit relies on 1 outlier trade',
        shortLabel: `1 win = ${Math.round(bestWinSharePct)}% PnL`,
        metricText: `Ex-best ${fmtSignedUsd(exBestNetPnl)}`,
        detail: `Excluding the single largest win (+$${bestWin.toFixed(2)}) drops net P&L to ${fmtSignedUsd(exBestNetPnl)}.`,
      });
    } else if (tradesCount >= 4 && bestWinSharePct >= 65) {
      flags.push({
        code: 'outlier_dependency',
        severity: 'warning',
        affects: 'edge',
        title: 'Profit concentrated in top trade',
        shortLabel: `Top win ${Math.round(bestWinSharePct)}% PnL`,
        metricText: `Ex-best ${fmtSignedUsd(exBestNetPnl)}`,
        detail: `One trade generated ${Math.round(bestWinSharePct)}% of net profit; remaining trades net ${fmtSignedUsd(exBestNetPnl)}.`,
      });
    }
  }

  // 4. Thin profit factor / fragile expectancy
  if (resolvedNetPnl > 0 && resolvedGrossLoss > 0 && tradesCount >= 4) {
    if (resolvedPF < 1.15) {
      flags.push({
        code: 'thin_pf',
        severity: 'critical',
        affects: 'edge',
        title: 'Profit factor too thin to scale',
        shortLabel: `PF ${resolvedPF.toFixed(2)} thin`,
        metricText: `PF ${resolvedPF.toFixed(2)} (<1.15)`,
        detail: `Profit factor ${resolvedPF.toFixed(2)} has almost zero cushion against slippage, funding, or regime noise.`,
      });
    } else if (resolvedPF < 1.35) {
      flags.push({
        code: 'thin_pf',
        severity: 'warning',
        affects: 'edge',
        title: 'Modest profit factor buffer',
        shortLabel: `PF ${resolvedPF.toFixed(2)}`,
        metricText: `PF ${resolvedPF.toFixed(2)} (<1.35)`,
        detail: `Profit factor ${resolvedPF.toFixed(2)} is below the 1.35 sustainable scaling benchmark.`,
      });
    }
  }

  // 5. Severe drawdown / weak recovery factor / losing streaks
  if (resolvedNetPnl > 0 && (maxDrawdownUsd > 0 || maxConsecutiveLosses >= 4)) {
    const poorRecovery = maxDrawdownUsd > 0 && Number.isFinite(recoveryFactor) && recoveryFactor < 0.75 && tradesCount >= 4;
    const modRecovery = maxDrawdownUsd > 0 && Number.isFinite(recoveryFactor) && recoveryFactor < 1.25 && tradesCount >= 4;
    if (poorRecovery || maxConsecutiveLosses >= 6) {
      flags.push({
        code: 'deep_drawdown',
        severity: 'critical',
        affects: 'edge',
        title: 'Deep drawdown relative to profit',
        shortLabel: maxConsecutiveLosses >= 6 ? `${maxConsecutiveLosses}L streak` : `Rec ${recoveryFactor.toFixed(2)}×`,
        metricText: `DD -$${maxDrawdownUsd.toFixed(0)} · Rec ${Number.isFinite(recoveryFactor) ? `${recoveryFactor.toFixed(2)}×` : '—'}`,
        detail: `Max drawdown (-$${maxDrawdownUsd.toFixed(2)}${maxConsecutiveLosses >= 4 ? `, ${maxConsecutiveLosses} losses in a row` : ''}) outpaced net profit (recovery ${Number.isFinite(recoveryFactor) ? `${recoveryFactor.toFixed(2)}×` : '—'}).`,
      });
    } else if (modRecovery || maxConsecutiveLosses >= 4) {
      flags.push({
        code: 'deep_drawdown',
        severity: 'warning',
        affects: 'edge',
        title: 'Elevated drawdown or loss streak',
        shortLabel: maxConsecutiveLosses >= 4 ? `${maxConsecutiveLosses}L streak` : `Rec ${recoveryFactor.toFixed(2)}×`,
        metricText: `DD -$${maxDrawdownUsd.toFixed(0)}${maxConsecutiveLosses >= 4 ? ` · ${maxConsecutiveLosses}L` : ''}`,
        detail: `Recovery factor is ${Number.isFinite(recoveryFactor) ? `${recoveryFactor.toFixed(2)}×` : '—'}${maxConsecutiveLosses >= 4 ? ` with a ${maxConsecutiveLosses}-trade losing streak` : ''}.`,
      });
    }
  }

  // 6. Recent regime decay / negative post-change performance
  if (hasPostChangeWindow && postChangeTradesCount >= 3 && postChangeNetPnl < 0) {
    flags.push({
      code: 'recent_decay',
      severity: 'critical',
      affects: 'edge',
      title: 'Negative since last change',
      shortLabel: `Post-change -$${Math.abs(postChangeNetPnl).toFixed(0)}`,
      metricText: `${postChangeTradesCount}t ${fmtSignedUsd(postChangeNetPnl)}`,
      detail: `The ${postChangeTradesCount} trades since the last risk/config change lost $${Math.abs(postChangeNetPnl).toFixed(2)}.`,
    });
  } else if (recentCount > 0 && resolvedNetPnl > 0 && recentNetPnl < 0) {
    if (Math.abs(recentNetPnl) >= resolvedNetPnl * 0.45) {
      flags.push({
        code: 'recent_decay',
        severity: 'critical',
        affects: 'edge',
        title: 'Recent performance decaying',
        shortLabel: `Last ${recentCount}t -$${Math.abs(recentNetPnl).toFixed(0)}`,
        metricText: `Last ${recentCount}t ${fmtSignedUsd(recentNetPnl)}`,
        detail: `The most recent ${recentCount} trades lost $${Math.abs(recentNetPnl).toFixed(2)}, eroding earlier window gains.`,
      });
    } else if (Math.abs(recentNetPnl) >= resolvedNetPnl * 0.25) {
      flags.push({
        code: 'recent_decay',
        severity: 'warning',
        affects: 'edge',
        title: 'Recent momentum softening',
        shortLabel: `Last ${recentCount}t dip`,
        metricText: `Last ${recentCount}t ${fmtSignedUsd(recentNetPnl)}`,
        detail: `The most recent ${recentCount} trades dipped ${fmtSignedUsd(recentNetPnl)}.`,
      });
    }
  }

  // 7. Heavy fee drag
  if (totalFees > 0 && resolvedNetPnl > 0) {
    if (feeDragPct >= 50) {
      flags.push({
        code: 'fee_drag',
        severity: 'critical',
        affects: 'edge',
        title: 'Fees consuming over half of edge',
        shortLabel: `Fees ${Math.round(feeDragPct)}% edge`,
        metricText: `$${totalFees.toFixed(2)} (${Math.round(feeDragPct)}%)`,
        detail: `Fees ($${totalFees.toFixed(2)}) ate ${Math.round(feeDragPct)}% of gross edge — check SL width/trade frequency before scaling.`,
      });
    } else if (feeDragPct >= 35) {
      flags.push({
        code: 'fee_drag',
        severity: 'warning',
        affects: 'edge',
        title: 'Elevated fee drag',
        shortLabel: `Fees ${Math.round(feeDragPct)}% edge`,
        metricText: `$${totalFees.toFixed(2)} (${Math.round(feeDragPct)}%)`,
        detail: `Fees ($${totalFees.toFixed(2)}) consumed ${Math.round(feeDragPct)}% of gross edge.`,
      });
    }
  }

  // 8. Fragile inverse risk/reward (tail asymmetry)
  if (resolvedWins >= 1 && resolvedLosses >= 2 && payoffRatio !== null && payoffRatio < 0.4 && winRateCushion !== null && winRateCushion < 8) {
    flags.push({
      code: 'tail_asymmetry',
      severity: 'critical',
      affects: 'edge',
      title: 'Fragile inverse risk/reward',
      shortLabel: `Loss ${(1 / payoffRatio).toFixed(1)}× win`,
      metricText: `WR +${winRateCushion.toFixed(1)}% vs BE`,
      detail: `Average loss is ${(1 / payoffRatio).toFixed(1)}× average win with only +${winRateCushion.toFixed(1)}% cushion above breakeven (${breakevenWinRate.toFixed(0)}%).`,
    });
  }

  // 8b. Low risk-adjusted return (Sharpe ratio per trade)
  if (resolvedNetPnl > 0 && tradesCount >= 6 && sharpeRatio !== null) {
    if (sharpeRatio < 0.15) {
      flags.push({
        code: 'low_sharpe',
        severity: 'critical',
        affects: 'edge',
        title: 'Noisy risk-adjusted returns (low Sharpe)',
        shortLabel: `Sharpe ${sharpeRatio.toFixed(2)}`,
        metricText: `Sharpe ${sharpeRatio.toFixed(2)} (<0.15)`,
        detail: `Per-trade Sharpe (${sharpeRatio.toFixed(2)}) shows return volatility dwarfs average gain — doubling size magnifies equity swings faster than edge.`,
      });
    } else if (sharpeRatio < 0.30) {
      flags.push({
        code: 'low_sharpe',
        severity: 'warning',
        affects: 'edge',
        title: 'Modest Sharpe ratio',
        shortLabel: `Sharpe ${sharpeRatio.toFixed(2)}`,
        metricText: `Sharpe ${sharpeRatio.toFixed(2)} (<0.30)`,
        detail: `Per-trade Sharpe (${sharpeRatio.toFixed(2)}) is below the 0.30 consistency threshold for clean compounding.`,
      });
    }
  }

  // 9. Projected drawdown at new Risk/Trade (only when scaling Risk/Trade up)
  if (isIncreasingRisk && projectedDrawdownPct !== null) {
    if (projectedDrawdownPct >= 20 || (nextRisk > 5 && projectedDrawdownPct >= 15)) {
      flags.push({
        code: 'projected_drawdown',
        severity: 'critical',
        affects: 'risk',
        title: 'Projected drawdown unsustainable at new size',
        shortLabel: `Proj DD -${projectedDrawdownPct.toFixed(0)}%`,
        metricText: `${effectiveDdR.toFixed(1)}R × ${formatRiskPct(nextRisk)} = -${projectedDrawdownPct.toFixed(1)}%`,
        detail: `At ${formatRiskPct(nextRisk)}/trade, repeating your ${effectiveDdR.toFixed(1)}R drawdown causes a -${projectedDrawdownPct.toFixed(1)}% account drop.${maxSafeRiskPerTrade ? ` Sustainable ceiling ≈ ${formatRiskPct(maxSafeRiskPerTrade)}/trade.` : ''}`,
      });
    } else if (projectedDrawdownPct >= 12) {
      flags.push({
        code: 'projected_drawdown',
        severity: 'warning',
        affects: 'risk',
        title: 'Elevated projected drawdown',
        shortLabel: `Proj DD -${projectedDrawdownPct.toFixed(0)}%`,
        metricText: `-${projectedDrawdownPct.toFixed(1)}% DD`,
        detail: `At ${formatRiskPct(nextRisk)}/trade, repeating your ${effectiveDdR.toFixed(1)}R drawdown reaches -${projectedDrawdownPct.toFixed(1)}% equity.`,
      });
    }
  }

  // 10. Kelly over-sizing check (only when scaling Risk/Trade up with meaningful sample)
  if (isIncreasingRisk && tradesCount >= 8 && fullKellyPct !== null) {
    if (fullKellyPct <= 0 || nextRisk > fullKellyPct) {
      const displayKelly = Math.max(0, fullKellyPct);
      flags.push({
        code: 'kelly_overbet',
        severity: 'critical',
        affects: 'risk',
        title: 'New risk exceeds Full Kelly ceiling',
        shortLabel: `> Kelly (${displayKelly.toFixed(1)}%)`,
        metricText: `${formatRiskPct(nextRisk)} > ${displayKelly.toFixed(1)}% Kelly`,
        detail: `Sizing at ${formatRiskPct(nextRisk)}/trade exceeds Full Kelly (${displayKelly.toFixed(1)}%), where variance compounds negatively toward ruin.`,
      });
    } else if (halfKellyPct !== null && halfKellyPct > 0 && nextRisk > halfKellyPct && nextRisk > 2) {
      flags.push({
        code: 'kelly_overbet',
        severity: 'warning',
        affects: 'risk',
        title: 'Above Half-Kelly sizing',
        shortLabel: `> ½ Kelly (${halfKellyPct.toFixed(1)}%)`,
        metricText: `${formatRiskPct(nextRisk)} vs ${halfKellyPct.toFixed(1)}% ½K`,
        detail: `Risk/trade (${formatRiskPct(nextRisk)}) sits above conservative Half-Kelly (${halfKellyPct.toFixed(1)}%).`,
      });
    }
  }

  // 11. Concurrent strategy exposure cap (only when scaling Capacity up)
  if (isIncreasingCapacity) {
    if (nextCap > 25) {
      flags.push({
        code: 'projected_exposure',
        severity: 'critical',
        affects: 'capacity',
        title: 'Concurrent strategy capacity exceeds 25%',
        shortLabel: `Cap ${formatRiskPct(nextCap)} (>25%)`,
        metricText: `${formatRiskPct(nextCap)} max exposure`,
        detail: `Max Strategy Capacity of ${formatRiskPct(nextCap)} exposes over a quarter of account equity to correlated simultaneous stops.`,
      });
    } else if (nextCap > 15) {
      flags.push({
        code: 'projected_exposure',
        severity: 'warning',
        affects: 'capacity',
        title: 'High concurrent strategy exposure',
        shortLabel: `Cap ${formatRiskPct(nextCap)}`,
        metricText: `${formatRiskPct(nextCap)} max exposure`,
        detail: `Max Strategy Capacity of ${formatRiskPct(nextCap)} elevates simultaneous correlated stop-out risk.`,
      });
    }
  }

  // 12. Risk Hardening single-trade cap breach
  if (isIncreasingRisk && riskPlan?.hardCapWarning) {
    flags.push({
      code: 'hardening_cap',
      severity: 'critical',
      affects: 'risk',
      title: 'Exceeds Risk Hardening ceiling',
      shortLabel: `> ${formatRiskPct(riskPlan.maxSingleTradeRiskPct)} cap`,
      metricText: `${formatRiskPct(nextRisk)} > ${formatRiskPct(riskPlan.maxSingleTradeRiskPct)}`,
      detail: `New risk/trade (${formatRiskPct(nextRisk)}) exceeds your active Risk Hardening single-trade cap (${formatRiskPct(riskPlan.maxSingleTradeRiskPct)}).`,
    });
  }

  // Order critical flags before warnings
  flags.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));

  const criticalFlags = flags.filter((f) => f.severity === 'critical');
  const warningFlags = flags.filter((f) => f.severity === 'warning');
  const status = criticalFlags.length > 0
    ? 'unsustainable'
    : warningFlags.length > 0
      ? 'caution'
      : 'sustainable';

  const penalty = criticalFlags.length * 32 + warningFlags.length * 14;
  const score = clamp(100 - penalty, 0, 100);

  const hasEdgeCritical = criticalFlags.some((f) => f.affects === 'edge');
  const onlyScalingFlags = criticalFlags.length > 0 && criticalFlags.every((f) => f.affects === 'risk' || f.affects === 'capacity');
  const onlyRiskFlags = criticalFlags.length > 0 && criticalFlags.every((f) => f.affects === 'risk');

  let safeAlternative = null;
  if (status === 'unsustainable') {
    if (onlyRiskFlags) {
      safeAlternative = maxSafeRiskPerTrade
        ? `Hold Risk/Trade (ceiling ≈ ${formatRiskPct(maxSafeRiskPerTrade)}) — scale Capacity only or tune SL`
        : 'Hold Risk/Trade — scale Capacity only or tune SL';
    } else if (onlyScalingFlags) {
      safeAlternative = 'Hold size increase — tune SL only or keep current risk limits';
    } else {
      safeAlternative = 'Hold 2× scaling — tune SL only or wait for cleaner edge metrics';
    }
  } else if (status === 'caution') {
    safeAlternative = 'Consider scaling Capacity only or waiting for more trades';
  }

  return {
    status,
    score,
    flags,
    criticalCount: criticalFlags.length,
    warningCount: warningFlags.length,
    primaryReason: flags[0]?.title || null,
    primaryShortLabel: flags[0]?.shortLabel || null,
    safeAlternative,
    onlyRiskFlags,
    onlyScalingFlags,
    hasEdgeCritical,
    metrics,
  };
}

function getSustainabilitySortTier(item) {
  if (!item?.qualifiesForPromotion) return 0;
  const st = item?.sustainability?.status;
  if (st === 'sustainable') return 3;
  if (st === 'caution') return 2;
  return 1;
}

/**
 * Sorts aggregated review strategies cleanly without mutating the input array.
 * Supported `sortBy` modes:
 *  - 'quality' (default): Sustainable winners first -> Caution winners -> Fragile winners -> Underperformers,
 *                         tie-broken by Net P&L, Sharpe ratio, Profit Factor, Win Rate.
 *  - 'sharpe': Highest per-trade Sharpe ratio first (nulls last), then Health Score & Net P&L.
 *  - 'pnl': Raw Net P&L descending, then Sharpe & Profit Factor.
 *  - 'pf': Profit Factor descending, then Sharpe & Net P&L.
 *  - 'health': Sustainability health score descending, then Sharpe & Net P&L.
 */
export function sortPromotionStrategies(strategies = [], sortBy = 'quality') {
  if (!Array.isArray(strategies) || strategies.length <= 1) {
    return Array.isArray(strategies) ? strategies : [];
  }
  const mode = String(sortBy || 'quality').toLowerCase();
  const safeSharpe = (s) => (Number.isFinite(s?.sharpeRatio) ? s.sharpeRatio : -999);
  const safeHealth = (s) => (Number.isFinite(s?.sustainability?.score) ? s.sustainability.score : 0);

  return [...strategies].sort((a, b) => {
    if (mode === 'sharpe') {
      const shDiff = safeSharpe(b) - safeSharpe(a);
      if (Math.abs(shDiff) > 1e-6) return shDiff;
      const healthDiff = safeHealth(b) - safeHealth(a);
      if (healthDiff !== 0) return healthDiff;
      if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
    } else if (mode === 'pf') {
      if (b.profitFactor !== a.profitFactor) return b.profitFactor - a.profitFactor;
      const shDiff = safeSharpe(b) - safeSharpe(a);
      if (Math.abs(shDiff) > 1e-6) return shDiff;
      if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
    } else if (mode === 'health') {
      const healthDiff = safeHealth(b) - safeHealth(a);
      if (healthDiff !== 0) return healthDiff;
      const shDiff = safeSharpe(b) - safeSharpe(a);
      if (Math.abs(shDiff) > 1e-6) return shDiff;
      if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
    } else if (mode === 'pnl') {
      if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
      const shDiff = safeSharpe(b) - safeSharpe(a);
      if (Math.abs(shDiff) > 1e-6) return shDiff;
      if (b.profitFactor !== a.profitFactor) return b.profitFactor - a.profitFactor;
    } else {
      // 'quality' default: sustainable profitable leaders always outrank lucky/fragile outliers
      const tierDiff = getSustainabilitySortTier(b) - getSustainabilitySortTier(a);
      if (tierDiff !== 0) return tierDiff;
      if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
      const shDiff = safeSharpe(b) - safeSharpe(a);
      if (Math.abs(shDiff) > 1e-6) return shDiff;
      if (b.profitFactor !== a.profitFactor) return b.profitFactor - a.profitFactor;
    }
    if (b.winRate !== a.winRate) return b.winRate - a.winRate;
    if (b.tradesCount !== a.tradesCount) return b.tradesCount - a.tradesCount;
    return String(a.strategyLabel || '').localeCompare(String(b.strategyLabel || ''));
  });
}

function getNormalizedConfigMode(cfg = {}) {
  if (cfg?.trading_mode) return String(cfg.trading_mode).toLowerCase();
  if (typeof cfg?.paper_mode === 'boolean') return cfg.paper_mode ? 'paper' : 'live';
  return 'paper';
}

function getNormalizedSessionMode(session = {}) {
  if (session?.tradingMode) return String(session.tradingMode).toLowerCase();
  if (session?.config?.trading_mode) return String(session.config.trading_mode).toLowerCase();
  if (typeof session?.paperMode === 'boolean') return session.paperMode ? 'paper' : 'live';
  return 'paper';
}

/**
 * Resolves the effective configuration and ownership metadata for a given strategy label
 * across active base config, active variants (inherited via resolveStrategyConfig), saved presets,
 * historical session snapshots, and trade records.
 */
export function resolveStrategyTargetConfig({
  strategyLabel,
  mode = null,
  activeConfig = {},
  presets = [],
  sessions = [],
  trades = [],
} = {}) {
  const label = String(strategyLabel || '').trim() || 'Momentum Strategy';
  const normLabel = label.toLowerCase();
  const normMode = mode && mode !== 'all' ? String(mode).toLowerCase() : null;

  const activeMode = getNormalizedConfigMode(activeConfig);
  const matchesActiveMode = !normMode || activeMode === normMode;

  const rawBaseLabel = String(activeConfig?.strategy_label || '').trim();
  const baseLabelNorm = rawBaseLabel.toLowerCase();
  const isBaseLabelMatch =
    (baseLabelNorm && baseLabelNorm === normLabel) ||
    (!rawBaseLabel && normLabel === 'momentum strategy');
  const isActiveBase = matchesActiveMode && isBaseLabelMatch;

  const variants = Array.isArray(activeConfig?.strategy_variants) ? activeConfig.strategy_variants : [];
  const rawVariantIndex = !isBaseLabelMatch
    ? variants.findIndex((v) => String(v?.strategy_label || '').trim().toLowerCase() === normLabel)
    : -1;
  const variantIndex = matchesActiveMode ? rawVariantIndex : -1;
  const isActiveVariant = variantIndex !== -1;

  const safePresets = Array.isArray(presets) ? presets.filter((p) => p && typeof p.name === 'string') : [];
  let matchedPreset = safePresets.find((p) => p.name.trim().toLowerCase() === normLabel) || null;
  if (!matchedPreset) {
    matchedPreset = safePresets.find((p) => {
      const pLabel = String(p.config?.strategy_label || '').trim().toLowerCase();
      if (pLabel !== normLabel) return false;
      return !normMode || getNormalizedConfigMode(p.config) === normMode;
    }) || safePresets.find((p) => String(p.config?.strategy_label || '').trim().toLowerCase() === normLabel) || null;
  }

  let matchedSession = null;
  let matchedSessionResolvedConfig = null;
  const safeSessions = Array.isArray(sessions) ? sessions : [];
  for (let i = 0; i < safeSessions.length; i++) {
    const s = safeSessions[i];
    if (!s || !s.config) continue;
    if (normMode && getNormalizedSessionMode(s) !== normMode) continue;
    const sBaseLabel = String(s.strategy_label || s.strategyLabel || s.config?.strategy_label || '').trim().toLowerCase();
    if (sBaseLabel === normLabel) {
      matchedSession = s;
      matchedSessionResolvedConfig = s.config;
      break;
    }
    const sVariants = Array.isArray(s.config?.strategy_variants) ? s.config.strategy_variants : [];
    const sVariant = sVariants.find((v) => String(v?.strategy_label || '').trim().toLowerCase() === normLabel);
    if (sVariant) {
      matchedSession = s;
      matchedSessionResolvedConfig = {
        ...resolveStrategyConfig(s.config, sVariant),
        strategy_label: sVariant.strategy_label || label,
        strategy_variants: [],
      };
      break;
    }
  }

  let matchedTradeConfig = null;
  const safeTrades = Array.isArray(trades) ? trades : [];
  for (let i = 0; i < safeTrades.length; i++) {
    const t = safeTrades[i];
    if (!t || !t.strategy_config || typeof t.strategy_config !== 'object') continue;
    const tLabel = String(t.strategy_label || t.strategyLabel || t.strategy_config?.strategy_label || '').trim().toLowerCase();
    if (tLabel === normLabel) {
      matchedTradeConfig = t.strategy_config;
      break;
    }
  }

  let effectiveConfig;
  let configSource = 'fallback';
  if (isActiveBase) {
    effectiveConfig = activeConfig;
    configSource = 'active_base';
  } else if (isActiveVariant) {
    effectiveConfig = {
      ...resolveStrategyConfig(activeConfig, variants[variantIndex]),
      strategy_label: variants[variantIndex]?.strategy_label || label,
      strategy_variants: [],
    };
    configSource = 'active_variant';
  } else if (matchedPreset?.config) {
    effectiveConfig = matchedPreset.config;
    configSource = 'preset';
  } else if (matchedSessionResolvedConfig) {
    effectiveConfig = matchedSessionResolvedConfig;
    configSource = 'session';
  } else if (matchedTradeConfig) {
    effectiveConfig = matchedTradeConfig;
    configSource = 'trade';
  } else {
    effectiveConfig = {
      strategy_label: label,
      trading_mode: normMode || activeMode || 'paper',
      paper_mode: (normMode || activeMode || 'paper') === 'paper',
      risk_pct_per_trade: CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT,
      max_total_risk_pct: CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT,
    };
  }

  return {
    effectiveConfig,
    configSource,
    locationFlags: {
      isActiveBase,
      isActiveVariant,
      isActive: isActiveBase || isActiveVariant,
      variantIndex,
      activeConfigMode: activeMode,
      matchesActiveMode,
      matchedPreset,
      hasPreset: !!matchedPreset,
      matchedSession,
      targetMode: normMode || getNormalizedConfigMode(effectiveConfig),
    },
  };
}

/**
 * Aggregates closed, valid trades over the past N days (default 7 days, configurable 1–90d)
 * per strategy label, attaching resolved strategy configs, SL/TP descriptors, doubled/halved
 * risk plans, review cycle maturity (before first change or after last change), and upcoming
 * trend forecast if the current trajectory continues.
 */
export function aggregatePastWeekStrategies({
  trades = [],
  sessions = [],
  activeConfig = {},
  presets = [],
  promotionEvents = [],
  mode = 'paper',
  windowDays = PAST_WEEK_WINDOW_DAYS,
  nowTs = Date.now(),
} = {}) {
  const safeTrades = Array.isArray(trades) ? trades : [];
  const safeSessions = Array.isArray(sessions) ? sessions : [];
  const safeEvents = Array.isArray(promotionEvents) ? promotionEvents : [];
  const modeFilter = mode && mode !== 'all' ? String(mode).toLowerCase() : null;
  const resolvedWindowDays = clamp(Math.round(Number(windowDays) || PAST_WEEK_WINDOW_DAYS), 1, 90);
  const windowMs = resolvedWindowDays * 24 * 60 * 60 * 1000;
  const windowStartMs = nowTs - windowMs;

  const sessionMap = new Map();
  for (let i = 0; i < safeSessions.length; i++) {
    const s = safeSessions[i];
    if (s?.id) sessionMap.set(s.id, s);
  }

  // O(E) lookup for latest promote/demote/config_change event per strategy in this mode
  const lastChangeByLabel = new Map();
  for (let i = 0; i < safeEvents.length; i++) {
    const ev = safeEvents[i];
    if (!ev || typeof ev !== 'object') continue;
    const evAction = ev.action;
    if (evAction !== 'promote' && evAction !== 'demote' && evAction !== 'config_change') continue;
    const evMode = String(ev.mode || 'paper').toLowerCase();
    if (modeFilter && evMode !== modeFilter) continue;
    const evTs = Number(ev.timestamp ?? (ev.created_at ? Date.parse(ev.created_at) : NaN));
    if (!Number.isFinite(evTs) || evTs <= 0 || evTs > nowTs + 60_000) continue;
    const evLabel = String(ev.strategy_label || ev.strategyLabel || 'Momentum Strategy').trim().toLowerCase();
    const prev = lastChangeByLabel.get(evLabel);
    if (!prev || evTs > prev.timestamp) {
      lastChangeByLabel.set(evLabel, { timestamp: evTs, action: evAction });
    }
  }

  const buckets = new Map();
  const earliestTradeByLabel = new Map();
  const preChangeByLabel = new Map();
  let total7dPnl = 0;
  let total7dTrades = 0;

  for (let i = 0; i < safeTrades.length; i++) {
    const t = safeTrades[i];
    if (!isClosedValidTrade(t, modeFilter)) continue;

    const exitMs = getTradeExitMs(t);
    if (!exitMs) continue;

    const session = sessionMap.get(t.sessionId || t.session_id);
    const label = String(
      t.strategy_label ||
      t.strategyLabel ||
      t.strategy_config?.strategy_label ||
      session?.strategy_label ||
      session?.strategyLabel ||
      session?.config?.strategy_label ||
      'Momentum Strategy'
    ).trim() || 'Momentum Strategy';
    const normLabel = label.toLowerCase();

    const entryMsRaw = Number(t.entry_ts_ms || (t.entry_ts ? Date.parse(t.entry_ts) : 0));
    const activityMs = Number.isFinite(entryMsRaw) && entryMsRaw > 0 && entryMsRaw < exitMs ? entryMsRaw : exitMs;
    const prevEarliest = earliestTradeByLabel.get(normLabel);
    if (!prevEarliest || activityMs < prevEarliest) {
      earliestTradeByLabel.set(normLabel, activityMs);
    }

    const lastChangeForPre = lastChangeByLabel.get(normLabel);
    if (
      lastChangeForPre &&
      exitMs <= lastChangeForPre.timestamp &&
      exitMs >= lastChangeForPre.timestamp - windowMs
    ) {
      let preStat = preChangeByLabel.get(normLabel);
      if (!preStat) {
        preStat = { count: 0, earliestTs: Infinity };
        preChangeByLabel.set(normLabel, preStat);
      }
      preStat.count += 1;
      if (exitMs < preStat.earliestTs) preStat.earliestTs = exitMs;
    }

    if (exitMs < windowStartMs) continue;

    const pnl = Number(t.pnl || 0);
    if (!Number.isFinite(pnl)) continue;

    let entry = buckets.get(label);
    if (!entry) {
      entry = {
        strategyLabel: label,
        normLabel,
        tradesCount: 0,
        wins: 0,
        losses: 0,
        scratches: 0,
        netPnl: 0,
        grossProfit: 0,
        grossLoss: 0,
        rrSum: 0,
        rrCount: 0,
        lastTradeTs: 0,
        postChangeTradesCount: 0,
        postChangeWins: 0,
        postChangeLosses: 0,
        postChangeNetPnl: 0,
        postChangeGrossProfit: 0,
        postChangeGrossLoss: 0,
        trades: [],
        tradeExitMs: [],
      };
      buckets.set(label, entry);
    }

    entry.tradesCount += 1;
    entry.netPnl += pnl;
    if (pnl > 0) {
      entry.wins += 1;
      entry.grossProfit += pnl;
    } else if (pnl < 0) {
      entry.losses += 1;
      entry.grossLoss += Math.abs(pnl);
    } else {
      entry.scratches += 1;
    }

    const lastChange = lastChangeByLabel.get(normLabel);
    if (lastChange && exitMs > lastChange.timestamp) {
      entry.postChangeTradesCount += 1;
      entry.postChangeNetPnl += pnl;
      if (pnl > 0) {
        entry.postChangeWins += 1;
        entry.postChangeGrossProfit += pnl;
      } else if (pnl < 0) {
        entry.postChangeLosses += 1;
        entry.postChangeGrossLoss += Math.abs(pnl);
      }
    }

    const rrVal = Number(t.exit_rr ?? t.rr);
    if (Number.isFinite(rrVal)) {
      entry.rrSum += rrVal;
      entry.rrCount += 1;
    }
    if (exitMs > entry.lastTradeTs) {
      entry.lastTradeTs = exitMs;
    }
    entry.trades.push(t);
    entry.tradeExitMs.push(exitMs);

    total7dPnl += pnl;
    total7dTrades += 1;
  }

  const strategies = [];
  for (const entry of buckets.values()) {
    const winRate = entry.tradesCount > 0 ? (entry.wins / entry.tradesCount) * 100 : 0;
    const profitFactor = entry.grossLoss > 0
      ? entry.grossProfit / entry.grossLoss
      : (entry.grossProfit > 0 ? 99.99 : 0);
    const avgPnl = entry.tradesCount > 0 ? entry.netPnl / entry.tradesCount : 0;
    const avgR = entry.rrCount > 0 ? entry.rrSum / entry.rrCount : null;

    const resolved = resolveStrategyTargetConfig({
      strategyLabel: entry.strategyLabel,
      mode: modeFilter,
      activeConfig,
      presets,
      sessions: safeSessions,
      trades: entry.trades,
    });

    const riskPlan = computeDoubledRiskPlan(resolved.effectiveConfig);
    const demoteRiskPlan = computeHalvedRiskPlan(resolved.effectiveConfig);
    const slDesc = formatStopLossDescriptor(resolved.effectiveConfig);
    const tpDesc = formatTakeProfitDescriptor(resolved.effectiveConfig);
    const qualifiesForPromotion = entry.netPnl > 0;
    const qualifiesForDemotion = entry.netPnl < 0;
    const recommendedAction = qualifiesForPromotion ? 'promote' : qualifiesForDemotion ? 'demote' : 'hold';

    // Review Cycle maturity (before first change OR after last change) & upcoming forecast
    const lastChange = lastChangeByLabel.get(entry.normLabel) || null;
    const firstTradeTs = earliestTradeByLabel.get(entry.normLabel) || 0;
    const hasPostChangeWindow = Boolean(lastChange && lastChange.timestamp > windowStartMs);
    const anchorType = lastChange ? 'last_change' : 'first_trade';
    const anchorTs = lastChange ? lastChange.timestamp : firstTradeTs;
    const elapsedMs = anchorTs > 0 ? Math.max(0, nowTs - anchorTs) : 0;
    const remainingMs = anchorTs > 0 ? Math.max(0, windowMs - elapsedMs) : windowMs;
    const isCycleComplete = anchorTs > 0 && remainingMs <= 0;
    const progressPct = anchorTs > 0 ? clamp(Math.round((elapsedMs / windowMs) * 100), 0, 100) : 0;

    // For active post-change cycles, project upcoming action from post-change trades when available
    const cycleTradesCount = hasPostChangeWindow ? entry.postChangeTradesCount : entry.tradesCount;
    const cycleNetPnl = hasPostChangeWindow ? entry.postChangeNetPnl : entry.netPnl;
    const cycleWinRate = hasPostChangeWindow
      ? (entry.postChangeTradesCount > 0 ? (entry.postChangeWins / entry.postChangeTradesCount) * 100 : 0)
      : winRate;
    const cycleProfitFactor = hasPostChangeWindow
      ? (entry.postChangeGrossLoss > 0
          ? entry.postChangeGrossProfit / entry.postChangeGrossLoss
          : (entry.postChangeGrossProfit > 0 ? 99.99 : 0))
      : profitFactor;

    let projectedAction = 'hold';
    if (hasPostChangeWindow && entry.postChangeTradesCount === 0) {
      projectedAction = 'collecting';
    } else if (cycleNetPnl > 0) {
      projectedAction = 'promote';
    } else if (cycleNetPnl < 0) {
      projectedAction = 'demote';
    }

    const MS_DAY = 24 * 60 * 60 * 1000;
    const activeWindowStartMs = firstTradeTs > 0 ? Math.max(windowStartMs, firstTradeTs) : windowStartMs;
    const activeWindowDays = Math.max((nowTs - activeWindowStartMs) / MS_DAY, 1 / 24);
    const tradesPerDay = entry.tradesCount > 0 ? entry.tradesCount / activeWindowDays : 0;

    // Pre-change vs post-change trade rate (trades/day) comparison
    let preChangeTradesCount = 0;
    let preTradesPerDay = null;
    let postTradesPerDay = null;
    let tradeRateDelta = null;
    let tradeRateDeltaPct = null;
    let tradeRateDirection = null;
    let tradeRateLabel = null;
    let tradeRateShortLabel = null;

    if (hasPostChangeWindow && lastChange) {
      const postSpanMs = Math.max(0, nowTs - lastChange.timestamp);
      const postEffDays = Math.max(postSpanMs / MS_DAY, 1 / 24);
      if (entry.postChangeTradesCount > 0 && postSpanMs > 0) {
        postTradesPerDay = entry.postChangeTradesCount / postEffDays;
      } else if (entry.postChangeTradesCount === 0 && postSpanMs >= 3600_000) {
        postTradesPerDay = 0;
      }

      const preStat = preChangeByLabel.get(entry.normLabel);
      if (preStat && preStat.count > 0) {
        preChangeTradesCount = preStat.count;
        const baselineWindowStart = lastChange.timestamp - windowMs;
        const effectivePreStart = firstTradeTs > 0
          ? Math.max(baselineWindowStart, Math.min(firstTradeTs, preStat.earliestTs))
          : baselineWindowStart;
        const preSpanMs = Math.max(0, lastChange.timestamp - effectivePreStart);
        if (preSpanMs > 0) {
          preTradesPerDay = preStat.count / Math.max(preSpanMs / MS_DAY, 1 / 24);
        }
      }

      if (postTradesPerDay !== null && preTradesPerDay !== null) {
        tradeRateDelta = postTradesPerDay - preTradesPerDay;
        if (preTradesPerDay > 0) {
          tradeRateDeltaPct = ((postTradesPerDay - preTradesPerDay) / preTradesPerDay) * 100;
          const absPct = Math.round(Math.abs(tradeRateDeltaPct));
          if (tradeRateDeltaPct >= 5) {
            tradeRateDirection = 'increased';
            tradeRateLabel = `Increased +${absPct}%`;
            tradeRateShortLabel = `↑ +${absPct}%`;
          } else if (tradeRateDeltaPct <= -5) {
            tradeRateDirection = 'reduced';
            tradeRateLabel = `Reduced -${absPct}%`;
            tradeRateShortLabel = `↓ -${absPct}%`;
          } else {
            tradeRateDirection = 'steady';
            tradeRateLabel = 'Steady';
            tradeRateShortLabel = '≈ Steady';
          }
        } else if (postTradesPerDay > 0) {
          tradeRateDirection = 'increased';
          tradeRateLabel = 'Increased';
          tradeRateShortLabel = '↑ Active';
        } else {
          tradeRateDirection = 'steady';
          tradeRateLabel = 'Steady';
          tradeRateShortLabel = '≈ Steady';
        }
      }
    }

    const cycleStatus = {
      windowDays: resolvedWindowDays,
      requiredMs: windowMs,
      anchorType,
      anchorTs,
      lastChangeTs: lastChange?.timestamp || null,
      lastChangeAction: lastChange?.action || null,
      firstTradeTs: firstTradeTs || null,
      elapsedMs,
      remainingMs,
      isCycleComplete,
      progressPct,
      hasPostChangeWindow,
      cycleTradesCount,
      cycleNetPnl,
      cycleWinRate,
      cycleProfitFactor,
      projectedAction,
      preChangeTradesCount,
      preTradesPerDay,
      postTradesPerDay,
      tradeRateDelta,
      tradeRateDeltaPct,
      tradeRateDirection,
      tradeRateLabel,
      tradeRateShortLabel,
    };

    const sustainability = evaluatePromotionSustainability({
      trades: entry.trades,
      tradeExitMs: entry.tradeExitMs,
      riskPlan,
      action: 'promote',
      netPnl: entry.netPnl,
      grossProfit: entry.grossProfit,
      grossLoss: entry.grossLoss,
      wins: entry.wins,
      losses: entry.losses,
      profitFactor,
      winRate,
      hasPostChangeWindow,
      postChangeTradesCount: entry.postChangeTradesCount,
      postChangeNetPnl: entry.postChangeNetPnl,
    });
    const sustainableForPromotion = Boolean(qualifiesForPromotion && sustainability.status !== 'unsustainable');
    const sharpeRatio = sustainability.metrics.sharpeRatio;

    strategies.push({
      strategyLabel: entry.strategyLabel,
      tradesCount: entry.tradesCount,
      tradesPerDay,
      wins: entry.wins,
      losses: entry.losses,
      scratches: entry.scratches,
      winRate,
      netPnl: entry.netPnl,
      grossProfit: entry.grossProfit,
      grossLoss: entry.grossLoss,
      profitFactor,
      sharpeRatio,
      avgPnl,
      avgR,
      lastTradeTs: entry.lastTradeTs,
      qualifiesForPromotion,
      qualifiesForDemotion,
      sustainableForPromotion,
      sustainability,
      recommendedAction,
      effectiveConfig: resolved.effectiveConfig,
      configSource: resolved.configSource,
      locationFlags: resolved.locationFlags,
      riskPlan,
      demoteRiskPlan,
      slDesc,
      tpDesc,
      cycleStatus,
      windowTrades: entry.trades,
      windowTradeExitMs: entry.tradeExitMs,
    });
  }

  const sorted = sortPromotionStrategies(strategies, 'quality');
  const ranked = sorted.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  const readyCount = ranked.filter((s) => s.cycleStatus?.isCycleComplete).length;
  const upcomingCount = ranked.length - readyCount;
  const sustainableCount = ranked.filter((s) => s.sustainableForPromotion).length;
  const unsustainableCount = ranked.filter(
    (s) => s.qualifiesForPromotion && s.sustainability?.status === 'unsustainable'
  ).length;

  return {
    strategies: ranked,
    summary: {
      windowDays: resolvedWindowDays,
      totalStrategies: ranked.length,
      profitableCount: ranked.filter((s) => s.qualifiesForPromotion).length,
      sustainableCount,
      unsustainableCount,
      underperformingCount: ranked.filter((s) => s.qualifiesForDemotion).length,
      readyCount,
      upcomingCount,
      total7dPnl,
      total7dTrades,
      windowStartMs,
      windowEndMs: nowTs,
    },
  };
}

export function applyRiskPlanToConfig(cfg = {}, riskPlan, action = 'promote', slAdjustment = null, slotPlan = null, tunePlan = null) {
  const plan = riskPlan || (action === 'demote' ? computeHalvedRiskPlan(cfg) : computeDoubledRiskPlan(cfg));
  const withRisk = {
    ...(cfg && typeof cfg === 'object' ? cfg : {}),
    ...(plan.scaleRiskPerTrade !== false ? { risk_pct_per_trade: plan.nextRiskPerTrade } : {}),
    ...(plan.scaleCapacity !== false ? { max_total_risk_pct: plan.nextMaxTotalRisk } : {}),
  };
  const withSl = slAdjustment ? applySlAdjustmentToConfig(withRisk, slAdjustment) : withRisk;
  return (slotPlan || tunePlan)
    ? applySlotAndTuneAdjustmentsToConfig(withSl, { slotPlan, tunePlan })
    : withSl;
}

export function applyDoubledRiskToConfig(cfg = {}, riskPlan) {
  return applyRiskPlanToConfig(cfg, riskPlan, 'promote');
}

export function applyHalvedRiskToConfig(cfg = {}, riskPlan) {
  return applyRiskPlanToConfig(cfg, riskPlan, 'demote');
}

function sanitizeStandaloneConfig(cfg = {}, strategyLabel) {
  const clone = { ...(cfg && typeof cfg === 'object' ? cfg : {}) };
  delete clone.paused;
  delete clone.paused_strategies;
  delete clone.__flattened;
  if (strategyLabel) clone.strategy_label = strategyLabel;
  clone.strategy_variants = [];
  return clone;
}

function withOptionalPausedStrategy(activeConfig = {}, label, shouldPause) {
  if (!shouldPause || !label) return null;
  const existing = Array.isArray(activeConfig?.paused_strategies)
    ? activeConfig.paused_strategies.filter(Boolean)
    : [];
  if (existing.includes(label)) return existing;
  return [...existing, label];
}

/**
 * Builds an immutable patch + merged config update for the active Zustand/session config
 * when promoting or demoting a strategy (active base, active variant, or activating an inactive one).
 * Respects independent Risk/Trade, Capacity, SL, and Pause selections.
 */
export function buildActiveConfigPromotionUpdate({
  activeConfig = {},
  strategyLabel,
  riskPlan,
  action = 'promote',
  pauseStrategy = false,
  fallbackConfig = null,
  activateIfInactive = false,
  activationMode = 'variant', // 'variant' | 'base'
  slAdjustment = null,
  slotPlan = null,
  tunePlan = null,
} = {}) {
  const resolvedAction = action === 'demote' ? 'demote' : 'promote';
  const label = String(strategyLabel || '').trim() || 'Momentum Strategy';
  const normLabel = label.toLowerCase();
  const plan = riskPlan || (
    resolvedAction === 'demote'
      ? computeHalvedRiskPlan(fallbackConfig || activeConfig)
      : computeDoubledRiskPlan(fallbackConfig || activeConfig)
  );
  const rawBaseLabel = String(activeConfig?.strategy_label || '').trim();
  const baseLabelNorm = rawBaseLabel.toLowerCase();
  const isBaseMatch =
    (baseLabelNorm && baseLabelNorm === normLabel) ||
    (!rawBaseLabel && normLabel === 'momentum strategy');

  const nextPausedStrategies = withOptionalPausedStrategy(
    activeConfig,
    rawBaseLabel || label,
    resolvedAction === 'demote' && pauseStrategy && isBaseMatch
  );

  const sanitizedSlPatch = slAdjustment?.updates
    ? (() => {
        const applied = applySlAdjustmentToConfig({}, slAdjustment);
        const out = {};
        for (const k of ALLOWED_SL_ADJUSTMENT_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(applied, k)) out[k] = applied[k];
        }
        return Object.keys(out).length > 0 ? out : null;
      })()
    : null;

  const sanitizedSlotTunePatch = sanitizeSlotAndTunePatch({ slotPlan, tunePlan });

  const includeRiskField = plan.scaleRiskPerTrade !== false;
  const includeCapacityField = plan.scaleCapacity !== false;

  if (isBaseMatch) {
    const patch = {
      ...(includeRiskField ? { risk_pct_per_trade: plan.nextRiskPerTrade } : {}),
      ...(includeCapacityField ? { max_total_risk_pct: plan.nextMaxTotalRisk } : {}),
      ...(sanitizedSlPatch || {}),
      ...(sanitizedSlotTunePatch || {}),
      ...(nextPausedStrategies ? { paused_strategies: nextPausedStrategies } : {}),
    };
    if (Object.keys(patch).length === 0) {
      return {
        updatedConfig: activeConfig,
        patch: null,
        appliedAs: 'none',
        variantIndex: -1,
        cappedVariants: false,
      };
    }
    return {
      updatedConfig: { ...activeConfig, ...patch },
      patch,
      appliedAs: 'base',
      variantIndex: -1,
      cappedVariants: false,
    };
  }

  const currentVariants = Array.isArray(activeConfig?.strategy_variants)
    ? activeConfig.strategy_variants.filter(Boolean)
    : [];
  const variantIdx = currentVariants.findIndex(
    (v) => String(v?.strategy_label || '').trim().toLowerCase() === normLabel
  );

  if (variantIdx !== -1) {
    const matchedVariantLabel = currentVariants[variantIndexName(currentVariants, variantIdx)]?.strategy_label || label;
    const hasVariantFieldUpdates = includeRiskField || includeCapacityField || Boolean(sanitizedSlPatch) || Boolean(sanitizedSlotTunePatch);
    const variantPausedList = withOptionalPausedStrategy(
      activeConfig,
      matchedVariantLabel,
      resolvedAction === 'demote' && pauseStrategy
    );

    if (!hasVariantFieldUpdates && !variantPausedList) {
      return {
        updatedConfig: activeConfig,
        patch: null,
        appliedAs: 'none',
        variantIndex: variantIdx,
        cappedVariants: false,
      };
    }

    let nextVariants = currentVariants;
    if (hasVariantFieldUpdates) {
      const resolvedVariantBase = resolveStrategyConfig(activeConfig, currentVariants[variantIdx]);
      const nextVariant = {
        ...currentVariants[variantIdx],
        ...applyRiskPlanToConfig(resolvedVariantBase, plan, resolvedAction, slAdjustment, slotPlan, tunePlan),
        strategy_label: matchedVariantLabel,
        strategy_variants: [],
      };
      nextVariants = currentVariants.map((v, idx) => (idx === variantIdx ? nextVariant : v));
    }

    const patch = {
      ...(hasVariantFieldUpdates ? { strategy_variants: nextVariants } : {}),
      ...(variantPausedList ? { paused_strategies: variantPausedList } : {}),
    };
    return {
      updatedConfig: { ...activeConfig, ...patch },
      patch,
      appliedAs: 'variant',
      variantIndex: variantIdx,
      cappedVariants: false,
    };
  }

  if (!activateIfInactive) {
    return {
      updatedConfig: activeConfig,
      patch: null,
      appliedAs: 'none',
      variantIndex: -1,
      cappedVariants: false,
    };
  }

  const source = fallbackConfig || activeConfig;
  const scaledStandalone = applyRiskPlanToConfig(
    sanitizeStandaloneConfig(source, label),
    plan,
    resolvedAction,
    slAdjustment,
    slotPlan,
    tunePlan
  );

  if (activationMode === 'base') {
    const remainingVariants = currentVariants.filter(
      (v) => String(v?.strategy_label || '').trim().toLowerCase() !== normLabel
    );
    const updatedConfig = {
      ...activeConfig,
      ...scaledStandalone,
      strategy_label: label,
      strategy_variants: remainingVariants,
    };
    delete updatedConfig.paused;
    delete updatedConfig.paused_strategies;
    return {
      updatedConfig,
      patch: updatedConfig,
      appliedAs: 'activated_base',
      variantIndex: -1,
      cappedVariants: false,
    };
  }

  if (currentVariants.length >= CONFIG_LIMITS.MAX_VARIANTS) {
    return {
      updatedConfig: activeConfig,
      patch: null,
      appliedAs: 'none',
      variantIndex: -1,
      cappedVariants: true,
    };
  }

  const nextVariants = [...currentVariants, scaledStandalone];
  const patch = { strategy_variants: nextVariants };
  return {
    updatedConfig: { ...activeConfig, strategy_variants: nextVariants },
    patch,
    appliedAs: 'activated_variant',
    variantIndex: nextVariants.length - 1,
    cappedVariants: false,
  };
}

function variantIndexName(list, idx) {
  return idx >= 0 && idx < list.length ? idx : 0;
}

/**
 * Builds a clean preset payload ready for `presetsAPI.save(name, payload, { overwrite: true })`.
 * Preserves existing preset structure/variants when updating an existing preset, and strips
 * nested variants when promoting/demoting a standalone strategy or active variant into a preset.
 */
export function buildPromotedPresetPayload({
  preset = null,
  fallbackConfig = {},
  strategyLabel,
  riskPlan,
  action = 'promote',
  slAdjustment = null,
  slotPlan = null,
  tunePlan = null,
} = {}) {
  const resolvedAction = action === 'demote' ? 'demote' : 'promote';
  const label = String(preset?.name || strategyLabel || fallbackConfig?.strategy_label || 'Promoted Strategy').trim();
  const baseSource = preset?.config && typeof preset.config === 'object'
    ? preset.config
    : fallbackConfig;
  const plan = riskPlan || (
    resolvedAction === 'demote'
      ? computeHalvedRiskPlan(baseSource)
      : computeDoubledRiskPlan(baseSource)
  );

  const nextPayload = applyRiskPlanToConfig(baseSource, plan, resolvedAction, slAdjustment, slotPlan, tunePlan);
  delete nextPayload.paused;
  delete nextPayload.paused_strategies;
  delete nextPayload.__flattened;
  nextPayload.strategy_label = label;

  if (preset?.config && Array.isArray(preset.config.strategy_variants)) {
    nextPayload.strategy_variants = preset.config.strategy_variants
      .filter(Boolean)
      .map((v) => sanitizeStandaloneConfig(v, v.strategy_label || 'Variant'));
  } else {
    nextPayload.strategy_variants = [];
  }

  return {
    name: label,
    payload: nextPayload,
    isExistingPreset: !!preset,
  };
}
