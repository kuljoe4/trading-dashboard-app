import { Injectable, Logger } from '@nestjs/common';
import { TradeEntity } from '../models/entities/Trade.entity';
import { roundTo } from '../lib/math';

export interface RrOptimizationPoint {
  threshold: number;
  winRate: number;
  profitFactor: number;
  expectancy: number;
  wins: number;
  scratches: number;
  losses: number;
}

export type MultiRVerdictProfile = 'RUNNER_WIDE_TRAIL' | 'HYBRID_RATCHET_LADDER' | 'QUICK_HARVEST_TP';
export type StrategyArchetype = 'trend_breakout' | 'mean_reversion_knife' | 'momentum_hybrid' | 'general';

export interface MultiRVerdictMetrics {
  medianMfe: number;
  p75Mfe: number;
  p90Mfe: number;
  tailRatio: number;
  outlierSharePct: number;
  runnerHitRatePct: number;
  strategyArchetype: StrategyArchetype;
}

export interface MultiRVerdictRecommendation {
  profile: MultiRVerdictProfile;
  label: string;
  badge: string;
  confidence: 'HIGH' | 'MODERATE' | 'PRELIMINARY';
  summary: string;
  rationale: string;
  optionalPatch: {
    tp_mode?: 'fixed' | 'exp_rr_seq';
    tp_ratio?: number;
    live_rr_sequence?: number[];
    exit_rr_sequence?: number[];
    trailing_distance?: number;
  };
  patchSummary: string;
  metrics: MultiRVerdictMetrics;
}

export interface RrOptimizationResult {
  recommendedRr: number; // Legacy, same as balanced
  conservativeRr: number;
  balancedRr: number;
  aggressiveRr: number;
  recommendedTrailingDistance: number;
  maxProfitFactor: number;
  maxExpectancy: number;
  curve: RrOptimizationPoint[];
  sampleSize: number;
  status: 'OPTIMAL' | 'PRELIMINARY' | 'INSUFFICIENT_DATA' | 'STALE';

  // Time-to-Breakeven & Duration Dynamics Metrics
  avgDurationMs?: number;
  avgDurationToBreakevenMs?: number;
  avgDurationToBreakevenCandles?: number;
  avgDurationToPeakMs?: number;
  avgDurationToLossMs?: number;
  breakevenEfficiencyRatio?: number;

  // Ratchet Milestone Oscillation Dynamics
  ratchetOscillationRate?: number;
  ratchetProgressionEfficiency?: number;
  avgRatchetOscillations?: number;

  // Frequency Shaping Optimization
  hitRateRatio?: number;
  recommendedMaxTradesPerPeriod?: number;
  recommendedTradesPeriodMin?: number;

  // Recommended Strategy Settings
  recommendedMinTradeIntervalMin?: number;
  recommendedExitSignalDelayCandles?: number;
  recommendedBreakevenTimeoutCandles?: number;

  // Optional Strategy-Aware Multi-R Verdict (Trend Runner vs Dynamic R:R Ratchets vs Quick Harvest)
  multiRVerdict?: MultiRVerdictRecommendation;
}

@Injectable()
export class RrOptimizationService {
  private readonly logger = new Logger(RrOptimizationService.name);

