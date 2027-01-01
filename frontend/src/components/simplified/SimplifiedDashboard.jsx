import React from 'react';
import { Play, Pause, Square, RotateCcw, ChevronRight, Edit3 } from 'lucide-react';
import { fmtUSD, pnlClass, safeNum } from '../../lib/theme';
import { price as fmtPrice } from '../../lib/formatters';
import { cn } from '../ui/utils';
import { SimplePageHeader } from './SimplePageHeader';
import { SkeletonBlock } from '../ui/Skeletons';
import { navigateTo } from '../../utils/navigation.js';

/**
 * Progressive Simplified Overview for:
 * - minimal (95% less): Account balance, session P&L, session button, flat open positions
 * - clean (90% less): Adds open P&L, slots, strategy label, active strategies list
 * - focused (70% less): Adds today's P&L, active risk vs cap, entry/SL/RR preview, strategy win rates & edit controls
 */
export const SimplifiedDashboard = ({
  mode = 'minimal',
  balance = 0,
  totalPnl = 0,
  activePnl = 0,
  todaysPnl = 0,
  totalRiskPct = 0,
  sessionActive = false,
  sessionPaused = false,
  pausedStrategies = [],
  activeTrades = [],
  strategies = [],
  config = {},
  lastSession = null,
  tradingMode = 'paper',
  selectedEngine = null,
  loading = false,
  coldUnhydrated = false,
  apiStatus = {},
  onStartNew,
  onResumeLast,
  onRequestStop,
  onTogglePause,
  onSelectStrategy,
  onEditStrategy,
}) => {
  const isMinimal = mode === 'minimal';
  const isClean = mode === 'clean';
  const isFocused = mode === 'focused';
  const openTrades = Array.isArray(activeTrades) ? activeTrades : [];
  const maxOpen = Number(config?.max_open_trades) || 5;
  const maxRiskCap = Number(config?.max_total_risk_pct) || 5;
  const startingBal = tradingMode === 'paper'
    ? (Number(config?.paper_starting_balance) || 10000)
    : Math.max(1, safeNum(balance) - safeNum(totalPnl));
  const pnlPct = startingBal > 0 ? (safeNum(totalPnl) / startingBal) * 100 : 0;
  const isLaunchBlocked = Boolean(coldUnhydrated || loading || apiStatus?.isBanned || apiStatus?.isGeoBlocked);

  const modeLabel = tradingMode === 'paper' ? 'Paper' : tradingMode === 'testnet' ? 'Testnet' : 'Live';
  const statusSubtitle = coldUnhydrated
    ? 'Syncing…'
    : isClean
      ? (sessionActive ? (sessionPaused ? 'Paused' : 'Live') : 'Off')
      : `${sessionActive ? (sessionPaused ? 'Paused' : 'Running') : 'Stopped'} · ${modeLabel}`;

  return (
    <div
      data-testid="simplified-dashboard"
      data-view-mode={mode}
      className={cn(
        'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
        isMinimal ? 'max-w-[680px]' : isFocused ? 'max-w-[960px]' : 'max-w-[840px]'
      )}
    >
      <SimplePageHeader
        title={isMinimal ? 'Home' : 'Overview'}
        subtitle={statusSubtitle}
        showEngineSwitch
      />

      {/* Primary Focal Anchor: Balance + Session P&L + Core Action */}
      <section aria-label="Account summary" className={isMinimal ? 'mb-8' : 'mb-10'}>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-5">
          <div className="flex flex-col gap-1.5">
            {!isMinimal && (
              <span className="text-xs font-medium text-dim">Balance</span>
            )}
            {coldUnhydrated ? (
              <SkeletonBlock className="h-10 w-44 rounded-lg" />
            ) : (
              <div className="text-3xl sm:text-4xl font-bold font-mono tabular-nums tracking-tight text-text">
                ${safeNum(balance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm font-mono tabular-nums mt-0.5">
              {coldUnhydrated ? (
                <SkeletonBlock className="h-4 w-32 rounded" />
              ) : (
                <>
                  <span className={cn('font-semibold', pnlClass(totalPnl))}>
                    {fmtUSD(totalPnl)} ({pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%)
                  </span>
                  {isFocused && <span className="text-dim font-sans text-xs">session</span>}
                </>
              )}

              {!isMinimal && !coldUnhydrated && (
                <>
                  <span aria-hidden="true" className="text-border">·</span>
                  <span className={cn('text-xs font-semibold', pnlClass(activePnl))}>
                    {fmtUSD(activePnl)}{isFocused ? ' open' : ''}
                  </span>
                  <span aria-hidden="true" className="text-border">·</span>
                  <span className="text-xs text-dim">
                    {openTrades.length}/{maxOpen}{isFocused ? ' slots' : ''}
                  </span>
                </>
              )}

              {isFocused && !coldUnhydrated && (
                <>
                  <span aria-hidden="true" className="text-border">·</span>
                  <span className={cn(
                    'text-xs font-semibold',
                    Number(totalRiskPct || 0) > maxRiskCap * 0.8 ? 'text-amber' : 'text-dim'
                  )}>
                    {Number(totalRiskPct || 0).toFixed(1)}%/{maxRiskCap}% risk
                  </span>
                  <span aria-hidden="true" className="text-border">·</span>
                  <span className={cn('text-xs font-semibold', pnlClass(todaysPnl))}>
                    {fmtUSD(todaysPnl)} today
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Single Clear Session Action */}
          <div className="flex items-center gap-2 shrink-0">
            {sessionActive ? (
              <button
                type="button"
                onClick={onRequestStop}
                disabled={loading || coldUnhydrated}
                aria-label="Stop session"
                className="h-9 px-4 rounded-lg border border-red/35 bg-red/10 hover:bg-red/20 text-red text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
              >
                {isFocused && <Square size={12} aria-hidden="true" />}
                <span>Stop</span>
              </button>
            ) : (
              <>
                {lastSession && (
                  <button
                    type="button"
                    onClick={onResumeLast}
                    disabled={isLaunchBlocked}
                    aria-label="Resume last session"
                    className="h-9 px-4 rounded-lg bg-accent hover:bg-accent/90 text-on-accent text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                  >
                    {isFocused && <RotateCcw size={12} aria-hidden="true" />}
                    <span>Resume</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onStartNew}
                  disabled={isLaunchBlocked}
                  aria-label={selectedEngine ? `Start ${selectedEngine === 'live' ? 'Live' : 'Paper'} session` : 'Start new session'}
                  className={cn(
                    'h-9 px-4 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    lastSession
                      ? 'border border-border/70 bg-surface hover:bg-surface-elevated text-text'
                      : 'bg-accent hover:bg-accent/90 text-on-accent'
                  )}
                >
                  {isFocused && <Play size={12} aria-hidden="true" />}
                  <span>{isFocused && selectedEngine ? `Start ${selectedEngine === 'live' ? 'Live' : 'Paper'}` : 'Start'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Open Positions — Clean Hairline Rows */}
      <section aria-label="Open positions" className={isMinimal ? 'mb-6' : 'mb-10'}>
        <div className="flex items-center justify-between mb-2.5">
          <h2 className="text-sm font-semibold text-text">
            Positions
            {!isMinimal && (
              <span className="ml-2 font-mono text-xs font-normal text-dim tabular-nums">
                {openTrades.length}
              </span>
            )}
          </h2>
          {openTrades.length > 0 && (
            <button
              type="button"
              onClick={() => navigateTo('#/trades')}
              aria-label="View all open positions"
              className="text-xs font-medium text-dim hover:text-text transition-colors cursor-pointer whitespace-nowrap"
            >
              {isFocused ? 'View all' : 'All'}
            </button>
          )}
        </div>

        {coldUnhydrated ? (
          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {[0, 1].map((i) => (
              <div key={i} className="py-3.5 flex items-center justify-between">
                <SkeletonBlock className="h-4 w-28 rounded" />
                <SkeletonBlock className="h-4 w-20 rounded" />
              </div>
            ))}
          </div>
        ) : openTrades.length === 0 ? (
          <div className="py-6 border-t border-b border-border/40 text-xs text-dim">
            {isMinimal ? 'None' : 'No positions'}
          </div>
        ) : (
          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {openTrades.map((trade) => {
              const isLong = String(trade.direction || 'LONG').toUpperCase() === 'LONG';
              const pnl = safeNum(trade.pnl);
              const entry = Number(trade.entry_price || 0);
              const mark = Number(trade.current_price || trade.mark_price || trade.last_price || 0);
              const sl = Number(trade.current_sl ?? trade.sl_price ?? 0);
              const riskUsd = Math.abs(Number(trade.initial_risk_usdt || trade.risk_usdt || 0));
              const rr = riskUsd > 0 ? pnl / riskUsd : null;

              return (
                <button
                  key={trade.id || trade.symbol}
                  type="button"
                  onClick={() => navigateTo(`#/trade/${encodeURIComponent(trade.id || trade.symbol)}`)}
                  aria-label={`${trade.symbol} ${isLong ? 'Long' : 'Short'} ${fmtUSD(pnl)}`}
                  className="w-full py-3 px-1 flex items-center justify-between gap-4 text-left hover:bg-surface/40 transition-colors cursor-pointer group focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded-md"
                >
                  <div className="flex flex-col gap-1 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-semibold text-text font-mono truncate">
                        {trade.symbol}
                      </span>
                      <span className={cn('text-xs font-semibold font-mono shrink-0', isLong ? 'text-green' : 'text-red')}>
                        {isMinimal ? (isLong ? 'L' : 'S') : (isLong ? 'Long' : 'Short')}
                      </span>
                      {!isMinimal && trade.strategy_label && (
                        <>
                          <span aria-hidden="true" className="text-border hidden sm:inline">·</span>
                          <span className="text-xs text-dim truncate strategy-name">
                            {trade.strategy_label}
                          </span>
                        </>
                      )}
                    </div>

                    {isFocused && entry > 0 && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-dim">
                        <span>E {fmtPrice(entry)}</span>
                        {mark > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>Now {fmtPrice(mark)}</span>
                          </>
                        )}
                        {sl > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>SL {fmtPrice(sl)}</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {isFocused && rr !== null && (
                      <span className={cn('text-xs font-mono tabular-nums hidden xs:inline', rr >= 0 ? 'text-green' : 'text-red')}>
                        {rr >= 0 ? '+' : ''}{rr.toFixed(2)}R
                      </span>
                    )}
                    <span className={cn('text-sm font-semibold font-mono tabular-nums', pnlClass(pnl))}>
                      {fmtUSD(pnl)}
                    </span>
                    {isFocused && (
                      <ChevronRight size={14} className="text-dim/60 group-hover:text-text transition-colors" aria-hidden="true" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Strategies — Shown in Clean (90%) and Focused (70%) modes */}
      {!isMinimal && sessionActive && strategies.length > 0 && (
        <section aria-label="Strategies">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="text-sm font-semibold text-text">
              Strategies
              {isFocused && (
                <span className="ml-2 font-mono text-xs font-normal text-dim tabular-nums">
                  {strategies.length}
                </span>
              )}
            </h2>
          </div>

          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {strategies.map((strat) => {
              const isPaused = pausedStrategies.includes(strat.label) || sessionPaused;
              const winRate = strat.entryCount > 0 ? Math.round((Number(strat.hitCount || 0) / strat.entryCount) * 100) : null;
              return (
                <div
                  key={strat.label}
                  className="py-3 px-1 flex items-center justify-between gap-4 hover:bg-surface/40 transition-colors rounded-md"
                >
                  <button
                    type="button"
                    onClick={() => onSelectStrategy?.(strat.label)}
                    className="flex flex-col gap-1 min-w-0 flex-1 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', isPaused ? 'bg-amber' : 'bg-green')} aria-hidden="true" />
                      <span className="text-sm font-medium text-text truncate strategy-name">
                        {strat.label}
                      </span>
                      {isFocused && (
                        <span className={cn('text-xs shrink-0', isPaused ? 'text-amber' : 'text-green')}>
                          {isPaused ? 'Paused' : 'Active'}
                        </span>
                      )}
                      {strat.activeTradeCount > 0 && (
                        <>
                          <span aria-hidden="true" className="text-border hidden sm:inline">·</span>
                          <span className="text-xs text-dim font-mono tabular-nums hidden sm:inline">
                            {strat.activeTradeCount}{isFocused ? ' open' : ''}
                          </span>
                        </>
                      )}
                    </div>

                    {isFocused && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-dim pl-3.5">
                        <span>{Number(strat.entryCount || 0)}t</span>
                        {winRate !== null && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>{winRate}%</span>
                          </>
                        )}
                        {Number(strat.riskPct || 0) > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>{Number(strat.riskPct).toFixed(1)}% risk</span>
                          </>
                        )}
                      </div>
                    )}
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className={cn('text-sm font-semibold font-mono tabular-nums', pnlClass(strat.totalPnl))}>
                      {fmtUSD(strat.totalPnl)}
                    </span>
                    {isFocused && onEditStrategy && (
                      <button
                        type="button"
                        onClick={() => onEditStrategy(strat.label)}
                        aria-label={`Edit ${strat.label}`}
                        className="h-8 w-8 rounded-lg border border-border/60 bg-surface/60 hover:bg-surface text-dim hover:text-text flex items-center justify-center transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                      >
                        <Edit3 size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onTogglePause?.(strat.label)}
                      aria-label={isPaused ? `Resume ${strat.label}` : `Pause ${strat.label}`}
                      className="h-8 w-8 rounded-lg border border-border/60 bg-surface/60 hover:bg-surface text-dim hover:text-text flex items-center justify-center transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                    >
                      {isPaused ? <Play size={12} /> : <Pause size={12} />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
