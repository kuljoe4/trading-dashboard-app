/**
 * Trade Selectivity & Frequency Efficiency Engine (Review Analysis & Strategy Detail).
 *
 * Computes real profit-to-trade-count efficiency metrics (Expectancy R/trade,
 * Fee Drag %, Profit Factor, Rapid Re-Entry Decay) and runs deterministic
 * counterfactual replays ("what if fewer trades?") strictly per strategy on
 * chronological closed trade history.
 *
 * Performance & resource profile:
 * - Strict O(N) sliding windows using monotonic head pointers (zero Array.prototype.shift).
 * - Fused single-pass metric accumulators for every counterfactual scenario (zero intermediate subset arrays).
 * - Single-pass O(N) grouping by strategy label so strategies never cross-contaminate cooldown windows.
 * - Skips sorting when incoming trades are already chronologically ordered.
 * - Strictly read-only & opt-in: never mutates live config automatically.
 */

export const SELECTIVITY_TARGETS = {
  expectancyRGood: 0.15,
  expectancyRHigh: 0.25,
  expectancyRWeak: 0.08,
  feeDragGoodPct: 20,
  feeDragWarnPct: 30,
  profitFactorGood: 1.4,
  profitFactorHigh: 1.6,
  profitFactorWarn: 1.2,
};

export const MIN_STRATEGY_SELECTIVITY_TRADES = 5;

const STATUS_PRIORITY = {
  TIGHTEN_FREQUENCY: 0,
  ROOM_TO_SCALE: 1,
  BALANCED_EFFICIENCY: 2,
};

function safeNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function roundTo(v, digits = 2) {
  const p = 10 ** digits;
  return Math.round(safeNum(v) * p) / p;
}

export function resolveTradeStrategyLabel(item) {
  if (!item || typeof item !== 'object') return 'Momentum Strategy';
  const raw =
    item.strategy_label ||
    item.strategyLabel ||
    item.config?.strategy_label ||
    item.strategy_config?.strategy_label ||
    item.strategy_name;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed || 'Momentum Strategy';
}

/**
 * Builds a draft config patch scoped to a specific strategy:
 * - If the strategy matches an active entry in `config.strategy_variants`,
 *   updates ONLY that variant (never touching primary or sibling variants).
 * - Otherwise applies to the primary strategy fields at the root config level.
 */
export function buildStrategyConfigPatch(currentConfig, targetStrategyLabel, patch) {
  const safePatch = patch && typeof patch === 'object' ? patch : {};
  const label = typeof targetStrategyLabel === 'string' ? targetStrategyLabel.trim() : '';
  const primaryLabel =
    typeof currentConfig?.strategy_label === 'string' && currentConfig.strategy_label.trim()
      ? currentConfig.strategy_label.trim()
      : 'Momentum Strategy';

  const variants = Array.isArray(currentConfig?.strategy_variants) ? currentConfig.strategy_variants : [];
  if (label && label !== primaryLabel) {
    const idx = variants.findIndex(
      (v) => typeof v?.strategy_label === 'string' && v.strategy_label.trim() === label
    );
    if (idx !== -1) {
      const nextVariants = variants.map((v, i) => (i === idx ? { ...v, ...safePatch } : v));
      return {
        patchPayload: { strategy_variants: nextVariants },
        targetKind: 'variant',
        targetLabel: label,
      };
    }
  }

  return {
    patchPayload: { ...safePatch },
    targetKind: !label || label === primaryLabel ? 'primary' : 'draft_fallback',
    targetLabel: label || primaryLabel,
  };
}