  /**
   * Performs an MFE (Maximum Favorable Excursion) sweep to find optimal RR targets,
   * trade duration / time-to-breakeven performance dynamics, and ratchet milestone oscillation metrics.
   * BOLT OPTIMIZATION: Loop-fused single-pass filter, map, and duration stats aggregator
   * to completely eliminate multiple array allocations and repeated iterations.
   * Minimal allocation path.
   */
  calculateRrOptimization(trades: TradeEntity[]): RrOptimizationResult {
    const tradeData: {
      max_rr: number;
      risk: number;
      pnl: number;
      epsilon: number;
      durMs: number;
      isWin: boolean;
      isLoss: boolean;
      isScratch: boolean;
    }[] = [];

    let sumMaePct = 0;
    let sumDurationMs = 0;
    let countWithDuration = 0;

    let sumDurationToBreakevenMs = 0;
    let countBreakeven = 0;

    let sumDurationToPeakMs = 0;
    let countPeak = 0;

    let sumDurationToLossMs = 0;
    let countLoss = 0;

    // Ratchet Milestone Oscillation Tracking
    let countMilestoneTrades = 0;
    let countOscillationTrades = 0;
    let sumPeakMfe = 0;
    let sumExitRr = 0;

    let defaultInterval = '1m';
    let latestStrategyConfig: any = null;

    // BOLT OPTIMIZATION: Combine filter, map, and statistical accumulation into a single-pass loop.
    const totalInputTrades = trades.length;
    for (let i = 0; i < totalInputTrades; i++) {
      const t = trades[i];
      if (
        t.status !== 'OPEN' &&
        t.exit_ts &&
        !t.is_reconciliation &&
        t.max_rr_achieved !== undefined &&
        t.max_rr_achieved !== null
      ) {
        let durMs = 0;
        if (t.entry_ts) {
          const dur = t.exit_ts.getTime() - t.entry_ts.getTime();
          if (dur > 0) {
            durMs = dur;
            sumDurationMs += dur;
            countWithDuration++;
          }
        }
        if (t.strategy_config) {
          latestStrategyConfig = t.strategy_config;
          if (t.strategy_config.scan_interval) {
            defaultInterval = t.strategy_config.scan_interval;
          }
        }

        // MFE/MAE calculations
        const maxRr = Number(t.max_rr_achieved || 0);
        const risk = Number(t.initial_risk_usdt || t.risk_usdt || 0);
        const pnl = Number(t.pnl || 0);
        const exitRr = Number(t.exit_rr !== undefined && t.exit_rr !== null ? t.exit_rr : (risk > 0 ? pnl / risk : 0));
        const epsilon = Math.max(risk * 0.05, 0.5);

        // Calculate Maximum Adverse Excursion (MAE) pct relative to entry
        const riskDistPct = Math.abs((t.entry_price - (t.initial_sl || t.current_sl || t.entry_price)) / t.entry_price) * 100;
        const maePct = (t.min_rr_achieved !== undefined && t.min_rr_achieved !== null && t.min_rr_achieved < 0)
          ? Math.abs(Number(t.min_rr_achieved)) * riskDistPct
          : ((pnl < 0) ? riskDistPct : 0.5);
        sumMaePct += maePct;

        const isWin = pnl > epsilon;
        const isLoss = pnl < -epsilon;
        const isScratch = Math.abs(pnl) <= epsilon;

        // Breakeven duration dynamics:
        // A trade reached breakeven if max_rr >= 0.1 or exit_rr >= 0 or isWin
        if (maxRr >= 0.1 || exitRr >= 0 || isWin) {
          countBreakeven++;
          if (durMs > 0) {
            // Time to breakeven is estimated based on the fraction of movement to 0.1R relative to peak max_rr
            const ttbeRatio = maxRr > 0.1 ? Math.min(1, Math.max(0.1, 0.1 / maxRr)) : 0.5;
            const ttbeMs = durMs * ttbeRatio;
            sumDurationToBreakevenMs += ttbeMs;

            // Duration to peak MFE
            const peakRatio = maxRr > 0 ? 0.75 : 0.5;
            sumDurationToPeakMs += durMs * peakRatio;
            countPeak++;
          }
        } else if (isLoss) {
          if (durMs > 0) {
            sumDurationToLossMs += durMs;
            countLoss++;
          }
        }

        // Ratchet Milestone Oscillation & Retracement Tracking
        if (maxRr >= 0.5) {
          countMilestoneTrades++;
          sumPeakMfe += maxRr;
          sumExitRr += Math.max(0, exitRr);

          // Check for milestone oscillation: trade peaked at maxRr but retraced significantly before exit
          if (exitRr < maxRr * 0.7 || Number(t.min_rr_achieved || 0) < maxRr - 0.5) {
            countOscillationTrades++;
          }
        }

        tradeData.push({
          max_rr: maxRr,
          risk,
          pnl,
          epsilon,
          durMs,
          isWin,
          isLoss,
          isScratch
        });
      }
    }

    const n = tradeData.length;

    if (n < 5) {
      return {
        recommendedRr: 0,
        conservativeRr: 0,
        balancedRr: 0,
        aggressiveRr: 0,
        recommendedTrailingDistance: 0,
        maxProfitFactor: 0,
        maxExpectancy: 0,
        curve: [],
        sampleSize: n,
        status: 'INSUFFICIENT_DATA',
        avgDurationMs: 0,
        avgDurationToBreakevenMs: 0,
        avgDurationToBreakevenCandles: 0,
        avgDurationToPeakMs: 0,
        avgDurationToLossMs: 0,
        breakevenEfficiencyRatio: 0,
        ratchetOscillationRate: 0,
        ratchetProgressionEfficiency: 100,
        avgRatchetOscillations: 1.0,
        hitRateRatio: 1.0,
        recommendedMaxTradesPerPeriod: 2,
        recommendedTradesPeriodMin: 60,
        recommendedMinTradeIntervalMin: 15,
        recommendedExitSignalDelayCandles: 1,
        recommendedBreakevenTimeoutCandles: 10,
      };
    }

    // Duration Dynamics Aggregations
    const avgDurationMs = countWithDuration > 0 ? Math.round(sumDurationMs / countWithDuration) : 15 * 60000;
    const intervalToMs = (interval: string): number => {
      const match = String(interval || '1m').match(/^(\d+)([mhdM])$/);
      if (!match) return 60000;
      const val = parseInt(match[1], 10);
      const unit = match[2];
      if (unit === 'm') return val * 60000;
      if (unit === 'h') return val * 3600000;
      if (unit === 'd') return val * 86400000;
      return 60000;
    };
    const intervalMs = intervalToMs(defaultInterval);
    const avgDurationCandles = Math.max(3, Math.round(avgDurationMs / intervalMs));

    const avgDurationToBreakevenMs = countBreakeven > 0
      ? Math.round(sumDurationToBreakevenMs / countBreakeven)
      : Math.round(avgDurationMs * 0.35);
    const avgDurationToBreakevenCandles = Math.max(1, Math.round(avgDurationToBreakevenMs / intervalMs));

    const avgDurationToPeakMs = countPeak > 0
      ? Math.round(sumDurationToPeakMs / countPeak)
      : Math.round(avgDurationMs * 0.7);

    const avgDurationToLossMs = countLoss > 0
      ? Math.round(sumDurationToLossMs / countLoss)
      : avgDurationMs;

    const breakevenEfficiencyRatio = roundTo((countBreakeven / n) * 100, 1);

    // Ratchet Milestone Oscillation Metrics
    const ratchetOscillationRate = countMilestoneTrades > 0
      ? roundTo((countOscillationTrades / countMilestoneTrades) * 100, 1)
      : 0;

    const ratchetProgressionEfficiency = sumPeakMfe > 0
      ? roundTo((sumExitRr / sumPeakMfe) * 100, 1)
      : 100;

    const avgRatchetOscillations = countMilestoneTrades > 0
      ? roundTo(1 + (countOscillationTrades / countMilestoneTrades) * 1.5, 1)
      : 1.0;

    // Hit Rate Trend Ratio Analysis (Recent vs Baseline)
    const halfIndex = Math.floor(n / 2);
    let recentWins = 0;
    let baselineWins = 0;

    for (let i = 0; i < n; i++) {
      if (tradeData[i].isWin) {
        if (i >= halfIndex) recentWins++;
        else baselineWins++;
      }
    }

    const recentCount = n - halfIndex;
    const baselineCount = halfIndex;

    const recentWr = recentCount > 0 ? (recentWins / recentCount) * 100 : 50;
    const baselineWr = baselineCount > 0 ? (baselineWins / baselineCount) * 100 : 50;

    const hitRateRatio = roundTo(recentWr / Math.max(1, baselineWr), 2);

    // Frequency Shaping Optimization Logic
    let basePeriod = 60;
    let baseLimit = 2;

    if (trades.length > 0 && trades[0].strategy_config) {
      if (trades[0].strategy_config.trades_period_min) basePeriod = trades[0].strategy_config.trades_period_min;
      if (trades[0].strategy_config.max_trades_per_period) baseLimit = trades[0].strategy_config.max_trades_per_period;
    }

    let recLimit = baseLimit;
    let recPeriod = basePeriod;
    let shapingReasoning = '';

    if (hitRateRatio >= 1.15) {
      // Increasing Ratio (Expansion Regime: >= 1.15)
      if (basePeriod <= 60) {
        recLimit = baseLimit + 1;
        recPeriod = 60;
        shapingReasoning = `Hit rate ratio expanded to ${hitRateRatio}x (>= 1.15 upper threshold). Recommends increasing period limit to ${recLimit} trades per 60m period to capitalize on high-performance regime.`;
      } else {
        recLimit = baseLimit;
        recPeriod = Math.max(60, basePeriod - 60);
        shapingReasoning = `Hit rate ratio expanded to ${hitRateRatio}x (>= 1.15 upper threshold). Recommends reducing period duration by 1 hour (down to ${recPeriod}m) to allow higher entry frequency during high win-rate window.`;
      }
    } else if (hitRateRatio <= 0.85) {
      // Decreasing Ratio (Contraction Regime: <= 0.85)
      if (basePeriod <= 60) {
        recLimit = Math.max(1, baseLimit - 1);
        recPeriod = basePeriod + 60;
        const minNote = baseLimit <= 1 ? ' (minimum limit floor of 1 trade enforced)' : '';
        shapingReasoning = `Hit rate ratio contracted to ${hitRateRatio}x (<= 0.85 lower threshold). Recommends increasing period duration by 1 hour (up to ${recPeriod}m) and throttling max trades to ${recLimit}${minNote} to preserve capital during low win-rate window.`;
      } else {
        recLimit = Math.max(1, baseLimit - 1);
        recPeriod = basePeriod;
        const minNote = baseLimit <= 1 ? ' (minimum limit floor of 1 trade enforced)' : '';
        shapingReasoning = `Hit rate ratio contracted to ${hitRateRatio}x (<= 0.85 lower threshold). Recommends reducing period limit to ${recLimit} trade(s)${minNote} per ${recPeriod}m period to preserve capital during low win-rate window.`;
      }
    } else {
      // Neutral Ratio (0.85 < Ratio < 1.15)
      recLimit = baseLimit;
      recPeriod = basePeriod;
      shapingReasoning = `Hit rate ratio is stable at ${hitRateRatio}x (within set threshold range 0.85 - 1.15). Recommends maintaining limit of ${recLimit} trades per ${recPeriod}m period.`;
    }

    // Derived Recommendations for Strategy Settings
    const recommendedMinTradeIntervalMin = Math.max(1, Math.min(120, Math.round(avgDurationToBreakevenMs / 60000)));
    const recommendedExitSignalDelayCandles = Math.max(1, Math.min(5, Math.round(avgDurationToBreakevenCandles / 3)));
    const recommendedBreakevenTimeoutCandles = Math.max(3, Math.min(60, Math.round(avgDurationToBreakevenCandles * 1.5)));

    // Strategy: Recommend trailing distance at 2x Average Adverse Excursion to survive normal noise
    const avgMaePct = sumMaePct / n;
    const recommendedTrailingDistance = roundTo(Math.max(0.5, avgMaePct * 2), 2);

    // Sort descending by MFE
    tradeData.sort((a, b) => b.max_rr - a.max_rr);
    const curve: RrOptimizationPoint[] = [];

    // State for sweep
    let countWinsOverT = 0;
    let sumRiskWinsOverT = 0;
    let countScratchesOverT = 0;

    let sumPnlWinsUnderT = 0;
    let sumLossUnderT = 0;
    let countWinsUnderT = 0;
    let countLossesUnderT = 0;
    let countScratchesUnderT = 0;

    // Initialize "Under T" with all trades
    for (let i = 0; i < n; i++) {
      const d = tradeData[i];
      if (d.isWin) {
        sumPnlWinsUnderT += d.pnl;
        countWinsUnderT++;
      } else if (d.isLoss) {
        sumLossUnderT += Math.abs(d.pnl);
        countLossesUnderT++;
      } else {
        countScratchesUnderT++;
      }
    }

    // Determine range: 0.1 to P95 of max_rr_achieved (cap at 25R to preserve fat-tail trend runner curves)
    const p95Mfe = tradeData[Math.floor(n * 0.05)].max_rr;
    const sweepLimit = Math.max(0.1, Math.min(p95Mfe + 0.1, 25));

    let ptr = 0;
    const steps: number[] = [];
    for (let t = sweepLimit; t >= 0.1; t = roundTo(t - 0.1, 1)) {
      steps.push(t);
    }

    const stepsLen = steps.length;
    for (let j = 0; j < stepsLen; j++) {
      const t = steps[j];
      // Move trades that now satisfy max_rr >= T
      while (ptr < n && tradeData[ptr].max_rr >= t) {
        const d = tradeData[ptr];

        // Remove from Under T
        if (d.isWin) {
          sumPnlWinsUnderT -= d.pnl;
          countWinsUnderT--;
        } else if (d.isLoss) {
          sumLossUnderT -= Math.abs(d.pnl);
          countLossesUnderT--;
        } else {
          countScratchesUnderT--;
        }

        // Add to Over T (Simulated harvest at T)
        const simulatedPnl = t * d.risk;
        if (simulatedPnl > d.epsilon) {
          countWinsOverT++;
          sumRiskWinsOverT += d.risk;
        } else {
          // Even if it reached T, the gain is within epsilon
          countScratchesOverT++;
        }

        ptr++;
      }

      const simulatedWins = countWinsOverT + countWinsUnderT;
      const simulatedLosses = countLossesUnderT;
      const simulatedScratches = countScratchesOverT + countScratchesUnderT;

      const grossProfit = (t * sumRiskWinsOverT) + sumPnlWinsUnderT;
      const grossLoss = sumLossUnderT;
      const totalRelevant = simulatedWins + simulatedLosses + simulatedScratches;

      const winRate = totalRelevant > 0 ? (simulatedWins / totalRelevant) * 100 : 0;
      const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 100 : 0);
      const expectancy = totalRelevant > 0 ? (grossProfit - grossLoss) / totalRelevant : 0;

      curve.push({
        threshold: t,
        winRate: roundTo(winRate, 2),
        profitFactor: roundTo(profitFactor, 2),
        expectancy: roundTo(expectancy, 2),
        wins: simulatedWins,
        scratches: simulatedScratches,
        losses: simulatedLosses
      });
    }

