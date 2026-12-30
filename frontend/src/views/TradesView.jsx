import { LiveStopVerification } from '../components/LiveStopVerification'
import { getSelectedEngine } from '../utils/engineMode.js'
import React, { useState, useEffect, useRef, lazy, Suspense, useMemo } from 'react'
import { shallow } from 'zustand/shallow'
import { useTradingStore } from '../store/trading'
import { ActiveTradeCard } from '../components/ActiveTradeCard'
import { StatCard, cn, ViewHeader, Btn, Tooltip } from '../components/ui/primitives'
import { SmoothCollapse, MotionSegmentedPill, MOTION_EASE } from '../components/ui/SmoothMotion'
import { ActiveTradesSkeleton, ModalDrawerSkeleton } from '../components/ui/Skeletons'
import { fmtUSD, pnlColor, pnlClass, safeNum } from '../lib/theme'
import { motion, AnimatePresence } from 'framer-motion'
import { Briefcase, Zap } from 'lucide-react'
import { useResourceFocus } from '../hooks/useResourceFocus'
import { sessionAPI } from '../api/client'
import { lazyWithRetry } from '../lib/lazy'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../utils/strategySummary.js'
import { InlineSearchBar, InlineSearchTrigger } from '../components/InlineExpandableSearch'
import { isSimplifiedMode, getViewReductionPct } from '../utils/viewMode.js'
import { goBack } from '../utils/navigation.js'
import { SimplifiedTradesView } from '../components/simplified/SimplifiedTradesView'

import { TradeDetailDrawerHost } from '../components/TradeDetailDrawerHost'

const TradeDetailModal = lazyWithRetry(() => import('../components/TradeDetailModal').then(m => ({ default: m.TradeDetailModal })))
const preloadTradeDetailModal = () => {
  import('../components/TradeDetailModal').catch(() => {});
};

import { Filter, SlidersHorizontal, ChevronDown, RotateCcw } from 'lucide-react'

