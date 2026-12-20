import React, { useMemo, useState, Suspense } from 'react';
import {
  FlaskConical,
  Play,
  Square,
  RotateCcw,
  X,
  Check,
  Sparkles,
  AlertTriangle,
  SlidersHorizontal,
  ArrowRight,
  ChevronDown,
  GitBranch,
  Pin,
  Eye,
  EyeOff,
  CandlestickChart,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Loader2,
  Trash2,
  BookOpen,
} from 'lucide-react';
import { cn, Tooltip } from './ui/primitives';
import { LiveProgressTicker } from './ui/LiveProgressTicker';
import { SmoothCollapse } from './ui/SmoothMotion';
import { fmtUSD } from '../lib/theme';
import { fmtR } from '../lib/analytics';
import { lazyWithRetry } from '../lib/lazy';
import { toggleEntrySignalWithExclusivity } from '../utils/entrySignalGroups';
import {
  getMarketReplaySignalGroups,
  formatWhatIfSignalLabel,
  isFilterWhatIfModified,
  WHAT_IF_SL_TYPES,
  WHAT_IF_TP_MODES,
  diffMarketDraftToPatch,
  parseRrSequenceInput,
  formatRrSequence,
} from '../utils/whatIfReplay';

const LazyTradeCandlestickChart = lazyWithRetry(() => import('./TradeCandlestickChart'));

const SCAN_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const TP_CAP_OPTIONS = [
  { label: 'Off', value: null },
  { label: '1.5R', value: 1.5 },
  { label: '2R', value: 2 },
  { label: '3R', value: 3 },
  { label: '4R', value: 4 },
];
const SL_CAP_OPTIONS = [
  { label: 'Off', value: null },
  { label: '-0.5R', value: -0.5 },
  { label: '-0.75R', value: -0.75 },
  { label: '-1.0R', value: -1.0 },
];
const BE_TRIGGER_OPTIONS = [
  { label: 'Off', value: null },
  { label: '0.5R', value: 0.5 },
  { label: '1.0R', value: 1.0 },
  { label: '1.5R', value: 1.5 },
];
const RISK_MULT_OPTIONS = [0.5, 1.0, 1.5, 2.0];
const MIN_SCORE_OPTIONS = [0, 50, 65, 80];
const SYMBOL_LIMIT_OPTIONS = [5, 8, 12, 15];
const PAGE_SIZE = 20;

function fmtSignedUsd(val) {
  const n = Number(val || 0);
  const sign = n > 0 ? '+' : '';
  return `${sign}${fmtUSD(n)}`;
}

function fmtSignedPct(val) {
  const n = Number(val || 0);
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(1)}%`;
}

function fmtCompactPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const abs = Math.abs(n);
  if (abs >= 10000) return `$${n.toFixed(1)}`;
  if (abs >= 100) return `$${n.toFixed(2)}`;
  if (abs >= 1) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(4)}`;
}

function fmtShortTs(ts) {
  if (!Number.isFinite(Number(ts))) return '—';
  const d = new Date(Number(ts));
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) +
    ' ' +
    d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtWindowLabel(windowRange, forkPoint) {
  const start = forkPoint && Number.isFinite(forkPoint.ts) ? forkPoint.ts : windowRange?.startTs;
  const end = windowRange?.endTs;
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return 'Current chart window';
  }
  const s = new Date(start).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const e = new Date(end).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const days = Math.max(1, Math.ceil((end - start) / 86400000));
  return `${s} – ${e} (${days}d)`;
}

function buildStageablePatch(mode, filterParams, marketDraftConfig, baseConfig) {
  if (mode === 'filter') {
    const patch = {};
    const parts = [];
    if (filterParams.signalLogic && filterParams.signalLogic !== 'actual') {
      patch.signal_logic = filterParams.signalLogic;
      parts.push(`Logic ${filterParams.signalLogic.toUpperCase()}`);
    }
    if (filterParams.entrySide && filterParams.entrySide !== 'actual') {
      patch.entry_side = filterParams.entrySide.toLowerCase();
      parts.push(`Side ${filterParams.entrySide}`);
    }
    if (filterParams.tpCapR && Number(filterParams.tpCapR) > 0) {
      patch.tp_ratio = Number(filterParams.tpCapR);
      parts.push(`TP ${filterParams.tpCapR}R`);
    }
    if (filterParams.breakevenTriggerR && Number(filterParams.breakevenTriggerR) > 0) {
      const beTrig = Number(filterParams.breakevenTriggerR);
      patch.tp_mode = 'exp_rr_seq';
      patch.live_rr_sequence = [beTrig, Number((beTrig + 1).toFixed(2)), Number((beTrig + 2).toFixed(2))];
      patch.exit_rr_sequence = [0.0, beTrig, Number((beTrig + 1).toFixed(2))];
      parts.push(`BE @ ${beTrig}R`);
    }
    if (Object.keys(patch).length === 0) return null;
    return {
      patch,
      scenario: {
        label: 'What-If Filter Patch',
        patchSummary: parts.join(' · '),
      },
    };
  }

  if (!marketDraftConfig) return null;
  const { patch, parts } = diffMarketDraftToPatch(marketDraftConfig, baseConfig);
  if (Object.keys(patch).length === 0) return null;
  return {
    patch,
    scenario: {
      label: 'What-If Market Replay',
      patchSummary: parts.join(' · '),
    },
  };
}