function resolveTimestamp(a, b, c, d, e, f) {
  const candidates = [a, b, c, d, e, f];
  for (let i = 0; i < candidates.length; i++) {
    const val = candidates[i];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
    if (typeof val === 'string' && val.length > 0) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

function createAccumulator() {
  return {
    count: 0,
    wins: 0,
    losses: 0,
    scratches: 0,
    netPnl: 0,
    grossProfit: 0,
    grossLoss: 0,
    totalFees: 0,
    sumR: 0,
    hasRiskBasis: false,
  };
}

function pushToAccumulator(acc, t) {
  acc.count++;
  acc.netPnl += t.pnl;
  acc.totalFees += t.fee;
  if (t.pnl > 0) acc.grossProfit += t.pnl;
  else if (t.pnl < 0) acc.grossLoss += -t.pnl;

  if (t.isWin) acc.wins++;
  else if (t.isLoss) acc.losses++;
  else acc.scratches++;

  if (t.hasRiskBasis) {
    acc.sumR += t.exitRr;
    acc.hasRiskBasis = true;
  }
}

function finalizeAccumulator(acc) {
  const count = acc.count;
  if (count === 0) {
    return {
      count: 0,
      wins: 0,
      losses: 0,
      scratches: 0,
      winRate: 0,
      netPnl: 0,
      grossProfit: 0,
      grossLoss: 0,
      totalFees: 0,
      feeDragPct: 0,
      profitFactor: 0,
      avgPnl: 0,
      expectancyR: 0,
    };
  }

  // Conservative win rate excluding scratches from numerator (matches Review Analysis convention)
  const winRate = roundTo((acc.wins / count) * 100, 1);
  const profitFactor =
    acc.grossLoss > 0 ? roundTo(acc.grossProfit / acc.grossLoss, 2) : (acc.grossProfit > 0 ? 99.9 : 0);
  const feeDragPct =
    acc.grossProfit > 0 ? roundTo((acc.totalFees / acc.grossProfit) * 100, 1) : (acc.totalFees > 0 ? 100 : 0);
  const avgPnl = roundTo(acc.netPnl / count, 2);

  let expectancyR = 0;
  if (acc.hasRiskBasis) {
    expectancyR = roundTo(acc.sumR / count, 2);
  } else if (acc.losses > 0 && acc.grossLoss > 0) {
    const avgLossUnit = acc.grossLoss / acc.losses;
    expectancyR = roundTo((acc.netPnl / count) / avgLossUnit, 2);
  }

  return {
    count,
    wins: acc.wins,
    losses: acc.losses,
    scratches: acc.scratches,
    winRate,
    netPnl: roundTo(acc.netPnl, 2),
    grossProfit: roundTo(acc.grossProfit, 2),
    grossLoss: roundTo(acc.grossLoss, 2),
    totalFees: roundTo(acc.totalFees, 2),
    feeDragPct,
    profitFactor,
    avgPnl,
    expectancyR,
  };
}

function normalizeSingleTrade(t, seqIndex) {
  if (!t || t.status === 'OPEN' || t.status === 'ENTRY_FAILED' || t.is_reconciliation) return null;

  const pnl = safeNum(t.pnl, NaN);
  if (!Number.isFinite(pnl)) return null;

  const risk = Math.abs(safeNum(t.initial_risk_usdt ?? t.risk_usdt ?? t.riskAmount, 0));
  const fee = Math.abs(safeNum(t.realized_fee ?? t.commission ?? t.fees ?? 0, 0));
  const rawExitRr = t.exit_rr;
  const hasExplicitRr = rawExitRr !== undefined && rawExitRr !== null && Number.isFinite(Number(rawExitRr));
  const exitRr = hasExplicitRr ? Number(rawExitRr) : risk > 0 ? pnl / risk : 0;
  const hasRiskBasis = risk > 0 || exitRr !== 0;

  const epsilon = Math.max(risk * 0.05, 0.5);
  const entryTs = resolveTimestamp(
    t.entry_ts_ms,
    t.entry_ts,
    t.timestamp_ms,
    t.timestamp,
    t.exit_ts_ms,
    t.exit_ts
  );
  const exitTs = resolveTimestamp(t.exit_ts_ms, t.exit_ts, t.closed_at) || entryTs;

  return {
    strategyLabel: resolveTradeStrategyLabel(t),
    symbol: typeof t.symbol === 'string' && t.symbol ? t.symbol.toUpperCase() : 'UNKNOWN',
    pnl,
    fee,
    exitRr,
    hasRiskBasis,
    isWin: pnl > epsilon,
    isLoss: pnl < -epsilon,
    entryTs,
    exitTs,
    seqIndex,
  };
}

function normalizeClosedTrades(trades) {
  if (!Array.isArray(trades)) return { items: [], timestampedCount: 0 };
  const items = [];
  let timestampedCount = 0;
  let prevEntryTs = -Infinity;
  let isAlreadySorted = true;

  for (let i = 0; i < trades.length; i++) {
    const rec = normalizeSingleTrade(trades[i], i);
    if (!rec) continue;
    if (rec.entryTs > 0) timestampedCount++;
    if (rec.entryTs < prevEntryTs) isAlreadySorted = false;
    prevEntryTs = rec.entryTs;
    items.push(rec);
  }

  // Only incur O(N log N) sort if records arrived out of chronological order
  if (!isAlreadySorted && items.length > 1) {
    items.sort((a, b) => (a.entryTs - b.entryTs) || (a.seqIndex - b.seqIndex));
  }

  return { items, timestampedCount };
}

function runCooldownReplayMetrics(trades, minIntervalMin) {
  const intervalMs = minIntervalMin * 60_000;
  const acc = createAccumulator();
  let lastKeptEntryTs = -Infinity;

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (t.entryTs <= 0 || lastKeptEntryTs === -Infinity || t.entryTs - lastKeptEntryTs >= intervalMs) {
      pushToAccumulator(acc, t);
      if (t.entryTs > 0) lastKeptEntryTs = t.entryTs;
    }
  }
  return finalizeAccumulator(acc);
}

function runWindowCapReplayMetrics(trades, maxPerPeriod, periodMin) {
  const windowMs = periodMin * 60_000;
  const acc = createAccumulator();
  const windowEntryTimes = [];
  let head = 0;

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (t.entryTs <= 0) {
      pushToAccumulator(acc, t);
      continue;
    }
    while (head < windowEntryTimes.length && t.entryTs - windowEntryTimes[head] >= windowMs) {
      head++;
    }
    if (windowEntryTimes.length - head < maxPerPeriod) {
      pushToAccumulator(acc, t);
      windowEntryTimes.push(t.entryTs);
    }
  }
  return finalizeAccumulator(acc);
}