const TradesView = () => {
  const verificationSession = useTradingStore(state => state.strategyId)
  const { activeTrades, totalPnl, realizedPnl, activePnl: storeActivePnl, lastKnownPnl, totalRiskPct, totalSlUsed, config, healthEnabled, isThrottled, wsStatus, isSyncingOnResume, isEngineSwitching, initialStatusLoaded, lastAuthoritativeUpdateTs, sessionActive, totalEstPnlToRealize, viewMode } = useTradingStore(state => ({
    activeTrades: state.activeTrades,
    totalPnl: state.totalPnl,
    realizedPnl: state.realizedPnl,
    activePnl: state.activePnl,
    lastKnownPnl: state.lastKnownPnl,
    totalRiskPct: state.totalRiskPct,
    totalSlUsed: state.totalSlUsed,
    config: state.config,
    healthEnabled: state.healthEnabled,
    isThrottled: state.isThrottled,
    wsStatus: state.wsStatus,
    isSyncingOnResume: state.isSyncingOnResume,
    isEngineSwitching: state.isEngineSwitching,
    initialStatusLoaded: state.initialStatusLoaded,
    lastAuthoritativeUpdateTs: state.lastAuthoritativeUpdateTs,
    sessionActive: state.sessionActive,
    totalEstPnlToRealize: state.totalEstPnlToRealize,
    viewMode: state.viewMode || 'full',
  }), shallow)
  const [selectedTradeId, setSelectedTradeId] = useState(null)

  useEffect(() => {
    if (activeTrades && activeTrades.length > 0) {
      preloadTradeDetailModal();
    }
  }, [activeTrades?.length]);

  // Persisted filter settings
  const [strategyFilter, setStrategyFilter] = useState(() => {
    return localStorage.getItem('trades_filter_strategy') || 'ALL';
  });
  const [directionFilter, setDirectionFilter] = useState(() => {
    return localStorage.getItem('trades_filter_direction') || 'ALL';
  });
  const [riskFilter, setRiskFilter] = useState(() => {
    return localStorage.getItem('trades_filter_risk') || 'ALL';
  });
  const [filtersExpanded, setFiltersExpanded] = useState(() => {
    return localStorage.getItem('trades_filters_expanded') === 'true';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);

  const handleStrategyFilterChange = (val) => {
    setStrategyFilter(val);
    localStorage.setItem('trades_filter_strategy', val);
  };

  const handleDirectionFilterChange = (val) => {
    setDirectionFilter(val);
    localStorage.setItem('trades_filter_direction', val);
  };

  const handleRiskFilterChange = (val) => {
    setRiskFilter(val);
    localStorage.setItem('trades_filter_risk', val);
  };

  const handleToggleFilters = () => {
    setFiltersExpanded(prev => {
      const next = !prev;
      localStorage.setItem('trades_filters_expanded', String(next));
      return next;
    });
  };

  const resetAllFilters = () => {
    handleStrategyFilterChange('ALL');
    handleDirectionFilterChange('ALL');
    handleRiskFilterChange('ALL');
    setSearchQuery('');
    setSearchOpen(false);
  };

  const isResuming = isThrottled || wsStatus !== 'live' || isSyncingOnResume
  const showResumingFeedback = sessionActive && isResuming
  const coldUnhydrated = !initialStatusLoaded && !lastAuthoritativeUpdateTs || isEngineSwitching

  // BOLT OPTIMIZATION: Combine active trade calculations into a single-pass loop-fused useMemo
  const effectiveTotalPnl = (safeNum(totalPnl) === 0 && sessionActive && (isResuming || (activeTrades || []).length > 0) && safeNum(lastKnownPnl?.totalPnl) !== 0)
    ? safeNum(lastKnownPnl?.totalPnl)
    : safeNum(totalPnl);

  const effectiveTotalRiskPct = (safeNum(totalRiskPct) === 0 && sessionActive && (isResuming || (activeTrades || []).length > 0) && safeNum(lastKnownPnl?.totalRiskPct) > 0)
    ? safeNum(lastKnownPnl?.totalRiskPct)
    : safeNum(totalRiskPct);

  const { activePnl, activeEstPnl, trueProjectedPnl, peakRr } = useMemo(() => {
    const trades = activeTrades || [];
    let pnl = 0;
    let estPnl = 0;
    let maxRr = 0;
    const len = trades.length;
    for (let i = 0; i < len; i++) {
      const t = trades[i];
      pnl += safeNum(t.pnl);
      estPnl += safeNum(t.est_pnl_to_realize);
      maxRr = Math.max(maxRr, Number(t.max_rr ?? t.max_rr_achieved ?? 0));
    }
    const cachedActive = safeNum(storeActivePnl) || safeNum(lastKnownPnl?.activePnl);
    if (pnl === 0 && sessionActive && (isResuming || len > 0) && cachedActive !== 0) {
      pnl = cachedActive;
    }
    if (estPnl === 0 && sessionActive && (isResuming || len > 0)) {
      const cachedTrades = lastKnownPnl?.trades || {};
      let cachedTradeEst = 0;
      for (let i = 0; i < len; i++) {
        const tr = trades[i];
        const cTr = (tr?.id && cachedTrades[tr.id]) || (tr?.symbol && cachedTrades[tr.symbol]);
        cachedTradeEst += safeNum(cTr?.est_pnl_to_realize);
      }
      if (cachedTradeEst !== 0) {
        estPnl = cachedTradeEst;
      } else {
        const totalEst = safeNum(totalEstPnlToRealize || lastKnownPnl?.totalEstPnlToRealize);
        const effRealized = safeNum(realizedPnl || lastKnownPnl?.realizedPnl);
        const derivedActiveEst = totalEst - effRealized;
        if (totalEst !== 0 && derivedActiveEst !== 0) {
          estPnl = derivedActiveEst;
        }
      }
    }
    if (maxRr === 0 && sessionActive && (isResuming || len > 0) && safeNum(lastKnownPnl?.maxRr) > 0) {
      maxRr = safeNum(lastKnownPnl?.maxRr);
    }
    const projected = (effectiveTotalPnl - pnl) + estPnl;
    return {
      activePnl: pnl,
      activeEstPnl: estPnl,
      trueProjectedPnl: projected,
      peakRr: maxRr
    };
  }, [activeTrades, effectiveTotalPnl, realizedPnl, sessionActive, isResuming, storeActivePnl, lastKnownPnl, totalEstPnlToRealize]);

  const selectedTrade = (activeTrades || []).find(t => t.id === selectedTradeId || t.symbol === selectedTradeId)

  // Lifecycle-scoped subscription contract
  useResourceFocus('global_trades');

  const addAlert = useTradingStore(state => state.addAlert);
  const [closingMap, setClosingMap] = useState({})

  const handleCloseTrade = async (symbol) => {
    if (closingMap[symbol]) {
      console.log(`[Trades Engine] Close trade request already in flight for ${symbol}, ignoring.`);
      return;
    }

    setClosingMap(prev => ({ ...prev, [symbol]: true }));
    console.log(`[Trades Engine] Dispatching manual position closure for ${symbol}`);

    try {
      await sessionAPI.closeTrade(symbol)
      setSelectedTradeId(null)
      addAlert({ level: 'success', title: 'Liquidation Started', message: `Manual closure request for ${symbol} sent to exchange.` });
      console.log(`[Trades Engine] Close request successful for ${symbol}`);
    } catch (e) {
      console.error(`[Trades Engine] Close trade failed for ${symbol}:`, e);
      addAlert({ level: 'error', title: 'Closure Failed', message: e?.response?.data?.message || e.message || 'Could not close position.' });
    } finally {
      setClosingMap(prev => {
        const next = { ...prev };
        delete next[symbol];
        return next;
      });
    }
  }

  if (isSimplifiedMode(viewMode)) {
    return (
      <>
        <SimplifiedTradesView
          mode={viewMode}
          activeTrades={activeTrades}
          activePnl={activePnl}
          sessionPnl={effectiveTotalPnl}
          peakRr={peakRr}
          totalRiskPct={effectiveTotalRiskPct}
          maxOpenTrades={config?.max_open_trades || 5}
          maxTotalRiskPct={config?.max_total_risk_pct || 5}
          coldUnhydrated={coldUnhydrated}
          closingMap={closingMap}
          onCloseTrade={handleCloseTrade}
          onSelectTrade={(t) => setSelectedTradeId(t.id || t.symbol)}
        />
        <TradeDetailDrawerHost
          isOpen={!!selectedTrade}
          trade={selectedTrade}
          onClose={() => setSelectedTradeId(null)}
          fallback={<ModalDrawerSkeleton inline />}
        >
          {selectedTrade && (
            <TradeDetailModal
              embedded
              isOpen={!!selectedTrade}
              onClose={() => setSelectedTradeId(null)}
              trade={selectedTrade}
              onTradeClose={handleCloseTrade}
            />
          )}
        </TradeDetailDrawerHost>
      </>
    )
  }

  const reductionPct = getViewReductionPct(viewMode)
  const isBalancedOrCleaner = reductionPct >= 50
  const isStreamlinedOrCleaner = reductionPct >= 25

  return (
    <div className={cn(
      "max-w-[1160px] w-full min-w-0 overflow-x-clip mx-auto px-2.5 pt-2.5 sm:px-4 sm:pt-4 md:px-6 md:pt-6 transition-[padding] duration-300 ease-[var(--ease-glide)]",
      healthEnabled ? "pb-48 sm:pb-48 md:pb-48 lg:pb-16" : "pb-36 sm:pb-36 md:pb-36 lg:pb-16"
    )}>
        <ViewHeader
          icon={Briefcase}
          title={isStreamlinedOrCleaner ? "Positions" : "Active Positions"}
          backAction={() => goBack('#/')}
          hideMetricsNumbers
          mobileOneRow
        />

      <div className={cn(
        "grid auto-rows-fr items-stretch gap-2.5 mb-3",
        isBalancedOrCleaner ? "grid-cols-2" : "grid-cols-2 md:grid-cols-4"
      )}>
        <StatCard
          compact
          label={isStreamlinedOrCleaner ? "Open P&L" : "Active P&L"}
          value={fmtUSD(activePnl)}
          valueLoading={coldUnhydrated}
          color={pnlClass(activePnl)}
          subValue={`Sess ${fmtUSD(effectiveTotalPnl)} · Est ${fmtUSD(activeEstPnl)}`}
          subValueLoading={coldUnhydrated}
          tooltipText={`Session Return: ${fmtUSD(effectiveTotalPnl)} | Est. Target: ${fmtUSD(activeEstPnl)} | Projected: ${fmtUSD(trueProjectedPnl)}`}
        />
        <StatCard
          compact
          label={isStreamlinedOrCleaner ? "Risk" : "Active Risk"}
          value={`${Number(effectiveTotalRiskPct || 0).toFixed(2)}%`}
          valueLoading={coldUnhydrated}
          color={effectiveTotalRiskPct > config.max_total_risk_pct * 0.8 ? "text-amber" : "text-text"}
          subValue={`Cap ${config.max_total_risk_pct || 5}% · ${formatStopLossDescriptor(config).compactText}`}
          subValueLoading={coldUnhydrated}
          tooltipText="Combined stop-loss risk across all active trades relative to account balance."
        />
        {!isBalancedOrCleaner && (
          <>
            <StatCard
              compact
              label="Peak RR"
              value={`+${Number(peakRr || 0).toFixed(2)}`}
              valueLoading={coldUnhydrated}
              color="text-accent"
              subValue={formatTakeProfitDescriptor(config).compactText}
              subValueLoading={coldUnhydrated}
              tooltipText="Maximum Reward-to-Risk ratio achieved across currently open positions."
            />
            <StatCard
              compact
              label="Positions"
              value={`${activeTrades.length}/${config.max_open_trades || 5}`}
              valueLoading={coldUnhydrated}
              color="text-accent"
              subValue={activeTrades.length > 0
                ? `${activeTrades.filter(t => String(t.direction || 'LONG').toUpperCase() === 'LONG').length}L · ${activeTrades.filter(t => String(t.direction || 'LONG').toUpperCase() === 'SHORT').length}S`
                : 'All slots free'}
              subValueLoading={coldUnhydrated}
              tooltipText={`Currently open trade slots: ${activeTrades.length} / ${config.max_open_trades || 5}`}
            />
          </>
        )}
      </div>

      {!isStreamlinedOrCleaner && sessionActive && getSelectedEngine() === 'live' && (
        <LiveStopVerification key={verificationSession} />
      )}

      {/* Extract unique strategy labels from active positions */}
      {(() => {
        const availableStrategies = Array.from(new Set((activeTrades || []).map(t => t.strategy_label || 'Momentum Strategy')));

        const hasActiveFilters = strategyFilter !== 'ALL' || directionFilter !== 'ALL' || riskFilter !== 'ALL';

        const searchNeedle = searchQuery.trim().toLowerCase();
        const filteredTrades = (activeTrades || []).filter(t => {
          if (searchNeedle) {
            const sym = String(t.symbol || '').toLowerCase();
            const strat = String(t.strategy_label || 'Momentum Strategy').toLowerCase();
            const dir = String(t.direction || '').toLowerCase();
            if (!sym.includes(searchNeedle) && !strat.includes(searchNeedle) && !dir.includes(searchNeedle)) {
              return false;
            }
          }
          if (strategyFilter !== 'ALL' && (t.strategy_label || 'Momentum Strategy') !== strategyFilter) {
            return false;
          }
          if (directionFilter !== 'ALL' && (t.direction || 'LONG').toUpperCase() !== directionFilter) {
            return false;
          }
          if (riskFilter !== 'ALL') {
            const entry = Number(t.entry_price || 0);
            const sl = Number(t.sl_price || 0);
            const isLong = (t.direction || 'LONG').toUpperCase() === 'LONG';
            const isSlAtBreakeven = sl > 0 && (isLong ? sl >= entry - 1e-6 : sl <= entry + 1e-6);
            const isEstPnlLocked = t.risk_lock_reason === 'EST_PNL_BELOW_THRESHOLD' || (Number(t.risk_usdt) > 0 && Boolean(t.strategy_config?.release_risk_on_est_pnl_be));
            const isRiskReleased = !isEstPnlLocked && (isSlAtBreakeven || (t.risk_usdt === 0 && Number(t.initial_risk_usdt) > 0));
            if (riskFilter === 'PROTECTED' && !isRiskReleased) return false;
            if (riskFilter === 'ACTIVE' && isRiskReleased) return false;
          }
          return true;
        });
        const activeFilterCount = (strategyFilter !== 'ALL' ? 1 : 0) + (directionFilter !== 'ALL' ? 1 : 0) + (riskFilter !== 'ALL' ? 1 : 0);
        const hasAnyFilterOrSearch = hasActiveFilters || searchNeedle !== '';

        return (
          <div className="flex flex-col gap-3">
            {/* Mobile-First Tactical Filter Bar */}
            <div id="active-trades-filter-toolbar" className="bg-surface border border-border rounded-2xl p-2.5 sm:p-3 shadow-xs flex flex-col gap-2 w-full">
              {searchOpen ? (
                <InlineSearchBar
                  size="sm"
                  value={searchQuery}
                  onChange={setSearchQuery}
                  onClose={() => setSearchOpen(false)}
                  placeholder="Search symbol, strategy, or side..."
                  ariaLabel="Search active trades"
                  testId="trades-search-expanded-bar"
                  doneTestId="trades-search-done-btn"
                />
              ) : (
                <div className="flex items-center justify-between gap-2 w-full min-h-[36px] sm:min-h-[32px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <div data-micro="25" className="w-7 h-7 sm:w-6 sm:h-6 rounded-lg bg-accent/10 border border-accent/20 flex items-center justify-center shrink-0">
                      <Filter size={13} className="text-accent" />
                    </div>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-semibold text-text truncate">Positions</span>
                      <span className="text-[11px] font-mono text-dim tabular-nums shrink-0">
                        {filteredTrades.length}/{(activeTrades || []).length}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <InlineSearchTrigger
                      size="sm"
                      shortcutHint
                      value={searchQuery}
                      onOpen={() => setSearchOpen(true)}
                      onClear={() => setSearchQuery('')}
                      ariaLabel="Search active trades"
                      clearAriaLabel="Clear active trades search"
                      title="Search open positions"
                      testId="trades-search-open-btn"
                    />
                    {hasAnyFilterOrSearch && (
                      <Tooltip content="Reset position filters">
                        <button
                          type="button"
                          onClick={resetAllFilters}
                          className="w-[36px] h-[36px] sm:w-8 sm:h-8 rounded-xl text-red hover:bg-red/10 border border-red/25 transition-colors duration-200 flex items-center justify-center cursor-pointer focus-visible:ring-2 focus-visible:ring-red outline-none shrink-0"
                          aria-label="Reset position filters"
                        >
                          <RotateCcw size={13} />
                        </button>
                      </Tooltip>
                    )}
                    <button
                      type="button"
                      onClick={handleToggleFilters}
                      aria-expanded={filtersExpanded}
                      aria-label={filtersExpanded ? "Collapse active trade filters" : "Expand active trade filters"}
                      title="Filter by strategy, side, and risk"
                      className={cn(
                        "min-h-[36px] sm:min-h-[32px] px-2.5 sm:px-3 py-1 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 border transition-[background-color,border-color,color] duration-200 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none shrink-0 whitespace-nowrap",
                        filtersExpanded || hasActiveFilters
                          ? "bg-accent/15 border-accent/40 text-accent"
                          : "bg-surface-elevated border-border text-dim hover:text-text hover:border-accent/30"
                      )}
                    >
                      <SlidersHorizontal size={13} className={cn(filtersExpanded || hasActiveFilters ? "text-accent" : "text-dim")} />
                      <span className="hidden sm:inline">Filters</span>
                      {activeFilterCount > 0 && (
                        <span className="font-mono text-[10px] tabular-nums">({activeFilterCount})</span>
                      )}
                      <ChevronDown size={12} className={cn("transition-transform duration-200", filtersExpanded && "rotate-180")} />
                    </button>
                  </div>
                </div>
              )}

              {!filtersExpanded && hasActiveFilters && (
                <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px] font-mono text-dim pt-1.5 border-t border-border/20">
                  {strategyFilter !== 'ALL' && (
                    <span className="whitespace-nowrap">Strategy: <strong className="text-text">{strategyFilter}</strong></span>
                  )}
                  {directionFilter !== 'ALL' && (
                    <span className="whitespace-nowrap">Side: <strong className="text-text">{directionFilter}</strong></span>
                  )}
                  {riskFilter !== 'ALL' && (
                    <span className="whitespace-nowrap">Risk: <strong className="text-text">{riskFilter === 'ACTIVE' ? 'Active Risk' : 'Protected'}</strong></span>
                  )}
                </div>
              )}

              {/* Collapsible Mobile-First Filter Chip Groups */}
              <SmoothCollapse isOpen={filtersExpanded}>
                <div className="pt-2.5 border-t border-border/35 grid grid-cols-1 md:grid-cols-2 lg:flex lg:flex-wrap items-stretch gap-3">
                  {/* Strategy Filter */}
                  {availableStrategies.length > 1 && (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 px-2 py-1.5 bg-background/45 rounded-xl w-full lg:w-auto">
                      <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Strategy</span>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleStrategyFilterChange('ALL')}
                          aria-pressed={strategyFilter === 'ALL'}
                          className={cn(
                            "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none whitespace-nowrap",
                            strategyFilter === 'ALL' ? "text-on-accent" : "text-dim hover:text-text hover:bg-surface-elevated/60"
                          )}
                        >
                          {strategyFilter === 'ALL' && (
                            <MotionSegmentedPill layoutId="trades-strategy-filter" className="rounded-lg bg-accent shadow-xs z-0" />
                          )}
                          <span className="relative z-10">All</span>
                        </button>
                        {availableStrategies.map(st => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => handleStrategyFilterChange(st)}
                            aria-pressed={strategyFilter === st}
                            className={cn(
                              "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none whitespace-nowrap",
                              strategyFilter === st ? "text-on-accent" : "text-dim hover:text-text hover:bg-surface-elevated/60"
                            )}
                          >
                            {strategyFilter === st && (
                              <MotionSegmentedPill layoutId="trades-strategy-filter" className="rounded-lg bg-accent shadow-xs z-0" />
                            )}
                            <span className="relative z-10">{st}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Direction Filter */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 px-2 py-1.5 bg-background/45 rounded-xl w-full md:w-auto">
                    <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Direction</span>
                    <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                      {['ALL', 'LONG', 'SHORT'].map(d => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => handleDirectionFilterChange(d)}
                          aria-pressed={directionFilter === d}
                          className={cn(
                            "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-3 py-1 rounded-lg text-[11px] font-semibold uppercase tracking-wide transition-colors duration-200 ease-[var(--ease-out-expo)] shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none whitespace-nowrap",
                            directionFilter === d ? "text-on-accent" : "text-dim hover:text-text hover:bg-surface-elevated/60"
                          )}
                        >
                          {directionFilter === d && (
                            <MotionSegmentedPill layoutId="trades-dir-filter" className="rounded-lg bg-accent shadow-xs z-0" />
                          )}
                          <span className="relative z-10">{d}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Risk Status Filter */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 px-2 py-1.5 bg-background/45 rounded-xl w-full md:w-auto">
                    <span className="text-[11px] text-dim font-semibold px-1 shrink-0">Risk</span>
                    <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 w-full sm:w-auto">
                      {[
                        { id: 'ALL', label: 'All' },
                        { id: 'PROTECTED', label: 'Protected' },
                        { id: 'ACTIVE', label: 'Active Risk' }
                      ].map(r => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => handleRiskFilterChange(r.id)}
                          aria-pressed={riskFilter === r.id}
                          className={cn(
                            "relative overflow-hidden min-h-[38px] sm:min-h-[30px] px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors duration-200 ease-[var(--ease-out-expo)] shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none whitespace-nowrap",
                            riskFilter === r.id ? "text-on-accent" : "text-dim hover:text-text hover:bg-surface-elevated/60"
                          )}
                        >
                          {riskFilter === r.id && (
                            <MotionSegmentedPill layoutId="trades-risk-filter" className="rounded-lg bg-accent shadow-xs z-0" />
                          )}
                          <span className="relative z-10">{r.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </SmoothCollapse>
            </div>

        {isEngineSwitching ? (
          <ActiveTradesSkeleton count={2} />
        ) : (!activeTrades || activeTrades.length === 0) ? (
          !initialStatusLoaded ? (
            <ActiveTradesSkeleton count={2} />
          ) : (
          <div className="bg-surface/20 border border-border border-dashed rounded-3xl p-14 flex flex-col items-center justify-center text-center">
            <div data-micro="25" className="w-12 h-12 rounded-full bg-surface border border-border flex items-center justify-center mb-4 text-dim/30">
              <Zap size={24} />
            </div>
            <h3 className="text-base font-bold mb-1">{isStreamlinedOrCleaner ? "No Positions" : "No Active Trades"}</h3>
            <p data-micro="25" className="text-dim text-xs max-w-xs mx-auto mb-6">
              Scanning for entries.
            </p>
            <Btn
              variant="primary"
              onClick={() => window.dispatchEvent(new Event('toggle-scanner'))}
              icon={isBalancedOrCleaner ? undefined : Zap}
              className="px-6 mt-2"
            >
              {isStreamlinedOrCleaner ? "Scanner" : "Open Scanner"}
            </Btn>
          </div>
          )
        ) : filteredTrades.length === 0 ? (
          <div className="bg-surface/20 border border-border border-dashed rounded-3xl p-12 flex flex-col items-center justify-center text-center">
            <h3 className="text-base font-bold mb-1">No Matching Positions</h3>
            <p className="text-dim text-xs max-w-xs mx-auto mb-4">
              Adjust filters to view open trades.
            </p>
            <Btn
              variant="secondary"
              onClick={resetAllFilters}
              className="px-6 text-xs"
            >
              Reset Filters
            </Btn>
          </div>
        ) : (
          <div className="grid gap-4 grid-cols-1">
            <AnimatePresence initial={false}>
              {filteredTrades.map((trade, idx) => (
                <motion.div
                  key={trade.id || trade.symbol}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4, scale: 0.99 }}
                  transition={{ duration: 0.22, delay: Math.min(idx * 0.02, 0.12), ease: MOTION_EASE.outExpo }}
                  className="[contain:layout_style]"
                >
                  <ActiveTradeCard
                    trade={trade}
                    config={config}
                    compact={false}
                    onClick={() => setSelectedTradeId(trade.id || trade.symbol)}
                    onMouseEnter={preloadTradeDetailModal}
                    isResuming={isResuming}
                    showResumingFeedback={showResumingFeedback}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
          </div>
        );
      })()}

      <TradeDetailDrawerHost
        isOpen={!!selectedTrade}
        trade={selectedTrade}
        onClose={() => setSelectedTradeId(null)}
        fallback={<ModalDrawerSkeleton inline />}
      >
        {selectedTrade && (
          <TradeDetailModal
            embedded
            isOpen={!!selectedTrade}
            onClose={() => setSelectedTradeId(null)}
            trade={selectedTrade}
            onTradeClose={handleCloseTrade}
          />
        )}
      </TradeDetailDrawerHost>
    </div>
  )
}

export default TradesView