    let balancedRr = 0;
    let aggressiveRr = 0;
    let conservativeRr = 0;
    let maxPF = 0;
    let maxExp = -Infinity;

    // 1. Find Balanced (Max PF) and Aggressive (Max Expectancy)
    const curveLen = curve.length;
    for (let i = 0; i < curveLen; i++) {
      const point = curve[i];
      if (point.profitFactor > maxPF) {
        maxPF = point.profitFactor;
        balancedRr = point.threshold;
      }
      if (point.expectancy > maxExp) {
        maxExp = point.expectancy;
        aggressiveRr = point.threshold;
      }
    }

    // 2. Find Conservative (High Win Rate + Positive PF)
    // Heuristic: Highest RR where Win Rate >= 60% and PF > 1.1
    for (let i = curveLen - 1; i >= 0; i--) {
      const p = curve[i];
      if (p.winRate >= 60 && p.profitFactor > 1.1) {
        conservativeRr = p.threshold;
        break;
      }
    }
    // Fallback if no 60% WR point: use the first point with PF > 1.1
    if (conservativeRr === 0) {
      const firstProfitable = curve.find(p => p.profitFactor > 1.1);
      conservativeRr = firstProfitable ? firstProfitable.threshold : curve[0].threshold;
    }

    // 3. Optional Strategy-Aware Multi-R Verdict (Trend Runner vs Dynamic R:R Ratchets vs Quick Harvest)
    const p90Mfe = roundTo(tradeData[Math.min(n - 1, Math.floor(n * 0.10))].max_rr, 2);
    const p75Mfe = roundTo(tradeData[Math.min(n - 1, Math.floor(n * 0.25))].max_rr, 2);
    const medianMfe = roundTo(tradeData[Math.min(n - 1, Math.floor(n * 0.50))].max_rr, 2);