function runSymbolLossCooldownReplayMetrics(trades, cooldownMin) {
  const cooldownMs = cooldownMin * 60_000;
  const acc = createAccumulator();
  const lastLossExitBySymbol = new Map();

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const lastLossTs = lastLossExitBySymbol.get(t.symbol);
    if (lastLossTs !== undefined && t.entryTs > 0 && t.entryTs - lastLossTs < cooldownMs) {
      continue;
    }
    pushToAccumulator(acc, t);
    if (t.isLoss && t.exitTs > 0) {
      lastLossExitBySymbol.set(t.symbol, t.exitTs);
    }
  }
  return finalizeAccumulator(acc);
}

function analyzeNormalizedGroup(normalized, timestampedCount, rrOrHitRateRatio = null, strategyLabel = null) {
  const sampleSize = normalized.length;
  if (sampleSize < MIN_STRATEGY_SELECTIVITY_TRADES) {
    return null;
  }

  const hasTimestamps = timestampedCount >= Math.ceil(sampleSize * 0.6);

  // Single fused O(N) pass for Baseline + 60m Burst Sequence Decay (head pointer, O(1) dequeue)
  const baselineAcc = createAccumulator();
  const burstEarlyAcc = createAccumulator();
  const burstLateAcc = createAccumulator();
  const rolling60m = [];
  let burstHead = 0;

  for (let i = 0; i < sampleSize; i++) {
    const t = normalized[i];
    pushToAccumulator(baselineAcc, t);

    if (hasTimestamps) {
      while (burstHead < rolling60m.length && t.entryTs - rolling60m[burstHead] >= 3_600_000) {
        burstHead++;
      }
      if (rolling60m.length - burstHead >= 2) {
        pushToAccumulator(burstLateAcc, t);
      } else {
        pushToAccumulator(burstEarlyAcc, t);
      }
      if (t.entryTs > 0) rolling60m.push(t.entryTs);
    }
  }

  const baseline = finalizeAccumulator(baselineAcc);
  const burstEarlyMetrics = finalizeAccumulator(burstEarlyAcc);
  const burstLateMetrics = finalizeAccumulator(burstLateAcc);

  // Zero-allocation counterfactual selectivity replays
  const scenarioDefs = hasTimestamps
    ? [
        {
          id: 'cooldown_15m',
          label: '15m Entry Cooldown',
          shortLabel: '15m Spacing',
          category: 'cooldown',
          metrics: runCooldownReplayMetrics(normalized, 15),
          optionalPatch: { min_trade_interval_min: 15 },
          patchSummary: 'min_trade_interval_min = 15m',
        },
        {
          id: 'cooldown_30m',
          label: '30m Entry Cooldown',
          shortLabel: '30m Spacing',
          category: 'cooldown',
          metrics: runCooldownReplayMetrics(normalized, 30),
          optionalPatch: { min_trade_interval_min: 30 },
          patchSummary: 'min_trade_interval_min = 30m',
        },
        {
          id: 'cap_2_60m',
          label: 'Max 2 Trades / 60m',
          shortLabel: '2 / 60m Cap',
          category: 'window_cap',
          metrics: runWindowCapReplayMetrics(normalized, 2, 60),
          optionalPatch: { max_trades_per_period: 2, trades_period_min: 60 },
          patchSummary: 'max_trades_per_period = 2 · trades_period_min = 60m',
        },
        {
          id: 'cap_1_60m',
          label: 'Max 1 Trade / 60m',
          shortLabel: '1 / 60m Cap',
          category: 'window_cap',
          metrics: runWindowCapReplayMetrics(normalized, 1, 60),
          optionalPatch: { max_trades_per_period: 1, trades_period_min: 60 },
          patchSummary: 'max_trades_per_period = 1 · trades_period_min = 60m',
        },
        {
          id: 'symbol_loss_60m',
          label: '60m Same-Symbol Loss Lock',
          shortLabel: '60m Loss Lock',
          category: 'anti_whipsaw',
          metrics: runSymbolLossCooldownReplayMetrics(normalized, 60),
          optionalPatch: { anti_whipsaw_enabled: true, anti_whipsaw_cooldown_min: 60 },
          patchSummary: 'anti_whipsaw_enabled = true · anti_whipsaw_cooldown_min = 60m',
        },
      ]
    : [];

  const minKeptFloor = Math.max(4, Math.ceil(sampleSize * 0.45));
  let bestCounterfactual = null;

  const scenarios = scenarioDefs.map((def) => {
    const m = def.metrics;
    const skippedCount = sampleSize - m.count;
    const pnlDelta = roundTo(m.netPnl - baseline.netPnl, 2);
    const winRateDelta = roundTo(m.winRate - baseline.winRate, 1);
    const expectancyDelta = roundTo(m.expectancyR - baseline.expectancyR, 2);
    const feesSaved = roundTo(Math.max(0, baseline.totalFees - m.totalFees), 2);
    const meetsSampleFloor = m.count >= minKeptFloor;
    const improvedNetPnl = pnlDelta > 1 && meetsSampleFloor;
    const improvedEfficiency =
      meetsSampleFloor &&
      skippedCount > 0 &&
      (pnlDelta > 1 || (pnlDelta >= -Math.abs(baseline.netPnl) * 0.05 && winRateDelta >= 2.5 && expectancyDelta >= 0.05));

    const row = {
      id: def.id,
      label: def.label,
      shortLabel: def.shortLabel,
      category: def.category,
      keptCount: m.count,
      skippedCount,
      reductionPct: roundTo((skippedCount / sampleSize) * 100, 0),
      winRate: m.winRate,
      winRateDelta,
      netPnl: m.netPnl,
      pnlDelta,
      expectancyR: m.expectancyR,
      expectancyDelta,
      profitFactor: m.profitFactor,
      feesSaved,
      meetsSampleFloor,
      improvedNetPnl,
      improvedEfficiency,
      optionalPatch: def.optionalPatch,
      patchSummary: def.patchSummary,
    };

    if (skippedCount > 0 && meetsSampleFloor) {
      if (
        !bestCounterfactual ||
        row.pnlDelta > bestCounterfactual.pnlDelta ||
        (row.pnlDelta === bestCounterfactual.pnlDelta && row.expectancyDelta > bestCounterfactual.expectancyDelta) ||
        (row.pnlDelta === bestCounterfactual.pnlDelta &&
          row.expectancyDelta === bestCounterfactual.expectancyDelta &&
          row.winRateDelta > bestCounterfactual.winRateDelta)
      ) {
        bestCounterfactual = row;
      }
    }

    return row;
  });

  const hitRateRatio =
    typeof rrOrHitRateRatio === 'number'
      ? safeNum(rrOrHitRateRatio, 1.0)
      : safeNum(rrOrHitRateRatio?.hitRateRatio, 1.0);
  const confidence = sampleSize >= 30 ? 'HIGH' : sampleSize >= 15 ? 'MODERATE' : 'PRELIMINARY';

  const hasOvertradingWarning =
    baseline.feeDragPct >= SELECTIVITY_TARGETS.feeDragWarnPct ||
    baseline.expectancyR < SELECTIVITY_TARGETS.expectancyRWeak ||
    baseline.profitFactor < SELECTIVITY_TARGETS.profitFactorWarn;

  const hasScalingHeadroom =
    baseline.expectancyR >= SELECTIVITY_TARGETS.expectancyRHigh &&
    baseline.profitFactor >= SELECTIVITY_TARGETS.profitFactorHigh &&
    baseline.feeDragPct < SELECTIVITY_TARGETS.feeDragGoodPct &&
    (!bestCounterfactual || bestCounterfactual.pnlDelta <= 1);

  let status = 'BALANCED_EFFICIENCY';
  let headline = 'Trade Volume & Efficiency Are Balanced';
  let summary = '';
  let rationale = '';
  let recommendedScenario = null;

  if (bestCounterfactual && bestCounterfactual.improvedNetPnl) {
    status = 'TIGHTEN_FREQUENCY';
    headline = 'Fewer, More Selective Trades Outperformed';
    recommendedScenario = bestCounterfactual;
    const pnlSign = bestCounterfactual.pnlDelta >= 0 ? '+' : '';
    const wrSign = bestCounterfactual.winRateDelta >= 0 ? '+' : '';
    summary = `Skipping ${bestCounterfactual.skippedCount} rapid trades via ${bestCounterfactual.label} lifted historical PnL by ${pnlSign}$${bestCounterfactual.pnlDelta.toFixed(2)} and win rate by ${wrSign}${bestCounterfactual.winRateDelta.toFixed(1)}% (saving $${bestCounterfactual.feesSaved.toFixed(2)} in fees).`;
    rationale =
      burstLateMetrics.count >= 3 && burstLateMetrics.expectancyR < burstEarlyMetrics.expectancyR
        ? `3rd+ burst entries averaged ${burstLateMetrics.expectancyR.toFixed(2)}R vs ${burstEarlyMetrics.expectancyR.toFixed(2)}R on initial setups — spacing entries cuts low-quality churn.`
        : 'Optional: apply this spacing cap to this strategy draft config if you prefer higher per-trade efficiency over raw trade count.';
  } else if (hasOvertradingWarning) {
    status = 'TIGHTEN_FREQUENCY';
    headline = 'Profit-per-Trade Efficiency Below Target';
    recommendedScenario = bestCounterfactual || null;
    summary = `Current expectancy is ${baseline.expectancyR >= 0 ? '+' : ''}${baseline.expectancyR.toFixed(2)}R/trade (target ≥ +0.15R) with ${baseline.feeDragPct.toFixed(1)}% fee drag and ${baseline.profitFactor.toFixed(2)} PF across ${sampleSize} trades.`;
    rationale =
      bestCounterfactual
        ? `Tighter spacing (${bestCounterfactual.label}) cuts ${bestCounterfactual.skippedCount} trades and saves $${bestCounterfactual.feesSaved.toFixed(2)} in fees — review entry filters or cooldowns before increasing volume.`
        : 'Consider tightening entry filters or increasing cooldown intervals so marginal setups and fees stop diluting winners.';
  } else if (hasScalingHeadroom) {
    status = 'ROOM_TO_SCALE';
    headline = 'High Efficiency — Room to Test More Volume';
    summary = `Strong per-trade edge (+${baseline.expectancyR.toFixed(2)}R/trade, ${baseline.profitFactor.toFixed(2)} PF, ${baseline.feeDragPct.toFixed(1)}% fee drag) and full trade volume outperformed every stricter cooldown filter.`;
    rationale =
      hitRateRatio >= 1.15
        ? `Hit Rate Ratio is expanding (${hitRateRatio.toFixed(2)}x ≥ 1.15x). Check rejected candidates in Decision Logs / Paper mode before loosening frequency caps.`
        : 'Note: closed trades alone cannot prove higher volume adds net profit — audit skipped/blocked setups in Paper mode before loosening caps.';
  } else {
    status = 'BALANCED_EFFICIENCY';
    headline = 'Trade Frequency & Selectivity Look Healthy';
    summary = `Baseline (${sampleSize} trades, ${baseline.expectancyR >= 0 ? '+' : ''}${baseline.expectancyR.toFixed(2)}R/trade, ${baseline.profitFactor.toFixed(2)} PF, ${baseline.feeDragPct.toFixed(1)}% fee drag) outperformed or matched stricter cooldown replays.`;
    rationale =
      'No evidence of rapid-reentry churn degrading returns. Keep current frequency limits and re-check after 20+ new trades.';
  }

  return {
    strategyLabel,
    sampleSize,
    confidence,
    hasTimestamps,
    status,
    headline,
    summary,
    rationale,
    baseline,
    burstDecay: {
      earlyCount: burstEarlyMetrics.count,
      earlyWinRate: burstEarlyMetrics.winRate,
      earlyExpectancyR: burstEarlyMetrics.expectancyR,
      lateCount: burstLateMetrics.count,
      lateWinRate: burstLateMetrics.winRate,
      lateExpectancyR: burstLateMetrics.expectancyR,
    },
    scenarios,
    bestCounterfactual,
    recommendedScenario,
    hitRateRatio,
  };
}

