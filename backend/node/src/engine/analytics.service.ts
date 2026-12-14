import { Injectable, Logger } from '@nestjs/common';
import { TradeEntity } from '../models/entities/Trade.entity';
import { roundTo } from '../lib/math';
import { RrOptimizationResult } from './rr-optimization.service';

export interface RiskWidthBucket {
  label: string;
  minPct: number;
  maxPct: number;
  tradesCount: number;
  winRate: number;
  profitFactor: number;
  avgDurationMs: number;
  netPnl: number;
}

export interface AnalyticsResult {
  cumulativePnL: { ts: string; pnl: number; cumR?: number; r?: number }[];
  maxDrawdown: number;
  maxDrawdownPct: number;
  timeOfDay: {
    hour: number;
    pnl: number;
    wins: number;
    total: number;
    winRate: number;
    avgR: number;
    totalR: number;
    rCount: number;
  }[];
  totalTrades: number;
  overallWinRate: number;
  overallPnlPct: number;
  avgWin: number;
  avgLoss: number;
  avgWinPct: number;
  avgLossPct: number;
  expectancyPct: number;
  avgWinLossRatio: number;
  avgRealizedR: number;
  totalRealizedR: number;
  avgWinR: number;
  avgLossR: number;
  rTradesCount: number;
  profitFactor: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxWinStreak: number;
  maxLossStreak: number;
  avgDuration: number;
  roiTrends: {
    sevenDay: number;
    fourWeek: number;
  };
  rrOptimization?: RrOptimizationResult;
  riskWidthBuckets?: RiskWidthBucket[];
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  /**
   * BOLT OPTIMIZATION: Optimized to single-pass processing with minimal allocations.
   * Reduces GC pressure in the engine hot loop.
   *
   * @param currentBalance (Optional) The current account balance for high-fidelity percentage basis.
   * If provided, overallPnlPct is calculated as (netPnL / (currentBalance - netPnL)) * 100.
   */
  calculateAnalytics(trades: TradeEntity[], startingBalance: number = 10000, currentBalance?: number): AnalyticsResult {
    // BOLT OPTIMIZATION: Fuse filter and PnL summation into a single pass
    const filteredTrades: TradeEntity[] = [];
    let totalNetPnL = 0;

    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (t.status !== 'OPEN' && t.exit_ts && !t.is_reconciliation) {
        filteredTrades.push(t);
        totalNetPnL += Number(t.pnl || 0);
      }
    }

    // BOLT OPTIMIZATION: Check if the filteredTrades array is already sorted chronologically (ascending or descending)
    // to avoid the O(N log N) sorting overhead. Since trades are typically queried from TypeORM ordered by
    // exit_ts DESC, the array will be sorted descending. Reversing it in O(N) is much faster than sorting.
    let isSortedAsc = true;
    let isSortedDesc = true;
    if (filteredTrades.length > 1) {
      let prevTs = filteredTrades[0].exit_ts!.getTime();
      for (let i = 1; i < filteredTrades.length; i++) {
        const currentTs = filteredTrades[i].exit_ts!.getTime();
        if (currentTs < prevTs) {
          isSortedAsc = false;
        }
        if (currentTs > prevTs) {
          isSortedDesc = false;
        }
        prevTs = currentTs;
      }
    }

    let sortedTrades: TradeEntity[];
    if (isSortedAsc) {
      sortedTrades = filteredTrades;
    } else if (isSortedDesc) {
      sortedTrades = filteredTrades.reverse();
    } else {
      sortedTrades = filteredTrades.sort((a, b) => a.exit_ts!.getTime() - b.exit_ts!.getTime());
    }

    const totalTrades = sortedTrades.length;

    let currentPnL = 0;
    let maxPnL = 0;
    let maxDD = 0;
    let maxDDPct = 0;
    let totalWins = 0;
    let totalLosses = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let grossProfitPct = 0;
    let grossLossPct = 0;

    // Sharpe/Sortino pre-calc (Return-based for Trading Edge accuracy)
    let sumReturnPct = 0;
    let sumSquaredReturnPct = 0;
    let downsideSumSquaredReturnPct = 0;

    // ROI Trends Calculation (UTC-aware) - Pre-calculate boundaries
    const nowMs = Date.now();
    const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const fourWeeksAgoMs = nowMs - 28 * 24 * 60 * 60 * 1000;
    let sevenDayPnL = 0;
    let fourWeekPnL = 0;

    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let currentWinStreak = 0;
    let currentLossStreak = 0;
    let totalDurationMs = 0;