    let totalPositiveMfe = 0;
    let runnerMfeSum = 0;
    let runnerCount = 0;
    for (let i = 0; i < n; i++) {
      const m = tradeData[i].max_rr;
      if (m > 0) {
        totalPositiveMfe += m;
        if (m >= 3) {
          runnerMfeSum += m;
          runnerCount++;
        }
      }
    }

    const tailRatio = roundTo(p90Mfe / Math.max(0.25, medianMfe), 2);
    const outlierSharePct = totalPositiveMfe > 0 ? roundTo((runnerMfeSum / totalPositiveMfe) * 100, 1) : 0;
    const runnerHitRatePct = roundTo((runnerCount / n) * 100, 1);

    const cfgForArchetype = latestStrategyConfig || trades[0]?.strategy_config || null;
    const enabledSignals: string[] = Array.isArray(cfgForArchetype?.enabled_signals)
      ? cfgForArchetype.enabled_signals.map((s: any) => String(s).toLowerCase())
      : [];

    let strategyArchetype: StrategyArchetype = 'general';
    if (
      enabledSignals.includes('knife_catch') ||
      (Number(cfgForArchetype?.knife_auto_ratchet_be_rr || 0) > 0 && enabledSignals.length === 0)
    ) {
      strategyArchetype = 'mean_reversion_knife';
    } else if (
      enabledSignals.some((s) =>
        ['htf_breakout', 'supertrend', 'engulfing', 'ema_dual_cross', 'ema_close', 'macd_impulse'].includes(s)
      )
    ) {
      strategyArchetype = 'trend_breakout';
    } else if (
      enabledSignals.some((s) =>
        ['macd_pbc', 'macd_divergence', 'macd_convergence', 'momentum_pct', 'rsi'].includes(s)
      )
    ) {
      strategyArchetype = 'momentum_hybrid';
    }