/**
 * Evaluates trade-count vs. profit efficiency and runs counterfactual replays
 * ("what if fewer trades?") on a single stream of closed trades.
 */
export function analyzeTradeSelectivity(trades, rrOrHitRateRatio = null, strategyLabel = null) {
  const { items, timestampedCount } = normalizeClosedTrades(trades);
  return analyzeNormalizedGroup(items, timestampedCount, rrOrHitRateRatio, strategyLabel);
}

/**
 * Evaluates trade selectivity & counterfactual replays strictly PER STRATEGY
 * in a single O(N) grouping pass so cooldown windows on one strategy never
 * falsely filter trades belonging to a different strategy.
 */
export function analyzeTradeSelectivityByStrategy(trades, rrOrHitRateRatio = null) {
  if (!Array.isArray(trades) || trades.length === 0) return null;

  const groups = new Map();
  let totalClosedTrades = 0;

  for (let i = 0; i < trades.length; i++) {
    const rec = normalizeSingleTrade(trades[i], i);
    if (!rec) continue;
    totalClosedTrades++;

    let bucket = groups.get(rec.strategyLabel);
    if (!bucket) {
      bucket = {
        label: rec.strategyLabel,
        items: [],
        timestampedCount: 0,
        prevEntryTs: -Infinity,
        isAlreadySorted: true,
      };
      groups.set(rec.strategyLabel, bucket);
    }

    if (rec.entryTs > 0) bucket.timestampedCount++;
    if (rec.entryTs < bucket.prevEntryTs) bucket.isAlreadySorted = false;
    bucket.prevEntryTs = rec.entryTs;
    bucket.items.push(rec);
  }

  if (totalClosedTrades === 0) return null;

  const strategies = [];
  const underSampledStrategies = [];

  for (const bucket of groups.values()) {
    if (bucket.items.length < MIN_STRATEGY_SELECTIVITY_TRADES) {
      underSampledStrategies.push({
        strategyLabel: bucket.label,
        tradeCount: bucket.items.length,
        neededCount: MIN_STRATEGY_SELECTIVITY_TRADES - bucket.items.length,
      });
      continue;
    }

    if (!bucket.isAlreadySorted && bucket.items.length > 1) {
      bucket.items.sort((a, b) => (a.entryTs - b.entryTs) || (a.seqIndex - b.seqIndex));
    }

    const analysis = analyzeNormalizedGroup(
      bucket.items,
      bucket.timestampedCount,
      rrOrHitRateRatio,
      bucket.label
    );
    if (analysis) {
      strategies.push(analysis);
    }
  }

  if (strategies.length === 0 && underSampledStrategies.length === 0) {
    return null;
  }

  // Sort eligible strategies: actionable TIGHTEN_FREQUENCY first (largest counterfactual gain),
  // then ROOM_TO_SCALE, then BALANCED_EFFICIENCY, then largest sample size.
  strategies.sort((a, b) => {
    const pa = STATUS_PRIORITY[a.status] ?? 9;
    const pb = STATUS_PRIORITY[b.status] ?? 9;
    if (pa !== pb) return pa - pb;
    const da = a.bestCounterfactual?.pnlDelta ?? -Infinity;
    const db = b.bestCounterfactual?.pnlDelta ?? -Infinity;
    if (a.status === 'TIGHTEN_FREQUENCY' && db !== da) return db - da;
    return b.sampleSize - a.sampleSize;
  });

  underSampledStrategies.sort((a, b) => b.tradeCount - a.tradeCount);

  return {
    strategies,
    underSampledStrategies,
    totalClosedTrades,
    defaultStrategyLabel: strategies.length > 0 ? strategies[0].strategyLabel : null,
  };
}