    // Risk Width Buckets - Fused aggregation
    const riskWidthBuckets = [
      { label: 'Tight (<0.6%)', minPct: 0, maxPct: 0.6, grossProfit: 0, grossLoss: 0, totalDuration: 0, wins: 0, count: 0, netPnl: 0 },
      { label: 'Medium (0.6%-1.5%)', minPct: 0.6, maxPct: 1.5, grossProfit: 0, grossLoss: 0, totalDuration: 0, wins: 0, count: 0, netPnl: 0 },
      { label: 'Wide (>1.5%)', minPct: 1.5, maxPct: Infinity, grossProfit: 0, grossLoss: 0, totalDuration: 0, wins: 0, count: 0, netPnl: 0 }
    ];

    // Performance Engineering: Ensure a stable anchor for ROI calculations.
    // If startingBalance is provided (e.g. from session config), use it.
    // Otherwise, fallback to the recomputed balance logic.
    // NOTE: anchoring to (currentBalance - totalNetPnL) is susceptible to drift
    // if the user adds/removes funds. We prioritize startingBalance if available.
    const effectiveStartingBalance = startingBalance > 0
      ? startingBalance
      : ((currentBalance && currentBalance > 0) ? Math.max(1, currentBalance - totalNetPnL) : 10000);

    let rollingBalance = effectiveStartingBalance;
    // BOLT OPTIMIZATION: Defer exitTs.toISOString() stringification to output curve construction
    const rawCumulativePnL: { exitTs: Date; pnl: number; cumR: number; r?: number }[] = new Array(totalTrades);

    // Realized R-multiple tracking (normalized to initial 1R risk for size-independent comparison)
    let currentCumR = 0;
    let sumRealizedR = 0;
    let rTradesCount = 0;
    let sumWinR = 0;
    let winRCount = 0;
    let sumLossR = 0;
    let lossRCount = 0;

    // Time of day analysis (0-23 hours) - Pre-allocated fixed size array without closure allocations
    const todStats = new Array(24);
    for (let h = 0; h < 24; h++) {
      todStats[h] = { pnl: 0, wins: 0, total: 0, sumR: 0, rCount: 0 };
    }

    // BOLT OPTIMIZATION: Single-pass calculation for ALL metrics including ROI trends
    for (let i = 0; i < totalTrades; i++) {
      const t = sortedTrades[i];
      const pnl = Number(t.pnl || 0);
      const exitTs = t.exit_ts!;
      const exitTsMs = exitTs.getTime();

      // Calculate return percentage relative to balance at time of trade
      const tradeReturnPct = rollingBalance > 0 ? (pnl / rollingBalance) * 100 : 0;
      rollingBalance = Math.max(1, rollingBalance + pnl);

      // Equity curve & Drawdown
      currentPnL += pnl;
      if (currentPnL > maxPnL) maxPnL = currentPnL;

      // Drawdown tracking
      const dd = maxPnL - currentPnL;
      if (dd > maxDD) maxDD = dd;

      const peakBalance = effectiveStartingBalance + maxPnL;
      const ddPct = peakBalance > 0 ? (dd / peakBalance) * 100 : 0;
      if (ddPct > maxDDPct) maxDDPct = ddPct;

      // Realized R extraction (prefer stored exit_rr, fallback to entry/exit/SL geometry)
      let tradeR: number | null = null;
      const rawExitRr = (t as any).exit_rr;
      if (rawExitRr !== null && rawExitRr !== undefined && rawExitRr !== '') {
        const parsedR = Number(rawExitRr);
        if (Number.isFinite(parsedR)) tradeR = parsedR;
      }
      if (tradeR === null) {
        const entryValR = Number(t.entry_price || 0);
        const exitValR = Number(t.exit_price || 0);
        const slValR = Number(t.initial_sl || t.current_sl || 0);
        const riskDist = Math.abs(entryValR - slValR);
        if (entryValR > 0 && exitValR > 0 && riskDist > 0) {
          const isShort = String(t.direction || '').toUpperCase() === 'SHORT';
          const rawR = isShort ? (entryValR - exitValR) / riskDist : (exitValR - entryValR) / riskDist;
          if (Number.isFinite(rawR)) tradeR = rawR;
        }
      }

      if (tradeR !== null) {
        currentCumR += tradeR;
        sumRealizedR += tradeR;
        rTradesCount += 1;
        if (tradeR > 0) {
          sumWinR += tradeR;
          winRCount += 1;
        } else if (tradeR < 0) {
          sumLossR += Math.abs(tradeR);
          lossRCount += 1;
        }
      }

      rawCumulativePnL[i] = {
        exitTs,
        pnl: roundTo(currentPnL, 2),
        cumR: roundTo(currentCumR, 2),
        ...(tradeR !== null ? { r: roundTo(tradeR, 2) } : {}),
      };

      // ROI Trends (Fused into main loop)
      if (exitTsMs >= sevenDaysAgoMs) sevenDayPnL += pnl;
      if (exitTsMs >= fourWeeksAgoMs) fourWeekPnL += pnl;

      // Time of Day
      const hour = exitTs.getUTCHours();
      const stats = todStats[hour];
      stats.pnl += pnl;
      stats.total += 1;
      if (tradeR !== null) {
        stats.sumR += tradeR;
        stats.rCount += 1;
      }

      // Wins & Return Sums (Performance Engineering: use returns for ratios)
      sumReturnPct += tradeReturnPct;
      sumSquaredReturnPct += tradeReturnPct * tradeReturnPct;

      if (pnl > 0) {
        stats.wins += 1;
        totalWins += 1;
        grossProfit += pnl;
        grossProfitPct += tradeReturnPct;

        currentWinStreak++;
        currentLossStreak = 0;
        if (currentWinStreak > maxWinStreak) maxWinStreak = currentWinStreak;
      } else if (pnl < 0) {
        totalLosses += 1;
        grossLoss += Math.abs(pnl);
        grossLossPct += Math.abs(tradeReturnPct);
        downsideSumSquaredReturnPct += tradeReturnPct * tradeReturnPct;

        currentLossStreak++;
        currentWinStreak = 0;
        if (currentLossStreak > maxLossStreak) maxLossStreak = currentLossStreak;
      }

      const entryTs = t.entry_ts;
      let duration = 0;
      if (entryTs) {
        duration = exitTsMs - entryTs.getTime();
        totalDurationMs += duration;
      }

      // Fused Risk-Width processing
      const entryVal = Number(t.entry_price || 0);
      const slVal = Number(t.initial_sl || t.current_sl || 0);
      if (entryVal > 0 && slVal > 0) {
        const slDistPct = (Math.abs(entryVal - slVal) / entryVal) * 100;
        const bucketIdx = slDistPct < 0.6 ? 0 : (slDistPct < 1.5 ? 1 : 2);
        const b = riskWidthBuckets[bucketIdx];
        b.count++;
        b.netPnl += pnl;
        b.totalDuration += duration;
        if (pnl > 0) {
          b.wins++;
          b.grossProfit += pnl;
        } else if (pnl < 0) {
          b.grossLoss += Math.abs(pnl);
        }
      }
    }

