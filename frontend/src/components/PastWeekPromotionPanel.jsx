import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { motion, AnimatePresence } from 'framer-motion';
import {
  TrendingUp,
  TrendingDown,
  ChevronDown,
  ArrowRight,
  AlertTriangle,
  ShieldAlert,
  X,
  Layers,
  Check,
  History,
  Clock,
} from 'lucide-react';
import { cn, Btn } from './ui/primitives';
import { SmoothCollapse, MotionSegmentedPill, MOTION_EASE } from './ui/SmoothMotion';
import { fmtUSD, pnlClass } from '../lib/theme';
import { usePersistedFilter } from '../hooks/usePersistedFilter';
import { PromotionTimelinePanel } from './PromotionTimelinePanel';
import {
  aggregatePastWeekStrategies,
  computeScaledRiskPlan,
  evaluatePromotionSustainability,
  formatRiskPct,
  PAST_WEEK_WINDOW_DAYS,
  sortPromotionStrategies,
  summarizePromotionChanges,
} from '../utils/strategyPromotion';
import {
  formatDurationCompact,
  formatDurationDays,
  formatRelativeAge,
  normalizePromotionEvent,
} from '../utils/promotionTimeline';
import { isClosedValidTrade } from '../utils/periodicPerformance';
import { analyzeSlSensitivityAndDuration, computeSlAdjustmentPlan } from '../utils/slSensitivity';

const SL_SCALE_OPTIONS = [0.5, 0.65, 0.75, 1.25, 1.5];

const REVIEW_CYCLE_PRESETS = [3, 7, 14, 30];

const SORT_OPTIONS = [
  { id: 'quality', label: 'Quality' },
  { id: 'sharpe', label: 'Sharpe' },
  { id: 'pnl', label: 'P&L' },
  { id: 'pf', label: 'PF' },
  { id: 'health', label: 'Health' },
];

const getSharpeToneClass = (val) => {
  if (!Number.isFinite(val)) return 'text-dim';
  if (val >= 0.5) return 'text-green';
  if (val >= 0.3) return 'text-text';
  if (val >= 0.15) return 'text-amber';
  return 'text-red';
};

const clampWindowDays = (val) =>
  Math.min(90, Math.max(1, Math.round(Number(val) || PAST_WEEK_WINDOW_DAYS)));

const MODE_LABELS = {
  paper: 'Paper',
  testnet: 'Testnet',
  live: 'Live',
  backtest: 'Backtest',
};

const getRoleDescriptor = (item) => {
  const flags = item?.locationFlags;
  if (!flags) return { label: 'Session', cls: 'text-dim' };
  if (flags.isActiveBase) return { label: 'Active Base', cls: 'text-accent font-semibold' };
  if (flags.isActiveVariant) {
    return { label: `Variant #${flags.variantIndex + 1}`, cls: 'text-violet-300 font-semibold' };
  }
  if (flags.hasPreset) return { label: 'Preset', cls: 'text-green font-medium' };
  return { label: 'Session', cls: 'text-dim' };
};

const getUpcomingForecast = (cycleStatus, slRec = null, sustainability = null) => {
  const slSuffix =
    slRec?.favorable && slRec?.canApplyToConfig
      ? ` + ${slRec.recommendedScale}× SL`
      : '';
  const proj = cycleStatus?.projectedAction || 'hold';
  if (proj === 'collecting') {
    return {
      text: 'Awaiting post-change trades',
      shortText: 'Awaiting post-change trades',
      toneClass: 'text-dim',
      barClass: 'bg-accent/55',
    };
  }
  if (proj === 'promote') {
    if (sustainability?.status === 'unsustainable') {
      return {
        text: `Hold · Unsustainable for 2×${slSuffix}`,
        shortText: 'Hold (Unsustainable)',
        toneClass: 'text-amber',
        barClass: 'bg-amber/75',
      };
    }
    if (sustainability?.status === 'caution') {
      return {
        text: `If trend holds → Promote 2× (caution)${slSuffix}`,
        shortText: 'On track: 2× (caution)',
        toneClass: 'text-amber',
        barClass: 'bg-amber/75',
      };
    }
    return {
      text: `If trend holds → Promote 2×${slSuffix}`,
      shortText: `On track: Promote 2×${slSuffix}`,
      toneClass: 'text-green',
      barClass: 'bg-green/75',
    };
  }
  if (proj === 'demote') {
    return {
      text: `If trend holds → Demote 0.5×${slSuffix}`,
      shortText: `Trending: Demote 0.5×${slSuffix}`,
      toneClass: 'text-amber',
      barClass: 'bg-amber/75',
    };
  }
  return {
    text: 'If trend holds → Hold (flat)',
    shortText: 'On track: Hold',
    toneClass: 'text-dim',
    barClass: 'bg-accent/55',
  };
};