const WhatIfOverlayDrawer = React.memo(({
  mode = 'filter',
  onModeChange,
  filterParams,
  onFilterParamsChange,
  onResetFilter,
  capabilities,
  baseConfig,
  strategyLabel,
  windowRange,
  activeSummary,
  activeTimelineDetails,
  forkPoint = null,
  drawdownForkPoints = null,
  pickForkOnChart = false,
  onTogglePickForkOnChart,
  onSelectForkPoint,
  pinnedTimelines = [],
  focusedTimelineId = 'live',
  onFocusTimeline,
  onPinCurrentTimeline,
  onTogglePinnedVisibility,
  onRemovePinnedTimeline,
  inspectedDiff = null,
  onInspectDiff,
  marketReplayState,
  onMarketConfigDraftChange,
  onResetMarketDraft,
  onRunMarketReplay,
  onCancelMarketReplay,
  onClearMarketReplay,
  onApplyPatch,
  onClose,
}) => {
  const [showSignalPicker, setShowSignalPicker] = useState(true);
  const [drawerTab, setDrawerTab] = useState('rules'); // 'rules' | 'symbols' | 'timeline'
  const [symbolFilter, setSymbolFilter] = useState('ALL');
  const [diffStatusFilter, setDiffStatusFilter] = useState('diffs'); // 'diffs' | 'all' | 'skipped' | 'modified' | 'new'
  const [visibleRows, setVisibleRows] = useState(PAGE_SIZE);

  const signalGroups = useMemo(() => getMarketReplaySignalGroups(), []);
  const filterModified = useMemo(() => isFilterWhatIfModified(filterParams), [filterParams]);

  const baseSignalsSet = useMemo(
    () => new Set(Array.isArray(baseConfig?.enabled_signals) ? baseConfig.enabled_signals : []),
    [baseConfig?.enabled_signals]
  );

  const draftConfig = marketReplayState?.configDraft || {};
  const draftSignals = useMemo(
    () => (Array.isArray(draftConfig.enabled_signals) ? draftConfig.enabled_signals : []),
    [draftConfig.enabled_signals]
  );
  const draftSignalsSet = useMemo(() => new Set(draftSignals), [draftSignals]);

  const signalDiffCounts = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const s of draftSignalsSet) {
      if (!baseSignalsSet.has(s)) added++;
    }
    for (const s of baseSignalsSet) {
      if (!draftSignalsSet.has(s)) removed++;
    }
    return { added, removed };
  }, [draftSignalsSet, baseSignalsSet]);

  const stageable = useMemo(
    () => buildStageablePatch(mode, filterParams, draftConfig, baseConfig),
    [mode, filterParams, draftConfig, baseConfig]
  );

  const availableSymbols = useMemo(() => {
    if (Array.isArray(capabilities?.topSymbols) && capabilities.topSymbols.length > 0) {
      return capabilities.topSymbols;
    }
    return Array.isArray(baseConfig?.symbols) ? baseConfig.symbols : [];
  }, [capabilities?.topSymbols, baseConfig?.symbols]);

  const symbolLimit = Number(marketReplayState?.symbolLimit || 8);
  const effectiveSymbolCount = Math.min(symbolLimit, availableSymbols.length || symbolLimit);
  const isRunning = marketReplayState?.status === 'running';
  const progress = marketReplayState?.progress || null;

  const hasLiveOverlay =
    activeSummary &&
    ((mode === 'filter' && filterModified) || (mode === 'market' && marketReplayState?.status === 'done'));

  // Resolve focused timeline (live preview or one of the pinned timelines)
  const focusedTimeline = useMemo(() => {
    if (focusedTimelineId !== 'live') {
      const found = pinnedTimelines.find((t) => t.id === focusedTimelineId);
      if (found) return found;
    }
    if (activeTimelineDetails) {
      return {
        id: 'live',
        name: mode === 'market' ? 'Live Market Replay' : 'Live Filter Draft',
        color: '#a78bfa',
        summary: activeSummary,
        symbolBreakdown: activeTimelineDetails.symbolBreakdown || [],
        tradeDiffs: activeTimelineDetails.tradeDiffs || [],
      };
    }
    return null;
  }, [focusedTimelineId, pinnedTimelines, activeTimelineDetails, activeSummary, mode]);

  const focusedSymbols = focusedTimeline?.symbolBreakdown || [];
  const focusedDiffs = focusedTimeline?.tradeDiffs || [];

  const filteredDiffs = useMemo(() => {
    return focusedDiffs.filter((d) => {
      if (symbolFilter !== 'ALL' && d.symbol !== symbolFilter) return false;
      if (diffStatusFilter === 'diffs') return d.status !== 'same';
      if (diffStatusFilter === 'all') return true;
      return d.status === diffStatusFilter;
    });
  }, [focusedDiffs, symbolFilter, diffStatusFilter]);

  const diffOnlyCount = useMemo(
    () => focusedDiffs.reduce((acc, d) => acc + (d.status !== 'same' ? 1 : 0), 0),
    [focusedDiffs]
  );

  const inspectedIdx = useMemo(() => {
    if (!inspectedDiff) return -1;
    return filteredDiffs.findIndex((d) => d.id === inspectedDiff.id);
  }, [inspectedDiff, filteredDiffs]);

  const handleCycleObservedSignal = (sigKey) => {
    const req = Array.isArray(filterParams.requiredSignals) ? filterParams.requiredSignals : [];
    const exc = Array.isArray(filterParams.excludedSignals) ? filterParams.excludedSignals : [];
    const isReq = req.includes(sigKey);
    const isExc = exc.includes(sigKey);

    if (!isReq && !isExc) {
      onFilterParamsChange({ ...filterParams, requiredSignals: [...req, sigKey] });
    } else if (isReq) {
      onFilterParamsChange({
        ...filterParams,
        requiredSignals: req.filter((k) => k !== sigKey),
        excludedSignals: [...exc, sigKey],
      });
    } else {
      onFilterParamsChange({
        ...filterParams,
        excludedSignals: exc.filter((k) => k !== sigKey),
      });
    }
  };

  const handleToggleMarketSignal = (sigKey) => {
    const active = draftSignalsSet.has(sigKey);
    const nextCfg = toggleEntrySignalWithExclusivity(draftConfig, sigKey, active);
    onMarketConfigDraftChange(nextCfg);
  };

  const handleJumpSymbol = (sym) => {
    setSymbolFilter(sym);
    setDiffStatusFilter('all');
    setVisibleRows(PAGE_SIZE);
    setDrawerTab('timeline');
  };

  const drawdownPresets = drawdownForkPoints?.presets || [];
  const showTimelineTable = hasLiveOverlay || pinnedTimelines.length > 0;

  return (
    <div
      data-testid="perf-whatif-drawer"
      className="border border-purple/35 bg-surface/50 rounded-xl p-2.5 sm:p-3 flex flex-col gap-2.5 text-xs shrink-0"
    >
      {/* Header Row: Title + Segmented Mode Switch + Reset/Close */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/30">
        <div className="flex items-center gap-2 min-w-0">
          <FlaskConical size={14} className="text-purple-400 shrink-0" />
          <span className="font-bold text-[11px] uppercase tracking-wider text-text truncate">
            What-If Timelines
          </span>
          <Tooltip content="Branch from any custom point (such as a drawdown peak), compare up to 3 pinned alternate timelines side by side, inspect per-symbol impact, and click any trade diff to compare entry and exit candlesticks." />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Mode Segmented Toggle */}
          <div
            role="tablist"
            aria-label="What-If simulation mode"
            className="inline-flex items-center bg-background/70 border border-border/40 rounded-lg p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'filter'}
              data-testid="whatif-mode-filter"
              onClick={() => onModeChange('filter')}
              className={cn(
                'px-2.5 py-1 min-h-[30px] rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                mode === 'filter'
                  ? 'bg-purple/20 text-purple-300 border border-purple/40'
                  : 'text-dim hover:text-text border border-transparent'
              )}
            >
              Filter Replay
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'market'}
              data-testid="whatif-mode-market"
              onClick={() => onModeChange('market')}
              className={cn(
                'px-2.5 py-1 min-h-[30px] rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                mode === 'market'
                  ? 'bg-purple/20 text-purple-300 border border-purple/40'
                  : 'text-dim hover:text-text border border-transparent'
              )}
            >
              Market Replay
            </button>
          </div>

          <button
            type="button"
            data-testid="whatif-guide-link"
            onClick={() => window.dispatchEvent(new CustomEvent('open-guide-book', { detail: { sectionId: 'what-if' } }))}
            title="Open What-If Guide"
            aria-label="Open What-If Guide"
            className="min-h-[30px] px-2 rounded-lg border border-border/40 bg-background/60 text-dim hover:text-accent hover:border-accent/40 inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <BookOpen size={11} />
            <span>Guide</span>
          </button>

          <button
            type="button"
            onClick={mode === 'filter' ? onResetFilter : onResetMarketDraft}
            title="Reset What-If parameters"
            aria-label="Reset What-If parameters"
            className="min-h-[30px] px-2 rounded-lg border border-border/40 bg-background/60 text-dim hover:text-text inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <RotateCcw size={11} />
            <span className="hidden sm:inline">Reset</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close What-If panel"
            className="w-[30px] h-[30px] rounded-lg border border-border/40 bg-background/60 text-dim hover:text-text inline-flex items-center justify-center cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Custom Fork / Branch Point Selector Strip */}
      <div
        data-testid="whatif-fork-bar"
        className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/25"
      >
        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
          <GitBranch size={12} className="text-purple-400 shrink-0" />
          <span className="font-semibold text-dim">Branch Point:</span>
          <span className="font-mono tabular-nums text-text font-semibold">
            {forkPoint
              ? `${forkPoint.label || `Trade #${(forkPoint.rawIndex ?? 0) + 1}`} · ${fmtShortTs(forkPoint.ts)}`
              : 'Full Window'}
          </span>
          {forkPoint && (
            <button
              type="button"
              data-testid="whatif-clear-fork"
              onClick={() => onSelectForkPoint(null)}
              className="px-1.5 py-0.5 rounded text-[10px] text-dim hover:text-text underline cursor-pointer"
            >
              Reset to Full
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {drawdownPresets.map((preset) => {
            const isActive = forkPoint && forkPoint.ts === preset.ts;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`whatif-fork-preset-${preset.id}`}
                onClick={() =>
                  onSelectForkPoint(
                    isActive
                      ? null
                      : { ts: preset.ts, rawIndex: preset.rawIndex, label: preset.label }
                  )
                }
                className={cn(
                  'min-h-[28px] px-2 py-0.5 rounded-md border text-[10px] font-mono tabular-nums transition-colors cursor-pointer whitespace-nowrap',
                  isActive
                    ? 'bg-amber/15 border-amber/55 text-amber font-semibold'
                    : 'bg-background/50 border-border/40 text-dim hover:text-text'
                )}
              >
                {preset.shortLabel}
              </button>
            );
          })}

          <button
            type="button"
            data-testid="whatif-pick-fork-btn"
            aria-pressed={pickForkOnChart}
            onClick={onTogglePickForkOnChart}
            className={cn(
              'min-h-[28px] px-2 py-0.5 rounded-md border text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap',
              pickForkOnChart
                ? 'bg-purple/25 border-purple text-purple-100'
                : 'bg-background/50 border-border/40 text-dim hover:text-text'
            )}
          >
            <Crosshair size={11} />
            {pickForkOnChart ? 'Click Chart Point...' : 'Pick on Chart'}
          </button>
        </div>
      </div>

      {/* Multi-Timeline Comparison Matrix (Baseline + Live + up to 3 Pinned Alternate Timelines) */}
      {showTimelineTable && (
        <div
          data-testid="whatif-delta-summary"
          className="flex flex-col gap-1.5 pb-2 border-b border-border/25"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">
              Alternate Timelines · click a row to inspect symbols &amp; candles
            </span>
            <div className="flex items-center gap-1.5">
              {hasLiveOverlay && pinnedTimelines.length < 3 && (
                <button
                  type="button"
                  data-testid="whatif-pin-timeline"
                  onClick={onPinCurrentTimeline}
                  className="min-h-[28px] px-2 py-0.5 rounded-md border border-border/50 bg-background/60 hover:border-purple/50 text-text text-[10.5px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Pin size={10} className="text-purple-300" />
                  Pin Timeline ({pinnedTimelines.length}/3)
                </button>
              )}
              {onApplyPatch && stageable && (
                <button
                  type="button"
                  data-testid="whatif-apply-draft"
                  onClick={() => onApplyPatch(stageable.patch, stageable.scenario, strategyLabel)}
                  className="min-h-[28px] px-2.5 py-0.5 rounded-md bg-purple/20 hover:bg-purple/30 border border-purple/50 text-purple-200 text-[10.5px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Check size={11} />
                  Stage Draft
                </button>
              )}
            </div>
          </div>

          {/* Mobile Stacked Cards (zero horizontal clipping on narrow screens) */}
          <div className="flex flex-col gap-1.5 sm:hidden font-mono tabular-nums text-[10.5px]">
            {activeSummary && (
              <div className="rounded-lg border border-border/35 bg-background/40 px-2.5 py-2 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-text min-w-0 truncate">
                    <span className="w-3 h-0.5 bg-green rounded-full shrink-0" />
                    Actual Baseline
                  </span>
                  <span className="font-bold text-text shrink-0">{fmtUSD(activeSummary.actualPnl)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-dim">
                  <span>WR {Number(activeSummary.actualHitRate || 0).toFixed(1)}%</span>
                  {Number.isFinite(activeSummary.actualMaxDrawdown) && (
                    <span>DD {fmtUSD(activeSummary.actualMaxDrawdown)}</span>
                  )}
                  <span>{activeSummary.totalTrades} trades</span>
                </div>
              </div>
            )}

            {hasLiveOverlay && (
              <div
                onClick={() => onFocusTimeline('live')}
                className={cn(
                  'rounded-lg border px-2.5 py-2 flex flex-col gap-1 cursor-pointer transition-colors',
                  focusedTimelineId === 'live'
                    ? 'bg-purple/12 border-purple/50 text-text'
                    : 'bg-background/40 border-border/35 text-dim'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-text min-w-0 truncate">
                    <span className="w-3 border-t-2 border-dashed border-purple-400 shrink-0" />
                    <span className="truncate">{mode === 'market' ? 'Live Replay' : 'Live Filter'}</span>
                    <span className="text-[9.5px] text-dim font-mono shrink-0">
                      · {forkPoint ? `#${(forkPoint.rawIndex ?? 0) + 1}` : 'full'}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="font-bold text-purple-300">{fmtUSD(activeSummary.totalPnl)}</span>{' '}
                    <span className={cn('text-[9.5px]', activeSummary.deltaPnl >= 0 ? 'text-green' : 'text-red')}>
                      ({fmtSignedUsd(activeSummary.deltaPnl)})
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-0.5 text-[10px] text-dim">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                    <span>
                      WR <span className="text-text">{activeSummary.hitRate.toFixed(1)}%</span>{' '}
                      <span className={cn('text-[9.5px]', activeSummary.deltaHitRate >= 0 ? 'text-green' : 'text-red')}>
                        ({fmtSignedPct(activeSummary.deltaHitRate)})
                      </span>
                    </span>
                    <span>Avg {fmtR(activeSummary.avgR || 0, 2)}</span>
                    <span>DD {fmtUSD(activeSummary.maxDrawdown || 0)}</span>
                    <span>
                      {mode === 'filter' ? `${activeSummary.keptTrades}/${activeSummary.totalTrades}` : activeSummary.totalTrades}t
                    </span>
                  </div>
                  <span className="text-[9.5px] font-sans font-semibold text-purple-300 shrink-0">
                    {focusedTimelineId === 'live' ? 'Viewing' : 'Inspect'}
                  </span>
                </div>
              </div>
            )}

            {pinnedTimelines.map((tl) => {
              const isFocused = focusedTimelineId === tl.id;
              const s = tl.summary;
              return (
                <div
                  key={tl.id}
                  onClick={() => onFocusTimeline(tl.id)}
                  className={cn(
                    'rounded-lg border px-2.5 py-2 flex flex-col gap-1 cursor-pointer transition-colors',
                    isFocused ? 'bg-surface/90 border-purple/45 text-text' : 'bg-background/40 border-border/35 text-dim',
                    !tl.visible && 'opacity-55'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-text min-w-0 truncate">
                      <span className="w-3 border-t-2 border-dashed shrink-0" style={{ borderColor: tl.color }} />
                      <span className="truncate">{tl.name}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="font-bold text-text">{fmtUSD(s.totalPnl)}</span>{' '}
                      <span className={cn('text-[9.5px]', s.deltaPnl >= 0 ? 'text-green' : 'text-red')}>
                        ({fmtSignedUsd(s.deltaPnl)})
                      </span>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-dim">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>
                        WR <span className="text-text">{s.hitRate.toFixed(1)}%</span>{' '}
                        <span className={cn('text-[9.5px]', s.deltaHitRate >= 0 ? 'text-green' : 'text-red')}>
                          ({fmtSignedPct(s.deltaHitRate)})
                        </span>
                      </span>
                      <span>Avg {fmtR(s.avgR || 0, 2)}</span>
                      <span>DD {fmtUSD(s.maxDrawdown || 0)}</span>
                      <span>{s.keptTrades ?? s.totalTrades}t</span>
                    </div>
                    <div className="inline-flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => onTogglePinnedVisibility(tl.id)}
                        aria-label={tl.visible ? `Hide ${tl.name}` : `Show ${tl.name}`}
                        className="p-1 text-dim hover:text-text cursor-pointer"
                      >
                        {tl.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemovePinnedTimeline(tl.id)}
                        aria-label={`Remove ${tl.name}`}
                        className="p-1 text-dim hover:text-red cursor-pointer"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop / Tablet Full Comparison Table */}
          <div className="hidden sm:block overflow-x-auto no-scrollbar">
            <table className="w-full text-left border-collapse font-mono tabular-nums text-[10.5px]">
              <thead>
                <tr className="border-b border-border/30 text-[9.5px] font-sans uppercase tracking-wider text-dim">
                  <th className="py-1 pr-2 font-semibold">Timeline</th>
                  <th className="py-1 px-2 text-right font-semibold">PnL (Δ)</th>
                  <th className="py-1 px-2 text-right font-semibold">WR% (Δ)</th>
                  <th className="py-1 px-2 text-right font-semibold">Avg R</th>
                  <th className="py-1 px-2 text-right font-semibold">Max DD</th>
                  <th className="py-1 px-2 text-right font-semibold">Trades</th>
                  <th className="py-1 pl-1 text-right font-semibold w-14"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/20">
                {/* Baseline Actual Row */}
                {activeSummary && (
                  <tr className="text-dim">
                    <td className="py-1.5 pr-2 font-sans font-medium text-text whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-3 h-0.5 bg-green rounded-full inline-block" />
                        Actual Baseline
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-right text-text">{fmtUSD(activeSummary.actualPnl)}</td>
                    <td className="py-1.5 px-2 text-right">{Number(activeSummary.actualHitRate || 0).toFixed(1)}%</td>
                    <td className="py-1.5 px-2 text-right">—</td>
                    <td className="py-1.5 px-2 text-right">
                      {Number.isFinite(activeSummary.actualMaxDrawdown) ? fmtUSD(activeSummary.actualMaxDrawdown) : '—'}
                    </td>
                    <td className="py-1.5 px-2 text-right">{activeSummary.totalTrades}</td>
                    <td className="py-1.5 pl-1 text-right text-[9.5px] font-sans">Base</td>
                  </tr>
                )}

                {/* Active Live What-If Row */}
                {hasLiveOverlay && (
                  <tr
                    onClick={() => onFocusTimeline('live')}
                    className={cn(
                      'cursor-pointer transition-colors',
                      focusedTimelineId === 'live' ? 'bg-purple/12 text-text' : 'hover:bg-background/40 text-dim'
                    )}
                  >
                    <td className="py-1.5 pr-2 font-sans whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="w-3 border-t-2 border-dashed border-purple-400 inline-block" />
                        <span className="font-semibold text-text">
                          {mode === 'market' ? 'Live Replay' : 'Live Filter'}
                        </span>
                        <span className="text-[9.5px] text-dim font-mono">
                          · {forkPoint ? `from #${(forkPoint.rawIndex ?? 0) + 1}` : 'full'}
                        </span>
                      </div>
                    </td>
                    <td className="py-1.5 px-2 text-right whitespace-nowrap">
                      <span className="font-bold text-purple-300">{fmtUSD(activeSummary.totalPnl)}</span>{' '}
                      <span className={cn('text-[9.5px]', activeSummary.deltaPnl >= 0 ? 'text-green' : 'text-red')}>
                        ({fmtSignedUsd(activeSummary.deltaPnl)})
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-right whitespace-nowrap">
                      <span>{activeSummary.hitRate.toFixed(1)}%</span>{' '}
                      <span className={cn('text-[9.5px]', activeSummary.deltaHitRate >= 0 ? 'text-green' : 'text-red')}>
                        ({fmtSignedPct(activeSummary.deltaHitRate)})
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-right">{fmtR(activeSummary.avgR || 0, 2)}</td>
                    <td className="py-1.5 px-2 text-right">{fmtUSD(activeSummary.maxDrawdown || 0)}</td>
                    <td className="py-1.5 px-2 text-right">
                      {mode === 'filter' ? `${activeSummary.keptTrades}/${activeSummary.totalTrades}` : activeSummary.totalTrades}
                    </td>
                    <td className="py-1.5 pl-1 text-right text-[9.5px] font-sans text-purple-300">
                      {focusedTimelineId === 'live' ? 'Viewing' : 'Inspect'}
                    </td>
                  </tr>
                )}

                {/* Pinned Alternate Timelines */}
                {pinnedTimelines.map((tl) => {
                  const isFocused = focusedTimelineId === tl.id;
                  const s = tl.summary;
                  return (
                    <tr
                      key={tl.id}
                      data-testid={`whatif-pinned-row-${tl.id}`}
                      onClick={() => onFocusTimeline(tl.id)}
                      className={cn(
                        'cursor-pointer transition-colors',
                        isFocused ? 'bg-surface/90 text-text' : 'hover:bg-background/40 text-dim',
                        !tl.visible && 'opacity-50'
                      )}
                    >
                      <td className="py-1.5 pr-2 font-sans whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <span
                            className="w-3 border-t-2 border-dashed inline-block"
                            style={{ borderColor: tl.color }}
                          />
                          <span className="font-semibold text-text truncate max-w-[140px]">{tl.name}</span>
                          <span className="text-[9.5px] text-dim font-mono">
                            · {tl.forkLabel || 'full'}
                          </span>
                        </div>
                      </td>
                      <td className="py-1.5 px-2 text-right whitespace-nowrap">
                        <span className="font-bold text-text">{fmtUSD(s.totalPnl)}</span>{' '}
                        <span className={cn('text-[9.5px]', s.deltaPnl >= 0 ? 'text-green' : 'text-red')}>
                          ({fmtSignedUsd(s.deltaPnl)})
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-right whitespace-nowrap">
                        <span>{s.hitRate.toFixed(1)}%</span>{' '}
                        <span className={cn('text-[9.5px]', s.deltaHitRate >= 0 ? 'text-green' : 'text-red')}>
                          ({fmtSignedPct(s.deltaHitRate)})
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-right">{fmtR(s.avgR || 0, 2)}</td>
                      <td className="py-1.5 px-2 text-right">{fmtUSD(s.maxDrawdown || 0)}</td>
                      <td className="py-1.5 px-2 text-right">{s.keptTrades ?? s.totalTrades}</td>
                      <td className="py-1.5 pl-1 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => onTogglePinnedVisibility(tl.id)}
                            aria-label={tl.visible ? `Hide ${tl.name}` : `Show ${tl.name}`}
                            className="p-1 text-dim hover:text-text cursor-pointer"
                          >
                            {tl.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemovePinnedTimeline(tl.id)}
                            aria-label={`Remove ${tl.name}`}
                            className="p-1 text-dim hover:text-red cursor-pointer"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Drawer Section Tabs: Rules | Symbols | Trade Timeline */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="What-If inspector section"
          className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'rules'}
            data-testid="whatif-tab-rules"
            onClick={() => setDrawerTab('rules')}
            className={cn(
              'px-2.5 py-1 min-h-[28px] rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
              drawerTab === 'rules' ? 'bg-surface text-text border border-border/50' : 'text-dim hover:text-text'
            )}
          >
            Rules
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'symbols'}
            data-testid="whatif-tab-symbols"
            onClick={() => setDrawerTab('symbols')}
            className={cn(
              'px-2.5 py-1 min-h-[28px] rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
              drawerTab === 'symbols' ? 'bg-surface text-text border border-border/50' : 'text-dim hover:text-text'
            )}
          >
            Symbols{focusedSymbols.length > 0 ? ` (${focusedSymbols.length})` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'timeline'}
            data-testid="whatif-tab-timeline"
            onClick={() => setDrawerTab('timeline')}
            className={cn(
              'px-2.5 py-1 min-h-[28px] rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
              drawerTab === 'timeline' ? 'bg-surface text-text border border-border/50' : 'text-dim hover:text-text'
            )}
          >
            Timeline{diffOnlyCount > 0 ? ` (${diffOnlyCount} diffs)` : ''}
          </button>
        </div>

        {focusedTimeline && drawerTab !== 'rules' && (
          <span className="text-[10.5px] text-dim font-mono">
            Inspecting: <span className="text-text font-sans font-semibold">{focusedTimeline.name}</span>
          </span>
        )}
      </div>

      {/* On-Demand Interactive Entry/Exit Candlestick Diff Viewer (visible whenever a trade diff is selected) */}
      {inspectedDiff && (
        <div
          data-testid="whatif-candlestick-diff"
          className="border border-purple/40 bg-background/70 rounded-xl p-2.5 flex flex-col gap-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/30">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px]">
              <CandlestickChart size={13} className="text-purple-400 shrink-0" />
              <span className="font-bold text-text font-mono">{inspectedDiff.symbol}</span>
              <span className="text-dim font-mono">{inspectedDiff.direction}</span>
              <span aria-hidden="true" className="text-dim">·</span>
              <span className="text-dim font-mono">{fmtShortTs(inspectedDiff.exitTs)}</span>
              <span aria-hidden="true" className="text-dim">·</span>
              <span
                className={cn(
                  'font-semibold',
                  inspectedDiff.status === 'skipped'
                    ? 'text-amber'
                    : inspectedDiff.status === 'new'
                      ? 'text-purple-300'
                      : 'text-accent'
                )}
              >
                {inspectedDiff.reason}
              </span>
            </div>

            <div className="flex items-center gap-1">
              {filteredDiffs.length > 1 && (
                <>
                  <button
                    type="button"
                    disabled={inspectedIdx <= 0}
                    onClick={() => inspectedIdx > 0 && onInspectDiff(filteredDiffs[inspectedIdx - 1])}
                    aria-label="Previous trade diff"
                    className="w-7 h-7 rounded-md border border-border/40 bg-surface/60 text-dim hover:text-text disabled:opacity-35 inline-flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft size={12} />
                  </button>
                  <span className="text-[10px] font-mono tabular-nums text-dim px-1">
                    {inspectedIdx >= 0 ? `${inspectedIdx + 1}/${filteredDiffs.length}` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={inspectedIdx < 0 || inspectedIdx >= filteredDiffs.length - 1}
                    onClick={() =>
                      inspectedIdx >= 0 &&
                      inspectedIdx < filteredDiffs.length - 1 &&
                      onInspectDiff(filteredDiffs[inspectedIdx + 1])
                    }
                    aria-label="Next trade diff"
                    className="w-7 h-7 rounded-md border border-border/40 bg-surface/60 text-dim hover:text-text disabled:opacity-35 inline-flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight size={12} />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => onInspectDiff(null)}
                aria-label="Close candlestick diff"
                className="w-7 h-7 rounded-md border border-border/40 bg-surface/60 text-dim hover:text-text inline-flex items-center justify-center cursor-pointer"
              >
                <X size={12} />
              </button>
            </div>
          </div>

          {/* Crisp Side-by-Side Execution Diff Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10.5px] font-mono tabular-nums">
            <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-surface/50 border border-border/35">
              <div className="flex flex-col">
                <span className="text-[9.5px] font-sans uppercase tracking-wider text-dim">Actual Execution</span>
                <span className="text-text">
                  {inspectedDiff.status === 'new'
                    ? 'No trade taken'
                    : `${fmtCompactPrice(inspectedDiff.entryPrice)} → ${fmtCompactPrice(inspectedDiff.exitPrice)}`}
                </span>
              </div>
              <div className="text-right">
                <div className={cn('font-bold', inspectedDiff.actualPnl >= 0 ? 'text-green' : 'text-red')}>
                  {inspectedDiff.status === 'new' ? '$0.00' : fmtUSD(inspectedDiff.actualPnl)}
                </div>
                {inspectedDiff.actualR !== null && (
                  <div className="text-[9.5px] text-dim">{fmtR(inspectedDiff.actualR, 2)}</div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-purple/10 border border-purple/35">
              <div className="flex flex-col">
                <span className="text-[9.5px] font-sans uppercase tracking-wider text-purple-300">
                  What-If Alternate (Dashed Violet)
                </span>
                <span className="text-text">
                  {inspectedDiff.status === 'skipped'
                    ? 'Trade avoided (skipped)'
                    : `${fmtCompactPrice(inspectedDiff.compareTrade?.entry_price ?? inspectedDiff.entryPrice)} → ${fmtCompactPrice(inspectedDiff.compareTrade?.exit_price ?? inspectedDiff.exitPrice)}`}
                </span>
              </div>
              <div className="text-right">
                <div className="font-bold text-purple-200">
                  {fmtUSD(inspectedDiff.altPnl)}{' '}
                  <span className={cn('text-[9.5px]', inspectedDiff.deltaPnl >= 0 ? 'text-green' : 'text-red')}>
                    ({fmtSignedUsd(inspectedDiff.deltaPnl)})
                  </span>
                </div>
                {inspectedDiff.altR !== null && (
                  <div className="text-[9.5px] text-purple-300">{fmtR(inspectedDiff.altR, 2)}</div>
                )}
              </div>
            </div>
          </div>

          <Suspense
            fallback={
              <div className="h-[260px] rounded-lg border border-border/30 bg-surface/30 flex items-center justify-center gap-2 text-xs text-dim">
                <Loader2 size={14} className="animate-spin text-purple-400" />
                <span>Loading candlestick diff...</span>
              </div>
            }
          >
            <LazyTradeCandlestickChart
              symbol={inspectedDiff.symbol}
              trade={inspectedDiff.trade}
              compareTrade={inspectedDiff.compareTrade}
              strategyConfig={
                mode === 'market' && marketDraftConfig
                  ? {
                      ...(baseConfig || {}),
                      ...marketDraftConfig,
                      signal_timeframes: {
                        ...(baseConfig?.signal_timeframes || {}),
                        ...(marketDraftConfig.signal_timeframes || {}),
                      },
                    }
                  : baseConfig
              }
              contextLabel={`What-If Diff · ${inspectedDiff.reason}`}
              defaultHeight={280}
            />
          </Suspense>
        </div>
      )}

      {/* TAB 1: RULES (Filter Replay or Market Replay) */}
      {drawerTab === 'rules' && (
        mode === 'filter' ? (
          <div className="flex flex-col gap-2.5">
            {/* Primary Filters Row */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Logic</span>
                <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                  {[
                    { id: 'actual', label: 'Actual' },
                    { id: 'all', label: 'ALL' },
                    { id: 'any', label: 'ANY' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onFilterParamsChange({ ...filterParams, signalLogic: opt.id })}
                      className={cn(
                        'px-2 py-0.5 min-h-[28px] rounded text-[10.5px] font-mono font-semibold transition-colors cursor-pointer',
                        filterParams.signalLogic === opt.id
                          ? 'bg-purple/25 text-purple-200'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Side</span>
                <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                  {[
                    { id: 'actual', label: 'Both' },
                    { id: 'LONG', label: 'Long' },
                    { id: 'SHORT', label: 'Short' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onFilterParamsChange({ ...filterParams, entrySide: opt.id })}
                      className={cn(
                        'px-2 py-0.5 min-h-[28px] rounded text-[10.5px] font-mono font-semibold transition-colors cursor-pointer',
                        filterParams.entrySide === opt.id
                          ? 'bg-purple/25 text-purple-200'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {capabilities?.capDataCount > 0 && (
                <button
                  type="button"
                  aria-pressed={Boolean(filterParams.requireCapRespected)}
                  onClick={() =>
                    onFilterParamsChange({
                      ...filterParams,
                      requireCapRespected: !filterParams.requireCapRespected,
                    })
                  }
                  className={cn(
                    'min-h-[30px] px-2.5 py-1 rounded-lg border text-[10.5px] font-semibold transition-colors cursor-pointer',
                    filterParams.requireCapRespected
                      ? 'bg-purple/20 border-purple/50 text-purple-200'
                      : 'bg-background/60 border-border/40 text-dim hover:text-text'
                  )}
                >
                  Cap Respected Only
                </button>
              )}

              {capabilities?.scoreDataCount > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Min Score</span>
                  <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                    {MIN_SCORE_OPTIONS.map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => onFilterParamsChange({ ...filterParams, minScore: sc })}
                        className={cn(
                          'px-2 py-0.5 min-h-[28px] rounded text-[10.5px] font-mono font-semibold transition-colors cursor-pointer',
                          Number(filterParams.minScore || 0) === sc
                            ? 'bg-purple/25 text-purple-200'
                            : 'text-dim hover:text-text'
                        )}
                      >
                        {sc === 0 ? 'Off' : `≥${sc}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {Array.isArray(capabilities?.observedSignals) && capabilities.observedSignals.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-[10px] text-dim">
                  <span className="font-semibold uppercase tracking-wider">
                    Observed Entry Signals · click to Require (+) or Exclude (−)
                  </span>
                  <span className="font-mono tabular-nums">
                    {capabilities.snapshotCount}/{capabilities.totalTrades} with snapshots
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {capabilities.observedSignals.map((sig) => {
                    const isReq = (filterParams.requiredSignals || []).includes(sig.key);
                    const isExc = (filterParams.excludedSignals || []).includes(sig.key);
                    return (
                      <button
                        key={sig.key}
                        type="button"
                        onClick={() => handleCycleObservedSignal(sig.key)}
                        aria-pressed={isReq || isExc}
                        className={cn(
                          'min-h-[30px] px-2 py-0.5 rounded-lg border text-[10.5px] font-mono tabular-nums inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                          isReq
                            ? 'bg-green/15 border-green/50 text-green font-semibold'
                            : isExc
                              ? 'bg-red/15 border-red/50 text-red font-semibold line-through'
                              : 'bg-background/50 border-border/40 text-dim hover:text-text'
                        )}
                      >
                        <span>{isReq ? '+' : isExc ? '−' : ''}</span>
                        <span className="font-sans">{sig.label}</span>
                        <span className="opacity-70">{sig.fired}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {capabilities?.rDataCount > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-1.5 border-t border-border/25">
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">TP Cap</span>
                  <Tooltip content="Clamps trades whose MFE reached this R multiple and calculates exact alternate exit prices for candlestick diff inspection." />
                  <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                    {TP_CAP_OPTIONS.map((opt) => (
                      <button
                        key={String(opt.value)}
                        type="button"
                        onClick={() => onFilterParamsChange({ ...filterParams, tpCapR: opt.value })}
                        className={cn(
                          'px-1.5 py-0.5 min-h-[28px] rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                          filterParams.tpCapR === opt.value
                            ? 'bg-purple/25 text-purple-200'
                            : 'text-dim hover:text-text'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">SL Floor</span>
                  <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                    {SL_CAP_OPTIONS.map((opt) => (
                      <button
                        key={String(opt.value)}
                        type="button"
                        onClick={() => onFilterParamsChange({ ...filterParams, slCapR: opt.value })}
                        className={cn(
                          'px-1.5 py-0.5 min-h-[28px] rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                          filterParams.slCapR === opt.value
                            ? 'bg-purple/25 text-purple-200'
                            : 'text-dim hover:text-text'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">BE Ratchet</span>
                  <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                    {BE_TRIGGER_OPTIONS.map((opt) => (
                      <button
                        key={String(opt.value)}
                        type="button"
                        onClick={() => onFilterParamsChange({ ...filterParams, breakevenTriggerR: opt.value })}
                        className={cn(
                          'px-1.5 py-0.5 min-h-[28px] rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                          filterParams.breakevenTriggerR === opt.value
                            ? 'bg-purple/25 text-purple-200'
                            : 'text-dim hover:text-text'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Risk Scale</span>
                  <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                    {RISK_MULT_OPTIONS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => onFilterParamsChange({ ...filterParams, riskMultiplier: m })}
                        className={cn(
                          'px-1.5 py-0.5 min-h-[28px] rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                          Math.abs(Number(filterParams.riskMultiplier || 1) - m) < 0.01
                            ? 'bg-purple/25 text-purple-200'
                            : 'text-dim hover:text-text'
                        )}
                      >
                        {m}x
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-dim pt-1 border-t border-border/20">
              <span>
                Instant 0ms replay filters &amp; re-prices post-fork trades. Switch to Market Replay to test newly added entry signals.
              </span>
              <button
                type="button"
                onClick={() => onModeChange('market')}
                className="text-purple-300 hover:text-purple-200 font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                Market Replay <ArrowRight size={11} />
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Logic</span>
                <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                  {['all', 'any', 'combo'].map((logic) => (
                    <button
                      key={logic}
                      type="button"
                      onClick={() => onMarketConfigDraftChange({ ...draftConfig, signal_logic: logic })}
                      className={cn(
                        'px-2 py-0.5 min-h-[28px] rounded text-[10.5px] font-mono uppercase font-semibold transition-colors cursor-pointer',
                        (draftConfig.signal_logic || 'all') === logic
                          ? 'bg-purple/25 text-purple-200'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      {logic}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Side</span>
                <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                  {[
                    { id: 'both', label: 'Both' },
                    { id: 'long', label: 'Long' },
                    { id: 'short', label: 'Short' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onMarketConfigDraftChange({ ...draftConfig, entry_side: opt.id })}
                      className={cn(
                        'px-2 py-0.5 min-h-[28px] rounded text-[10.5px] font-mono font-semibold transition-colors cursor-pointer',
                        (draftConfig.entry_side || 'both') === opt.id
                          ? 'bg-purple/25 text-purple-200'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">TF</span>
                <div className="inline-flex flex-wrap items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                  {(baseConfig?.scan_interval && !SCAN_INTERVALS.includes(baseConfig.scan_interval)
                    ? [...SCAN_INTERVALS, baseConfig.scan_interval]
                    : SCAN_INTERVALS
                  ).map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => onMarketConfigDraftChange({ ...draftConfig, scan_interval: tf })}
                      className={cn(
                        'px-1.5 py-0.5 min-h-[28px] rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                        (draftConfig.scan_interval || '15m') === tf
                          ? 'bg-purple/25 text-purple-200'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      {tf}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">Pairs</span>
                <Tooltip content="Caps symbols replayed to your top traded pairs so simulation stays fast and rate-limit friendly." />
                <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                  {SYMBOL_LIMIT_OPTIONS.map((lim) => (
                    <button
                      key={lim}
                      type="button"
                      onClick={() => onMarketConfigDraftChange(draftConfig, lim)}
                      className={cn(
                        'px-1.5 py-0.5 min-h-[28px] rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                        symbolLimit === lim
                          ? 'bg-purple/25 text-purple-200'
                          : 'text-dim hover:text-text'
                      )}
                    >
                      Top {lim}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Strategy-Aware Risk & Exit Controls (adapts dynamically to active SL type, TP mode & exit modifiers) */}
            <div className="flex flex-col gap-2 pt-2 border-t border-border/25">
              {/* Stop-Loss Row */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
                <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim">
                  <span className="text-[10px] font-semibold uppercase tracking-wider">SL Mode</span>
                  <select
                    aria-label="Stop-Loss Mode"
                    value={draftConfig.sl_type || 'pct'}
                    onChange={(e) => onMarketConfigDraftChange({ ...draftConfig, sl_type: e.target.value })}
                    className="min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[10.5px] font-mono font-semibold focus:border-purple focus:outline-none cursor-pointer"
                  >
                    {WHAT_IF_SL_TYPES.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                {((draftConfig.sl_type || 'pct') === 'pct' || draftConfig.sl_type === 'trailing') && (
                  <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                    <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">
                      {draftConfig.sl_type === 'trailing' ? 'Base SL %' : 'SL %'}
                    </span>
                    <input
                      type="number"
                      min="0.1"
                      max="25"
                      step="0.1"
                      value={draftConfig.sl_distance_pct ?? 1.5}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          sl_distance_pct: Number.isFinite(v) ? Math.max(0.1, Math.min(25, v)) : 1.5,
                        });
                      }}
                      className="w-16 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                  </label>
                )}

                {draftConfig.sl_type === 'lookback_low/high' && (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">Bars</span>
                      <input
                        type="number"
                        min="1"
                        max="100"
                        step="1"
                        value={draftConfig.sl_lookback_period ?? 5}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          onMarketConfigDraftChange({
                            ...draftConfig,
                            sl_lookback_period: Number.isFinite(v) ? Math.max(1, Math.min(100, v)) : 5,
                          });
                        }}
                        className="w-14 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">SL TF</span>
                      <select
                        value={draftConfig.sl_lookback_timeframe || draftConfig.scan_interval || '5m'}
                        onChange={(e) => onMarketConfigDraftChange({ ...draftConfig, sl_lookback_timeframe: e.target.value })}
                        className="min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[10.5px] font-mono focus:border-purple focus:outline-none cursor-pointer"
                      >
                        {SCAN_INTERVALS.map((tf) => (
                          <option key={tf} value={tf}>{tf}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}

                {draftConfig.sl_type === 'atr_swing' && (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">ATR</span>
                      <input
                        type="number"
                        min="2"
                        max="100"
                        step="1"
                        value={draftConfig.sl_atr_period ?? 14}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          onMarketConfigDraftChange({
                            ...draftConfig,
                            sl_atr_period: Number.isFinite(v) ? Math.max(2, Math.min(100, v)) : 14,
                          });
                        }}
                        className="w-14 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">Buf ×</span>
                      <input
                        type="number"
                        min="0"
                        max="5"
                        step="0.1"
                        value={draftConfig.sl_atr_buffer_mult ?? 0.2}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          onMarketConfigDraftChange({
                            ...draftConfig,
                            sl_atr_buffer_mult: Number.isFinite(v) ? Math.max(0, Math.min(5, v)) : 0.2,
                          });
                        }}
                        className="w-14 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">ATR Bounds</span>
                      <input
                        type="number"
                        min="0.1"
                        max="10"
                        step="0.1"
                        aria-label="Min ATR"
                        value={draftConfig.sl_min_atr ?? 1.2}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          onMarketConfigDraftChange({
                            ...draftConfig,
                            sl_min_atr: Number.isFinite(v) ? Math.max(0.1, Math.min(10, v)) : 1.2,
                          });
                        }}
                        className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                      <span>–</span>
                      <input
                        type="number"
                        min="0.2"
                        max="15"
                        step="0.1"
                        aria-label="Max ATR"
                        value={draftConfig.sl_max_atr ?? 2.5}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          onMarketConfigDraftChange({
                            ...draftConfig,
                            sl_max_atr: Number.isFinite(v) ? Math.max(0.2, Math.min(15, v)) : 2.5,
                          });
                        }}
                        className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                    </label>
                  </>
                )}

                {['lookback_low/high', 'engulfing_boundary', 'streak_extreme', 'supertrend'].includes(draftConfig.sl_type) && (
                  <label className="inline-flex items-center gap-1 text-[10.5px] text-dim font-mono">
                    <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">SL Clamp %</span>
                    <input
                      type="number"
                      min="0.1"
                      max="15"
                      step="0.1"
                      aria-label="Min SL %"
                      value={draftConfig.sl_min_pct ?? 0.3}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          sl_min_pct: Number.isFinite(v) ? Math.max(0.1, Math.min(15, v)) : 0.3,
                        });
                      }}
                      className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                    <span>–</span>
                    <input
                      type="number"
                      min="0.2"
                      max="25"
                      step="0.1"
                      aria-label="Max SL %"
                      value={draftConfig.sl_max_pct ?? 3.0}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          sl_max_pct: Number.isFinite(v) ? Math.max(0.2, Math.min(25, v)) : 3.0,
                        });
                      }}
                      className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                  </label>
                )}
              </div>

              {/* Take-Profit / R-Ladder Row */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
                <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim">
                  <span className="text-[10px] font-semibold uppercase tracking-wider">TP Mode</span>
                  <select
                    aria-label="Take-Profit Mode"
                    value={draftConfig.tp_mode || 'fixed'}
                    onChange={(e) => onMarketConfigDraftChange({ ...draftConfig, tp_mode: e.target.value })}
                    className="min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[10.5px] font-mono font-semibold focus:border-purple focus:outline-none cursor-pointer"
                  >
                    {WHAT_IF_TP_MODES.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                {(draftConfig.tp_mode || 'fixed') === 'fixed' ? (
                  <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                    <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">TP R:R</span>
                    <input
                      type="number"
                      min="0.2"
                      max="20"
                      step="0.1"
                      value={draftConfig.tp_ratio ?? 2.0}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          tp_ratio: Number.isFinite(v) ? Math.max(0.2, Math.min(20, v)) : 2.0,
                        });
                      }}
                      className="w-16 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                  </label>
                ) : (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">Trigger R</span>
                      <input
                        type="text"
                        defaultValue={formatRrSequence(draftConfig.live_rr_sequence || [1.0, 2.0, 4.0])}
                        key={`live-rr-${formatRrSequence(draftConfig.live_rr_sequence)}`}
                        onBlur={(e) => onMarketConfigDraftChange({
                          ...draftConfig,
                          live_rr_sequence: parseRrSequenceInput(e.target.value, [1.0, 2.0, 4.0]),
                        })}
                        placeholder="1, 2, 4"
                        className="w-24 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                      <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">Lock SL R</span>
                      <input
                        type="text"
                        defaultValue={formatRrSequence(draftConfig.exit_rr_sequence || [0.0, 1.0, 2.0])}
                        key={`exit-rr-${formatRrSequence(draftConfig.exit_rr_sequence)}`}
                        onBlur={(e) => onMarketConfigDraftChange({
                          ...draftConfig,
                          exit_rr_sequence: parseRrSequenceInput(e.target.value, [0.0, 1.0, 2.0]),
                        })}
                        placeholder="0, 1, 2"
                        className="w-24 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                      />
                    </label>
                    {draftConfig.tp_mode === 'exp_rr_seq_switch' && (
                      <label className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                        <span className="font-sans text-[10px] font-semibold uppercase tracking-wider">Switch R</span>
                        <input
                          type="number"
                          min="0.5"
                          max="30"
                          step="0.5"
                          value={draftConfig.peak_rr_switch_threshold ?? 5.0}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            onMarketConfigDraftChange({
                              ...draftConfig,
                              peak_rr_switch_threshold: Number.isFinite(v) ? Math.max(0.5, Math.min(30, v)) : 5.0,
                            });
                          }}
                          className="w-14 min-h-[28px] px-2 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                        />
                      </label>
                    )}
                  </>
                )}
              </div>

              {/* Dynamic Exit Modifiers (Trailing Stop, Time Stop, Trigger Candle Exit) */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
                <button
                  type="button"
                  aria-pressed={Boolean(draftConfig.trailing_stop_enabled)}
                  onClick={() => onMarketConfigDraftChange({
                    ...draftConfig,
                    trailing_stop_enabled: !draftConfig.trailing_stop_enabled,
                  })}
                  className={cn(
                    'min-h-[28px] px-2 rounded-lg border text-[10px] font-semibold transition-colors cursor-pointer',
                    draftConfig.trailing_stop_enabled
                      ? 'bg-purple/20 border-purple/50 text-purple-200'
                      : 'bg-background/50 border-border/40 text-dim hover:text-text'
                  )}
                >
                  Trailing {draftConfig.trailing_stop_enabled ? 'ON' : 'Off'}
                </button>

                {(draftConfig.trailing_stop_enabled || draftConfig.sl_type === 'trailing') && (
                  <div className="inline-flex flex-wrap items-center gap-1.5 text-[10.5px] text-dim font-mono">
                    <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                      {['pct', 'rr'].map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => onMarketConfigDraftChange({ ...draftConfig, trailing_stop_type: t })}
                          className={cn(
                            'px-1.5 py-0.5 min-h-[24px] rounded text-[10px] font-mono uppercase font-semibold cursor-pointer',
                            (draftConfig.trailing_stop_type || 'pct') === t
                              ? 'bg-purple/25 text-purple-200'
                              : 'text-dim hover:text-text'
                          )}
                        >
                          {t === 'pct' ? '%' : 'R'}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min="0.1"
                      max="15"
                      step="0.1"
                      aria-label="Trailing distance"
                      value={
                        (draftConfig.trailing_stop_type || 'pct') === 'rr'
                          ? (draftConfig.trailing_stop_rr ?? 1.0)
                          : (draftConfig.trailing_stop_distance_pct ?? 1.0)
                      }
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        const safe = Number.isFinite(v) ? Math.max(0.1, Math.min(15, v)) : 1.0;
                        onMarketConfigDraftChange(
                          (draftConfig.trailing_stop_type || 'pct') === 'rr'
                            ? { ...draftConfig, trailing_stop_rr: safe }
                            : { ...draftConfig, trailing_stop_distance_pct: safe }
                        );
                      }}
                      className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                    <span className="font-sans text-[10px]">Act R</span>
                    <input
                      type="number"
                      min="0"
                      max="10"
                      step="0.1"
                      aria-label="Trailing activation R"
                      value={draftConfig.trailing_activation_rr ?? 0}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          trailing_activation_rr: Number.isFinite(v) ? Math.max(0, Math.min(10, v)) : 0,
                        });
                      }}
                      className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="button"
                  aria-pressed={Boolean(draftConfig.time_stop_enabled)}
                  onClick={() => onMarketConfigDraftChange({
                    ...draftConfig,
                    time_stop_enabled: !draftConfig.time_stop_enabled,
                  })}
                  className={cn(
                    'min-h-[28px] px-2 rounded-lg border text-[10px] font-semibold transition-colors cursor-pointer',
                    draftConfig.time_stop_enabled
                      ? 'bg-purple/20 border-purple/50 text-purple-200'
                      : 'bg-background/50 border-border/40 text-dim hover:text-text'
                  )}
                >
                  Time Stop {draftConfig.time_stop_enabled ? 'ON' : 'Off'}
                </button>

                {draftConfig.time_stop_enabled && (
                  <div className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                    <input
                      type="number"
                      min="1"
                      max="200"
                      step="1"
                      aria-label="Time stop candles"
                      value={draftConfig.time_stop_candles ?? 12}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          time_stop_candles: Number.isFinite(v) ? Math.max(1, Math.min(200, v)) : 12,
                        });
                      }}
                      className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                    <span className="font-sans text-[10px]">bars · MFE</span>
                    <input
                      type="number"
                      min="0"
                      max="5"
                      step="0.1"
                      aria-label="Time stop min MFE R"
                      value={draftConfig.time_stop_min_mfe_r ?? 0.5}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onMarketConfigDraftChange({
                          ...draftConfig,
                          time_stop_min_mfe_r: Number.isFinite(v) ? Math.max(0, Math.min(5, v)) : 0.5,
                        });
                      }}
                      className="w-14 min-h-[28px] px-1.5 rounded-lg bg-background/70 border border-border/45 text-text text-[11px] font-mono tabular-nums focus:border-purple focus:outline-none"
                    />
                    <span className="font-sans text-[10px]">R</span>
                  </div>
                )}

                <button
                  type="button"
                  aria-pressed={Boolean(draftConfig.trigger_candle_exit_enabled)}
                  onClick={() => onMarketConfigDraftChange({
                    ...draftConfig,
                    trigger_candle_exit_enabled: !draftConfig.trigger_candle_exit_enabled,
                  })}
                  className={cn(
                    'min-h-[28px] px-2 rounded-lg border text-[10px] font-semibold transition-colors cursor-pointer',
                    draftConfig.trigger_candle_exit_enabled
                      ? 'bg-purple/20 border-purple/50 text-purple-200'
                      : 'bg-background/50 border-border/40 text-dim hover:text-text'
                  )}
                >
                  Trigger Exit {draftConfig.trigger_candle_exit_enabled ? 'ON' : 'Off'}
                </button>

                {draftConfig.trigger_candle_exit_enabled && (
                  <div className="inline-flex items-center gap-1.5 text-[10.5px] text-dim font-mono">
                    <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                      {['close', 'wick'].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => onMarketConfigDraftChange({ ...draftConfig, trigger_candle_exit_mode: m })}
                          className={cn(
                            'px-1.5 py-0.5 min-h-[24px] rounded text-[10px] font-mono capitalize font-semibold cursor-pointer',
                            (draftConfig.trigger_candle_exit_mode || 'close') === m
                              ? 'bg-purple/25 text-purple-200'
                              : 'text-dim hover:text-text'
                          )}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="border-t border-border/25 pt-2">
              <button
                type="button"
                onClick={() => setShowSignalPicker((v) => !v)}
                aria-expanded={showSignalPicker}
                className="w-full flex items-center justify-between gap-2 text-left py-0.5 cursor-pointer"
              >
                <div className="flex items-center gap-2 text-[10.5px]">
                  <SlidersHorizontal size={11} className="text-purple-400" />
                  <span className="font-semibold uppercase tracking-wider text-text">
                    Entry Signals ({draftSignals.length})
                  </span>
                  {signalDiffCounts.added > 0 && (
                    <span className="font-mono text-green">+{signalDiffCounts.added} added</span>
                  )}
                  {signalDiffCounts.removed > 0 && (
                    <span className="font-mono text-red">−{signalDiffCounts.removed} removed</span>
                  )}
                </div>
                <ChevronDown
                  size={13}
                  className={cn('text-dim transition-transform', showSignalPicker && 'rotate-180')}
                />
              </button>

              {showSignalPicker && (
                <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {signalGroups.map((group) => (
                    <div key={group.id} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[9.5px] uppercase tracking-wider text-dim/90 font-semibold">
                        <span>{group.label}</span>
                        {group.exclusive && <span className="font-mono text-[9px] text-dim/70">1 max</span>}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {group.signals.map((sig) => {
                          const isActive = draftSignalsSet.has(sig.key);
                          const wasBase = baseSignalsSet.has(sig.key);
                          const isAdded = isActive && !wasBase;
                          const isRemoved = !isActive && wasBase;
                          return (
                            <button
                              key={sig.key}
                              type="button"
                              onClick={() => handleToggleMarketSignal(sig.key)}
                              aria-pressed={isActive}
                              className={cn(
                                'min-h-[28px] px-2 py-0.5 rounded-md border text-[10px] font-medium transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                                isAdded
                                  ? 'bg-green/15 border-green/50 text-green font-semibold'
                                  : isActive
                                    ? 'bg-purple/20 border-purple/50 text-purple-200 font-semibold'
                                    : isRemoved
                                      ? 'bg-red/10 border-red/35 text-red/85 line-through'
                                      : 'bg-background/45 border-border/35 text-dim hover:text-text'
                              )}
                            >
                              {isAdded ? '+ ' : isRemoved ? '− ' : ''}
                              {sig.label || formatWhatIfSignalLabel(sig.key)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/25">
              <div className="flex items-center gap-2 text-[10.5px] text-dim font-mono tabular-nums">
                <span>{fmtWindowLabel(windowRange, forkPoint)}</span>
                <span>·</span>
                <span>{effectiveSymbolCount} pairs</span>
                {marketReplayState?.fromCache && marketReplayState?.status === 'done' && (
                  <>
                    <span>·</span>
                    <span className="text-purple-300 font-sans">Cached</span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {marketReplayState?.status === 'done' && (
                  <button
                    type="button"
                    onClick={onClearMarketReplay}
                    className="min-h-[34px] px-2.5 rounded-lg border border-border/45 bg-background/60 text-dim hover:text-text text-[11px] font-medium cursor-pointer"
                  >
                    Clear Curve
                  </button>
                )}

                {isRunning ? (
                  <button
                    type="button"
                    data-testid="whatif-cancel-replay"
                    onClick={onCancelMarketReplay}
                    className="min-h-[34px] px-3 rounded-lg bg-red/15 hover:bg-red/25 border border-red/45 text-red text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Square size={11} />
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="whatif-run-replay"
                    disabled={draftSignals.length === 0}
                    onClick={onRunMarketReplay}
                    className="min-h-[34px] px-3 rounded-lg bg-purple/25 hover:bg-purple/35 border border-purple/55 text-purple-100 disabled:opacity-40 text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                  >
                    <Play size={11} />
                    {forkPoint ? 'Replay from Branch' : 'Run Market Replay'}
                  </button>
                )}
              </div>
            </div>

            <SmoothCollapse isOpen={isRunning}>
              <LiveProgressTicker
                isRunning={isRunning}
                keepMountedOnStop
                progress={progress}
                accent="purple"
                icon="sparkles"
                bordered={false}
                fallbackMessage="Replaying market candles…"
                idleHints={[
                  'Downloading historical candles from exchange…',
                  'Evaluating altered entry & exit rules…',
                  'Tracking simulated stops, targets & equity curve…',
                ]}
                className="pt-1"
              />
            </SmoothCollapse>

            {marketReplayState?.status === 'error' && marketReplayState?.error && (
              <div
                role="alert"
                className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-red/10 border border-red/35 text-red text-[11px]"
              >
                <AlertTriangle size={13} className="shrink-0" />
                <span className="truncate">{marketReplayState.error}</span>
              </div>
            )}
          </div>
        )
      )}

      {/* TAB 2: SYMBOLS IMPACT BREAKDOWN */}
      {drawerTab === 'symbols' && (
        focusedSymbols.length === 0 ? (
          <div className="py-5 text-center text-dim text-[11px]">
            Adjust a Filter rule or run Market Replay to compare per-symbol performance diffs.
          </div>
        ) : (
          <div data-testid="whatif-symbols-table">
            {/* Mobile Compact 2-Line Rows (zero horizontal clipping) */}
            <div className="divide-y divide-border/20 sm:hidden font-mono tabular-nums text-[10.5px]">
              {focusedSymbols.map((row) => (
                <div
                  key={row.symbol}
                  onClick={() => handleJumpSymbol(row.symbol)}
                  className="py-2 flex flex-col gap-0.5 hover:bg-background/50 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-text truncate">{row.symbol}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={cn('text-[10px]', row.actualPnl >= 0 ? 'text-green' : 'text-red')}>
                        {fmtUSD(row.actualPnl)}
                      </span>
                      <span className="text-dim">→</span>
                      <span className="text-purple-300 font-semibold">{fmtUSD(row.altPnl)}</span>
                      <span
                        className={cn(
                          'font-bold text-[10px]',
                          row.deltaPnl > 0 ? 'text-green' : row.deltaPnl < 0 ? 'text-red' : 'text-dim'
                        )}
                      >
                        ({fmtSignedUsd(row.deltaPnl)})
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-dim">
                    <span>
                      Trades {row.actualTrades} → <span className="text-text">{row.altTrades}</span>
                    </span>
                    <span>
                      WR {row.actualWr.toFixed(0)}% → <span className="text-text">{row.altWr.toFixed(0)}%</span>
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Full Symbols Table */}
            <div className="hidden sm:block overflow-x-auto no-scrollbar">
              <table className="w-full text-left border-collapse font-mono tabular-nums text-[10.5px]">
                <thead>
                  <tr className="border-b border-border/30 text-[9.5px] font-sans uppercase tracking-wider text-dim">
                    <th className="py-1.5 pr-2 font-semibold">Symbol</th>
                    <th className="py-1.5 px-2 text-right font-semibold">Actual</th>
                    <th className="py-1.5 px-2 text-right font-semibold">What-If</th>
                    <th className="py-1.5 px-2 text-right font-semibold">Delta</th>
                    <th className="py-1.5 px-2 text-right font-semibold">Trades</th>
                    <th className="py-1.5 pl-2 text-right font-semibold">WR%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/20">
                  {focusedSymbols.map((row) => (
                    <tr
                      key={row.symbol}
                      onClick={() => handleJumpSymbol(row.symbol)}
                      className="hover:bg-background/50 cursor-pointer transition-colors"
                    >
                      <td className="py-1.5 pr-2 font-semibold text-text whitespace-nowrap">
                        {row.symbol}
                      </td>
                      <td className={cn('py-1.5 px-2 text-right', row.actualPnl >= 0 ? 'text-green' : 'text-red')}>
                        {fmtUSD(row.actualPnl)}
                      </td>
                      <td className="py-1.5 px-2 text-right text-purple-300 font-semibold">
                        {fmtUSD(row.altPnl)}
                      </td>
                      <td
                        className={cn(
                          'py-1.5 px-2 text-right font-bold',
                          row.deltaPnl > 0 ? 'text-green' : row.deltaPnl < 0 ? 'text-red' : 'text-dim'
                        )}
                      >
                        {fmtSignedUsd(row.deltaPnl)}
                      </td>
                      <td className="py-1.5 px-2 text-right text-dim">
                        {row.actualTrades} → <span className="text-text">{row.altTrades}</span>
                      </td>
                      <td className="py-1.5 pl-2 text-right text-dim">
                        {row.actualWr.toFixed(0)}% → <span className="text-text">{row.altWr.toFixed(0)}%</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {/* TAB 3: CHRONOLOGICAL TRADE TIMELINE DIFFS (Interactive with Candlestick Diff Viewer) */}
      {drawerTab === 'timeline' && (
        focusedDiffs.length === 0 ? (
          <div className="py-5 text-center text-dim text-[11px]">
            Adjust a Filter rule or run Market Replay to inspect trade-by-trade timeline diffs and candlestick overlays.
          </div>
        ) : (
          <div data-testid="whatif-timeline-list" className="flex flex-col gap-2">
            {/* Compact Filters */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center bg-background/60 border border-border/40 rounded-lg p-0.5">
                {[
                  { id: 'diffs', label: `Diffs (${diffOnlyCount})` },
                  { id: 'skipped', label: 'Skipped' },
                  { id: 'modified', label: 'Modified' },
                  { id: 'new', label: 'New' },
                  { id: 'all', label: `All (${focusedDiffs.length})` },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setDiffStatusFilter(opt.id);
                      setVisibleRows(PAGE_SIZE);
                    }}
                    className={cn(
                      'px-2 py-0.5 min-h-[26px] rounded text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
                      diffStatusFilter === opt.id ? 'bg-purple/20 text-purple-200' : 'text-dim hover:text-text'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {symbolFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setSymbolFilter('ALL')}
                  className="text-[10.5px] font-mono text-purple-300 hover:text-purple-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  Symbol: {symbolFilter} <X size={11} />
                </button>
              )}
            </div>

            {filteredDiffs.length === 0 ? (
              <div className="py-4 text-center text-dim text-[11px]">
                No trades match this filter.
              </div>
            ) : (
              <div className="divide-y divide-border/20 border-t border-border/25">
                {filteredDiffs.slice(0, visibleRows).map((item) => {
                  const isInspected = inspectedDiff?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        'py-1.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-[10.5px] transition-colors',
                        isInspected && 'bg-purple/10 px-1.5 -mx-1.5 rounded-lg'
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 font-mono tabular-nums">
                        <span className="text-dim text-[10px]">{fmtShortTs(item.exitTs)}</span>
                        <span className="font-bold text-text">{item.symbol}</span>
                        <span className={cn('text-[10px] font-semibold', item.direction === 'LONG' ? 'text-green' : 'text-red')}>
                          {item.direction}
                        </span>
                        <span aria-hidden="true" className="text-dim">·</span>
                        <span
                          className={cn(
                            'font-sans text-[10.5px] font-medium truncate max-w-[160px]',
                            item.status === 'skipped'
                              ? 'text-amber'
                              : item.status === 'new'
                                ? 'text-purple-300'
                                : item.status === 'modified'
                                  ? 'text-accent'
                                  : 'text-dim'
                          )}
                        >
                          {item.reason}
                        </span>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums">
                        <div className="text-right whitespace-nowrap">
                          <span className={cn(item.actualPnl >= 0 ? 'text-green' : 'text-red')}>
                            {item.status === 'new' ? '$0' : fmtUSD(item.actualPnl)}
                          </span>
                          <span className="text-dim mx-1">→</span>
                          <span className="text-purple-300 font-semibold">{fmtUSD(item.altPnl)}</span>
                          {Math.abs(item.deltaPnl) > 0.01 && (
                            <span className={cn('ml-1 text-[10px] font-bold', item.deltaPnl > 0 ? 'text-green' : 'text-red')}>
                              ({fmtSignedUsd(item.deltaPnl)})
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          data-testid={`whatif-inspect-candle-${item.id}`}
                          onClick={() => onInspectDiff(isInspected ? null : item)}
                          className={cn(
                            'min-h-[28px] px-2 py-0.5 rounded-md border text-[10px] font-sans font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap',
                            isInspected
                              ? 'bg-purple/25 border-purple text-purple-100'
                              : 'bg-background/60 border-border/45 text-dim hover:text-text hover:border-purple/45'
                          )}
                        >
                          <CandlestickChart size={11} />
                          {isInspected ? 'Viewing' : 'Candles'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {filteredDiffs.length > visibleRows && (
              <button
                type="button"
                onClick={() => setVisibleRows((v) => v + PAGE_SIZE)}
                className="self-center min-h-[30px] px-3 py-1 rounded-lg border border-border/40 bg-background/50 text-[10.5px] font-semibold text-dim hover:text-text cursor-pointer"
              >
                Show more ({filteredDiffs.length - visibleRows} remaining)
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
});

WhatIfOverlayDrawer.displayName = 'WhatIfOverlayDrawer';

export default WhatIfOverlayDrawer;
