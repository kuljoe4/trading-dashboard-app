import { engineStorageKey } from '../utils/engineMode.js'
import { useSelectedEngine } from '../hooks/useSelectedEngine'
import React, { useEffect, useMemo, useState, lazy, Suspense, useRef } from 'react'
import { resolveStrategyConfig } from '../utils/strategyConfig.js'
import { shallow } from 'zustand/shallow'
import { pnlColor, pnlClass, fmtUSD, C, safeNum } from '../lib/theme'
import { calculateProximity, calculateOpportunityProximity } from '../lib/formatters'
import { calculatePerformanceMetrics } from '../lib/analytics'
import { resolveAdaptivePeriodicLimit, isClosedValidTrade, computePeriodicBuckets, computePeriodBadges } from '../utils/periodicPerformance'
import { formatTakeProfitDescriptor } from '../utils/strategySummary.js'
import { isGatingState, formatGateBadgeLabel } from '../utils/gating.js'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'

const formatTimeAgo = (ts) => {
  if (!ts) return 'ago';
  const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
  if (isNaN(ms) || ms <= 0) return 'ago';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
};
import { useTradingStore } from '../store/trading'
import { sessionAPI, formatApiErrorMessage } from '../api/client'
import { getMarketRegimeInfo } from '../utils/marketRegime'
import { 
  StatCard, InteractiveLimitCard, SectionLabel, Btn, StatusBadge, PaperBadge, EcoBadge, DemoBadge, LiveBadge,
    ConditionWidget, PulseDot, Sparkline, PnLBars, CopyButton, cn, Tooltip, VisuallyHidden, ViewHeader, AlertLogBar, MonitoredBadge, InPosBadge, BrandedSelect
  } from '../components/ui/primitives'
import {
  ChevronLeft, ChevronRight, ChevronDown, Plus, Trash2, LayoutDashboard, History,
  Settings as SettingsIcon, Activity, Zap, ShieldCheck, Search, Filter,
  BarChart3, XCircle, Pause, Play, Edit3, RefreshCw, Leaf, DollarSign, Users, Clock, ArrowUpRight, ArrowDownRight,
  Briefcase, TrendingUp, TrendingDown, ArrowRight, AlertCircle, CheckCircle2, Info, Loader2,
  Turtle, Flame, Gauge, Wind, PauseCircle, Moon, Grid3X3, BookOpen
} from 'lucide-react'
import { Drawer } from 'vaul'
import { motion, AnimatePresence } from 'framer-motion'
import { lazyWithRetry } from '../lib/lazy'
import { ConfirmationModal } from '../components/ConfirmationModal'
import { SmoothCollapse, SmoothSwap, MotionSegmentedPill, MOTION_EASE } from '../components/ui/SmoothMotion'
import { StrategyDetailSkeleton, DecisionLogSkeleton, ScannerRowsSkeleton, SkeletonBlock } from '../components/ui/Skeletons'
import { EngineSwitch } from '../components/EngineSwitch'
import { useNow } from '../hooks/useNow'
import { computeStrategyConfigDiffs } from '../utils/configDiff'
import { recordTimelineEvent } from '../hooks/usePromotionEvents'
import { isSimplifiedMode, getViewReductionPct } from '../utils/viewMode.js'
import { goBack, navigateTo } from '../utils/navigation.js'
import { SimplifiedDashboard } from '../components/simplified/SimplifiedDashboard'
import { SimplifiedStrategyDetail } from '../components/simplified/SimplifiedStrategyDetail'

const EMPTY_DASHBOARD_ARR = Object.freeze([]);
const EMPTY_DASHBOARD_OBJ = Object.freeze({});
const EMPTY_DASHBOARD_MAP = new Map();
const EMPTY_DASHBOARD_SET = new Set();

const firstNonZero = (...vals) => {
  for (let i = 0; i < vals.length; i++) {
    const n = safeNum(vals[i]);
    if (n !== 0) return n;
  }
  return 0;
};

const normalizeStrategyLabel = (rawLabel, baseLabel, enabledVariantLabels) => {
  const trimmed = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (!trimmed) return baseLabel;
  if (
    trimmed === 'Momentum Strategy' &&
    baseLabel &&
    baseLabel !== 'Momentum Strategy' &&
    !(enabledVariantLabels && enabledVariantLabels.has('Momentum Strategy'))
  ) {
    return baseLabel;
  }
  return trimmed;
};

const TemporalRiskGrid = React.memo(() => {
  const { config, gateState, gateReason, isAdaptiveTightened, configSyncing, patchConfig, tradesInPeriod, maxTradesPeriod, tradesIn24h, maxTrades24h, effectivePeriodMs, nextSlotTs } = useTradingStore(state => ({
    config: state.config,
    gateState: state.gateState,
    gateReason: state.gateReason,
    isAdaptiveTightened: state.isAdaptiveTightened,
    configSyncing: state.configSyncing,
    patchConfig: state.patchConfig,
    tradesInPeriod: state.tradesInPeriod,
    maxTradesPeriod: state.maxTradesPeriod,
    tradesIn24h: state.tradesIn24h,
    maxTrades24h: state.maxTrades24h,
    effectivePeriodMs: state.effectivePeriodMs,
    nextSlotTs: state.nextSlotTs
  }), shallow);

  const now = useNow();

  const nextSlotSec = nextSlotTs ? Math.max(0, Math.ceil((nextSlotTs - now) / 1000)) : null;
  const waitTime = nextSlotSec !== null
    ? (nextSlotSec > 60 ? `${Math.ceil(nextSlotSec / 60)}m` : `${nextSlotSec}s`)
    : null;

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 auto-rows-fr items-stretch gap-2.5 md:gap-3 mb-3">
      <InteractiveLimitCard
        label="Period Limit"
        subValue={tradesInPeriod !== undefined ? `${Math.max(0, (maxTradesPeriod || config.max_trades_per_period) - tradesInPeriod)} Remaining${isAdaptiveTightened ? ' (x0.5)' : ''}` : (isAdaptiveTightened ? 'x0.5 Applied' : null)}
        tooltip="Maximum trades allowed within the sliding period window."
        value={config.max_trades_per_period || 0}
        min={0}
        max={100}
        onIncrement={() => patchConfig({ max_trades_per_period: (config.max_trades_per_period || 0) + 1 })}
        onDecrement={() => patchConfig({ max_trades_per_period: Math.max(0, (config.max_trades_per_period || 0) - 1) })}
        syncing={configSyncing}
        usagePct={tradesInPeriod !== undefined ? (tradesInPeriod / (maxTradesPeriod || config.max_trades_per_period || 1)) * 100 : undefined}
      />

      <InteractiveLimitCard
        label="Window"
        subValue={effectivePeriodMs ? `Effective: ${Math.round(effectivePeriodMs / 60000)}m` : "Sliding"}
        tooltip="Duration of the sliding window for frequency limits."
        value={config.trades_period_min || 60}
        unit="m"
        min={1}
        max={1440}
        onIncrement={() => patchConfig({ trades_period_min: (config.trades_period_min || 60) + 5 })}
        onDecrement={() => patchConfig({ trades_period_min: Math.max(1, (config.trades_period_min || 60) - 5) })}
        syncing={configSyncing}
      />

      <InteractiveLimitCard
        label="24h Limit"
        subValue={tradesIn24h !== undefined ? `${Math.max(0, (maxTrades24h || config.max_trades_24h) - tradesIn24h)} Remaining` : (config.max_trades_24h > 0 ? 'Rolling' : 'Inactive')}
        tooltip="Total trade entry quota for a rolling 24-hour period."
        value={config.max_trades_24h || 0}
        min={0}
        max={500}
        onIncrement={() => patchConfig({ max_trades_24h: (config.max_trades_24h || 0) + 5 })}
        onDecrement={() => patchConfig({ max_trades_24h: Math.max(0, (config.max_trades_24h || 0) - 5) })}
        syncing={configSyncing}
        disabled={config.frequency_shaping_enabled === false}
        usagePct={tradesIn24h !== undefined ? (tradesIn24h / (maxTrades24h || config.max_trades_24h || 1)) * 100 : undefined}
      />

      <InteractiveLimitCard
        label="Spacing"
        tooltip="Minimum interval required between any two trade entries. Tightens adaptively when TOD integration is active."
        value={config.min_trade_interval_min || 0}
        unit="m"
        min={0}
        max={1440}
        onIncrement={() => patchConfig({ min_trade_interval_min: (config.min_trade_interval_min || 0) + 1 })}
        onDecrement={() => patchConfig({ min_trade_interval_min: Math.max(0, (config.min_trade_interval_min || 0) - 1) })}
        syncing={configSyncing}
        disabled={config.frequency_shaping_enabled === false}
        indicator={config.frequency_tod_integration && isAdaptiveTightened ? 'amber' : null}
        subValue={gateReason?.includes('Trade spacing') ? `Wait ~${waitTime}` : (isAdaptiveTightened ? `x2 Applied` : null)}
      />

      <InteractiveLimitCard
        label="Jitter"
        subValue={config.trades_jitter_pct > 0 ? (config.trades_jitter_market_aware ? 'Market-Aware' : 'Randomized') : 'Fixed'}
        tooltip="Randomized variation added to the period window to prevent execution stampedes."
        value={config.trades_jitter_pct || 0}
        unit="%"
        min={0}
        max={100}
        onIncrement={() => patchConfig({ trades_jitter_pct: (config.trades_jitter_pct || 0) + 5 })}
        onDecrement={() => patchConfig({ trades_jitter_pct: Math.max(0, (config.trades_jitter_pct || 0) - 5) })}
        syncing={configSyncing}
        disabled={config.frequency_shaping_enabled === false}
        className="col-span-2 md:col-span-1 lg:col-span-1"
      />
    </div>
  );
});

// Lazy Load heavy components
const DecisionLog = lazyWithRetry(() => import('../components/DecisionLog').then(module => ({ default: module.DecisionLog })))

const ConfigModal = lazyWithRetry(() => import('../components/ConfigModal').then(module => ({ default: module.ConfigModal })))
const ScannerOverlay = lazyWithRetry(() => import('../components/ScannerOverlay').then(module => ({ default: module.ScannerOverlay })))
const StrategyDetailView = lazyWithRetry(() => import('./StrategyDetailView'))
const LazyMtfCorrelationMatrixWidget = lazyWithRetry(() => import('../components/MtfCorrelationMatrixWidget'))

// --- Observable Periodic Revenue Bar Chart (Daily, Weekly, Monthly) ---
const MonthlyRevenueChart = React.memo(({
  tradeHistory = [],
  balance = 10000,
  config = {},
  scope = 'all',
  onScopeChange,
  timeframe: controlledTimeframe,
  onTimeframeChange,
  hasSession = false,
  sessionLabel = 'This Session',
  nowTick = Date.now(),
  isLoadingHistory = false,
  isEngineSwitching = false
}) => {
  const [internalTimeframe, setInternalTimeframe] = useState('7D');
  const timeframe = controlledTimeframe || internalTimeframe;
  const [selectedStrategy, setSelectedStrategy] = useState('ALL');
  const [hoveredIndex, setHoveredIndex] = useState(null);
  const [selectedIndex, setSelectedIndex] = useState(null);
  const [isChartExpanded, setIsChartExpanded] = useState(false);

  const activeTradingMode = config?.trading_mode || (config?.paper_mode === false ? 'live' : 'paper');

  const validTrades = useMemo(() => {
    const raw = tradeHistory || [];
    return raw.filter(t => isClosedValidTrade(t, activeTradingMode));
  }, [tradeHistory, activeTradingMode]);

  const strategyOptions = useMemo(() => {
    const labels = new Set();
    if (config?.strategy_label) labels.add(config.strategy_label);
    if (Array.isArray(config?.strategy_variants)) {
      for (const v of config.strategy_variants) {
        if (v?.strategy_label && v.enabled !== false) labels.add(v.strategy_label);
      }
    }
    for (let i = 0; i < validTrades.length; i++) {
      const label = validTrades[i]?.strategy_label || validTrades[i]?.strategyLabel;
      if (label) labels.add(label);
    }
    return Array.from(labels);
  }, [config?.strategy_label, config?.strategy_variants, validTrades]);

  const filteredHistory = useMemo(() => {
    if (selectedStrategy === 'ALL') return validTrades;
    return validTrades.filter(t => (t?.strategy_label || t?.strategyLabel || 'Momentum Strategy') === selectedStrategy);
  }, [validTrades, selectedStrategy]);

  const periodicData = useMemo(() => {
    return computePeriodicBuckets({ trades: filteredHistory, timeframe, nowTs: nowTick });
  }, [filteredHistory, timeframe, nowTick]);

  const { buckets, maxVal } = periodicData;
  // BOLT OPTIMIZATION: Fused totalRevenue & periodTradesCount calculation
  let totalRevenue = 0;
  let periodTradesCount = 0;
  for (let i = 0; i < buckets.length; i++) {
    totalRevenue += buckets[i].pnl;
    periodTradesCount += buckets[i].tradesCount;
  }

  // Period Quick Badges (Today, 7D, 30D — midnight-aligned to match bar buckets)
  const periodBadges = useMemo(() => {
    return computePeriodBadges({ trades: filteredHistory, nowTs: nowTick });
  }, [filteredHistory, nowTick]);

  const handleSelectTimeframe = (nextTf) => {
    if (typeof onTimeframeChange === 'function') {
      onTimeframeChange(nextTf);
    } else {
      setInternalTimeframe(nextTf);
    }
    setSelectedIndex(null);
  };

  const handleSelectScope = (nextScope) => {
    if (nextScope === 'session' && !hasSession) return;
    if (typeof onScopeChange === 'function') {
      onScopeChange(nextScope);
    }
    setSelectedIndex(null);
  };

  const activeScope = scope === 'session' && hasSession ? 'session' : 'all';
  const scopeText = activeScope === 'session' ? sessionLabel : 'All Sessions';
  const showLoadingMetrics = Boolean(isEngineSwitching || (isLoadingHistory && validTrades.length === 0));

  return (
    <div className="bg-surface border border-border rounded-2xl p-3.5 sm:p-5 shadow-md shadow-black/20 flex flex-col gap-3.5 overflow-hidden w-full">
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          if (shouldIgnoreTapClick(e)) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          setIsChartExpanded(!isChartExpanded);
        }}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setIsChartExpanded(!isChartExpanded))}
        aria-expanded={isChartExpanded}
        aria-controls="periodic-chart-content"
        className="flex items-center justify-between gap-2.5 sm:gap-4 cursor-pointer select-none touch-manipulation group min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-xl"
      >
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          <div className="w-8 h-8 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent shrink-0">
            <BarChart3 size={16} />
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 min-w-0 flex-1 pr-1 sm:pr-2">
            <div className="flex items-center gap-x-2.5 gap-y-0.5 flex-wrap min-w-0">
              <h3 className="text-xs sm:text-sm font-bold tracking-tight text-text truncate group-hover:text-accent transition-colors">
                Periodic Performance
              </h3>
              <span className={cn(
                "text-[11px] font-medium shrink-0 whitespace-nowrap",
                activeScope === 'session' ? "text-accent" : "text-dim"
              )}>
                {scopeText}
              </span>
              <span className="text-[11px] text-dim font-medium shrink-0 tabular-nums whitespace-nowrap">
                <strong className={cn("font-mono font-semibold", showLoadingMetrics ? "text-dim/60" : pnlClass(totalRevenue))}>{showLoadingMetrics ? '--' : fmtUSD(totalRevenue)}</strong>
              </span>
            </div>

            {/* Clean Midnight-Aligned Quick Period Totals */}
            <div className="flex items-center gap-x-3 gap-y-0.5 font-mono text-[10px] font-semibold shrink-0 tabular-nums flex-wrap">
              <span className="text-dim whitespace-nowrap">
                TODAY <span className={showLoadingMetrics ? "text-dim/60" : pnlClass(periodBadges.today)}>{showLoadingMetrics ? '--' : fmtUSD(periodBadges.today)}</span>
              </span>
              <span className="text-dim whitespace-nowrap">
                7D <span className={showLoadingMetrics ? "text-dim/60" : pnlClass(periodBadges.d7)}>{showLoadingMetrics ? '--' : fmtUSD(periodBadges.d7)}</span>
              </span>
              <span className="text-dim hidden sm:inline whitespace-nowrap">
                30D <span className={showLoadingMetrics ? "text-dim/60" : pnlClass(periodBadges.d30)}>{showLoadingMetrics ? '--' : fmtUSD(periodBadges.d30)}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 ml-auto">
          {strategyOptions.length > 0 && (
            <div
              className="hidden sm:block"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <BrandedSelect
                aria-label="Filter periodic performance by strategy"
                value={selectedStrategy}
                onChange={(e) => {
                  setSelectedStrategy(e.target.value);
                  setSelectedIndex(null);
                }}
                size="xs"
                align="end"
                className="h-8 min-h-[32px] w-auto max-w-[168px] bg-background/70 text-[10.5px] font-mono"
              >
                <option value="ALL">All Strategies</option>
                {strategyOptions.map(label => (
                  <option key={label} value={label}>{label}</option>
                ))}
              </BrandedSelect>
            </div>
          )}
          <div className={cn(
            "w-8 h-8 sm:w-7 sm:h-7 rounded-lg border border-border/50 bg-surface/60 text-dim group-hover:text-accent group-hover:border-accent/40 transition-colors flex items-center justify-center shrink-0",
            isChartExpanded && "text-accent border-accent/40 bg-accent/5 rotate-180"
          )}>
            <ChevronLeft size={14} className="-rotate-90" />
          </div>
        </div>
      </div>

      <SmoothCollapse
        isOpen={isChartExpanded}
        id="periodic-chart-content"
        duration={0.26}
        innerClassName="flex flex-col gap-3 sm:gap-3.5 pt-3 border-t border-border/20"
      >
            {/* Mobile-First Controls: Scope Toggle + Strategy Filter + Adaptive Timeframe Horizon */}
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto min-w-0">
                {/* Clean Segmented Scope Toggle */}
                <div
                  role="group"
                  aria-label="Periodic performance scope"
                  className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-background/60 border border-border/50 w-full sm:w-auto min-w-0"
                >
                  <button
                    type="button"
                    aria-pressed={activeScope === 'all'}
                    onClick={(e) => { e.stopPropagation(); handleSelectScope('all'); }}
                    className={cn(
                      "relative overflow-hidden min-h-[36px] sm:min-h-[30px] px-3 py-1 rounded-lg text-[11px] font-bold tracking-tight transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent outline-none cursor-pointer whitespace-nowrap min-w-0 truncate flex items-center justify-center",
                      activeScope === 'all'
                        ? "text-on-accent"
                        : "text-dim hover:text-text hover:bg-surface-elevated/60"
                    )}
                  >
                    {activeScope === 'all' && (
                      <MotionSegmentedPill
                        layoutId="dashboard-periodic-scope"
                        className="rounded-lg bg-accent shadow-sm shadow-accent/20 z-0"
                      />
                    )}
                    <span className="relative z-10 truncate">All Sessions</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={activeScope === 'session'}
                    disabled={!hasSession}
                    onClick={(e) => { e.stopPropagation(); handleSelectScope('session'); }}
                    className={cn(
                      "relative overflow-hidden min-h-[36px] sm:min-h-[30px] px-3 py-1 rounded-lg text-[11px] font-bold tracking-tight transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent outline-none whitespace-nowrap min-w-0 truncate flex items-center justify-center",
                      !hasSession
                        ? "text-dim/40 cursor-not-allowed"
                        : activeScope === 'session'
                          ? "text-on-accent cursor-pointer"
                          : "text-dim hover:text-text hover:bg-surface-elevated/60 cursor-pointer"
                    )}
                  >
                    {hasSession && activeScope === 'session' && (
                      <MotionSegmentedPill
                        layoutId="dashboard-periodic-scope"
                        className="rounded-lg bg-accent shadow-sm shadow-accent/20 z-0"
                      />
                    )}
                    <span className="relative z-10 truncate">{sessionLabel}</span>
                  </button>
                </div>

                {strategyOptions.length > 0 && (
                  <div
                    className="sm:hidden w-full"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <BrandedSelect
                      aria-label="Filter periodic performance by strategy"
                      value={selectedStrategy}
                      onChange={(e) => {
                        setSelectedStrategy(e.target.value);
                        setSelectedIndex(null);
                      }}
                      size="md"
                      className="min-h-[38px] bg-background/70 text-xs font-mono font-bold"
                    >
                      <option value="ALL">All Strategies</option>
                      {strategyOptions.map(label => (
                        <option key={label} value={label}>{label}</option>
                      ))}
                    </BrandedSelect>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-5 sm:inline-flex items-center gap-1 bg-background/60 border border-border/50 p-1 rounded-xl w-full sm:w-auto shrink-0">
                {[
                  { id: '7D', shortLabel: '7D', fullLabel: '7 Days' },
                  { id: '14D', shortLabel: '14D', fullLabel: '14 Days' },
                  { id: '4W', shortLabel: '4W', fullLabel: '4 Weeks' },
                  { id: '6M', shortLabel: '6M', fullLabel: '6 Months' },
                  { id: '1Y', shortLabel: '1Y', fullLabel: '1 Year' }
                ].map((tf) => (
                  <button
                    key={tf.id}
                    type="button"
                    aria-pressed={timeframe === tf.id}
                    onClick={(e) => { e.stopPropagation(); handleSelectTimeframe(tf.id); }}
                    className={cn(
                      "relative overflow-hidden min-h-[36px] sm:min-h-[30px] px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold tracking-tight transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent outline-none cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center",
                      timeframe === tf.id
                        ? "text-on-accent"
                        : "text-dim hover:text-text hover:bg-surface-elevated/60"
                    )}
                  >
                    {timeframe === tf.id && (
                      <MotionSegmentedPill
                        layoutId="dashboard-periodic-tf"
                        className="rounded-lg bg-accent shadow-sm shadow-accent/20 z-0"
                      />
                    )}
                    <span className="relative z-10 hidden sm:inline">{tf.fullLabel}</span>
                    <span className="relative z-10 inline sm:hidden">{tf.shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Reserved Period Detail Banner (Min-height on mobile & desktop so content never clips) */}
            <div className="min-h-[38px] bg-accent/5 border border-accent/20 px-3 py-2 rounded-xl sm:min-h-[42px] flex flex-col justify-center sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 text-xs font-mono transition-colors">
        {(() => {
          const activeIdx = hoveredIndex !== null ? hoveredIndex : selectedIndex;
          const activeBucket = activeIdx !== null ? buckets[activeIdx] : null;

          if (!activeBucket) {
            return (
              <>
                <span data-micro="50" className="flex items-center gap-1.5 text-dim/80 font-sans text-[11px] font-medium min-w-0 leading-tight">
                  <Info data-micro="25" size={12} className="text-accent/70 shrink-0" />
                  <span className="truncate">Hover or tap a bar to inspect period breakdown</span>
                </span>
                <span className="font-mono text-[10px] text-dim/75 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 shrink-0 tabular-nums leading-tight">
                  {showLoadingMetrics && <RefreshCw size={10} className="animate-spin text-accent shrink-0" />}
                  {buckets.length} <span data-micro="50">Periods </span>({timeframe}) · {scopeText} · {periodTradesCount}<span data-micro="50"> closed</span>
                </span>
              </>
            );
          }

          const activePct = balance > 0 ? (activeBucket.pnl / balance) * 100 : 0;

          return (
            <>
              <div className="flex items-center gap-2 min-w-0 leading-tight">
                <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", activeBucket.pnl > 0 ? "bg-green" : activeBucket.pnl < 0 ? "bg-red" : "bg-accent")} />
                <span className="font-bold uppercase tracking-wide text-text text-[11px] truncate">
                  {activeBucket.label} <span className="text-dim font-medium">({activeBucket.subLabel})</span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-medium tabular-nums leading-tight">
                <span className="whitespace-nowrap">
                  Net <strong className={cn("font-semibold", pnlClass(activeBucket.pnl))}>{activeBucket.pnl >= 0 ? '+' : ''}{fmtUSD(activeBucket.pnl)}</strong>{' '}
                  <span className={cn("text-[10px] opacity-85", pnlClass(activeBucket.pnl))}>({activePct >= 0 ? '+' : ''}{activePct.toFixed(2)}%)</span>
                </span>
                <span className="text-dim whitespace-nowrap">
                  Trades <strong className="text-text font-semibold">{activeBucket.tradesCount}</strong>
                </span>
                <span className="text-dim whitespace-nowrap">
                  Win <strong className="text-text font-semibold">{activeBucket.tradesCount > 0 ? Math.round((activeBucket.winCount / activeBucket.tradesCount) * 100) : 0}%</strong>
                </span>
              </div>
            </>
          );
        })()}
            </div>

      {/* Bar Canvas Container with Responsive Scroll */}
      <div className="relative pt-3 pb-1 w-full overflow-x-auto no-scrollbar">
        {/* Background Gridlines */}
        <div className="absolute inset-x-0 top-10 bottom-10 flex flex-col justify-between pointer-events-none opacity-25">
          <div className="border-b border-dashed border-border/60 w-full" />
          <div className="border-b border-dashed border-border/60 w-full" />
          <div className="border-b border-dashed border-border/60 w-full" />
        </div>

        <div className="flex items-end justify-between h-[196px] px-0.5 sm:px-2 relative z-10 gap-1 sm:gap-2.5 min-w-[280px]">
          {buckets.map((b, idx) => {
            const isFlat = b.pnl === 0;
            const isPos = b.pnl > 0;
            const heightPct = isFlat ? 3 : Math.min(100, Math.max(8, (Math.abs(b.pnl) / maxVal) * 100));
            const isHovered = hoveredIndex === idx;
            const isSelected = selectedIndex === idx;
            const isActive = isHovered || isSelected;
            const winRate = b.tradesCount > 0 ? Math.round((b.winCount / b.tradesCount) * 100) : 0;
            const barPct = balance > 0 ? (b.pnl / balance) * 100 : 0;

            const tooltipCard = (
              <div className="flex flex-col items-center text-center py-0.5 px-1 font-mono tabular-nums">
                <span className="text-[11px] font-bold uppercase text-accent tracking-wide">{b.label} ({b.subLabel})</span>
                <span className={cn("text-xs font-bold my-0.5", pnlClass(b.pnl))}>{b.pnl >= 0 ? '+' : ''}{fmtUSD(b.pnl)} ({barPct >= 0 ? '+' : ''}{barPct.toFixed(2)}%)</span>
                <span className="text-[10.5px] text-dim font-medium">{b.tradesCount} trades ({winRate}% WR)</span>
              </div>
            );
            return (
              <Tooltip
                key={b.id}
                content={tooltipCard}
              >
                <div
                  className={cn(
                    "flex-1 min-w-[22px] max-w-[56px] flex flex-col items-center h-full justify-end group relative cursor-pointer rounded-xl transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none p-1",
                    isActive && "bg-surface-elevated/60"
                  )}
                  onMouseEnter={() => setHoveredIndex(idx)}
                  onMouseLeave={() => setHoveredIndex(null)}
                  onClick={(e) => {
                    if (shouldIgnoreTapClick(e)) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    setSelectedIndex(prev => prev === idx ? null : idx);
                  }}
                  tabIndex={0}
                  role="region"
                  aria-label={`${b.label} (${b.subLabel}): ${fmtUSD(b.pnl)} (${barPct >= 0 ? '+' : ''}${barPct.toFixed(2)}%), ${b.tradesCount} trades, win rate ${winRate}%`}
                >
                  {/* Bar Value Annotation on Top (constant font weight & size = zero reflow on hover) */}
                  <div className={cn(
                    "text-[10px] font-mono font-semibold mb-1.5 transition-opacity duration-150 leading-tight truncate w-full text-center flex flex-col items-center gap-0.5 tabular-nums",
                    isActive ? "opacity-100" : "opacity-85",
                    isFlat ? "text-dim" : pnlClass(b.pnl)
                  )}>
                    <span className="truncate w-full">{isFlat ? '$0' : fmtUSD(b.pnl)}</span>
                    <span className="text-[9.5px] opacity-85 font-normal">({barPct >= 0 ? '+' : ''}{barPct.toFixed(1)}%)</span>
                  </div>

                  {/* Bar Container */}
                  <div className={cn(
                    "w-full max-w-[44px] h-[126px] [contain:layout_style] flex items-end justify-center rounded-lg bg-background/40 p-1 border transition-colors duration-150",
                    isActive ? "border-accent/50 bg-background/60" : "border-border/35"
                  )}>
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: `${heightPct}%` }}
                      transition={{ duration: 0.34, ease: MOTION_EASE.outExpo }}
                      className={cn(
                        "w-full rounded-[5px] transition-colors duration-150 relative overflow-hidden",
                        isFlat
                          ? "bg-border/60"
                          : isPos
                            ? cn("bg-gradient-to-t from-accent/85 to-green border-t border-border/30", isActive && "brightness-110")
                            : cn("bg-gradient-to-t from-red/85 to-red border-t border-border/30", isActive && "brightness-110")
                      )}
                    />
                  </div>

                  {/* Label (constant font-semibold = zero horizontal glyph jitter on hover) */}
                  <div className="flex flex-col items-center mt-2 leading-tight w-full">
                    <span className={cn(
                      "text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-wide transition-colors duration-150 font-mono truncate w-full text-center",
                      isActive ? "text-text" : "text-dim"
                    )}>
                      {b.label}
                    </span>
                    <span className="text-[10px] text-dim font-mono hidden sm:inline truncate w-full text-center">
                      {b.subLabel}
                    </span>
                  </div>
                </div>
              </Tooltip>
            );
          })}
        </div>
      </div>
      </SmoothCollapse>
    </div>
  );
});
MonthlyRevenueChart.displayName = 'MonthlyRevenueChart';

