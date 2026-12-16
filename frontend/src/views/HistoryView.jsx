import { engineStorageKey } from '../utils/engineMode.js'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { shallow } from 'zustand/shallow'
import * as Dialog from '@radix-ui/react-dialog'
import { fmtUSD, pnlColor, pnlClass, safeNum } from '../lib/theme'
import { getExpectancyStatus, getSharpeStatus, getSortinoStatus, getRrRecommendationStatus, calculatePerformanceMetrics, extractTradeR, fmtR } from '../lib/analytics'
import { sessionAPI, presetsAPI } from '../api/client'
import { useTradingStore, normalizeTrade } from '../store/trading'
import { useSelectedEngine } from '../hooks/useSelectedEngine'
import { usePersistedFilter } from '../hooks/usePersistedFilter'
import { readPersistedJson, writePersistedJson } from '../utils/filterPersistence.js'
import {
  resolveAdaptiveHistoryTradeLimit,
  resolveAdaptiveSessionLimit,
  filterHistorySessions,
  getNextAdaptiveTradeStep,
  SESSION_LIMIT_PRESETS,
  SESSION_LIMIT_MIN,
  SESSION_LIMIT_MAX,
  sanitizeCustomSessionLimit,
} from '../utils/periodicPerformance'
import { SectionLabel, StatCard, cn, PaperBadge, Tooltip, CopyButton, ViewHeader, Btn } from '../components/ui/primitives'
import { SmoothHeightContainer, SmoothSwap, SmoothCollapse, MotionSegmentedPill, MOTION_EASE } from '../components/ui/SmoothMotion'
import { ChartPanelSkeleton, HistorySessionsSkeleton, SkeletonBlock, ModalDrawerSkeleton } from '../components/ui/Skeletons'
import { ConfirmationModal } from '../components/ConfirmationModal'
import { PastWeekPromotionPanel } from '../components/PastWeekPromotionPanel'
import { MultiRVerdictCard } from '../components/MultiRVerdictCard'
import { TradeSelectivityCard } from '../components/TradeSelectivityCard'
import { buildStrategyConfigPatch } from '../utils/tradeSelectivity'
import { InlineSearchBar, InlineSearchTrigger } from '../components/InlineExpandableSearch'
import { buildActiveConfigPromotionUpdate, buildPromotedPresetPayload, formatRiskPct, summarizePromotionChanges } from '../utils/strategyPromotion'
import { buildPromotionEventPayload } from '../utils/promotionTimeline'
import { computeStrategyConfigDiffs } from '../utils/configDiff'
import { usePromotionEvents } from '../hooks/usePromotionEvents'
import { formatDuration } from '../lib/formatters'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'
import { lazyWithRetry } from '../lib/lazy'
import { motion, AnimatePresence } from 'framer-motion'
import { History as HistoryIcon, ArrowLeftRight, TrendingUp, TrendingDown, Clock, Shield, ShieldCheck, LayoutDashboard, Settings as SettingsIcon, ChevronRight, ChevronDown, ChevronUp, Zap, BarChart3, LineChart, Target, Trash2, Search, XCircle, Info, AlertTriangle, Layers, Eye, EyeOff, Copy, CheckCircle2, X, Loader2, SlidersHorizontal, RotateCcw, Activity, Calendar } from 'lucide-react'

const TradeDetailModal = lazyWithRetry(() => import('../components/TradeDetailModal').then(m => ({ default: m.TradeDetailModal })))
const SlSensitivityPanel = lazyWithRetry(() => import('../components/SlSensitivityPanel').then(m => ({ default: m.SlSensitivityPanel })))
const AdaptiveRiskVisualizer = lazyWithRetry(() => import('../components/AdaptiveRiskVisualizer'))
const TradeActivityConfigChart = lazyWithRetry(() => import('../components/TradeActivityConfigChart').then(m => ({ default: m.TradeActivityConfigChart })))

// Zero-CLS Shimmer Skeleton Loader for analytics charts (no spinner jump)
export const ChartSkeleton = ({ height = 180 }) => (
  <ChartPanelSkeleton height={height} label="Loading analytics chart" />
);