    // BOLT OPTIMIZATION: Loop-fused todStats finalization into pre-allocated array without closures or object spreading
    const timeOfDay = new Array(24);
    for (let hour = 0; hour < 24; hour++) {
      const stats = todStats[hour];
      timeOfDay[hour] = {
        hour,
        pnl: stats.pnl,
        wins: stats.wins,
        total: stats.total,
        winRate: stats.total > 0 ? (stats.wins / stats.total) * 100 : 0,
        avgR: stats.rCount > 0 ? roundTo(stats.sumR / stats.rCount, 2) : 0,
        totalR: roundTo(stats.sumR, 2),
        rCount: stats.rCount,
      };
    }

    const avgWin = totalWins > 0 ? grossProfit / totalWins : 0;
    const avgLoss = totalLosses > 0 ? grossLoss / totalLosses : 0;
    const avgWinPct = totalWins > 0 ? grossProfitPct / totalWins : 0;
    const avgLossPct = totalLosses > 0 ? grossLossPct / totalLosses : 0;
    const expectancyPct = totalTrades > 0 ? sumReturnPct / totalTrades : 0;

    const avgWinLossRatio = avgLoss > 0 ? avgWin / avgLoss : 0;
    const avgRealizedR = rTradesCount > 0 ? sumRealizedR / rTradesCount : 0;
    const avgWinR = winRCount > 0 ? sumWinR / winRCount : 0;
    const avgLossR = lossRCount > 0 ? sumLossR / lossRCount : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 100 : 0);

    // Performance Engineering: Use the calculated effective starting balance for PnL %
    const overallPnlPct = effectiveStartingBalance > 0 ? (currentPnL / effectiveStartingBalance) * 100 : 0;

    // Sharpe and Sortino Ratios (Return-based)
    // BOLT: Using Welford-inspired Sum of Squares for single-pass variance on % returns
    let sharpeRatio = 0;
    let sortinoRatio = 0;

    if (totalTrades > 1) {
      const meanReturn = sumReturnPct / totalTrades;
      // Variance = E[X^2] - (E[X])^2
      const variance = Math.max(0, (sumSquaredReturnPct / totalTrades) - (meanReturn * meanReturn));
      const stdDev = Math.sqrt(variance);

      // Sortino: uses target return of 0
      const downsideVariance = downsideSumSquaredReturnPct / totalTrades;
      const downsideStdDev = Math.sqrt(downsideVariance);

      if (stdDev > 0) sharpeRatio = meanReturn / stdDev;
      if (downsideStdDev > 0) sortinoRatio = meanReturn / downsideStdDev;
    }

    const roiTrends = {
      sevenDay: effectiveStartingBalance > 0 ? (sevenDayPnL / effectiveStartingBalance) * 100 : 0,
      fourWeek: effectiveStartingBalance > 0 ? (fourWeekPnL / effectiveStartingBalance) * 100 : 0,
    };

    // BOLT OPTIMIZATION: Loop-fused risk width bucket finalization into pre-allocated array
    const finalizedBuckets: RiskWidthBucket[] = new Array(riskWidthBuckets.length);
    for (let k = 0; k < riskWidthBuckets.length; k++) {
      const b = riskWidthBuckets[k];
      finalizedBuckets[k] = {
        label: b.label,
        minPct: b.minPct,
        maxPct: b.maxPct,
        tradesCount: b.count,
        winRate: b.count > 0 ? roundTo((b.wins / b.count) * 100, 2) : 0,
        profitFactor: b.grossLoss > 0 ? roundTo(b.grossProfit / b.grossLoss, 2) : (b.grossProfit > 0 ? 100 : 0),
        avgDurationMs: b.count > 0 ? Math.round(b.totalDuration / b.count) : 0,
        netPnl: roundTo(b.netPnl, 2)
      };
    }

    // BOLT OPTIMIZATION: Deferred timestamp stringification (ISO string conversion) executed only on downsampled points (max 200)
    let finalizedCurve: { ts: string; pnl: number; cumR?: number; r?: number }[];
    const maxPoints = 200;
    if (totalTrades > maxPoints) {
      finalizedCurve = new Array(maxPoints);
      // Always include the first point to establish baseline
      finalizedCurve[0] = {
        ts: rawCumulativePnL[0].exitTs.toISOString(),
        pnl: rawCumulativePnL[0].pnl,
        cumR: rawCumulativePnL[0].cumR,
        ...(rawCumulativePnL[0].r !== undefined ? { r: rawCumulativePnL[0].r } : {}),
      };

      const step = (totalTrades - 1) / (maxPoints - 1);
      for (let j = 1; j < maxPoints - 1; j++) {
        const index = Math.round(j * step);
        const item = rawCumulativePnL[index];
        finalizedCurve[j] = {
          ts: item.exitTs.toISOString(),
          pnl: item.pnl,
          cumR: item.cumR,
          ...(item.r !== undefined ? { r: item.r } : {}),
        };
      }

      // Always include the last point to show the absolute final state
      const lastItem = rawCumulativePnL[totalTrades - 1];
      finalizedCurve[maxPoints - 1] = {
        ts: lastItem.exitTs.toISOString(),
        pnl: lastItem.pnl,
        cumR: lastItem.cumR,
        ...(lastItem.r !== undefined ? { r: lastItem.r } : {}),
      };
    } else {
      finalizedCurve = new Array(totalTrades);
      for (let j = 0; j < totalTrades; j++) {
        const item = rawCumulativePnL[j];
        finalizedCurve[j] = {
          ts: item.exitTs.toISOString(),
          pnl: item.pnl,
          cumR: item.cumR,
          ...(item.r !== undefined ? { r: item.r } : {}),
        };
      }
    }

    return {
      cumulativePnL: finalizedCurve,
      maxDrawdown: roundTo(maxDD, 2),
      maxDrawdownPct: roundTo(maxDDPct, 2),
      timeOfDay,
      totalTrades,
      overallWinRate: totalTrades > 0 ? (totalWins / totalTrades) * 100 : 0,
      overallPnlPct: roundTo(overallPnlPct, 2),
      avgWin: roundTo(avgWin, 2),
      avgLoss: roundTo(avgLoss, 2),
      avgWinPct: roundTo(avgWinPct, 2),
      avgLossPct: roundTo(avgLossPct, 2),
      expectancyPct: roundTo(expectancyPct, 2),
      avgWinLossRatio: roundTo(avgWinLossRatio, 2),
      avgRealizedR: roundTo(avgRealizedR, 2),
      totalRealizedR: roundTo(sumRealizedR, 2),
      avgWinR: roundTo(avgWinR, 2),
      avgLossR: roundTo(avgLossR, 2),
      rTradesCount,
      profitFactor: roundTo(profitFactor, 2),
      sharpeRatio: roundTo(sharpeRatio, 2),
      sortinoRatio: roundTo(sortinoRatio, 2),
      maxWinStreak,
      maxLossStreak,
      avgDuration: totalTrades > 0 ? Math.round(totalDurationMs / totalTrades) : 0,
      roiTrends: {
        sevenDay: roundTo(roiTrends.sevenDay, 2),
        fourWeek: roundTo(roiTrends.fourWeek, 2),
      },
      riskWidthBuckets: finalizedBuckets,
    };
  }
}
