import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import { fmtUSD, pnlClass, safeNum } from '../../lib/theme';
import { price as fmtPrice } from '../../lib/formatters';
import { cn } from '../ui/utils';
import { SimplePageHeader } from './SimplePageHeader';
import { SkeletonBlock } from '../ui/Skeletons';
import { PaginationBar, paginateItems } from '../ui/PaginationBar';
import { useSelectedEngine } from '../../hooks/useSelectedEngine';
import { goBack } from '../../utils/navigation.js';

const formatShortDate = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/**
 * Progressive Simplified Trade History view:
 * - minimal (95% less): Realized P&L + win rate + flat closed trade rows
 * - clean (90% less): Adds W/L breakdown, strategy label, and Paper/Live toggle (when single-engine)
 * - focused (70% less): Adds avg P&L, search, Wins/Losses filter, and Entry -> Exit prices
 */
export const SimplifiedHistoryView = ({
  mode = 'minimal',
  trades = [],
  loading = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore = null,
  lifetimeMode = null,
  onLifetimeModeChange = null,
  onSelectTrade,
}) => {
  const isMinimal = mode === 'minimal';
  const isFocused = mode === 'focused';
  const selectedEngine = useSelectedEngine();
  const pageSize = isMinimal ? 15 : isFocused ? 25 : 20;
  const [page, setPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('ALL');
  const listTopRef = useRef(null);

  useEffect(() => {
    setPage(1);
  }, [pageSize, lifetimeMode]);

  const sortedTrades = useMemo(() => {
    const list = Array.isArray(trades) ? trades : [];
    return [...list].sort((a, b) => {
      const ta = Number(a?.exit_ts_ms || (a?.exit_ts ? new Date(a.exit_ts).getTime() : 0) || (a?.entry_ts ? new Date(a.entry_ts).getTime() : 0));
      const tb = Number(b?.exit_ts_ms || (b?.exit_ts ? new Date(b.exit_ts).getTime() : 0) || (b?.entry_ts ? new Date(b.entry_ts).getTime() : 0));
      return tb - ta;
    });
  }, [trades]);

  const filteredTrades = useMemo(() => {
    if (!isFocused) return sortedTrades;
    const needle = searchQuery.trim().toLowerCase();
    return sortedTrades.filter((t) => {
      const pnl = safeNum(t?.pnl);
      if (outcomeFilter === 'WINS' && pnl <= 0) return false;
      if (outcomeFilter === 'LOSSES' && pnl >= 0) return false;
      if (needle) {
        const sym = String(t?.symbol || '').toLowerCase();
        const strat = String(t?.strategy_label || '').toLowerCase();
        if (!sym.includes(needle) && !strat.includes(needle)) return false;
      }
      return true;
    });
  }, [sortedTrades, isFocused, searchQuery, outcomeFilter]);

  const { totalPnl, wins, losses, winRate, avgPnl } = useMemo(() => {
    let pnl = 0;
    let w = 0;
    let l = 0;
    for (let i = 0; i < filteredTrades.length; i++) {
      const v = safeNum(filteredTrades[i]?.pnl);
      pnl += v;
      if (v > 0) w++;
      else if (v < 0) l++;
    }
    const decided = w + l;
    return {
      totalPnl: pnl,
      wins: w,
      losses: l,
      winRate: decided > 0 ? Math.round((w / decided) * 100) : null,
      avgPnl: filteredTrades.length > 0 ? pnl / filteredTrades.length : 0,
    };
  }, [filteredTrades]);

  const pagination = useMemo(
    () => paginateItems(filteredTrades, page, pageSize),
    [filteredTrades, page, pageSize]
  );
  const visibleTrades = pagination.items;

  const handlePageChange = (nextPage) => {
    setPage(nextPage);
    if (listTopRef.current && typeof listTopRef.current.scrollIntoView === 'function') {
      listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const showSingleEngineModeToggle = !selectedEngine && lifetimeMode && typeof onLifetimeModeChange === 'function';

  return (
    <div
      data-testid="simplified-history-view"
      data-view-mode={mode}
      className={cn(
        'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
        isMinimal ? 'max-w-[680px]' : isFocused ? 'max-w-[960px]' : 'max-w-[840px]'
      )}
    >
      <SimplePageHeader
        title="History"
        subtitle={loading && sortedTrades.length === 0 ? 'Loading…' : `${filteredTrades.length}`}
        backAction={() => goBack('#/')}
        showEngineSwitch
        actions={
          showSingleEngineModeToggle ? (
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-surface p-0.5 shrink-0">
              {['paper', 'live'].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onLifetimeModeChange(m)}
                  className={cn(
                    'h-7 px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    lifetimeMode === m ? 'bg-accent text-on-accent' : 'text-dim hover:text-text'
                  )}
                >
                  {m === 'paper' ? 'Paper' : 'Live'}
                </button>
              ))}
            </div>
          ) : null
        }
      />

      {/* Realized P&L Focal Anchor */}
      <section aria-label="History summary" className={isMinimal ? 'mb-6' : 'mb-8'}>
        {!isMinimal && <span className="text-xs font-medium text-dim">Realized</span>}
        {loading && sortedTrades.length === 0 ? (
          <SkeletonBlock className="h-10 w-40 rounded-lg mt-1.5" />
        ) : (
          <div className={cn('text-3xl sm:text-4xl font-bold font-mono tabular-nums tracking-tight', !isMinimal && 'mt-1', pnlClass(totalPnl))}>
            {fmtUSD(totalPnl)}
          </div>
        )}
        {!loading && winRate !== null && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-dim font-mono tabular-nums mt-1.5">
            <span>{winRate}%{isFocused ? ' win' : ''}</span>
            {!isMinimal && (
              <>
                <span aria-hidden="true" className="text-border">·</span>
                <span>{wins}W/{losses}L</span>
              </>
            )}
            {isFocused && (
              <>
                <span aria-hidden="true" className="text-border">·</span>
                <span className={cn('font-semibold', pnlClass(avgPnl))}>
                  {fmtUSD(avgPnl)} avg
                </span>
              </>
            )}
          </div>
        )}
      </section>

      {/* Focused (70%) Inline Search & Outcome Filter */}
      {isFocused && sortedTrades.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 mb-4">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim pointer-events-none" aria-hidden="true" />
            <input
              type="text"
              inputMode="search"
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
              placeholder="Search..."
              aria-label="Search closed trades"
              className="w-full h-9 pl-8 pr-8 rounded-lg border border-border/70 bg-surface text-xs text-text placeholder:text-dim focus:outline-none focus:ring-2 focus:ring-accent"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => { setSearchQuery(''); setPage(1); }}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-text cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-surface p-0.5 shrink-0">
            {[
              { id: 'ALL', label: 'All' },
              { id: 'WINS', label: 'Wins' },
              { id: 'LOSSES', label: 'Losses' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => { setOutcomeFilter(opt.id); setPage(1); }}
                className={cn(
                  'h-7 px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  outcomeFilter === opt.id ? 'bg-accent text-on-accent' : 'text-dim hover:text-text'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Closed Trades List */}
      <section ref={listTopRef} aria-label="Closed trades">
        {loading && sortedTrades.length === 0 ? (
          <div className="divide-y divide-border/35 border-t border-b border-border/40">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="py-3.5 flex items-center justify-between">
                <SkeletonBlock className="h-4 w-32 rounded" />
                <SkeletonBlock className="h-4 w-20 rounded" />
              </div>
            ))}
          </div>
        ) : filteredTrades.length === 0 ? (
          <div className="py-8 border-t border-b border-border/40 text-xs text-dim flex items-center justify-between gap-3">
            <span>{sortedTrades.length === 0 ? (isMinimal ? 'None' : 'No trades') : 'No matches'}</span>
            {hasMore && typeof onLoadMore === 'function' && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={onLoadMore}
                data-testid="simplified-history-load-more"
                className="px-3 py-1.5 rounded-lg border border-border/60 bg-surface/50 hover:bg-surface text-text font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? 'Loading…' : 'Load older'}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="divide-y divide-border/35 border-t border-b border-border/40">
              {visibleTrades.map((trade, idx) => {
                const isLong = String(trade.direction || 'LONG').toUpperCase() === 'LONG';
                const pnl = safeNum(trade.pnl);
                const dateLabel = formatShortDate(trade.exit_ts || trade.entry_ts);
                const entry = Number(trade.entry_price || 0);
                const exit = Number(trade.exit_price || 0);
                return (
                  <button
                    key={trade.id || `${trade.symbol}-${idx}`}
                    type="button"
                    onClick={() => onSelectTrade?.(trade)}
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
                            <span className="text-xs text-dim truncate hidden sm:inline">
                              {trade.strategy_label}
                            </span>
                          </>
                        )}
                      </div>
                      {isFocused && entry > 0 && exit > 0 && (
                        <div className="text-xs font-mono tabular-nums text-dim">
                          {fmtPrice(entry)} → {fmtPrice(exit)}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {!isMinimal && dateLabel && (
                        <span className="text-xs text-dim font-mono tabular-nums hidden xs:inline">
                          {dateLabel}
                        </span>
                      )}
                      <span className={cn('text-sm font-semibold font-mono tabular-nums min-w-[72px] text-right', pnlClass(pnl))}>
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

            <PaginationBar
              page={pagination.page}
              pageSize={pagination.pageSize}
              totalItems={pagination.totalItems}
              onPageChange={handlePageChange}
              compact={isMinimal}
              testIdPrefix="simplified-history-pagination"
              className="pt-4"
            />
            {hasMore && typeof onLoadMore === 'function' && pagination.page >= pagination.totalPages && (
              <div className="pt-3 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={onLoadMore}
                  data-testid="simplified-history-load-more"
                  className="px-3.5 py-1.5 rounded-lg border border-border/60 bg-surface/40 hover:bg-surface text-xs font-medium text-dim hover:text-text transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                >
                  {loadingMore ? 'Loading…' : (isMinimal ? 'More' : 'Load older')}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