export const PastWeekPromotionPanel = React.memo(({
  trades = [],
  sessions = [],
  activeConfig = {},
  presets = [],
  mode = 'paper',
  sessionActive = false,
  promotingLabel = null,
  onPromoteStrategy,
  promotionEvents = [],
  promotionEventsLoading = false,
  selectedEventId = null,
  onSelectEvent = null,
  onJumpToChart = null,
  timelineFocusRequest = null,
  compact = false,
  defaultExpanded = false,
  storageKey = 'past_week_promotion_expanded',
  className = '',
}) => {
  const [isExpanded, setIsExpanded] = usePersistedFilter(storageKey, defaultExpanded);
  const [reviewWindowDays, setReviewWindowDays] = usePersistedFilter(
    `${storageKey}_window_days`,
    PAST_WEEK_WINDOW_DAYS
  );
  const [waitFullCycle, setWaitFullCycle] = usePersistedFilter(
    `${storageKey}_wait_full_cycle`,
    true
  );
  const [sortBy, setSortBy] = usePersistedFilter(`${storageKey}_sort_by`, 'quality');
  const [customDaysInput, setCustomDaysInput] = useState('');
  const [activeTab, setActiveTab] = useState('review'); // 'review' | 'timeline'
  const [reviewFilter, setReviewFilter] = useState('all'); // 'all' | 'winners' | 'underperformers'
  const [confirmState, setConfirmState] = useState(null); // { item, action: 'promote' | 'demote' }
  const [updateActiveOpt, setUpdateActiveOpt] = useState(true);
  const [scaleRiskOpt, setScaleRiskOpt] = useState(true);
  const [scaleCapacityOpt, setScaleCapacityOpt] = useState(true);
  const [pauseStrategyOpt, setPauseStrategyOpt] = useState(false);
  const [activateInactiveOpt, setActivateInactiveOpt] = useState(false);
  const [activationMode, setActivationMode] = useState('variant');
  const [savePresetOpt, setSavePresetOpt] = useState(true);
  const [includeSlChangeOpt, setIncludeSlChangeOpt] = useState(false);
  const [slScaleOpt, setSlScaleOpt] = useState(0.75);
  const [overrideUnsustainableOpt, setOverrideUnsustainableOpt] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const safeWindowDays = clampWindowDays(reviewWindowDays);
  const isCustomWindow = !REVIEW_CYCLE_PRESETS.includes(safeWindowDays);

  useEffect(() => {
    setCustomDaysInput(isCustomWindow ? String(safeWindowDays) : '');
  }, [safeWindowDays, isCustomWindow]);

  const commitCustomDays = (rawValue) => {
    const trimmed = String(rawValue ?? '').trim();
    if (!trimmed) {
      setCustomDaysInput(isCustomWindow ? String(safeWindowDays) : '');
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCustomDaysInput(isCustomWindow ? String(safeWindowDays) : '');
      return;
    }
    const clamped = clampWindowDays(parsed);
    setReviewWindowDays(clamped);
    setCustomDaysInput(REVIEW_CYCLE_PRESETS.includes(clamped) ? '' : String(clamped));
  };

  const normalizedMode = String(mode || 'paper').toLowerCase();
  const modeLabel = MODE_LABELS[normalizedMode] || normalizedMode.toUpperCase();

  // Lightweight O(E) header cue for recorded promotions, demotions & config changes in this mode
  const timelineCue = useMemo(() => {
    const safeList = Array.isArray(promotionEvents) ? promotionEvents : [];
    let count = 0;
    let promotes = 0;
    let demotes = 0;
    let configs = 0;
    let latestTs = 0;
    for (let i = 0; i < safeList.length; i++) {
      const ev = normalizePromotionEvent(safeList[i]);
      if (!ev) continue;
      if (normalizedMode !== 'all' && ev.mode !== normalizedMode) continue;
      count += 1;
      if (ev.action === 'demote') demotes += 1;
      else if (ev.action === 'config_change') configs += 1;
      else promotes += 1;
      if (ev.timestamp > latestTs) latestTs = ev.timestamp;
    }
    return {
      count,
      promotes,
      demotes,
      configs,
      lastAgeLabel: latestTs > 0 ? formatRelativeAge(latestTs) : null,
    };
  }, [promotionEvents, normalizedMode]);

  const openTimelineTab = () => {
    setActiveTab('timeline');
    setIsExpanded(true);
  };

  useEffect(() => {
    if (!timelineFocusRequest?.nonce) return;
    setActiveTab('timeline');
    setIsExpanded(true);
  }, [timelineFocusRequest?.nonce, setIsExpanded]);

  const { strategies, summary } = useMemo(
    () =>
      aggregatePastWeekStrategies({
        trades,
        sessions,
        activeConfig,
        presets,
        promotionEvents,
        mode: normalizedMode,
        windowDays: safeWindowDays,
      }),
    [trades, sessions, activeConfig, presets, promotionEvents, normalizedMode, safeWindowDays]
  );

  // Precompute whether each strategy supports percentage SL adjustment once per aggregation (avoids re-running inside render loops)
  const slScalableByLabel = useMemo(() => {
    const map = new Map();
    for (let i = 0; i < strategies.length; i++) {
      const s = strategies[i];
      map.set(s.strategyLabel, Boolean(computeSlAdjustmentPlan(s.effectiveConfig, 0.75)?.supported));
    }
    return map;
  }, [strategies]);

  // Narrow dependency when collapsed so opening/switching modals while expanded never re-scans all trades
  const collapsedConfirmLabel = !isExpanded && confirmState?.item ? confirmState.item.strategyLabel : null;

  // Lazily compute per-strategy SL sensitivity ONLY when expanded (all strategies) or collapsed with an open modal (1 strategy only)
  const slSensitivityByStrategy = useMemo(() => {
    const map = new Map();
    if ((!isExpanded && !collapsedConfirmLabel) || strategies.length === 0) return map;

    const targetStrategies = isExpanded
      ? strategies
      : strategies.filter((s) => s.strategyLabel === collapsedConfirmLabel);
    if (targetStrategies.length === 0) return map;

    const targetLabels = new Set(targetStrategies.map((s) => s.strategyLabel));
    const modeFilter = normalizedMode !== 'all' ? normalizedMode : null;
    const tradesByStrategy = new Map();
    const safeTrades = Array.isArray(trades) ? trades : [];
    for (let i = 0; i < safeTrades.length; i++) {
      const t = safeTrades[i];
      if (!isClosedValidTrade(t, modeFilter)) continue;
      const lbl = String(t.strategy_label || t.strategyLabel || t.strategy_config?.strategy_label || 'Momentum Strategy').trim() || 'Momentum Strategy';
      if (!targetLabels.has(lbl)) continue;
      let bucket = tradesByStrategy.get(lbl);
      if (!bucket) {
        bucket = [];
        tradesByStrategy.set(lbl, bucket);
      }
      bucket.push(t);
    }

    for (let i = 0; i < targetStrategies.length; i++) {
      const s = targetStrategies[i];
      const stratTrades = tradesByStrategy.get(s.strategyLabel) || s.windowTrades || [];
      if (stratTrades.length > 0) {
        map.set(
          s.strategyLabel,
          analyzeSlSensitivityAndDuration(stratTrades, s.effectiveConfig, { mode: 'scaled_tp' })
        );
      }
    }
    return map;
  }, [isExpanded, collapsedConfirmLabel, strategies, trades, normalizedMode]);

  // Sync sensible confirmation defaults whenever a strategy modal opens
  useEffect(() => {
    if (!confirmState?.item) return;
    const { item, action } = confirmState;
    const isDemote = action === 'demote';
    const isActive = Boolean(item.locationFlags?.isActive);
    const defaultPlan = isDemote ? item.demoteRiskPlan : item.riskPlan;
    const riskAtBound = isDemote ? defaultPlan?.isAtMinCap : defaultPlan?.isAtMaxCap;
    const slAnalysis = slSensitivityByStrategy.get(item.strategyLabel);
    const rec = slAnalysis?.recommendation || null;
    const hasRecSl = Boolean(rec?.favorable && rec?.canApplyToConfig && rec?.recommendedScale);

    setUpdateActiveOpt(isActive);
    setScaleRiskOpt(!riskAtBound);
    setScaleCapacityOpt(!riskAtBound);
    setPauseStrategyOpt(false);
    setActivateInactiveOpt(false);
    setActivationMode('variant');
    setSavePresetOpt(true);
    setSlScaleOpt(hasRecSl ? rec.recommendedScale : 0.75);
    setIncludeSlChangeOpt(Boolean(riskAtBound && hasRecSl));
    setOverrideUnsustainableOpt(false);
  }, [confirmState, slSensitivityByStrategy]);

  useEffect(() => {
    setOverrideUnsustainableOpt(false);
  }, [scaleRiskOpt, scaleCapacityOpt]);

  const topStrategy = strategies[0] || null;
  const worstUnderperformer = useMemo(() => {
    for (let i = strategies.length - 1; i >= 0; i--) {
      if (strategies[i].qualifiesForDemotion) return strategies[i];
    }
    return null;
  }, [strategies]);

  // Reset filter automatically if category becomes empty
  useEffect(() => {
    if (reviewFilter === 'winners' && summary.profitableCount === 0) setReviewFilter('all');
    if (reviewFilter === 'underperformers' && summary.underperformingCount === 0) setReviewFilter('all');
  }, [reviewFilter, summary.profitableCount, summary.underperformingCount]);

  const filteredStrategies = useMemo(() => {
    let base = strategies;
    if (reviewFilter === 'winners') base = strategies.filter((s) => s.qualifiesForPromotion);
    else if (reviewFilter === 'underperformers') base = strategies.filter((s) => s.qualifiesForDemotion);
    return sortBy === 'quality' ? base : sortPromotionStrategies(base, sortBy);
  }, [strategies, reviewFilter, sortBy]);

  // Memoize confirmation dialog plans & live sustainability so toggling unrelated options never re-evaluates trades
  const confirmDerived = useMemo(() => {
    if (!confirmState?.item) return null;
    const confirmItem = confirmState.item;
    const isDemote = confirmState.action === 'demote';
    const multiplier = isDemote ? 0.5 : 2;
    const activePlan = computeScaledRiskPlan(confirmItem.effectiveConfig, multiplier, {
      scaleRiskPerTrade: scaleRiskOpt,
      scaleCapacity: scaleCapacityOpt,
    });
    const isActive = Boolean(confirmItem.locationFlags?.isActive);
    const liveSlPlan = computeSlAdjustmentPlan(confirmItem.effectiveConfig, slScaleOpt);
    const canAdjustSl = Boolean(liveSlPlan?.supported);
    const selectedSlPlan = includeSlChangeOpt && liveSlPlan?.supported && liveSlPlan?.hasChange ? liveSlPlan : null;
    const effectivePause = Boolean(isDemote && isActive && updateActiveOpt && pauseStrategyOpt);
    const changeSummary = summarizePromotionChanges({
      action: confirmState.action,
      riskPlan: activePlan,
      slAdjustment: selectedSlPlan,
      pauseStrategy: effectivePause,
    });
    const cycleStatus = confirmItem.cycleStatus;
    const liveSustainability = evaluatePromotionSustainability({
      trades: confirmItem.windowTrades || [],
      tradeExitMs: confirmItem.windowTradeExitMs || null,
      riskPlan: activePlan,
      action: confirmState.action,
      netPnl: confirmItem.netPnl,
      grossProfit: confirmItem.grossProfit,
      grossLoss: confirmItem.grossLoss,
      wins: confirmItem.wins,
      losses: confirmItem.losses,
      profitFactor: confirmItem.profitFactor,
      winRate: confirmItem.winRate,
      hasPostChangeWindow: cycleStatus?.hasPostChangeWindow,
      postChangeTradesCount: cycleStatus?.hasPostChangeWindow ? cycleStatus.cycleTradesCount : 0,
      postChangeNetPnl: cycleStatus?.hasPostChangeWindow ? cycleStatus.cycleNetPnl : 0,
    });
    const requiresSustainabilityOverride = Boolean(
      !isDemote && activePlan.hasRiskChanges && liveSustainability.status === 'unsustainable'
    );
    return {
      isDemote,
      multiplier,
      multLabel: isDemote ? '0.5×' : '2×',
      activePlan,
      liveSlPlan,
      canAdjustSl,
      selectedSlPlan,
      effectivePause,
      changeSummary,
      liveSustainability,
      requiresSustainabilityOverride,
    };
  }, [
    confirmState,
    scaleRiskOpt,
    scaleCapacityOpt,
    includeSlChangeOpt,
    slScaleOpt,
    updateActiveOpt,
    pauseStrategyOpt,
  ]);

  const isBusy = Boolean(submitting || promotingLabel);

  const openConfirmModal = (item, action = null) => {
    if (!item || isBusy) return;
    const resolvedAction = action === 'demote'
      ? 'demote'
      : action === 'promote'
        ? 'promote'
        : (item.qualifiesForDemotion && !item.qualifiesForPromotion ? 'demote' : 'promote');
    setConfirmState({ item, action: resolvedAction });
  };

  const handleConfirmSubmit = async () => {
    if (!confirmState?.item || !confirmDerived || !onPromoteStrategy || isBusy) return;
    const { item, action } = confirmState;
    const {
      activePlan: effectivePlan,
      selectedSlPlan: selectedSlAdjustment,
      effectivePause,
      changeSummary,
      requiresSustainabilityOverride,
    } = confirmDerived;
    const isActive = Boolean(item.locationFlags?.isActive);
    const shouldUpdateActive = isActive ? updateActiveOpt : activateInactiveOpt;

    if (requiresSustainabilityOverride && !overrideUnsustainableOpt) return;

    const hasPresetApplicableChanges = Boolean(
      effectivePlan.riskChanged || effectivePlan.capacityChanged || selectedSlAdjustment?.hasChange
    );
    const effectiveSavePreset = Boolean(savePresetOpt && hasPresetApplicableChanges);
    if (!changeSummary.hasAnyChange || (!shouldUpdateActive && !effectiveSavePreset)) return;

    setSubmitting(true);
    try {
      const ok = await onPromoteStrategy(item, {
        action,
        riskPlan: effectivePlan,
        pauseStrategy: effectivePause,
        slAdjustment: selectedSlAdjustment,
        sustainabilityOverride: requiresSustainabilityOverride && overrideUnsustainableOpt,
        windowDays: safeWindowDays,
        updateActive: shouldUpdateActive,
        activateIfInactive: !isActive && activateInactiveOpt,
        activationMode,
        savePreset: effectiveSavePreset,
      });
      if (ok !== false) {
        setConfirmState(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderConfirmDialog = () => {
    if (!confirmState?.item || !confirmDerived) return null;
    const confirmItem = confirmState.item;
    const {
      isDemote,
      multLabel,
      activePlan,
      liveSlPlan,
      canAdjustSl,
      selectedSlPlan,
      changeSummary,
      liveSustainability,
      requiresSustainabilityOverride,
    } = confirmDerived;
    const fullRiskPlan = isDemote ? confirmItem.demoteRiskPlan : confirmItem.riskPlan;
    const { locationFlags, cycleStatus } = confirmItem;
    const isActive = Boolean(locationFlags?.isActive);
    const matchesActiveMode = Boolean(locationFlags?.matchesActiveMode);
    const canActivateWhileIdleOrMatching = !sessionActive || matchesActiveMode;
    const willTouchActive = isActive ? updateActiveOpt : activateInactiveOpt;
    const isLiveTarget = locationFlags?.targetMode === 'live' || locationFlags?.activeConfigMode === 'live';
    const confirmSlAnalysis = slSensitivityByStrategy.get(confirmItem.strategyLabel);
    const confirmSlRec = confirmSlAnalysis?.recommendation || null;
    const hasFavorableSl = Boolean(confirmSlRec?.favorable && confirmSlRec?.canApplyToConfig && confirmSlRec?.slPlan);
    const blockedBySustainability = Boolean(requiresSustainabilityOverride && !overrideUnsustainableOpt);
    const hasPresetApplicableChanges = Boolean(
      activePlan.riskChanged || activePlan.capacityChanged || selectedSlPlan?.hasChange
    );
    const effectiveSavePreset = Boolean(savePresetOpt && hasPresetApplicableChanges);
    const nothingSelected = (!willTouchActive && !effectiveSavePreset) || !changeSummary.hasAnyChange;
    const isEarlyOverride = Boolean(waitFullCycle && cycleStatus && !cycleStatus.isCycleComplete);
    const isAllSelected = Boolean(
      scaleRiskOpt &&
      scaleCapacityOpt &&
      (!canAdjustSl || includeSlChangeOpt) &&
      (!isDemote || !isActive || !updateActiveOpt || pauseStrategyOpt)
    );
    const isRiskCapOnly = scaleRiskOpt && scaleCapacityOpt && !includeSlChangeOpt && !pauseStrategyOpt;
    const isRiskOnly = scaleRiskOpt && !scaleCapacityOpt && !includeSlChangeOpt && !pauseStrategyOpt;
    const isCapOnly = !scaleRiskOpt && scaleCapacityOpt && !includeSlChangeOpt && !pauseStrategyOpt;
    const isSlOnly = !scaleRiskOpt && !scaleCapacityOpt && includeSlChangeOpt && !pauseStrategyOpt;
    const isPauseOnly = isDemote && !scaleRiskOpt && !scaleCapacityOpt && !includeSlChangeOpt && pauseStrategyOpt;

    return (
      <Dialog.Root
        open={Boolean(confirmState)}
        onOpenChange={(open) => {
          if (!open && !submitting) setConfirmState(null);
        }}
      >
        <AnimatePresence>
          {confirmState && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay asChild>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className={cn(
                    'fixed inset-0 z-10120 bg-black/80 w-full h-full',
                    submitting ? 'cursor-wait' : 'cursor-pointer'
                  )}
                />
              </Dialog.Overlay>
              <Dialog.Content className="fixed bottom-0 top-auto left-0 right-0 translate-x-0 translate-y-0 z-10130 outline-none w-full max-h-[88vh] md:fixed md:top-1/2 md:left-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-[calc(100%-2rem)] md:max-w-md">
                <motion.div
                  role="dialog"
                  initial={{ opacity: 0, scale: 0.97, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 4 }}
                  transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
                  className="bg-surface border border-border rounded-t-3xl rounded-b-none md:rounded-2xl p-4 sm:p-5 shadow-2xl overflow-y-auto max-h-[88vh] flex flex-col gap-3.5"
                >
                  {/* Header */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Dialog.Title className="text-sm sm:text-base font-bold tracking-tight text-text truncate">
                        {isDemote ? `Demote "${confirmItem.strategyLabel}"` : `Promote "${confirmItem.strategyLabel}"`}
                      </Dialog.Title>
                      <Dialog.Description className="text-[11px] text-dim mt-0.5 leading-snug">
                        {isDemote
                          ? `Pick which adjustments to apply (risk per trade, strategy capacity, SL, or pause) based on past ${safeWindowDays}-day results (${modeLabel}).`
                          : `Pick which adjustments to apply (risk per trade, strategy capacity, or SL) based on past ${safeWindowDays}-day results (${modeLabel}).`}
                      </Dialog.Description>
                    </div>
                    <Dialog.Close asChild disabled={submitting}>
                      <button
                        type="button"
                        disabled={submitting}
                        aria-label={isDemote ? 'Close demotion confirmation' : 'Close promotion confirmation'}
                        className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-dim hover:text-text hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                      >
                        <X size={15} />
                      </button>
                    </Dialog.Close>
                  </div>

                  {/* Past 7D Snapshot Strip */}
                  <div className="rounded-xl border border-border/60 bg-background/55 px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono tabular-nums flex-wrap">
                    <span className={cn('font-bold', pnlClass(confirmItem.netPnl))}>
                      {confirmItem.netPnl > 0 ? `+${fmtUSD(confirmItem.netPnl)}` : fmtUSD(confirmItem.netPnl)}
                    </span>
                    <div className="flex items-center gap-1.5 text-[11px] text-dim flex-wrap">
                      <span>{confirmItem.winRate.toFixed(0)}% WR</span>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span>{confirmItem.profitFactor.toFixed(2)} PF</span>
                      {Number.isFinite(confirmItem.sharpeRatio) && (
                        <>
                          <span aria-hidden="true" className="opacity-40">·</span>
                          <span className={getSharpeToneClass(confirmItem.sharpeRatio)}>
                            Sh {confirmItem.sharpeRatio.toFixed(2)}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span>
                        {confirmItem.tradesCount} {confirmItem.tradesCount === 1 ? 'trade' : 'trades'}
                      </span>
                    </div>
                  </div>

                  {/* Modular "What to Change" Selector */}
                  <div className="flex flex-col gap-2" data-testid="promotion-change-selector">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-semibold text-dim uppercase tracking-wider">
                        What to change
                      </span>
                      <div className="flex items-center gap-1 flex-wrap" role="group" aria-label="Quick change presets">
                        <button
                          type="button"
                          data-testid="promo-preset-all"
                          onClick={() => {
                            setScaleRiskOpt(true);
                            setScaleCapacityOpt(true);
                            if (canAdjustSl) setIncludeSlChangeOpt(true);
                            if (isDemote && isActive && updateActiveOpt) setPauseStrategyOpt(true);
                          }}
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10.5px] font-semibold border transition-colors cursor-pointer',
                            isAllSelected
                              ? 'bg-accent/15 border-accent/45 text-accent'
                              : 'bg-background/60 border-border/60 text-dim hover:text-text'
                          )}
                        >
                          All
                        </button>
                        <button
                          type="button"
                          data-testid="promo-preset-risk-cap"
                          onClick={() => {
                            setScaleRiskOpt(true);
                            setScaleCapacityOpt(true);
                            setIncludeSlChangeOpt(false);
                            setPauseStrategyOpt(false);
                          }}
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10.5px] font-semibold border transition-colors cursor-pointer',
                            isRiskCapOnly
                              ? 'bg-accent/15 border-accent/45 text-accent'
                              : 'bg-background/60 border-border/60 text-dim hover:text-text'
                          )}
                        >
                          Risk + Cap
                        </button>
                        <button
                          type="button"
                          data-testid="promo-preset-risk-only"
                          onClick={() => {
                            setScaleRiskOpt(true);
                            setScaleCapacityOpt(false);
                            setIncludeSlChangeOpt(false);
                            setPauseStrategyOpt(false);
                          }}
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10.5px] font-semibold border transition-colors cursor-pointer',
                            isRiskOnly
                              ? 'bg-accent/15 border-accent/45 text-accent'
                              : 'bg-background/60 border-border/60 text-dim hover:text-text'
                          )}
                        >
                          Risk
                        </button>
                        <button
                          type="button"
                          data-testid="promo-preset-capacity-only"
                          onClick={() => {
                            setScaleRiskOpt(false);
                            setScaleCapacityOpt(true);
                            setIncludeSlChangeOpt(false);
                            setPauseStrategyOpt(false);
                          }}
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10.5px] font-semibold border transition-colors cursor-pointer',
                            isCapOnly
                              ? 'bg-accent/15 border-accent/45 text-accent'
                              : 'bg-background/60 border-border/60 text-dim hover:text-text'
                          )}
                        >
                          Capacity
                        </button>
                        {canAdjustSl && (
                          <button
                            type="button"
                            data-testid="promo-preset-sl-only"
                            onClick={() => {
                              setScaleRiskOpt(false);
                              setScaleCapacityOpt(false);
                              setIncludeSlChangeOpt(true);
                              setPauseStrategyOpt(false);
                            }}
                            className={cn(
                              'px-2 py-0.5 rounded-md text-[10.5px] font-semibold border transition-colors cursor-pointer',
                              isSlOnly
                                ? 'bg-green/15 border-green/45 text-green'
                                : 'bg-background/60 border-border/60 text-dim hover:text-text'
                            )}
                          >
                            SL Only
                          </button>
                        )}
                        {isDemote && isActive && updateActiveOpt && (
                          <button
                            type="button"
                            data-testid="promo-preset-pause-only"
                            onClick={() => {
                              setScaleRiskOpt(false);
                              setScaleCapacityOpt(false);
                              setIncludeSlChangeOpt(false);
                              setPauseStrategyOpt(true);
                            }}
                            className={cn(
                              'px-2 py-0.5 rounded-md text-[10.5px] font-semibold border transition-colors cursor-pointer',
                              isPauseOnly
                                ? 'bg-amber/15 border-amber/45 text-amber'
                                : 'bg-background/60 border-border/60 text-dim hover:text-text'
                            )}
                          >
                            Pause Only
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Independent Risk/Trade + Capacity Checkboxes */}
                    <div className="rounded-xl border border-border/70 bg-background/45 p-2.5 flex flex-col gap-2">
                      <label
                        data-testid="promote-toggle-risk-per-trade"
                        className="flex items-center justify-between gap-2 text-xs cursor-pointer select-none"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={scaleRiskOpt}
                            onChange={(e) => setScaleRiskOpt(e.target.checked)}
                            className="w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                          />
                          <span className={cn('font-medium truncate', scaleRiskOpt ? 'text-text' : 'text-dim')}>
                            Risk per Trade ({multLabel})
                          </span>
                        </span>
                        <div className="flex items-center gap-1.5 font-mono tabular-nums font-bold shrink-0">
                          {scaleRiskOpt && activePlan.riskChanged ? (
                            <>
                              <span className="text-dim">{formatRiskPct(activePlan.currentRiskPerTrade)}</span>
                              <ArrowRight size={12} className={cn('shrink-0', isDemote ? 'text-amber' : 'text-accent')} />
                              <span className={isDemote ? 'text-amber' : 'text-accent'}>
                                {formatRiskPct(activePlan.nextRiskPerTrade)}
                              </span>
                            </>
                          ) : (
                            <span className="text-[11px] font-normal text-dim">
                              {scaleRiskOpt ? `At limit · ${formatRiskPct(activePlan.currentRiskPerTrade)}` : `Keep ${formatRiskPct(activePlan.currentRiskPerTrade)}`}
                            </span>
                          )}
                        </div>
                      </label>

                      <label
                        data-testid="promote-toggle-capacity"
                        className="flex items-center justify-between gap-2 text-xs pt-2 border-t border-border/35 cursor-pointer select-none"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={scaleCapacityOpt}
                            onChange={(e) => setScaleCapacityOpt(e.target.checked)}
                            className="w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                          />
                          <span className={cn('font-medium truncate', scaleCapacityOpt ? 'text-text' : 'text-dim')}>
                            Max Strategy Capacity ({multLabel})
                          </span>
                        </span>
                        <div className="flex items-center gap-1.5 font-mono tabular-nums font-bold shrink-0">
                          {scaleCapacityOpt && activePlan.capacityChanged ? (
                            <>
                              <span className="text-dim">{formatRiskPct(activePlan.currentMaxTotalRisk)}</span>
                              <ArrowRight size={12} className={cn('shrink-0', isDemote ? 'text-amber' : 'text-green')} />
                              <span className={isDemote ? 'text-amber' : 'text-green'}>
                                {formatRiskPct(activePlan.nextMaxTotalRisk)}
                              </span>
                            </>
                          ) : (
                            <span className="text-[11px] font-normal text-dim">
                              {scaleCapacityOpt ? `At limit · ${formatRiskPct(activePlan.currentMaxTotalRisk)}` : `Keep ${formatRiskPct(activePlan.currentMaxTotalRisk)}`}
                            </span>
                          )}
                        </div>
                      </label>

                      <div className="flex items-center justify-between gap-2 text-[11px] pt-2 border-t border-border/35 text-dim">
                        <span>Concurrent Full-Risk Slots</span>
                        <span className={cn(
                          'font-mono tabular-nums',
                          activePlan.nextConcurrentSlots !== activePlan.currentConcurrentSlots
                            ? (activePlan.nextConcurrentSlots > activePlan.currentConcurrentSlots ? 'text-green font-semibold' : 'text-amber font-semibold')
                            : 'text-text'
                        )}>
                          {activePlan.currentConcurrentSlots} → {activePlan.nextConcurrentSlots}
                        </span>
                      </div>
                    </div>

                    {/* Independent Stop Loss Adjustment Control (available whenever SL is % scalable) */}
                    {canAdjustSl && (
                      <div
                        data-testid="promote-include-sl-change-toggle"
                        className={cn(
                          'flex flex-col gap-2 p-2.5 rounded-xl border transition-colors',
                          includeSlChangeOpt
                            ? 'border-green/45 bg-green/[0.06]'
                            : 'border-border/70 bg-background/45 hover:border-green/35'
                        )}
                      >
                        <label className="flex items-start gap-2.5 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={includeSlChangeOpt}
                            onChange={(e) => setIncludeSlChangeOpt(e.target.checked)}
                            className="mt-0.5 w-4 h-4 rounded border-border accent-green cursor-pointer shrink-0"
                          />
                          <div className="flex flex-col min-w-0 gap-1 flex-1">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-text">
                                Adjust Stop Loss ({slScaleOpt}×)
                              </span>
                              <span className={cn(
                                'text-[11px] font-mono tabular-nums font-semibold',
                                includeSlChangeOpt && liveSlPlan.hasChange ? 'text-green' : 'text-dim'
                              )}>
                                {liveSlPlan.summary}
                              </span>
                            </div>
                            {hasFavorableSl && (
                              <div className="text-[11px] font-mono tabular-nums text-dim flex items-center gap-1.5 flex-wrap">
                                <span className="text-green font-semibold">Rec {confirmSlRec.recommendedScale}×:</span>
                                <span>
                                  PF {confirmSlAnalysis.baseline.profitFactor.toFixed(2)} →{' '}
                                  <strong className="text-green">{confirmSlRec.bestScenario.profitFactor.toFixed(2)}</strong>
                                </span>
                                <span aria-hidden="true" className="opacity-40">·</span>
                                <span>
                                  WR {confirmSlAnalysis.baseline.winRate.toFixed(0)}% →{' '}
                                  <strong className="text-text">{confirmSlRec.bestScenario.winRate.toFixed(0)}%</strong>
                                </span>
                                <span aria-hidden="true" className="opacity-40">·</span>
                                <span>Fee {confirmSlRec.bestScenario.feeDragR.toFixed(2)}R</span>
                              </div>
                            )}
                          </div>
                        </label>
                        {includeSlChangeOpt && (
                          <div className="flex items-center gap-1 pl-6 flex-wrap" role="group" aria-label="Stop loss scale factor">
                            {SL_SCALE_OPTIONS.map((scaleVal) => {
                              const isRec = hasFavorableSl && Math.abs(confirmSlRec.recommendedScale - scaleVal) < 0.01;
                              const isPicked = Math.abs(slScaleOpt - scaleVal) < 0.01;
                              return (
                                <button
                                  key={scaleVal}
                                  type="button"
                                  data-testid={`promo-sl-scale-${scaleVal}`}
                                  onClick={() => setSlScaleOpt(scaleVal)}
                                  className={cn(
                                    'px-2 py-0.5 rounded-md text-[10.5px] font-mono tabular-nums font-semibold border transition-colors cursor-pointer',
                                    isPicked
                                      ? 'bg-green/20 border-green/50 text-green'
                                      : isRec
                                        ? 'bg-green/[0.06] border-green/30 text-green/85 hover:bg-green/15'
                                        : 'bg-background/60 border-border/60 text-dim hover:text-text'
                                  )}
                                >
                                  {scaleVal}×{isRec ? ' ★' : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Live Promotion Sustainability Diagnostics */}
                  {!isDemote && liveSustainability.flags.length > 0 && (activePlan.hasRiskChanges || liveSustainability.hasEdgeCritical) && (
                    <div
                      data-testid="promotion-sustainability-warning"
                      className={cn(
                        'rounded-xl border px-3 py-2.5 flex flex-col gap-2 text-[11px] leading-snug',
                        requiresSustainabilityOverride
                          ? 'border-red/40 bg-red/[0.07] text-text'
                          : activePlan.hasRiskChanges && liveSustainability.status === 'caution'
                            ? 'border-amber/35 bg-amber/[0.06] text-text'
                            : 'border-border/65 bg-background/50 text-dim'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className={cn(
                          'inline-flex items-center gap-1.5 font-semibold',
                          requiresSustainabilityOverride
                            ? 'text-red'
                            : activePlan.hasRiskChanges && liveSustainability.status === 'caution'
                              ? 'text-amber'
                              : 'text-text'
                        )}>
                          {requiresSustainabilityOverride
                            ? <ShieldAlert size={14} className="shrink-0" />
                            : <AlertTriangle size={14} className="shrink-0 text-amber" />}
                          <span>
                            {requiresSustainabilityOverride
                              ? 'Metrics unsustainable for scaling'
                              : activePlan.hasRiskChanges && liveSustainability.status === 'caution'
                                ? 'Sustainability caution'
                                : 'Risk held unchanged (edge fragility noted)'}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-[10.5px] text-dim">
                          Health {liveSustainability.score}/100
                        </span>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        {liveSustainability.flags.slice(0, 4).map((flag) => (
                          <div key={flag.code} className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <span className={cn(
                                'font-semibold',
                                flag.severity === 'critical' ? 'text-red' : 'text-amber'
                              )}>
                                {flag.title}
                              </span>
                              <p className="text-[10.5px] text-dim leading-snug mt-0.5">
                                {flag.detail}
                              </p>
                            </div>
                            <span className={cn(
                              'font-mono tabular-nums text-[10px] font-semibold shrink-0 px-1.5 py-0.5 rounded-md border',
                              flag.severity === 'critical'
                                ? 'border-red/30 bg-red/10 text-red'
                                : 'border-amber/30 bg-amber/10 text-amber'
                            )}>
                              {flag.metricText}
                            </span>
                          </div>
                        ))}
                      </div>

                      {liveSustainability.metrics?.maxSafeRiskPerTrade !== null && scaleRiskOpt && (
                        <div className="text-[10.5px] font-mono tabular-nums text-dim pt-1 border-t border-border/30 flex items-center justify-between gap-2 flex-wrap">
                          <span>Estimated sustainable Risk/Trade ceiling</span>
                          <span className="text-text font-semibold">
                            ≤ {formatRiskPct(liveSustainability.metrics.maxSafeRiskPerTrade)}
                          </span>
                        </div>
                      )}

                      {requiresSustainabilityOverride && (
                        <div className="flex flex-col gap-2 pt-1.5 border-t border-red/25">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {liveSustainability.onlyRiskFlags && scaleRiskOpt && (
                              <button
                                type="button"
                                data-testid="sustainability-hold-risk-btn"
                                onClick={() => setScaleRiskOpt(false)}
                                className="px-2 py-1 rounded-lg text-[10.5px] font-semibold border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 transition-colors cursor-pointer"
                              >
                                Hold Risk/Trade
                              </button>
                            )}
                            {canAdjustSl && (
                              <button
                                type="button"
                                data-testid="sustainability-switch-sl-only-btn"
                                onClick={() => {
                                  setScaleRiskOpt(false);
                                  setScaleCapacityOpt(false);
                                  setIncludeSlChangeOpt(true);
                                }}
                                className="px-2 py-1 rounded-lg text-[10.5px] font-semibold border border-green/40 bg-green/10 text-green hover:bg-green/20 transition-colors cursor-pointer"
                              >
                                Switch to SL Only
                              </button>
                            )}
                          </div>

                          <label className="flex items-start gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              data-testid="confirm-unsustainable-override"
                              checked={overrideUnsustainableOpt}
                              onChange={(e) => setOverrideUnsustainableOpt(e.target.checked)}
                              className="mt-0.5 w-3.5 h-3.5 rounded border-red/50 accent-red cursor-pointer shrink-0"
                            />
                            <span className="text-[11px] font-medium text-text leading-snug">
                              I understand these metrics are unsustainable for scaling — override anyway
                            </span>
                          </label>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Safety / Cycle / Cap Notices */}
                  {isEarlyOverride && (
                    <div
                      data-testid="early-cycle-override-notice"
                      className="rounded-xl border border-amber/35 bg-amber/8 px-3 py-2 flex items-start gap-2 text-[11px] text-amber leading-snug"
                    >
                      <Clock size={14} className="shrink-0 mt-0.5" />
                      <span>
                        <strong className="font-mono tabular-nums">
                          {formatDurationCompact(cycleStatus.remainingMs)}
                        </strong>{' '}
                        remaining in the {safeWindowDays}-day review cycle (
                        {cycleStatus.anchorType === 'last_change' ? 'since last change' : 'since first trade'}
                        ). Confirm only to override early.
                      </span>
                    </div>
                  )}

                  {activePlan.riskClampedByCapacity && (
                    <div className="rounded-xl border border-amber/35 bg-amber/8 px-3 py-2 flex items-start gap-2 text-[11px] text-amber leading-snug">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <span>
                        Risk per Trade was clamped to unchanged Max Strategy Capacity ({formatRiskPct(activePlan.currentMaxTotalRisk)}). Enable Max Strategy Capacity to raise it higher.
                      </span>
                    </div>
                  )}

                  {activePlan.capacityClampedByRiskFloor && (
                    <div className="rounded-xl border border-amber/35 bg-amber/8 px-3 py-2 flex items-start gap-2 text-[11px] text-amber leading-snug">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <span>
                        Max Strategy Capacity cannot drop below unchanged Risk per Trade ({formatRiskPct(activePlan.currentRiskPerTrade)}). Enable Risk per Trade to reduce further.
                      </span>
                    </div>
                  )}

                  {!isDemote && !confirmItem.qualifiesForPromotion && activePlan.hasRiskChanges && (
                    <div className="rounded-xl border border-amber/35 bg-amber/8 px-3 py-2 flex items-start gap-2 text-[11px] text-amber leading-snug">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <span>
                        Past {safeWindowDays}-day net P&amp;L is not positive ({fmtUSD(confirmItem.netPnl)}). Confirm only if you intentionally want to increase this strategy&apos;s risk limits.
                      </span>
                    </div>
                  )}

                  {isDemote && confirmItem.qualifiesForPromotion && activePlan.hasRiskChanges && (
                    <div className="rounded-xl border border-amber/35 bg-amber/8 px-3 py-2 flex items-start gap-2 text-[11px] text-amber leading-snug">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <span>
                        Past {safeWindowDays}-day net P&amp;L is positive (+{fmtUSD(confirmItem.netPnl)}). Confirm only if you intentionally want to reduce this strategy&apos;s risk limits.
                      </span>
                    </div>
                  )}

                  {!isDemote && !activePlan.riskClampedByCapacity && (activePlan.maxRiskClampedByCap || activePlan.riskClampedByCap) && (
                    <div className="rounded-xl border border-border/70 bg-background/50 px-3 py-2 flex items-start gap-2 text-[11px] text-dim leading-snug">
                      <AlertTriangle size={14} className="text-amber shrink-0 mt-0.5" />
                      <span>
                        Scaled value exceeded maximum bounds and was clamped cleanly to {formatRiskPct(activePlan.nextRiskPerTrade)} / {formatRiskPct(activePlan.nextMaxTotalRisk)} (100% max).
                      </span>
                    </div>
                  )}

                  {isDemote && !activePlan.capacityClampedByRiskFloor && (activePlan.maxRiskClampedByMin || activePlan.riskClampedByMin) && (
                    <div className="rounded-xl border border-border/70 bg-background/50 px-3 py-2 flex items-start gap-2 text-[11px] text-dim leading-snug">
                      <AlertTriangle size={14} className="text-amber shrink-0 mt-0.5" />
                      <span>
                        Scaled value reached minimum bounds and was clamped cleanly to {formatRiskPct(activePlan.nextRiskPerTrade)} / {formatRiskPct(activePlan.nextMaxTotalRisk)} (0.01% / 0.1% min).
                      </span>
                    </div>
                  )}

                  {!isDemote && activePlan.hardCapWarning && (
                    <div className="rounded-xl border border-amber/35 bg-amber/8 px-3 py-2 flex items-start gap-2 text-[11px] text-amber leading-snug">
                      <ShieldAlert size={14} className="shrink-0 mt-0.5" />
                      <span>
                        Risk Hardening is enabled with a {formatRiskPct(activePlan.maxSingleTradeRiskPct)} single-trade ceiling; new risk per trade ({formatRiskPct(activePlan.nextRiskPerTrade)}) exceeds that hardening cap.
                      </span>
                    </div>
                  )}

                  {!isDemote && isLiveTarget && activePlan.hasRiskChanges && (
                    <div className="rounded-xl border border-red/35 bg-red/8 px-3 py-2 flex items-start gap-2 text-[11px] text-red leading-snug">
                      <ShieldAlert size={14} className="shrink-0 mt-0.5" />
                      <span>
                        Live mode capital risk will increase immediately upon confirmation.
                      </span>
                    </div>
                  )}

                  {/* Apply Targets */}
                  <div className="flex flex-col gap-2 pt-0.5">
                    {isActive ? (
                      <div className="flex flex-col gap-1.5">
                        <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-border/60 bg-background/45 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={updateActiveOpt}
                            onChange={(e) => setUpdateActiveOpt(e.target.checked)}
                            className="mt-0.5 w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                          />
                          <div className="flex flex-col min-w-0">
                            <span className="text-xs font-semibold text-text">
                              Update active {locationFlags.isActiveBase ? 'Base Strategy' : `Variant #${locationFlags.variantIndex + 1}`}
                            </span>
                            <span className="text-[11px] text-dim">
                              {sessionActive
                                ? 'Hot-reloads running session settings immediately'
                                : 'Saves selected changes to active draft'}
                            </span>
                          </div>
                        </label>

                        {isDemote && updateActiveOpt && (
                          <label className="flex items-start gap-2.5 p-2.5 pl-4 rounded-xl border border-amber/30 bg-amber/[0.04] cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={pauseStrategyOpt}
                              onChange={(e) => setPauseStrategyOpt(e.target.checked)}
                              className="mt-0.5 w-4 h-4 rounded border-border accent-amber cursor-pointer shrink-0"
                            />
                            <div className="flex flex-col min-w-0">
                              <span className="text-xs font-semibold text-text">
                                {activePlan.hasRiskChanges || selectedSlPlan?.hasChange
                                  ? 'Also pause strategy in active config'
                                  : 'Pause strategy in active config'}
                              </span>
                              <span className="text-[11px] text-dim">
                                Halts new entries for &quot;{confirmItem.strategyLabel}&quot; while keeping existing exits managed
                              </span>
                            </div>
                          </label>
                        )}
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-xl border border-border/60 bg-background/45 flex flex-col gap-2">
                        <label className={cn(
                          'flex items-start gap-2.5 select-none',
                          canActivateWhileIdleOrMatching ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
                        )}>
                          <input
                            type="checkbox"
                            disabled={!canActivateWhileIdleOrMatching}
                            checked={activateInactiveOpt}
                            onChange={(e) => setActivateInactiveOpt(e.target.checked)}
                            className="mt-0.5 w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                          />
                          <div className="flex flex-col min-w-0">
                            <span className="text-xs font-semibold text-text">
                              Also activate in {sessionActive ? 'running session' : 'active configuration'}
                            </span>
                            <span className="text-[11px] text-dim">
                              {canActivateWhileIdleOrMatching
                                ? 'Not currently loaded as base or variant'
                                : `Running session is in ${String(locationFlags?.activeConfigMode || '').toUpperCase()} mode`}
                            </span>
                          </div>
                        </label>
                        {activateInactiveOpt && canActivateWhileIdleOrMatching && (
                          <div className="grid grid-cols-2 gap-1.5 pl-6">
                            <button
                              type="button"
                              onClick={() => setActivationMode('variant')}
                              className={cn(
                                'min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer',
                                activationMode === 'variant'
                                  ? 'bg-violet-500/15 border-violet-500/45 text-violet-200'
                                  : 'bg-background/60 border-border/60 text-dim hover:text-text'
                              )}
                            >
                              Add as Variant
                            </button>
                            <button
                              type="button"
                              onClick={() => setActivationMode('base')}
                              className={cn(
                                'min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer',
                                activationMode === 'base'
                                  ? 'bg-accent/15 border-accent/45 text-accent'
                                  : 'bg-background/60 border-border/60 text-dim hover:text-text'
                              )}
                            >
                              Load as Base
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {hasPresetApplicableChanges && (
                      <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-border/60 bg-background/45 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={savePresetOpt}
                          onChange={(e) => setSavePresetOpt(e.target.checked)}
                          className="mt-0.5 w-4 h-4 rounded border-border accent-accent cursor-pointer shrink-0"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="text-xs font-semibold text-text">
                            {locationFlags?.hasPreset
                              ? `Update preset "${locationFlags.matchedPreset.name}"`
                              : `Save as preset "${confirmItem.strategyLabel}"`}
                          </span>
                          <span className="text-[11px] text-dim">
                            Persists selected {changeSummary.summaryLabel || 'config'} changes in Presets Library
                          </span>
                        </div>
                      </label>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
                    <Dialog.Close asChild disabled={submitting}>
                      <Btn
                        type="button"
                        variant="ghost"
                        disabled={submitting}
                        className="flex-1 min-h-[42px] sm:min-h-[36px] text-xs"
                      >
                        Cancel
                      </Btn>
                    </Dialog.Close>
                    <Btn
                      type="button"
                      variant="primary"
                      loading={submitting}
                      disabled={submitting || nothingSelected || blockedBySustainability}
                      onClick={handleConfirmSubmit}
                      className={cn(
                        'flex-1 min-h-[42px] sm:min-h-[36px] text-xs font-semibold',
                        isDemote
                          ? 'bg-amber text-black hover:bg-amber/90'
                          : requiresSustainabilityOverride
                            ? 'bg-amber text-black hover:bg-amber/90'
                            : 'bg-accent text-white'
                      )}
                    >
                      <Check size={14} />
                      <span>
                        {blockedBySustainability
                          ? 'Acknowledge Warning to Apply'
                          : changeSummary.hasAnyChange
                            ? `Apply ${changeSummary.summaryLabel}`
                            : 'Select a Change'}
                      </span>
                    </Btn>
                  </div>
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>
    );
  };

  // Empty review window state: quiet summary bar with quick cycle switcher + Timeline access
  if (strategies.length === 0) {
    const showEmptyTimeline = isExpanded && activeTab === 'timeline';
    return (
      <section
        data-testid="past-week-promotion-panel"
        aria-label={`Past ${safeWindowDays} Days Strategy Promotion and Demotion`}
        className={cn(
          'rounded-2xl border border-border/45 bg-surface/35 overflow-hidden transition-colors',
          className
        )}
      >
        <div className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <TrendingUp size={14} className="text-dim shrink-0" />
            <span className="font-semibold text-text truncate">
              Past {safeWindowDays} Days Risk Review
            </span>
            <span aria-hidden="true" className="text-dim/40">·</span>
            <span className="text-[11px] text-dim truncate">
              No closed {modeLabel.toLowerCase()} trades in the last {safeWindowDays} days
            </span>
            {timelineCue.count > 0 && timelineCue.lastAgeLabel && (
              <>
                <span aria-hidden="true" className="text-dim/40 hidden sm:inline">·</span>
                <span className="text-[11px] font-mono tabular-nums text-dim hidden sm:inline">
                  Last change {timelineCue.lastAgeLabel} ({timelineCue.promotes}↑ {timelineCue.demotes}↓{timelineCue.configs > 0 ? ` ${timelineCue.configs} cfg` : ''})
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <div
              role="group"
              aria-label="Review cycle window"
              className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-background/55 border border-border/50"
            >
              {REVIEW_CYCLE_PRESETS.map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setReviewWindowDays(days)}
                  aria-pressed={safeWindowDays === days}
                  className={cn(
                    'min-h-[26px] px-1.5 rounded-md text-[10.5px] font-mono tabular-nums font-semibold transition-colors cursor-pointer',
                    safeWindowDays === days
                      ? 'bg-accent/15 text-accent'
                      : 'text-dim hover:text-text'
                  )}
                >
                  {days}D
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="toggle-promotion-timeline-btn"
              aria-expanded={showEmptyTimeline}
              onClick={() => {
                if (showEmptyTimeline) {
                  setIsExpanded(false);
                } else {
                  openTimelineTab();
                }
              }}
              className={cn(
                'min-h-[34px] sm:min-h-[28px] px-2.5 rounded-xl border text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                showEmptyTimeline
                  ? 'bg-accent/15 border-accent/40 text-accent'
                  : 'bg-background/60 border-border/60 text-dim hover:text-text hover:border-border'
              )}
            >
              <History size={12} className="shrink-0" />
              <span>Timeline{timelineCue.count > 0 ? ` (${timelineCue.count})` : ''}</span>
            </button>
          </div>
        </div>

        <SmoothCollapse isOpen={showEmptyTimeline}>
          {showEmptyTimeline && (
            <div className="px-3 pb-3 sm:px-4 sm:pb-3.5 pt-2 border-t border-border/35 bg-background/20">
              <PromotionTimelinePanel
                events={promotionEvents}
                trades={trades}
                sessions={sessions}
                mode={normalizedMode}
                loading={promotionEventsLoading}
                compact={compact}
                selectedEventId={selectedEventId}
                onSelectEvent={onSelectEvent}
                onJumpToChart={onJumpToChart}
              />
            </div>
          )}
        </SmoothCollapse>

        {renderConfirmDialog()}
      </section>
    );
  }

  // Collapsed headline candidate: when waitFullCycle is on and any strategy has completed its cycle,
  // prioritize the #1 ready winner (or worst ready drag); otherwise surface the top leader/drag with its upcoming countdown.
  const readyStrategies = waitFullCycle
    ? strategies.filter((s) => s.cycleStatus?.isCycleComplete)
    : [];
  const featuredItem = (() => {
    if (waitFullCycle && readyStrategies.length > 0) {
      const topReadyWinner = readyStrategies.find((s) => s.qualifiesForPromotion);
      if (topReadyWinner) return topReadyWinner;
      for (let i = readyStrategies.length - 1; i >= 0; i--) {
        if (readyStrategies[i].qualifiesForDemotion) return readyStrategies[i];
      }
      return readyStrategies[0];
    }
    return topStrategy && !topStrategy.qualifiesForPromotion && worstUnderperformer
      ? worstUnderperformer
      : topStrategy;
  })();

  const featuredCycle = featuredItem?.cycleStatus || null;
  const featuredIsMidCycle = Boolean(featuredCycle && !featuredCycle.isCycleComplete);
  const featuredIsEarlyGated = Boolean(waitFullCycle && featuredIsMidCycle);
  const featuredIsDemote = Boolean(
    featuredItem?.qualifiesForDemotion && !featuredItem?.qualifiesForPromotion
  );
  const featuredPlan = featuredIsDemote ? featuredItem?.demoteRiskPlan : featuredItem?.riskPlan;
  const featuredRiskAtBound = featuredIsDemote ? featuredPlan?.isAtMinCap : featuredPlan?.isAtMaxCap;
  const featuredCanTuneOther = Boolean(
    featuredItem && (
      slScalableByLabel.get(featuredItem.strategyLabel) ||
      (featuredIsDemote && featuredItem.locationFlags?.isActive)
    )
  );
  const featuredAtBound = Boolean(featuredRiskAtBound && !featuredCanTuneOther);
  const featuredSustainability = featuredItem?.sustainability || null;
  const featuredUnsustainable = Boolean(
    !featuredIsDemote && featuredItem?.qualifiesForPromotion && featuredSustainability?.status === 'unsustainable'
  );
  const featuredForecast = featuredCycle
    ? getUpcomingForecast(featuredCycle, null, featuredSustainability)
    : null;

  return (
    <section
      data-testid="past-week-promotion-panel"
      aria-label={`Past ${safeWindowDays} Days Strategy Promotion and Demotion`}
      className={cn(
        'rounded-2xl border border-border/55 bg-surface/45 transition-colors overflow-hidden',
        className
      )}
    >
      {/* Compact Header & Featured Leader/Drag Inline Summary */}
      <div className={cn('px-3 flex flex-col gap-2', compact ? 'py-2' : 'py-2.5 sm:px-4 sm:py-3')}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {featuredIsDemote
              ? <TrendingDown size={15} className="text-amber shrink-0" />
              : featuredUnsustainable
                ? <AlertTriangle size={15} className="text-amber shrink-0" />
                : <TrendingUp size={15} className="text-green shrink-0" />}
            <div className="min-w-0 flex-1 flex flex-col">
              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                <span className="font-bold text-text tracking-tight">
                  Past {safeWindowDays} Days Risk Review
                </span>
                <span aria-hidden="true" className="text-dim/40">·</span>
                <span className="font-mono text-[11px] text-dim tabular-nums">
                  {modeLabel} · {summary.profitableCount} up
                  {summary.unsustainableCount > 0 ? (
                    <span className="text-amber"> ({summary.unsustainableCount} fragile)</span>
                  ) : ''}
                  {' '}· {summary.underperformingCount} down
                  {waitFullCycle && typeof summary.readyCount === 'number'
                    ? ` · ${summary.readyCount} ready${summary.upcomingCount > 0 ? ` · ${summary.upcomingCount} upcoming` : ''}`
                    : ''}
                  {timelineCue.count > 0 && timelineCue.lastAgeLabel
                    ? ` · Last ${timelineCue.lastAgeLabel}`
                    : ''}
                </span>
              </div>

              {!isExpanded && featuredItem && featuredPlan && (
                <div className="text-[11px] font-mono tabular-nums text-dim flex items-center gap-x-1.5 gap-y-0.5 flex-wrap mt-0.5">
                  <span className="text-text font-semibold truncate max-w-[180px] sm:max-w-[260px]">
                    #{featuredItem.rank} {featuredItem.strategyLabel}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span className={cn('font-bold', pnlClass(featuredItem.netPnl))}>
                    {featuredItem.netPnl > 0 ? `+${fmtUSD(featuredItem.netPnl)}` : fmtUSD(featuredItem.netPnl)}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span>{featuredItem.winRate.toFixed(0)}% WR</span>
                  <span aria-hidden="true" className="opacity-40 hidden xs:inline">·</span>
                  <span className="hidden xs:inline">{featuredItem.profitFactor.toFixed(2)} PF</span>
                  {Number.isFinite(featuredItem.sharpeRatio) && (
                    <>
                      <span aria-hidden="true" className="opacity-40 hidden sm:inline">·</span>
                      <span className={cn('hidden sm:inline', getSharpeToneClass(featuredItem.sharpeRatio))}>
                        Sh {featuredItem.sharpeRatio.toFixed(2)}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span className={cn('font-semibold', featuredIsDemote || featuredUnsustainable ? 'text-amber' : 'text-accent')}>
                    {formatRiskPct(featuredPlan.currentRiskPerTrade)}→{formatRiskPct(featuredPlan.nextRiskPerTrade)}
                  </span>
                  <span className="text-dim/75">
                    ({formatRiskPct(featuredPlan.currentMaxTotalRisk)}→{formatRiskPct(featuredPlan.nextMaxTotalRisk)} cap)
                  </span>
                  {featuredUnsustainable && featuredSustainability?.primaryShortLabel && (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span
                        data-testid="collapsed-unsustainable-badge"
                        className="text-amber font-semibold"
                        title={featuredSustainability.primaryReason || undefined}
                      >
                        Unsustainable ({featuredSustainability.primaryShortLabel})
                      </span>
                    </>
                  )}
                  {featuredIsMidCycle && featuredForecast && (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span
                        data-testid="collapsed-upcoming-forecast"
                        className={cn('font-semibold', featuredForecast.toneClass)}
                      >
                        {featuredForecast.shortText}
                      </span>
                      <span className="text-dim">
                        ({formatDurationCompact(featuredCycle.remainingMs)} left)
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
            {!isExpanded && featuredItem && (
              <button
                type="button"
                data-testid={featuredIsDemote ? 'demote-featured-strategy-btn' : 'promote-top-strategy-btn'}
                disabled={featuredAtBound || isBusy}
                onClick={() => openConfirmModal(featuredItem, featuredIsDemote ? 'demote' : 'promote')}
                title={
                  featuredUnsustainable && featuredSustainability?.primaryReason
                    ? `Unsustainable for 2×: ${featuredSustainability.primaryReason} — click to review options`
                    : featuredIsEarlyGated && featuredCycle
                      ? `${formatDurationCompact(featuredCycle.remainingMs)} left in ${safeWindowDays}d cycle — click to override early`
                      : undefined
                }
                className={cn(
                  'min-h-[38px] sm:min-h-[32px] px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                  featuredAtBound
                    ? 'bg-background/40 border-border/50 text-dim cursor-not-allowed'
                    : featuredIsEarlyGated
                      ? featuredIsDemote || featuredUnsustainable
                        ? 'bg-background/70 border-amber/30 text-amber/90 hover:bg-amber/15'
                        : 'bg-background/70 border-border/70 text-dim hover:text-text hover:border-green/40'
                      : featuredIsDemote
                        ? 'bg-amber/15 border-amber/40 text-amber hover:bg-amber/25'
                        : featuredUnsustainable
                          ? 'bg-amber/12 border-amber/40 text-amber hover:bg-amber/20'
                          : featuredItem.qualifiesForPromotion
                            ? 'bg-green/15 border-green/40 text-green hover:bg-green/25'
                            : 'bg-background/70 border-border/70 text-text hover:border-accent/45 hover:text-accent'
                )}
              >
                <span>
                  {promotingLabel === featuredItem.strategyLabel
                    ? (featuredIsDemote ? 'Demoting...' : 'Promoting...')
                    : featuredAtBound
                      ? (featuredIsDemote ? 'At Min Floor' : 'At 100% Cap')
                      : featuredRiskAtBound
                        ? (featuredIsDemote ? 'Tune / Pause' : 'Tune SL')
                        : featuredUnsustainable
                          ? 'Review 2×'
                          : featuredIsEarlyGated
                            ? (featuredIsDemote ? 'Early 0.5×' : 'Early 2×')
                            : (featuredIsDemote ? 'Demote 0.5×' : 'Promote 2×')}
                </span>
              </button>
            )}

            {!isExpanded && worstUnderperformer && topStrategy?.qualifiesForPromotion && worstUnderperformer.strategyLabel !== featuredItem?.strategyLabel && (
              <button
                type="button"
                data-testid="demote-drag-strategy-btn"
                disabled={worstUnderperformer.demoteRiskPlan.isAtMinCap || isBusy}
                onClick={() => openConfirmModal(worstUnderperformer, 'demote')}
                title={`Halve risk for #${worstUnderperformer.rank} ${worstUnderperformer.strategyLabel} (${fmtUSD(worstUnderperformer.netPnl)})`}
                className={cn(
                  'min-h-[38px] sm:min-h-[32px] px-2.5 rounded-xl text-xs font-semibold border transition-colors hidden md:flex items-center gap-1 whitespace-nowrap cursor-pointer focus-visible:ring-2 focus-visible:ring-amber focus-visible:outline-none',
                  worstUnderperformer.demoteRiskPlan.isAtMinCap
                    ? 'bg-background/40 border-border/50 text-dim cursor-not-allowed'
                    : 'bg-amber/10 border-amber/35 text-amber hover:bg-amber/20'
                )}
              >
                <span>
                  {waitFullCycle && worstUnderperformer.cycleStatus && !worstUnderperformer.cycleStatus.isCycleComplete
                    ? 'Early 0.5×'
                    : 'Demote 0.5×'}
                </span>
              </button>
            )}

            {!isExpanded && (
              <button
                type="button"
                data-testid="toggle-promotion-timeline-btn"
                onClick={openTimelineTab}
                title="View promotion & demotion timeline with timestamps, duration, and metrics"
                className="min-h-[38px] sm:min-h-[32px] px-2.5 rounded-xl border text-xs font-semibold bg-background/60 border-border/60 text-dim hover:text-text hover:border-border flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
              >
                <History size={12} className="shrink-0" />
                <span className="hidden xs:inline">Timeline</span>
                {timelineCue.count > 0 && (
                  <span className="font-mono tabular-nums text-[11px]">({timelineCue.count})</span>
                )}
              </button>
            )}

            <button
              type="button"
              data-testid="toggle-past-week-promotion"
              aria-expanded={isExpanded}
              onClick={() => setIsExpanded((prev) => !prev)}
              className={cn(
                'min-h-[38px] sm:min-h-[32px] px-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                isExpanded
                  ? 'bg-accent/15 border-accent/40 text-accent'
                  : 'bg-background/60 border-border/60 text-dim hover:text-text hover:border-border'
              )}
            >
              <span>{isExpanded ? 'Hide' : `All (${strategies.length})`}</span>
              <ChevronDown
                size={13}
                className={cn('transition-transform duration-200', isExpanded && 'rotate-180')}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Expanded Content: Segmented Review vs Promotion & Demotion Timeline */}
      <SmoothCollapse isOpen={isExpanded}>
        <div className="px-3 pb-3 sm:px-4 sm:pb-3.5 pt-2 border-t border-border/35 flex flex-col gap-2.5 bg-background/20">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div
              role="tablist"
              aria-label="Promotion panel sections"
              className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-background/55 border border-border/50"
            >
              {[
                { id: 'review', label: `${safeWindowDays}D Review (${strategies.length})` },
                { id: 'timeline', label: `Timeline (${timelineCue.count})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  data-testid={`promotion-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'relative overflow-hidden min-h-[30px] sm:min-h-[26px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    activeTab === tab.id ? 'text-accent' : 'text-dim hover:text-text'
                  )}
                >
                  {activeTab === tab.id && (
                    <MotionSegmentedPill
                      layoutId={`${storageKey}-section-tab`}
                      className="rounded-lg bg-accent/15 border border-accent/35 z-0"
                    />
                  )}
                  <span className="relative z-10 inline-flex items-center gap-1">
                    {tab.id === 'timeline' && <History size={11} className="shrink-0" />}
                    {tab.label}
                  </span>
                </button>
              ))}
            </div>

            {activeTab === 'review' && summary.profitableCount > 0 && summary.underperformingCount > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {[
                  { id: 'all', label: `All (${strategies.length})` },
                  { id: 'winners', label: `Winners (${summary.profitableCount})` },
                  { id: 'underperformers', label: `Underperformers (${summary.underperformingCount})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setReviewFilter(tab.id)}
                    aria-pressed={reviewFilter === tab.id}
                    className={cn(
                      'relative overflow-hidden min-h-[30px] sm:min-h-[26px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer',
                      reviewFilter === tab.id
                        ? 'border-accent/40 text-accent'
                        : 'bg-background/50 border-border/50 text-dim hover:text-text'
                    )}
                  >
                    {reviewFilter === tab.id && (
                      <MotionSegmentedPill
                        layoutId="past-week-review-filter"
                        className="rounded-lg bg-accent/15 z-0"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {activeTab === 'review' && (
            <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5 text-[11px]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-dim font-medium">Review cycle</span>
                <div
                  role="group"
                  aria-label="Review cycle duration"
                  className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-background/55 border border-border/50"
                >
                  {REVIEW_CYCLE_PRESETS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      data-testid={`review-cycle-preset-${days}d`}
                      aria-pressed={safeWindowDays === days}
                      onClick={() => setReviewWindowDays(days)}
                      className={cn(
                        'min-h-[26px] px-2 rounded-md text-[11px] font-mono tabular-nums font-semibold transition-colors cursor-pointer',
                        safeWindowDays === days
                          ? 'bg-accent/15 text-accent'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      {days}D
                    </button>
                  ))}
                </div>
                <label className="inline-flex items-center gap-1 px-2 min-h-[28px] rounded-lg bg-background/55 border border-border/50 focus-within:border-accent/50 transition-colors">
                  <input
                    type="number"
                    min={1}
                    max={90}
                    inputMode="numeric"
                    data-testid="review-cycle-custom-input"
                    aria-label="Custom review cycle days (1 to 90)"
                    placeholder="Custom"
                    value={customDaysInput}
                    onChange={(e) => setCustomDaysInput(e.target.value)}
                    onBlur={(e) => commitCustomDays(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitCustomDays(e.currentTarget.value);
                      }
                    }}
                    className="w-12 bg-transparent text-[11px] font-mono tabular-nums text-text placeholder:text-dim/70 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <span className="text-[10.5px] font-mono text-dim">d</span>
                </label>
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                {strategies.length > 1 && (
                  <div className="flex items-center gap-1" role="group" aria-label="Sort strategies by">
                    <span className="text-dim font-medium">Sort</span>
                    <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-background/55 border border-border/50">
                      {SORT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`promotion-sort-${opt.id}`}
                          aria-pressed={sortBy === opt.id}
                          onClick={() => setSortBy(opt.id)}
                          className={cn(
                            'min-h-[24px] px-1.5 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer',
                            sortBy === opt.id
                              ? 'bg-accent/15 text-accent'
                              : 'text-dim hover:text-text'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <label className="inline-flex items-center gap-1.5 text-[11px] text-dim hover:text-text cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="wait-full-cycle-toggle"
                    checked={Boolean(waitFullCycle)}
                    onChange={(e) => setWaitFullCycle(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer"
                  />
                  <span>Wait full {safeWindowDays}d cycle</span>
                </label>
                <span className="font-mono tabular-nums text-[10.5px] text-dim">
                  Ready <strong className="text-text">{summary.readyCount ?? 0}</strong>
                  <span aria-hidden="true" className="mx-1 opacity-40">·</span>
                  Upcoming <strong className="text-text">{summary.upcomingCount ?? 0}</strong>
                </span>
              </div>
            </div>
          )}

          {activeTab === 'timeline' ? (
            isExpanded && (
              <PromotionTimelinePanel
                events={promotionEvents}
                trades={trades}
                sessions={sessions}
                mode={normalizedMode}
                loading={promotionEventsLoading}
                compact={compact}
                onSwitchToReview={() => setActiveTab('review')}
                selectedEventId={selectedEventId}
                onSelectEvent={onSelectEvent}
                onJumpToChart={onJumpToChart}
              />
            )
          ) : (

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {filteredStrategies.map((item) => {
              const role = getRoleDescriptor(item);
              const primaryIsDemote = item.qualifiesForDemotion;
              const primaryPlan = primaryIsDemote ? item.demoteRiskPlan : item.riskPlan;
              const secondaryPlan = primaryIsDemote ? item.riskPlan : item.demoteRiskPlan;
              const isScalingThis = promotingLabel === item.strategyLabel;
              const canScaleSlForItem = Boolean(slScalableByLabel.get(item.strategyLabel));
              const primaryRiskAtBound = primaryIsDemote ? primaryPlan.isAtMinCap : primaryPlan.isAtMaxCap;
              const primaryAtBound = Boolean(
                primaryRiskAtBound && !canScaleSlForItem && !(primaryIsDemote && item.locationFlags?.isActive)
              );
              const secondaryRiskAtBound = primaryIsDemote ? secondaryPlan.isAtMaxCap : secondaryPlan.isAtMinCap;
              const secondaryAtBound = Boolean(
                secondaryRiskAtBound && !canScaleSlForItem && !(!primaryIsDemote && item.locationFlags?.isActive)
              );
              const slRec = slSensitivityByStrategy.get(item.strategyLabel)?.recommendation || null;
              const cycleStatus = item.cycleStatus || null;
              const isMidCycle = Boolean(cycleStatus && !cycleStatus.isCycleComplete);
              const isEarlyGated = Boolean(waitFullCycle && isMidCycle);
              const itemSustainability = item.sustainability || null;
              const isUnsustainable = Boolean(
                !primaryIsDemote && item.qualifiesForPromotion && itemSustainability?.status === 'unsustainable'
              );
              const isCaution = Boolean(
                !primaryIsDemote && item.qualifiesForPromotion && itemSustainability?.status === 'caution'
              );
              const forecast = cycleStatus ? getUpcomingForecast(cycleStatus, slRec, itemSustainability) : null;

              return (
                <div
                  key={item.strategyLabel}
                  data-testid={`promotion-strategy-card-${item.rank}`}
                  className={cn(
                    'rounded-xl border p-2.5 sm:p-3 flex flex-col gap-2 transition-colors',
                    item.qualifiesForPromotion && !isUnsustainable && item.rank === 1
                      ? 'border-green/35 bg-green/[0.03]'
                      : isUnsustainable
                        ? 'border-amber/35 bg-amber/[0.03]'
                        : item.qualifiesForDemotion
                          ? 'border-amber/30 bg-amber/[0.025]'
                          : 'border-border/55 bg-surface/65'
                  )}
                >
                  {/* Top Row: Rank + Strategy Label + Net P&L */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <div className="flex items-center gap-1.5 text-[10.5px] leading-none flex-wrap">
                        <span className="font-mono font-bold text-dim tabular-nums">#{item.rank}</span>
                        <span aria-hidden="true" className="text-dim/40">·</span>
                        <span className={role.cls}>{role.label}</span>
                        <span aria-hidden="true" className="text-dim/40">·</span>
                        <span className="font-mono text-dim tabular-nums">
                          {item.slDesc.compactText} · {item.tpDesc.compactText}
                        </span>
                      </div>
                      <div className="text-xs sm:text-sm font-bold text-text truncate tracking-tight">
                        {item.strategyLabel}
                      </div>
                    </div>

                    <div className="flex flex-col items-end shrink-0 text-right font-mono tabular-nums">
                      <span className={cn('text-xs sm:text-sm font-bold leading-tight', pnlClass(item.netPnl))}>
                        {item.netPnl > 0 ? `+${fmtUSD(item.netPnl)}` : fmtUSD(item.netPnl)}
                      </span>
                      <span className="text-[10px] text-dim">
                        {item.tradesCount} {item.tradesCount === 1 ? 'trade' : 'trades'}
                      </span>
                    </div>
                  </div>

                  {/* Metrics + Scaled Risk Preview Row */}
                  <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-border/30 text-[11px] font-mono tabular-nums">
                    <div className="flex flex-col min-w-0">
                      <span className="text-[9.5px] font-sans text-dim leading-none mb-0.5">Win / PF / Sh</span>
                      <span className="text-text font-semibold truncate">
                        {item.winRate.toFixed(0)}% · {item.profitFactor.toFixed(2)}
                        {Number.isFinite(item.sharpeRatio) ? (
                          <span className={cn('ml-1', getSharpeToneClass(item.sharpeRatio))}>
                            · {item.sharpeRatio.toFixed(2)}
                          </span>
                        ) : ''}
                      </span>
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-[9.5px] font-sans text-dim leading-none mb-0.5">Risk / Trade</span>
                      <span className="font-semibold truncate flex items-center gap-1">
                        <span className="text-dim">{formatRiskPct(primaryPlan.currentRiskPerTrade)}</span>
                        <span className="text-dim/50">→</span>
                        <span className={primaryIsDemote || isUnsustainable ? 'text-amber' : 'text-accent'}>
                          {formatRiskPct(primaryPlan.nextRiskPerTrade)}
                        </span>
                      </span>
                    </div>
                    <div className="flex flex-col min-w-0 text-right">
                      <span className="text-[9.5px] font-sans text-dim leading-none mb-0.5">Max Strategy</span>
                      <span className="font-semibold truncate">
                        <span className="text-dim">{formatRiskPct(primaryPlan.currentMaxTotalRisk)}</span>
                        <span className="text-dim/50"> → </span>
                        <span className={primaryIsDemote || isUnsustainable ? 'text-amber' : 'text-green'}>
                          {formatRiskPct(primaryPlan.nextMaxTotalRisk)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Sustainability Warning Strip (when profitable strategy metrics are fragile/unsustainable for 2×) */}
                  {(isUnsustainable || isCaution) && itemSustainability?.flags?.length > 0 && (
                    <div
                      data-testid={`sustainability-badge-${item.rank}`}
                      className={cn(
                        'rounded-lg border px-2 py-1.5 flex items-start gap-1.5 text-[10.5px] leading-snug',
                        isUnsustainable
                          ? 'border-red/30 bg-red/[0.06] text-red'
                          : 'border-amber/30 bg-amber/[0.05] text-amber'
                      )}
                    >
                      {isUnsustainable
                        ? <ShieldAlert size={12} className="shrink-0 mt-0.5" />
                        : <AlertTriangle size={12} className="shrink-0 mt-0.5" />}
                      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-1.5 flex-wrap font-mono tabular-nums">
                          <span className="font-sans font-semibold">
                            {isUnsustainable ? 'Unsustainable for 2×' : 'Scaling caution'}
                          </span>
                          <span className="text-[10px] opacity-90 truncate">
                            {itemSustainability.flags.slice(0, 2).map((f) => f.shortLabel).join(' · ')}
                          </span>
                        </div>
                        {itemSustainability.safeAlternative && (
                          <span className="text-[10px] text-dim leading-tight">
                            {itemSustainability.safeAlternative}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Cycle Progress & Upcoming Action Forecast */}
                  {cycleStatus && forecast && (
                    <div
                      data-testid={`cycle-forecast-${item.rank}`}
                      className="flex flex-col gap-1 pt-1.5 border-t border-border/25 text-[10.5px] font-mono tabular-nums"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 text-dim min-w-0">
                          <Clock
                            size={11}
                            className={cn('shrink-0', isMidCycle ? 'text-dim' : 'text-green')}
                          />
                          {isMidCycle ? (
                            <span className="truncate">
                              {formatDurationDays(cycleStatus.elapsedMs)} / {safeWindowDays}d{' '}
                              <span className="text-dim/75">
                                ({cycleStatus.anchorType === 'last_change' ? 'since change' : 'since start'})
                              </span>{' '}
                              · {formatDurationCompact(cycleStatus.remainingMs)} left
                            </span>
                          ) : (
                            <span className="text-green font-semibold">
                              Ready · {safeWindowDays}d cycle complete
                            </span>
                          )}
                        </span>
                        <span className={cn('font-semibold whitespace-nowrap', forecast.toneClass)}>
                          {isMidCycle
                            ? forecast.text
                            : primaryIsDemote
                              ? `Action due: Demote 0.5×${slRec?.favorable && slRec?.canApplyToConfig ? ` + ${slRec.recommendedScale}× SL` : ''}`
                              : item.qualifiesForPromotion
                                ? isUnsustainable
                                  ? `Action due: Hold (Unsustainable)${slRec?.favorable && slRec?.canApplyToConfig ? ` · ${slRec.recommendedScale}× SL` : ''}`
                                  : `Action due: Promote 2×${slRec?.favorable && slRec?.canApplyToConfig ? ` + ${slRec.recommendedScale}× SL` : ''}`
                                : 'Action due: Hold'}
                        </span>
                      </div>
                      {isMidCycle && (
                        <div
                          className="h-1 w-full rounded-full bg-background/80 overflow-hidden"
                          role="progressbar"
                          aria-valuenow={cycleStatus.progressPct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`${safeWindowDays}-day review cycle progress`}
                        >
                          <div
                            className={cn('h-full rounded-full transition-[width] duration-300', forecast.barClass)}
                            style={{ width: `${Math.max(4, cycleStatus.progressPct)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Action Footer */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/30">
                    <span className="text-[10.5px] text-dim truncate">
                      {item.avgR !== null ? (
                        <span className="font-mono tabular-nums">
                          Avg {item.avgR >= 0 ? '+' : ''}{item.avgR.toFixed(2)}R
                        </span>
                      ) : (
                        <span>{safeWindowDays}D window</span>
                      )}
                      {slRec?.favorable && slRec?.canApplyToConfig && slRec?.bestScenario && (
                        <span className="font-mono tabular-nums text-green font-medium">
                          {' '}· {slRec.recommendedScale}× SL +{slRec.bestScenario.deltaPfPct.toFixed(0)}% PF
                        </span>
                      )}
                      {!primaryIsDemote && primaryPlan.hardCapWarning && ' · Exceeds hardening cap'}
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid={primaryIsDemote ? `promote-card-btn-${item.rank}` : `demote-card-btn-${item.rank}`}
                        disabled={secondaryAtBound || isBusy}
                        onClick={() => openConfirmModal(item, primaryIsDemote ? 'promote' : 'demote')}
                        title={primaryIsDemote ? 'Promote (2× Risk)' : 'Demote (0.5× Risk)'}
                        className={cn(
                          'min-h-[38px] sm:min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                          secondaryAtBound
                            ? 'bg-background/30 border-border/40 text-dim/50 cursor-not-allowed'
                            : primaryIsDemote
                              ? 'bg-background/60 border-border/60 text-dim hover:text-green hover:border-green/40'
                              : 'bg-background/60 border-border/60 text-dim hover:text-amber hover:border-amber/40'
                        )}
                      >
                        {primaryIsDemote ? '2×' : '0.5×'}
                      </button>

                      <button
                        type="button"
                        data-testid={primaryIsDemote ? `demote-card-btn-${item.rank}` : `promote-card-btn-${item.rank}`}
                        disabled={primaryAtBound || isBusy}
                        onClick={() => openConfirmModal(item, primaryIsDemote ? 'demote' : 'promote')}
                        title={
                          isUnsustainable && itemSustainability?.primaryReason
                            ? `Unsustainable for 2×: ${itemSustainability.primaryReason} — click to review options`
                            : isEarlyGated && cycleStatus
                              ? `${formatDurationCompact(cycleStatus.remainingMs)} remaining in ${safeWindowDays}d cycle — click to override early`
                              : undefined
                        }
                        className={cn(
                          'min-h-[38px] sm:min-h-[32px] px-3 rounded-lg text-xs font-semibold border transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                          primaryAtBound
                            ? 'bg-background/40 border-border/50 text-dim cursor-not-allowed'
                            : isEarlyGated
                              ? primaryIsDemote || isUnsustainable
                                ? 'bg-background/70 border-amber/30 text-amber/90 hover:bg-amber/15'
                                : 'bg-background/70 border-border/70 text-dim hover:text-text hover:border-green/40'
                              : primaryIsDemote
                                ? 'bg-amber/15 border-amber/40 text-amber hover:bg-amber/25'
                                : isUnsustainable
                                  ? 'bg-amber/12 border-amber/40 text-amber hover:bg-amber/20'
                                  : item.qualifiesForPromotion
                                    ? 'bg-green/15 border-green/40 text-green hover:bg-green/25'
                                    : 'bg-background/70 border-border/70 text-text hover:border-accent/45 hover:text-accent'
                        )}
                      >
                        {!primaryAtBound && <Layers size={12} className="shrink-0" />}
                        <span>
                          {isScalingThis
                            ? (primaryIsDemote ? 'Demoting...' : 'Promoting...')
                            : primaryAtBound
                              ? (primaryIsDemote ? 'At Min Floor' : 'At 100% Cap')
                              : primaryRiskAtBound
                                ? (primaryIsDemote ? 'Tune / Pause' : 'Tune SL')
                                : isUnsustainable
                                  ? 'Review 2×'
                                  : isEarlyGated
                                    ? (primaryIsDemote ? 'Early 0.5× Risk' : 'Early 2× Risk')
                                    : (primaryIsDemote ? 'Demote 0.5× Risk' : 'Promote 2× Risk')}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          )}
        </div>
      </SmoothCollapse>

      {renderConfirmDialog()}
    </section>
  );
});

PastWeekPromotionPanel.displayName = 'PastWeekPromotionPanel';
