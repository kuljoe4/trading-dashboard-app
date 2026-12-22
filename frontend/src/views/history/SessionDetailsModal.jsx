import React, { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, motion } from 'framer-motion'
import { fmtUSD, pnlClass, safeNum } from '../../lib/theme'
import { extractTradeR, fmtR } from '../../lib/analytics'
import { cn, Tooltip, CopyButton, Btn } from '../../components/ui/primitives'
import { MOTION_EASE } from '../../components/ui/SmoothMotion'
import { formatDuration } from '../../lib/formatters'
import { computeStrategyConfigDiffs } from '../../utils/configDiff'
import { sessionAPI } from '../../api/client'
import { History as HistoryIcon, Clock, Shield, ShieldCheck, ChevronRight, ChevronDown, Zap, BarChart3, Target, Info, Layers, Copy, CheckCircle2, X, Activity, SlidersHorizontal, TrendingUp, TrendingDown } from 'lucide-react'
import { strategyLabel, parseTradeTsMs } from './historyHelpers'

export const SessionDetailsModal = ({ isOpen, onClose, session, trades }) => {
  const [hydratedConfig, setHydratedConfig] = useState(null);
  const [configLoading, setConfigLoading] = useState(false);

  useEffect(() => {
    if (!isOpen || !session?.id || !session?._configTrimmed) {
      setHydratedConfig(null);
      setConfigLoading(false);
      return;
    }
    let cancelled = false;
    setConfigLoading(true);
    sessionAPI
      .getConfig(session.id)
      .then((res) => {
        if (!cancelled && res?.data?.config) {
          setHydratedConfig(res.data.config);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, session?.id, session?._configTrimmed]);

  const effectiveConfig = hydratedConfig || session?.config || null;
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
                <div className="flex justify-between items-start mb-4 pb-3 border-b border-border/30 gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent shrink-0">
                      <Info size={18} />
                    </div>
                    <div className="min-w-0">
                      <Dialog.Title className="text-sm font-bold tracking-tight text-text truncate">Session Details</Dialog.Title>
                      <Dialog.Description className="text-[11px] text-dim font-medium mt-0.5 truncate">Technical lifecycle &amp; metrics</Dialog.Description>
                    </div>
                  </div>
                  <Tooltip content="Close">
                    <Dialog.Close asChild>
                      <button type="button" className="min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center text-dim hover:text-text p-2 sm:p-1.5 hover:bg-surface-elevated rounded-lg transition-[background-color,color,transform] duration-150 active:scale-90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer shrink-0" aria-label="Close dialog">
                        <X size={16} />
                      </button>
                    </Dialog.Close>
                  </Tooltip>
                </div>

                {/* Body Content - Scrollable */}
                <div className="flex-1 overflow-y-auto flex flex-col gap-4 pr-1 no-scrollbar">
                  {/* Performance Summary Card (Win Rate, Avg R & Profit Factor) */}
                  <div className="bg-background/40 border border-border/45 rounded-xl p-3.5 sm:p-4 grid grid-cols-3 gap-3 font-mono tabular-nums">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-[11px] font-sans text-dim font-semibold">Win Rate</span>
                      <span className="text-xs sm:text-sm font-bold text-text truncate">
                        {winRate.toFixed(1)}% <span className="text-[11px] text-dim font-normal">({winCount}W/{lossCount}L)</span>
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 items-center text-center min-w-0">
                      <Tooltip content={rCount > 0 ? `Mean realized R-multiple across ${rCount} trades (Cumulative ${fmtR(totalR)}). Normalizes performance to 1R initial risk for fair comparison.` : 'No R-multiple data recorded for this session.'}>
                        <span className="text-[11px] font-sans text-dim font-semibold cursor-help">Avg R</span>
                      </Tooltip>
                      <span className={cn("text-xs sm:text-sm font-bold truncate", rCount === 0 ? "text-dim" : avgR > 0 ? "text-green" : avgR < 0 ? "text-red" : "text-text")}>
                        {rCount > 0 ? fmtR(avgR) : '---'}
                        {rCount > 0 && <span className="text-[10.5px] text-dim font-normal ml-1 hidden sm:inline">({fmtR(totalR, 1)})</span>}
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 items-end text-right min-w-0">
                      <span className="text-[11px] font-sans text-dim font-semibold">Profit Factor</span>
                      <span className={cn("text-xs sm:text-sm font-bold truncate", profitFactor >= 1.0 ? "text-green" : "text-amber")}>
                        {profitFactor.toFixed(2)} PF
                      </span>
                    </div>
                  </div>

                  {/* General Overview Card */}
                  <div className="bg-background/40 border border-border/55 rounded-xl p-4 flex flex-col gap-3.5">
                    <div className="grid grid-cols-2 gap-4">
                      <div className="flex flex-col gap-1">
                        <span className="text-[11px] text-dim font-semibold">Strategy Label</span>
                        <span className="text-xs font-bold text-text">{label}</span>
                      </div>
                      <div className="flex flex-col gap-1 items-end text-right">
                        <span className="text-[11px] text-dim font-semibold">Environment</span>
                        <span className={cn(
                          "text-[11px] font-bold uppercase tracking-wide inline-flex items-center gap-1.5",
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
                        <span className="text-[10.5px] text-dim font-semibold">Session UUID</span>
                        <span className="text-[11px] font-mono font-medium text-text truncate pr-2 select-all">{session.id}</span>
                      </div>
                      <CopyButton value={session.id} tooltip="Copy session ID" successTooltip="Copied session ID!" className="p-2 bg-background border border-border/45 rounded-md shrink-0 opacity-85 group-hover:opacity-100 transition-opacity hover:bg-accent hover:text-on-accent hover:border-accent" />
                    </div>

                    <div className="flex justify-between items-center border-t border-border/25 pt-3">
                      <span className="text-[11px] text-dim font-semibold">Net Fees & Funding</span>
                      <div className="flex items-center gap-2.5 font-mono text-[11px] font-bold">
                        <span className="text-red bg-red/10 px-2 py-0.5 rounded border border-red/20">F: {fmtUSD(-sessionFees)}</span>
                        <span className={cn("px-2 py-0.5 rounded border", sessionFunding > 0 ? "text-red bg-red/10 border-red/20" : "text-green bg-green/10 border-green/20")}>
                          FD: {fmtUSD(-sessionFunding)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Timing details */}
                  <div className="bg-background/40 border border-border/45 rounded-xl p-4 grid grid-cols-2 gap-4">
                    <div className="flex flex-col gap-1">
                      <span className="text-[10.5px] text-dim font-semibold">Started At</span>
                      <span className="text-xs font-semibold text-text tabular-nums">{new Date(session.startTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-[10.5px] text-dim font-semibold">Ended At</span>
                      <span className="text-xs font-semibold text-text tabular-nums">
                        {session.endTime ? new Date(session.endTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Active / Unfinished'}
                      </span>
                    </div>
                    <div className="col-span-2 flex flex-col gap-1 pt-2.5 border-t border-border/25">
                      <span className="text-[10.5px] text-dim font-semibold">Total Active Duration</span>
                      <span className="text-xs font-bold text-accent flex items-center gap-1.5 font-mono tabular-nums">
                        <Clock size={12} /> {duration}
                      </span>
                    </div>
                  </div>

                  {/* Knife Catch Performance Card */}
                  {knifeCount > 0 && (
                    <div className="bg-amber/5 border border-amber/25 rounded-xl p-3.5 sm:p-4 flex items-center justify-between gap-3">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-amber font-bold text-xs tracking-tight flex items-center gap-1.5">
                            <Zap size={13} className="shrink-0" /> Knife Catch Performance
                          </span>
                        </div>
                        <span className="text-[11px] text-dim font-medium">
                          {knifeCount} {knifeCount === 1 ? 'trade' : 'trades'} executed with velocity ROC &amp; wick rejection
                        </span>
                      </div>
                      <div className="flex flex-col items-end shrink-0">
                        <span className="text-[10.5px] text-dim font-semibold">Acc. PnL</span>
                        <span className={cn("text-xs sm:text-sm font-bold font-mono tracking-tight tabular-nums", pnlClass(knifeAccPnl))}>
                          {fmtUSD(knifeAccPnl)}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Active Variants details */}
                  <div className="bg-background/40 border border-border/55 rounded-xl p-4 flex flex-col gap-3">
                    <div className="text-[11px] text-dim font-semibold">Active Variations ({activeLabels.length})</div>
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
                          <div key={l} className="flex items-center justify-between gap-3 p-2.5 bg-surface/60 border border-border/30 rounded-lg hover:border-accent/25 transition-all">
                            <div className="flex flex-col gap-1 min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-xs font-bold text-text truncate max-w-[200px] sm:max-w-xs">{l}</span>
                                <span className="text-[10.5px] font-mono font-medium text-dim shrink-0">
                                  ({tradeCount} {tradeCount === 1 ? 'trade' : 'trades'})
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className={cn(
                                  "text-[10px] font-bold px-1.5 py-0.5 rounded border uppercase leading-none tracking-wide",
                                  isBase ? "text-blue border-blue/25 bg-blue/10" : "text-purple border-purple/25 bg-purple/10"
                                )}>
                                  {isBase ? 'Base' : 'Variant'}
                                </span>
                                <span className="text-[10.5px] font-mono text-dim tabular-nums">
                                  Fees: {fmtUSD(-feeVal)} | Funding: {fmtUSD(-fundingVal)}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 flex-wrap text-[10.5px] font-mono text-accent mt-0.5 tabular-nums">
                                <Tooltip content="Active span (first entry to last exit), average trade hold duration, and cumulative trade duration for this strategy">
                                  <span className="inline-flex items-center gap-1.5 cursor-help">
                                    <Clock size={11} className="shrink-0" />
                                    <span>Span: <strong className="font-bold text-text">{spanDurMs !== null ? formatDuration(spanDurMs) : '---'}</strong></span>
                                    <span className="text-dim/50">·</span>
                                    <span>Avg: <strong className="font-bold text-text">{avgDurMs !== null ? formatDuration(avgDurMs) : '---'}</strong></span>
                                    <span className="text-dim/50">·</span>
                                    <span>Total: <strong className="font-bold text-text">{totalDurMs !== null ? formatDuration(totalDurMs) : '---'}</strong></span>
                                  </span>
                                </Tooltip>
                              </div>
                            </div>
                            <div className="flex flex-col items-end shrink-0 text-right font-mono tabular-nums">
                              <span className={cn("text-xs font-bold tracking-tight", pnlClass(pnlVal))}>
                                {fmtUSD(pnlVal)}
                              </span>
                              {variantAvgR !== null && (
                                <span className={cn("text-[10.5px] font-semibold", variantAvgR > 0 ? "text-green" : variantAvgR < 0 ? "text-red" : "text-dim")}>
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
                  {effectiveConfig && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] text-dim font-semibold">
                        Technical Parameters JSON{configLoading ? ' (Loading full config…)' : ''}
                      </span>
                      <div className="bg-background/60 border border-border/45 rounded-xl p-3 max-h-[200px] overflow-y-auto scrollbar-thin scrollbar-thumb-border hover:scrollbar-thumb-accent/50">
                        <pre className="text-[11px] font-mono text-text/90 leading-relaxed whitespace-pre-wrap select-all">
                          {JSON.stringify(effectiveConfig, null, 2)}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="mt-5 pt-3 border-t border-border/25 flex justify-end">
                  <Dialog.Close asChild>
                    <button type="button" aria-label="Close details dialog" className="px-5 py-2 bg-accent/10 hover:bg-accent/15 border border-accent/25 text-accent rounded-xl text-xs font-semibold transition-all active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer h-9">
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

export default SessionDetailsModal;