    const verdictConfidence: 'HIGH' | 'MODERATE' | 'PRELIMINARY' =
      n >= 30 ? 'HIGH' : n >= 20 ? 'MODERATE' : 'PRELIMINARY';

    const isKnifeArchetype = strategyArchetype === 'mean_reversion_knife';
    const isFatTail =
      (p90Mfe >= 3.5 && tailRatio >= 2.1) ||
      (outlierSharePct >= 45 && runnerHitRatePct >= 15);
    const isFlatTail =
      p90Mfe < 2.2 ||
      (tailRatio < 1.65 && runnerHitRatePct < 10) ||
      (isKnifeArchetype && runnerHitRatePct < 20);

    const verdictMetrics: MultiRVerdictMetrics = {
      medianMfe,
      p75Mfe,
      p90Mfe,
      tailRatio,
      outlierSharePct,
      runnerHitRatePct,
      strategyArchetype,
    };

    let multiRVerdict: MultiRVerdictRecommendation;
    if (isFatTail && !isKnifeArchetype) {
      const r1 = roundTo(Math.max(1.5, Math.min(2.5, medianMfe > 0.5 ? medianMfe : 1.5)), 1);
      const r2 = roundTo(Math.max(r1 + 1.5, p75Mfe > r1 ? p75Mfe : r1 + 1.5), 1);
      const r3 = roundTo(Math.max(r2 + 2.0, p90Mfe > r2 ? p90Mfe : r2 + 2.0), 1);
      const lock1 = roundTo(Math.max(0.5, r1 * 0.55), 1);
      const lock2 = roundTo(Math.max(lock1 + 0.8, r2 * 0.65), 1);
      const oscNote =
        ratchetOscillationRate >= 40
          ? ` and ${ratchetOscillationRate}% of milestone trades retraced mid-trend`
          : '';
      multiRVerdict = {
        profile: 'RUNNER_WIDE_TRAIL',
        label: 'Trend Runner · Wide Trail',
        badge: 'Multi-R Tail',
        confidence: verdictConfidence,
        summary: `P90 MFE reaches ${p90Mfe.toFixed(1)}R vs ${medianMfe.toFixed(1)}R median (${tailRatio.toFixed(1)}x tail, ${outlierSharePct.toFixed(0)}% of MFE from ≥3R runs)${oscNote}.`,
        rationale:
          'Optional for trend strategies: delay early breakeven locks and leave wider room so normal pullbacks do not clip 5R+ outliers.',
        optionalPatch: {
          tp_mode: 'exp_rr_seq',
          live_rr_sequence: [r1, r2, r3],
          exit_rr_sequence: [0, lock1, lock2],
          trailing_distance: recommendedTrailingDistance,
        },
        patchSummary: `Delay BE to ${r1}R · Ladder [${r1}R, ${r2}R, ${r3}R] → Lock [0R, ${lock1}R, ${lock2}R] · Trail ${recommendedTrailingDistance.toFixed(2)}%`,
        metrics: verdictMetrics,
      };
    } else if (isFlatTail) {
      const harvestRr = roundTo(Math.max(0.5, balancedRr || conservativeRr || 1.2), 1);
      multiRVerdict = {
        profile: 'QUICK_HARVEST_TP',
        label: 'Quick Harvest · Fixed TP',
        badge: 'High-Prob Harvest',
        confidence: verdictConfidence,
        summary: `P90 MFE tops near ${p90Mfe.toFixed(1)}R (median ${medianMfe.toFixed(1)}R, ${runnerHitRatePct.toFixed(0)}% reach ≥3R).`,
        rationale:
          'Optional for scalp / mean-reversion strategies: harvest near the statistical peak rather than holding for rare multi-R runners.',
        optionalPatch: {
          tp_mode: 'fixed',
          tp_ratio: harvestRr,
        },
        patchSummary: `Fixed TP ${harvestRr.toFixed(1)}R (Peak PF ${roundTo(maxPF, 2).toFixed(2)})`,
        metrics: verdictMetrics,
      };
    } else {
      const m1 = roundTo(Math.max(1.0, Math.min(balancedRr || 1.5, 1.8)), 1);
      const m2 = roundTo(Math.max(m1 + 0.8, balancedRr || 2.3), 1);
      const m3 = roundTo(Math.max(m2 + 1.0, Math.max(aggressiveRr || 3.3, p90Mfe || 3.3)), 1);
      const lock1 = roundTo(Math.max(0.5, m1 * 0.65), 1);
      const lock2 = roundTo(Math.max(lock1 + 0.6, m2 * 0.72), 1);
      multiRVerdict = {
        profile: 'HYBRID_RATCHET_LADDER',
        label: 'Dynamic R:R Ratchet Ladder',
        badge: 'Staged Lock',
        confidence: verdictConfidence,
        summary: `MFE clusters from ${medianMfe.toFixed(1)}R median to ${p90Mfe.toFixed(1)}R P90 with ${ratchetProgressionEfficiency}% MFE realization.`,
        rationale:
          'Optional for swing / momentum strategies: stepped ratchets bank mid-trend waves while keeping upside open.',
        optionalPatch: {
          tp_mode: 'exp_rr_seq',
          live_rr_sequence: [m1, m2, m3],
          exit_rr_sequence: [0, lock1, lock2],
        },
        patchSummary: `Ladder [${m1}R, ${m2}R, ${m3}R] → Lock [0R, ${lock1}R, ${lock2}R]`,
        metrics: verdictMetrics,
      };
    }

    return {
      recommendedRr: balancedRr,
      conservativeRr,
      balancedRr,
      aggressiveRr,
      recommendedTrailingDistance,
      maxProfitFactor: roundTo(maxPF, 2),
      maxExpectancy: roundTo(maxExp, 2),
      curve: curve.reverse(),
      sampleSize: n,
      status: n >= 20 ? 'OPTIMAL' : 'PRELIMINARY',
      avgDurationMs,
      avgDurationToBreakevenMs,
      avgDurationToBreakevenCandles,
      avgDurationToPeakMs,
      avgDurationToLossMs,
      breakevenEfficiencyRatio,
      ratchetOscillationRate,
      ratchetProgressionEfficiency,
      avgRatchetOscillations,
      hitRateRatio,
      recommendedMaxTradesPerPeriod: recLimit,
      recommendedTradesPeriodMin: recPeriod,
      recommendedMinTradeIntervalMin,
      recommendedExitSignalDelayCandles,
      recommendedBreakevenTimeoutCandles,
      multiRVerdict,
    };
  }
}