const preloadStrategyDetailView = () => { import('./StrategyDetailView').catch(() => {}); };
const preloadConfigModal = () => { import('../components/ConfigModal').catch(() => {}); };
const preloadScannerOverlay = () => { import('../components/ScannerOverlay').catch(() => {}); };

const ModalLoadingFallback = () => (
  <div className="w-full h-full flex flex-col bg-background" role="status" aria-busy="true" aria-label="Loading configuration">
    <div className="h-14 w-full px-5 border-b border-border/40 flex items-center justify-between shrink-0">
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-surface/60 skeleton-shimmer" />
        <div className="space-y-1.5">
          <div className="w-36 h-3.5 rounded bg-surface/70 skeleton-shimmer" />
          <div className="w-24 h-2.5 rounded bg-surface/45 skeleton-shimmer" />
        </div>
      </div>
      <div className="w-7 h-7 rounded-lg bg-surface/55 skeleton-shimmer" />
    </div>
    <div className="flex-1 w-full p-5 space-y-3 overflow-hidden">
      <div className="h-10 w-full rounded-xl bg-surface/50 border border-border/30 skeleton-shimmer" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="h-24 rounded-xl bg-surface/45 border border-border/25 skeleton-shimmer" />
        ))}
      </div>
      <div className="h-32 w-full rounded-xl bg-surface/35 border border-border/25 skeleton-shimmer" />
    </div>
  </div>
)

