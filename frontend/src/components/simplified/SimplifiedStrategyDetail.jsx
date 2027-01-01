import React from 'react';
import { ArrowLeft, Pause, Play, Edit3, ChevronRight } from 'lucide-react';
import { fmtUSD, pnlClass, safeNum } from '../../lib/theme';
import { price as fmtPrice } from '../../lib/formatters';
import { cn } from '../ui/utils';
import { SimplePageHeader } from './SimplePageHeader';
import { useTradingStore } from '../../store/trading';
import { navigateTo } from '../../utils/navigation.js';

/**
 * Serene Strategy Detail view for 95% Minimal, 90% Clean, and 70% Focused modes.
 * Never returns blank on missing/inactive strategy — always provides Back and view switcher.
 */
export const SimplifiedStrategyDetail = ({
  mode = 'minimal',
  s,
  onBack,
  onEdit,
  onPause,
}) => {
  const isMinimal = mode === 'minimal';
  const isFocused = mode === 'focused';
  const activeTrades = useTradingStore((state) => state.activeTrades || []);
  const pausedStrategies = useTradingStore((state) => state.pausedStrategies || []);
  const sessionPaused = useTradingStore((state) => state.sessionPaused);
  const setViewMode = useTradingStore((state) => state.setViewMode);

  if (!s) {
    return (
      <div
        data-testid="simplified-strategy-detail"
        data-view-mode={mode}
        className={cn(
          'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
          isMinimal ? 'max-w-[720px]' : isFocused ? 'max-w-[960px]' : 'max-w-[880px]'
        )}
      >
        <SimplePageHeader
          title="Strategy"
          subtitle="Unavailable"
          backAction={onBack}
        />
        <div className="py-10 border-t border-b border-border/40 flex flex-col items-start gap-4">
          <p className="text-sm text-dim">
            This strategy is no longer active or the trading engine was switched.
          </p>
          <button
            type="button"
            onClick={onBack}
            className="h-9 px-4 rounded-lg border border-border/70 bg-surface hover:bg-surface-elevated text-text text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back to Overview</span>
          </button>
        </div>
      </div>
    );
  }

  const label = s.strategy_label || 'Momentum Strategy';
  const isPaused = pausedStrategies.includes(label) || sessionPaused;
  const strategyTrades = activeTrades.filter(
    (t) => (t.strategy_label || 'Momentum Strategy') === label
  );

  const totalPnl = safeNum(s.totalPnl);
  const activePnl = safeNum(s.activePnl);
  const riskPct = safeNum(s.totalRiskPct);
  const entryCount = Number(s.entryCount || 0);
  const hitCount = Number(s.hitCount || 0);
  const winRate = entryCount > 0 ? Math.round((hitCount / entryCount) * 100) : null;

  return (
    <div
      data-testid="simplified-strategy-detail"
      data-view-mode={mode}
      className={cn(
        'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
        isMinimal ? 'max-w-[680px]' : isFocused ? 'max-w-[960px]' : 'max-w-[840px]'
      )}
    >
      <SimplePageHeader
        title={label}
        wrapTitleOnMobile
        subtitle={isPaused ? 'Paused' : 'Running'}
        backAction={onBack}
      />

      {/* Core Metric + Controls */}
      <section aria-label="Strategy summary" className={isMinimal ? 'mb-8' : 'mb-10'}>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-5">
          <div className="flex flex-col gap-1.5">
            {!isMinimal && <span className="text-xs font-medium text-dim">P&amp;L</span>}
            <div className={cn('text-3xl sm:text-4xl font-bold font-mono tabular-nums tracking-tight', pnlClass(totalPnl))}>
              {fmtUSD(totalPnl)}
            </div>
            {!isMinimal && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-dim font-mono tabular-nums mt-0.5">
                <span>{strategyTrades.length} open</span>
                <span aria-hidden="true" className="text-border">·</span>
                <span>{entryCount}t</span>
                {winRate !== null && (
                  <>
                    <span aria-hidden="true" className="text-border">·</span>
                    <span>{winRate}%</span>
                  </>
                )}
                {isFocused && (
                  <>
                    <span aria-hidden="true" className="text-border">·</span>
                    <span className={cn('font-semibold', pnlClass(activePnl))}>{fmtUSD(activePnl)} open</span>
                    <span aria-hidden="true" className="text-border">·</span>
                    <span>{riskPct.toFixed(1)}% risk</span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onPause?.(label)}
              aria-label={isPaused ? `Resume ${label}` : `Pause ${label}`}
              className="h-9 px-3.5 rounded-lg border border-border/70 bg-surface hover:bg-surface-elevated text-text text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
            >
              {isFocused && (isPaused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />)}
              <span>{isPaused ? 'Resume' : 'Pause'}</span>
            </button>
            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                aria-label={`Edit ${label}`}
                className="h-9 px-3.5 rounded-lg border border-border/70 bg-surface hover:bg-surface-elevated text-text text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
              >
                {isFocused && <Edit3 size={13} aria-hidden="true" />}
                <span>Edit</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Open Positions for Strategy */}
      <section aria-label="Strategy open positions" className="mb-8">
        <h2 className="text-sm font-semibold text-text mb-2.5">
          Positions
          {!isMinimal && (
            <span className="ml-2 font-mono text-xs font-normal text-dim tabular-nums">
              {strategyTrades.length}
            </span>
          )}
        </h2>

        {strategyTrades.length === 0 ? (
          <div className="py-6 border-t border-b border-border/40 text-xs text-dim">
            {isMinimal ? 'None' : 'No positions'}
          </div>
        ) : (
          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {strategyTrades.map((trade) => {
              const isLong = String(trade.direction || 'LONG').toUpperCase() === 'LONG';
              const pnl = safeNum(trade.pnl);
              const entry = Number(trade.entry_price || 0);
              const sl = Number(trade.current_sl ?? trade.sl_price ?? 0);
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
                    </div>
                    {isFocused && entry > 0 && (
                      <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-dim">
                        <span>E {fmtPrice(entry)}</span>
                        {sl > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>SL {fmtPrice(sl)}</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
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

      {isFocused && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setViewMode('full')}
            className="text-xs font-medium text-dim hover:text-text transition-colors cursor-pointer"
          >
            Full view
          </button>
        </div>
      )}
    </div>
  );
};
