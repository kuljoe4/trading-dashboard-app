import React, { useMemo, useState } from 'react';
import { ChevronRight, Loader2, Search, X } from 'lucide-react';
import { fmtUSD, pnlClass, safeNum } from '../../lib/theme';
import { price as fmtPrice } from '../../lib/formatters';
import { cn } from '../ui/utils';
import { SimplePageHeader } from './SimplePageHeader';
import { SkeletonBlock } from '../ui/Skeletons';
import { goBack } from '../../utils/navigation.js';

/**
 * Progressive Simplified Active Positions view:
 * - minimal (95% less): Unrealized P&L + flat symbol/direction/P&L rows with inline Close
 * - clean (90% less): Adds slots, active risk %, strategy label, and Entry/Now/SL line
 * - focused (70% less): Adds Session P&L, Peak RR, symbol search, Long/Short filter, TP & R-multiple
 */
export const SimplifiedTradesView = ({
  mode = 'minimal',
  activeTrades = [],
  activePnl = 0,
  sessionPnl = 0,
  peakRr = 0,
  totalRiskPct = 0,
  maxOpenTrades = 5,
  maxTotalRiskPct = 5,
  coldUnhydrated = false,
  closingMap = {},
  onCloseTrade,
  onSelectTrade,
}) => {
  const isMinimal = mode === 'minimal';
  const isFocused = mode === 'focused';
  const [confirmSymbol, setConfirmSymbol] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState('ALL');

  const trades = Array.isArray(activeTrades) ? activeTrades : [];

  const filteredTrades = useMemo(() => {
    if (!isFocused) return trades;
    const needle = searchQuery.trim().toLowerCase();
    return trades.filter((t) => {
      if (directionFilter !== 'ALL') {
        const dir = String(t.direction || 'LONG').toUpperCase();
        if (dir !== directionFilter) return false;
      }
      if (needle) {
        const sym = String(t.symbol || '').toLowerCase();
        const strat = String(t.strategy_label || '').toLowerCase();
        if (!sym.includes(needle) && !strat.includes(needle)) return false;
      }
      return true;
    });
  }, [trades, isFocused, searchQuery, directionFilter]);

  return (
    <div
      data-testid="simplified-trades-view"
      data-view-mode={mode}
      className={cn(
        'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
        isMinimal ? 'max-w-[680px]' : isFocused ? 'max-w-[960px]' : 'max-w-[840px]'
      )}
    >
      <SimplePageHeader
        title="Positions"
        subtitle={coldUnhydrated ? 'Syncing…' : `${trades.length}`}
        backAction={() => goBack('#/')}
        showEngineSwitch
      />

      {/* Primary Active P&L Summary */}
      <section aria-label="Open P&L summary" className={isMinimal ? 'mb-6' : 'mb-8'}>
        {!isMinimal && <span className="text-xs font-medium text-dim">Open P&amp;L</span>}
        {coldUnhydrated ? (
          <SkeletonBlock className="h-10 w-36 rounded-lg mt-1.5" />
        ) : (
          <div className={cn('text-3xl sm:text-4xl font-bold font-mono tabular-nums tracking-tight', !isMinimal && 'mt-1', pnlClass(activePnl))}>
            {fmtUSD(activePnl)}
          </div>
        )}
        {!isMinimal && !coldUnhydrated && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-dim font-mono tabular-nums mt-1.5">
            <span>{trades.length}/{maxOpenTrades}</span>
            <span aria-hidden="true" className="text-border">·</span>
            <span className={Number(totalRiskPct || 0) > maxTotalRiskPct * 0.8 ? 'text-amber font-semibold' : undefined}>
              {Number(totalRiskPct || 0).toFixed(1)}%{isFocused ? `/${maxTotalRiskPct}% risk` : ''}
            </span>
            {isFocused && (
              <>
                <span aria-hidden="true" className="text-border">·</span>
                <span className={cn('font-semibold', pnlClass(sessionPnl))}>
                  {fmtUSD(sessionPnl)} sess
                </span>
                <span aria-hidden="true" className="text-border">·</span>
                <span>+{Number(peakRr || 0).toFixed(2)}R</span>
              </>
            )}
          </div>
        )}
      </section>

      {/* Focused (70%) Inline Search & Direction Filter */}
      {isFocused && trades.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 mb-4">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim pointer-events-none" aria-hidden="true" />
            <input
              type="text"
              inputMode="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search..."
              aria-label="Search open positions"
              className="w-full h-9 pl-8 pr-8 rounded-lg border border-border/70 bg-surface text-xs text-text placeholder:text-dim focus:outline-none focus:ring-2 focus:ring-accent"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-text cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-surface p-0.5 shrink-0">
            {['ALL', 'LONG', 'SHORT'].map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirectionFilter(dir)}
                className={cn(
                  'h-7 px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  directionFilter === dir
                    ? 'bg-accent text-on-accent'
                    : 'text-dim hover:text-text'
                )}
              >
                {dir === 'ALL' ? 'All' : dir === 'LONG' ? 'Long' : 'Short'}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Open Positions List */}
      <section aria-label="Active positions list">
        {coldUnhydrated ? (
          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {[0, 1].map((i) => (
              <div key={i} className="py-3.5 flex items-center justify-between">
                <SkeletonBlock className="h-4 w-32 rounded" />
                <SkeletonBlock className="h-4 w-20 rounded" />
              </div>
            ))}
          </div>
        ) : filteredTrades.length === 0 ? (
          <div className="py-8 border-t border-b border-border/40 text-xs text-dim">
            {trades.length === 0
              ? (isMinimal ? 'None' : 'No positions')
              : 'No matches'}
          </div>
        ) : (
          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {filteredTrades.map((trade) => {
              const sym = trade.symbol;
              const isLong = String(trade.direction || 'LONG').toUpperCase() === 'LONG';
              const pnl = safeNum(trade.pnl);
              const entry = Number(trade.entry_price || 0);
              const mark = Number(trade.current_price || trade.mark_price || trade.last_price || 0);
              const sl = Number(trade.current_sl ?? trade.sl_price ?? 0);
              const tp = Number(trade.tp_price || 0);
              const riskUsd = Math.abs(Number(trade.initial_risk_usdt || trade.risk_usdt || 0));
              const rr = riskUsd > 0 ? pnl / riskUsd : null;
              const isClosing = Boolean(closingMap[sym]);
              const isConfirming = confirmSymbol === sym;

              return (
                <div
                  key={trade.id || sym}
                  className="py-3.5 px-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-surface/40 transition-colors rounded-md"
                >
                  <button
                    type="button"
                    onClick={() => onSelectTrade?.(trade)}
                    aria-label={`Inspect ${sym} ${isLong ? 'Long' : 'Short'} ${fmtUSD(pnl)}`}
                    className="flex flex-col gap-1 min-w-0 flex-1 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none rounded"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-semibold text-text font-mono truncate">
                        {sym}
                      </span>
                      <span className={cn('text-xs font-semibold font-mono shrink-0', isLong ? 'text-green' : 'text-red')}>
                        {isMinimal ? (isLong ? 'L' : 'S') : (isLong ? 'Long' : 'Short')}
                      </span>
                      {!isMinimal && trade.strategy_label && (
                        <>
                          <span aria-hidden="true" className="text-border hidden sm:inline">·</span>
                          <span className="text-xs text-dim truncate hidden sm:inline">
                            {trade.strategy_label}
                          </span>
                        </>
                      )}
                    </div>

                    {!isMinimal && entry > 0 && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-dim">
                        <span>E {fmtPrice(entry)}</span>
                        {mark > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>{fmtPrice(mark)}</span>
                          </>
                        )}
                        {sl > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>SL {fmtPrice(sl)}</span>
                          </>
                        )}
                        {isFocused && tp > 0 && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span>TP {fmtPrice(tp)}</span>
                          </>
                        )}
                      </div>
                    )}
                  </button>

                  <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                    <div className="flex items-center gap-2">
                      {isFocused && rr !== null && (
                        <span className={cn('text-xs font-mono tabular-nums', rr >= 0 ? 'text-green' : 'text-red')}>
                          {rr >= 0 ? '+' : ''}{rr.toFixed(2)}R
                        </span>
                      )}
                      <span className={cn('text-sm font-semibold font-mono tabular-nums', pnlClass(pnl))}>
                        {fmtUSD(pnl)}
                      </span>
                    </div>

                    {isConfirming ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isClosing}
                          aria-label={`Confirm close ${sym}`}
                          onClick={async () => {
                            await onCloseTrade?.(sym);
                            setConfirmSymbol(null);
                          }}
                          className="h-8 px-2.5 rounded-lg bg-red text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
                        >
                          {isClosing && <Loader2 size={12} className="animate-spin" />}
                          <span>Confirm</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmSymbol(null)}
                          aria-label="Cancel close"
                          className="h-8 w-8 rounded-lg border border-border/60 text-dim hover:text-text flex items-center justify-center cursor-pointer"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isClosing}
                          aria-label={`Close ${sym}`}
                          onClick={() => setConfirmSymbol(sym)}
                          className="h-8 px-2.5 rounded-lg border border-border/60 bg-surface/60 hover:border-red/40 hover:text-red text-dim text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-red focus-visible:outline-none"
                        >
                          Close
                        </button>
                        {isFocused && (
                          <button
                            type="button"
                            onClick={() => onSelectTrade?.(trade)}
                            aria-label={`Inspect ${sym}`}
                            className="h-8 w-8 rounded-lg text-dim hover:text-text flex items-center justify-center cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                          >
                            <ChevronRight size={15} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