// --- Strategy Card ---
export const StrategyCard = React.memo(({ s, config, onClick, onPause, onEdit, hideEdit, paused, isPausing, gateInfo, className, isResuming, showResumingFeedback, onMouseEnter, onEditMouseEnter, stratMetrics = null, viewMode = 'detailed' }) => {
  const selectedEngine = useSelectedEngine();
  const analytics = useTradingStore(state => state.analytics);
  const isGated = isGatingState(gateInfo?.gateState);
  const tradingMode = selectedEngine || config.trading_mode || (config.paper_mode ? 'paper' : 'live');

  const storeBalance = useTradingStore(state => state.balance);
  const totalSessionPnl = useTradingStore(state => (
    safeNum(state.totalPnl) === 0 &&
    state.sessionActive &&
    (state.isThrottled || state.wsStatus !== 'live' || state.isSyncingOnResume) &&
    safeNum(state.lastKnownPnl?.totalPnl) !== 0
  ) ? safeNum(state.lastKnownPnl?.totalPnl) : safeNum(state.totalPnl));

  const startingBalance = tradingMode === 'paper'
    ? (config.paper_starting_balance || 10000)
    : (tradingMode === 'testnet'
        ? (config.testnet_starting_balance && config.testnet_starting_balance !== 10000
            ? config.testnet_starting_balance
            : (storeBalance ? Math.max(1, storeBalance - totalSessionPnl) : 10000))
        : (config.live_starting_balance && config.live_starting_balance !== 10000
            ? config.live_starting_balance
            : (storeBalance ? Math.max(1, storeBalance - totalSessionPnl) : 10000)));

  const sessionReturnPct = startingBalance > 0 ? (s.totalPnl / startingBalance) * 100 : 0;

  const handleCardClick = React.useCallback((e) => {
    if (shouldIgnoreTapClick(e)) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      return;
    }
    onClick(s.strategy_label);
  }, [onClick, s.strategy_label]);

  const handleEditClick = React.useCallback((e) => {
    e.stopPropagation();
    if (shouldIgnoreTapClick(e)) {
      e.preventDefault();
      return;
    }
    onEdit(s.strategy_label);
  }, [onEdit, s.strategy_label]);

  const handlePauseClick = React.useCallback((e) => {
    e.stopPropagation();
    if (shouldIgnoreTapClick(e)) {
      e.preventDefault();
      return;
    }
    if (isPausing) return;
    onPause(s.strategy_label);
  }, [onPause, s.strategy_label, isPausing]);

  const activeCount = s.activeTradeCount || 0;
  const isAutoAdjust = config.auto_adjust_max_trades_enabled || false;
  // BOLT OPTIMIZATION: Fused activeRisk calculation using a single-pass O(N) loop
  // Replaces .filter() and .reduce() to eliminate transient array allocations.
  const activeRisk = useTradingStore(state => {
    const trades = state.activeTrades || [];
    const stratLabel = s.strategy_label || 'Momentum Strategy';
    let risk = 0;
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if ((t.strategy_label || 'Momentum Strategy') === stratLabel) {
        risk += (t.risk_usdt || 0);
      }
    }
    return risk;
  });
  const isZeroActiveRiskExpanded = isAutoAdjust && activeCount > 0 && activeRisk <= 1e-6;
  const effectiveMaxOpen = isZeroActiveRiskExpanded
    ? Math.min(config.auto_adjust_max_trades_max || 5, Math.max(config.max_open_trades || 5, activeCount) + (config.auto_adjust_max_trades_step || 1))
    : (config.max_open_trades || 5);

  const maxOpen = effectiveMaxOpen;
  const capacityPct = Math.max(0, Math.min(100, (activeCount / maxOpen) * 100));

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onClick(s.strategy_label);
    }
  };

  const activeEstPnl = safeNum(s.activeEstPnl);
  const closedPnl = (s.realizedPnl !== undefined && s.realizedPnl !== null && Number.isFinite(Number(s.realizedPnl)))
    ? safeNum(s.realizedPnl)
    : (safeNum(s.totalPnl) - safeNum(s.activePnl));
  const totalEstToRealize = closedPnl + activeEstPnl;

  const isCompact = viewMode === 'compact';
  const isList = viewMode === 'list';

  // Mobile-Optimized List view rendering (2-line mobile tap row showing Return & Slots; compact single-row on sm+)
  if (isList) {
    const isPosActive = s.activePnl >= 0;
    const isPosReturn = s.totalPnl >= 0;

    return (
      <div
        onClick={handleCardClick}
        onKeyDown={handleKeyDown}
        onMouseEnter={onMouseEnter}
        role="button"
        tabIndex={0}
        data-testid="strategy-card-list"
        className={cn(
          "bg-surface border border-border/45 rounded-2xl sm:rounded-xl px-3 py-2.5 sm:px-3 sm:py-2 flex items-center justify-between gap-2.5 w-full shadow-sm cursor-pointer touch-manipulation hover:border-accent/40 hover:bg-white/[0.02] sm:active:scale-[0.99] transition-[transform,background-color,border-color,box-shadow] duration-150 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none group relative overflow-hidden min-h-[58px] sm:min-h-[46px]",
          className
        )}
        aria-label={`View details for ${s.strategy_label} strategy, active P&L ${fmtUSD(s.activePnl)}, session return ${fmtUSD(s.totalPnl)}`}
      >
        {/* Left: Status Indicator, Full-Width Strategy Name & Mobile Meta Subline */}
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <Tooltip content={s.sessionActive ? "Engine Status: Active" : "Engine Status: Stopped"}>
            <span className={cn(
              "w-2 h-2 rounded-full shrink-0 transition-colors duration-200",
              paused
                ? "bg-amber"
                : s.sessionActive
                  ? "bg-green shadow-[0_0_8px_rgba(0,229,160,0.45)]"
                  : "bg-dim/40"
            )} />
          </Tooltip>

          <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-2 min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <Tooltip content={`Strategy: ${s.strategy_label}`}>
                <h3 className="font-bold font-mono text-[13px] sm:text-xs tracking-tight text-text group-hover:text-accent transition-colors cursor-help truncate">
                  {s.strategy_label}
                </h3>
              </Tooltip>

              {paused && (
                <span className="text-[10px] font-semibold text-amber shrink-0">Paused</span>
              )}
              {isGated && !paused && (
                <Tooltip content={gateInfo?.gateReason || 'Gated by Risk Rules'}>
                  <span className="text-[10px] font-semibold text-amber shrink-0 cursor-help">
                    {formatGateBadgeLabel(gateInfo.gateState)}
                  </span>
                </Tooltip>
              )}
            </div>

            {/* Mobile-only unboxed second line: timeframe · session return · slots */}
            <div data-micro="50" className="flex sm:hidden items-center gap-x-2.5 gap-y-0.5 text-[10.5px] font-mono tabular-nums text-dim min-w-0 flex-wrap">
              <span className="text-accent/90 font-semibold whitespace-nowrap">{config.scan_interval}</span>
              <span className={cn("font-semibold whitespace-nowrap", isPosReturn ? "text-green/90" : "text-red/90")}>
                Ret {fmtUSD(s.totalPnl)} ({sessionReturnPct >= 0 ? '+' : ''}{sessionReturnPct.toFixed(1)}%)
              </span>
              <span className={cn("whitespace-nowrap", activeCount > 0 ? "text-text/85 font-semibold" : "text-dim")}>
                {activeCount}/{maxOpen} <span data-micro="25">slots</span>
              </span>
            </div>

            {/* Desktop inline timeframe metadata */}
            <Tooltip content={`Timeframe scan interval: ${config.scan_interval}`}>
              <span data-micro="50" className="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-dim shrink-0 cursor-help">
                <span aria-hidden="true" className="opacity-40">·</span>
                {config.scan_interval}
              </span>
            </Tooltip>
          </div>
        </div>

        {/* Right: Unboxed Tabular Active P&L + Desktop Return/Slots + Mobile Disclosure Chevron */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0 font-mono tabular-nums">
          <Tooltip content={`Active Open P&L: ${fmtUSD(s.activePnl)} (${(() => {
            const currentAccBal = storeBalance || startingBalance;
            const activePct = currentAccBal > 0 ? (s.activePnl / currentAccBal) * 100 : 0;
            return `${activePct >= 0 ? '+' : ''}${activePct.toFixed(2)}%`;
          })()})`}>
            <div className={cn(
              "flex items-center gap-0.5 font-extrabold text-[13px] sm:text-xs leading-none shrink-0",
              isPosActive ? "text-green" : "text-red"
            )}>
              {isPosActive ? <ArrowUpRight data-micro="25" size={13} className="shrink-0" /> : <ArrowDownRight data-micro="25" size={13} className="shrink-0" />}
              <span>{fmtUSD(s.activePnl)}</span>
            </div>
          </Tooltip>

          <Tooltip content={`Total Session Return: ${fmtUSD(s.totalPnl)} (${sessionReturnPct.toFixed(2)}%)`}>
            <span className={cn(
              "hidden sm:inline-flex items-center text-[11px] font-bold leading-none shrink-0",
              isPosReturn ? "text-green/85" : "text-red/85"
            )}>
              {sessionReturnPct >= 0 ? '+' : ''}{sessionReturnPct.toFixed(1)}%
            </span>
          </Tooltip>

          <Tooltip content={`Active Positions: ${activeCount} out of ${maxOpen} maximum slots`}>
            <span className={cn(
              "hidden sm:inline-flex items-center gap-1 text-[11px] font-semibold shrink-0",
              activeCount > 0 ? "text-accent" : "text-dim"
            )}>
              <Users data-micro="25" size={11} />
              <span>{activeCount}/{maxOpen}</span>
            </span>
          </Tooltip>

          <ChevronRight data-micro="25" size={15} className="text-dim/45 group-hover:text-accent sm:hidden shrink-0 transition-colors" aria-hidden="true" />
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={handleCardClick}
      onKeyDown={handleKeyDown}
      onMouseEnter={onMouseEnter}
      role="button"
      tabIndex={0}
      data-testid="strategy-card"
      className={cn(
        "bg-surface border border-border/45 rounded-2xl sm:rounded-xl flex flex-col w-full h-full shadow-sm cursor-pointer touch-manipulation hover:border-accent/35 sm:active:scale-[0.995] transition-[transform,background-color,border-color,box-shadow] duration-150 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none group relative overflow-hidden",
        isCompact ? "p-3 sm:p-2.5 gap-2.5 sm:gap-2" : "p-3.5 sm:p-3.5 gap-3 sm:gap-2.5",
        className
      )}
      aria-label={`View details for ${s.strategy_label} strategy, active positions P&L is ${fmtUSD(s.activePnl)}, total session return is ${fmtUSD(s.totalPnl)}`}
    >
      {/* Card Header: Clear Title Hierarchy + Mobile-Safe >=40px Action Buttons */}
      <div className="flex justify-between items-start gap-2.5">
        <div className="flex flex-col gap-1.5 min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className={cn(
              "font-extrabold font-mono tracking-tight break-words min-w-0 leading-snug text-text group-hover:text-accent transition-colors",
              isCompact ? "text-[13px] sm:text-xs" : "text-[14px] sm:text-sm"
            )}>
              {s.strategy_label}
            </h3>

            {/* Status Indicators (Mode badge omitted since ViewHeader already displays Paper/Testnet/Live) */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <StatusBadge status={s.sessionActive} />

              {paused && (
                <span className="text-[10px] font-bold uppercase tracking-wide text-amber inline-flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" /> Paused
                </span>
              )}
              {isGated && !paused && (
                <Tooltip content={gateInfo.gateReason || 'Gated by Risk Rules'}>
                  <span className="text-[10px] font-bold uppercase tracking-wide text-amber inline-flex items-center gap-1 cursor-help">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
                    {formatGateBadgeLabel(gateInfo.gateState)}
                  </span>
                </Tooltip>
              )}
            </div>
          </div>

          {/* Unboxed Strategy Metadata Line (no competing micro-pill soup) */}
          <div data-micro="50" className="flex items-center gap-x-2.5 gap-y-0.5 flex-wrap text-[10.5px] sm:text-[10px] font-mono tabular-nums text-dim leading-tight">
            <span className="text-text/85 font-semibold whitespace-nowrap">{config.scan_interval}</span>
            <span className="whitespace-nowrap">{config.scan_pct_threshold}%</span>
            {config.htf_ema_cross_boost_enabled !== false && (
              <span data-micro="25" className="inline-flex items-center whitespace-nowrap">
                <Tooltip content={`HTF EMA Cross Ranking Active: ${config.htf_ema_cross_interval || '4h'} timeframe (${config.htf_ema_fast_period || 9}/${config.htf_ema_slow_period || 21} EMAs, Boost Weight: ${config.htf_ema_cross_rr_weight || 1.5}x)`}>
                  <span className="text-accent font-semibold cursor-help">
                    {(config.htf_ema_cross_interval || '4h').toUpperCase()} HTF
                  </span>
                </Tooltip>
              </span>
            )}
            {config.tp_mode === 'exp_rr_seq_switch' && s.peakRrSwitchHits >= (config.peak_rr_switch_count || 1) && (
              <span data-micro="25" className="inline-flex items-center whitespace-nowrap">
                <Tooltip content={`Strategy has achieved peak RR threshold ${config.peak_rr_switch_threshold}R. Using alternate switched milestone guards.`}>
                  <span className="text-blue font-semibold inline-flex items-center gap-1 cursor-help">
                    <RefreshCw size={9} className="text-blue shrink-0" />
                    Switched
                  </span>
                </Tooltip>
              </span>
            )}
            {isZeroActiveRiskExpanded && (
              <span data-micro="25" className="inline-flex items-center whitespace-nowrap">
                <Tooltip content={`Dynamic Capacity Expanded: All open trades risk-protected (0.00 USDT active risk). Max trades boosted to ${maxOpen} (Step +${config.auto_adjust_max_trades_step || 1}, Max ${config.auto_adjust_max_trades_max || 5}).`}>
                  <span className="text-green font-semibold cursor-help">
                    Boost {activeCount}/{maxOpen}
                  </span>
                </Tooltip>
              </span>
            )}
          </div>
        </div>

        {/* Touch-Safe Inline Action Buttons (>=40x40px on mobile to prevent mis-taps into card details) */}
        <div className="flex items-center gap-1.5 sm:gap-1 shrink-0 relative z-20">
          {!hideEdit && (
            <Tooltip content="Edit Strategy Config">
              <button
                type="button"
                onClick={handleEditClick}
                onMouseEnter={onEditMouseEnter}
                className="w-10 h-10 sm:w-8 sm:h-8 min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center bg-background/60 sm:bg-transparent border border-border/40 sm:border-transparent hover:bg-white/5 hover:border-border/60 text-dim hover:text-accent rounded-xl sm:rounded-lg active:scale-95 transition-[transform,background-color,border-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-accent outline-none cursor-pointer"
                aria-label="Edit Strategy"
              >
                <Edit3 size={14} className="sm:w-[13px] sm:h-[13px]" />
              </button>
            </Tooltip>
          )}
          <Tooltip content={isPausing ? (paused ? "Resuming Strategy..." : "Pausing Strategy...") : (paused ? "Resume Strategy Engine" : "Pause Strategy Engine")}>
            <button
              type="button"
              onClick={handlePauseClick}
              disabled={isPausing}
              aria-busy={isPausing}
              aria-disabled={isPausing}
              className={cn(
                "w-10 h-10 sm:w-8 sm:h-8 min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center bg-background/60 sm:bg-transparent border border-border/40 sm:border-transparent rounded-xl sm:rounded-lg active:scale-95 transition-[transform,background-color,border-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-accent outline-none",
                isPausing
                  ? "cursor-wait opacity-60 text-dim"
                  : (paused
                      ? "hover:bg-green/10 hover:border-green/30 text-green cursor-pointer"
                      : "hover:bg-amber/10 hover:border-amber/30 text-amber cursor-pointer")
              )}
              aria-label={isPausing ? (paused ? "Resuming Strategy Engine" : "Pausing Strategy Engine") : (paused ? "Resume Strategy Engine" : "Pause Strategy Engine")}
            >
              {isPausing
                ? <Loader2 size={14} className="animate-spin text-accent sm:w-[13px] sm:h-[13px]" />
                : (paused
                    ? <Play size={14} fill="currentColor" className="sm:w-[13px] sm:h-[13px]" />
                    : <Pause size={14} fill="currentColor" className="sm:w-[13px] sm:h-[13px]" />)}
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Clean Single-Strip Performance Telemetry (WR · PF · Sh · So) */}
      {(() => {
        const rawHitRate = s.entryCount > 0 ? ((s.hitCount || 0) / s.entryCount) * 100 : 0;
        const hitRate = Math.min(100, Math.max(0, rawHitRate));
        const hasStratMetrics = Boolean(stratMetrics && (stratMetrics.count > 0 || stratMetrics.wins > 0 || stratMetrics.losses > 0));
        const pfVal = hasStratMetrics ? stratMetrics.profitFactor : 0;
        const sharpeVal = hasStratMetrics ? stratMetrics.sharpe : 0;
        const sortinoVal = hasStratMetrics ? stratMetrics.sortino : 0;

        const pfText = s.entryCount > 0 && hasStratMetrics ? Number(pfVal).toFixed(2) : '---';
        const sharpeText = s.entryCount > 0 && hasStratMetrics ? Number(sharpeVal).toFixed(2) : '---';
        const sortinoText = s.entryCount > 0 && hasStratMetrics ? Number(sortinoVal).toFixed(2) : '---';

        if (isCompact) {
          return (
            <div data-micro="50" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums text-dim bg-background/45 border border-border/30 rounded-lg px-2.5 py-1">
              <span className="text-text font-semibold whitespace-nowrap">WR: {hitRate.toFixed(0)}%</span>
              <span className="text-accent font-semibold whitespace-nowrap">PF: {pfText}</span>
            </div>
          );
        }

        return (
          <div data-micro="50" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums text-dim bg-background/45 border border-border/30 rounded-lg px-2.5 py-1">
            <Tooltip content={`Win Rate: ${hitRate.toFixed(1)}% (${s.hitCount || 0} wins / ${s.entryCount || 0} trades)`}>
              <span className="text-text font-semibold cursor-help whitespace-nowrap">WR: {hitRate.toFixed(0)}%</span>
            </Tooltip>
            <Tooltip content="Profit Factor (Gross Wins / Gross Losses). Recommended: > 1.0 (Profitable), >= 2.0 (Strong)">
              <span className="text-accent font-semibold cursor-help whitespace-nowrap focus-visible:ring-1 focus-visible:ring-accent outline-none rounded-xs" tabIndex={0} aria-label={`Profit Factor: ${pfText}. Recommended greater than 1.0`}>
                PF: {pfText}
              </span>
            </Tooltip>
            <Tooltip content="Sharpe Ratio (Risk-Adjusted Return). Recommended: >= 1.0 (Acceptable), >= 1.5 (Good), >= 2.0 (Excellent)">
              <span data-micro="25" className="hidden sm:inline cursor-help whitespace-nowrap focus-visible:ring-1 focus-visible:ring-accent outline-none rounded-xs" tabIndex={0} aria-label={`Sharpe Ratio: ${sharpeText}. Recommended >= 1.0 Acceptable, >= 1.5 Good, >= 2.0 Excellent`}>
                Sh: {sharpeText}
              </span>
            </Tooltip>
            <Tooltip content="Sortino Ratio (Downside Risk-Adjusted Return). Recommended: >= 1.0 (Acceptable), >= 2.0 (Good), >= 3.0 (Excellent)">
              <span data-micro="25" className="hidden sm:inline cursor-help whitespace-nowrap focus-visible:ring-1 focus-visible:ring-accent outline-none rounded-xs" tabIndex={0} aria-label={`Sortino Ratio: ${sortinoText}. Recommended >= 1.0 Acceptable, >= 2.0 Good, >= 3.0 Excellent`}>
                So: {sortinoText}
              </span>
            </Tooltip>
          </div>
        );
      })()}

      {/* Responsive Financial Grid: 2-col P&L/Return + full-width Slots bar on mobile; 3-col on sm+ */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2.5 sm:gap-2.5 items-start pt-2.5 sm:pt-2 border-t border-border/30 mt-auto">
        <div className="flex flex-col min-w-0">
          <span className="text-[11px] text-dim font-semibold leading-none">Active <span data-micro="50">P&amp;L</span></span>
          <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 mt-1.5 min-h-[18px]">
            <span className="font-bold font-mono tracking-tight leading-none text-[15px] sm:text-sm tabular-nums whitespace-nowrap" style={{ color: pnlColor(s.activePnl) }}>
              {fmtUSD(s.activePnl)}
            </span>
            <span data-micro="50" className="text-[11px] font-semibold font-mono tabular-nums whitespace-nowrap shrink-0" style={{ color: pnlColor(s.activePnl) }}>
              {(() => {
                const currentAccBal = storeBalance || startingBalance;
                const activePct = currentAccBal > 0 ? (s.activePnl / currentAccBal) * 100 : 0;
                return `(${activePct >= 0 ? '+' : ''}${activePct.toFixed(2)}%)`;
              })()}
            </span>
          </div>
          {!isCompact && (
            <div data-micro="50" className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-dim font-mono leading-snug mt-1 min-h-[15px] tabular-nums">
              {(activeEstPnl !== 0 || totalEstToRealize !== 0) ? (
                <>
                  <span className="whitespace-nowrap">Est <strong className="font-bold" style={{ color: pnlColor(activeEstPnl) }}>{fmtUSD(activeEstPnl)}</strong></span>
                  <span className="whitespace-nowrap">Proj <strong className="font-bold" style={{ color: pnlColor(totalEstToRealize) }}>{fmtUSD(totalEstToRealize)}</strong></span>
                </>
              ) : (
                <span className="break-words">{formatTakeProfitDescriptor(config).compactText}</span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col items-end text-right sm:items-start sm:text-left min-w-0">
          <span className="text-[11px] text-dim font-semibold leading-none">Session</span>
          <div className="flex flex-wrap items-baseline justify-end sm:justify-start gap-x-1 gap-y-0.5 mt-1.5 min-h-[18px]">
            <span className="font-bold font-mono tracking-tight leading-none text-[15px] sm:text-sm tabular-nums whitespace-nowrap" style={{ color: pnlColor(s.totalPnl) }}>
              {fmtUSD(s.totalPnl)}
            </span>
            <span data-micro="50" className="text-[11px] font-semibold font-mono tabular-nums whitespace-nowrap shrink-0" style={{ color: pnlColor(s.totalPnl) }}>
              ({sessionReturnPct >= 0 ? '+' : ''}{sessionReturnPct.toFixed(2)}%)
            </span>
          </div>
          {!isCompact && (
            <span data-micro="50" className="text-[10.5px] text-dim font-mono leading-snug mt-1 min-h-[15px] tabular-nums whitespace-nowrap">
              Closed <strong className="font-bold" style={{ color: pnlColor(closedPnl) }}>{fmtUSD(closedPnl)}</strong>
            </span>
          )}
        </div>

        <div className="col-span-2 sm:col-span-1 flex flex-col sm:items-end sm:text-right min-w-0 pt-2 sm:pt-0 border-t border-border/25 sm:border-t-0">
          <div className="flex items-center justify-between sm:flex-col sm:items-end gap-1 w-full">
            <span className="text-[11px] text-dim font-semibold leading-none">Slots</span>
            <div className="flex items-baseline justify-end gap-1.5 sm:mt-1 min-h-[16px]">
              <span className="font-bold font-mono tracking-tight text-text leading-none text-xs sm:text-sm tabular-nums">
                {activeCount}/{maxOpen}
              </span>
              <span data-micro="25" className="text-[10.5px] font-mono text-dim sm:hidden">
                {activeCount > 0 ? 'open' : 'standby'}
              </span>
            </div>
          </div>
          <div
            data-micro="50"
            className="h-1.5 w-full sm:max-w-[96px] bg-border/40 rounded-full overflow-hidden relative mt-1.5"
            role="progressbar"
            aria-valuenow={Math.round(capacityPct)}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-label={`${s.strategy_label} slot allocation capacity is at ${activeCount} out of ${maxOpen} positions`}
          >
            <div
              className={cn(
                "h-full w-full origin-left transition-transform duration-300",
                capacityPct >= 80 ? "bg-amber" : "bg-accent"
              )}
              style={{ transform: `scaleX(${Math.max(0, Math.min(1, capacityPct / 100))})` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
})

// ScannerPreview renders 🔥 Fast Market Expansion banner when market activity is high (extracted to standalone component)
export { ScannerPreview } from '../components/ScannerPreview'

const ReconciliationCenter = React.memo(({ sessionActive, tradingMode, config, addAlert }) => {
  const [untrackedPositions, setUntrackedPositions] = useState([]);
  const [showReconciliation, setShowReconciliation] = useState(false);
  const [selectedStrategy, setSelectedStrategy] = useState({});
  const [adoptingSymbols, setAdoptingSymbols] = useState(new Set());
  const [manualInitialSl, setManualInitialSl] = useState({});
  const [manualCurrentSl, setManualCurrentSl] = useState({});

  const strategyLabels = useMemo(() => {
    const baseLabel = config?.strategy_label || 'Momentum Strategy';
    const variantLabels = (config?.strategy_variants || [])
      .filter(v => v && v.enabled !== false)
      .map((v, i) => v.strategy_label || `Variant ${i + 1}`);
    return [baseLabel, ...variantLabels];
  }, [config]);

  const fetchUntracked = React.useCallback(async () => {
    try {
      const res = await sessionAPI.getUntrackedPositions();
      const positions = res.data.positions || [];
      setUntrackedPositions(positions);

      const slDistPct = config.sl_distance_pct || 2.0;

      // Pre-populate suggested strategy labels mapped from exchange orders history
      setSelectedStrategy(prev => {
        const next = { ...prev };
        positions.forEach(pos => {
          if (!next[pos.symbol] && pos.suggestedStrategyLabel) {
            next[pos.symbol] = pos.suggestedStrategyLabel;
          }
        });
        return next;
      });

      // Pre-populate Initial SL with smart estimations
      setManualInitialSl(prev => {
        const next = { ...prev };
        positions.forEach(pos => {
          if (next[pos.symbol] === undefined) {
            const isLong = pos.amount > 0;
            const fallbackSl = pos.entryPrice * (isLong ? (1 - slDistPct / 100) : (1 + slDistPct / 100));
            next[pos.symbol] = Number(pos.currentSl || fallbackSl).toFixed(5);
          }
        });
        return next;
      });

      // Pre-populate Current SL with smart estimations
      setManualCurrentSl(prev => {
        const next = { ...prev };
        positions.forEach(pos => {
          if (next[pos.symbol] === undefined) {
            const isLong = pos.amount > 0;
            const fallbackSl = pos.entryPrice * (isLong ? (1 - slDistPct / 100) : (1 + slDistPct / 100));
            next[pos.symbol] = Number(pos.currentSl || fallbackSl).toFixed(5);
          }
        });
        return next;
      });

    } catch (e) {
      console.error("Failed to fetch untracked positions:", e);
    }
  }, [config]);

  useEffect(() => {
    if (!showReconciliation || !sessionActive || tradingMode === 'paper') return;

    fetchUntracked();
    // Use conservative 30 seconds polling interval to protect exchange API rate weight
    const interval = setInterval(fetchUntracked, 30000);
    return () => clearInterval(interval);
  }, [showReconciliation, sessionActive, tradingMode, fetchUntracked]);

  const handleAdopt = React.useCallback(async (symbol) => {
    const chosenStrategy = selectedStrategy[symbol] || strategyLabels[0];
    const initialSl = Number(manualInitialSl[symbol]) || 0;
    const currentSl = Number(manualCurrentSl[symbol]) || 0;

    setAdoptingSymbols(prev => {
      const next = new Set(prev);
      next.add(symbol);
      return next;
    });

    try {
      await sessionAPI.adoptPosition(symbol, chosenStrategy, initialSl, currentSl);
      addAlert({
        level: 'success',
        title: 'Position Adopted',
        message: `Successfully adopted ${symbol} under strategy "${chosenStrategy}".`
      });
      await fetchUntracked();
      if (typeof useTradingStore.getState().fetchTradeHistory === 'function') useTradingStore.getState().fetchTradeHistory('all');
      if (typeof useTradingStore.getState().fetchAnalytics === 'function') useTradingStore.getState().fetchAnalytics();
    } catch (e) {
      const msg = e?.response?.data?.message || 'Failed to adopt position';
      addAlert({
        level: 'error',
        title: 'Adoption Failed',
        message: msg
      });
    } finally {
      setAdoptingSymbols(prev => {
        const next = new Set(prev);
        next.delete(symbol);
        return next;
      });
    }
  }, [selectedStrategy, strategyLabels, manualInitialSl, manualCurrentSl, addAlert, fetchUntracked]);

  if (!sessionActive || tradingMode === 'paper') return null;

  return (
    <motion.div
      initial={false}
      animate={{ opacity: 1 }}
      className="flex flex-col mb-5 lg:mb-6"
    >
      <button
        onClick={() => setShowReconciliation(!showReconciliation)}
        className="group flex items-center justify-between w-full mb-4 text-left outline-none cursor-pointer select-none"
        aria-expanded={showReconciliation}
        aria-controls="reconciliation-center-list"
        aria-label={showReconciliation ? "Collapse Reconciliation Center section" : "Expand Reconciliation Center section"}
      >
        <SectionLabel className="mb-0 flex-1 flex items-center gap-2">
          <Briefcase size={14} className="text-accent" /> Reconciliation Center
          {untrackedPositions.length > 0 && (
            <span className="bg-amber/20 border border-amber/30 text-amber text-[9px] font-black font-mono px-2 py-0.5 rounded-full motion-safe:animate-pulse">
              {untrackedPositions.length} UNTRACKED
            </span>
          )}
        </SectionLabel>
        <div className={cn(
          "p-1.5 rounded-lg border border-border/40 bg-surface/50 text-dim group-hover:text-accent group-hover:border-accent/40 transition-[transform,color,border-color,background-color] duration-200",
          showReconciliation && "text-accent border-accent/40 bg-accent/5 rotate-180"
        )}>
          <ChevronLeft size={14} className="-rotate-90" />
        </div>
      </button>

      <SmoothCollapse
        isOpen={showReconciliation}
        id="reconciliation-center-list"
        duration={0.28}
      >
            <div className="bg-surface border border-border/40 rounded-2xl p-5 md:p-6 shadow-sm flex flex-col gap-4">
              <div className="flex flex-col gap-0.5">
                <div className="text-xs font-semibold text-text">Adopt untracked exchange positions.</div>
              </div>

              {untrackedPositions.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-8 bg-background/25 border border-dashed border-border/30 rounded-xl text-dim font-mono text-[10px] uppercase tracking-widest gap-2">
                  <CheckCircle2 size={16} className="text-green/60" />
                  All Exchange Positions Synchronized
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {untrackedPositions.map((pos) => {
                    const isLong = pos.amount > 0;
                    const directionText = isLong ? "LONG" : "SHORT";
                    const chosenStrategy = selectedStrategy[pos.symbol] || strategyLabels[0];
                    const isAdopting = adoptingSymbols.has(pos.symbol);

                    return (
                      <div
                        key={pos.symbol}
                        className="bg-background/20 border border-border/30 hover:border-accent/30 rounded-xl p-4 flex flex-col gap-4 transition-all"
                      >
                        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
                          <div className="flex flex-col sm:flex-row sm:items-center gap-4 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className={cn(
                                "text-[9px] font-black uppercase px-2 py-0.5 rounded tracking-wider",
                                isLong ? "bg-green/10 text-green border border-green/20" : "bg-red/10 text-red border border-red/20"
                              )}>
                                {directionText}
                              </span>
                              <strong className="text-sm font-black font-mono tracking-tight">{pos.symbol.replace('USDT', '')}</strong>
                            </div>

                            <div className="grid grid-cols-3 gap-3 md:gap-4 sm:border-l sm:border-border/20 sm:pl-4">
                              <div className="flex flex-col">
                                <span className="text-[8px] text-dim font-black uppercase tracking-wider">Amount</span>
                                <span className="text-xs font-bold font-mono">{Math.abs(pos.amount).toLocaleString(undefined, { maximumFractionDigits: 4 })}</span>
                              </div>
                              <div className="flex flex-col">
                                <span className="text-[8px] text-dim font-black uppercase tracking-wider">Entry Price</span>
                                <span className="text-xs font-bold font-mono">${pos.entryPrice.toLocaleString(undefined, { maximumFractionDigits: 5 })}</span>
                              </div>
                              <div className="flex flex-col">
                                <span className="text-[8px] text-dim font-black uppercase tracking-wider">Notional</span>
                                <span className="text-xs font-bold font-mono">${(Number.isFinite(Number(pos.notional)) ? Number(pos.notional) : 0).toFixed(2)}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
                            <div className="flex items-center justify-end sm:justify-start">
                              {pos.startedByUs ? (
                                <span className="bg-green/10 border border-green/30 text-green text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-lg flex items-center gap-1.5 shadow-sm">
                                  <CheckCircle2 size={11} /> Our Instance
                                </span>
                              ) : (
                                <span className="bg-amber/15 border border-amber/35 text-amber text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-lg flex items-center gap-1.5 shadow-sm">
                                  <Info size={11} /> Other Instance
                                </span>
                              )}
                            </div>

                            <div className="relative">
                              <BrandedSelect
                                aria-label={`Select strategy variant to adopt ${pos.symbol}`}
                                value={chosenStrategy}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setSelectedStrategy(prev => ({
                                    ...prev,
                                    [pos.symbol]: val
                                  }));
                                }}
                                disabled={isAdopting}
                                size="md"
                                className="w-full sm:w-44 min-h-[36px] bg-background text-[11px] font-black uppercase tracking-wider"
                              >
                                {strategyLabels.map((label) => (
                                  <option key={label} value={label}>{label}</option>
                                ))}
                              </BrandedSelect>
                            </div>

                            <motion.button
                              whileHover={{ scale: 1.01 }}
                              whileTap={{ scale: 0.98 }}
                              type="button"
                              onClick={() => handleAdopt(pos.symbol)}
                              disabled={isAdopting}
                              className={cn(
                                "px-4 py-2 rounded-xl text-[11px] font-black uppercase tracking-widest border transition-all cursor-pointer flex items-center justify-center gap-2",
                                pos.startedByUs
                                  ? "bg-green/10 border-green/30 text-green hover:bg-green/20"
                                  : "bg-accent/15 border-accent/35 text-accent hover:bg-accent/25"
                              )}
                            >
                              {isAdopting ? (
                                <>
                                  <Loader2 size={12} className="animate-spin" /> ADOPTING...
                                </>
                              ) : (
                                <>
                                  <ShieldCheck size={12} /> ADOPT & PROTECT
                                </>
                              )}
                            </motion.button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-border/20 pt-3">
                          <div className="flex flex-col gap-1.5">
                            <label htmlFor={`initial-sl-${pos.symbol}`} className="text-[8px] font-black text-dim uppercase tracking-wider cursor-pointer">Initial Stop Loss Price</label>
                            <div className="relative">
                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-dim/60 font-mono text-xs pointer-events-none">$</span>
                              <input
                                id={`initial-sl-${pos.symbol}`}
                                type="number"
                                step="any"
                                value={manualInitialSl[pos.symbol] || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setManualInitialSl(prev => ({ ...prev, [pos.symbol]: val }));
                                }}
                                disabled={isAdopting}
                                className="pl-7 pr-3 py-1.5 w-full font-mono text-xs bg-background/50 border border-border/50 text-text rounded-lg focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none transition-all"
                                placeholder="Enter Initial SL"
                              />
                            </div>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label htmlFor={`current-sl-${pos.symbol}`} className="text-[8px] font-black text-dim uppercase tracking-wider cursor-pointer">Current Stop Loss Price</label>
                            <div className="relative">
                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-dim/60 font-mono text-xs pointer-events-none">$</span>
                              <input
                                id={`current-sl-${pos.symbol}`}
                                type="number"
                                step="any"
                                value={manualCurrentSl[pos.symbol] || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setManualCurrentSl(prev => ({ ...prev, [pos.symbol]: val }));
                                }}
                                disabled={isAdopting}
                                className="pl-7 pr-3 py-1.5 w-full font-mono text-xs bg-background/50 border border-border/50 text-text rounded-lg focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none transition-all"
                                placeholder="Enter Current SL"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
      </SmoothCollapse>
    </motion.div>
  );
});
ReconciliationCenter.displayName = 'ReconciliationCenter';

export function DashboardView({ initialStrategy }) {
  const [selected, setSelected] = useState(initialStrategy || null)
  const resumingRef = useRef(false)
  const [cardViewMode, setCardViewMode] = useState(() => {
    return localStorage.getItem('dashboard_card_view_mode') || 'detailed';
  });

  const handleCardViewModeChange = (mode) => {
    setCardViewMode(mode);
    localStorage.setItem('dashboard_card_view_mode', mode);
  };
  const [globalMetricsExpanded, setGlobalMetricsExpanded] = useState(() => {
    return localStorage.getItem('global_metrics_expanded') === 'true';
  })

  const toggleGlobalMetricsExpanded = () => {
    const next = !globalMetricsExpanded;
    setGlobalMetricsExpanded(next);
    try {
      localStorage.setItem('global_metrics_expanded', String(next));
    } catch (e) {}
  };

  const [showTemporalRisk, setShowTemporalRisk] = useState(false)
  const [showSessionLogs, setShowSessionLogs] = useState(false)
  const [showMtfMatrix, setShowMtfMatrix] = useState(() => {
    try {
      return localStorage.getItem('dashboard_mtf_matrix_enabled') === 'true';
    } catch {
      return false;
    }
  });
  const toggleMtfMatrix = () => {
    setShowMtfMatrix((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dashboard_mtf_matrix_enabled', String(next));
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    setSelected(initialStrategy || null);
  }, [initialStrategy]);
  const [showConfig, setShowConfig] = useState(false)
  const [modalConfig, setModalConfig] = useState(null)
  const [showScanner, setShowScanner] = useState(false)
  const [isEditMode, setIsEditMode] = useState(false)
  const [selectedConfig, setSelectedConfig] = useState(null)
  const [editingVariantIndex, setEditingVariantIndex] = useState(null)
  const [confirmStop, setConfirmStop] = useState(false)
  const [sessionToDelete, setSessionToDelete] = useState(null)
  const [pausingMap, setPausingMap] = useState({})
  const [loading, setLoading] = useState(false)
  const [scannerFocusLabel, setScannerFocusLabel] = useState(null)
  const [periodicScope, setPeriodicScope] = useState('all')
  const [periodicTimeframe, setPeriodicTimeframe] = useState('7D')
  const [nowTick, setNowTick] = useState(() => Date.now())

  const selectedEngine = useSelectedEngine();
  const {
    sessionActive, sessionPaused, pausedStrategies, strategyGateStates, strategyId, balance, totalPnl, activePnl: storeActivePnl, realizedPnl: storeRealizedPnl, lastKnownPnl, totalRiskPct,
    totalSlUsed, totalEstPnlToRealize, activeTrades, alerts, config, setSessionActive,
    updateConfig, patchConfig,
    scannerResults, sessionList, sessionsLoading, statusLastSession, fetchSessions, wsStatus,
    updateStats, analytics, stats, lastUdsBalanceReason, lastUdsBalanceTs,
    variantScannerResults, variantStats, isThrottled, setThrottled, isEcoMode, entryCount, hitCount,
    healthEnabled, isSyncing, setSyncing, historyLoading, configSyncing, isAdaptiveTightened, apiStatus, effectivePeriodMs, isSyncingOnResume,
    fetchTradeHistory, fetchAnalytics, tradeHistory, sessionTradeHistory, sessionTradeHistoryId, tradeHistoryCounts, sessionTradeHistoryCounts,
    initialStatusLoaded, lastAuthoritativeUpdateTs, isEngineSwitching, viewMode
  } = useTradingStore(state => {
    const vm = state.viewMode || 'full';
    const redPct = getViewReductionPct(vm);
    const needScanner = redPct < 25;
    const needSessions = redPct < 50 || (!state.sessionActive && !state.statusLastSession);
    const needAnalytics = redPct < 50;
    const needTradeHist = redPct < 50 || vm === 'focused';
    const needSessTradeHist = redPct < 50;
    return {
      sessionActive: state.sessionActive,
      sessionPaused: state.sessionPaused,
      pausedStrategies: state.pausedStrategies || EMPTY_DASHBOARD_ARR,
      strategyGateStates: state.strategyGateStates || EMPTY_DASHBOARD_OBJ,
      strategyId: state.strategyId,
      balance: state.balance,
      totalPnl: state.totalPnl,
      activePnl: state.activePnl,
      realizedPnl: state.realizedPnl,
      lastKnownPnl: state.lastKnownPnl,
      totalRiskPct: state.totalRiskPct,
      totalSlUsed: state.totalSlUsed,
      totalEstPnlToRealize: state.totalEstPnlToRealize,
      activeTrades: state.activeTrades,
      config: state.config,
      setSessionActive: state.setSessionActive,
      updateConfig: state.updateConfig,
      patchConfig: state.patchConfig,
      scannerResults: needScanner ? (state.scannerResults || EMPTY_DASHBOARD_ARR) : EMPTY_DASHBOARD_ARR,
      alerts: state.alerts,
      updateStats: state.updateStats,
      sessionList: needSessions ? state.sessionList : EMPTY_DASHBOARD_ARR,
      sessionsLoading: state.sessionsLoading,
      statusLastSession: state.statusLastSession,
      fetchSessions: state.fetchSessions,
      wsStatus: state.wsStatus,
      variantScannerResults: needScanner ? (state.variantScannerResults || EMPTY_DASHBOARD_OBJ) : EMPTY_DASHBOARD_OBJ,
      variantStats: state.variantStats,
      isThrottled: state.isThrottled,
      setThrottled: state.setThrottled,
      isEcoMode: state.isEcoMode,
      entryCount: state.entryCount,
      hitCount: state.hitCount,
      healthEnabled: state.healthEnabled,
      isSyncing: state.isSyncing,
      setSyncing: state.setSyncing,
      historyLoading: state.historyLoading,
      configSyncing: state.configSyncing,
      isAdaptiveTightened: state.isAdaptiveTightened,
      apiStatus: state.apiStatus,
      analytics: needAnalytics ? state.analytics : null,
      stats: state.stats,
      lastUdsBalanceReason: state.lastUdsBalanceReason,
      lastUdsBalanceTs: state.lastUdsBalanceTs,
      effectivePeriodMs: state.effectivePeriodMs,
      isSyncingOnResume: state.isSyncingOnResume,
      fetchTradeHistory: state.fetchTradeHistory,
      fetchAnalytics: state.fetchAnalytics,
      tradeHistory: needTradeHist ? state.tradeHistory : EMPTY_DASHBOARD_ARR,
      sessionTradeHistory: needSessTradeHist ? state.sessionTradeHistory : EMPTY_DASHBOARD_ARR,
      sessionTradeHistoryId: state.sessionTradeHistoryId,
      tradeHistoryCounts: needTradeHist ? state.tradeHistoryCounts : null,
      sessionTradeHistoryCounts: needSessTradeHist ? state.sessionTradeHistoryCounts : null,
      initialStatusLoaded: state.initialStatusLoaded,
      lastAuthoritativeUpdateTs: state.lastAuthoritativeUpdateTs,
      isEngineSwitching: state.isEngineSwitching,
      viewMode: vm,
    };
  }, shallow)

  const simplified = isSimplifiedMode(viewMode);
  const reductionPct = getViewReductionPct(viewMode);
  const isBalancedOrCleaner = reductionPct >= 50;
  const isStreamlinedOrCleaner = reductionPct >= 25;
  const needsPeriodicHistory = !isBalancedOrCleaner || viewMode === 'focused';
  const needsTodaysPnl = !isBalancedOrCleaner || viewMode === 'focused';

  useEffect(() => {
    if (!needsTodaysPnl) return undefined;
    setNowTick(Date.now());
    const id = setInterval(() => setNowTick(Date.now()), 60000);
    return () => clearInterval(id);
  }, [needsTodaysPnl]);

  useEffect(() => {
    if (showConfig) {
      setModalConfig(selectedConfig || config);
    } else {
      setModalConfig(null);
    }
  }, [showConfig, selectedConfig, config]);

  const safeVariantStats = variantStats || {}
  const activeTradingMode = config?.trading_mode || (config?.paper_mode === false ? 'live' : 'paper');
  const isResuming = isThrottled || wsStatus !== 'live' || isSyncingOnResume;
  const showResumingFeedback = sessionActive && isResuming;
  const coldUnhydrated = !initialStatusLoaded && !lastAuthoritativeUpdateTs || isEngineSwitching;
  const effectiveTotalPnl = (safeNum(totalPnl) === 0 && sessionActive && (isResuming || (activeTrades || []).length > 0) && safeNum(lastKnownPnl?.totalPnl) !== 0)
    ? safeNum(lastKnownPnl?.totalPnl)
    : safeNum(totalPnl);
  const effectiveTotalRiskPct = (safeNum(totalRiskPct) === 0 && sessionActive && (isResuming || (activeTrades || []).length > 0) && safeNum(lastKnownPnl?.totalRiskPct) > 0)
    ? safeNum(lastKnownPnl?.totalRiskPct)
    : safeNum(totalRiskPct);
  const effectiveEstPnlToRealize = (safeNum(totalEstPnlToRealize) === 0 && sessionActive && (isResuming || (activeTrades || []).length > 0) && safeNum(lastKnownPnl?.totalEstPnlToRealize) !== 0)
    ? safeNum(lastKnownPnl?.totalEstPnlToRealize)
    : safeNum(totalEstPnlToRealize);

  const currentStrategy = useMemo(() => ({
    sessionActive, sessionPaused, strategyId, totalPnl: effectiveTotalPnl, totalRiskPct: effectiveTotalRiskPct, totalSlUsed, totalEstPnlToRealize: effectiveEstPnlToRealize, activeTrades, entryCount, hitCount,
    strategy_label: config?.strategy_label || 'Momentum Strategy'
  }), [sessionActive, sessionPaused, strategyId, effectiveTotalPnl, effectiveTotalRiskPct, totalSlUsed, effectiveEstPnlToRealize, activeTrades, entryCount, hitCount, config?.strategy_label])

  const validTradeHistory = useMemo(() => {
    if (!needsPeriodicHistory) return EMPTY_DASHBOARD_ARR;
    const hist = tradeHistory || [];
    return hist.filter(t => isClosedValidTrade(t, activeTradingMode));
  }, [needsPeriodicHistory, tradeHistory, activeTradingMode]);

  const { lastSession, lastTrade } = useMemo(() => {
    // BOLT OPTIMIZATION: Use O(N) single-pass lookup to find the most recent session instead of sorting,
    // avoiding O(N log N) sorting overhead and array allocations.
    let ls = null;
    if (sessionList && sessionList.length > 0) {
      let maxTime = -Infinity;
      for (let i = 0; i < sessionList.length; i++) {
        const s = sessionList[i];
        if (!s) continue;
        const sTime = s.startTimeMs ?? (s.startTime ? new Date(s.startTime).getTime() : 0);
        if (sTime > maxTime) {
          maxTime = sTime;
          ls = s;
        }
      }
    }
    if (!ls && statusLastSession) {
      ls = statusLastSession;
    }
    const lt = validTradeHistory.length > 0 ? validTradeHistory[0] : null;
    return { lastSession: ls, lastTrade: lt };
  }, [sessionList, statusLastSession, validTradeHistory]);

  const effectivePeriodicSessionId = strategyId || lastSession?.id || null;

  const sessionScopedHistory = useMemo(() => {
    if (isBalancedOrCleaner || !strategyId) return EMPTY_DASHBOARD_ARR;
    if (sessionTradeHistoryId === strategyId) {
      return (sessionTradeHistory || []).filter(t => isClosedValidTrade(t, activeTradingMode));
    }
    return validTradeHistory.filter(t => (t.sessionId || t.session_id) === strategyId);
  }, [isBalancedOrCleaner, strategyId, sessionTradeHistoryId, sessionTradeHistory, validTradeHistory, activeTradingMode]);

  const periodicTradeHistory = useMemo(() => {
    if (isBalancedOrCleaner) return EMPTY_DASHBOARD_ARR;
    if (periodicScope === 'session' && effectivePeriodicSessionId) {
      if (sessionTradeHistoryId === effectivePeriodicSessionId) {
        return sessionTradeHistory || [];
      }
      return validTradeHistory.filter(t => (t.sessionId || t.session_id) === effectivePeriodicSessionId);
    }
    return validTradeHistory;
  }, [isBalancedOrCleaner, periodicScope, effectivePeriodicSessionId, sessionTradeHistoryId, sessionTradeHistory, validTradeHistory]);

  // BOLT OPTIMIZATION: Loop-fused single-pass traversal (no intermediate array allocations)
  const { netFunding, netComm, lastFundingFee, lastRealizedFee } = useMemo(() => {
    if (isBalancedOrCleaner) {
      return { netFunding: 0, netComm: 0, lastFundingFee: null, lastRealizedFee: null };
    }
    let feeSum = stats?.totalRealizedFee || 0;
    let fundingSum = stats?.totalFundingFee || 0;
    let lastFunding = null;
    let lastFee = null;

    const hist = validTradeHistory;
    for (let i = 0; i < hist.length; i++) {
      const rf = Number(hist[i].realized_fee) || 0;
      const ff = Number(hist[i].funding_fee) || 0;
      if (rf !== 0 && lastFee === null) lastFee = rf;
      if (ff !== 0 && lastFunding === null) lastFunding = ff;
      if (stats?.totalFundingFee === undefined) fundingSum += ff;
      if (stats?.totalRealizedFee === undefined) feeSum += rf;
    }

    const active = activeTrades || [];
    for (let i = 0; i < active.length; i++) {
      const rf = Number(active[i].realized_fee) || 0;
      const ff = Number(active[i].funding_fee) || 0;
      if (rf !== 0 && lastFee === null) lastFee = rf;
      if (ff !== 0 && lastFunding === null) lastFunding = ff;
      if (stats?.totalFundingFee === undefined) fundingSum += ff;
      if (stats?.totalRealizedFee === undefined) feeSum += rf;
    }

    return { netFunding: fundingSum, netComm: feeSum, lastFundingFee: lastFunding, lastRealizedFee: lastFee };
  }, [isBalancedOrCleaner, stats?.totalFundingFee, stats?.totalRealizedFee, validTradeHistory, activeTrades]);

  const stratMetricsMap = useMemo(() => {
    if (isBalancedOrCleaner && !selected) return EMPTY_DASHBOARD_MAP;
    const history = strategyId ? sessionScopedHistory : validTradeHistory;
    const grouped = new Map();

    const baseLabel = config?.strategy_label || 'Momentum Strategy';
    const enabledVariantLabels = new Set(
      (config?.strategy_variants || []).filter(v => v && v.enabled !== false).map(v => v.strategy_label).filter(Boolean)
    );
    for (let i = 0; i < history.length; i++) {
      const t = history[i];
      const label = normalizeStrategyLabel(t.strategy_label || t.strategyLabel, baseLabel, enabledVariantLabels);
      if (!grouped.has(label)) {
        grouped.set(label, []);
      }
      grouped.get(label).push(t);
    }

    const storeBal = balance;
    const storeTotalPnl = effectiveTotalPnl || 0;
    const startingBal = activeTradingMode === 'paper'
      ? (config?.paper_starting_balance || 10000)
      : (activeTradingMode === 'testnet'
          ? (config?.testnet_starting_balance && config?.testnet_starting_balance !== 10000
              ? config.testnet_starting_balance
              : (storeBal ? Math.max(1, storeBal - storeTotalPnl) : 10000))
          : (config?.live_starting_balance && config?.live_starting_balance !== 10000
              ? config.live_starting_balance
              : (storeBal ? Math.max(1, storeBal - storeTotalPnl) : 10000)));

    const map = new Map();
    for (const [label, trades] of grouped.entries()) {
      map.set(label, calculatePerformanceMetrics(trades, startingBal));
    }

    return map;
  }, [isBalancedOrCleaner, selected, strategyId, sessionScopedHistory, validTradeHistory, activeTradingMode, config, balance, effectiveTotalPnl]);

  const { activePnlMap, activeRiskMap, activeEstPnlToRealizeMap, activeTradeCountsMap, totalActivePnl, peakActivePnl, minActivePnl, oldestActiveEntryTs, latestActiveUpdateTs, maxRR } = useMemo(() => {
    const strategyLabel = currentStrategy.strategy_label;
    const pnlMap = { [strategyLabel]: 0 };
    const riskMap = { [strategyLabel]: 0 };
    const estPnlMap = { [strategyLabel]: 0 };
    const countMap = { [strategyLabel]: 0 };

    const variants = (config?.strategy_variants || []).filter(Boolean);
    const enabledVariantLabels = new Set();
    for (let i = 0; i < variants.length; i++) {
      const label = variants[i].strategy_label || 'Variant';
      if (variants[i].enabled !== false && variants[i].strategy_label) {
        enabledVariantLabels.add(variants[i].strategy_label);
      }
      pnlMap[label] = 0;
      riskMap[label] = 0;
      estPnlMap[label] = 0;
      countMap[label] = 0;
    }

    let maxRrAchieved = 0;
    let peakActivePnlSum = 0;
    let minActivePnlSum = 0;
    let oldestEntryTs = Infinity;
    let latestUpdateTs = 0;
    // BOLT OPTIMIZATION: Accumulate totalActivePnl in-loop to eliminate Object.values(pnlMap) array allocation and second pass
    let totPnl = 0;

    const trades = activeTrades || [];
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (t) {
        const tradeLabel = normalizeStrategyLabel(t.strategy_label || t.strategyLabel, strategyLabel, enabledVariantLabels);
        if (pnlMap[tradeLabel] === undefined) {
          pnlMap[tradeLabel] = 0;
          riskMap[tradeLabel] = 0;
          estPnlMap[tradeLabel] = 0;
          countMap[tradeLabel] = 0;
        }
        const label = tradeLabel;
        const pnlVal = safeNum(t.pnl);
        pnlMap[label] += pnlVal;
        estPnlMap[label] += safeNum(t.est_pnl_to_realize);
        countMap[label]++;
        totPnl += pnlVal;

        // Calculate risk in USDT to convert R multiples to dollar amounts if max_pnl is not directly present
        const riskUsdt = safeNum(t.risk_usdt || t.initial_risk_usdt) ||
          (t.entry_price && t.qty && t.initial_sl ? Math.abs(t.entry_price - t.initial_sl) * t.qty : 0);
        riskMap[label] += riskUsdt;

        const peakRr = Number(t.max_rr ?? t.max_rr_achieved ?? t.rr ?? 0);
        const minRr = Number(t.min_rr_achieved ?? t.min_rr ?? t.rr ?? 0);

        const tradePeakPnl = riskUsdt > 0 && peakRr > 0 ? Math.max(pnlVal, peakRr * riskUsdt) : Math.max(pnlVal, 0);
        const tradeMinPnl = riskUsdt > 0 && minRr < 0 ? Math.min(pnlVal, minRr * riskUsdt) : Math.min(pnlVal, 0);

        peakActivePnlSum += tradePeakPnl;
        minActivePnlSum += tradeMinPnl;

        if (peakRr > maxRrAchieved) {
          maxRrAchieved = peakRr;
        }

        const entryTs = t.entry_ts_ms || (t.entry_ts ? new Date(t.entry_ts).getTime() : 0) || (t.createdAt ? new Date(t.createdAt).getTime() : 0);
        if (entryTs > 0 && entryTs < oldestEntryTs) {
          oldestEntryTs = entryTs;
        }

        const updateTs = t.exit_ts_ms || (t.updated_at ? new Date(t.updated_at).getTime() : 0) || entryTs;
        if (updateTs > latestUpdateTs) {
          latestUpdateTs = updateTs;
        }
      }
    }

    const cachedTotalActive = safeNum(storeActivePnl) || safeNum(lastKnownPnl?.activePnl);
    if (totPnl === 0 && sessionActive && (isResuming || trades.length > 0) && cachedTotalActive !== 0) {
      totPnl = cachedTotalActive;
    }
    if (maxRrAchieved === 0 && sessionActive && (isResuming || trades.length > 0) && safeNum(lastKnownPnl?.maxRr) > 0) {
      maxRrAchieved = safeNum(lastKnownPnl?.maxRr);
    }
    if (peakActivePnlSum === 0 && totPnl > 0) {
      peakActivePnlSum = totPnl;
    }
    if (minActivePnlSum === 0 && totPnl < 0) {
      minActivePnlSum = totPnl;
    }

    const cachedTrades = lastKnownPnl?.trades || {};
    const isSingleStrategy = variants.length === 0;
    const hasMomentumAlias = strategyLabel !== 'Momentum Strategy' && !enabledVariantLabels.has('Momentum Strategy');
    let restoredAnyLabelPnl = false;
    for (const label of Object.keys(pnlMap)) {
      const isBase = label === strategyLabel;
      if (pnlMap[label] === 0 && sessionActive && (countMap[label] > 0 || isResuming)) {
        const cachedVarActive = firstNonZero(
          safeVariantStats[label]?.activePnl,
          safeVariantStats[label]?.unrealizedPnl,
          lastKnownPnl?.variants?.[label]?.activePnl,
          isBase && hasMomentumAlias ? safeVariantStats['Momentum Strategy']?.activePnl : 0,
          isBase && hasMomentumAlias ? safeVariantStats['Momentum Strategy']?.unrealizedPnl : 0,
          isBase && hasMomentumAlias ? lastKnownPnl?.variants?.['Momentum Strategy']?.activePnl : 0
        );
        if (cachedVarActive !== 0) {
          pnlMap[label] = cachedVarActive;
          restoredAnyLabelPnl = true;
        } else if (trades.length > 0) {
          let labelTradeSum = 0;
          for (let i = 0; i < trades.length; i++) {
            const tr = trades[i];
            if (normalizeStrategyLabel(tr?.strategy_label || tr?.strategyLabel, strategyLabel, enabledVariantLabels) === label) {
              const cachedTr = (tr.id && cachedTrades[tr.id]) || (tr.symbol && cachedTrades[tr.symbol]);
              labelTradeSum += safeNum(cachedTr?.pnl);
            }
          }
          if (labelTradeSum !== 0) {
            pnlMap[label] = labelTradeSum;
            restoredAnyLabelPnl = true;
          }
        }
      }

      if (estPnlMap[label] === 0 && sessionActive && (countMap[label] > 0 || isResuming)) {
        const vs = safeVariantStats[label];
        const cachedVar = lastKnownPnl?.variants?.[label];
        const aliasVs = isBase && hasMomentumAlias ? safeVariantStats['Momentum Strategy'] : null;
        const aliasCachedVar = isBase && hasMomentumAlias ? lastKnownPnl?.variants?.['Momentum Strategy'] : null;
        const directActiveEst = firstNonZero(vs?.activeEstPnl, aliasVs?.activeEstPnl);
        if (directActiveEst !== 0) {
          estPnlMap[label] = directActiveEst;
        } else if (vs?.totalEstPnlToRealize !== undefined && vs?.totalEstPnlToRealize !== null && vs?.realizedPnl !== undefined && vs?.realizedPnl !== null) {
          const derivedVarEst = safeNum(vs.totalEstPnlToRealize) - safeNum(vs.realizedPnl);
          if (derivedVarEst !== 0) estPnlMap[label] = derivedVarEst;
        } else if (firstNonZero(cachedVar?.activeEstPnl, aliasCachedVar?.activeEstPnl) !== 0) {
          estPnlMap[label] = firstNonZero(cachedVar?.activeEstPnl, aliasCachedVar?.activeEstPnl);
        } else if (trades.length > 0) {
          let labelEstSum = 0;
          for (let i = 0; i < trades.length; i++) {
            const tr = trades[i];
            if (normalizeStrategyLabel(tr?.strategy_label || tr?.strategyLabel, strategyLabel, enabledVariantLabels) === label) {
              const cachedTr = (tr.id && cachedTrades[tr.id]) || (tr.symbol && cachedTrades[tr.symbol]);
              labelEstSum += safeNum(cachedTr?.est_pnl_to_realize);
            }
          }
          if (labelEstSum !== 0) estPnlMap[label] = labelEstSum;
        }
        if (estPnlMap[label] === 0 && isSingleStrategy && label === strategyLabel) {
          const globalEstTotal = firstNonZero(totalEstPnlToRealize, lastKnownPnl?.totalEstPnlToRealize);
          const globalRealized = firstNonZero(storeRealizedPnl, lastKnownPnl?.realizedPnl);
          const derivedGlobalActiveEst = globalEstTotal - globalRealized;
          if (globalEstTotal !== 0 && derivedGlobalActiveEst !== 0) {
            estPnlMap[label] = derivedGlobalActiveEst;
          }
        }
      }
    }

    if (restoredAnyLabelPnl) {
      let recomputedTotal = 0;
      for (const label of Object.keys(pnlMap)) {
        recomputedTotal += safeNum(pnlMap[label]);
      }
      totPnl = recomputedTotal;
      if (peakActivePnlSum === 0 && totPnl > 0) {
        peakActivePnlSum = totPnl;
      } else if (totPnl > peakActivePnlSum) {
        peakActivePnlSum = totPnl;
      }
      if (minActivePnlSum === 0 && totPnl < 0) {
        minActivePnlSum = totPnl;
      } else if (totPnl < minActivePnlSum) {
        minActivePnlSum = totPnl;
      }
    } else if (totPnl === 0 && sessionActive && (isResuming || trades.length > 0) && cachedTotalActive !== 0) {
      totPnl = cachedTotalActive;
    }

    if (maxRrAchieved === 0 && sessionActive && (isResuming || trades.length > 0) && safeNum(lastKnownPnl?.maxRr) > 0) {
      maxRrAchieved = safeNum(lastKnownPnl?.maxRr);
    }

    return {
      activePnlMap: pnlMap,
      activeRiskMap: riskMap,
      activeEstPnlToRealizeMap: estPnlMap,
      activeTradeCountsMap: countMap,
      totalActivePnl: totPnl,
      peakActivePnl: peakActivePnlSum,
      minActivePnl: minActivePnlSum,
      oldestActiveEntryTs: oldestEntryTs !== Infinity ? oldestEntryTs : null,
      latestActiveUpdateTs: latestUpdateTs > 0 ? latestUpdateTs : null,
      maxRR: maxRrAchieved
    };
  }, [activeTrades, currentStrategy.strategy_label, config.strategy_variants, sessionActive, isResuming, storeActivePnl, lastKnownPnl, safeVariantStats, totalEstPnlToRealize, storeRealizedPnl]);

  const { todaysPnl, todaysPnlPct } = useMemo(() => {
    if (!needsTodaysPnl) return { todaysPnl: 0, todaysPnlPct: 0 };
    const now = new Date(nowTick);
    const startOfDayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    let closedTodayPnl = 0;
    const history = validTradeHistory;
    for (let i = 0; i < history.length; i++) {
      const t = history[i];
      if (!t) continue;
      const exitTs = t.exit_ts_ms ?? (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
      if (exitTs >= startOfDayMs) {
        closedTodayPnl += Number(t.pnl || 0);
      }
    }

    const netTodayPnl = closedTodayPnl + (totalActivePnl || 0);
    const startOfDayBalance = balance - netTodayPnl;
    const pct = startOfDayBalance > 0 ? (netTodayPnl / startOfDayBalance) * 100 : 0;

    return { todaysPnl: netTodayPnl, todaysPnlPct: pct };
  }, [needsTodaysPnl, validTradeHistory, totalActivePnl, balance, nowTick]);

  const pendingScannerTriggers = useMemo(() => {
    if (isStreamlinedOrCleaner) return 0;
    let count = 0;
    const variantKeys = Object.keys(variantScannerResults || {});
    const seenSymbols = new Set();
    const thresh = config.scan_pct_threshold || 2;

    for (const key of variantKeys) {
      const opps = variantScannerResults[key] || [];
      for (const o of opps) {
        if (o && !seenSymbols.has(o.symbol) && Math.abs(o.pct || 0) >= thresh) {
          seenSymbols.add(o.symbol);
          count++;
        }
      }
    }

    return count;
  }, [isStreamlinedOrCleaner, variantScannerResults, config.scan_pct_threshold]);

  const monitoredSymbolsSet = useMemo(() => {
    if (simplified) return EMPTY_DASHBOARD_SET;
    const set = new Set();
    (config.single_symbol_configs || []).forEach(sc => {
      if (sc.enabled) set.add(sc.symbol);
    });
    return set;
  }, [simplified, config.single_symbol_configs]);

  useEffect(() => {
    let timer;
    if (confirmStop) {
      timer = setTimeout(() => setConfirmStop(false), 3000);
    }
    return () => clearTimeout(timer);
  }, [confirmStop]);

  useEffect(() => {
    // Legacy support for scanner-only focus if not handled by hook
    if (showScanner) {
       useTradingStore.getState().registerInterest('scanner');
       return () => useTradingStore.getState().unregisterInterest('scanner');
    }
  }, [showScanner]);

  useEffect(() => {
    const toggleScanner = () => setShowScanner(prev => !prev);
    window.addEventListener('toggle-scanner', toggleScanner);
    return () => window.removeEventListener('toggle-scanner', toggleScanner);
  }, []);

  useEffect(() => {
    // Avoid firing duplicate HTTP bursts while switchEngine() already owns the transition fetches
    // Skip unused session/analytics fetches in 50%–95% modes until the user needs them
    if (!useTradingStore.getState().isEngineSwitching) {
      if ((!isBalancedOrCleaner || (!sessionActive && !statusLastSession)) && typeof fetchSessions === 'function') {
        fetchSessions();
      }
      if (!isBalancedOrCleaner && typeof fetchAnalytics === 'function') {
        fetchAnalytics();
      }
    }
  }, [fetchSessions, fetchAnalytics, config?.paper_mode, activeTradingMode, strategyId, isBalancedOrCleaner, sessionActive, statusLastSession]);

  const lastPeriodicFetchRef = React.useRef({ key: null, limit: 0 });
  const lastSessionSeedRef = React.useRef({ sid: null, limit: 0 });

  useEffect(() => {
    if (!needsPeriodicHistory || typeof fetchTradeHistory !== 'function') return;
    if (isBalancedOrCleaner && viewMode === 'focused') {
      const focusedKey = `${activeTradingMode}:focused-today`;
      if (lastPeriodicFetchRef.current.key !== focusedKey) {
        lastPeriodicFetchRef.current = { key: focusedKey, limit: 100 };
        fetchTradeHistory('all', 100);
      }
      return;
    }
    const isSessionScope = periodicScope === 'session' && effectivePeriodicSessionId;
    const targetSid = isSessionScope ? effectivePeriodicSessionId : 'all';
    const knownCounts = isSessionScope
      ? (sessionTradeHistoryId === effectivePeriodicSessionId ? sessionTradeHistoryCounts : null)
      : tradeHistoryCounts;

    const { limit } = resolveAdaptivePeriodicLimit(periodicTimeframe, knownCounts);
    const fetchKey = `${activeTradingMode}:${targetSid}:${periodicTimeframe}`;

    if (lastPeriodicFetchRef.current.key !== fetchKey || limit > lastPeriodicFetchRef.current.limit) {
      lastPeriodicFetchRef.current = { key: fetchKey, limit };
      fetchTradeHistory(targetSid, limit);
    }

    if (!isSessionScope && effectivePeriodicSessionId) {
      const sessCounts = sessionTradeHistoryId === effectivePeriodicSessionId ? sessionTradeHistoryCounts : null;
      const { limit: sessLimit } = resolveAdaptivePeriodicLimit(periodicTimeframe, sessCounts);
      const alreadySyncedFromAll =
        sessionTradeHistoryId === effectivePeriodicSessionId &&
        (!sessCounts || (sessionTradeHistory?.length || 0) >= Math.min(sessLimit, Number(sessCounts.total || 0)));
      if (
        !alreadySyncedFromAll &&
        (lastSessionSeedRef.current.sid !== effectivePeriodicSessionId || sessLimit > lastSessionSeedRef.current.limit)
      ) {
        lastSessionSeedRef.current = { sid: effectivePeriodicSessionId, limit: sessLimit };
        fetchTradeHistory(effectivePeriodicSessionId, sessLimit);
      }
    }
  }, [needsPeriodicHistory, isBalancedOrCleaner, viewMode, fetchTradeHistory, activeTradingMode, effectivePeriodicSessionId, periodicTimeframe, periodicScope, tradeHistoryCounts, sessionTradeHistoryCounts, sessionTradeHistoryId, sessionTradeHistory?.length]);

  const handlePeriodicScopeChange = React.useCallback((nextScope) => {
    const normalizedScope = nextScope === 'session' && effectivePeriodicSessionId ? 'session' : 'all';
    setPeriodicScope(normalizedScope);
  }, [effectivePeriodicSessionId]);

  const handlePeriodicTimeframeChange = React.useCallback((nextTf) => {
    setPeriodicTimeframe(nextTf);
  }, []);

  const addAlert = useTradingStore(state => state.addAlert);

  const handleConfigSave = React.useCallback(async (newConfig) => {
    setLoading(true)
    setSyncing(true)
    useTradingStore.setState({ configSyncing: true }); // Enable global sync protection
    try {
      let finalConfig = newConfig;
      const wasPresetLoaded = newConfig._presetLoaded;
      const isMergedRootConfig = newConfig._isMergedRootConfig === true;
      delete newConfig._presetLoaded;
      delete newConfig._isMergedRootConfig;

      let activeVariantIndex = editingVariantIndex;

      if (isMergedRootConfig) {
        finalConfig = newConfig;
      } else if (activeVariantIndex !== null) {
        // Fallback merge when an unmerged single-variant payload is passed
        if (Array.isArray(newConfig.strategy_variants) && newConfig.strategy_variants.length > 0 && newConfig.strategy_label === config.strategy_label) {
          finalConfig = newConfig;
        } else {
          const variants = [...(config.strategy_variants || [])];
          // Strip out top-level strategy_variants from the edited variant config to avoid recursive nesting
          const variantClean = { ...newConfig };
          delete variantClean.strategy_variants;
          const vLabel = variantClean.strategy_label || variants[activeVariantIndex]?.strategy_label || `Variant ${activeVariantIndex + 1}`;
          variants[activeVariantIndex] = { ...variantClean, strategy_label: vLabel };
          finalConfig = { ...config, strategy_variants: variants };
        }
      } else {
        // When saving base strategy, ensure variants from newConfig or existing config are strictly preserved
        if (!Array.isArray(newConfig.strategy_variants) && Array.isArray(config.strategy_variants)) {
          finalConfig = { ...newConfig, strategy_variants: config.strategy_variants };
        }
      }

      const prevConfigSnapshot = config;
      const targetStrategyId = strategyId || lastSession?.id || (sessionActive ? 'default-session' : null);
      if (isEditMode && targetStrategyId) {
        await sessionAPI.update(targetStrategyId, finalConfig)
        updateConfig(finalConfig)
        addAlert({ level: 'success', title: 'Config Updated', message: 'Strategy parameters synchronized with the engine.' });
        try {
          const diffPayloads = computeStrategyConfigDiffs(prevConfigSnapshot, finalConfig, {
            mode: activeTradingMode || finalConfig.trading_mode || (finalConfig.paper_mode ? 'paper' : 'live'),
            source: 'config_modal',
          });
          for (let i = 0; i < diffPayloads.length; i++) {
            recordTimelineEvent(diffPayloads[i]);
          }
        } catch (_) {
          // Never block config save on timeline logging
        }
      } else {
        if (apiStatus?.isBanned) {
          addAlert({
            level: 'error',
            title: 'Action Blocked',
            message: 'Cannot start new trading sessions while an API ban or geo-restriction is active.'
          });
          return false;
        }
        if (selectedEngine) {
          finalConfig = { ...finalConfig, trading_mode: selectedEngine, paper_mode: selectedEngine === 'paper' };
        }
        const res = await sessionAPI.start(finalConfig, finalConfig.paper_mode)
        updateConfig(finalConfig)
        setSessionActive(true, res.data.strategyId || res.data.strategy_id || res.data.sessionId || 'default-session')
        addAlert({ level: 'success', title: 'Session Started', message: `Engine active with "${finalConfig.strategy_label}".` });
      }
      setShowConfig(false)
      setIsEditMode(false)
      setEditingVariantIndex(null)
      await fetchSessions()
      return true;
    } catch (e) {
      const isNetworkError = e?.message === 'Network Error' || e?.code === 'ERR_NETWORK';
      const msg = isNetworkError
        ? 'Network Error: Failed to reach backend. Check your internet or CORS settings.'
        : formatApiErrorMessage(e, 'Failed to save config');
      addAlert({ level: 'error', title: 'Action Failed', message: msg });
      return false;
    } finally {
      setLoading(false)
      setSyncing(false)
      useTradingStore.setState({ configSyncing: false });
    }
  }, [config, isEditMode, strategyId, editingVariantIndex, updateConfig, setSessionActive, addAlert, fetchSessions, setSyncing]);

  const togglePause = React.useCallback(async (strategyLabel) => {
    const key = strategyLabel || '__session__';
    if (pausingMap[key]) {
      console.log(`[Strategy Engine] Pause toggle already in flight for key: ${key}, ignoring duplicate trigger.`);
      return;
    }

    setPausingMap(prev => ({ ...prev, [key]: true }));
    console.log(`[Strategy Engine] Dispatching pause toggle request for strategy: ${key}`);

    try {
      const isTargetPaused = strategyLabel
        ? pausedStrategies.includes(strategyLabel)
        : sessionPaused;

      await sessionAPI.pause(!isTargetPaused, strategyLabel);

      const label = strategyLabel || 'Session';
      addAlert({
        level: 'info',
        title: isTargetPaused ? `${label} Resumed` : `${label} Paused`,
        message: isTargetPaused
          ? `Engine is now actively scanning for opportunities on ${label.toLowerCase()}.`
          : `Scanning and entry logic suspended for ${label.toLowerCase()}.`
      });
      console.log(`[Strategy Engine] Successfully toggled pause state for strategy: ${key}`);
    } catch (e) {
      console.error('[Strategy Engine] Pause toggle failed:', e);
      addAlert({ level: 'error', title: 'Action Failed', message: 'Could not toggle pause state.' });
    } finally {
      setPausingMap(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [sessionPaused, pausedStrategies, addAlert, pausingMap]);

  const handleResumeLast = React.useCallback(async () => {
    if (!lastSession || resumingRef.current) return;
    if (apiStatus?.isBanned || apiStatus?.isGeoBlocked) {
      addAlert({
        level: 'error',
        title: 'Action Blocked',
        message: 'Cannot resume sessions while an API ban or geo-restriction is active.'
      });
      return;
    }
    resumingRef.current = true;
    setLoading(true);
    setSyncing(true);
    try {
      const baseCfg = lastSession.config && typeof lastSession.config === 'object' ? lastSession.config : {};
      const resolvedPaperMode = lastSession.paperMode ?? lastSession.paper_mode ?? baseCfg.paper_mode ?? true;
      const resolvedTradingMode = baseCfg.trading_mode || lastSession.tradingMode || (resolvedPaperMode === false ? 'live' : 'paper');
      const resumeConfig = {
        ...baseCfg,
        trading_mode: resolvedTradingMode,
        paper_mode: resolvedTradingMode === 'paper',
      };
      const res = await sessionAPI.start(resumeConfig, resumeConfig.paper_mode, lastSession.id);
      setSessionActive(true, res.data?.strategyId || res.data?.strategy_id || res.data?.sessionId || lastSession.id);
      const label = baseCfg.strategy_label || lastSession.strategyLabel || 'Previous Session';
      addAlert({ level: 'success', title: 'Session Resumed', message: `Restored previous session "${label}".` });
    } catch (e) {
      const status = e?.response?.status;
      const errMsg = formatApiErrorMessage(e, 'Could not restore previous session state.');
      console.error('[Resume Last] Failed to restore session:', e);
      addAlert({ level: 'error', title: 'Resume Failed', message: errMsg });
      if (status === 409 && typeof useTradingStore.getState().sync === 'function') {
        useTradingStore.getState().sync();
      }
    } finally {
      resumingRef.current = false;
      setLoading(false);
      setSyncing(false);
    }
  }, [lastSession, apiStatus?.isBanned, apiStatus?.isGeoBlocked, setSessionActive, addAlert, setSyncing]);

  const handleStop = React.useCallback(async () => {
    setLoading(true)
    setSyncing(true)
    try {
      await sessionAPI.stop()
      setSessionActive(false, null)
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(engineStorageKey('config_draft'));
        sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
      }
      addAlert({ level: 'info', title: 'Session Terminated', message: 'Engine stopped.' });
      await fetchSessions()
    } catch (e) {
      addAlert({ level: 'error', title: 'Stop could not be confirmed', message: formatApiErrorMessage(e) });
      await fetchSessions()
    } finally {
      setLoading(false)
      setSyncing(false)
      setConfirmStop(false)
    }
  }, [setSessionActive, addAlert, fetchSessions, setSyncing]);

  const handleDeleteSession = React.useCallback(async () => {
    if (!sessionToDelete) return
    setLoading(true)
    setSyncing(true)
    try {
      await sessionAPI.delete(sessionToDelete)
      addAlert({
        level: 'success',
        title: 'Session Deleted',
        message: 'The session history has been permanently removed.'
      });
      await fetchSessions()
    } catch (e) {
      addAlert({
        level: 'error',
        title: 'Delete Failed',
        message: 'Could not remove session records from the database.'
      });
    } finally {
      setLoading(false)
      setSyncing(false)
      setSessionToDelete(null)
    }
  }, [sessionToDelete, addAlert, fetchSessions, setSyncing]);

  const handleOpenScanner = React.useCallback((label) => {
    setScannerFocusLabel(typeof label === 'string' ? label : null);
    setShowScanner(true);
  }, []);
  const handleEditPrimary = React.useCallback(() => {
    preloadConfigModal();
    setIsEditMode(true);
    setSelectedConfig(config);
    setModalConfig(config);
    setEditingVariantIndex(null);
    setShowConfig(true);
  }, [config]);

  useEffect(() => {
    const onOpenSettings = () => handleEditPrimary();
    window.addEventListener('open-strategy-settings', onOpenSettings);
    return () => window.removeEventListener('open-strategy-settings', onOpenSettings);
  }, [handleEditPrimary]);
  const handleSelectPrimary = React.useCallback(() => {
    navigateTo(`#/strategy/${encodeURIComponent(currentStrategy.strategy_label)}`);
  }, [currentStrategy.strategy_label]);

  const handleEditVariant = React.useCallback((label) => {
    const idx = config.strategy_variants?.findIndex(v => v.strategy_label === label);
    if (idx !== -1) {
      preloadConfigModal();
      const resolved = resolveStrategyConfig(config, config.strategy_variants[idx]);
      const variantConfig = {
        ...resolved,
        strategy_variants: Array.isArray(config.strategy_variants) ? config.strategy_variants : []
      };
      setIsEditMode(true);
      setSelectedConfig(variantConfig);
      setModalConfig(variantConfig);
      setEditingVariantIndex(idx);
      setShowConfig(true);
    }
  }, [config]);

  const handleSelectVariant = React.useCallback((label) => {
    navigateTo(`#/strategy/${encodeURIComponent(label)}`);
  }, []);

  const strategyData = useMemo(() => {
    if (!selected) return null;
    const activeVariants = (config?.strategy_variants || []).filter(v => v && v.enabled !== false);
    const activeVariantsCount = activeVariants.length;
    const hasMomentumVariant = activeVariants.some(v => v.strategy_label === 'Momentum Strategy');
    const isBaseSelected = selected === currentStrategy.strategy_label;
    const vStats = safeVariantStats[selected];
    const cachedVar = lastKnownPnl?.variants?.[selected];
    const aliasStats = isBaseSelected && selected !== 'Momentum Strategy' && !hasMomentumVariant ? safeVariantStats['Momentum Strategy'] : null;
    const aliasCachedVar = isBaseSelected && selected !== 'Momentum Strategy' && !hasMomentumVariant ? lastKnownPnl?.variants?.['Momentum Strategy'] : null;
    const stratMetric = stratMetricsMap.get(selected);
    const computedActivePnl = activePnlMap[selected] || 0;
    const effectiveActivePnl = computedActivePnl !== 0
      ? computedActivePnl
      : ((sessionActive && (isResuming || (activeTradeCountsMap[selected] || 0) > 0))
          ? firstNonZero(vStats?.activePnl, vStats?.unrealizedPnl, cachedVar?.activePnl, aliasStats?.activePnl, aliasCachedVar?.activePnl)
          : 0);
    const computedRiskUsdt = activeRiskMap[selected] || 0;
    const fallbackRiskPct = vStats?.totalRiskPct ?? (balance > 0 && computedRiskUsdt > 0 ? (computedRiskUsdt / balance) * 100 : (isBaseSelected && activeVariantsCount === 0 ? totalRiskPct : 0));
    const realizedFallback = stratMetric
      ? stratMetric.totalPnl
      : firstNonZero(vStats?.realizedPnl, cachedVar?.realizedPnl, aliasStats?.realizedPnl, aliasCachedVar?.realizedPnl);
    const computedTotalCandidate = stratMetric
      ? stratMetric.totalPnl + effectiveActivePnl
      : (isBaseSelected && activeVariantsCount === 0
          ? firstNonZero(currentStrategy.totalPnl, isResuming ? firstNonZero(cachedVar?.totalPnl, lastKnownPnl?.totalPnl) : 0, effectiveActivePnl)
          : firstNonZero(realizedFallback !== 0 ? realizedFallback + effectiveActivePnl : 0, cachedVar?.totalPnl, aliasCachedVar?.totalPnl, effectiveActivePnl));
    const rawVarTotal = vStats?.totalPnl;
    const fallbackTotalPnl = (rawVarTotal !== undefined && rawVarTotal !== null && (rawVarTotal !== 0 || computedTotalCandidate === 0))
      ? rawVarTotal
      : computedTotalCandidate;
    const fallbackEntryCount = vStats?.entryCount ?? (stratMetric ? (stratMetric.wins + stratMetric.losses) : (isBaseSelected && activeVariantsCount === 0 ? currentStrategy.entryCount : (activeTradeCountsMap[selected] || 0)));
    const fallbackHitCount = vStats?.hitCount ?? (stratMetric ? stratMetric.wins : (isBaseSelected && activeVariantsCount === 0 ? currentStrategy.hitCount : 0));

    const rawEstToRealize = vStats?.totalEstPnlToRealize;
    const computedEstFallback = firstNonZero(activeEstPnlToRealizeMap[selected], cachedVar?.totalEstPnlToRealize, aliasCachedVar?.totalEstPnlToRealize);
    const resolvedEstToRealize = (rawEstToRealize !== undefined && rawEstToRealize !== null && (safeNum(rawEstToRealize) !== 0 || computedEstFallback === 0))
      ? safeNum(rawEstToRealize)
      : computedEstFallback;

    return {
      ...currentStrategy,
      strategy_label: selected,
      ...vStats,
      totalPnl: fallbackTotalPnl,
      entryCount: fallbackEntryCount,
      hitCount: fallbackHitCount,
      totalRiskPct: fallbackRiskPct,
      activeTradeCount: activeTradeCountsMap[selected] || vStats?.activeTradeCount || 0,
      totalEstPnlToRealize: resolvedEstToRealize,
      activePnl: effectiveActivePnl
    };
  }, [selected, currentStrategy, safeVariantStats, lastKnownPnl, stratMetricsMap, config?.strategy_variants, activePnlMap, activeRiskMap, activeTradeCountsMap, activeEstPnlToRealizeMap, balance, totalRiskPct, sessionActive, isResuming]);

  const tradingMode = selectedEngine || config.trading_mode || (config.paper_mode ? 'paper' : 'live');

  const handleStrategyBack = () => {
    setSelected(null);
    goBack('#/');
  };

  const simplifiedStrategies = simplified && sessionActive ? (() => {
    const activeVariants = (config?.strategy_variants || []).filter(v => v && v.enabled !== false);
    const hasMomentumVariant = activeVariants.some(v => v.strategy_label === 'Momentum Strategy');
    const baseLabel = currentStrategy.strategy_label;
    const baseMetric = stratMetricsMap.get(baseLabel);
    const baseCachedVar = lastKnownPnl?.variants?.[baseLabel];
    const baseStats = safeVariantStats[baseLabel];
    const baseAliasStats = baseLabel !== 'Momentum Strategy' && !hasMomentumVariant ? safeVariantStats['Momentum Strategy'] : null;
    const baseAliasCached = baseLabel !== 'Momentum Strategy' && !hasMomentumVariant ? lastKnownPnl?.variants?.['Momentum Strategy'] : null;
    const baseActivePnl = (activePnlMap[baseLabel] || 0) !== 0
      ? (activePnlMap[baseLabel] || 0)
      : firstNonZero(baseStats?.activePnl, baseStats?.unrealizedPnl, baseCachedVar?.activePnl, baseAliasStats?.activePnl, baseAliasCached?.activePnl);
    const baseRealizedFallback = baseMetric
      ? baseMetric.totalPnl
      : firstNonZero(baseStats?.realizedPnl, baseCachedVar?.realizedPnl, baseAliasStats?.realizedPnl, baseAliasCached?.realizedPnl);
    const baseTotalCandidate = baseMetric
      ? baseMetric.totalPnl + baseActivePnl
      : firstNonZero(
          activeVariants.length === 0 ? currentStrategy.totalPnl : 0,
          baseRealizedFallback !== 0 ? baseRealizedFallback + baseActivePnl : 0,
          baseCachedVar?.totalPnl,
          baseAliasCached?.totalPnl,
          baseActivePnl
        );
    const baseTotal = (baseStats?.totalPnl !== undefined && baseStats?.totalPnl !== null && (safeNum(baseStats.totalPnl) !== 0 || baseTotalCandidate === 0))
      ? baseStats.totalPnl
      : baseTotalCandidate;
    const baseRiskUsd = activeRiskMap[baseLabel] || 0;
    const baseRiskPct = baseStats?.totalRiskPct ?? (balance > 0 && baseRiskUsd > 0 ? (baseRiskUsd / balance) * 100 : (activeVariants.length === 0 ? totalRiskPct : 0));

    const list = [{
      label: baseLabel,
      totalPnl: safeNum(baseTotal),
      activeTradeCount: activeTradeCountsMap[baseLabel] || 0,
      entryCount: baseStats?.entryCount ?? (baseMetric ? (baseMetric.wins + baseMetric.losses) : (activeVariants.length === 0 ? currentStrategy.entryCount : 0)),
      hitCount: baseStats?.hitCount ?? (baseMetric ? baseMetric.wins : (activeVariants.length === 0 ? currentStrategy.hitCount : 0)),
      riskPct: safeNum(baseRiskPct),
    }];

    for (let i = 0; i < activeVariants.length; i++) {
      const v = activeVariants[i];
      const label = v.strategy_label || `Variant ${i + 1}`;
      const m = stratMetricsMap.get(label);
      const cached = lastKnownPnl?.variants?.[label];
      const vStats = safeVariantStats[label];
      const vActivePnl = (activePnlMap[label] || 0) !== 0
        ? (activePnlMap[label] || 0)
        : firstNonZero(vStats?.activePnl, vStats?.unrealizedPnl, cached?.activePnl);
      const vRealizedFallback = m ? m.totalPnl : firstNonZero(vStats?.realizedPnl, cached?.realizedPnl);
      const vTotalCandidate = m
        ? m.totalPnl + vActivePnl
        : firstNonZero(vRealizedFallback !== 0 ? vRealizedFallback + vActivePnl : 0, cached?.totalPnl, vActivePnl);
      const vTotal = (vStats?.totalPnl !== undefined && vStats?.totalPnl !== null && (safeNum(vStats.totalPnl) !== 0 || vTotalCandidate === 0))
        ? vStats.totalPnl
        : vTotalCandidate;
      const vRiskUsd = activeRiskMap[label] || 0;
      const vRiskPct = vStats?.totalRiskPct ?? (balance > 0 && vRiskUsd > 0 ? (vRiskUsd / balance) * 100 : 0);
      list.push({
        label,
        totalPnl: safeNum(vTotal),
        activeTradeCount: activeTradeCountsMap[label] || 0,
        entryCount: vStats?.entryCount ?? (m ? (m.wins + m.losses) : (activeTradeCountsMap[label] || 0)),
        hitCount: vStats?.hitCount ?? (m ? m.wins : 0),
        riskPct: safeNum(vRiskPct),
      });
    }
    return list;
  })() : [];

  return (
    <div className="min-h-screen transition-colors duration-300 relative overflow-x-clip">
      <ConfirmationModal
        isOpen={confirmStop}
        onClose={() => setConfirmStop(false)}
        onConfirm={handleStop}
        title={selectedEngine ? `Stop ${selectedEngine === 'live' ? 'Live' : 'Paper'} session?` : "Terminate Trading Session?"}
        message="The engine will attempt to close its positions at market and stop."
        confirmText={selectedEngine ? `Stop ${selectedEngine === 'live' ? 'Live' : 'Paper'}` : "Terminate Everything"}
        loading={loading}
      />

      <ConfirmationModal
        isOpen={!!sessionToDelete}
        onClose={() => setSessionToDelete(null)}
        onConfirm={handleDeleteSession}
        title="Delete Session History?"
        message="This will permanently remove this session's records from your history. This action cannot be undone."
        confirmText="Delete Permanently"
        loading={loading}
      />

      <SmoothSwap contentKey={selected ? `strategy:${selected}` : 'overview'} duration={0.2} yOffset={0}>
      {selected ? (
        simplified ? (
          <SimplifiedStrategyDetail
            mode={viewMode}
            s={strategyData}
            onBack={handleStrategyBack}
            onEdit={strategyData?.strategy_label === config.strategy_label ? handleEditPrimary : () => handleEditVariant(strategyData?.strategy_label)}
            onPause={togglePause}
          />
        ) : (
        <Suspense fallback={<StrategyDetailSkeleton />}>
          <StrategyDetailView
            s={strategyData}
            onBack={handleStrategyBack}
            onEdit={strategyData?.strategy_label === config.strategy_label ? handleEditPrimary : () => handleEditVariant(strategyData?.strategy_label)}
            onEditMouseEnter={preloadConfigModal}
            onPause={togglePause}
            onOpenScanner={handleOpenScanner}
          />
        </Suspense>
        )
      ) : simplified ? (
        <SimplifiedDashboard
          mode={viewMode}
          balance={balance}
          totalPnl={effectiveTotalPnl}
          activePnl={totalActivePnl}
          todaysPnl={todaysPnl}
          totalRiskPct={totalRiskPct}
          sessionActive={sessionActive}
          sessionPaused={sessionPaused}
          pausedStrategies={pausedStrategies}
          activeTrades={activeTrades}
          strategies={simplifiedStrategies}
          config={config}
          lastSession={lastSession}
          tradingMode={tradingMode}
          selectedEngine={selectedEngine}
          loading={loading}
          coldUnhydrated={coldUnhydrated}
          apiStatus={apiStatus}
          onStartNew={() => { preloadConfigModal(); setIsEditMode(false); setSelectedConfig(null); setModalConfig(config); setEditingVariantIndex(null); setShowConfig(true); }}
          onResumeLast={handleResumeLast}
          onRequestStop={() => setConfirmStop(true)}
          onTogglePause={togglePause}
          onSelectStrategy={(label) => {
            if (label === config.strategy_label) handleSelectPrimary();
            else handleSelectVariant(label);
          }}
          onEditStrategy={(label) => {
            if (label === config.strategy_label) handleEditPrimary();
            else handleEditVariant(label);
          }}
        />
      ) : (
        <div className={cn(
          "max-w-[1600px] w-full min-w-0 overflow-x-clip mx-auto px-2 pt-1.5 sm:px-4 sm:pt-2.5 lg:px-5 lg:pt-2.5 transition-[padding] duration-300 ease-[var(--ease-glide)]",
          healthEnabled ? "pb-48 sm:pb-48 md:pb-48 lg:pb-16" : "pb-36 sm:pb-36 md:pb-36 lg:pb-16"
        )}>

        {/* Header Bar (hideMetricsNumbers avoids duplicating the 4 Global Metrics cards right below) */}
        <ViewHeader
          title="Overview"
          sticky={true}
          hideMetricsNumbers={true}
          hideAlertBar={true}
          mobileOneRow
        >
          <div className="flex items-center gap-1.5 flex-nowrap">
            {config.frequency_shaping_enabled && (
                  <div data-micro="25" className="hidden xl:flex items-center gap-1.5 h-7 px-1.5 text-[10px] font-bold text-accent/90 uppercase tracking-wider">
                    <Activity size={11} />
                    Frequency Guard
                  </div>
                )}

                {!isStreamlinedOrCleaner && (
                  <Tooltip content="Strategy Guide Book [G]">
                    <button
                      type="button"
                      data-testid="cockpit-guide-book-btn"
                      onClick={() => window.dispatchEvent(new CustomEvent('open-guide-book'))}
                      aria-label="Open Strategy Guide Book"
                      className="h-8 min-w-[32px] px-2.5 rounded-lg border bg-surface border-border/70 text-dim hover:text-accent hover:border-accent/40 transition-colors active:scale-95 inline-flex items-center justify-center gap-1.5 focus-visible:ring-2 focus-visible:ring-accent outline-none cursor-pointer whitespace-nowrap"
                    >
                      <BookOpen size={13} />
                      <span className="hidden md:inline text-[11px] font-semibold">Guide</span>
                    </button>
                  </Tooltip>
                )}

                {!isBalancedOrCleaner && (
                  <Tooltip content={isThrottled ? "Disable Eco Mode" : "Enable Eco Mode (Power Saver)"}>
                    <button
                      type="button"
                      onClick={() => setThrottled(!isThrottled)}
                      aria-label={isThrottled ? "Disable Eco Mode" : "Enable Eco Mode (Power Saver)"}
                      className={cn(
                        "h-8 min-w-[32px] px-2.5 rounded-lg border transition-colors active:scale-95 inline-flex items-center justify-center gap-1.5 focus-visible:ring-2 focus-visible:ring-accent outline-none cursor-pointer",
                        isThrottled
                          ? "bg-green/10 border-green/35 text-green"
                          : "bg-surface border-border/70 text-dim hover:text-accent hover:border-accent/40"
                      )}
                    >
                      <Leaf size={13} fill={isThrottled ? "currentColor" : "none"} />
                      <span className="hidden md:inline text-[11px] font-semibold">
                        {isThrottled ? "Eco Active" : "Eco Mode"}
                      </span>
                    </button>
                  </Tooltip>
                )}

                {sessionActive && (
                  <Tooltip content="Terminate Session (Close All Positions)">
                    <button
                      type="button"
                      onClick={() => setConfirmStop(true)}
                      disabled={loading}
                      className="h-8 w-8 inline-flex items-center justify-center bg-red/10 border border-red/25 text-red rounded-lg hover:bg-red/20 active:scale-90 transition-colors focus-visible:ring-2 focus-visible:ring-red outline-none cursor-pointer"
                      aria-label={selectedEngine ? `Stop ${selectedEngine === 'live' ? 'Live' : 'Paper'}` : "Terminate Session"}
                    >
                      <XCircle size={14} />
                    </button>
                  </Tooltip>
                )}
              </div>
            </ViewHeader>

        <div
          data-switch-alert-row
          className={cn(
            "flex items-center gap-2 mb-1.5 sm:mb-2 min-w-0 w-full empty:hidden",
            selectedEngine && "min-h-[30px]"
          )}
        >
          {selectedEngine && (
            <EngineSwitch running={sessionActive ? true : initialStatusLoaded ? false : null} />
          )}
          {!isStreamlinedOrCleaner && (
            <AlertLogBar className={selectedEngine ? "flex-1 min-w-0" : "w-full min-w-0"} />
          )}
        </div>

        {/* Unified Portfolio & Risk Limits Strip */}
        <div className="flex flex-col gap-1.5 mb-2">
          <div data-micro="50" className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 w-full">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <SectionLabel className="mb-0 flex items-center gap-1.5 whitespace-nowrap shrink-0">
                <Activity data-micro="25" size={13} className="text-accent shrink-0" /> {isStreamlinedOrCleaner ? 'Metrics' : 'Global Metrics'}
              </SectionLabel>
              {coldUnhydrated ? (
                <span className="sm:hidden inline-block h-3.5 w-28 rounded bg-border/35 animate-pulse" aria-hidden="true" />
              ) : (
                <span data-micro="25" className="sm:hidden text-[10px] font-mono tabular-nums text-dim truncate">
                  {(activeTrades || []).length}/{config.max_open_trades} Slots · Cap {Number(config.max_total_risk_pct || 5).toFixed(1)}%
                </span>
              )}
            </div>

            {/* Unified equal-height control track — hidden in 50% Balanced mode */}
            {!isBalancedOrCleaner && (
              <div
                role="group"
                aria-label="Global metrics and risk limits controls"
                className="grid grid-cols-2 sm:inline-flex items-stretch gap-1 p-0.5 bg-surface/90 border border-border/60 rounded-lg w-full sm:w-auto shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setShowTemporalRisk(!showTemporalRisk)}
                  aria-expanded={showTemporalRisk}
                  aria-controls="temporal-risk-grid"
                  aria-label={showTemporalRisk ? "Collapse Temporal Risk section" : "Expand Temporal Risk section"}
                  className={cn(
                    "h-7 sm:h-6 px-2 sm:px-2.5 rounded-md flex items-center justify-center gap-1.5 text-[11px] font-semibold transition-[background-color,border-color,color,box-shadow] duration-200 whitespace-nowrap min-w-0 shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none border",
                    showTemporalRisk
                      ? "bg-accent/15 border-accent/35 text-accent shadow-xs"
                      : "border-transparent text-dim hover:text-text hover:bg-background/60"
                  )}
                >
                  <ShieldCheck size={12} className="text-accent shrink-0" />
                  <span className="truncate">Risk Limits</span>
                  <span className="font-mono text-[10.5px] opacity-80 tabular-nums shrink-0">({config.max_open_trades})</span>
                  <ChevronDown size={12} className={cn("shrink-0 transition-transform duration-200", showTemporalRisk && "rotate-180")} />
                </button>
                <button
                  type="button"
                  onClick={toggleGlobalMetricsExpanded}
                  aria-expanded={globalMetricsExpanded}
                  aria-label={globalMetricsExpanded ? "Collapse secondary global metrics" : "Expand secondary global metrics"}
                  className={cn(
                    "h-7 sm:h-6 px-2 sm:px-2.5 rounded-md flex items-center justify-center gap-1.5 text-[11px] font-semibold transition-[background-color,border-color,color,box-shadow] duration-200 whitespace-nowrap min-w-0 shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none border",
                    globalMetricsExpanded
                      ? "bg-background/90 border-border/60 text-text shadow-xs"
                      : "border-transparent text-dim hover:text-text hover:bg-background/60"
                  )}
                >
                  <span>{globalMetricsExpanded ? "Compact" : "Expand"}</span>
                  <ChevronDown size={12} className={cn("shrink-0 transition-transform duration-200", globalMetricsExpanded && "rotate-180")} />
                </button>
              </div>
            )}
          </div>

          <div
            data-global-metrics-expanded={globalMetricsExpanded && !isBalancedOrCleaner ? 'true' : 'false'}
            className={cn(
              "grid auto-rows-fr items-stretch gap-1.5 sm:gap-2.5",
              globalMetricsExpanded && !isBalancedOrCleaner ? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4" : "grid-cols-2 md:grid-cols-4"
            )}
          >
            <StatCard
              compact={!globalMetricsExpanded || isBalancedOrCleaner}
              wrapSubValue={globalMetricsExpanded}
              label={isStreamlinedOrCleaner ? "Balance" : "Account Balance"}
              value={`$${balance.toLocaleString()}`}
              valueLoading={coldUnhydrated}
              subValueLoading={coldUnhydrated && globalMetricsExpanded}
              tooltipText={(() => {
                const tradingMode = config?.trading_mode || (config?.paper_mode ? 'paper' : 'live');
                const startBal = tradingMode === 'paper'
                  ? (config?.paper_starting_balance || 10000)
                  : (tradingMode === 'testnet'
                      ? (config?.testnet_starting_balance && config.testnet_starting_balance !== 10000 ? config.testnet_starting_balance : Math.max(1, balance - totalPnl))
                      : (config?.live_starting_balance && config.live_starting_balance !== 10000 ? config.live_starting_balance : Math.max(1, balance - totalPnl)));
                const fundPct = balance > 0 ? (Math.abs(netFunding) / balance) * 100 : 0;
                const commPct = balance > 0 ? (Math.abs(netComm) / balance) * 100 : 0;
                const tradeTs = lastTrade?.exit_ts_ms || (lastTrade?.exit_ts ? new Date(lastTrade.exit_ts).getTime() : 0);
                const tradeTimeStr = tradeTs ? `Last Trade: ${formatTimeAgo(tradeTs)}` : 'No closed trades';
                const syncTimeStr = lastUdsBalanceTs ? `Balance Sync: ${formatTimeAgo(lastUdsBalanceTs)}` : 'Sync: Live';
                const reasonText = lastUdsBalanceReason ? `Source: ${lastUdsBalanceReason}` : 'Real-time Stream';
                return `Available Funds: $${balance.toLocaleString()} | Starting: $${startBal.toLocaleString()} | Net Funding: ${fmtUSD(-netFunding)} (${fundPct.toFixed(2)}%) | Fees: ${fmtUSD(-netComm)} (${commPct.toFixed(2)}%) | ${tradeTimeStr} | ${syncTimeStr} (${reasonText})`;
              })()}
              ariaLabel={(() => {
                if (!lastTrade) return `Account Balance: $${balance.toLocaleString()}`;
                const prevBalance = balance - (lastTrade.pnl || 0);
                const balPctChange = prevBalance > 0 ? ((lastTrade.pnl || 0) / prevBalance) * 100 : 0;
                const tradeTs = lastTrade?.exit_ts_ms || (lastTrade?.exit_ts ? new Date(lastTrade.exit_ts).getTime() : 0);
                const tradeTimeAgo = tradeTs ? formatTimeAgo(tradeTs) : '';
                return `Account Balance: $${balance.toLocaleString()}. Last trade closed ${tradeTimeAgo} with PnL ${Number(lastTrade.pnl || 0) >= 0 ? 'plus' : 'minus'} $${Math.abs(lastTrade.pnl || 0).toFixed(2)} (${Math.abs(balPctChange || 0).toFixed(2)}%).`;
              })()}
              subValue={globalMetricsExpanded ? (() => {
                const tradingMode = config?.trading_mode || (config?.paper_mode ? 'paper' : 'live');
                const startBal = tradingMode === 'paper'
                  ? (config?.paper_starting_balance || 10000)
                  : (tradingMode === 'testnet'
                      ? (config?.testnet_starting_balance && config.testnet_starting_balance !== 10000 ? config.testnet_starting_balance : Math.max(1, balance - totalPnl))
                      : (config?.live_starting_balance && config.live_starting_balance !== 10000 ? config.live_starting_balance : Math.max(1, balance - totalPnl)));
                const prevBalance = lastTrade ? balance - (lastTrade.pnl || 0) : balance;
                const balPctChange = prevBalance > 0 && lastTrade ? ((lastTrade.pnl || 0) / prevBalance) * 100 : 0;
                const fundPct = balance > 0 ? (Math.abs(netFunding) / balance) * 100 : 0;
                const commPct = balance > 0 ? (Math.abs(netComm) / balance) * 100 : 0;
                const tradeTs = lastTrade?.exit_ts_ms || (lastTrade?.exit_ts ? new Date(lastTrade.exit_ts).getTime() : 0) || (lastTrade?.updated_at ? new Date(lastTrade.updated_at).getTime() : 0) || (lastTrade?.entry_ts ? new Date(lastTrade.entry_ts).getTime() : 0);
                const tradeTimeAgo = tradeTs ? formatTimeAgo(tradeTs) : null;
                const udsTimeAgo = lastUdsBalanceTs ? formatTimeAgo(lastUdsBalanceTs) : null;

                return (
                  <div className="flex flex-col gap-1 pt-1.5 mt-1 border-t border-border/35 text-[10px] font-mono tabular-nums">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 min-h-[16px]">
                      <span className="text-dim">Last Trade</span>
                      {lastTrade ? (
                        <span className="inline-flex items-center gap-1 flex-wrap justify-end">
                          {Number(lastTrade.pnl || 0) >= 0 ? <TrendingUp size={10} className="text-green shrink-0" /> : <TrendingDown size={10} className="text-red shrink-0" />}
                          <span className={cn("font-semibold", pnlClass(lastTrade.pnl))}>
                            {fmtUSD(lastTrade.pnl)} ({balPctChange >= 0 ? '+' : ''}{Number(balPctChange).toFixed(2)}%)
                          </span>
                          {tradeTimeAgo && <span className="text-dim text-[9px]">· {tradeTimeAgo}</span>}
                        </span>
                      ) : (
                        <span className="text-dim/70 font-semibold">—</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 min-h-[16px]">
                      <span className="text-dim">Starting</span>
                      <span className="text-text/90 font-semibold">${startBal.toLocaleString()}</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 min-h-[16px]">
                      <span className="text-dim">Funding</span>
                      <span className={netFunding > 0 ? "text-red/90 font-semibold" : "text-green/90 font-semibold"}>
                        {fmtUSD(-netFunding)} ({fundPct.toFixed(2)}%)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 min-h-[16px]">
                      <span className="text-dim">Fees</span>
                      <span className="text-red/90 font-semibold">
                        {fmtUSD(-netComm)} ({commPct.toFixed(2)}%)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 min-h-[16px]">
                      <span className="text-dim">Sync</span>
                      <span className="text-accent font-semibold">
                        {lastUdsBalanceReason || 'STREAM'}{udsTimeAgo ? ` (${udsTimeAgo})` : ''}
                      </span>
                    </div>
                  </div>
                );
              })() : null}
            />
            <StatCard
              compact={!globalMetricsExpanded || isBalancedOrCleaner}
              wrapSubValue={globalMetricsExpanded}
              label={isStreamlinedOrCleaner ? "Open P&L" : "Active P&L"}
              value={isBalancedOrCleaner ? fmtUSD(totalActivePnl) : `${fmtUSD(totalActivePnl)} (${(() => {
                const activePct = balance > 0 ? (totalActivePnl / balance) * 100 : 0;
                return `${activePct >= 0 ? '+' : ''}${activePct.toFixed(2)}%`;
              })()})`}
              valueLoading={coldUnhydrated}
              subValueLoading={coldUnhydrated && globalMetricsExpanded}
              color={pnlClass(totalActivePnl)}
              subValue={globalMetricsExpanded ? (() => {
                const modeLabel = config?.trading_mode ? (config.trading_mode === 'paper' ? 'Paper' : config.trading_mode === 'testnet' ? 'Testnet' : 'Live') : (config?.paper_mode ? 'Paper' : 'Live');
                const peakPct = balance > 0 ? (peakActivePnl / balance) * 100 : 0;
                const minPct = balance > 0 ? (minActivePnl / balance) * 100 : 0;
                return (
                  <div className="flex flex-col gap-1 pt-1.5 mt-1 border-t border-border/35 text-[10px] font-mono">
                    {activeTrades && activeTrades.length > 0 ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                          <span className="text-dim">Peak Unrealized</span>
                          <span className="text-green font-semibold">
                            {fmtUSD(peakActivePnl)} ({peakPct >= 0 ? '+' : ''}{peakPct.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                          <span className="text-dim">Lowest Drawdown</span>
                          <span className={cn("font-semibold", minActivePnl < 0 ? "text-red" : "text-dim")}>
                            {fmtUSD(minActivePnl)} ({minPct >= 0 ? '+' : ''}{minPct.toFixed(1)}%)
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                        <span className="text-dim">Open Positions</span>
                        <span className="text-text/80">None active</span>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                      <span className="text-dim">Session ({modeLabel})</span>
                      <span className={cn("font-semibold", pnlClass(effectiveTotalPnl))}>
                        {fmtUSD(effectiveTotalPnl)}
                      </span>
                    </div>
                  </div>
                );
              })() : null}
              tooltipText="Current unrealized P&L, Peak P&L, Min P&L (MAE), and session P&L across all active trades."
            />
            <StatCard
              compact={!globalMetricsExpanded || isBalancedOrCleaner}
              wrapSubValue={globalMetricsExpanded}
              label={isStreamlinedOrCleaner ? "Risk" : "Live Risk"}
              value={`${Number(effectiveTotalRiskPct || 0).toFixed(1)}%`}
              valueLoading={coldUnhydrated}
              subValueLoading={coldUnhydrated && globalMetricsExpanded}
              color={effectiveTotalRiskPct > config.max_total_risk_pct * 0.8 ? "text-amber" : "text-text"}
              subValue={globalMetricsExpanded ? `Cap: ${Number(config.max_total_risk_pct || 5).toFixed(1)}% · ${(activeTrades || []).length}/${config.max_open_trades || 3} Slots · ${fmtUSD((balance * Number(effectiveTotalRiskPct || 0)) / 100)} at risk` : null}
              tooltipText="Combined risk percentage across all open positions relative to account equity."
            />
            <StatCard
              compact={!globalMetricsExpanded || isBalancedOrCleaner}
              wrapSubValue={globalMetricsExpanded}
              label={isBalancedOrCleaner ? "Peak R" : "Peak RR"}
              value={`+${Number(maxRR || 0).toFixed(2)}`}
              valueLoading={coldUnhydrated}
              subValueLoading={coldUnhydrated && globalMetricsExpanded}
              color="text-accent"
              subValue={globalMetricsExpanded ? `${hitCount || 0}/${entryCount || 0} Hits${entryCount > 0 ? ` (${Math.round(((hitCount || 0) / entryCount) * 100)}%)` : ''} · TP ${fmtUSD(effectiveEstPnlToRealize || 0)}` : null}
              tooltipText="Maximum Reward-to-Risk ratio achieved during this trading session."
            />
          </div>

          <SmoothCollapse isOpen={showTemporalRisk} id="temporal-risk-grid" duration={0.26} innerClassName="pt-1">
            <TemporalRiskGrid />
          </SmoothCollapse>
        </div>

        {/* Primary Workspace: Active Strategy Cards Promoted to Top (Unboxed single-level elevation) */}
        <section className="flex flex-col mb-3" aria-label="Active Strategy">
          <div className="flex flex-nowrap items-center justify-between gap-2 mb-2 min-h-[34px] sm:min-h-[30px] min-w-0">
            <SectionLabel className="mb-0 flex items-center gap-1.5 shrink-0 truncate">
              <Zap data-micro="25" size={13} className="text-accent shrink-0" /> <span className="sm:hidden">Strategies</span><span className="hidden sm:inline">{isStreamlinedOrCleaner ? 'Strategies' : 'Active Strategy'}</span>
            </SectionLabel>
            <div className="inline-flex items-center bg-surface border border-border/60 p-0.5 rounded-xl sm:rounded-lg shrink-0" role="tablist" aria-label="Strategy card view mode selection">
              {[
                { id: 'detailed', label: 'Detailed', aria: 'Detailed strategy cards view' },
                { id: 'compact', label: 'Compact', aria: 'Compact strategy cards view' },
                { id: 'list', label: 'List', aria: 'List strategy cards view' },
              ].map((tab) => {
                const isSelectedTab = cardViewMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelectedTab}
                    aria-controls="active-strategy-cards-container"
                    onClick={() => handleCardViewModeChange(tab.id)}
                    className={cn(
                      "relative overflow-hidden min-h-[32px] sm:min-h-[28px] px-2 sm:px-2.5 rounded-lg sm:rounded-md text-[10.5px] sm:text-[11px] font-semibold inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer focus-visible:ring-2 focus-visible:ring-accent outline-none",
                      isSelectedTab ? "text-on-accent" : "text-dim hover:text-text"
                    )}
                    aria-label={tab.aria}
                  >
                    {isSelectedTab && (
                      <MotionSegmentedPill
                        layoutId="dashboard-card-view-mode"
                        className="rounded-lg sm:rounded-md bg-accent shadow-xs z-0"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <motion.div
            key={cardViewMode}
            id="active-strategy-cards-container"
            initial={false}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: MOTION_EASE.outExpo }}
            className={cn(
              "grid gap-2.5 sm:gap-3 min-h-[118px]",
              cardViewMode === 'list' ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2 md:auto-rows-fr items-stretch"
            )}
          >
            {!isEngineSwitching && sessionActive ? (
              <>
                {(() => {
                  const activeVariants = (config?.strategy_variants || []).filter(v => v && v.enabled !== false);
                  const hasMomentumVariant = activeVariants.some(v => v.strategy_label === 'Momentum Strategy');
                  const totalCards = 1 + activeVariants.length;
                  const baseLabel = currentStrategy.strategy_label;
                  const baseMetric = stratMetricsMap.get(baseLabel);
                  const baseCachedVar = lastKnownPnl?.variants?.[baseLabel];
                  const baseAliasStats = baseLabel !== 'Momentum Strategy' && !hasMomentumVariant ? safeVariantStats['Momentum Strategy'] : null;
                  const baseAliasCached = baseLabel !== 'Momentum Strategy' && !hasMomentumVariant ? lastKnownPnl?.variants?.['Momentum Strategy'] : null;
                  const baseEffectiveActivePnl = (activePnlMap[baseLabel] || 0) !== 0
                    ? (activePnlMap[baseLabel] || 0)
                    : ((isResuming || (activeTradeCountsMap[baseLabel] || 0) > 0)
                        ? firstNonZero(
                            safeVariantStats[baseLabel]?.activePnl,
                            safeVariantStats[baseLabel]?.unrealizedPnl,
                            baseCachedVar?.activePnl,
                            baseAliasStats?.activePnl,
                            baseAliasStats?.unrealizedPnl,
                            baseAliasCached?.activePnl
                          )
                        : 0);
                  const baseRealizedFallback = baseMetric
                    ? baseMetric.totalPnl
                    : firstNonZero(safeVariantStats[baseLabel]?.realizedPnl, baseCachedVar?.realizedPnl, baseAliasStats?.realizedPnl, baseAliasCached?.realizedPnl);
                  const baseComputedPnl = activeVariants.length === 0 && currentStrategy.totalPnl !== 0
                    ? currentStrategy.totalPnl
                    : (baseMetric
                        ? baseMetric.totalPnl + baseEffectiveActivePnl
                        : (activeVariants.length > 0
                            ? firstNonZero(
                                baseRealizedFallback !== 0 ? baseRealizedFallback + baseEffectiveActivePnl : 0,
                                baseCachedVar?.totalPnl,
                                baseAliasCached?.totalPnl,
                                baseEffectiveActivePnl
                              )
                            : firstNonZero(currentStrategy.totalPnl, baseCachedVar?.totalPnl, baseEffectiveActivePnl)));
                  const rawBaseVariantPnl = safeVariantStats[baseLabel]?.totalPnl;
                  const baseTotalPnl = (rawBaseVariantPnl !== undefined && rawBaseVariantPnl !== null && (rawBaseVariantPnl !== 0 || baseComputedPnl === 0))
                    ? rawBaseVariantPnl
                    : baseComputedPnl;
                  const baseEntryCount = safeVariantStats[baseLabel]?.entryCount ?? (baseMetric ? (baseMetric.count ?? (baseMetric.wins + (baseMetric.losses || 0))) : (baseCachedVar?.entryCount ?? (activeVariants.length > 0 ? (activeTradeCountsMap[baseLabel] || 0) : currentStrategy.entryCount)));
                  const baseHitCount = safeVariantStats[baseLabel]?.hitCount ?? (baseMetric ? baseMetric.wins : (baseCachedVar?.hitCount ?? (activeVariants.length > 0 ? 0 : currentStrategy.hitCount)));
                  const baseActiveEst = firstNonZero(
                    activeEstPnlToRealizeMap[baseLabel],
                    (isResuming || (activeTradeCountsMap[baseLabel] || 0) > 0) ? safeVariantStats[baseLabel]?.activeEstPnl : 0,
                    (isResuming || (activeTradeCountsMap[baseLabel] || 0) > 0) ? baseCachedVar?.activeEstPnl : 0
                  );
                  const baseTotalEst = firstNonZero(
                    safeVariantStats[baseLabel]?.totalEstPnlToRealize,
                    baseCachedVar?.totalEstPnlToRealize,
                    baseAliasStats?.totalEstPnlToRealize,
                    baseAliasCached?.totalEstPnlToRealize,
                    baseActiveEst
                  );

                  return (
                    <>
                      <StrategyCard
                        s={{
                          ...currentStrategy,
                          ...safeVariantStats[baseLabel],
                          totalPnl: baseTotalPnl,
                          entryCount: baseEntryCount,
                          hitCount: baseHitCount,
                          activePnl: baseEffectiveActivePnl,
                          activeEstPnl: baseActiveEst,
                          activeTradeCount: activeTradeCountsMap[baseLabel] || 0,
                          totalEstPnlToRealize: baseTotalEst,
                          peakRrSwitchHits: strategyGateStates[baseLabel]?.peakRrSwitchHits || 0
                        }}
                        scannerResults={variantScannerResults[baseLabel]}
                        config={config}
                        paused={pausedStrategies.includes(currentStrategy.strategy_label) || sessionPaused}
                        isPausing={!!pausingMap[currentStrategy.strategy_label]}
                        gateInfo={strategyGateStates[currentStrategy.strategy_label]}
                        onPause={togglePause}
                        onOpenScanner={handleOpenScanner}
                        onEdit={handleEditPrimary}
                        onClick={handleSelectPrimary}
                        onMouseEnter={preloadStrategyDetailView}
                        onEditMouseEnter={preloadConfigModal}
                        isMonitored={monitoredSymbolsSet.has(currentStrategy.strategy_label)}
                        className={cn(totalCards % 2 !== 0 && "md:col-span-2")}
                        isResuming={isResuming}
                        showResumingFeedback={showResumingFeedback}
                        stratMetrics={stratMetricsMap.get(currentStrategy.strategy_label)}
                        viewMode={cardViewMode}
                      />
                      {activeVariants.map((variant, i) => {
                        const label = variant.strategy_label || `Variant ${i + 1}`;
                        const variantConfig = { ...config, ...variant };
                        const stratMetric = stratMetricsMap.get(label);
                        const variantCached = lastKnownPnl?.variants?.[label];
                        const variantEffectiveActive = (activePnlMap[label] || 0) !== 0
                          ? (activePnlMap[label] || 0)
                          : ((isResuming || (activeTradeCountsMap[label] || 0) > 0)
                              ? firstNonZero(safeVariantStats[label]?.activePnl, safeVariantStats[label]?.unrealizedPnl, variantCached?.activePnl)
                              : 0);
                        const variantRealizedFallback = stratMetric
                          ? stratMetric.totalPnl
                          : firstNonZero(safeVariantStats[label]?.realizedPnl, variantCached?.realizedPnl);
                        const variantComputedPnl = stratMetric
                          ? stratMetric.totalPnl + variantEffectiveActive
                          : firstNonZero(variantRealizedFallback !== 0 ? variantRealizedFallback + variantEffectiveActive : 0, variantCached?.totalPnl, variantEffectiveActive);
                        const rawVariantPnl = safeVariantStats[label]?.totalPnl;
                        const variantTotalPnl = (rawVariantPnl !== undefined && rawVariantPnl !== null && (rawVariantPnl !== 0 || variantComputedPnl === 0))
                          ? rawVariantPnl
                          : variantComputedPnl;
                        const variantEntryCount = safeVariantStats[label]?.entryCount ?? (stratMetric ? (stratMetric.count ?? (stratMetric.wins + (stratMetric.losses || 0))) : (variantCached?.entryCount ?? (activeTradeCountsMap[label] || 0)));
                        const variantHitCount = safeVariantStats[label]?.hitCount ?? (stratMetric ? stratMetric.wins : (variantCached?.hitCount ?? 0));
                        const variantActiveEst = firstNonZero(
                          activeEstPnlToRealizeMap[label],
                          (isResuming || (activeTradeCountsMap[label] || 0) > 0) ? safeVariantStats[label]?.activeEstPnl : 0,
                          (isResuming || (activeTradeCountsMap[label] || 0) > 0) ? variantCached?.activeEstPnl : 0
                        );
                        const variantTotalEst = firstNonZero(
                          safeVariantStats[label]?.totalEstPnlToRealize,
                          variantCached?.totalEstPnlToRealize,
                          variantActiveEst
                        );
                        return (
                          <StrategyCard
                            key={label}
                            s={{
                              ...currentStrategy,
                              strategy_label: label,
                              ...safeVariantStats[label],
                              totalPnl: variantTotalPnl,
                              entryCount: variantEntryCount,
                              hitCount: variantHitCount,
                              activePnl: variantEffectiveActive,
                              activeEstPnl: variantActiveEst,
                              activeTradeCount: activeTradeCountsMap[label] || 0,
                              totalEstPnlToRealize: variantTotalEst,
                              peakRrSwitchHits: strategyGateStates[label]?.peakRrSwitchHits || 0
                            }}
                            scannerResults={variantScannerResults[label]}
                            config={variantConfig}
                            paused={pausedStrategies.includes(label) || sessionPaused}
                            isPausing={!!pausingMap[label]}
                            gateInfo={strategyGateStates[label]}
                            onPause={togglePause}
                            onOpenScanner={handleOpenScanner}
                            onEdit={handleEditVariant}
                            hideEdit={true}
                            onClick={handleSelectVariant}
                            onMouseEnter={preloadStrategyDetailView}
                            onEditMouseEnter={preloadConfigModal}
                            isMonitored={monitoredSymbolsSet.has(label)}
                            isResuming={isResuming}
                            showResumingFeedback={showResumingFeedback}
                            stratMetrics={stratMetricsMap.get(label)}
                            viewMode={cardViewMode}
                          />
                        );
                      })}
                    </>
                  );
                })()}
              </>
            ) : (isEngineSwitching || !initialStatusLoaded || (sessionsLoading && !lastSession && (!sessionList || sessionList.length === 0))) ? (
              <div
                className={cn(
                  "grid gap-2.5 sm:gap-3",
                  cardViewMode === 'list' ? "grid-cols-1 col-span-1" : "grid-cols-1 md:grid-cols-2 col-span-1 md:col-span-2"
                )}
                role="status"
                aria-busy="true"
                aria-label="Checking session status"
              >
                {[0, 1].map((i) => (
                  cardViewMode === 'list' ? (
                    <div key={i} className="min-h-[58px] sm:min-h-[46px] rounded-xl bg-surface border border-border px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <SkeletonBlock className="w-36 h-4 rounded" />
                      <div className="flex items-center gap-3">
                        <SkeletonBlock className="w-16 h-4 rounded" />
                        <SkeletonBlock className="w-16 h-4 rounded opacity-75" />
                      </div>
                    </div>
                  ) : (
                    <div key={i} className="min-h-[132px] rounded-xl bg-surface border border-border p-3.5 flex flex-col justify-between gap-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-col gap-1.5 flex-1">
                          <SkeletonBlock className="w-36 h-4 rounded" />
                          <SkeletonBlock className="w-24 h-3 rounded opacity-70" />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <SkeletonBlock className="w-8 h-8 rounded-lg opacity-70" />
                          <SkeletonBlock className="w-8 h-8 rounded-lg opacity-70" />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2 border-t border-border/20">
                        <SkeletonBlock className="h-8 rounded-lg opacity-70" />
                        <SkeletonBlock className="h-8 rounded-lg opacity-70" />
                        <SkeletonBlock className="col-span-2 sm:col-span-1 h-6 sm:h-8 rounded-lg opacity-65" />
                      </div>
                    </div>
                  )
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 col-span-1 md:col-span-2">
                <button
                  onClick={() => { preloadConfigModal(); setIsEditMode(false); setSelectedConfig(null); setModalConfig(config); setEditingVariantIndex(null); setShowConfig(true); }}
                  onMouseEnter={preloadConfigModal}
                  disabled={loading || apiStatus?.isBanned || apiStatus?.isGeoBlocked}
                  aria-label="Create new trading strategy"
                  className={cn(
                    "bg-background border-2 border-dashed border-border rounded-xl p-4 flex flex-col items-center justify-center gap-2.5 text-dim transition-[background-color,border-color,color] duration-200 group min-h-[118px] w-full cursor-pointer",
                    lastSession ? "col-span-1" : "col-span-1 md:col-span-2",
                    (loading || apiStatus?.isBanned || apiStatus?.isGeoBlocked) ? "opacity-30 grayscale cursor-not-allowed pointer-events-none" : "hover:text-accent hover:border-accent/40 hover:bg-accent/5"
                  )}
                >
                  <div className="w-8 h-8 rounded-full bg-surface border border-border flex items-center justify-center group-hover:bg-accent group-hover:text-on-accent transition-colors duration-200 shadow-xs">
                    <Plus size={16} />
                  </div>
                  <span className="text-[11px] font-semibold uppercase tracking-wide">
                    {apiStatus?.isGeoBlocked ? 'Disabled (Geo-Restricted)' : (apiStatus?.isBanned ? 'Strategy Launch Disabled (API Ban)' : (selectedEngine ? `Start ${selectedEngine === 'live' ? 'Live' : 'Paper'}` : 'New Strategy'))}
                  </span>
                </button>

                {lastSession && (
                  <button
                    onClick={handleResumeLast}
                    disabled={loading || apiStatus?.isBanned || apiStatus?.isGeoBlocked}
                    aria-label={`Resume last session: ${lastSession.config?.strategy_label || lastSession.strategyLabel || 'Previous Session'}`}
                    className={cn(
                      "bg-background border-2 border-dashed border-border rounded-xl p-4 flex flex-col items-center justify-center gap-2.5 text-dim transition-[background-color,border-color,color] duration-200 group min-h-[118px] w-full col-span-1 cursor-pointer",
                      (loading || apiStatus?.isBanned || apiStatus?.isGeoBlocked) ? "opacity-30 grayscale cursor-not-allowed pointer-events-none" : "hover:text-accent hover:border-accent/40 hover:bg-accent/5"
                    )}
                  >
                    <div className="w-8 h-8 rounded-full bg-surface border border-border flex items-center justify-center group-hover:bg-accent group-hover:text-on-accent transition-colors duration-200 shadow-xs">
                      <History size={16} />
                    </div>
                    <div className="flex flex-col items-center">
                      <span className="text-[11px] font-semibold uppercase tracking-wide">
                        {apiStatus?.isGeoBlocked ? 'Resume Disabled (Geo-Blocked)' : (apiStatus?.isBanned ? 'Resume Disabled (API Ban)' : 'Resume Last')}
                      </span>
                      <span className="text-[10.5px] text-dim font-medium mt-0.5 truncate max-w-[180px]">
                        {lastSession.config?.strategy_label || lastSession.strategyLabel || 'Previous Session'}
                      </span>
                    </div>
                  </button>
                )}
              </div>
            )}
            </motion.div>
        </section>

        {/* Full-Width Secondary Drawers: Periodic P&L + Collapsible Session Logs */}
        <div className="flex flex-col gap-2 sm:gap-2.5 w-full">
          {!isBalancedOrCleaner && (
            <MonthlyRevenueChart
              tradeHistory={periodicTradeHistory}
              balance={balance}
              config={config}
              scope={periodicScope}
              onScopeChange={handlePeriodicScopeChange}
              timeframe={periodicTimeframe}
              onTimeframeChange={handlePeriodicTimeframeChange}
              hasSession={Boolean(effectivePeriodicSessionId)}
              sessionLabel={sessionActive ? 'This Session' : (lastSession ? 'Last Session' : 'Session')}
              nowTick={nowTick}
              isLoadingHistory={historyLoading}
              isEngineSwitching={isEngineSwitching}
            />
          )}

          {/* Optional Multi-Timeframe (15m / 1h / 4h) Correlation Matrix Widget — Full mode only */}
          {!isStreamlinedOrCleaner && (
            <div className="bg-surface border border-border rounded-xl px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-sm flex flex-col gap-2 overflow-hidden w-full">
              <div
                role="button"
                tabIndex={0}
                data-testid="dashboard-mtf-matrix-toggle"
                onClick={(e) => {
                  if (shouldIgnoreTapClick(e)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  toggleMtfMatrix();
                }}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggleMtfMatrix())}
                aria-expanded={showMtfMatrix}
                aria-controls="dashboard-mtf-matrix-panel"
                className="flex items-center justify-between gap-2 cursor-pointer select-none touch-manipulation group min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Grid3X3 size={14} className="text-accent shrink-0" />
                  <h3 className="text-[11px] sm:text-xs font-bold tracking-tight text-text truncate group-hover:text-accent transition-colors">
                    Correlation Matrix
                  </h3>
                  <span className="text-[10px] text-dim font-mono hidden sm:inline">
                    15m · 1h · 4h
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={cn(
                    "text-[10px] font-mono",
                    showMtfMatrix ? "text-accent" : "text-dim"
                  )}>
                    {showMtfMatrix ? 'On' : 'Off'}
                  </span>
                  <div className={cn(
                    "p-1 rounded-md border border-border/40 bg-surface/50 text-dim group-hover:text-accent group-hover:border-accent/40 transition-[transform,color,border-color,background-color] duration-200",
                    showMtfMatrix && "text-accent border-accent/40 bg-accent/5 rotate-180"
                  )}>
                    <ChevronLeft size={12} className="-rotate-90" />
                  </div>
                </div>
              </div>

              {showMtfMatrix && (
                <div id="dashboard-mtf-matrix-panel" className="pt-2 border-t border-border/20">
                  <Suspense
                    fallback={
                      <div className="rounded-xl border border-border/50 bg-background/60 py-6 flex items-center justify-center gap-2 text-xs font-mono text-dim">
                        <Loader2 size={14} className="animate-spin text-accent" />
                        <span>Loading 15m / 1h / 4h correlation matrix…</span>
                      </div>
                    }
                  >
                    <LazyMtfCorrelationMatrixWidget
                      symbols={Array.isArray(config?.symbols) && config.symbols.length > 0 ? config.symbols : null}
                      strategyConfig={config}
                      inlineChart={true}
                      onClose={toggleMtfMatrix}
                    />
                  </Suspense>
                </div>
              )}
            </div>
          )}

          {!isStreamlinedOrCleaner && (
            <div className="bg-surface border border-border rounded-xl px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-sm flex flex-col gap-2 overflow-hidden w-full">
              <div
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  if (shouldIgnoreTapClick(e)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  setShowSessionLogs(!showSessionLogs);
                }}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setShowSessionLogs(!showSessionLogs))}
                aria-expanded={showSessionLogs}
                aria-controls="dashboard-session-logs-panel"
                className="flex items-center justify-between gap-2 cursor-pointer select-none touch-manipulation group min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Activity size={14} className="text-accent shrink-0" />
                  <h3 className="text-xs font-bold tracking-tight text-text truncate group-hover:text-accent transition-colors">
                    Session Logs
                  </h3>
                </div>
                <div className={cn(
                  "p-1 rounded-md border border-border/40 bg-surface/50 text-dim group-hover:text-accent group-hover:border-accent/40 transition-[transform,color,border-color,background-color] duration-200",
                  showSessionLogs && "text-accent border-accent/40 bg-accent/5 rotate-180"
                )}>
                  <ChevronLeft size={12} className="-rotate-90" />
                </div>
              </div>

              <SmoothCollapse
                isOpen={showSessionLogs}
                id="dashboard-session-logs-panel"
                duration={0.24}
                innerClassName="pt-2 border-t border-border/20"
              >
                <Suspense fallback={<DecisionLogSkeleton />}>
                  <DecisionLog />
                </Suspense>
              </SmoothCollapse>
            </div>
          )}

          <ReconciliationCenter
            sessionActive={sessionActive}
            tradingMode={tradingMode}
            config={config}
            addAlert={addAlert}
          />
        </div>
      </div>
      )}
      </SmoothSwap>

      {/* Modals & Drawers */}
        <Drawer.Root open={showConfig} onOpenChange={setShowConfig} repositionInputs={false} dismissible={false} noBodyStyles>
          <Drawer.Portal>
            <Drawer.Overlay className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[100]" />
            <Drawer.Content className="bg-background border-0 sm:border sm:border-border/80 flex flex-col rounded-none sm:rounded-2xl fixed inset-0 sm:inset-auto sm:left-1/2 sm:-translate-x-1/2 sm:top-1/2 sm:-translate-y-1/2 z-[101] focus:outline-none shadow-2xl w-full max-w-full sm:max-w-3xl lg:max-w-4xl h-[100dvh] sm:h-[88dvh] max-h-none sm:max-h-[88vh] overflow-hidden">
              <VisuallyHidden>
                <Drawer.Title>Configuration</Drawer.Title>
                <Drawer.Description>Form to configure trading strategy parameters</Drawer.Description>
              </VisuallyHidden>
              <div className="flex-1 w-full overflow-hidden min-h-0 flex flex-col">
                <Suspense fallback={<ModalLoadingFallback />}>
                  {showConfig && (modalConfig || selectedConfig || config) && (
                    <ConfigModal
                      key={isEditMode ? `edit-${strategyId || selectedConfig?.id || 'session'}-${editingVariantIndex ?? 'base'}` : 'new'}
                      initialConfig={modalConfig || selectedConfig || config}
                      baseConfig={config}
                      initialEditingVariantIndex={editingVariantIndex}
                      onSave={handleConfigSave}
                      onClose={() => { setShowConfig(false); setIsEditMode(false); setSelectedConfig(null); setEditingVariantIndex(null); }}
                      isEdit={isEditMode}
                      loading={loading}
                    />
                  )}
                </Suspense>
              </div>
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>

        <Drawer.Root open={showScanner} onOpenChange={setShowScanner} repositionInputs={false} noBodyStyles>
          <Drawer.Portal>
            <Drawer.Overlay className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[100]" />
            <Drawer.Content className="bg-background border border-border/80 flex flex-col rounded-t-[28px] sm:rounded-2xl fixed inset-x-0 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 bottom-0 sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 z-[101] focus:outline-none shadow-2xl w-full max-w-full sm:max-w-4xl lg:max-w-5xl h-[90vh] sm:h-[85vh] max-h-[92vh] sm:max-h-[88vh] overflow-hidden my-auto">
              <div className="p-2 bg-background rounded-t-[28px] sm:hidden flex flex-col items-center shrink-0 border-b border-border/20">
                <div className="w-10 h-1 bg-border/60 rounded-full" />
                <VisuallyHidden>
                  <Drawer.Title>Scanner</Drawer.Title>
                  <Drawer.Description>View live market scanner opportunities</Drawer.Description>
                </VisuallyHidden>
              </div>
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <Suspense fallback={<ScannerRowsSkeleton rows={7} showHeader />}>
                  {showScanner && <ScannerOverlay onClose={() => setShowScanner(false)} selectedStrategyLabel={scannerFocusLabel || selected} />}
                </Suspense>
              </div>
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>

        {/* Mobile Floating Controls — hidden in 50%+ reduced modes */}
        {!isBalancedOrCleaner && (
          <div className="lg:hidden fixed bottom-24 right-6 flex flex-col gap-4 z-[100]">
            <motion.button
              whileHover={{ scale: 1.1 }}
              whileTap={{ scale: 0.9 }}
              onClick={() => setShowScanner(true)}
              aria-label="Open Market Scanner"
              className="w-11 h-11 rounded-full bg-accent text-on-accent shadow-xl flex items-center justify-center"
            >
              <Zap size={20} />
            </motion.button>
          </div>
        )}
    </div>
  )
}