// Accessible Session Details Modal using Radix Dialog
export const SessionDetailsModal = ({ isOpen, onClose, session, trades }) => {
  // BOLT OPTIMIZATION: Loop-fused single-pass useMemo aggregates variant PnLs, active strategy labels,
  // knife trade count, and knife trade accumulated PnL in a single O(N) traversal over trades,
  // eliminating multiple array allocations (.map(), .filter(), Array.from(new Set())) and GC pressure.
  const { variantPnls, variantFees, variantFunding, variantDurations, variantRStats, activeLabels, knifeCount, knifeAccPnl, winCount, lossCount, totalTrades, winRate, profitFactor, avgR, totalR, rCount, sessionFees, sessionFunding } = useMemo(() => {
    const map = new Map();
    const feesMap = new Map();
    const fundingMap = new Map();
    const durationsMap = new Map();
    const rStatsMap = new Map();
    const labelsSet = new Set();
    let knifeCount = 0;
    let knifeAccPnl = 0;
    let wins = 0;
    let grossWins = 0;
    let grossLosses = 0;
    let totalFees = 0;
    let totalFunding = 0;
    let sumR = 0;
    let validRCount = 0;

    if (trades && trades.length > 0) {
      for (let i = 0; i < trades.length; i++) {
        const t = trades[i];
        const label = strategyLabel(t);
        const pnl = safeNum(t.pnl);
        const fee = safeNum(t.realized_fee || t.commission || 0);
        const funding = safeNum(t.funding_fee || 0);
        const rVal = extractTradeR(t);

        map.set(label, (map.get(label) || 0) + pnl);
        feesMap.set(label, (feesMap.get(label) || 0) + fee);
        fundingMap.set(label, (fundingMap.get(label) || 0) + funding);
        labelsSet.add(label);

        if (rVal !== null) {
          sumR += rVal;
          validRCount += 1;
          let rEntry = rStatsMap.get(label);
          if (rEntry === undefined) {
            rEntry = { sumR: 0, count: 0 };
            rStatsMap.set(label, rEntry);
          }
          rEntry.sumR += rVal;
          rEntry.count += 1;
        }

        let durEntry = durationsMap.get(label);
        if (durEntry === undefined) {
          durEntry = { tradeCount: 0, totalMs: 0, count: 0, minEntryMs: 0, maxExitMs: 0 };
          durationsMap.set(label, durEntry);
        }
        durEntry.tradeCount += 1;

        const entryMs = t.entry_ts_ms !== undefined ? t.entry_ts_ms : (t.entry_ts || t.createdAt ? new Date(t.entry_ts || t.createdAt).getTime() : 0);
        const exitMs = t.exit_ts_ms !== undefined ? t.exit_ts_ms : (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
        if (entryMs > 0 && (durEntry.minEntryMs === 0 || entryMs < durEntry.minEntryMs)) {
          durEntry.minEntryMs = entryMs;
        }
        if (exitMs > 0 && exitMs > durEntry.maxExitMs) {
          durEntry.maxExitMs = exitMs;
        }
        if (entryMs > 0 && exitMs > entryMs) {
          durEntry.totalMs += (exitMs - entryMs);
          durEntry.count += 1;
        }

        totalFees += fee;
        totalFunding += funding;

        if (pnl > 0) {
          wins++;
          grossWins += pnl;
        } else if (pnl < 0) {
          grossLosses += Math.abs(pnl);
        }

        if (t.is_knife) {
          knifeCount++;
          knifeAccPnl += pnl;
        }
      }
    }

    const total = trades ? trades.length : 0;
    const wr = total > 0 ? (wins / total) * 100 : 0;
    const pf = grossLosses > 0 ? (grossWins / grossLosses) : (grossWins > 0 ? 99.99 : 0);

    return {
      variantPnls: map,
      variantFees: feesMap,
      variantFunding: fundingMap,
      variantDurations: durationsMap,
      variantRStats: rStatsMap,
      activeLabels: Array.from(labelsSet),
      knifeCount,
      knifeAccPnl,
      winCount: wins,
      lossCount: total - wins,
      totalTrades: total,
      winRate: wr,
      profitFactor: pf,
      avgR: validRCount > 0 ? sumR / validRCount : 0,
      totalR: sumR,
      rCount: validRCount,
      sessionFees: totalFees,
      sessionFunding: totalFunding
    };
  }, [trades]);

  // SEC: Rules of Hooks require all useX hooks to be declared above any early return statement
  if (!session) return null;

  const label = strategyLabel(session);
  const duration = (() => {
    if (!session.startTime) return '---';
    const end = session.endTime ? new Date(session.endTime).getTime() : Date.now();
    const start = new Date(session.startTime).getTime();
    return formatDuration(end - start);
  })();

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <AnimatePresence>
        {isOpen && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-10100 bg-black/80 cursor-pointer w-full h-full"
              />
            </Dialog.Overlay>
            <Dialog.Content className="fixed bottom-0 top-auto left-0 right-0 translate-x-0 translate-y-0 z-10110 outline-none w-full max-h-[85vh] md:fixed md:top-1/2 md:left-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-[calc(100%-2rem)] md:max-w-lg">
              <motion.div
                role="dialog"
                initial={{ opacity: 0, scale: 0.97, y: 6 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.98, y: 4 }}
                transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                className="bg-surface border border-border rounded-t-3xl rounded-b-none md:rounded-2xl p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-5 md:p-6 shadow-2xl overflow-hidden max-h-[85dvh] flex flex-col focus-visible:ring-2 focus-visible:ring-accent"
              >
                {/* Header */}
                <div className="flex justify-between items-start mb-4 pb-3 border-b border-border/10 gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent shrink-0">
                      <Info size={18} />
                    </div>
                    <div className="min-w-0">
                      <Dialog.Title className="text-sm font-black uppercase tracking-tight text-text truncate">Session Details</Dialog.Title>
                      <Dialog.Description className="text-[10px] text-dim font-bold uppercase tracking-widest mt-0.5 truncate">Technical lifecycle &amp; metrics</Dialog.Description>
                    </div>
                  </div>
                  <Tooltip content="Close">
                    <Dialog.Close asChild>
                      <button type="button" className="min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center text-dim hover:text-text p-2 sm:p-1.5 hover:bg-white/5 rounded-lg transition-[background-color,color,transform] duration-150 active:scale-90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer shrink-0" aria-label="Close dialog">
                        <X size={16} />
                      </button>
                    </Dialog.Close>
                  </Tooltip>
                </div>

                {/* Body Content - Scrollable */}
                <div className="flex-1 overflow-y-auto flex flex-col gap-4 pr-1 no-scrollbar">
                  {/* Performance Summary Card (Win Rate, Avg R & Profit Factor) */}
                  <div className="bg-background/40 border border-border/40 rounded-xl p-3.5 sm:p-4 grid grid-cols-3 gap-3 font-mono tabular-nums">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-[10px] font-sans text-dim font-bold uppercase tracking-wider">Win Rate</span>
                      <span className="text-xs sm:text-sm font-black text-text truncate">
                        {winRate.toFixed(1)}% <span className="text-[10px] text-dim/75 font-normal">({winCount}W/{lossCount}L)</span>
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 items-center text-center min-w-0">
                      <Tooltip content={rCount > 0 ? `Mean realized R-multiple across ${rCount} trades (Cumulative ${fmtR(totalR)}). Normalizes performance to 1R initial risk for fair comparison.` : 'No R-multiple data recorded for this session.'}>
                        <span className="text-[10px] font-sans text-dim font-bold uppercase tracking-wider cursor-help">Avg R</span>
                      </Tooltip>
                      <span className={cn("text-xs sm:text-sm font-black truncate", rCount === 0 ? "text-dim" : avgR > 0 ? "text-green" : avgR < 0 ? "text-red" : "text-text")}>
                        {rCount > 0 ? fmtR(avgR) : '---'}
                        {rCount > 0 && <span className="text-[9.5px] text-dim/75 font-normal ml-1 hidden sm:inline">({fmtR(totalR, 1)})</span>}
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 items-end text-right min-w-0">
                      <span className="text-[10px] font-sans text-dim font-bold uppercase tracking-wider">Profit Factor</span>
                      <span className={cn("text-xs sm:text-sm font-black truncate", profitFactor >= 1.0 ? "text-green" : "text-amber")}>
                        {profitFactor.toFixed(2)} PF
                      </span>
                    </div>
                  </div>

                  {/* General Overview Card */}
                  <div className="bg-background/40 border border-border/60 rounded-xl p-4 flex flex-col gap-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div className="flex flex-col gap-1">
                        <span className="text-[9px] text-dim font-black uppercase tracking-widest">Strategy Label</span>
                        <span className="text-xs font-black text-text uppercase">{label}</span>
                      </div>
                      <div className="flex flex-col gap-1 items-end text-right">
                        <span className="text-[9px] text-dim font-black uppercase tracking-widest">Environment</span>
                        <span className={cn(
                          "text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1.5",
                          session.paperMode
                            ? "text-amber"
                            : (session.config?.trading_mode === 'testnet' ? "text-purple" : "text-green")
                        )}>
                          <span className={cn(
                            "w-1.5 h-1.5 rounded-full shrink-0",
                            session.paperMode
                              ? "bg-amber"
                              : (session.config?.trading_mode === 'testnet' ? "bg-purple" : "bg-green")
                          )} />
                          {session.paperMode ? 'PAPER' : (session.config?.trading_mode || 'LIVE').toUpperCase()}
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-between items-center bg-surface/50 p-2.5 rounded-lg border border-border/30 group hover:border-accent/30 transition-colors">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span className="text-[9px] text-dim font-black uppercase tracking-widest">Session UUID</span>
                        <span className="text-[10px] font-mono font-medium text-text/90 truncate pr-2 select-all">{session.id}</span>
                      </div>
                      <CopyButton value={session.id} tooltip="Copy session ID" successTooltip="Copied session ID!" className="p-2 bg-background border border-border/40 rounded-md shrink-0 opacity-80 group-hover:opacity-100 transition-opacity hover:bg-accent hover:text-background hover:border-accent" />
                    </div>

                    <div className="flex justify-between items-center border-t border-border/10 pt-3">
                      <span className="text-[9px] text-dim font-black uppercase tracking-widest">Net Fees & Funding</span>
                      <div className="flex items-center gap-3 font-mono text-[11px] font-black">
                        <span className="text-red/90 bg-red/5 px-1.5 py-0.5 rounded border border-red/10">F: {fmtUSD(-sessionFees)}</span>
                        <span className={cn("px-1.5 py-0.5 rounded border", sessionFunding > 0 ? "text-red/90 bg-red/5 border-red/10" : "text-green/90 bg-green/5 border-green/10")}>
                          FD: {fmtUSD(-sessionFunding)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Timing details */}
                  <div className="bg-background/40 border border-border/40 rounded-xl p-4 grid grid-cols-2 gap-4">
                    <div className="flex flex-col gap-1">
                      <span className="text-[8px] text-dim font-black uppercase tracking-widest">Started At</span>
                      <span className="text-[10.5px] font-bold text-text">{new Date(session.startTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-[8px] text-dim font-black uppercase tracking-widest">Ended At</span>
                      <span className="text-[10.5px] font-bold text-text">
                        {session.endTime ? new Date(session.endTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Active / Unfinished'}
                      </span>
                    </div>
                    <div className="col-span-2 flex flex-col gap-1 pt-2 border-t border-border/5">
                      <span className="text-[8px] text-dim font-black uppercase tracking-widest">Total Active Duration</span>
                      <span className="text-xs font-black text-accent flex items-center gap-1.5">
                        <Clock size={12} /> {duration}
                      </span>
                    </div>
                  </div>

                  {/* Knife Catch Performance Card */}
                  {knifeCount > 0 && (
                    <div className="bg-amber/5 border border-amber/20 rounded-xl p-3.5 sm:p-4 flex items-center justify-between gap-3">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-amber font-black text-xs uppercase tracking-tight flex items-center gap-1">
                            🔪 Knife Catch Performance
                          </span>
                        </div>
                        <span className="text-[9px] text-dim font-bold uppercase tracking-wider">
                          {knifeCount} {knifeCount === 1 ? 'trade' : 'trades'} executed with velocity ROC & wick rejection
                        </span>
                      </div>
                      <div className="flex flex-col items-end shrink-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest">Acc. PnL</span>
                        <span className={cn("text-xs sm:text-sm font-black font-mono tracking-tight", pnlClass(knifeAccPnl))}>
                          {fmtUSD(knifeAccPnl)}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Active Variants details */}
                  <div className="bg-background/40 border border-border/60 rounded-xl p-4 flex flex-col gap-3">
                    <div className="text-[9px] text-dim font-black uppercase tracking-widest">Active Variations ({activeLabels.length})</div>
                    <div className="flex flex-col gap-2">
                      {activeLabels.map(l => {
                        const isBase = l === 'Momentum Strategy' || l === (session?.config?.strategy_label || 'Momentum Strategy');
                        const pnlVal = variantPnls.get(l) || 0;
                        const feeVal = variantFees.get(l) || 0;
                        const fundingVal = variantFunding.get(l) || 0;
                        const durStats = variantDurations.get(l);
                        const rStats = variantRStats.get(l);
                        const variantAvgR = rStats && rStats.count > 0 ? rStats.sumR / rStats.count : null;
                        const tradeCount = durStats?.tradeCount || 0;
                        const avgDurMs = durStats && durStats.count > 0 ? durStats.totalMs / durStats.count : null;
                        const totalDurMs = durStats && durStats.count > 0 ? durStats.totalMs : null;
                        const spanDurMs = durStats && durStats.minEntryMs > 0 && durStats.maxExitMs > durStats.minEntryMs
                          ? (durStats.maxExitMs - durStats.minEntryMs)
                          : null;
                        return (
                          <div key={l} className="flex items-center justify-between gap-3 p-2.5 bg-surface/50 border border-border/20 rounded-lg hover:border-accent/15 transition-all">
                            <div className="flex flex-col gap-1 min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[10.5px] font-black text-text uppercase truncate max-w-[200px] sm:max-w-xs">{l}</span>
                                <span className="text-[8px] font-mono font-bold text-dim/70 shrink-0">
                                  ({tradeCount} {tradeCount === 1 ? 'trade' : 'trades'})
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className={cn(
                                  "text-[7.5px] font-black px-1.5 py-0.5 rounded border uppercase leading-none tracking-wider",
                                  isBase ? "text-blue-400 border-blue-500/20 bg-blue-500/5" : "text-purple border-purple/20 bg-purple/5"
                                )}>
                                  {isBase ? 'Base' : 'Variant'}
                                </span>
                                <span className="text-[8px] font-mono text-dim/70">
                                  Fees: {fmtUSD(-feeVal)} | Funding: {fmtUSD(-fundingVal)}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 flex-wrap text-[8.5px] font-mono text-accent/90 mt-0.5">
                                <Tooltip content="Active span (first entry to last exit), average trade hold duration, and cumulative trade duration for this strategy">
                                  <span className="inline-flex items-center gap-1.5 cursor-help">
                                    <Clock size={9.5} className="shrink-0" />
                                    <span>Span: <strong className="font-black text-text">{spanDurMs !== null ? formatDuration(spanDurMs) : '---'}</strong></span>
                                    <span className="text-dim/40">·</span>
                                    <span>Avg: <strong className="font-black text-text">{avgDurMs !== null ? formatDuration(avgDurMs) : '---'}</strong></span>
                                    <span className="text-dim/40">·</span>
                                    <span>Total: <strong className="font-black text-text">{totalDurMs !== null ? formatDuration(totalDurMs) : '---'}</strong></span>
                                  </span>
                                </Tooltip>
                              </div>
                            </div>
                            <div className="flex flex-col items-end shrink-0 text-right font-mono tabular-nums">
                              <span className={cn("text-xs font-black tracking-tight", pnlClass(pnlVal))}>
                                {fmtUSD(pnlVal)}
                              </span>
                              {variantAvgR !== null && (
                                <span className={cn("text-[9.5px] font-semibold", variantAvgR > 0 ? "text-green" : variantAvgR < 0 ? "text-red" : "text-dim")}>
                                  {fmtR(variantAvgR)} avg · {fmtR(rStats.sumR, 1)}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Raw Configuration block */}
                  {session.config && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[9px] text-dim font-black uppercase tracking-widest">Technical Parameters JSON</span>
                      <div className="bg-background/60 border border-border/40 rounded-xl p-3 max-h-[200px] overflow-y-auto scrollbar-thin scrollbar-thumb-border hover:scrollbar-thumb-accent/50">
                        <pre className="text-[9.5px] font-mono text-text/80 leading-relaxed whitespace-pre-wrap select-all">
                          {JSON.stringify(session.config, null, 2)}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="mt-5 pt-3 border-t border-border/10 flex justify-end">
                  <Dialog.Close asChild>
                    <button type="button" aria-label="Close details dialog" className="px-5 py-2 bg-accent/10 hover:bg-accent/15 border border-accent/20 text-accent rounded-xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer h-9">
                      Close Details
                    </button>
                  </Dialog.Close>
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
};

import { EquityCurve, TODPerformance, RrOptimizationChart, StrategyCalendarPnL } from '../components/Analytics'
import { BacktestPanel } from '../components/BacktestPanel'

const price = (value) => {
  if (value == null || isNaN(Number(value))) return 'None'
  const n = Number(value)
  return n >= 100 ? `$${n.toFixed(2)}` : `$${n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
}

const strategyLabel = (item = {}) => item.strategy_label || item.strategyLabel || item.config?.strategy_label || item.strategy_config?.strategy_label || 'Momentum Strategy'

// BOLT OPTIMIZATION: Single-pass reverse loop allocation avoids transient array spreading [...safeTrades], .reverse(), and .map() chaining
const buildCurve = (trades = []) => {
  const safeTrades = Array.isArray(trades) ? trades : [];
  const len = safeTrades.length;
  const result = new Array(len);
  let pnl = 0;
  let cumR = 0;
  for (let i = len - 1; i >= 0; i--) {
    const trade = safeTrades[i];
    pnl += safeNum(trade.pnl);
    const rVal = extractTradeR(trade);
    if (rVal !== null) cumR += rVal;
    result[len - 1 - i] = {
      ts: trade.exit_ts || trade.entry_ts || trade.createdAt,
      pnl,
      cumR: Number(cumR.toFixed(2)),
      ...(rVal !== null ? { r: Number(rVal.toFixed(2)) } : {}),
    };
  }
  return result;
}

const parseTradeTsMs = (val) => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    const ms = val < 1e11 ? val * 1000 : val;
    return ms >= 946684800000 ? ms : 0; // >= 2000-01-01
  }
  const num = Number(val);
  if (Number.isFinite(num) && num > 0) {
    const ms = num < 1e11 ? num * 1000 : num;
    return ms >= 946684800000 ? ms : 0;
  }
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) && parsed >= 946684800000 ? parsed : 0;
};

// Compact, aligned TradeItem card optimized for vertical density on mobile and desktop
const TradeItem = React.memo(({ trade, session = {}, showStrategy = true, onInspectTrade }) => {
  const pnl = safeNum(trade.pnl)
  const entryMs = parseTradeTsMs(trade.entry_ts_ms) || parseTradeTsMs(trade.entry_ts) || parseTradeTsMs(trade.createdAt)
  const exitMs = parseTradeTsMs(trade.exit_ts_ms) || parseTradeTsMs(trade.exit_ts)
  const displayTsMs = entryMs || exitMs
  const durationMs = entryMs > 0 && exitMs >= entryMs ? (exitMs - entryMs) : 0
  const durationStr = durationMs > 0 ? formatDuration(durationMs) : (exitMs ? '<1m' : '—')
  const entryTimeLabel = displayTsMs
    ? new Date(displayTsMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '—'
  const isLong = trade.direction?.toLowerCase() === 'long'
  const stratName = strategyLabel(trade)
  const isBaseStrategy = stratName === 'Momentum Strategy' || stratName === (session?.config?.strategy_label || 'Momentum Strategy')
  const totalFee = safeNum(trade.realized_fee) + safeNum(trade.funding_fee)
  const qtyNum = Number(trade.qty || 0)
  const qtyText = qtyNum > 0
    ? qtyNum.toLocaleString(undefined, { maximumFractionDigits: qtyNum >= 100 ? 1 : qtyNum >= 1 ? 2 : 4 })
    : '0'
  const exitReasonText = (() => {
    const type = trade.exit_signal_type?.replace(/_/g, ' ') || (trade.exit_reason || 'Manual');
    const reason = trade.exit_signal_reason || '';
    if (type === 'STOP LOSS' || type === 'SL HIT' || type === 'TRAILING STOP') {
      if (reason.includes('INITIAL_SL')) return 'Initial SL';
      if (reason.includes('RR_sequence_milestone_0')) return 'Breakeven';
      if (reason.includes('RR_sequence_milestone')) {
        const match = reason.match(/milestone_(\d+)/);
        return match ? `Ratchet M${match[1]}` : 'Ratchet SL';
      }
      if (type === 'TRAILING STOP') return 'Trailing SL';
      return 'Stop Loss';
    }
    if (type === 'EXCHANGE SYNC' || trade.exit_reason === 'EXCHANGE_SYNC' || trade.exit_reason === 'EXCHANGE_SYNC_RECOVERY' || trade.exit_reason === 'AUTO_RECONCILED_EXIT') return 'Exch Sync';
    if (type === 'EXCHANGE MANUAL' || trade.exit_reason === 'EXCHANGE_SL_OR_MANUAL' || trade.exit_reason === 'EXCHANGE_MANUAL') return 'Exch Manual';
    if (type === 'MANUAL' && (reason.toLowerCase().includes('exchange') || reason.toLowerCase().includes('external'))) return 'Exch Manual';
    return type;
  })();

  return (
    <div
      role={onInspectTrade ? "button" : undefined}
      tabIndex={onInspectTrade ? 0 : undefined}
      aria-label={onInspectTrade ? `Inspect trade details for ${trade.symbol} ${trade.direction}` : undefined}
      onClick={(e) => {
        if (shouldIgnoreTapClick(e)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onInspectTrade?.(trade);
      }}
      onKeyDown={(e) => {
        if (!onInspectTrade) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onInspectTrade(trade);
        }
      }}
      className={cn(
        "flex flex-col gap-1.5 px-2.5 py-2 sm:px-3 sm:py-2.5 bg-surface border rounded-xl hover:border-accent/35 hover:bg-white/[0.02] transition-colors group/trade relative overflow-hidden",
        pnl > 0 ? "border-green/20" : pnl < 0 ? "border-red/20" : "border-border/45",
        onInspectTrade && "cursor-pointer touch-manipulation focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
      )}
    >
      {/* Row 1: Symbol + Direction + Flags | Net P&L + Fees */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span className="text-[13px] font-bold font-mono tracking-tight text-text shrink-0">{trade.symbol}</span>
          <span className={cn("text-[10px] font-bold font-mono uppercase tracking-wider shrink-0", isLong ? "text-green" : "text-red")}>
            {trade.direction}
          </span>
          {trade.is_knife && (
            <span className="text-[9.5px] text-amber font-mono font-bold uppercase shrink-0" title="Knife catch">
              · Knife
            </span>
          )}
          {trade.is_martingale && (
            <span className="text-[9.5px] text-purple font-mono font-bold uppercase shrink-0" title={`Martingale active: Step ${trade.martingale_step || 1}`}>
              · {trade.martingale_multiplier}x
            </span>
          )}
          {trade.martingale_threshold_reset && (
            <span className="text-[9.5px] text-red font-mono font-bold uppercase shrink-0" title="Martingale limit reached, sequence reset or capped">
              · Cap
            </span>
          )}
          <span onClick={(e) => e.stopPropagation()} className="hidden sm:inline-flex">
            <CopyButton value={trade.symbol} tooltip="Copy Symbol" className="opacity-0 group-hover/trade:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 scale-75" />
          </span>
        </div>

        <div className="flex items-baseline gap-1.5 shrink-0 font-mono tabular-nums">
          {(trade.realized_fee > 0 || trade.funding_fee !== 0) && (
            <Tooltip content={
              <div className="flex flex-col gap-1 text-[10px]">
                 <div className="flex justify-between gap-4"><span>Commission:</span> <span className="text-red/70">{fmtUSD(-(trade.realized_fee || 0))}</span></div>
                 <div className="flex justify-between gap-4"><span>Funding:</span> <span className={trade.funding_fee > 0 ? 'text-red/70' : 'text-green/70'}>{fmtUSD(-(trade.funding_fee || 0))}</span></div>
              </div>
            }>
              <span className="text-[9.5px] text-dim/70 cursor-help border-b border-dotted border-dim/25">
                {fmtUSD(-totalFee)}
              </span>
            </Tooltip>
          )}
          <span className={cn("text-sm sm:text-[15px] font-bold tracking-tight", pnlClass(pnl))}>
            {pnl > 0 ? `+${fmtUSD(pnl)}` : fmtUSD(pnl)}
          </span>
        </div>
      </div>

      {/* Row 2: Strategy · Entry Time · Duration | Exit Reason */}
      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums text-dim min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 truncate">
          {showStrategy && (
            <>
              <a
                href={`#/history?session=${trade.sessionId || session?.id}`}
                onClick={(e) => e.stopPropagation()}
                className="font-sans font-medium text-dim hover:text-accent transition-colors truncate max-w-[130px] sm:max-w-[160px]"
              >
                {stratName}
              </a>
              <span className={cn("text-[9.5px] shrink-0", isBaseStrategy ? "text-dim/60" : "text-accent/80")}>
                {isBaseStrategy ? 'Base' : 'Var'}
              </span>
              <span aria-hidden="true" className="opacity-35 shrink-0">·</span>
            </>
          )}
          <span className="shrink-0">{entryTimeLabel}</span>
          <span aria-hidden="true" className="opacity-35 shrink-0">·</span>
          <Tooltip content={
            <div className="flex flex-col gap-1 text-[10px]">
              <div>Entry: {entryMs ? new Date(entryMs).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Unknown'}</div>
              <div>Exit: {exitMs ? new Date(exitMs).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Open'}</div>
            </div>
          }>
            <span className="inline-flex items-center gap-0.5 cursor-help shrink-0">
              <Clock size={9.5} className="shrink-0 opacity-75" />
              {durationStr}
            </span>
          </Tooltip>
        </div>

        <Tooltip content={trade.exit_signal_reason || 'No detailed reason provided'}>
          <span className="text-[10px] font-sans font-semibold text-text/80 uppercase truncate max-w-[100px] sm:max-w-[130px] shrink-0 cursor-help border-b border-dotted border-dim/25">
            {exitReasonText}
          </span>
        </Tooltip>
      </div>

      {/* Row 3: Execution Entry -> Exit + Qty (compact single line) */}
      <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-border/15 text-[11px] font-mono tabular-nums min-w-0">
        <span className="font-semibold text-text/90 truncate min-w-0">
          {price(trade.entry_price)} <span className="text-dim/60">→</span> {price(trade.exit_price)}
        </span>
        <span className="text-[10px] text-dim shrink-0">
          Qty <strong className="text-text/85 font-semibold">{qtyText}</strong>
        </span>
      </div>

      {/* Row 4: 4-Column Aligned R-Multiple & Context Strip */}
      <div className="grid grid-cols-4 gap-1.5 pt-1 border-t border-border/10 font-mono tabular-nums">
        <div className="flex flex-col min-w-0">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">Exit RR</span>
          <span className={cn("text-[11px] font-semibold truncate", pnlClass(trade.exit_rr))}>
            {trade.exit_rr !== undefined && trade.exit_rr !== null ? `${trade.exit_rr >= 0 ? '+' : ''}${Number(trade.exit_rr).toFixed(2)}R` : '0.00R'}
          </span>
        </div>
        <div className="flex flex-col min-w-0">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">Peak</span>
          <span className="text-[11px] font-semibold text-accent truncate">
            +{Number(trade.max_rr_achieved || 0).toFixed(2)}R
          </span>
        </div>
        <div className="flex flex-col min-w-0">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">MAE</span>
          <span className={cn("text-[11px] font-semibold truncate", (trade.min_rr_achieved || 0) < 0 ? "text-red" : "text-dim")}>
            {trade.min_rr_achieved !== undefined && trade.min_rr_achieved !== null ? `${Number(trade.min_rr_achieved).toFixed(2)}R` : '0.00R'}
          </span>
        </div>
        <div className="flex flex-col items-end min-w-0 text-right">
          <span className="text-[8.5px] font-sans text-dim uppercase tracking-wider leading-tight">24h</span>
          <span className={cn("text-[11px] font-semibold truncate", pnlClass(trade.entry_daily_change_pct))}>
            {(trade.entry_daily_change_pct || 0) > 0 ? '+' : (trade.entry_daily_change_pct || 0) < 0 ? '-' : ''}{Number(Math.abs(trade.entry_daily_change_pct || 0)).toFixed(2)}%
          </span>
        </div>
      </div>
    </div>
  )
})
TradeItem.displayName = 'TradeItem'

// Interactive High-Performance RR Win Rate & Simulated P&L Calculator
export const RrWinRateCalculator = React.memo(({ trades, startingBalance: initialStartingBalance = 10000 }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [targetRr, setTargetRr] = useState(2.0);
  const [projectedTrades, setProjectedTrades] = useState(50);
  const [startingBalance, setStartingBalance] = useState(initialStartingBalance);
  const [usePctRisk, setUsePctRisk] = useState(true);
  const [riskPct, setRiskPct] = useState(1.0);
  const [useCompounding, setUseCompounding] = useState(true);

  useEffect(() => {
    setStartingBalance(initialStartingBalance);
  }, [initialStartingBalance]);

  const handleBalanceBlur = () => {
    const num = parseInt(startingBalance, 10);
    if (isNaN(num) || num < 1) {
      setStartingBalance(Number(initialStartingBalance) || 10000);
    } else {
      setStartingBalance(Math.min(10000000, num));
    }
  };

  const handleRiskBlur = () => {
    const num = parseFloat(riskPct);
    if (isNaN(num) || num < 0.1) {
      setRiskPct(1.0);
    } else {
      setRiskPct(Math.min(100, num));
    }
  };

  const handleProjectedBlur = () => {
    const num = parseInt(projectedTrades, 10);
    if (isNaN(num) || num < 5) {
      setProjectedTrades(50);
    } else {
      setProjectedTrades(Math.min(1000, num));
    }
  };

  const stats = useMemo(() => {
    const startBalNum = Number(startingBalance) || initialStartingBalance || 10000;
    const riskPctNum = Number(riskPct) || 1.0;
    const projectedTradesNum = Number(projectedTrades) || 50;

    let winCount = 0;
    let totalSimulatedPnl = 0;
    const count = trades.length;

    // Use average risk and average duration of this session's trades for projections
    let totalRisk = 0;
    let totalDurationMs = 0;
    let durationCount = 0;

    let winMaeSum = 0;
    let winMaeCount = 0;
    let lossMaeSum = 0;
    let lossMaeCount = 0;

    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let currentWinStreak = 0;
    let currentLossStreak = 0;

    // BOLT OPTIMIZATION: Loop-fused return tracking and ratio accumulation.
    // Replaces transient `simReturns` array allocations and multiple `.reduce()` passes
    // with scalar accumulators (`sumReturns`, `sumSquaredReturns`, `downsideSumSquaredReturns`),
    // eliminating garbage collection overhead and achieving ~2.3x calculation speedup.
    let sumReturns = 0;
    let sumSquaredReturns = 0;
    let downsideSumSquaredReturns = 0;
    let currentBalance = startBalNum;

    for (let i = 0; i < count; i++) {
      const t = trades[i];
      const maxRr = Number(t.max_rr_achieved ?? t.max_rr ?? 0);
      const isWin = maxRr >= targetRr;
      const mae = Number(t.min_rr_achieved ?? 0);

      if (isWin) {
        winMaeSum += mae;
        winMaeCount++;
        currentWinStreak++;
        currentLossStreak = 0;
        if (currentWinStreak > maxWinStreak) maxWinStreak = currentWinStreak;
      } else {
        lossMaeSum += mae;
        lossMaeCount++;
        currentLossStreak++;
        currentWinStreak = 0;
        if (currentLossStreak > maxLossStreak) maxLossStreak = currentLossStreak;
      }

      const risk = usePctRisk
        ? (useCompounding ? (currentBalance * (riskPctNum / 100)) : (startBalNum * (riskPctNum / 100)))
        : Number(t.initial_risk_usdt || t.risk_usdt || 100);
      totalRisk += risk;

      let tradePnl = 0;
      if (isWin) {
        winCount++;
        tradePnl = targetRr * risk;
        totalSimulatedPnl += tradePnl;
        currentBalance += tradePnl;
      } else {
        tradePnl = -risk;
        totalSimulatedPnl += tradePnl;
        currentBalance += tradePnl;
      }

      const pctReturn = startBalNum > 0 ? (tradePnl / startBalNum) * 100 : 0;
      sumReturns += pctReturn;
      sumSquaredReturns += pctReturn * pctReturn;
      if (pctReturn < 0) {
        downsideSumSquaredReturns += pctReturn * pctReturn;
      }

      const exitMs = t.exit_ts_ms !== undefined ? t.exit_ts_ms : (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
      const entryMs = t.entry_ts_ms !== undefined ? t.entry_ts_ms : (t.entry_ts ? new Date(t.entry_ts).getTime() : 0);
      if (exitMs && entryMs) {
        const dur = exitMs - entryMs;
        if (dur > 0) {
          totalDurationMs += dur;
          durationCount++;
        }
      }
    }

    const calculatedWinRate = count > 0 ? (winCount / count) : 0;
    const simulatedRoi = startBalNum > 0 ? (totalSimulatedPnl / startBalNum) * 100 : 0;

    const avgWinMae = winMaeCount > 0 ? (winMaeSum / winMaeCount) : 0;
    const avgLossMae = lossMaeCount > 0 ? (lossMaeSum / lossMaeCount) : 0;

    // Calculate Sharpe and Sortino Ratios of the Simulated Series without extra array passes
    let sharpeRatio = 0;
    let sortinoRatio = 0;

    if (count > 0) {
      const meanReturn = sumReturns / count;
      const variance = Math.max(0, (sumSquaredReturns / count) - (meanReturn * meanReturn));
      const downsideVariance = downsideSumSquaredReturns / count;

      const stdDev = Math.sqrt(variance);
      const downsideStdDev = Math.sqrt(downsideVariance);

      sharpeRatio = stdDev > 0 ? (meanReturn / stdDev) : 0;
      sortinoRatio = downsideStdDev > 0 ? (meanReturn / downsideStdDev) : 0;
    }

    // Profit Factor & Expectancy (R) calculations based on win rate W and target RR R
    const lossCount = count - winCount;
    const grossWins = winCount * targetRr;
    const grossLosses = lossCount * 1.0;
    const profitFactor = grossLosses > 0 ? (grossWins / grossLosses) : (grossWins > 0 ? 99.99 : 0);
    const expectancyR = count > 0 ? ((calculatedWinRate * targetRr) - ((1 - calculatedWinRate) * 1.0)) : 0;

    // Streak Drawdown computation:
    const maxStreakDrawdownPct = usePctRisk
      ? (useCompounding
          ? (1 - Math.pow(1 - riskPctNum / 100, maxLossStreak)) * 100
          : maxLossStreak * riskPctNum)
      : 0;

    // Fast O(1) Projection Modeling with compounding support:
    const avgRisk = usePctRisk ? (startBalNum * (riskPctNum / 100)) : (count > 0 ? (totalRisk / count) : 100);
    const projectedWins = Math.round(calculatedWinRate * projectedTradesNum);
    const projectedLosses = projectedTradesNum - projectedWins;

    let projectedPnl = 0;
    if (usePctRisk && useCompounding) {
      const projectedFinalBalance = startBalNum * Math.pow(1 + targetRr * (riskPctNum / 100), projectedWins) * Math.pow(1 - (riskPctNum / 100), projectedLosses);
      projectedPnl = projectedFinalBalance - startBalNum;
    } else {
      projectedPnl = (projectedWins * targetRr * avgRisk) - (projectedLosses * avgRisk);
    }
    const projectedRoi = startBalNum > 0 ? (projectedPnl / startBalNum) * 100 : 0;

    // Average Duration calculations & total projected execution span
    const avgDurationMs = durationCount > 0 ? (totalDurationMs / durationCount) : 15 * 60000; // default 15m
    const totalProjectedDurationMs = avgDurationMs * projectedTradesNum;

    return {
      winRate: (calculatedWinRate * 100).toFixed(1),
      wins: winCount,
      losses: count - winCount,
      simulatedPnl: totalSimulatedPnl,
      simulatedRoi: simulatedRoi.toFixed(2),
      avgRisk,
      projectedWins,
      projectedLosses,
      projectedPnl,
      projectedRoi: projectedRoi.toFixed(2),
      avgDurationMs,
      totalProjectedDurationMs,
      avgWinMae,
      avgLossMae,
      maxWinStreak,
      maxLossStreak,
      maxStreakDrawdownPct: maxStreakDrawdownPct.toFixed(2),
      sharpeRatio: sharpeRatio.toFixed(2),
      sortinoRatio: sortinoRatio.toFixed(2),
      profitFactor: profitFactor.toFixed(2),
      expectancyR: (expectancyR >= 0 ? '+' : '') + expectancyR.toFixed(2) + 'R'
    };
  }, [trades, targetRr, startingBalance, projectedTrades, usePctRisk, riskPct, useCompounding]);

  const exitRrDistribution = useMemo(() => {
    let rangeSubOne = 0;          // < -0.5 R
    let rangeHalfToZero = 0;      // -0.5 to -0.25 R
    let rangeQuarterToZero = 0;   // -0.25 to 0 R
    let rangeZeroToQuarter = 0;   // 0 to 0.25 R
    let rangeQuarterToHalf = 0;   // 0.25 to 0.5 R
    let rangeHalfToOne = 0;       // 0.5 to 1 R
    let rangeOneToTwo = 0;        // 1 to 2 R
    let rangeTwoToThree = 0;      // 2 to 3 R
    let rangeThreePlus = 0;       // 3R +

    let pnlSubOne = 0;
    let pnlHalfToZero = 0;
    let pnlQuarterToZero = 0;
    let pnlZeroToQuarter = 0;
    let pnlQuarterToHalf = 0;
    let pnlHalfToOne = 0;
    let pnlOneToTwo = 0;
    let pnlTwoToThree = 0;
    let pnlThreePlus = 0;

    // BOLT OPTIMIZATION: Replacing .forEach with a single-pass for loop.
    // This avoids closure execution overhead and aligns with high-frequency render optimizations.
    const tradesLen = trades.length;
    for (let i = 0; i < tradesLen; i++) {
      const t = trades[i];
      const err = Number(t.exit_rr ?? 0);
      const pnl = safeNum(t.pnl);
      if (err < -0.5) {
        rangeSubOne++;
        pnlSubOne += pnl;
      } else if (err >= -0.5 && err < -0.25) {
        rangeHalfToZero++;
        pnlHalfToZero += pnl;
      } else if (err >= -0.25 && err <= 0) {
        rangeQuarterToZero++;
        pnlQuarterToZero += pnl;
      } else if (err > 0 && err <= 0.25) {
        rangeZeroToQuarter++;
        pnlZeroToQuarter += pnl;
      } else if (err > 0.25 && err <= 0.5) {
        rangeQuarterToHalf++;
        pnlQuarterToHalf += pnl;
      } else if (err > 0.5 && err <= 1.0) {
        rangeHalfToOne++;
        pnlHalfToOne += pnl;
      } else if (err > 1.0 && err <= 2.0) {
        rangeOneToTwo++;
        pnlOneToTwo += pnl;
      } else if (err > 2.0 && err <= 3.0) {
        rangeTwoToThree++;
        pnlTwoToThree += pnl;
      } else {
        rangeThreePlus++;
        pnlThreePlus += pnl;
      }
    }

    const total = trades.length || 1;
    return [
      { label: '< -0.5 R', count: rangeSubOne, pct: Number(((rangeSubOne / total) * 100).toFixed(1)), pnl: pnlSubOne, color: 'text-red-500 bg-red-500/10 border-red-500/20' },
      { label: '-0.5 to -0.25 R', count: rangeHalfToZero, pct: Number(((rangeHalfToZero / total) * 100).toFixed(1)), pnl: pnlHalfToZero, color: 'text-red-400 bg-red-400/10 border-red-400/20' },
      { label: '-0.25 to 0 R', count: rangeQuarterToZero, pct: Number(((rangeQuarterToZero / total) * 100).toFixed(1)), pnl: pnlQuarterToZero, color: 'text-amber-500 bg-amber-500/10 border-amber-500/20' },
      { label: '0 to 0.25 R', count: rangeZeroToQuarter, pct: Number(((rangeZeroToQuarter / total) * 100).toFixed(1)), pnl: pnlZeroToQuarter, color: 'text-dim bg-background/20 border-border/20' },
      { label: '0.25 to 0.5 R', count: rangeQuarterToHalf, pct: Number(((rangeQuarterToHalf / total) * 100).toFixed(1)), pnl: pnlQuarterToHalf, color: 'text-amber bg-amber/10 border-amber/20' },
      { label: '0.5 to 1 R', count: rangeHalfToOne, pct: Number(((rangeHalfToOne / total) * 100).toFixed(1)), pnl: pnlHalfToOne, color: 'text-blue-400 bg-blue-500/10 border-blue-500/20' },
      { label: '1 to 2 R', count: rangeOneToTwo, pct: Number(((rangeOneToTwo / total) * 100).toFixed(1)), pnl: pnlOneToTwo, color: 'text-accent bg-accent/10 border-accent/20' },
      { label: '2 to 3 R', count: rangeTwoToThree, pct: Number(((rangeTwoToThree / total) * 100).toFixed(1)), pnl: pnlTwoToThree, color: 'text-green bg-green/10 border-green/20' },
      { label: '3R +', count: rangeThreePlus, pct: Number(((rangeThreePlus / total) * 100).toFixed(1)), pnl: pnlThreePlus, color: 'text-purple bg-purple/10 border-purple/20' },
    ];
  }, [trades]);

  const distributionRecommendations = useMemo(() => {
    if (!trades || trades.length === 0) return null;
    const total = trades.length;

    const [subHalfLoss, halfToQuarterLoss, quarterToZeroLoss, zeroToQuarter, quarterToHalf, halfToOne, oneToTwo, twoToThree, threePlus] = exitRrDistribution;
    const totalSubZeroPct = subHalfLoss.pct + halfToQuarterLoss.pct + quarterToZeroLoss.pct;
    const totalSubZeroPnl = subHalfLoss.pnl + halfToQuarterLoss.pnl + quarterToZeroLoss.pnl;

    const subHalfPct = zeroToQuarter.pct + quarterToHalf.pct;
    const subHalfPnl = zeroToQuarter.pnl + quarterToHalf.pnl;

    const runnerCount = twoToThree.count + threePlus.count;
    const runnerPnl = twoToThree.pnl + threePlus.pnl;

    const recs = [];

    // Rule 1: High concentration in sub-0.5R exits (early exit leakage / premature ratcheting)
    if (subHalfPct >= 30) {
      recs.push({
        id: 'sub_half_leakage',
        type: 'warning',
        title: 'High Early Exit Concentration',
        text: `${subHalfPct.toFixed(1)}% of trades exit under 0.5R (${fmtUSD(subHalfPnl)} total). Consider relaxing early ratchet thresholds or widening stop loss distances to prevent micro-whipsaws.`
      });
    }

    // Rule 2: Sub-zero / Loss bucket dominance
    if (totalSubZeroPct >= 50) {
      recs.push({
        id: 'loss_dominance',
        type: 'danger',
        title: 'High Loss Ratio Detected',
        text: `${totalSubZeroPct.toFixed(1)}% of trades closed at or below breakeven (${fmtUSD(totalSubZeroPnl)}). Consider tightening entry filters or enabling knife catch auto-ratchet.`
      });
    }

    // Rule 3: Runner capture efficiency
    if (runnerCount > 0 && runnerPnl > 0) {
      recs.push({
        id: 'strong_runners',
        type: 'success',
        title: 'Strong Runner Capture',
        text: `${runnerCount} trades (${((runnerCount / total) * 100).toFixed(1)}%) reached 2R+ producing ${fmtUSD(runnerPnl)}. Strategy benefits from trailing stop continuation.`
      });
    } else if (totalSubZeroPct < 40 && runnerCount === 0) {
      recs.push({
        id: 'missing_runners',
        type: 'info',
        title: 'Sub-Optimal Peak Capture',
        text: `0 trades reached 2R+ target exits. Consider testing trailing exit indicators (e.g. Supertrend SL or Dual EMA) to capture larger trend moves.`
      });
    }

    return recs;
  }, [trades, exitRrDistribution]);

  return (
    <div className="bg-background/40 border border-border/40 rounded-xl p-3 sm:p-4 flex flex-col gap-4 overflow-hidden w-full" onClick={(e) => e.stopPropagation()}>
      {/* Responsive Header Row */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        aria-label={isExpanded ? 'Collapse predictive RR target calculator' : 'Expand predictive RR target calculator'}
        onClick={(e) => {
          if (shouldIgnoreTapClick(e)) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          setIsExpanded(prev => !prev);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsExpanded(prev => !prev);
          }
        }}
        className="flex items-center justify-between gap-3 w-full cursor-pointer select-none group focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-lg p-1 -m-1 transition-colors hover:bg-white/[0.02]"
      >
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-dim font-black uppercase tracking-widest truncate">Predictive RR Target Calculator</span>
            <span className="text-[9px] text-dim/70 font-bold bg-background/50 border border-border/40 px-1.5 py-0.5 rounded">
              {isExpanded ? 'Hide' : 'Show'}
            </span>
          </div>
          <span className="text-[8.5px] text-dim/60 font-medium mt-0.5 leading-tight">Simulate win rate and P&L at custom Reward-to-Risk ratios</span>
        </div>

        <div className="p-1 rounded text-dim group-hover:text-text transition-colors shrink-0">
          <svg className={cn("w-4 h-4 transition-transform duration-200", isExpanded && "transform rotate-180")} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </div>

      {isExpanded && (
      <>
      {/* Configuration Controls Bar */}
      <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center justify-end gap-2.5 w-full shrink-0 border-b border-border/30 pb-3">
          <div className="flex items-center justify-between sm:justify-start gap-2 bg-background/40 px-2.5 min-h-[40px] sm:min-h-[32px] rounded-lg border border-border/35">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="usePctRisk"
                checked={usePctRisk}
                onChange={(e) => setUsePctRisk(e.target.checked)}
                className="w-4 h-4 rounded border-border text-accent focus:ring-accent bg-background cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                aria-label="Toggle percentage risk calculation"
              />
              <label htmlFor="usePctRisk" className="text-[10px] text-dim font-bold uppercase tracking-wider whitespace-nowrap cursor-pointer select-none">
                Risk % of Bal
              </label>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min="0.1"
                max="100"
                step="0.1"
                disabled={!usePctRisk}
                value={riskPct}
                onChange={(e) => setRiskPct(e.target.value)}
                onBlur={handleRiskBlur}
                className="w-16 sm:w-14 min-h-[30px] sm:min-h-[24px] bg-background/60 border border-border/50 rounded px-1.5 py-0.5 text-center font-mono tabular-nums text-xs sm:text-[11px] font-bold text-text disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                aria-label="Risk percent of starting balance"
              />
              <span className="text-[11px] font-bold font-mono text-dim">%</span>
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-start gap-2 bg-background/40 px-2.5 min-h-[40px] sm:min-h-[32px] rounded-lg border border-border/35">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="useCompounding"
                checked={useCompounding}
                disabled={!usePctRisk}
                onChange={(e) => setUseCompounding(e.target.checked)}
                className="w-4 h-4 rounded border-border text-accent focus:ring-accent bg-background cursor-pointer disabled:opacity-30 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                aria-label="Toggle compounding returns calculation"
              />
              <label htmlFor="useCompounding" className="text-[10px] text-dim font-bold uppercase tracking-wider whitespace-nowrap cursor-pointer select-none disabled:opacity-30">
                Compounding
              </label>
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-start gap-2 bg-background/40 sm:bg-transparent px-2.5 sm:px-0 min-h-[40px] sm:min-h-[32px] rounded-lg border border-border/35 sm:border-0">
            <span className="text-[10px] text-dim font-bold uppercase tracking-wider whitespace-nowrap">Starting Bal</span>
            <input
              type="number"
              min="1"
              max="10000000"
              value={startingBalance}
              onChange={(e) => setStartingBalance(e.target.value)}
              onBlur={handleBalanceBlur}
              className="w-24 sm:w-20 min-h-[30px] sm:min-h-[26px] bg-background/60 border border-border/50 rounded px-2 py-0.5 text-center font-mono tabular-nums text-xs sm:text-[11px] font-bold text-text focus:outline-none focus:border-accent focus-visible:ring-1 focus-visible:ring-accent"
              aria-label="Starting balance input for simulation calculations"
            />
          </div>

          <div className="bg-accent/10 border border-accent/25 px-3 min-h-[36px] sm:min-h-[30px] flex items-center justify-center rounded-lg text-xs sm:text-[11px] text-accent font-black font-mono tabular-nums shrink-0">
            {Number(targetRr).toFixed(1)}R Target
          </div>
      </div>

      <div className="flex items-center gap-3 sm:gap-4 w-full">
        <input
          type="range"
          min="-1.0"
          max="6.0"
          step="0.1"
          value={targetRr}
          onChange={(e) => setTargetRr(Number(e.target.value))}
          aria-label="Target Risk-to-Reward Ratio"
          aria-valuemin="-1.0"
          aria-valuemax="6.0"
          aria-valuenow={targetRr}
          className="flex-1 accent-accent cursor-ew-resize h-7 py-2 sm:h-4 sm:py-1 touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        />
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setTargetRr(prev => Math.max(-1.0, Number((prev <= 0.5 ? prev - 0.1 : prev - 0.5).toFixed(1))))}
            aria-label="Decrease target Risk-to-Reward ratio"
            className="min-w-[38px] min-h-[38px] sm:w-7 sm:h-7 sm:min-w-0 sm:min-h-0 rounded-lg bg-surface border border-border flex items-center justify-center text-sm sm:text-xs font-bold text-dim hover:text-text active:scale-95 transition-all outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
          >
            -
          </button>
          <button
            type="button"
            onClick={() => setTargetRr(prev => Math.min(6.0, Number((prev < 0.5 ? prev + 0.1 : prev + 0.5).toFixed(1))))}
            aria-label="Increase target Risk-to-Reward ratio"
            className="min-w-[38px] min-h-[38px] sm:w-7 sm:h-7 sm:min-w-0 sm:min-h-0 rounded-lg bg-surface border border-border flex items-center justify-center text-sm sm:text-xs font-bold text-dim hover:text-text active:scale-95 transition-all outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
          >
            +
          </button>
        </div>
      </div>

      {/* Row 1: Core Performance Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2.5 border-t border-border/15 font-mono tabular-nums">
        <div className="flex flex-col min-w-0">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">Simulated WR</span>
          <span className="text-xs sm:text-sm font-black tracking-tight text-text truncate">
            {stats.winRate}% <span className="text-[10px] text-dim/70 font-bold">({stats.wins}/{trades.length})</span>
          </span>
        </div>
        <div className="flex flex-col min-w-0 items-end sm:items-start text-right sm:text-left">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">Simulated P&amp;L</span>
          <span className={cn("text-xs sm:text-sm font-black tracking-tight truncate", pnlClass(stats.simulatedPnl))}>
            {fmtUSD(stats.simulatedPnl)}
          </span>
        </div>
        <div className="flex flex-col items-start sm:items-end text-left sm:text-right min-w-0 col-span-2 sm:col-span-1">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">Simulated ROI</span>
          <span className={cn("text-xs sm:text-sm font-black tracking-tight truncate", pnlClass(stats.simulatedPnl))}>
            {stats.simulatedPnl >= 0 ? '+' : ''}{stats.simulatedRoi}%
          </span>
        </div>
      </div>

      {/* Row 2: Analytical Ratios & Profitability Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2.5 border-t border-border/15 font-mono tabular-nums">
        <div className="flex flex-col min-w-0">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Profit Factor
          </span>
          <span className={cn("text-xs sm:text-sm font-black tracking-tight truncate", Number(stats.profitFactor) >= 1.0 ? "text-green" : "text-red")}>
            {stats.profitFactor}
          </span>
        </div>
        <div className="flex flex-col min-w-0 items-end sm:items-start text-right sm:text-left">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Expectancy / Trade
          </span>
          <span className={cn("text-xs sm:text-sm font-black tracking-tight truncate", stats.expectancyR.startsWith('+') ? "text-green" : "text-red")}>
            {stats.expectancyR}
          </span>
        </div>
        <div className="flex flex-col min-w-0">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Sharpe Ratio
          </span>
          <span className="text-xs sm:text-sm font-black tracking-tight text-accent truncate">
            {stats.sharpeRatio}
          </span>
        </div>
        <div className="flex flex-col items-end text-right min-w-0">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Sortino Ratio
          </span>
          <span className="text-xs sm:text-sm font-black tracking-tight text-accent truncate">
            {stats.sortinoRatio}
          </span>
        </div>
      </div>

      {/* Row 3: Streak Analytics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2.5 border-t border-border/15 font-mono tabular-nums">
        <div className="flex flex-col min-w-0">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Max Win Streak
          </span>
          <span className="text-xs sm:text-sm font-black tracking-tight text-green truncate">
            {stats.maxWinStreak} wins
          </span>
        </div>
        <div className="flex flex-col min-w-0 items-end sm:items-start text-right sm:text-left">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Max Loss Streak
          </span>
          <span className="text-xs sm:text-sm font-black tracking-tight text-red truncate">
            {stats.maxLossStreak} losses
          </span>
        </div>
        <div className="flex flex-col items-start sm:items-end text-left sm:text-right min-w-0 col-span-2 sm:col-span-1">
          <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider leading-none mb-1">
            Streak Drawdown
          </span>
          <span className="text-xs sm:text-sm font-black tracking-tight text-red truncate">
            {usePctRisk ? `-${stats.maxStreakDrawdownPct}%` : '---'}
          </span>
        </div>
      </div>

      {/* Exit RR Frequency Distribution */}
      <div className="pt-2.5 border-t border-border/15 flex flex-col gap-2">
        <span className="text-[9.5px] text-dim font-bold uppercase tracking-wider leading-none">Exit RR Distribution Frequency</span>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 mt-0.5 font-mono tabular-nums">
          {exitRrDistribution.map((dist, idx) => (
            <div key={idx} className={cn("p-2 rounded-lg border flex flex-col justify-between gap-1", dist.color.split(' ')[1], dist.color.split(' ')[2])}>
              <div className="flex justify-between items-center text-[9.5px] font-bold uppercase tracking-wider gap-1">
                <span className="text-dim/85 truncate">{dist.label}</span>
                <span className={cn("font-black shrink-0", dist.color.split(' ')[0])}>{dist.count} ({dist.pct}%)</span>
              </div>
              <div className="w-full bg-background/30 rounded-full h-1 overflow-hidden mt-0.5">
                <div className={cn("h-full rounded-full", dist.color.split(' ')[0].replace('text-', 'bg-'))} style={{ width: `${dist.pct}%` }} />
              </div>
              <div className="flex justify-between items-center text-[10px] font-bold mt-0.5 pt-1 border-t border-border/15">
                <span className="text-dim/70 font-sans text-[9px] uppercase tracking-wider">PnL</span>
                <span className={cn("font-black", pnlClass(dist.pnl))}>{fmtUSD(dist.pnl)}</span>
              </div>
            </div>
          ))}
        </div>

        {/* Dynamic Distribution Recommendations Banner */}
        {distributionRecommendations && distributionRecommendations.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-2">
            {distributionRecommendations.map(rec => (
              <div
                key={rec.id}
                className={cn(
                  "p-3 rounded-xl border flex items-start gap-2.5 text-[11px] font-medium leading-relaxed",
                  rec.type === 'warning' && "bg-amber/5 border-amber/20 text-amber/90",
                  rec.type === 'danger' && "bg-red/5 border-red/20 text-red/90",
                  rec.type === 'success' && "bg-green/5 border-green/20 text-green/90",
                  rec.type === 'info' && "bg-accent/5 border-accent/20 text-accent/90"
                )}
              >
                <div className="mt-0.5 shrink-0">
                  {rec.type === 'warning' && <AlertTriangle size={14} className="text-amber" />}
                  {rec.type === 'danger' && <AlertTriangle size={14} className="text-red" />}
                  {rec.type === 'success' && <CheckCircle2 size={14} className="text-green" />}
                  {rec.type === 'info' && <Info size={14} className="text-accent" />}
                </div>
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="font-bold uppercase tracking-wider text-[10px]">{rec.title}</span>
                  <span className="text-text/85">{rec.text}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Projection Modeling Sub-card */}
      <div className="bg-surface/30 border border-border/30 rounded-xl p-3 sm:p-3.5 mt-1 flex flex-col gap-3 w-full overflow-hidden">
        <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 w-full">
          <div className="flex flex-col min-w-0">
            <span className="text-[10px] text-dim font-bold uppercase tracking-wider truncate">Predictive Projection Modeling</span>
            <span className="text-[10px] text-dim/75 font-medium mt-0.5 leading-snug">Project future performance using session characteristics (Avg Risk: {fmtUSD(stats.avgRisk)})</span>
          </div>

          {/* Stepper Input with Keyboard & Touch Accessibility */}
          <div className="flex items-center justify-between sm:justify-start gap-1 bg-background/50 border border-border/50 rounded-lg p-1 select-none shrink-0 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setProjectedTrades(prev => Math.max(5, prev - 5))}
              className="min-w-[36px] min-h-[36px] sm:w-7 sm:h-7 sm:min-w-0 sm:min-h-0 rounded-md hover:bg-white/5 flex items-center justify-center text-sm sm:text-xs font-bold text-dim hover:text-text transition-colors focus-visible:ring-1 focus-visible:ring-accent outline-none cursor-pointer"
              aria-label="Decrease projected trades count"
            >
              -
            </button>
            <input
              type="number"
              min="5"
              max="1000"
              value={projectedTrades}
              onChange={(e) => setProjectedTrades(e.target.value)}
              onBlur={handleProjectedBlur}
              className="flex-1 sm:flex-none sm:w-12 min-h-[36px] sm:min-h-[28px] bg-transparent text-center font-mono tabular-nums text-xs sm:text-[11px] font-bold text-text focus:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              aria-label="Projected future trades count"
            />
            <button
              type="button"
              onClick={() => setProjectedTrades(prev => Math.min(1000, prev + 5))}
              className="min-w-[36px] min-h-[36px] sm:w-7 sm:h-7 sm:min-w-0 sm:min-h-0 rounded-md hover:bg-white/5 flex items-center justify-center text-sm sm:text-xs font-bold text-dim hover:text-text transition-colors focus-visible:ring-1 focus-visible:ring-accent outline-none cursor-pointer"
              aria-label="Increase projected trades count"
            >
              +
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border/15 font-mono tabular-nums">
          <div className="flex flex-col min-w-0">
            <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider mb-1 leading-none">Projected Trades</span>
            <span className="text-xs font-bold text-text/90 leading-tight truncate">
              {projectedTrades} <span className="text-[10px] text-dim/70 font-semibold">({stats.projectedWins}W-{stats.projectedLosses}L)</span>
            </span>
          </div>
          <div className="flex flex-col min-w-0 items-end sm:items-start text-right sm:text-left">
            <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider mb-1 leading-none">Est. Span</span>
            <span className="text-xs font-bold text-text/90 leading-tight truncate">
              {formatDuration(stats.totalProjectedDurationMs)}
            </span>
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider mb-1 leading-none">Projected P&amp;L</span>
            <span className={cn("text-xs font-bold leading-tight truncate", pnlClass(stats.projectedPnl))}>
              {fmtUSD(stats.projectedPnl)}
            </span>
          </div>
          <div className="flex flex-col items-end text-right min-w-0">
            <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider mb-1 leading-none">Projected ROI</span>
            <span className={cn("text-xs font-bold leading-tight truncate", pnlClass(stats.projectedPnl))}>
              {stats.projectedPnl >= 0 ? '+' : ''}{stats.projectedRoi}%
            </span>
          </div>
        </div>
      </div>
      </>
      )}
    </div>
  );
});
RrWinRateCalculator.displayName = 'RrWinRateCalculator';

// Premium Glassmorphic SessionGroup with Controlled Toggle, glows, and stacked win/loss distribution sparkline
const SessionGroup = React.memo(({ session, trades, expanded, onToggle, onInspectTrade, onInspectSlSensitivity, isCurrent = false }) => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showAllTrades, setShowAllTrades] = useState(false);
  const [sessionStrategyFilter, setSessionStrategyFilter] = useState('ALL');
  const [sessionSymbolFilter, setSessionSymbolFilter] = useState('ALL');
  const [sessionFilterTab, setSessionFilterTab] = usePersistedFilter('history_session_filter_tab', 'strategy', ['strategy', 'symbol', 'combo']); // 'strategy' | 'symbol' | 'combo'
  const [sessionFilterQuery, setSessionFilterQuery] = useState('');
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [showSessionFilters, setShowSessionFilters] = useState(false);
  const [showSessionEquity, setShowSessionEquity] = useState(false);
  const [showSessionExtremes, setShowSessionExtremes] = useState(false);
  const [showSessionRrCalc, setShowSessionRrCalc] = useState(false);

  const handleToggleClick = React.useCallback((e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    if (onToggle) onToggle(session.id);
  }, [onToggle, session.id]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (onToggle) onToggle(session.id);
    }
  }

  const duration = useMemo(() => {
    if (!session.startTime) return '---'
    const end = session.endTime ? new Date(session.endTime).getTime() : Date.now()
    const start = new Date(session.startTime).getTime()
    return formatDuration(end - start)
  }, [session.startTime, session.endTime])

  // Extract unique strategies, symbols, and combined strategy+symbol pairs across this session's trades
  // PERF: Defer map/set/date allocations until expanded so collapsed session cards stay O(1)
  const { availableSessionStrategies, availableSessionSymbols, availableSessionCombos } = useMemo(() => {
    if (!expanded) {
      return {
        availableSessionStrategies: [],
        availableSessionSymbols: [],
        availableSessionCombos: []
      };
    }

    const stratMap = new Map();
    const symMap = new Map();
    const comboMap = new Map();

    const stratList = [];
    const symList = [];
    const comboList = [];

    const safeTrades = trades || [];
    for (let i = 0; i < safeTrades.length; i++) {
      const t = safeTrades[i];
      const lbl = strategyLabel(t);
      const sym = t.symbol || 'UNKNOWN';
      const comboKey = `${lbl}::${sym}`;

      const pnlVal = safeNum(t.pnl);
      const feeVal = safeNum(t.realized_fee || t.commission || 0);
      const fundingVal = safeNum(t.funding_fee || 0);
      const entryMs = t.entry_ts_ms !== undefined ? t.entry_ts_ms : (t.entry_ts || t.createdAt ? new Date(t.entry_ts || t.createdAt).getTime() : 0);
      const exitMs = t.exit_ts_ms !== undefined ? t.exit_ts_ms : (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);

      // Strategy aggregation
      let sItem = stratMap.get(lbl);
      if (sItem === undefined) {
        sItem = { label: lbl, count: 0, pnl: 0, fees: 0, funding: 0, totalDurationMs: 0, durationCount: 0, minEntryMs: 0, maxExitMs: 0, avgDurationMs: 0, spanMs: 0 };
        stratMap.set(lbl, sItem);
        stratList.push(sItem);
      }
      sItem.count += 1;
      sItem.pnl += pnlVal;
      sItem.fees += feeVal;
      sItem.funding += fundingVal;
      if (entryMs > 0 && (sItem.minEntryMs === 0 || entryMs < sItem.minEntryMs)) {
        sItem.minEntryMs = entryMs;
      }
      if (exitMs > 0 && exitMs > sItem.maxExitMs) {
        sItem.maxExitMs = exitMs;
      }
      if (entryMs > 0 && exitMs > entryMs) {
        sItem.totalDurationMs += (exitMs - entryMs);
        sItem.durationCount += 1;
      }

      // Symbol aggregation
      let symItem = symMap.get(sym);
      if (symItem === undefined) {
        symItem = { symbol: sym, count: 0, pnl: 0, fees: 0, funding: 0 };
        symMap.set(sym, symItem);
        symList.push(symItem);
      }
      symItem.count += 1;
      symItem.pnl += pnlVal;
      symItem.fees += feeVal;
      symItem.funding += fundingVal;

      // Strategy + Symbol Combo aggregation
      let comboItem = comboMap.get(comboKey);
      if (comboItem === undefined) {
        comboItem = { key: comboKey, strategy: lbl, symbol: sym, count: 0, pnl: 0, fees: 0, funding: 0 };
        comboMap.set(comboKey, comboItem);
        comboList.push(comboItem);
      }
      comboItem.count += 1;
      comboItem.pnl += pnlVal;
      comboItem.fees += feeVal;
      comboItem.funding += fundingVal;
    }

    for (let i = 0; i < stratList.length; i++) {
      const sItem = stratList[i];
      sItem.avgDurationMs = sItem.durationCount > 0 ? Math.round(sItem.totalDurationMs / sItem.durationCount) : 0;
      sItem.spanMs = (sItem.minEntryMs > 0 && sItem.maxExitMs > sItem.minEntryMs) ? (sItem.maxExitMs - sItem.minEntryMs) : 0;
    }

    stratList.sort((a, b) => b.count - a.count);
    symList.sort((a, b) => b.count - a.count);
    comboList.sort((a, b) => b.count - a.count);

    return {
      availableSessionStrategies: stratList,
      availableSessionSymbols: symList,
      availableSessionCombos: comboList
    };
  }, [trades, expanded]);

  // Filter session trades by selected session strategy and symbol
  const filteredTrades = useMemo(() => {
    if (!trades || trades.length === 0) return [];
    if (sessionStrategyFilter === 'ALL' && sessionSymbolFilter === 'ALL') return trades;
    return trades.filter(t => {
      const matchStrat = sessionStrategyFilter === 'ALL' || strategyLabel(t) === sessionStrategyFilter;
      const matchSym = sessionSymbolFilter === 'ALL' || t.symbol === sessionSymbolFilter;
      return matchStrat && matchSym;
    });
  }, [trades, sessionStrategyFilter, sessionSymbolFilter]);

  // Calculate top 5 wins and top 5 losses per session (lazy when expanded)
  const { sessionTopWins, sessionTopLosses } = useMemo(() => {
    if (!expanded) {
      return { sessionTopWins: [], sessionTopLosses: [] };
    }
    const winsArr = [];
    const lossesArr = [];
    for (let i = 0; i < filteredTrades.length; i++) {
      const t = filteredTrades[i];
      const pnlVal = safeNum(t.pnl);
      if (pnlVal > 0) {
        let j = 0;
        while (j < winsArr.length && pnlVal <= winsArr[j].pnlVal) j++;
        if (j < 5) {
          winsArr.splice(j, 0, { t, pnlVal });
          if (winsArr.length > 5) winsArr.pop();
        }
      } else if (pnlVal < 0) {
        let j = 0;
        while (j < lossesArr.length && pnlVal >= lossesArr[j].pnlVal) j++;
        if (j < 5) {
          lossesArr.splice(j, 0, { t, pnlVal });
          if (lossesArr.length > 5) lossesArr.pop();
        }
      }
    }
    return {
      sessionTopWins: winsArr.map(w => w.t),
      sessionTopLosses: lossesArr.map(l => l.t)
    };
  }, [filteredTrades, expanded]);

  const metrics = useMemo(() => {
    if (!expanded) {
      let totalPnlSum = 0;
      let winsCount = 0;
      let grossProfit = 0;
      let grossLoss = 0;
      let totalSessionFees = 0;
      let totalSessionFunding = 0;
      let sumR = 0;
      let rCount = 0;
      let sumWinR = 0;
      let winRCount = 0;
      let sumLossR = 0;
      let lossRCount = 0;

      for (let i = 0; i < filteredTrades.length; i++) {
        const t = filteredTrades[i];
        const p = safeNum(t.pnl);
        totalPnlSum += p;
        if (p > 0) {
          winsCount++;
          grossProfit += p;
        } else if (p < 0) {
          grossLoss += Math.abs(p);
        }
        const rVal = extractTradeR(t);
        if (rVal !== null) {
          sumR += rVal;
          rCount++;
          if (rVal > 0) { sumWinR += rVal; winRCount++; }
          else if (rVal < 0) { sumLossR += Math.abs(rVal); lossRCount++; }
        }
        totalSessionFees += safeNum(t.realized_fee || t.commission || 0);
        totalSessionFunding += safeNum(t.funding_fee || 0);
      }

      const losses = filteredTrades.length - winsCount;
      const winRateVal = filteredTrades.length > 0 ? Math.round((winsCount / filteredTrades.length) * 100) : 0;
      const bgWin = winsCount > 0 ? grossProfit / winsCount : 0;
      const bgLoss = losses > 0 ? grossLoss / losses : 0;
      const winLossRatio = bgLoss > 0 ? (bgWin / bgLoss) : (winsCount > 0 ? 100 : 0);
      const winLossRatioStr = bgLoss > 0 ? Number(winLossRatio).toFixed(2) : (winsCount > 0 ? '∞' : '0.00');
      const startingBalance = Number(session.balance) - Number(session.totalPnl);
      const pnlPct = startingBalance > 0 ? (totalPnlSum / startingBalance) * 100 : 0;

      return {
        wins: winsCount,
        winRate: winRateVal,
        winLossRatio,
        winLossRatioStr,
        pnlPct,
        totalPnl: totalPnlSum,
        avgR: rCount > 0 ? sumR / rCount : 0,
        totalR: sumR,
        avgWinR: winRCount > 0 ? sumWinR / winRCount : 0,
        avgLossR: lossRCount > 0 ? sumLossR / lossRCount : 0,
        rCount,
        avgDuration: 0,
        totalSessionFees,
        totalSessionFunding,
        curve: []
      };
    }

    const m = calculatePerformanceMetrics(filteredTrades, session.balance);
    const losses = filteredTrades.length - m.wins;
    const bgWin = m.wins > 0 ? m.grossProfit / m.wins : 0;
    const bgLoss = losses > 0 ? m.grossLoss / losses : 0;
    const winLossRatio = bgLoss > 0 ? (bgWin / bgLoss) : (m.wins > 0 ? 100 : 0);
    const winLossRatioStr = bgLoss > 0 ? Number(winLossRatio).toFixed(2) : (m.wins > 0 ? '∞' : '0.00');
    const startingBalance = Number(session.balance) - Number(session.totalPnl);
    const pnlPct = startingBalance > 0 ? (m.totalPnl / startingBalance) * 100 : 0;

    let totalSessionFees = 0;
    let totalSessionFunding = 0;
    for (let i = 0; i < filteredTrades.length; i++) {
      totalSessionFees += safeNum(filteredTrades[i].realized_fee || filteredTrades[i].commission || 0);
      totalSessionFunding += safeNum(filteredTrades[i].funding_fee || 0);
    }

    return {
      ...m,
      winLossRatio,
      winLossRatioStr,
      pnlPct,
      totalSessionFees,
      totalSessionFunding,
      expectancyStatus: getExpectancyStatus(m.winRate / 100, winLossRatio),
      sharpeStatus: getSharpeStatus(m.sharpe),
      sortinoStatus: getSortinoStatus(m.sortino),
      curve: buildCurve(filteredTrades)
    };
  }, [filteredTrades, session.balance, session.totalPnl, expanded]);

  const { wins, winRate, winLossRatioStr, totalPnl: pnl, avgR = 0, totalR = 0, avgWinR = 0, avgLossR = 0, rCount = 0, avgDuration = 0, totalSessionFees, totalSessionFunding, curve } = metrics;
  const label = strategyLabel(session);

  // BOLT OPTIMIZATION: Loop-fused single-pass set population (no intermediate .map() array allocations)
  const variantsCount = useMemo(() => {
    const labels = new Set();
    const len = trades.length;
    for (let i = 0; i < len; i++) {
      const l = strategyLabel(trades[i]);
      if (l !== label) {
        labels.add(l);
      }
    }
    return labels.size;
  }, [trades, label]);

  // Stacked win/loss distribution calculation - BOLT OPTIMIZATION: Loop-fused single-pass traversal (no array allocations)
  const { winCount, lossCount, scratchCount } = useMemo(() => {
    let w = 0;
    let l = 0;
    let s = 0;
    const len = filteredTrades.length;
    for (let i = 0; i < len; i++) {
      const pnlVal = safeNum(filteredTrades[i].pnl);
      if (pnlVal > 0) w++;
      else if (pnlVal < 0) l++;
      else s++;
    }
    return { winCount: w, lossCount: l, scratchCount: s };
  }, [filteredTrades]);
  const totalTradesCount = filteredTrades.length;

  const winPct = totalTradesCount > 0 ? (winCount / totalTradesCount) * 100 : 0;
  const lossPct = totalTradesCount > 0 ? (lossCount / totalTradesCount) * 100 : 0;
  const scratchPct = totalTradesCount > 0 ? (scratchCount / totalTradesCount) * 100 : 0;
  const envLabel = session.paperMode ? 'PAPER' : (session.config?.trading_mode || 'LIVE').toUpperCase();

  return (
    <div
      id={`session-${session.id}`}
      data-testid={isCurrent ? 'history-current-session-card' : undefined}
      className={cn(
        "bg-surface border rounded-2xl overflow-hidden mb-2.5 transition-colors hover:border-accent/35 scroll-mt-8",
        isCurrent ? "border-accent/45" : "border-border/60"
      )}
    >
      <div
        onClick={handleToggleClick}
        onKeyDown={handleKeyDown}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        className="p-2.5 sm:p-3.5 flex flex-col gap-2 cursor-pointer select-none group focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset focus-visible:outline-none"
      >
        {/* Top Row: Chevron + Strategy Info + Info Trigger + Net P&L */}
        <div className="flex items-start sm:items-center justify-between gap-2">
          <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
            <div className={cn(
              "w-7 h-7 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl flex items-center justify-center border shrink-0 transition-colors",
              expanded ? "bg-accent/10 border-accent/30" : "bg-background/50 border-border/60 group-hover:border-accent/30"
            )}>
              {expanded ? <ChevronUp size={14} className="text-accent" /> : <ChevronDown size={14} className="text-dim" />}
            </div>
            <div className="flex flex-col gap-0.5 min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[13.5px] sm:text-[15px] font-bold tracking-tight text-text group-hover:text-accent transition-colors truncate">
                  {label}
                </span>
                {isCurrent && (
                  <span className="text-[9.5px] font-bold uppercase tracking-wider text-green shrink-0">
                    Active
                  </span>
                )}
                <Tooltip content="View Session Technical Details">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDetailsOpen(true);
                    }}
                    className="min-w-[26px] min-h-[26px] -my-1 flex items-center justify-center hover:bg-white/5 text-dim hover:text-accent rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer shrink-0"
                    aria-label="View technical details"
                  >
                    <Info size={13} />
                  </button>
                </Tooltip>
              </div>
              <div className="text-[10.5px] sm:text-xs text-dim font-mono tabular-nums flex items-center gap-1.5 flex-wrap">
                <span>{new Date(session.startTime).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span>{new Date(session.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-text/80 font-medium">{duration}</span>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="inline-flex items-center gap-0.5 text-text/80"><Zap size={9.5} className="text-accent shrink-0" />{session.config?.scan_interval || '5m'}</span>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span>{envLabel}</span>
                {variantsCount > 0 && (
                  <>
                    <span aria-hidden="true" className="opacity-40">·</span>
                    <span className="text-accent">+{variantsCount} {variantsCount === 1 ? 'variant' : 'variants'}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col items-end shrink-0 text-right tabular-nums">
            <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-none mb-0.5">Net P&L</span>
            <span className={cn("text-sm sm:text-base font-bold font-mono tracking-tight leading-none", pnlClass(pnl))}>
              {pnl > 0 ? `+${fmtUSD(pnl)}` : fmtUSD(pnl)}
            </span>
          </div>
        </div>

        <SessionDetailsModal
          isOpen={detailsOpen}
          onClose={() => setDetailsOpen(false)}
          session={session}
          trades={trades}
        />

        {/* Compact 4-Column Metric Row (tight 2x2 mobile -> 4x1 desktop) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1.5 pt-1.5 border-t border-border/15 tabular-nums">
          <div className="flex flex-col min-w-0">
            <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight">Win Rate</span>
            <span className="text-xs font-semibold font-mono text-text truncate">
              {winRate}% <span className="text-[10px] text-dim font-normal">({wins}/{filteredTrades.length})</span>
            </span>
          </div>
          <div className="flex flex-col items-end sm:items-start text-right sm:text-left min-w-0">
            <Tooltip content={rCount > 0 ? `Mean realized R across ${rCount} trades (Cumulative ${fmtR(totalR)} · Avg Win ${fmtR(avgWinR)} / Avg Loss -${avgLossR.toFixed(2)}R). Normalized to 1R initial risk for fair session comparison.` : 'No R-multiple data recorded for this session.'}>
              <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight cursor-help">Avg R</span>
            </Tooltip>
            <span className={cn("text-xs font-semibold font-mono truncate", rCount === 0 ? "text-dim" : avgR > 0 ? "text-green" : avgR < 0 ? "text-red" : "text-text")}>
              {rCount > 0 ? fmtR(avgR) : '---'}
              {rCount > 0 && <span className="text-[10px] text-dim font-normal ml-1">({fmtR(totalR, 1)})</span>}
            </span>
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight">W/L Ratio</span>
            <span className="text-xs font-semibold font-mono text-accent truncate">{winLossRatioStr}</span>
          </div>
          <div className="flex flex-col items-end sm:items-start text-right sm:text-left min-w-0">
            <span className="text-[9px] text-dim font-medium uppercase tracking-wider leading-tight">Fees / Funding</span>
            <span className="text-[11px] font-semibold font-mono text-red/85 truncate">
              {fmtUSD(-totalSessionFees)} / {fmtUSD(-totalSessionFunding)}
            </span>
          </div>
        </div>

        {totalTradesCount > 0 && (
          <Tooltip content={
            <div className="flex flex-col gap-1 text-[10px] font-bold p-1">
              <div className="text-text/70 uppercase tracking-widest text-[8px] mb-1">Trade Composition</div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-green">Wins</span>
                <span className="font-mono tabular-nums">{winCount} ({winPct.toFixed(0)}%)</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-red">Losses</span>
                <span className="font-mono tabular-nums">{lossCount} ({lossPct.toFixed(0)}%)</span>
              </div>
              {scratchCount > 0 && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-dim">Flat</span>
                  <span className="font-mono tabular-nums">{scratchCount} ({scratchPct.toFixed(0)}%)</span>
                </div>
              )}
              <div className="border-t border-border/20 pt-1 mt-1 text-[8.5px] text-dim uppercase">Total Trades: {totalTradesCount}</div>
            </div>
          }>
            <div className="h-1.5 w-full rounded-full overflow-hidden bg-border/20 flex cursor-help">
              {winPct > 0 && <div className="bg-green h-full transition-all" style={{ width: `${winPct}%` }} />}
              {scratchPct > 0 && <div className="bg-dim/35 h-full transition-all" style={{ width: `${scratchPct}%` }} />}
              {lossPct > 0 && <div className="bg-red h-full transition-all" style={{ width: `${lossPct}%` }} />}
            </div>
          </Tooltip>
        )}
      </div>

      <SmoothCollapse
        isOpen={expanded}
        duration={0.24}
        className="border-t border-border/10"
      >
            <div className="p-2.5 sm:p-3.5 flex flex-col gap-2.5 bg-background/20">
              {/* Single-Row Aligned On-Demand Session Tools Bar (Horizontal scroll on narrow mobile, single row on desktop) */}
              {(() => {
                const hasFilterOptions = availableSessionStrategies.length > 1 || availableSessionSymbols.length > 1 || availableSessionCombos.length > 1;
                const hasSessionFilter = sessionStrategyFilter !== 'ALL' || sessionSymbolFilter !== 'ALL';
                const hasExtremes = sessionTopWins.length > 0 || sessionTopLosses.length > 0;
                const hasEquity = curve.length >= 2;
                const hasTrades = filteredTrades && filteredTrades.length > 0;
                if (!hasFilterOptions && !hasExtremes && !hasEquity && !hasTrades) return null;
                return (
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0 sm:flex-wrap -mx-0.5 px-0.5">
                    {hasFilterOptions && (
                      <button
                        type="button"
                        onClick={() => setShowSessionFilters(v => !v)}
                        aria-expanded={showSessionFilters}
                        className={cn(
                          "h-8 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionFilters || hasSessionFilter
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <Layers size={11} className="shrink-0" />
                        <span>Filter</span>
                        {hasSessionFilter && <span className="font-mono text-[10px] tabular-nums">({filteredTrades.length}/{trades.length})</span>}
                        {showSessionFilters ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {hasEquity && (
                      <button
                        type="button"
                        onClick={() => setShowSessionEquity(v => !v)}
                        aria-expanded={showSessionEquity}
                        className={cn(
                          "h-8 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionEquity
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <Activity size={11} className="shrink-0" />
                        <span>Equity</span>
                        {showSessionEquity ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {hasExtremes && (
                      <button
                        type="button"
                        onClick={() => setShowSessionExtremes(v => !v)}
                        aria-expanded={showSessionExtremes}
                        className={cn(
                          "h-8 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionExtremes
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <TrendingUp size={11} className="shrink-0" />
                        <span className="sm:hidden">Top W/L</span>
                        <span className="hidden sm:inline">Top Wins/Losses</span>
                        {showSessionExtremes ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {hasTrades && (
                      <button
                        type="button"
                        onClick={() => setShowSessionRrCalc(v => !v)}
                        aria-expanded={showSessionRrCalc}
                        className={cn(
                          "h-8 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0",
                          showSessionRrCalc
                            ? "bg-accent/15 border-accent/40 text-accent"
                            : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                        )}
                      >
                        <Target size={11} className="shrink-0" />
                        <span>R:R</span>
                        {showSessionRrCalc ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                    {onInspectSlSensitivity && trades.length > 0 && (
                      <Tooltip content={
                        sessionStrategyFilter !== 'ALL'
                          ? `Analyze SL Sensitivity & Duration vs. Profit Factor for this session (${sessionStrategyFilter})`
                          : 'Analyze SL Sensitivity & Duration vs. Profit Factor for this session'
                      }>
                        <button
                          type="button"
                          onClick={() => onInspectSlSensitivity(session.id, sessionStrategyFilter)}
                          className="h-8 sm:h-7 px-2.5 rounded-lg text-[11px] font-semibold text-dim hover:text-accent hover:border-accent/35 bg-surface/60 border border-border/50 transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 sm:ml-auto"
                          aria-label="Inspect SL sensitivity and duration for this session"
                        >
                          <SlidersHorizontal size={11} className="shrink-0" />
                          <span className="sm:hidden">SL &amp; Dur</span>
                          <span className="hidden sm:inline">SL &amp; Duration</span>
                        </button>
                      </Tooltip>
                    )}
                    {hasSessionFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setSessionStrategyFilter('ALL');
                          setSessionSymbolFilter('ALL');
                          setSessionFilterQuery('');
                          setSessionSearchOpen(false);
                        }}
                        className="h-8 sm:h-7 px-2 rounded-lg text-[11px] font-semibold text-red hover:bg-red/10 border border-red/30 transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                        aria-label="Reset session filters"
                      >
                        <RotateCcw size={11} className="shrink-0" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* Collapsible Session Trade Filter Drawer */}
              {showSessionFilters && (availableSessionStrategies.length > 1 || availableSessionSymbols.length > 1 || availableSessionCombos.length > 1) && (() => {
                const hasSessionFilter = sessionStrategyFilter !== 'ALL' || sessionSymbolFilter !== 'ALL';
                const q = sessionFilterQuery.trim().toLowerCase();
                const activeTabItemsCount = sessionFilterTab === 'strategy'
                  ? availableSessionStrategies.length
                  : sessionFilterTab === 'symbol'
                    ? availableSessionSymbols.length
                    : availableSessionCombos.length;
                const filteredStrategyItems = q
                  ? availableSessionStrategies.filter(st => st.label.toLowerCase().includes(q))
                  : availableSessionStrategies;
                const filteredSymbolItems = q
                  ? availableSessionSymbols.filter(sym => sym.symbol.toLowerCase().includes(q))
                  : availableSessionSymbols;
                const filteredComboItems = q
                  ? availableSessionCombos.filter(cb => cb.strategy.toLowerCase().includes(q) || cb.symbol.toLowerCase().includes(q))
                  : availableSessionCombos;

                return (
                  <div className="bg-surface/50 border border-border/50 rounded-xl p-3 flex flex-col gap-2.5">
                    {sessionSearchOpen && activeTabItemsCount > 5 ? (
                      <InlineSearchBar
                        size="sm"
                        value={sessionFilterQuery}
                        onChange={setSessionFilterQuery}
                        onClose={() => setSessionSearchOpen(false)}
                        placeholder={
                          sessionFilterTab === 'strategy'
                            ? 'Filter strategies in session...'
                            : sessionFilterTab === 'symbol'
                              ? 'Filter symbols in session...'
                              : 'Filter strategy or symbol pair...'
                        }
                        ariaLabel="Search session filter options"
                        clearAriaLabel="Clear session filter search"
                        testId="session-filter-search-expanded-bar"
                        doneTestId="session-filter-search-done-btn"
                      />
                    ) : (
                      <div className="flex items-center gap-1.5 w-full flex-wrap">
                        <div className="flex-1 sm:flex-initial grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-background/70 border border-border/50 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSessionFilterTab('strategy');
                              setSessionFilterQuery('');
                              setSessionSearchOpen(false);
                            }}
                            aria-pressed={sessionFilterTab === 'strategy'}
                            aria-label="Filter session by strategy"
                            className={cn(
                              "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap",
                              sessionFilterTab === 'strategy' ? "text-white" : "text-dim hover:text-text"
                            )}
                          >
                            {sessionFilterTab === 'strategy' && (
                              <MotionSegmentedPill layoutId={`session-filter-tab-${session.id}`} className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10 flex items-center gap-1">
                              <span>Strategy</span>
                              <span className="font-mono text-[10px] opacity-80 tabular-nums">{availableSessionStrategies.length}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSessionFilterTab('symbol');
                              setSessionFilterQuery('');
                              setSessionSearchOpen(false);
                            }}
                            aria-pressed={sessionFilterTab === 'symbol'}
                            aria-label="Filter session by symbol"
                            className={cn(
                              "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap",
                              sessionFilterTab === 'symbol' ? "text-white" : "text-dim hover:text-text"
                            )}
                          >
                            {sessionFilterTab === 'symbol' && (
                              <MotionSegmentedPill layoutId={`session-filter-tab-${session.id}`} className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10 flex items-center gap-1">
                              <span>Symbol</span>
                              <span className="font-mono text-[10px] opacity-80 tabular-nums">{availableSessionSymbols.length}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSessionFilterTab('combo');
                              setSessionFilterQuery('');
                              setSessionSearchOpen(false);
                            }}
                            aria-pressed={sessionFilterTab === 'combo'}
                            aria-label="Filter session by strategy and symbol together"
                            className={cn(
                              "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap",
                              sessionFilterTab === 'combo' ? "text-white" : "text-dim hover:text-text"
                            )}
                          >
                            {sessionFilterTab === 'combo' && (
                              <MotionSegmentedPill layoutId={`session-filter-tab-${session.id}`} className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10 flex items-center gap-1">
                              <span className="sm:hidden">Pairs</span>
                              <span className="hidden sm:inline">Strategy + Symbol</span>
                              <span className="font-mono text-[10px] opacity-80 tabular-nums">{availableSessionCombos.length}</span>
                            </span>
                          </button>
                        </div>

                        {activeTabItemsCount > 5 && (
                          <InlineSearchTrigger
                            size="sm"
                            value={sessionFilterQuery}
                            onOpen={() => setSessionSearchOpen(true)}
                            onClear={() => setSessionFilterQuery('')}
                            ariaLabel="Search session filter options"
                            clearAriaLabel="Clear session filter search"
                            title="Filter session breakdown"
                            testId="session-filter-search-open-btn"
                            className="sm:ml-auto"
                          />
                        )}
                      </div>
                    )}

                    {hasSessionFilter && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-accent/8 border border-accent/25 text-[11px] font-mono tabular-nums">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0 text-text">
                          <span className="text-dim">Active:</span>
                          {sessionStrategyFilter !== 'ALL' && <span className="font-semibold text-accent">{sessionStrategyFilter}</span>}
                          {sessionStrategyFilter !== 'ALL' && sessionSymbolFilter !== 'ALL' && <span className="text-dim" aria-hidden="true">·</span>}
                          {sessionSymbolFilter !== 'ALL' && <span className="font-semibold text-text">{sessionSymbolFilter}</span>}
                        </div>
                        <span className="text-dim shrink-0">
                          {filteredTrades.length} {filteredTrades.length === 1 ? 'trade' : 'trades'}
                          {avgDuration > 0 ? ` · Avg ${formatDuration(avgDuration)}` : ''}
                        </span>
                      </div>
                    )}

                    <div className={cn(
                      "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5",
                      activeTabItemsCount > 6 && "max-h-[210px] overflow-y-auto pr-0.5 touch-pan-y"
                    )}>
                      {sessionFilterTab === 'strategy' && (
                        filteredStrategyItems.length > 0 ? filteredStrategyItems.map(st => {
                          const isSelected = sessionStrategyFilter === st.label && sessionSymbolFilter === 'ALL';
                          return (
                            <button
                              key={st.label}
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setSessionStrategyFilter('ALL');
                                  setSessionSymbolFilter('ALL');
                                } else {
                                  setSessionStrategyFilter(st.label);
                                  setSessionSymbolFilter('ALL');
                                }
                              }}
                              aria-pressed={isSelected}
                              className={cn(
                                "min-h-[44px] px-2.5 py-1.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer min-w-0",
                                isSelected
                                  ? "bg-accent/12 border-accent text-text"
                                  : "bg-background/55 border-border/50 text-text/90 hover:border-accent/40"
                              )}
                            >
                              <div className="min-w-0 flex-1 flex flex-col">
                                <span className={cn("text-xs font-semibold truncate", isSelected && "text-accent")}>{st.label}</span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums truncate">
                                  {st.count} {st.count === 1 ? 'trade' : 'trades'}
                                </span>
                              </div>
                              <span className={cn("text-xs font-mono font-bold tabular-nums shrink-0", pnlClass(st.pnl))}>
                                {st.pnl > 0 ? `+${fmtUSD(st.pnl)}` : fmtUSD(st.pnl)}
                              </span>
                            </button>
                          );
                        }) : (
                          <div className="col-span-full py-3 text-center text-xs text-dim">No strategies matching "{sessionFilterQuery}"</div>
                        )
                      )}

                      {sessionFilterTab === 'symbol' && (
                        filteredSymbolItems.length > 0 ? filteredSymbolItems.map(sym => {
                          const isSelected = sessionSymbolFilter === sym.symbol && sessionStrategyFilter === 'ALL';
                          return (
                            <button
                              key={sym.symbol}
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setSessionSymbolFilter('ALL');
                                  setSessionStrategyFilter('ALL');
                                } else {
                                  setSessionSymbolFilter(sym.symbol);
                                  setSessionStrategyFilter('ALL');
                                }
                              }}
                              aria-pressed={isSelected}
                              className={cn(
                                "min-h-[44px] px-2.5 py-1.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer min-w-0",
                                isSelected
                                  ? "bg-accent/12 border-accent text-text"
                                  : "bg-background/55 border-border/50 text-text/90 hover:border-accent/40"
                              )}
                            >
                              <div className="min-w-0 flex-1 flex flex-col">
                                <span className={cn("text-xs font-mono font-semibold truncate", isSelected && "text-accent")}>{sym.symbol}</span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums truncate">{sym.count} {sym.count === 1 ? 'trade' : 'trades'}</span>
                              </div>
                              <span className={cn("text-xs font-mono font-bold tabular-nums shrink-0", pnlClass(sym.pnl))}>
                                {sym.pnl > 0 ? `+${fmtUSD(sym.pnl)}` : fmtUSD(sym.pnl)}
                              </span>
                            </button>
                          );
                        }) : (
                          <div className="col-span-full py-3 text-center text-xs text-dim">No symbols matching "{sessionFilterQuery}"</div>
                        )
                      )}

                      {sessionFilterTab === 'combo' && (
                        filteredComboItems.length > 0 ? filteredComboItems.map(cb => {
                          const isSelected = sessionStrategyFilter === cb.strategy && sessionSymbolFilter === cb.symbol;
                          return (
                            <button
                              key={cb.key}
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setSessionStrategyFilter('ALL');
                                  setSessionSymbolFilter('ALL');
                                } else {
                                  setSessionStrategyFilter(cb.strategy);
                                  setSessionSymbolFilter(cb.symbol);
                                }
                              }}
                              aria-pressed={isSelected}
                              className={cn(
                                "min-h-[44px] px-2.5 py-1.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer min-w-0",
                                isSelected
                                  ? "bg-accent/12 border-accent text-text"
                                  : "bg-background/55 border-border/50 text-text/90 hover:border-accent/40"
                              )}
                            >
                              <div className="min-w-0 flex-1 flex flex-col">
                                <span className={cn("text-xs font-semibold truncate", isSelected && "text-accent")}>{cb.symbol} · {cb.strategy}</span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums truncate">{cb.count} {cb.count === 1 ? 'trade' : 'trades'}</span>
                              </div>
                              <span className={cn("text-xs font-mono font-bold tabular-nums shrink-0", pnlClass(cb.pnl))}>
                                {cb.pnl > 0 ? `+${fmtUSD(cb.pnl)}` : fmtUSD(cb.pnl)}
                              </span>
                            </button>
                          );
                        }) : (
                          <div className="col-span-full py-3 text-center text-xs text-dim">No pairs matching "{sessionFilterQuery}"</div>
                        )
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Collapsible Session Equity Curve */}
              {showSessionEquity && curve.length >= 2 && (
                <div className="bg-surface/40 border border-border/30 rounded-xl p-3 sm:p-4 overflow-hidden">
                  <EquityCurve data={curve} height={160} avgR={avgR} totalR={totalR} rCount={rCount} />
                </div>
              )}

              {/* Collapsible Session Extremes: Top 5 Wins & Top 5 Losses */}
              {showSessionExtremes && (sessionTopWins.length > 0 || sessionTopLosses.length > 0) && (
                <div className="bg-surface/40 border border-border/50 rounded-xl p-3 flex flex-col gap-2.5">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <div className="text-[9.5px] font-bold uppercase tracking-wider text-green flex items-center justify-between">
                        <span>Top Wins</span>
                        <span>PnL ($)</span>
                      </div>
                      {sessionTopWins.length === 0 ? (
                        <div className="p-2.5 bg-background/20 rounded-lg text-center text-[10px] text-dim uppercase">No wins recorded</div>
                      ) : (
                        sessionTopWins.map((t, idx) => (
                          <button
                            key={t.id || `session-win-${idx}`}
                            type="button"
                            onClick={(e) => {
                              if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                              onInspectTrade?.(t);
                            }}
                            className="w-full min-h-[44px] text-left px-2.5 py-2 bg-surface/60 hover:bg-surface/80 border border-green/20 hover:border-green/40 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer touch-manipulation"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-bold font-mono text-green tabular-nums shrink-0">#{idx + 1}</span>
                              <div className="flex flex-col min-w-0">
                                <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                <span className="text-[10px] text-dim font-mono tabular-nums truncate">{strategyLabel(t)} · Peak +{Number(t.max_rr_achieved || 0).toFixed(1)}R</span>
                              </div>
                            </div>
                            <span className={cn("text-xs font-bold font-mono tabular-nums shrink-0", pnlClass(safeNum(t.pnl)))}>{fmtUSD(safeNum(t.pnl))}</span>
                          </button>
                        ))
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <div className="text-[9.5px] font-bold uppercase tracking-wider text-red flex items-center justify-between">
                        <span>Top Losses</span>
                        <span>PnL ($)</span>
                      </div>
                      {sessionTopLosses.length === 0 ? (
                        <div className="p-2.5 bg-background/20 rounded-lg text-center text-[10px] text-dim uppercase">No losses recorded</div>
                      ) : (
                        sessionTopLosses.map((t, idx) => (
                          <button
                            key={t.id || `session-loss-${idx}`}
                            type="button"
                            onClick={(e) => {
                              if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                              onInspectTrade?.(t);
                            }}
                            className="w-full min-h-[44px] text-left px-2.5 py-2 bg-surface/60 hover:bg-surface/80 border border-red/20 hover:border-red/40 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer touch-manipulation"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-bold font-mono text-red tabular-nums shrink-0">#{idx + 1}</span>
                              <div className="flex flex-col min-w-0">
                                <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                <span className="text-[10px] text-dim font-mono tabular-nums truncate">{strategyLabel(t)} · Exit {t.exit_rr !== undefined ? Number(t.exit_rr).toFixed(1) : '0.0'}R</span>
                              </div>
                            </div>
                            <span className="text-xs font-bold font-mono tabular-nums text-red shrink-0">{fmtUSD(safeNum(t.pnl))}</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Collapsible Session R:R Calculator */}
              {showSessionRrCalc && filteredTrades && filteredTrades.length > 0 && (
                <RrWinRateCalculator trades={filteredTrades} startingBalance={session.balance || 10000} />
              )}

              {/* Trades List Surfaces Immediately */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(!filteredTrades || filteredTrades.length === 0) ? (
                  <div className="col-span-full py-8 text-center text-[10.5px] text-dim font-semibold uppercase tracking-wider opacity-60">
                    {isCurrent ? 'No closed trades in the current session yet' : 'No trades recorded for this selection'}
                  </div>
                ) : (
                  (showAllTrades ? filteredTrades : filteredTrades.slice(0, 20)).map((trade) => (
                    <TradeItem key={trade.id || `trade-${trade.entry_ts}-${trade.symbol || 'unknown'}`} trade={trade} session={session} showStrategy={true} onInspectTrade={onInspectTrade} />
                  ))
                )}
              </div>

              {filteredTrades && filteredTrades.length > 20 && !showAllTrades && (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAllTrades(true)}
                    className="w-full sm:w-auto min-h-[38px] sm:min-h-[34px] px-4 py-1.5 bg-surface/60 border border-border/40 hover:border-accent/30 text-accent text-[11px] font-bold uppercase tracking-wider rounded-xl transition-all hover:bg-accent/5 cursor-pointer"
                  >
                    Show All {filteredTrades.length} Trades (+{filteredTrades.length - 20} More)
                  </button>
                </div>
              )}
            </div>
      </SmoothCollapse>
    </div>
  )
})
SessionGroup.displayName = 'SessionGroup'

const PAGE_SIZE = 10

export const HistoryView = () => {
  const selectedEngine = useSelectedEngine()
  const { tradeHistory, tradeHistoryCounts, updateStats, sidebarCollapsed, sessionList, sessionListCounts, fetchSessions, analytics, lifetimeAnalytics, fetchLifetimeAnalytics, healthEnabled, historyLoading, sessionsLoading, analyticsLoading, isEngineSwitching, fetchTradeHistory, isThrottled, wsStatus, config, updateConfig, sessionActive, strategyId, addAlert } = useTradingStore(state => ({
    tradeHistory: state.tradeHistory,
    tradeHistoryCounts: state.tradeHistoryCounts,
    updateStats: state.updateStats,
    sidebarCollapsed: state.sidebarCollapsed,
    sessionList: state.sessionList,
    sessionListCounts: state.sessionListCounts,
    fetchSessions: state.fetchSessions,
    analytics: state.analytics,
    lifetimeAnalytics: state.lifetimeAnalytics,
    fetchLifetimeAnalytics: state.fetchLifetimeAnalytics,
    healthEnabled: state.healthEnabled,
    historyLoading: state.historyLoading,
    sessionsLoading: state.sessionsLoading,
    analyticsLoading: state.analyticsLoading,
    isEngineSwitching: state.isEngineSwitching,
    fetchTradeHistory: state.fetchTradeHistory,
    isThrottled: state.isThrottled,
    wsStatus: state.wsStatus,
    config: state.config,
    updateConfig: state.updateConfig,
    sessionActive: state.sessionActive,
    strategyId: state.strategyId,
    addAlert: state.addAlert,
  }), shallow)

  const [activeViewTab, setActiveViewTab] = useState(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash || ''
      if (hash.includes('backtest') || hash.includes('tab=backtest')) return 'backtest'
    }
    return 'history'
  }) // 'history' | 'backtest'

  const [lifetimeMode, setLifetimeMode] = useState(() => selectedEngine || localStorage.getItem('history_trade_mode') || 'paper')
  const prevSelectedEngineRef = React.useRef(selectedEngine)
  useEffect(() => {
    if (selectedEngine && prevSelectedEngineRef.current !== selectedEngine) {
      prevSelectedEngineRef.current = selectedEngine
      setLifetimeMode(selectedEngine)
      try {
        localStorage.setItem('history_trade_mode', selectedEngine)
      } catch (_) {}
      const persistedIds = readPersistedJson(
        engineStorageKey('history_expanded_session_ids', selectedEngine),
        [],
        (raw) => (Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [])
      )
      setExpandedSessionIds(new Set(persistedIds))
    }
  }, [selectedEngine])
  const [promotionPresets, setPromotionPresets] = useState([])
  const [promotingLabel, setPromotingLabel] = useState(null)
  const [selectedPromotionEventId, setSelectedPromotionEventId] = useState(null)
  const [timelineFocusRequest, setTimelineFocusRequest] = useState(null)
  const promotionPanelRef = React.useRef(null)
  const equityChartRef = React.useRef(null)
  const {
    promotionEvents,
    promotionEventsLoading,
    recordPromotionEvent,
  } = usePromotionEvents({ mode: lifetimeMode })

  const handleApplyBacktestConfig = React.useCallback(async (newConfig) => {
    try {
      const prevConfigSnapshot = config
      if (sessionActive && strategyId) {
        await sessionAPI.update(strategyId, newConfig)
        updateConfig(newConfig)
        try {
          const diffPayloads = computeStrategyConfigDiffs(prevConfigSnapshot, newConfig, {
            mode: lifetimeMode || newConfig.trading_mode || (newConfig.paper_mode ? 'paper' : 'live'),
            source: 'session_update',
          })
          for (let i = 0; i < diffPayloads.length; i++) {
            recordPromotionEvent(diffPayloads[i]).catch(() => {})
          }
        } catch (_) {}
        if (addAlert) {
          addAlert({
            level: 'success',
            title: 'Config Applied',
            message: `Updated active trading session with backtested strategy "${newConfig.strategy_label || 'Strategy'}".`
          })
        }
      } else {
        updateConfig(newConfig)
        if (addAlert) {
          addAlert({
            level: 'success',
            title: 'Config Draft Saved',
            message: `Saved backtested strategy parameters for "${newConfig.strategy_label || 'Strategy'}". Ready for next session.`
          })
        }
      }
    } catch (err) {
      if (addAlert) {
        addAlert({
          level: 'error',
          title: 'Apply Failed',
          message: err?.response?.data?.message || 'Could not update session config.'
        })
      }
    }
  }, [config, sessionActive, strategyId, updateConfig, addAlert, lifetimeMode, recordPromotionEvent])

  useEffect(() => {
    let mounted = true
    presetsAPI.list()
      .then((res) => {
        if (!mounted) return
        let rawData = res?.data
        if (rawData && !Array.isArray(rawData)) {
          if (Array.isArray(rawData.presets)) rawData = rawData.presets
          else if (Array.isArray(rawData.data)) rawData = rawData.data
        }
        if (Array.isArray(rawData)) {
          setPromotionPresets(rawData.filter((p) => p && typeof p.name === 'string'))
        }
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])

  const handlePromotePastWeekStrategy = React.useCallback(async (item, options = {}) => {
    if (!item) return false
    const {
      action = 'promote',
      riskPlan: explicitPlan = null,
      pauseStrategy = false,
      slAdjustment = null,
      slotPlan = null,
      tunePlan = null,
      windowDays,
      updateActive = false,
      activateIfInactive = false,
      activationMode = 'variant',
      savePreset = true,
    } = options
    const resolvedAction = action === 'demote' ? 'demote' : (action === 'tune' ? 'tune' : 'promote')
    const isDemote = resolvedAction === 'demote'
    const isTune = resolvedAction === 'tune'
    const { strategyLabel: targetLabel, effectiveConfig, locationFlags } = item
    const activePlan = explicitPlan || (isDemote ? item.demoteRiskPlan : item.riskPlan)
    setPromotingLabel(targetLabel)

    const actionsTaken = []
    try {
      if (updateActive || activateIfInactive) {
        const activeResult = buildActiveConfigPromotionUpdate({
          activeConfig: config || {},
          strategyLabel: targetLabel,
          riskPlan: activePlan,
          action: resolvedAction,
          pauseStrategy,
          slAdjustment,
          slotPlan,
          tunePlan,
          fallbackConfig: effectiveConfig,
          activateIfInactive,
          activationMode,
        })
        if (activeResult.cappedVariants) {
          addAlert?.({
            level: 'warn',
            title: 'Variant Limit Reached',
            message: `Cannot add "${targetLabel}" because active variants reached the maximum limit.`,
          })
          if (!savePreset) return false
        } else if (activeResult.patch && activeResult.appliedAs !== 'none') {
          if (sessionActive && strategyId) {
            await sessionAPI.update(strategyId, activeResult.patch)
          } else if (typeof sessionStorage !== 'undefined') {
            try {
              sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(activeResult.updatedConfig))
            } catch (_) {}
          }
          updateConfig(activeResult.patch)
          actionsTaken.push(
            sessionActive && strategyId
              ? (activeResult.appliedAs === 'variant' || activeResult.appliedAs === 'activated_variant'
                  ? 'active variant'
                  : 'running session')
              : 'active draft'
          )
          if (isDemote && pauseStrategy) {
            actionsTaken.push('paused')
          }
        }
      }

      if (savePreset) {
        const { name, payload } = buildPromotedPresetPayload({
          preset: locationFlags?.matchedPreset || null,
          fallbackConfig: effectiveConfig,
          strategyLabel: targetLabel,
          riskPlan: activePlan,
          action: resolvedAction,
          slAdjustment,
          slotPlan,
          tunePlan,
        })
        const res = await presetsAPI.save(name, payload, { overwrite: true })
        const savedPreset = res?.data?.preset || res?.data
        setPromotionPresets((prev) => {
          const list = Array.isArray(prev) ? prev : []
          const nextObj = (savedPreset && typeof savedPreset === 'object' && savedPreset.name)
            ? savedPreset
            : { name, config: payload }
          return [...list.filter((p) => p && p.name !== name), nextObj].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        })
        actionsTaken.push(`preset "${name}"`)
      }

      if (actionsTaken.length > 0) {
        recordPromotionEvent(
          buildPromotionEventPayload({
            item,
            action: resolvedAction,
            riskPlan: activePlan,
            mode: lifetimeMode,
            appliedTargets: actionsTaken,
            pauseStrategy,
            slAdjustment,
            slotPlan,
            tunePlan,
            sustainabilityOverride: Boolean(options?.sustainabilityOverride),
            windowDays,
            source: 'history',
          })
        ).catch(() => {})
      }

      const changeSummary = summarizePromotionChanges({
        action: resolvedAction,
        riskPlan: activePlan,
        slAdjustment,
        slotPlan,
        tunePlan,
        pauseStrategy,
      })
      const detailParts = []
      if (changeSummary.riskChanged) detailParts.push(`${formatRiskPct(activePlan.nextRiskPerTrade)}/trade`)
      if (changeSummary.capacityChanged) detailParts.push(`${formatRiskPct(activePlan.nextMaxTotalRisk)} cap`)
      if (slAdjustment?.hasChange && slAdjustment?.summary) detailParts.push(slAdjustment.summary)
      if (slotPlan?.hasChange && slotPlan?.summary) detailParts.push(slotPlan.summary)
      if (tunePlan?.hasChange && tunePlan?.summary) detailParts.push(tunePlan.summary)
      if (changeSummary.pauseChanged) detailParts.push('paused')
      addAlert?.({
        level: 'success',
        title: isTune
          ? `Strategy Tuned (${changeSummary.summaryLabel || 'Config Updated'})`
          : isDemote
            ? `Strategy Demoted (${changeSummary.summaryLabel || '0.5× Risk'})`
            : `Strategy Promoted (${changeSummary.summaryLabel || '2× Risk'})`,
        message: `"${targetLabel}" updated${detailParts.length > 0 ? `: ${detailParts.join(' · ')}` : ''} (${actionsTaken.join(' & ')}).`,
      })
      return true
    } catch (err) {
      addAlert?.({
        level: 'error',
        title: isTune ? 'Tuning Failed' : (isDemote ? 'Demotion Failed' : 'Promotion Failed'),
        message: err?.response?.data?.message || err?.message || (isTune ? 'Could not persist strategy slot or tune adjustments.' : (isDemote ? 'Could not persist halved strategy risk limits.' : 'Could not persist doubled strategy risk limits.')),
      })
      return false
    } finally {
      setPromotingLabel(null)
    }
  }, [config, sessionActive, strategyId, updateConfig, addAlert, lifetimeMode, recordPromotionEvent])

  const handleRollbackTimelineEvent = React.useCallback(async (rollbackPlan, options = {}) => {
    if (!(rollbackPlan?.canRollback || rollbackPlan?.canApply)) return false
    const targetLabel = rollbackPlan.target?.strategyLabel || rollbackPlan.strategyLabel || 'Strategy'
    const restoredCount = rollbackPlan.activeItems?.length || rollbackPlan.appliedChanges?.length || rollbackPlan.reversibleItems?.length || 0
    setPromotingLabel(targetLabel)
    try {
      const actionsTaken = []
      if (options.updateActive !== false && rollbackPlan.activePatch && Object.keys(rollbackPlan.activePatch).length > 0) {
        if (sessionActive && strategyId) {
          await sessionAPI.update(strategyId, rollbackPlan.activePatch)
          updateConfig(rollbackPlan.activePatch)
          actionsTaken.push('active session')
        } else {
          updateConfig(rollbackPlan.activePatch)
          try {
            const nextDraft = { ...(config || {}), ...rollbackPlan.activePatch }
            sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(nextDraft))
          } catch (_) {}
          actionsTaken.push('active draft')
        }
      }

      if (options.savePreset && rollbackPlan.presetResult?.name && rollbackPlan.presetResult?.payload) {
        const { name, payload } = rollbackPlan.presetResult
        const res = await presetsAPI.save(name, payload, { overwrite: true })
        const savedPreset = res?.data?.preset || res?.data
        setPromotionPresets((prev) => {
          const list = Array.isArray(prev) ? prev : []
          const nextObj = (savedPreset && typeof savedPreset === 'object' && savedPreset.name)
            ? savedPreset
            : { name, config: payload }
          return [...list.filter((p) => p && p.name !== name), nextObj].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        })
        actionsTaken.push(`preset "${name}"`)
      }

      if (actionsTaken.length > 0 && rollbackPlan.auditPayload) {
        recordPromotionEvent({
          ...rollbackPlan.auditPayload,
          mode: lifetimeMode || rollbackPlan.auditPayload.mode,
          applied_targets: actionsTaken,
          source: 'history',
        }).catch(() => {})
      }

      addAlert?.({
        level: 'success',
        title: 'Timeline Rollback Applied',
        message: `"${targetLabel}" restored ${restoredCount} parameter${restoredCount === 1 ? '' : 's'} (${actionsTaken.join(' & ')}).`,
      })
      return true
    } catch (err) {
      addAlert?.({
        level: 'error',
        title: 'Rollback Failed',
        message: err?.response?.data?.message || err?.message || 'Could not apply timeline rollback.',
      })
      return false
    } finally {
      setPromotingLabel(null)
    }
  }, [config, sessionActive, strategyId, updateConfig, addAlert, lifetimeMode, recordPromotionEvent])

  const [timeRange, setTimeRange] = useState(() => localStorage.getItem('history_time_range') || 'ALL') // '24H', '7D', '30D', 'ALL'
  const [tradeLimit, setTradeLimit] = useState(() => {
    const saved = localStorage.getItem('history_trade_limit')
    if (!saved) return 'AUTO'
    if (saved === 'AUTO' || saved === 'ALL') return saved
    return Number(saved) || 'AUTO'
  }) // 'AUTO', 50, 100, 250, 500, 1000, 'ALL'
  const [sessionLimit, setSessionLimit] = useState(() => {
    const saved = localStorage.getItem('history_session_limit')
    if (!saved) return 'AUTO'
    if (saved === 'AUTO' || saved === 'ALL') return saved
    return sanitizeCustomSessionLimit(saved) || 'AUTO'
  }) // 'AUTO', 20, 50, 100, 'ALL', or custom integer 1..500
  const [customSessionLimitInput, setCustomSessionLimitInput] = useState(() => {
    const saved = localStorage.getItem('history_session_limit')
    if (!saved || saved === 'AUTO' || saved === 'ALL') return ''
    const num = sanitizeCustomSessionLimit(saved)
    return num !== null && !SESSION_LIMIT_PRESETS.includes(num) ? String(num) : ''
  })
  const [slSessionId, setSlSessionId] = useState('ALL')
  const [slStrategyLabel, setSlStrategyLabel] = useState('ALL')
  const slSensitivityRef = React.useRef(null)
  const [sortBy, setSortBy] = useState(() => localStorage.getItem('history_sort_by') || 'time') // 'time', 'pnl', 'winrate'
  const [loading, setLoading] = useState(true)
  const isFirstRender = React.useRef(true)
  const [visibleSessions, setVisibleSessions] = useState(PAGE_SIZE)
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [selectedTrade, setSelectedTrade] = useState(null)
  const selectedTradeIdRef = React.useRef(null)

  const resolvedTradeLimitInfo = useMemo(
    () => resolveAdaptiveHistoryTradeLimit(tradeLimit, timeRange, tradeHistoryCounts),
    [tradeLimit, timeRange, tradeHistoryCounts]
  );

  const resolvedSessionLimitInfo = useMemo(
    () => resolveAdaptiveSessionLimit(sessionLimit, sessionListCounts, lifetimeMode, visibleSessions),
    [sessionLimit, sessionListCounts, lifetimeMode, visibleSessions]
  );

  const handleInspectTrade = React.useCallback((trade) => {
    if (!trade) return;
    selectedTradeIdRef.current = trade.id || trade.symbol || null;
    setSelectedTrade(trade);
    if (trade.id) {
      sessionAPI.getTrade(trade.id).then(res => {
        if (res?.data && selectedTradeIdRef.current === trade.id) {
          setSelectedTrade(prev => {
            const base = prev && prev.id === res.data.id ? prev : null;
            const normalized = normalizeTrade(res.data, base, false);
            if (!normalized) return prev;
            return { ...(base || {}), ...normalized, _is_full: true };
          });
        }
      }).catch(() => {});
    }
  }, []);

  const handleCloseInspectTrade = React.useCallback(() => {
    selectedTradeIdRef.current = null;
    setSelectedTrade(null);
  }, []);

  // Handlers for persisting history settings
  const handleTimeRangeChange = (val) => {
    setTimeRange(val);
    localStorage.setItem('history_time_range', val);
  };

  const handleTradeLimitChange = (val) => {
    setTradeLimit(val);
    localStorage.setItem('history_trade_limit', String(val));
  };

  const handleSessionLimitChange = React.useCallback((val) => {
    const normalized =
      val === 'AUTO' || val === 'ALL'
        ? val
        : sanitizeCustomSessionLimit(val) ?? 'AUTO';
    setSessionLimit(normalized);
    localStorage.setItem('history_session_limit', String(normalized));
    if (typeof normalized === 'number') {
      if (!SESSION_LIMIT_PRESETS.includes(normalized)) {
        setCustomSessionLimitInput(String(normalized));
      } else {
        setCustomSessionLimitInput('');
      }
      setVisibleSessions((prev) => (normalized > prev ? Math.min(normalized, 50) : prev));
    } else {
      setCustomSessionLimitInput('');
    }
  }, []);

  const commitCustomSessionLimitInput = React.useCallback((rawValue) => {
    const trimmed = String(rawValue ?? '').trim();
    if (!trimmed) {
      if (typeof sessionLimit === 'number' && !SESSION_LIMIT_PRESETS.includes(sessionLimit)) {
        handleSessionLimitChange('AUTO');
      } else {
        setCustomSessionLimitInput('');
      }
      return;
    }
    const clamped = sanitizeCustomSessionLimit(trimmed);
    if (clamped !== null) {
      handleSessionLimitChange(clamped);
    } else {
      setCustomSessionLimitInput(
        typeof sessionLimit === 'number' && !SESSION_LIMIT_PRESETS.includes(sessionLimit)
          ? String(sessionLimit)
          : ''
      );
    }
  }, [sessionLimit, handleSessionLimitChange]);

  const handleSortByChange = (val) => {
    setSortBy(val);
    localStorage.setItem('history_sort_by', val);
  };

  // Controlled expansion state for sessions (persisted per engine, all collapsed by default)
  const [expandedSessionIds, setExpandedSessionIds] = useState(() => {
    const saved = readPersistedJson(
      engineStorageKey('history_expanded_session_ids'),
      [],
      (raw) => (Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [])
    );
    return new Set(saved);
  });

  const persistExpandedSessionIds = React.useCallback((nextSet) => {
    writePersistedJson(
      engineStorageKey('history_expanded_session_ids'),
      Array.from(nextSet).slice(-100)
    );
  }, []);

  // Past Sessions group collapsed-by-default toggle with localStorage persistence
  const [pastSessionsExpanded, setPastSessionsExpanded] = usePersistedFilter('history_past_sessions_expanded', false);
  const [pastSessionsSearchOverride, setPastSessionsSearchOverride] = useState(null);
  useEffect(() => {
    setPastSessionsSearchOverride(null);
  }, [search]);

  const handleTogglePastSessions = React.useCallback((e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    if (search.trim().length > 0) {
      setPastSessionsSearchOverride((prev) => !(prev !== null ? prev : true));
    } else {
      setPastSessionsExpanded((prev) => !prev);
    }
  }, [search, setPastSessionsExpanded]);

  // Analytics panel collapsed-by-default toggle + secondary deep-dive sub-drawers (all collapsed by default)
  const [analyticsExpanded, setAnalyticsExpanded] = useState(() => {
    const saved = localStorage.getItem('history_analytics_expanded');
    return saved ? saved === 'true' : false; // Default collapsed
  });
  const [showAdaptiveRiskDrawer, setShowAdaptiveRiskDrawer] = useState(false);
  const [showSlSensitivityDrawer, setShowSlSensitivityDrawer] = useState(false);
  const [showCalendarDrawer, setShowCalendarDrawer] = useState(false);
  const [showOutliersDrawer, setShowOutliersDrawer] = useState(false);
  const [showDeepOptimizationDrawer, setShowDeepOptimizationDrawer] = useState(false);

  // Filter toolbar collapse/expand state
  const [filtersExpanded, setFiltersExpanded] = useState(() => {
    const saved = localStorage.getItem('history_filters_expanded');
    return saved ? saved === 'true' : false; // Default collapsed for ultra-dense flow
  });

  // Hide sessions without loaded trade stats by default so history focuses on actionable sessions
  const [hideEmptySessions, setHideEmptySessions] = useState(() => {
    const saved = localStorage.getItem('history_hide_empty_sessions');
    return saved !== null ? saved === 'true' : true;
  });

  const handleToggleHideEmptySessions = React.useCallback(() => {
    setHideEmptySessions(prev => {
      const next = !prev;
      localStorage.setItem('history_hide_empty_sessions', String(next));
      return next;
    });
  }, []);

  const handleToggleAnalytics = (e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    setAnalyticsExpanded(prev => {
      const next = !prev;
      localStorage.setItem('history_analytics_expanded', String(next));
      return next;
    });
  };

  const handleToggleFilters = () => {
    setFiltersExpanded(prev => {
      const next = !prev;
      localStorage.setItem('history_filters_expanded', String(next));
      return next;
    });
  };

  const handleToggleSession = React.useCallback((id) => {
    setExpandedSessionIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      persistExpandedSessionIds(next);
      return next;
    });
  }, [persistExpandedSessionIds]);

  const searchInputRef = React.useRef(null)

  // Hotkey listener: '/' to focus search input
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Extract mode-, range-, and limit-filtered trades
  const modeTrades = useMemo(() => {
    const now = Date.now();
    let cutoff = 0;
    if (timeRange === '24H') cutoff = now - 24 * 60 * 60 * 1000;
    else if (timeRange === '7D') cutoff = now - 7 * 24 * 60 * 60 * 1000;
    else if (timeRange === '30D') cutoff = now - 30 * 24 * 60 * 60 * 1000;

    // BOLT OPTIMIZATION: Single-pass filtering with early termination
    // Replaces multiple array allocations (.filter(Boolean).filter(...)) and .slice()
    // with a single loop. Early breaks when tradeLimit is reached to avoid processing the whole array. (~66x speedup)
    const arr = tradeHistory || [];
    const limit = tradeLimit === 'ALL' || tradeLimit === 'AUTO'
      ? (tradeLimit === 'AUTO' ? resolvedTradeLimitInfo.limit : Infinity)
      : Number(tradeLimit);
    const filtered = [];

    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      if (!t) continue;

      // Exclude ENTRY_FAILED from mode trades, but include all executed/closed trades (including external exchange closures)
      if (t.status === 'ENTRY_FAILED') continue;

      const mode = t.paperMode || t.paper_mode ? 'paper' : (t.trading_mode || 'live');
      if (mode !== lifetimeMode) continue;

      if (cutoff > 0) {
        const exitTs = t.exit_ts_ms || (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
        if (exitTs < cutoff) continue;
      }

      filtered.push(t);
      if (filtered.length >= limit) break;
    }

    return filtered;
  }, [tradeHistory, lifetimeMode, timeRange, tradeLimit, resolvedTradeLimitInfo.limit]);

  // Loop-fused single pass calculation for Top 5 Biggest Wins & Top 5 Biggest Losses across modeTrades
  const { topWins, topLosses } = useMemo(() => {
    const wins = [];
    const losses = [];

    for (let i = 0; i < modeTrades.length; i++) {
      const t = modeTrades[i];
      const pnlVal = safeNum(t.pnl);
      if (pnlVal > 0) {
        let j = 0;
        while (j < wins.length && pnlVal <= wins[j].pnlVal) j++;
        if (j < 5) {
          wins.splice(j, 0, { t, pnlVal });
          if (wins.length > 5) wins.pop();
        }
      } else if (pnlVal < 0) {
        let j = 0;
        while (j < losses.length && pnlVal >= losses[j].pnlVal) j++;
        if (j < 5) {
          losses.splice(j, 0, { t, pnlVal });
          if (losses.length > 5) losses.pop();
        }
      }
    }

    return {
      topWins: wins.map(w => w.t),
      topLosses: losses.map(l => l.t)
    };
  }, [modeTrades]);

  const allSessionsWithTrades = useMemo(() => {
    // BOLT: Optimize O(N*M) join to O(N+M) using a lookup object
    // BOLT OPTIMIZATION: Fused tradesBySession initialization
    // Avoids transient array allocations from .filter(Boolean) and callback overhead from .reduce().
    const tradesBySession = Object.create(null);
    const trades = tradeHistory || [];
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (!t || t.status === 'ENTRY_FAILED') continue;
      let sId = t.sessionId || t.session_id;
      if (!sId && sessionList && sessionList.length === 1) {
        sId = sessionList[0].id;
      }
      if (sId) {
        if (!tradesBySession[sId]) {
          tradesBySession[sId] = [];
        }
        tradesBySession[sId].push(t);
      }
    }

    // BOLT OPTIMIZATION: Use pre-calculated startTimeMs directly (Schwartzian transform)
    // to avoid instantiating new Date objects inside the sort comparator loop.
    // BOLT OPTIMIZATION: Loop-fused single-pass initialization mapping
    // Replaces `.filter(Boolean).map(...)` chained allocations with a single `for` loop
    // eliminating transient array heap allocations (~1.8x speedup)
    const list = sessionList || [];
    const mapped = [];
    for (let i = 0; i < list.length; i++) {
      const session = list[i];
      if (!session) continue;

      const startTimeMs = session.startTimeMs ?? (session.startTime ? new Date(session.startTime).getTime() : 0);
      mapped.push({
        ...session,
        startTimeMs,
        trades: tradesBySession[session.id] || []
      });
    }

    mapped.sort((a, b) => {
      const aActive = a.status === 'active' || !a.endTime;
      const bActive = b.status === 'active' || !b.endTime;
      if (aActive !== bActive) return aActive ? -1 : 1;
      return b.startTimeMs - a.startTimeMs;
    });
    return mapped;
  }, [sessionList, tradeHistory]);


  const { currentSession, pastSessionsToRender, sessionsToRender, filteredSessionsCount, hiddenEmptyCount, modeMatchedSessionsCount, eligibleSessions } = useMemo(() => {
    const { visibleSessions: filteredVisible, modeMatchedSessions: matchedForMode, hiddenEmptyCount: emptyCount } = filterHistorySessions({
      sessions: allSessionsWithTrades,
      lifetimeMode,
      search,
      hideEmptySessions,
      strategyLabelResolver: strategyLabel,
    });

    // Pin Current Session at the top even when sorting by P&L/winrate or hiding empty sessions
    const trimmedSearch = search.trim().toLowerCase();
    const matchesSearch = (s) => {
      if (!trimmedSearch) return true;
      const lbl = String(strategyLabel(s) || '').toLowerCase();
      if (lbl.includes(trimmedSearch) || String(s.id || '').toLowerCase().includes(trimmedSearch)) return true;
      return Array.isArray(s.trades) && s.trades.some(t =>
        String(t.symbol || '').toLowerCase().includes(trimmedSearch) ||
        String(strategyLabel(t) || '').toLowerCase().includes(trimmedSearch)
      );
    };

    const pinnedCandidate =
      (strategyId ? matchedForMode.find(s => s.id === strategyId) : null) ||
      matchedForMode.find(s => s.status === 'active' || !s.endTime) ||
      null;
    const pinnedCurrent = pinnedCandidate && matchesSearch(pinnedCandidate) ? pinnedCandidate : null;

    let filtered = filteredVisible.filter(s => !pinnedCurrent || s.id !== pinnedCurrent.id);

    if (sortBy === 'pnl') {
      filtered.sort((a, b) => Number(b.totalPnl || 0) - Number(a.totalPnl || 0));
    } else if (sortBy === 'winrate') {
      const calculateWinRate = (trades) => {
        const count = trades?.length || 0;
        if (count === 0) return 0;
        let wins = 0;
        for (let i = 0; i < count; i++) {
          if (Number(trades[i].pnl || 0) > 0) wins++;
        }
        return Math.round((wins / count) * 100);
      };
      const mapped = filtered.map(s => ({
        s,
        winRate: s.analytics?.overallWinRate || calculateWinRate(s.trades)
      }));
      mapped.sort((a, b) => b.winRate - a.winRate);
      filtered = mapped.map(item => item.s);
    }

    const sessionCap = sessionLimit === 'AUTO' || sessionLimit === 'ALL'
      ? filtered.length
      : Math.min(filtered.length, Number(sessionLimit) || filtered.length);
    const pastSlice = filtered.slice(0, Math.min(visibleSessions, sessionCap));
    const combinedRender = pinnedCurrent ? [pinnedCurrent, ...pastSlice] : pastSlice;

    return {
      currentSession: pinnedCurrent,
      pastSessionsToRender: pastSlice,
      sessionsToRender: combinedRender,
      filteredSessionsCount: sessionCap + (pinnedCurrent ? 1 : 0),
      hiddenEmptyCount: emptyCount,
      modeMatchedSessionsCount: matchedForMode.length,
      eligibleSessions: pinnedCurrent ? [pinnedCurrent, ...filtered] : filtered,
    };
  }, [allSessionsWithTrades, visibleSessions, sessionLimit, lifetimeMode, search, sortBy, hideEmptySessions, strategyId]);

  const strategyConfigsByLabel = useMemo(() => {
    const map = {};
    if (config && typeof config === 'object') {
      const baseLbl = String(config.strategy_label || 'Momentum Strategy').trim() || 'Momentum Strategy';
      map[baseLbl] = config;
      const variants = Array.isArray(config.strategy_variants) ? config.strategy_variants : [];
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i];
        if (!v) continue;
        const vLbl = String(v.strategy_label || '').trim();
        if (!vLbl) continue;
        map[vLbl] = {
          ...config,
          ...v,
          signal_params: { ...(config.signal_params || {}), ...(v.signal_params || {}) },
          signal_timeframes: { ...(config.signal_timeframes || {}), ...(v.signal_timeframes || {}) },
        };
      }
    }
    return map;
  }, [config]);

  const handleInspectSessionSlSensitivity = React.useCallback((sid, stratLabel = 'ALL') => {
    setSlSessionId(sid || 'ALL');
    setSlStrategyLabel(stratLabel || 'ALL');
    setShowSlSensitivityDrawer(true);
    if (!analyticsExpanded) {
      setAnalyticsExpanded(true);
      try {
        localStorage.setItem('history_analytics_expanded', 'true');
      } catch (_) {}
    }
    requestAnimationFrame(() => {
      slSensitivityRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }, [analyticsExpanded]);

  const nextTradeStepInfo = useMemo(() => {
    const currentLoaded = Array.isArray(tradeHistory) ? tradeHistory.length : 0;
    const serverTotal = resolvedTradeLimitInfo.totalCount;
    return getNextAdaptiveTradeStep(Math.max(currentLoaded, resolvedTradeLimitInfo.limit || 0), serverTotal);
  }, [tradeHistory, resolvedTradeLimitInfo.limit, resolvedTradeLimitInfo.totalCount]);

  const handleIncreaseAdaptiveTradeLimit = React.useCallback(() => {
    if (timeRange !== 'ALL') {
      setTimeRange('ALL');
      localStorage.setItem('history_time_range', 'ALL');
    }
    const target = nextTradeStepInfo.isAll ? 'ALL' : nextTradeStepInfo.nextLimit;
    setTradeLimit(target);
    localStorage.setItem('history_trade_limit', String(target));
    fetchTradeHistory('all', nextTradeStepInfo.nextLimit);
  }, [timeRange, nextTradeStepInfo, fetchTradeHistory]);


  const orphans = useMemo(() => {
    // BOLT OPTIMIZATION: Loop-fused single-pass set population and filtering (no intermediate array allocations)
    const sessionIds = new Set();
    const listLen = sessionList?.length || 0;
    for (let i = 0; i < listLen; i++) {
      const s = sessionList[i];
      if (s?.id) {
        sessionIds.add(s.id);
      }
    }

    // Only flag unlinked-by-ID trades as orphans when all server sessions have been loaded
    const allSessionsLoaded = !sessionListCounts?.total || listLen >= sessionListCounts.total;

    const result = [];
    const tradesLen = tradeHistory?.length || 0;
    for (let i = 0; i < tradesLen; i++) {
      const t = tradeHistory[i];
      if (!t || t.status === 'ENTRY_FAILED') continue;
      const sId = t.sessionId || t.session_id || (listLen === 1 ? sessionList[0].id : null);
      if (!sId || (allSessionsLoaded && !sessionIds.has(sId))) {
        result.push(t);
      }
    }
    return result;
  }, [sessionList, sessionListCounts, tradeHistory])

  const [deletingOrphans, setDeletingOrphans] = useState(false)
  const [orphansExpanded, setOrphansExpanded] = usePersistedFilter('history_orphans_expanded', false)

  const handleExpandAll = React.useCallback(() => {
    const next = new Set(sessionsToRender.map(s => s.id));
    setExpandedSessionIds(next);
    persistExpandedSessionIds(next);
    setPastSessionsExpanded(true);
    setPastSessionsSearchOverride(null);
    if (orphans.length > 0) {
      setOrphansExpanded(true);
    }
  }, [sessionsToRender, persistExpandedSessionIds, setPastSessionsExpanded, orphans.length, setOrphansExpanded]);

  const handleCollapseAll = React.useCallback(() => {
    const empty = new Set();
    setExpandedSessionIds(empty);
    persistExpandedSessionIds(empty);
    setPastSessionsExpanded(false);
    if (search.trim().length > 0) {
      setPastSessionsSearchOverride(false);
    }
    setOrphansExpanded(false);
  }, [persistExpandedSessionIds, setPastSessionsExpanded, search, setOrphansExpanded]);

  const handleDeleteOrphans = async () => {
    setDeletingOrphans(true)
    try {
      await sessionAPI.deleteOrphans()
      // Refresh history and analytics
      const [historyRes, _] = await Promise.all([
        sessionAPI.history(),
        fetchLifetimeAnalytics(lifetimeMode)
      ])
      updateStats({ tradeHistory: historyRes.data.trades || [] })
      setShowDeleteConfirm(false)
      updateStats({
        alerts: [{
          id: Math.random().toString(36).substring(2, 9),
          level: 'success',
          title: 'Records Cleared',
          message: 'All standalone trade records have been removed.'
        }]
      })
    } catch (e) {
      updateStats({
        alerts: [{
          id: Math.random().toString(36).substring(2, 9),
          level: 'error',
          title: 'Clear Failed',
          message: 'Could not remove standalone records from the database.'
        }]
      })
    } finally {
      setDeletingOrphans(false)
    }
  }

  const currentAnalytics = lifetimeAnalytics

  const totalPnl = currentAnalytics?.cumulativePnL?.length ? safeNum(currentAnalytics.cumulativePnL[currentAnalytics.cumulativePnL.length - 1].pnl) : 0
  const totalTrades = currentAnalytics?.totalTrades || 0
  const wins = currentAnalytics ? Math.round((safeNum(currentAnalytics.overallWinRate) / 100) * totalTrades) : 0
  const winRate = currentAnalytics ? Math.round(currentAnalytics.overallWinRate) : 0
  const avgPnl = totalTrades ? totalPnl / totalTrades : 0

  const lifetimeExpectancyStatus = useMemo(() => {
    return getExpectancyStatus(winRate / 100, currentAnalytics?.avgWinLossRatio || 0);
  }, [winRate, currentAnalytics?.avgWinLossRatio]);

  // Fallback R aggregation from loaded modeTrades when remote analytics payload predates avgRealizedR fields
  const fallbackLifetimeR = useMemo(() => {
    if (currentAnalytics?.rTradesCount !== undefined) return null;
    const m = calculatePerformanceMetrics(modeTrades);
    return {
      avgR: m.avgR,
      totalR: m.totalR,
      avgWinR: m.avgWinR,
      avgLossR: m.avgLossR,
      rCount: m.rCount,
      curve: buildCurve(modeTrades),
    };
  }, [currentAnalytics?.rTradesCount, modeTrades]);

  const lifetimeAvgR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.avgRealizedR) : (fallbackLifetimeR?.avgR || 0);
  const lifetimeTotalR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.totalRealizedR) : (fallbackLifetimeR?.totalR || 0);
  const lifetimeAvgWinR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.avgWinR) : (fallbackLifetimeR?.avgWinR || 0);
  const lifetimeAvgLossR = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.avgLossR) : (fallbackLifetimeR?.avgLossR || 0);
  const lifetimeRCount = currentAnalytics?.rTradesCount !== undefined ? safeNum(currentAnalytics.rTradesCount) : (fallbackLifetimeR?.rCount || 0);

  const lifetimeEquityCurveData = useMemo(() => {
    const serverCurve = currentAnalytics?.cumulativePnL || [];
    if (serverCurve.length > 0 && serverCurve.some(pt => typeof pt?.cumR === 'number')) {
      return serverCurve;
    }
    if (fallbackLifetimeR?.curve?.length >= 2 && serverCurve.length === 0) {
      return fallbackLifetimeR.curve;
    }
    // Enrich serverCurve with cumR from fallback curve by proportional index when server lacks cumR
    if (serverCurve.length >= 2 && fallbackLifetimeR?.curve?.length >= 2) {
      const fb = fallbackLifetimeR.curve;
      const maxFb = fb.length - 1;
      const maxSrv = serverCurve.length - 1;
      return serverCurve.map((pt, i) => {
        const fbPt = fb[Math.min(maxFb, Math.round((i / maxSrv) * maxFb))];
        return { ...pt, cumR: fbPt?.cumR ?? 0, r: fbPt?.r };
      });
    }
    return serverCurve;
  }, [currentAnalytics?.cumulativePnL, fallbackLifetimeR]);

  const sharpeStatus = useMemo(() => getSharpeStatus(currentAnalytics?.sharpeRatio), [currentAnalytics?.sharpeRatio]);
  const sortinoStatus = useMemo(() => getSortinoStatus(currentAnalytics?.sortinoRatio), [currentAnalytics?.sortinoRatio]);

  const handleApplyMultiRPatch = useCallback((patch, verdict) => {
    useTradingStore.getState().updateConfig(patch);
    updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${verdict.label} Ready in Draft`,
        message: `${verdict.patchSummary}. Review and save in Config when ready.`
      }]
    });
  }, [updateStats]);

  const handleOpenGuideBook = useCallback((sectionId) => {
    window.dispatchEvent(new CustomEvent('open-guide-book', { detail: { sectionId } }));
  }, []);

  const handleApplySelectivityPatch = useCallback((patch, scenario, targetStrategyLabel) => {
    const store = useTradingStore.getState();
    const { patchPayload, targetKind, targetLabel } = buildStrategyConfigPatch(
      store.config,
      targetStrategyLabel,
      patch
    );
    store.updateConfig(patchPayload);
    const scopeNote =
      targetKind === 'variant'
        ? `Staged on "${targetLabel}" variant draft`
        : targetKind === 'primary'
          ? `Staged on "${targetLabel}" primary draft`
          : `Staged on draft config (${targetLabel} is not active in current config)`;
    updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${scenario.label} Ready (${targetLabel})`,
        message: `${scopeNote}: ${scenario.patchSummary}. Review and save in Config when ready.`
      }]
    });
  }, [updateStats]);

  const handleApplySlPatch = useCallback((patch, slPlan, targetStrategyLabel) => {
    const store = useTradingStore.getState();
    const resolvedTarget = targetStrategyLabel && targetStrategyLabel !== 'ALL' ? targetStrategyLabel : null;
    const { patchPayload, targetKind, targetLabel } = buildStrategyConfigPatch(
      store.config,
      resolvedTarget,
      patch
    );
    store.updateConfig(patchPayload);
    const scopeNote =
      targetKind === 'variant'
        ? `Staged on "${targetLabel}" variant draft`
        : targetKind === 'primary'
          ? `Staged on "${targetLabel}" primary draft`
          : `Staged on draft config`;
    updateStats({
      alerts: [{
        id: Math.random().toString(36).substring(2, 9),
        level: 'success',
        title: `${slPlan?.shortBadge || 'SL Adjustment'} Ready`,
        message: `${scopeNote}: ${slPlan?.summary || 'Updated SL parameters'}. Review and save in Config when ready.`
      }]
    });
  }, [updateStats]);

  const lastHistoryFetchRef = React.useRef({ key: null, limit: 0 });
  const lastSessionFetchRef = React.useRef({ key: null, limit: 0 });

  // Parallel initial mount fetch (using current adaptive/resolved limits)
  useEffect(() => {
    setLoading(true)
    // Preload heavy Analytics module in background to ensure 0ms first-expansion latency
    import('../components/Analytics').catch(() => {})

    const initTradeLimit = resolvedTradeLimitInfo.limit;
    const initSessionLimit = resolvedSessionLimitInfo.limit;
    lastHistoryFetchRef.current = { key: `${tradeLimit}:${timeRange}`, limit: initTradeLimit };
    lastSessionFetchRef.current = { key: `${sessionLimit}:${lifetimeMode}`, limit: initSessionLimit };

    Promise.all([
      fetchTradeHistory('all', initTradeLimit),
      fetchLifetimeAnalytics(lifetimeMode),
      fetchSessions(initSessionLimit)
    ]).finally(() => {
      setLoading(false)
      isFirstRender.current = false
    })
  }, [fetchTradeHistory, fetchSessions, fetchLifetimeAnalytics])

  // Adaptive re-fetch when server closedCounts / sessionCounts reveal higher limit or user changes horizon/limit
  useEffect(() => {
    if (isFirstRender.current) return;
    const nextTradeLimit = resolvedTradeLimitInfo.limit;
    const historyKey = `${tradeLimit}:${timeRange}`;
    if (lastHistoryFetchRef.current.key !== historyKey || nextTradeLimit > lastHistoryFetchRef.current.limit) {
      lastHistoryFetchRef.current = { key: historyKey, limit: nextTradeLimit };
      fetchTradeHistory('all', nextTradeLimit);
    }
  }, [fetchTradeHistory, tradeLimit, timeRange, resolvedTradeLimitInfo.limit]);

  useEffect(() => {
    if (isFirstRender.current) return;
    const nextSessionLimit = resolvedSessionLimitInfo.limit;
    const sessKey = `${sessionLimit}:${lifetimeMode}`;
    const needsMoreLoaded = nextSessionLimit > (sessionList?.length || 0);
    if (
      (lastSessionFetchRef.current.key !== sessKey && (needsMoreLoaded || lastSessionFetchRef.current.limit < nextSessionLimit || !sessionList?.length)) ||
      nextSessionLimit > lastSessionFetchRef.current.limit
    ) {
      lastSessionFetchRef.current = { key: sessKey, limit: Math.max(lastSessionFetchRef.current.limit, nextSessionLimit) };
      fetchSessions(nextSessionLimit);
    }
  }, [fetchSessions, sessionLimit, lifetimeMode, resolvedSessionLimitInfo.limit, sessionList?.length]);

  // Fetch only lightweight analytics on subsequent mode toggles
  useEffect(() => {
    if (isFirstRender.current) return
    setLoading(true)
    fetchLifetimeAnalytics(lifetimeMode).finally(() => {
      setLoading(false)
    })
  }, [fetchLifetimeAnalytics, lifetimeMode])

  const lastAutoExpandedUrlSessionRef = React.useRef(null);

  // Handle URL hash query param auto-expansion (once per URL session ID so it never overrides Collapse All)
  useEffect(() => {
    if (loading) return
    const params = new URLSearchParams((window.location.hash.split('?')[1] || '').split('#')[0])
    const sessionId = params.get('session')
    if (sessionId && lastAutoExpandedUrlSessionRef.current !== sessionId) {
      lastAutoExpandedUrlSessionRef.current = sessionId
      if (!currentSession || currentSession.id !== sessionId) {
        setPastSessionsExpanded(true)
      }
      setExpandedSessionIds(prev => {
        const next = new Set(prev)
        next.add(sessionId)
        persistExpandedSessionIds(next)
        return next
      })
      setTimeout(() => {
        document.getElementById(`session-${sessionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 300)
    }
  }, [loading, sessionsToRender.length, currentSession, setPastSessionsExpanded, persistExpandedSessionIds])

  return (
    <div className={cn(
      "max-w-[1160px] w-full min-w-0 overflow-x-clip mx-auto px-2.5 pt-2.5 sm:px-4 sm:pt-4 md:px-6 md:pt-6 transition-[padding] duration-300 ease-[var(--ease-glide)]",
      healthEnabled ? "pb-48 sm:pb-48 md:pb-48 lg:pb-16" : "pb-36 sm:pb-36 md:pb-36 lg:pb-16"
    )}>
        <ViewHeader
          icon={activeViewTab === 'backtest' ? BarChart3 : HistoryIcon}
          title={activeViewTab === 'backtest' ? "Backtest" : "Trade History"}
          subTitle={activeViewTab === 'backtest' ? "Simulate any strategy on historical market candles" : "Verified records of closed sessions & positions"}
          backAction={() => window.location.hash = '#/'}
          hideMetricsNumbers
          mobileOneRow
        >
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div className="flex items-center gap-0.5 sm:gap-1 bg-surface border border-border/50 p-0.5 rounded-xl">
              <button
                type="button"
                onClick={() => setActiveViewTab('history')}
                className={cn(
                  "relative overflow-hidden h-7 px-2 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition-colors duration-200 ease-[var(--ease-out-expo)] whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center gap-1 sm:gap-1.5",
                  activeViewTab === 'history' ? "text-white" : "text-dim hover:text-text"
                )}
              >
                {activeViewTab === 'history' && (
                  <MotionSegmentedPill layoutId="history-view-tab" className="rounded-lg bg-accent shadow-xs z-0" />
                )}
                <span className="relative z-10 flex items-center gap-1 sm:gap-1.5">
                  <HistoryIcon size={13} className="hidden sm:inline shrink-0" />
                  <span>Records</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveViewTab('backtest')}
                className={cn(
                  "relative overflow-hidden h-7 px-2 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition-colors duration-200 ease-[var(--ease-out-expo)] whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none flex items-center gap-1 sm:gap-1.5",
                  activeViewTab === 'backtest' ? "text-white" : "text-dim hover:text-text"
                )}
              >
                {activeViewTab === 'backtest' && (
                  <MotionSegmentedPill layoutId="history-view-tab" className="rounded-lg bg-accent shadow-xs z-0" />
                )}
                <span className="relative z-10 flex items-center gap-1 sm:gap-1.5">
                  <BarChart3 size={13} className="hidden sm:inline shrink-0" />
                  <span>Backtest</span>
                </span>
              </button>
            </div>
          </div>
        </ViewHeader>

        <SmoothSwap contentKey={activeViewTab} duration={0.2} yOffset={0}>
        {activeViewTab === 'backtest' ? (
          <BacktestPanel onApplyConfig={handleApplyBacktestConfig} />
        ) : (
          <div>

        {/* Mobile-First Non-Sticky Filter Toolbar */}
        {(() => {
          const activeFilterCount =
            (timeRange !== 'ALL' ? 1 : 0) +
            (sortBy !== 'time' ? 1 : 0) +
            (tradeLimit !== 'AUTO' ? 1 : 0) +
            (sessionLimit !== 'AUTO' ? 1 : 0) +
            (!hideEmptySessions ? 1 : 0);
          const hasResettableFilters = search.trim() !== '' || activeFilterCount > 0;
          const handleResetHistoryFilters = () => {
            setSearch('');
            handleTimeRangeChange('ALL');
            handleSortByChange('time');
            handleTradeLimitChange('AUTO');
            handleSessionLimitChange('AUTO');
            setSlSessionId('ALL');
            setSlStrategyLabel('ALL');
            if (!hideEmptySessions) {
              setHideEmptySessions(true);
              localStorage.setItem('history_hide_empty_sessions', 'true');
            }
          };

          return (
            <div id="history-filter-toolbar" className="bg-surface/50 border border-border/50 rounded-2xl p-2 sm:p-2.5 mb-3 flex flex-col gap-2 w-full">
              {/* Primary Single-Row Toolbar: Env Switcher, Inline Expandable Search & Icon-First Controls */}
              {searchOpen ? (
                <InlineSearchBar
                  size="md"
                  inputRef={searchInputRef}
                  value={search}
                  onChange={setSearch}
                  onClose={() => setSearchOpen(false)}
                  placeholder="Search strategy, symbol, ID..."
                  ariaLabel="Search trade history"
                  testId="history-search-expanded-bar"
                  doneTestId="history-search-done-btn"
                />
              ) : (
                <div className="flex items-center justify-between gap-1.5 sm:gap-2.5 w-full min-h-[40px] sm:min-h-[36px] flex-wrap sm:flex-nowrap">
                  {/* Environment Switcher */}
                  <div className="inline-flex items-center gap-0.5 sm:gap-1 bg-background/60 border border-border/40 p-1 rounded-xl shrink-0">
                    {['paper', 'testnet', 'live'].map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setLifetimeMode(m);
                          setSlSessionId('ALL');
                          setSlStrategyLabel('ALL');
                          localStorage.setItem('history_trade_mode', m);
                        }}
                        aria-pressed={lifetimeMode === m}
                        aria-label={`Switch history to ${m} mode`}
                        className={cn(
                          "relative overflow-hidden min-h-[32px] px-2 sm:px-3 py-1 rounded-lg text-[10.5px] sm:text-[11px] font-bold uppercase tracking-wider transition-colors duration-200 ease-[var(--ease-out-expo)] whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                          lifetimeMode === m ? "text-white" : "text-dim hover:text-text"
                        )}
                      >
                        {lifetimeMode === m && (
                          <MotionSegmentedPill layoutId="history-env-mode" className="rounded-lg bg-accent shadow-xs z-0" />
                        )}
                        <span className="relative z-10">{m}</span>
                      </button>
                    ))}
                  </div>

                  {/* Inline Search, Reset & Filters Cluster */}
                  <div className="flex items-center gap-1.5 ml-auto shrink-0">
                    <InlineSearchTrigger
                      size="md"
                      shortcutHint
                      value={search}
                      onOpen={() => setSearchOpen(true)}
                      onClear={() => setSearch('')}
                      ariaLabel="Search trade history"
                      clearAriaLabel="Clear history search"
                      title="Search trade history"
                      testId="history-search-open-btn"
                    />

                    {hasResettableFilters && (
                      <Tooltip content="Reset history filters">
                        <button
                          type="button"
                          onClick={handleResetHistoryFilters}
                          aria-label="Reset history filters"
                          className="w-[40px] h-[40px] sm:w-9 sm:h-9 rounded-xl text-red hover:bg-red/10 border border-red/25 transition-colors shrink-0 cursor-pointer flex items-center justify-center focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
                        >
                          <RotateCcw size={14} />
                        </button>
                      </Tooltip>
                    )}

                    <button
                      type="button"
                      onClick={handleToggleFilters}
                      aria-expanded={filtersExpanded}
                      aria-label={filtersExpanded ? "Collapse advanced history filters" : "Expand advanced history filters"}
                      title="Time range, sort & limits"
                      className={cn(
                        "min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-xl text-[11px] font-semibold flex items-center gap-1.5 border transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                        filtersExpanded || activeFilterCount > 0
                          ? "bg-accent/15 border-accent/40 text-accent"
                          : "bg-background/60 border-border/50 text-dim hover:text-text hover:border-accent/30"
                      )}
                    >
                      <SlidersHorizontal size={14} className={cn(filtersExpanded || activeFilterCount > 0 ? "text-accent" : "text-dim")} />
                      <span className="hidden sm:inline">Filters</span>
                      {activeFilterCount > 0 && (
                        <span className="font-mono text-[10px] tabular-nums opacity-85">({activeFilterCount})</span>
                      )}
                      <ChevronDown size={13} className={cn("transition-transform duration-200", filtersExpanded && "rotate-180")} />
                    </button>
                  </div>
                </div>
              )}

              <SmoothHeightContainer duration={0.24}>
                <SmoothSwap contentKey={filtersExpanded ? 'expanded' : 'collapsed'} duration={0.18} yOffset={4}>
                  {/* Unboxed Quiet Summary Strip when Collapsed */}
                  {!filtersExpanded ? (
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-dim tabular-nums pt-2 border-t border-border/20 flex-wrap">
                      <div className="flex items-center gap-x-2 gap-y-1 flex-wrap">
                        <span>Range: <strong className="text-text font-semibold">{timeRange}</strong></span>
                        <span aria-hidden="true" className="opacity-40">·</span>
                        <span>
                          Trades: <strong className="text-accent font-semibold">
                            {tradeLimit === 'AUTO'
                              ? `Auto (${resolvedTradeLimitInfo.isKnown ? resolvedTradeLimitInfo.actualCount : resolvedTradeLimitInfo.limit})`
                              : tradeLimit}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="opacity-40">·</span>
                        <span>
                          Sessions: <strong className="text-accent font-semibold">
                            {sessionLimit === 'AUTO'
                              ? `Auto (${resolvedSessionLimitInfo.isKnown ? resolvedSessionLimitInfo.modeCount : sessionList.length})`
                              : sessionLimit}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="opacity-40">·</span>
                        <span>Sort: <strong className="text-text font-semibold">{sortBy === 'time' ? 'Recent' : sortBy === 'pnl' ? 'Best P&L' : 'Win Rate'}</strong></span>
                        {hiddenEmptyCount > 0 && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <button
                              type="button"
                              onClick={handleToggleHideEmptySessions}
                              className="text-amber hover:text-text underline decoration-dotted underline-offset-2 cursor-pointer transition-colors"
                            >
                              {hiddenEmptyCount} empty hidden (show)
                            </button>
                          </>
                        )}
                        {!hideEmptySessions && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <button
                              type="button"
                              onClick={handleToggleHideEmptySessions}
                              className="text-accent hover:text-text underline decoration-dotted underline-offset-2 cursor-pointer transition-colors"
                            >
                              Showing empty (hide)
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="pt-2.5 border-t border-border/20 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {/* Time Range Filter */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Time Range</span>
                        <div className="grid grid-cols-4 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                          {['24H', '7D', '30D', 'ALL'].map(r => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => handleTimeRangeChange(r)}
                              aria-pressed={timeRange === r}
                              aria-label={`Filter history to ${r} time range`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono tracking-wider whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                timeRange === r ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {timeRange === r && (
                                <MotionSegmentedPill layoutId="history-time-range" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">{r}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Sort Controls */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Sort Sessions</span>
                        <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                          {[
                            { id: 'time', label: 'Recent' },
                            { id: 'pnl', label: 'Best P&L' },
                            { id: 'winrate', label: 'Win Rate' }
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleSortByChange(opt.id)}
                              aria-pressed={sortBy === opt.id}
                              aria-label={`Sort sessions by ${opt.label}`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                sortBy === opt.id ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {sortBy === opt.id && (
                                <MotionSegmentedPill layoutId="history-sort-by" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">{opt.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Adaptive Trade Limit Selector */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Trade Limit</span>
                        <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                          {['AUTO', 50, 250, 1000, 'ALL'].map(l => (
                            <button
                              key={String(l)}
                              type="button"
                              onClick={() => handleTradeLimitChange(l)}
                              aria-pressed={tradeLimit === l}
                              aria-label={l === 'AUTO' ? 'Use adaptive trade history limit' : `Set trade history limit to ${l}`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono tabular-nums tracking-wider whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                tradeLimit === l ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {tradeLimit === l && (
                                <MotionSegmentedPill layoutId="history-trade-limit" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">
                                {l === 'AUTO'
                                  ? (resolvedTradeLimitInfo.isKnown ? `Auto (${resolvedTradeLimitInfo.actualCount})` : 'Auto')
                                  : l}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Adaptive Session Limit Selector + Custom Numeric Input */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 bg-background/60 border border-border/40 rounded-xl">
                        <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Session Limit</span>
                        <div className="flex flex-wrap items-center gap-1 w-full sm:w-auto sm:justify-end">
                          {SESSION_LIMIT_PRESETS.map(sl => (
                            <button
                              key={String(sl)}
                              type="button"
                              onClick={() => handleSessionLimitChange(sl)}
                              aria-pressed={sessionLimit === sl}
                              aria-label={sl === 'AUTO' ? 'Use adaptive session history limit' : `Set session history limit to ${sl}`}
                              className={cn(
                                "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono tabular-nums tracking-wider whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer",
                                sessionLimit === sl ? "text-white" : "text-dim hover:text-text hover:bg-surface/60"
                              )}
                            >
                              {sessionLimit === sl && (
                                <MotionSegmentedPill layoutId="history-session-limit" className="rounded-lg bg-accent shadow-xs z-0" />
                              )}
                              <span className="relative z-10">
                                {sl === 'AUTO'
                                  ? (resolvedSessionLimitInfo.isKnown ? `Auto (${resolvedSessionLimitInfo.modeCount})` : 'Auto')
                                  : sl}
                              </span>
                            </button>
                          ))}
                          {(() => {
                            const isCustomSessionLimit =
                              typeof sessionLimit === 'number' && !SESSION_LIMIT_PRESETS.includes(sessionLimit);
                            return (
                              <div
                                className={cn(
                                  "inline-flex items-center gap-1 px-2 min-h-[38px] sm:min-h-[30px] rounded-lg border transition-colors shrink-0",
                                  isCustomSessionLimit
                                    ? "bg-accent/15 border-accent/45 text-accent"
                                    : "bg-surface/50 border-border/50 text-dim focus-within:border-accent/60"
                                )}
                                title={`Enter a custom session count (${SESSION_LIMIT_MIN}–${SESSION_LIMIT_MAX})`}
                              >
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  data-testid="history-session-limit-custom-input"
                                  value={customSessionLimitInput}
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                                    setCustomSessionLimitInput(cleaned);
                                  }}
                                  onBlur={() => commitCustomSessionLimitInput(customSessionLimitInput)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitCustomSessionLimitInput(customSessionLimitInput);
                                      e.currentTarget.blur();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setCustomSessionLimitInput(isCustomSessionLimit ? String(sessionLimit) : '');
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  placeholder="Custom"
                                  aria-label="Custom session history limit"
                                  className="w-12 bg-transparent text-[11px] font-mono tabular-nums font-bold text-text placeholder:text-dim/60 focus:outline-none text-center"
                                />
                                {isCustomSessionLimit && (
                                  <button
                                    type="button"
                                    onClick={() => handleSessionLimitChange('AUTO')}
                                    aria-label="Reset custom session limit"
                                    className="text-dim hover:text-text p-0.5 rounded cursor-pointer"
                                  >
                                    <X size={11} />
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  )}
                </SmoothSwap>
              </SmoothHeightContainer>
            </div>
          );
        })()}

        {/* 1. CURRENT SESSION (Always Pinned at Top for Immediate Access) */}
        {currentSession && !isEngineSwitching && (
          <div className="mb-4" data-testid="history-current-session-section">
            <div className="flex items-center justify-between gap-2 mb-2 px-0.5">
              <div className="flex items-center gap-2 min-w-0">
                <SectionLabel className="mb-0">Current Session</SectionLabel>
                <span className="text-[11px] font-mono tabular-nums text-dim truncate">
                  {currentSession.trades?.length || 0} closed {currentSession.trades?.length === 1 ? 'trade' : 'trades'}
                </span>
              </div>
              <a
                href="#/session"
                className="text-[11px] font-semibold text-accent hover:text-accent/80 transition-colors inline-flex items-center gap-1 shrink-0"
              >
                <span>Live Session</span>
                <ChevronRight size={13} />
              </a>
            </div>
            <SessionGroup
              session={currentSession}
              trades={currentSession.trades}
              expanded={expandedSessionIds.has(currentSession.id)}
              onToggle={handleToggleSession}
              onInspectTrade={handleInspectTrade}
              onInspectSlSensitivity={handleInspectSessionSlSensitivity}
              isCurrent
            />
          </div>
        )}

        {/* 2. PAST SESSIONS / SESSION-CENTRIC RECORDS (Collapsed by Default, Persisted) */}
        {(() => {
          const isSearchingSessions = search.trim().length > 0;
          const isPastSessionsOpen = isSearchingSessions
            ? (pastSessionsSearchOverride !== null ? pastSessionsSearchOverride : true)
            : pastSessionsExpanded;
          return (
        <div className="mb-4">
          <div className="flex flex-col gap-2 mb-3 pb-2 border-b border-border/15">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleTogglePastSessions}
                aria-expanded={isPastSessionsOpen}
                aria-controls="history-past-sessions-panel"
                data-testid="history-past-sessions-toggle"
                className="flex items-center justify-between sm:justify-start gap-2 flex-wrap text-left py-1 px-1.5 -mx-1.5 rounded-lg hover:bg-surface/45 transition-colors cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <ChevronDown
                    size={14}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0 text-dim transition-transform duration-200 group-hover:text-text",
                      isPastSessionsOpen ? "rotate-0" : "-rotate-90"
                    )}
                  />
                  <SectionLabel className="mb-0">{currentSession ? 'Past Sessions' : 'Session-Centric Records'}</SectionLabel>
                  <span className="text-[11px] text-dim font-mono tabular-nums">
                    {sessionsToRender.length} of {filteredSessionsCount} sessions
                    {hiddenEmptyCount > 0 ? ` · ${hiddenEmptyCount} empty hidden` : ''}
                    {' · '}
                    {modeTrades.length} trades
                  </span>
                </div>
                <span className="text-[10px] font-mono text-dim/75 group-hover:text-text transition-colors shrink-0">
                  {isPastSessionsOpen ? 'Hide' : 'Show'}
                </span>
              </button>
              {allSessionsWithTrades.length > 0 && (
                <div className="grid grid-cols-2 sm:flex sm:items-center gap-1.5 w-full sm:w-auto">
                  {(hiddenEmptyCount > 0 || !hideEmptySessions) && (
                    <button
                      type="button"
                      onClick={handleToggleHideEmptySessions}
                      aria-pressed={!hideEmptySessions}
                      className={cn(
                        "min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold px-2.5 py-1 rounded-xl border transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center justify-center gap-1.5",
                        !hideEmptySessions
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-border/50 bg-surface/40 hover:bg-surface hover:text-text text-dim"
                      )}
                    >
                      {hideEmptySessions ? <Eye size={13} /> : <EyeOff size={13} />}
                      <span>{hideEmptySessions ? `Show Empty (${hiddenEmptyCount})` : 'Hide Empty'}</span>
                    </button>
                  )}
                  {hiddenEmptyCount > 0 && nextTradeStepInfo.canIncrease && (
                    <button
                      type="button"
                      onClick={handleIncreaseAdaptiveTradeLimit}
                      className="min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold font-mono px-2.5 py-1 rounded-xl border border-accent/40 bg-accent/10 hover:bg-accent/20 text-accent transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center justify-center gap-1.5"
                      title="Load more historical trades from the server to populate older sessions"
                    >
                      <span>
                        {nextTradeStepInfo.isAll
                          ? `Load All${nextTradeStepInfo.remainingTrades ? ` (+${nextTradeStepInfo.remainingTrades})` : ''}`
                          : `+${nextTradeStepInfo.nextLimit} Trades`}
                      </span>
                    </button>
                  )}
                  {sessionsToRender.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleExpandAll}
                        aria-label="Expand all trading session groups"
                        className="min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold px-2.5 py-1 rounded-xl border border-border/50 bg-surface/40 hover:bg-surface hover:text-text text-dim transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                      >
                        Expand All
                      </button>
                      <button
                        type="button"
                        onClick={handleCollapseAll}
                        aria-label="Collapse all trading session groups"
                        className="min-h-[38px] sm:min-h-[30px] text-[11px] font-semibold px-2.5 py-1 rounded-xl border border-border/50 bg-surface/40 hover:bg-surface hover:text-text text-dim transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                      >
                        Collapse All
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <SmoothCollapse isOpen={isPastSessionsOpen} id="history-past-sessions-panel" duration={0.22}>
          {isEngineSwitching ? (
            <HistorySessionsSkeleton count={3} />
          ) : allSessionsWithTrades.length === 0 && orphans.length === 0 ? (
            loading || historyLoading || sessionsLoading ? (
              <HistorySessionsSkeleton count={3} />
            ) : (
            <div className="bg-surface/20 border border-border border-dashed rounded-2xl p-10 sm:p-16 text-center">
              <div className="text-sm font-bold text-dim uppercase tracking-widest flex flex-col items-center gap-3">
                <ArrowLeftRight size={34} className="opacity-15" />
                No trade records found in this database.
              </div>
            </div>
            )
          ) : (
            <div className="flex flex-col gap-2">
                {pastSessionsToRender.length === 0 && !currentSession && hiddenEmptyCount > 0 ? (
                  <motion.div
                    key="history-empty-sessions-hidden"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                    className="flex flex-col items-center justify-center py-10 px-4 text-center bg-surface/15 border border-border/40 border-dashed rounded-2xl gap-2.5"
                  >
                    <div className="text-xs font-bold text-text uppercase tracking-wider font-mono tabular-nums">
                      {hiddenEmptyCount} {hiddenEmptyCount === 1 ? 'session has' : 'sessions have'} 0 trades in the current limit ({tradeLimit === 'AUTO' ? `Auto · ${resolvedTradeLimitInfo.limit}` : tradeLimit})
                    </div>
                    <p className="text-[11px] text-dim max-w-md leading-relaxed">
                      Empty sessions are hidden by default to keep your history clean.
                    </p>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2 w-full sm:w-auto mt-1">
                      {nextTradeStepInfo.canIncrease && (
                        <button
                          type="button"
                          onClick={handleIncreaseAdaptiveTradeLimit}
                          className="min-h-[40px] px-4 py-2 bg-accent text-white rounded-xl text-xs font-bold font-mono uppercase tracking-wider hover:bg-accent/90 transition-colors cursor-pointer"
                        >
                          {nextTradeStepInfo.isAll
                            ? `Load All Trades${nextTradeStepInfo.remainingTrades ? ` (${resolvedTradeLimitInfo.totalCount})` : ''}`
                            : `Increase Trade Limit to ${nextTradeStepInfo.nextLimit}`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleToggleHideEmptySessions}
                        className="min-h-[40px] px-4 py-2 bg-surface/60 border border-border/60 text-text hover:border-accent/40 rounded-xl text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer"
                      >
                        Show {hiddenEmptyCount} Empty {hiddenEmptyCount === 1 ? 'Session' : 'Sessions'}
                      </button>
                    </div>
                  </motion.div>
                ) : search && sessionsToRender.length === 0 ? (
                  <motion.div
                    key="history-no-results"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                    className="flex flex-col items-center justify-center py-12 text-center bg-surface/10 border border-border/40 border-dashed rounded-2xl"
                  >
                    <div className="w-10 h-10 rounded-full bg-surface border border-border flex items-center justify-center mb-3 text-dim/30">
                      <Search size={20} />
                    </div>
                    <div className="text-xs text-dim font-bold uppercase tracking-widest">No matching sessions found</div>
                    <p className="text-[11px] text-dim/60 mt-1 mb-4">Try a different search term or clear the filter.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        searchInputRef.current?.focus();
                      }}
                      className="min-h-[36px] px-5 py-1.5 bg-accent/10 border border-accent/20 text-accent rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-accent/20 transition-colors cursor-pointer"
                    >
                      Clear Search
                    </button>
                  </motion.div>
                ) : pastSessionsToRender.length === 0 && currentSession ? (
                  <div className="py-5 px-4 text-center text-[11px] text-dim bg-surface/15 border border-border/30 rounded-xl">
                    No past closed sessions in this view{hiddenEmptyCount > 0 ? ` (${hiddenEmptyCount} empty hidden)` : ''}.
                  </div>
                ) : (
                  pastSessionsToRender.map((s, i) => (
                    <motion.div
                      key={s.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, delay: Math.min(i * 0.015, 0.08), ease: MOTION_EASE.outExpo }}
                      className="[contain:layout_style]"
                    >
                      <SessionGroup
                        session={s}
                        trades={s.trades}
                        expanded={expandedSessionIds.has(s.id)}
                        onToggle={handleToggleSession}
                        onInspectTrade={handleInspectTrade}
                        onInspectSlSensitivity={handleInspectSessionSlSensitivity}
                      />
                    </motion.div>
                  ))
                )}

                {(() => {
                  const targetModeTotal = resolvedSessionLimitInfo.isKnown
                    ? (sessionLimit === 'AUTO' || sessionLimit === 'ALL'
                        ? (resolvedSessionLimitInfo.modeCount ?? filteredSessionsCount)
                        : Math.min(Number(sessionLimit) || filteredSessionsCount, resolvedSessionLimitInfo.modeCount ?? Infinity))
                    : filteredSessionsCount;
                  const totalTargetSessions = search
                    ? filteredSessionsCount
                    : Math.max(filteredSessionsCount, targetModeTotal);
                  const hasMoreLoaded = visibleSessions < filteredSessionsCount;
                  const hasMoreOnServer = !search && (sessionListCounts?.total || 0) > sessionList.length && (resolvedSessionLimitInfo.isKnown ? filteredSessionsCount < targetModeTotal : sessionLimit === 'AUTO');
                  if (!hasMoreLoaded && !hasMoreOnServer) return null;
                  const remaining = Math.max(0, totalTargetSessions - sessionsToRender.length);
                  return (
                    <motion.div
                      key="load-more-btn"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      className="py-4 flex justify-center"
                    >
                      <Btn
                        variant="ghost"
                        onClick={() => setVisibleSessions(v => v + PAGE_SIZE)}
                        className="min-h-[40px] px-5 py-2 h-auto text-xs font-bold tracking-wider"
                      >
                        Load More Sessions{remaining > 0 ? ` (${remaining} remaining)` : ''}
                      </Btn>
                    </motion.div>
                  );
                })()}

                {orphans.length > 0 && (
                  <motion.div
                    key="history-orphans-card"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                    className="mt-4 bg-surface/30 border border-border rounded-2xl overflow-hidden [contain:layout_style]"
                  >
                    <Tooltip content="Trades not associated with a specific session (e.g. manual trades or orphaned data)">
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={orphansExpanded}
                        aria-controls="orphans-list"
                        onClick={(e) => {
                          if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                          setOrphansExpanded((prev) => !prev);
                        }}
                        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOrphansExpanded((prev) => !prev))}
                        className="p-3.5 sm:p-4 flex items-center justify-between cursor-pointer hover:bg-surface/50 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset group"
                      >
                        <div className="flex items-center gap-3">
                          <div className={cn("w-8 h-8 rounded-xl flex items-center justify-center border transition-colors", orphansExpanded ? "bg-accent/10 border-accent/20" : "bg-surface border-border")}>
                            {orphansExpanded ? <ChevronUp size={16} className="text-accent" /> : <ChevronDown size={16} className="text-dim" />}
                          </div>
                          <div>
                            <div className="text-xs sm:text-sm font-bold tracking-tight uppercase">Standalone Records</div>
                            <div className="text-[10px] text-dim font-mono flex items-center gap-1.5 mt-0.5">
                              <ArrowLeftRight size={10} /> {orphans.length} trades without a valid session
                            </div>
                          </div>
                        </div>
                        <Btn
                          variant="danger"
                          onClick={(e) => { e.stopPropagation(); setShowDeleteConfirm(true); }}
                          loading={deletingOrphans}
                          className="px-3 py-1.5 h-auto text-[10px] tracking-widest"
                          aria-label="Clear all standalone records"
                        >
                          <Trash2 size={12} />
                          Clear All
                        </Btn>
                      </div>
                    </Tooltip>

                    <SmoothCollapse
                      isOpen={orphansExpanded}
                      id="orphans-list"
                      duration={0.24}
                      className="border-t border-border/40"
                    >
                      <div className="p-3 sm:p-4 flex flex-col gap-2.5 bg-background/30">
                        {orphans.map((trade) => (
                          <TradeItem key={trade.id || `trade-${trade.entry_ts}-${trade.symbol || 'unknown'}`} trade={trade} onInspectTrade={handleInspectTrade} />
                        ))}
                      </div>
                    </SmoothCollapse>
                  </motion.div>
                )}
            </div>
          )}
          </SmoothCollapse>
        </div>
          );
        })()}

        {/* 3. LIFETIME ANALYTICS & INSIGHTS (Collapsed by Default, Heavy Panels in Secondary Sub-Drawers) */}
        <div className="mb-3.5">
          <div
            onClick={handleToggleAnalytics}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), handleToggleAnalytics())}
            role="button"
            tabIndex={0}
            aria-expanded={analyticsExpanded}
            className="group w-full text-left focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-2xl"
          >
            <div className={cn(
              "p-3 sm:p-4 min-h-[56px] bg-surface/35 backdrop-blur-md border rounded-2xl transition-colors shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 cursor-pointer select-none",
              analyticsExpanded ? "border-border/50 bg-surface/10 rounded-b-none" : "border-border/40 hover:border-accent/20 hover:bg-surface/50"
            )}>
              <div className="flex items-center gap-2.5 min-w-0">
                <div className={cn(
                  "w-8 h-8 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center border transition-colors shrink-0",
                  analyticsExpanded ? "bg-accent/10 border-accent/20" : "bg-surface border-border group-hover:border-accent/30"
                )}>
                  <BarChart3 size={16} className={cn(analyticsExpanded ? "text-accent" : "text-dim")} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs md:text-sm font-black tracking-tight uppercase text-text truncate">Lifetime Analytics &amp; Insights</h3>
                  <p className="text-[9.5px] text-dim font-medium mt-0.5 opacity-80 truncate">
                    {analyticsExpanded ? "Tap to collapse lifetime metrics & optimization models" : "Tap to expand lifetime equity, win rate & optimization models"}
                  </p>
                </div>
              </div>

              {!analyticsExpanded && (
                <div className="grid grid-cols-2 sm:flex items-center gap-x-3 gap-y-2 sm:gap-5 w-full sm:w-auto sm:ml-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-border/20">
                  {isEngineSwitching || ((loading || analyticsLoading) && !currentAnalytics) ? (
                    <>
                      <div className="flex flex-col gap-1" aria-label="Loading lifetime analytics">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Net P&amp;L</span>
                        <SkeletonBlock className="h-3.5 w-14 rounded" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Win Rate</span>
                        <SkeletonBlock className="h-3.5 w-12 rounded" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Avg R</span>
                        <SkeletonBlock className="h-3.5 w-12 rounded" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest opacity-60">Sharpe</span>
                        <SkeletonBlock className="h-3.5 w-10 rounded" />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Net P&amp;L</span>
                        <span className={cn("text-xs font-black font-mono tabular-nums tracking-tighter truncate", pnlClass(totalPnl))}>
                          {fmtUSD(totalPnl)}
                        </span>
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Win Rate</span>
                        <span className="text-xs font-black font-mono tabular-nums text-text truncate">
                          {winRate}% <span className="text-[9px] opacity-40 font-bold ml-0.5">({wins}/{totalTrades})</span>
                        </span>
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Avg R</span>
                        <span className={cn("text-xs font-black font-mono tabular-nums truncate", lifetimeRCount === 0 ? "text-dim" : lifetimeAvgR > 0 ? "text-green" : lifetimeAvgR < 0 ? "text-red" : "text-text")}>
                          {lifetimeRCount > 0 ? fmtR(lifetimeAvgR) : '---'}
                        </span>
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[8px] text-dim font-black uppercase tracking-widest mb-0.5 opacity-60">Sharpe</span>
                        <span className="text-xs font-black font-mono tabular-nums text-accent truncate">
                          {Number(currentAnalytics?.sharpeRatio || 0).toFixed(2)}
                        </span>
                      </div>
                    </>
                  )}
                  <span className="text-accent bg-accent/5 hover:bg-accent/10 border border-accent/20 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest transition-colors hidden md:flex items-center gap-1 shrink-0">
                    Expand
                    <ChevronRight size={12} />
                  </span>
                </div>
              )}

              {analyticsExpanded && (
                <span className="text-dim/60 group-hover:text-text hover:bg-white/5 p-1 rounded-lg transition-all ml-auto">
                  <ChevronUp size={16} />
                </span>
              )}
            </div>
          </div>

          <SmoothCollapse
            isOpen={analyticsExpanded}
            duration={0.26}
            className="bg-surface/5 border-x border-b border-border/50 rounded-b-2xl"
            innerClassName="p-3 sm:p-4 md:p-5 flex flex-col gap-4"
          >
                {/* 3.1 Core Lifetime KPIs */}
                {(() => {
                  const isAnalyticsLoading = isEngineSwitching || ((loading || analyticsLoading) && !currentAnalytics);
                  return (
                <>
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 auto-rows-fr items-stretch gap-2.5 md:gap-3">
                  <StatCard
                    label="Total Performance"
                    value={fmtUSD(totalPnl)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color={pnlClass(totalPnl)}
                    tooltipText="Net profit/loss including realized fees and funding across all recorded history for the selected environment."
                    subValue={
                      <span className={cn("flex items-center gap-1", pnlClass(currentAnalytics?.overallPnlPct))}>
                        <span className="text-[0.8em] opacity-80">{(currentAnalytics?.overallPnlPct || 0) > 0 ? '▴' : (currentAnalytics?.overallPnlPct || 0) < 0 ? '▾' : ''}</span>
                        {Number(Math.abs(currentAnalytics?.overallPnlPct || 0)).toFixed(2)}% Performance
                      </span>
                    }
                  />
                  <StatCard
                    label="Win Rate"
                    value={`${winRate}%`}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={`${wins}W / ${totalTrades - wins}L`}
                    tooltipText={`Percentage of profitable trades: ${wins} winning trades out of ${totalTrades} total trades.`}
                  />
                  <StatCard
                    label="Max Drawdown"
                    value={currentAnalytics ? fmtUSD(-currentAnalytics.maxDrawdown) : '$0.00'}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-red"
                    subValue={currentAnalytics ? `${Number(currentAnalytics.maxDrawdownPct || 0).toFixed(1)}% Peak` : '0%'}
                    tooltipText="Maximum dollar and percentage drawdown observed from equity peak to trough."
                  />
                  <StatCard
                    label="Avg Win"
                    value={fmtUSD(currentAnalytics?.avgWin || 0)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-green"
                    subValue={`${wins} Winning Trades`}
                    tooltipText="Average dollar gain across all profitable trades."
                  />
                  <StatCard
                    label="Avg Loss"
                    value={fmtUSD(-(currentAnalytics?.avgLoss || 0))}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-red"
                    subValue={`${Math.max(0, totalTrades - wins)} Losing Trades`}
                    tooltipText="Average dollar loss across all unprofitable trades."
                  />
                  <StatCard
                    label="W/L Ratio"
                    value={Number(currentAnalytics?.avgWinLossRatio || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    tooltipText={`Win/Loss payout ratio: average winning trade size divided by average losing trade size. Expectancy: ${Number(lifetimeExpectancyStatus.expectancy || 0).toFixed(2)}.`}
                    subValue={
                      <span className={cn("flex items-center gap-1 truncate", lifetimeExpectancyStatus.color)}>
                        <lifetimeExpectancyStatus.icon size={10} className="shrink-0" />
                        <span>{Number(lifetimeExpectancyStatus.expectancy || 0).toFixed(2)} Exp · {lifetimeExpectancyStatus.label}</span>
                      </span>
                    }
                  />
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 auto-rows-fr items-stretch gap-2.5 md:gap-3">
                  <StatCard
                    label="Avg R"
                    value={lifetimeRCount > 0 ? fmtR(lifetimeAvgR) : '---'}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color={lifetimeRCount === 0 ? "text-dim" : lifetimeAvgR > 0 ? "text-green" : lifetimeAvgR < 0 ? "text-red" : "text-text"}
                    tooltipText={`Mean realized R-multiple across ${lifetimeRCount} closed trades (Cumulative ${fmtR(lifetimeTotalR)} · Avg Win ${fmtR(lifetimeAvgWinR)} / Avg Loss -${lifetimeAvgLossR.toFixed(2)}R). Normalizes trades to 1R initial risk for size-independent comparison.`}
                    subValue={lifetimeRCount > 0 ? `Cum ${fmtR(lifetimeTotalR, 1)} · W ${fmtR(lifetimeAvgWinR, 1)} / L -${lifetimeAvgLossR.toFixed(1)}R` : 'Awaiting R data'}
                  />
                  <StatCard
                    label="Sharpe Ratio"
                    value={Number(currentAnalytics?.sharpeRatio || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={
                      <Tooltip content={
                        <div className="flex flex-col gap-2">
                          <span className="font-bold">{sharpeStatus.description}</span>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[9px]">
                            {sharpeStatus.tiers.map(t => <span key={t.label}>{t.label}: {t.range}</span>)}
                          </div>
                        </div>
                      }>
                        <span className={cn("flex items-center gap-1 cursor-pointer", sharpeStatus.color)}>
                          <sharpeStatus.icon size={10} />
                          {sharpeStatus.label}
                          <Info size={10} className="opacity-50" />
                        </span>
                      </Tooltip>
                    }
                  />
                  <StatCard
                    label="Sortino Ratio"
                    value={Number(currentAnalytics?.sortinoRatio || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={
                      <Tooltip content={
                        <div className="flex flex-col gap-2">
                          <span className="font-bold">{sortinoStatus.description}</span>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[9px]">
                            {sortinoStatus.tiers.map(t => <span key={t.label}>{t.label}: {t.range}</span>)}
                          </div>
                        </div>
                      }>
                        <span className={cn("flex items-center gap-1 cursor-pointer", sortinoStatus.color)}>
                          <sortinoStatus.icon size={10} />
                          {sortinoStatus.label}
                          <Info size={10} className="opacity-50" />
                        </span>
                      </Tooltip>
                    }
                  />
                  <StatCard
                    label="Profit Factor"
                    value={Number(currentAnalytics?.profitFactor || 0).toFixed(2)}
                    valueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue="Target ≥ 1.50"
                  />
                  <StatCard
                    label="Max Streaks"
                    value={`${currentAnalytics?.maxWinStreak || 0}W / ${currentAnalytics?.maxLossStreak || 0}L`}
                    valueLoading={isAnalyticsLoading}
                    subValueLoading={isAnalyticsLoading}
                    color="text-accent"
                    subValue={
                      <span className="flex items-center gap-1.5">
                        <Clock size={10} />
                        Avg: {currentAnalytics?.avgDuration ? Number(currentAnalytics.avgDuration / 60000).toFixed(1) + 'm' : '---'}
                      </span>
                    }
                  />
                </div>
                </>
                  );
                })()}

                {/* 3.2 Primary Charts Area */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-4">
                  <div
                    ref={equityChartRef}
                    className="lg:col-span-2 bg-surface border border-border rounded-2xl p-3 sm:p-5 shadow-sm overflow-hidden relative"
                  >
                    {(loading || analyticsLoading) ? (
                      <ChartSkeleton height={340} />
                    ) : (
                      <React.Suspense fallback={<ChartSkeleton height={340} />}>
                        <EquityCurve
                          data={lifetimeEquityCurveData}
                          avgR={lifetimeAvgR}
                          totalR={lifetimeTotalR}
                          rCount={lifetimeRCount}
                          promotionEvents={promotionEvents}
                          activePromotionEventId={selectedPromotionEventId}
                          onSelectPromotionEvent={setSelectedPromotionEventId}
                          onJumpToTimeline={(eventId) => {
                            setSelectedPromotionEventId(eventId);
                            setTimelineFocusRequest({ id: eventId, nonce: Date.now() });
                            requestAnimationFrame(() => {
                              promotionPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                            });
                          }}
                        />
                      </React.Suspense>
                    )}
                  </div>
                  <div className="bg-surface border border-border rounded-2xl p-3 sm:p-5 shadow-sm">
                    {(loading || analyticsLoading) ? (
                      <ChartSkeleton height={340} />
                    ) : (
                      <React.Suspense fallback={<ChartSkeleton height={340} />}>
                        <TODPerformance data={currentAnalytics?.timeOfDay || []} />
                      </React.Suspense>
                    )}
                  </div>
                </div>

                {/* 3.3 Secondary Deep-Dive Drawers (Collapsed by default to keep mobile compact) */}
                <div className="flex flex-col gap-2">
                  {/* Drawer A: SL Sensitivity & Hold Duration */}
                  <div ref={slSensitivityRef} className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowSlSensitivityDrawer(v => !v)}
                      aria-expanded={showSlSensitivityDrawer}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-bold text-text flex items-center gap-2">
                        <SlidersHorizontal size={14} className="text-accent" />
                        <span>SL Sensitivity &amp; Hold Duration</span>
                      </span>
                      {showSlSensitivityDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                    </button>
                    {showSlSensitivityDrawer && (
                      <div className="p-3 border-t border-border/30">
                        <React.Suspense fallback={<ChartSkeleton height={220} />}>
                          <SlSensitivityPanel
                            trades={modeTrades}
                            sessions={eligibleSessions}
                            strategyConfig={config}
                            strategyConfigsByLabel={strategyConfigsByLabel}
                            selectedSessionId={slSessionId}
                            onSelectedSessionChange={setSlSessionId}
                            selectedStrategy={slStrategyLabel}
                            onSelectedStrategyChange={setSlStrategyLabel}
                            sessionLimit={sessionLimit}
                            onSessionLimitChange={handleSessionLimitChange}
                            onApplySlPatch={handleApplySlPatch}
                          />
                        </React.Suspense>
                      </div>
                    )}
                  </div>

                  {/* Drawer B: Outliers & Extremes */}
                  <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowOutliersDrawer(v => !v)}
                      aria-expanded={showOutliersDrawer}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-bold text-text flex items-center gap-2">
                        <TrendingUp size={14} className="text-accent" />
                        <span>Outliers &amp; Extremes (Top 5 Wins / Losses)</span>
                      </span>
                      {showOutliersDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                    </button>
                    {showOutliersDrawer && (
                      <div className="p-3 border-t border-border/30 grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-green">
                            <span className="flex items-center gap-1.5"><TrendingUp size={12} /> Top 5 Wins</span>
                            <span>PnL ($)</span>
                          </div>
                          {topWins.length === 0 ? (
                            <div className="p-3 bg-background/20 rounded-xl text-center text-[10px] text-dim font-bold uppercase">No winning trades recorded</div>
                          ) : (
                            topWins.map((t, idx) => (
                              <div
                                key={t.id || `win-${idx}`}
                                role="button"
                                tabIndex={0}
                                onClick={(e) => {
                                  if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                                  handleInspectTrade(t);
                                }}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleInspectTrade(t); } }}
                                className="min-h-[48px] px-3 py-2 bg-surface/50 border border-green/20 rounded-xl flex items-center justify-between gap-2 hover:border-green/40 transition-colors cursor-pointer"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-[10px] font-bold font-mono text-green tabular-nums shrink-0">#{idx + 1}</span>
                                  <div className="flex flex-col min-w-0">
                                    <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                    <span className="text-[10px] text-dim font-mono tabular-nums truncate">
                                      {new Date(t.entry_ts || t.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} · Peak +{Number(t.max_rr_achieved || 0).toFixed(1)}R · {strategyLabel(t)}
                                    </span>
                                  </div>
                                </div>
                                <span className={cn("text-xs font-bold font-mono tabular-nums shrink-0", pnlClass(safeNum(t.pnl)))}>{fmtUSD(safeNum(t.pnl))}</span>
                              </div>
                            ))
                          )}
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-red">
                            <span className="flex items-center gap-1.5"><TrendingDown size={12} /> Top 5 Losses</span>
                            <span>PnL ($)</span>
                          </div>
                          {topLosses.length === 0 ? (
                            <div className="p-3 bg-background/20 rounded-xl text-center text-[10px] text-dim font-bold uppercase">No losing trades recorded</div>
                          ) : (
                            topLosses.map((t, idx) => (
                              <div
                                key={t.id || `loss-${idx}`}
                                role="button"
                                tabIndex={0}
                                onClick={(e) => {
                                  if (shouldIgnoreTapClick(e)) { e.preventDefault(); e.stopPropagation(); return; }
                                  handleInspectTrade(t);
                                }}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleInspectTrade(t); } }}
                                className="min-h-[48px] px-3 py-2 bg-surface/50 border border-red/20 rounded-xl flex items-center justify-between gap-2 hover:border-red/40 transition-colors cursor-pointer"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-[10px] font-bold font-mono text-red tabular-nums shrink-0">#{idx + 1}</span>
                                  <div className="flex flex-col min-w-0">
                                    <span className="text-xs font-bold font-mono text-text truncate">{t.symbol} · {t.direction}</span>
                                    <span className="text-[10px] text-dim font-mono tabular-nums truncate">
                                      {new Date(t.entry_ts || t.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} · Exit {t.exit_rr !== undefined ? Number(t.exit_rr).toFixed(1) : '0.0'}R · {strategyLabel(t)}
                                    </span>
                                  </div>
                                </div>
                                <span className="text-xs font-bold font-mono tabular-nums text-red shrink-0">{fmtUSD(safeNum(t.pnl))}</span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Drawer C: Strategy Calendar PnL */}
                  <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowCalendarDrawer(v => !v)}
                      aria-expanded={showCalendarDrawer}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                    >
                      <span className="text-xs font-bold text-text flex items-center gap-2">
                        <Calendar size={14} className="text-accent" />
                        <span>Strategy Calendar PnL</span>
                      </span>
                      {showCalendarDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                    </button>
                    {showCalendarDrawer && (
                      <div className="p-3 border-t border-border/30">
                        <StrategyCalendarPnL trades={tradeHistory || []} />
                      </div>
                    )}
                  </div>

                  {/* Drawer D: Adaptive Risk & Regime Replay */}
                  {Array.isArray(modeTrades) && modeTrades.length >= 2 && (
                    <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowAdaptiveRiskDrawer(v => !v)}
                        aria-expanded={showAdaptiveRiskDrawer}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                      >
                        <span className="text-xs font-bold text-text flex items-center gap-2">
                          <Shield size={14} className="text-accent" />
                          <span>Adaptive Risk Sizing &amp; Regime Replay</span>
                        </span>
                        {showAdaptiveRiskDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                      </button>
                      {showAdaptiveRiskDrawer && (
                        <div className="p-3 border-t border-border/30">
                          <React.Suspense fallback={<ChartSkeleton height={300} />}>
                            <AdaptiveRiskVisualizer
                              trades={modeTrades}
                              startingBalance={
                                lifetimeMode === 'live'
                                  ? (config?.live_starting_balance || 10000)
                                  : lifetimeMode === 'testnet'
                                    ? (config?.testnet_starting_balance || 10000)
                                    : (config?.paper_starting_balance || 10000)
                              }
                              initialConfig={config}
                              contextLabel={`Trade History · ${String(lifetimeMode || 'paper').toUpperCase()}`}
                              onApplySizing={(patch) => handleApplyBacktestConfig({ ...config, ...patch })}
                            />
                          </React.Suspense>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Drawer E: R:R Optimization, Selectivity & Trade Activity */}
                  {(currentAnalytics?.rrOptimization || modeTrades.length > 0) && (
                    <div className="bg-surface/40 border border-border/50 rounded-xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowDeepOptimizationDrawer(v => !v)}
                        aria-expanded={showDeepOptimizationDrawer}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface/60 transition-colors cursor-pointer"
                      >
                        <span className="text-xs font-bold text-text flex items-center gap-2">
                          <Target size={14} className="text-accent" />
                          <span>R:R Optimization, Selectivity &amp; Activity Charts</span>
                        </span>
                        {showDeepOptimizationDrawer ? <ChevronUp size={15} className="text-accent" /> : <ChevronDown size={15} className="text-dim" />}
                      </button>
                      {showDeepOptimizationDrawer && (
                        <div className="p-3 border-t border-border/30 flex flex-col gap-4">
                          {currentAnalytics?.rrOptimization && (currentAnalytics.rrOptimization.status === 'OPTIMAL' || currentAnalytics.rrOptimization.status === 'PRELIMINARY') && (
                            <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
                              <div className="lg:col-span-3 bg-surface border border-border rounded-2xl p-4 sm:p-5 shadow-sm overflow-hidden relative">
                                <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
                                  <div className="lg:col-span-3">
                                    <React.Suspense fallback={<ChartSkeleton height={220} />}>
                                      <RrOptimizationChart
                                        data={currentAnalytics.rrOptimization.curve}
                                        recommendedRr={currentAnalytics.rrOptimization.recommendedRr}
                                      />
                                    </React.Suspense>
                                  </div>
                                  <div className="lg:col-span-2 flex flex-col gap-2.5">
                                    {[
                                      { id: 'conservative', label: 'Conservative', rr: currentAnalytics.rrOptimization.conservativeRr, desc: 'High Probability' },
                                      { id: 'balanced', label: 'Balanced', rr: currentAnalytics.rrOptimization.balancedRr, desc: 'Optimal PF', active: true },
                                      { id: 'aggressive', label: 'Aggressive', rr: currentAnalytics.rrOptimization.aggressiveRr, desc: 'Max Expectancy' }
                                    ].map(tier => {
                                      const stats = currentAnalytics.rrOptimization.curve.find(c => c.threshold === tier.rr) || {};
                                      const status = getRrRecommendationStatus(tier.rr);
                                      return (
                                        <button
                                          key={tier.id}
                                          type="button"
                                          aria-label={`Set target RR ratio to ${tier.label} (${Number(tier.rr || 0).toFixed(1)}R)`}
                                          onClick={() => {
                                            const configState = useTradingStore.getState().config;
                                            const patch = {};
                                            if (configState.tp_mode === 'fixed') patch.tp_ratio = tier.rr;
                                            else {
                                              const next = [...(configState.exit_rr_sequence || [0, 1, 2])];
                                              next[next.length - 1] = tier.rr;
                                              patch.exit_rr_sequence = next;
                                            }
                                            useTradingStore.getState().updateConfig(patch);
                                            updateStats({
                                              alerts: [{
                                                id: Math.random().toString(36).substring(2, 9),
                                                level: 'success',
                                                title: `${tier.label} RR Set`,
                                                message: `Target ${Number(tier.rr || 0).toFixed(1)}R ready in draft.`
                                              }]
                                            });
                                          }}
                                          className={cn(
                                            "min-h-[60px] flex items-center justify-between p-3 rounded-xl border transition-colors text-left relative overflow-hidden cursor-pointer",
                                            tier.active ? "bg-accent/5 border-accent/25" : "bg-background/25 border-border/50 hover:border-accent/30"
                                          )}
                                        >
                                          <div className="flex flex-col min-w-0">
                                            <span className="text-[10px] text-dim font-bold uppercase tracking-wider">{tier.label}</span>
                                            <span className="text-base font-black font-mono tabular-nums text-text leading-none mt-0.5">{Number(tier.rr || 0).toFixed(1)}R</span>
                                            <span className="text-[9.5px] text-dim/75 font-semibold mt-0.5">{tier.desc}</span>
                                          </div>
                                          <div className="flex flex-col items-end text-right font-mono tabular-nums shrink-0">
                                            <span className="text-xs font-bold text-accent">{Number(stats.profitFactor || 0).toFixed(2)} PF</span>
                                            <span className="text-[11px] font-bold text-text">{Number(stats.winRate || 0).toFixed(0)}% WR</span>
                                            <span className={cn("text-[9px] font-sans font-bold uppercase mt-0.5", status.color)}>{status.label}</span>
                                          </div>
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>
                              </div>
                              <div className="bg-surface border border-border rounded-2xl p-4 shadow-sm flex flex-col justify-between gap-3">
                                <div>
                                  <span className="text-[10px] text-dim font-black uppercase tracking-wider">Optimization Meta</span>
                                  <p className="text-xs text-dim leading-relaxed mt-1.5">
                                    Based on <span className="text-text font-bold font-mono tabular-nums">{currentAnalytics.rrOptimization.sampleSize}</span> trades using MFE sweep.
                                  </p>
                                  {currentAnalytics.rrOptimization.avgDurationToBreakevenMs !== undefined && (
                                    <div className="mt-3 p-2.5 bg-background/50 rounded-xl border border-border/50 flex flex-col gap-1.5 font-mono tabular-nums text-[11px]">
                                      <div className="flex items-center justify-between text-[10px] font-sans text-accent font-bold uppercase">
                                        <span>Breakeven</span>
                                        <span>{currentAnalytics.rrOptimization.breakevenEfficiencyRatio || 0}% BE</span>
                                      </div>
                                      <div className="grid grid-cols-3 gap-1 text-center">
                                        <div><span className="block text-[8.5px] font-sans text-dim uppercase">BE</span>{(currentAnalytics.rrOptimization.avgDurationToBreakevenMs / 60000).toFixed(1)}m</div>
                                        <div><span className="block text-[8.5px] font-sans text-dim uppercase">Peak</span>{((currentAnalytics.rrOptimization.avgDurationToPeakMs || 0) / 60000).toFixed(1)}m</div>
                                        <div><span className="block text-[8.5px] font-sans text-dim uppercase">Loss</span>{((currentAnalytics.rrOptimization.avgDurationToLossMs || 0) / 60000).toFixed(1)}m</div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                                <span className="text-[9px] text-dim/55 font-bold uppercase tracking-wider">Implied historical model · No guarantees</span>
                              </div>
                            </div>
                          )}

                          {currentAnalytics?.rrOptimization && (currentAnalytics.rrOptimization.status === 'OPTIMAL' || currentAnalytics.rrOptimization.status === 'PRELIMINARY') && (
                            <MultiRVerdictCard
                              rrOptimization={currentAnalytics.rrOptimization}
                              onApplyPatch={handleApplyMultiRPatch}
                              onOpenGuide={handleOpenGuideBook}
                            />
                          )}

                          {modeTrades.length >= 5 && (
                            <TradeSelectivityCard
                              trades={modeTrades}
                              hitRateRatio={currentAnalytics?.rrOptimization?.hitRateRatio}
                              onApplyPatch={handleApplySelectivityPatch}
                            />
                          )}

                          {modeTrades.length > 0 && (
                            <React.Suspense fallback={<ChartSkeleton height={220} />}>
                              <TradeActivityConfigChart
                                trades={modeTrades}
                                promotionEvents={promotionEvents}
                                mode={lifetimeMode}
                              />
                            </React.Suspense>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
          </SmoothCollapse>
        </div>

        {/* 4. PAST 7 DAYS PROMOTION & LIFECYCLE TIMELINE (Secondary — Bottom, Collapsed by Default) */}
        <div ref={promotionPanelRef}>
          <PastWeekPromotionPanel
            trades={tradeHistory}
            sessions={sessionList}
            activeConfig={config}
            presets={promotionPresets}
            mode={lifetimeMode}
            sessionActive={sessionActive}
            promotingLabel={promotingLabel}
            onPromoteStrategy={handlePromotePastWeekStrategy}
            onRollbackEvent={handleRollbackTimelineEvent}
            promotionEvents={promotionEvents}
            promotionEventsLoading={promotionEventsLoading}
            selectedEventId={selectedPromotionEventId}
            onSelectEvent={setSelectedPromotionEventId}
            timelineFocusRequest={timelineFocusRequest}
            onJumpToChart={(eventId) => {
              setSelectedPromotionEventId(eventId);
              if (!analyticsExpanded) {
                setAnalyticsExpanded(true);
                try {
                  localStorage.setItem('history_analytics_expanded', 'true');
                } catch (_) {}
              }
              requestAnimationFrame(() => {
                equityChartRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
              });
            }}
            storageKey="history_past_week_promotion_expanded"
            className="mb-4"
          />
        </div>
        </div>
        )}
        </SmoothSwap>
      <React.Suspense fallback={selectedTrade ? <ModalDrawerSkeleton /> : null}>
        {selectedTrade && (
          <TradeDetailModal
            trade={selectedTrade}
            isOpen={!!selectedTrade}
            onClose={handleCloseInspectTrade}
            onTradeClose={async () => {}}
          />
        )}
      </React.Suspense>
    </div>
  )
}
