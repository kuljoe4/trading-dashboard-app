import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, TrendingDown, CheckCircle2, ArrowUpRight, Check, X, RotateCcw, ChevronDown, Layers } from 'lucide-react';
import { cn, Tooltip } from './ui/primitives';
import {
  analyzeTradeSelectivity,
  analyzeTradeSelectivityByStrategy,
  MIN_STRATEGY_SELECTIVITY_TRADES,
  SELECTIVITY_TARGETS,
} from '../utils/tradeSelectivity';
import { shouldIgnoreTapClick } from '../utils/tapGuard.js';

const STATUS_META = {
  TIGHTEN_FREQUENCY: {
    Icon: TrendingDown,
    shortLabel: 'Tighten',
    dotClass: 'bg-amber',
    accentText: 'text-amber',
    iconBg: 'bg-amber/10 border-amber/25 text-amber',
  },
  ROOM_TO_SCALE: {
    Icon: ArrowUpRight,
    shortLabel: 'Scale OK',
    dotClass: 'bg-green',
    accentText: 'text-green',
    iconBg: 'bg-green/10 border-green/25 text-green',
  },
  BALANCED_EFFICIENCY: {
    Icon: CheckCircle2,
    shortLabel: 'Balanced',
    dotClass: 'bg-accent',
    accentText: 'text-accent',
    iconBg: 'bg-accent/10 border-accent/25 text-accent',
  },
};

function fmtSignedUsd(v) {
  const n = Number(v) || 0;
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
}

function fmtSignedR(v) {
  const n = Number(v) || 0;
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
}

export const TradeSelectivityCard = React.memo(function TradeSelectivityCard({
  trades,
  strategyLabel = null,
  hitRateRatio,
  rrOptimization,
  onApplyPatch,
}) {
  const effectiveHitRateRatio =
    typeof hitRateRatio === 'number'
      ? hitRateRatio
      : rrOptimization?.hitRateRatio;

  const isScopedSingleStrategy = typeof strategyLabel === 'string' && strategyLabel.trim().length > 0;
  const scopedLabel = isScopedSingleStrategy ? strategyLabel.trim() : null;

  const [dismissed, setDismissed] = useState(false);
  const [selectedStrategyLabel, setSelectedStrategyLabel] = useState(null);
  const [showReplayTable, setShowReplayTable] = useState(false);
  const [showAllStrategies, setShowAllStrategies] = useState(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState(null);
  const [appliedKey, setAppliedKey] = useState(null);
  const appliedTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (appliedTimerRef.current) {
        clearTimeout(appliedTimerRef.current);
      }
    };
  }, []);

  const scopedAnalysis = useMemo(
    () => (isScopedSingleStrategy ? analyzeTradeSelectivity(trades, effectiveHitRateRatio, scopedLabel) : null),
    [isScopedSingleStrategy, trades, effectiveHitRateRatio, scopedLabel]
  );

  const groupedAnalysis = useMemo(
    () => (!isScopedSingleStrategy ? analyzeTradeSelectivityByStrategy(trades, effectiveHitRateRatio) : null),
    [isScopedSingleStrategy, trades, effectiveHitRateRatio]
  );

  // Scoped single-strategy mode with < 5 trades -> render nothing
  if (isScopedSingleStrategy && !scopedAnalysis) {
    return null;
  }

  // Per-strategy mode with no closed trades at all -> render nothing
  if (!isScopedSingleStrategy && !groupedAnalysis) {
    return null;
  }

  const strategies = isScopedSingleStrategy ? [scopedAnalysis] : groupedAnalysis.strategies;
  const underSampledStrategies = isScopedSingleStrategy ? [] : groupedAnalysis.underSampledStrategies;

  // Honest per-strategy sample floor notice when total trades >= 5 but no single strategy has 5+ yet
  if (strategies.length === 0) {
    if (underSampledStrategies.length === 0) return null;
    const previewList = underSampledStrategies
      .slice(0, 4)
      .map((s) => `${s.strategyLabel} (${s.tradeCount}/${MIN_STRATEGY_SELECTIVITY_TRADES})`)
      .join(' · ');
    return (
      <section
        data-testid="trade-selectivity-undersampled"
        aria-label="Per-Strategy Trade Selectivity Pending"
        className="bg-surface border border-border rounded-2xl px-4 py-3 text-xs text-dim max-w-full min-w-0 [contain:layout_style]"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <SlidersHorizontal size={15} className="text-accent shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 break-words">
            <span className="font-semibold text-text">Per-Strategy Selectivity Check</span>
            <span className="mx-1.5">·</span>
            <span>
              Needs at least {MIN_STRATEGY_SELECTIVITY_TRADES} closed trades in the same strategy before evaluating cooldown filters (keeps strategies isolated):{' '}
              <span className="font-mono tabular-nums text-text/80">{previewList}</span>
              {underSampledStrategies.length > 4 ? ` +${underSampledStrategies.length - 4} more` : ''}.
            </span>
          </div>
        </div>
      </section>
    );
  }

  const activeAnalysis =
    strategies.find((st) => st.strategyLabel === selectedStrategyLabel) || strategies[0];
  const activeStrategyName = activeAnalysis.strategyLabel || 'Momentum Strategy';

  const meta = STATUS_META[activeAnalysis.status] || STATUS_META.BALANCED_EFFICIENCY;
  const StatusIcon = meta.Icon;
  const { baseline, scenarios, bestCounterfactual, recommendedScenario, burstDecay } = activeAnalysis;

  const activeScenario =
    scenarios.find((s) => s.id === selectedScenarioId) ||
    recommendedScenario ||
    bestCounterfactual ||
    null;

  const confidenceText =
    activeAnalysis.confidence === 'HIGH'
      ? `High confidence (${activeAnalysis.sampleSize} trades)`
      : activeAnalysis.confidence === 'MODERATE'
        ? `Moderate confidence (${activeAnalysis.sampleSize} trades)`
        : `Preliminary (${activeAnalysis.sampleSize} trades · 15+ recommended)`;

  const handleSelectStrategy = (nextLabel) => {
    setSelectedStrategyLabel(nextLabel);
    setSelectedScenarioId(null);
  };

  if (dismissed) {
    return (
      <div
        data-testid="trade-selectivity-dismissed"
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-surface border border-border rounded-xl text-xs text-dim max-w-full min-w-0 [contain:layout_style]"
      >
        <span className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal size={14} className={cn('shrink-0', meta.accentText)} />
          <span className="truncate">
            Per-Strategy Selectivity hidden ({activeStrategyName}: {activeAnalysis.headline})
          </span>
        </span>
        <button
          type="button"
          onClick={() => setDismissed(false)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-2 py-1.5 min-h-[34px] cursor-pointer shrink-0"
        >
          <RotateCcw size={12} />
          Show
        </button>
      </div>
    );
  }

  const currentAppliedKey = activeScenario ? `${activeStrategyName}::${activeScenario.id}` : null;
  const isApplied = currentAppliedKey !== null && appliedKey === currentAppliedKey;

  const handleApplyScenario = (scenario) => {
    if (!scenario?.optionalPatch || typeof onApplyPatch !== 'function') return;
    onApplyPatch(scenario.optionalPatch, scenario, activeStrategyName);
    const key = `${activeStrategyName}::${scenario.id}`;
    setAppliedKey(key);
    if (appliedTimerRef.current) clearTimeout(appliedTimerRef.current);
    appliedTimerRef.current = setTimeout(() => {
      setAppliedKey(null);
      appliedTimerRef.current = null;
    }, 2600);
  };

  const expColor =
    baseline.expectancyR >= SELECTIVITY_TARGETS.expectancyRGood
      ? 'text-green'
      : baseline.expectancyR < SELECTIVITY_TARGETS.expectancyRWeak
        ? 'text-red'
        : 'text-amber';

  const feeColor =
    baseline.feeDragPct < SELECTIVITY_TARGETS.feeDragGoodPct
      ? 'text-green'
      : baseline.feeDragPct >= SELECTIVITY_TARGETS.feeDragWarnPct
        ? 'text-red'
        : 'text-amber';

  const pfColor =
    baseline.profitFactor >= SELECTIVITY_TARGETS.profitFactorGood
      ? 'text-green'
      : baseline.profitFactor < SELECTIVITY_TARGETS.profitFactorWarn
        ? 'text-red'
        : 'text-amber';

  const tightenCount = strategies.filter((s) => s.status === 'TIGHTEN_FREQUENCY').length;

  return (
    <section
      data-testid="trade-selectivity-card"
      aria-label={`Per-Strategy Trade Selectivity Analysis for ${activeStrategyName}`}
      className="bg-surface border border-border rounded-2xl p-3.5 sm:p-5 shadow-sm overflow-hidden max-w-full min-w-0 [contain:layout_style]"
    >
      {/* Header Row */}
      <div className="flex items-start justify-between gap-2.5 sm:gap-3 min-w-0">
        <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
          <div className={cn('w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5', meta.iconBg)}>
            <StatusIcon size={17} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-dim font-medium">
              <span className="font-semibold text-text/85">
                Per-Strategy Selectivity · {activeStrategyName}
              </span>
              <span aria-hidden="true">·</span>
              <span className={activeAnalysis.confidence === 'PRELIMINARY' ? 'text-amber' : 'text-dim'}>
                {confidenceText}
              </span>
            </div>
            <h4 className="text-sm sm:text-base font-bold text-text tracking-tight mt-0.5 break-words">
              {activeAnalysis.headline}
            </h4>
          </div>
        </div>

        <Tooltip content="Dismiss selectivity check for this view" side="left">
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss Trade Selectivity Check"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-dim hover:text-text hover:bg-white/[0.04] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
          >
            <X size={15} />
          </button>
        </Tooltip>
      </div>

      {/* Per-Strategy Switcher (only shown when 2+ eligible strategies exist) */}
      {strategies.length > 1 && (
        <div className="mt-3 pt-3 border-t border-border/40 flex flex-col gap-2 min-w-0" data-testid="selectivity-strategy-switcher">
          <div className="flex items-center justify-between gap-2 min-w-0 text-[11px] text-dim">
            <span className="font-medium truncate">
              {strategies.length} strategies analyzed independently
              {tightenCount > 0 ? ` · ${tightenCount} flagged to tighten` : ''}
            </span>
            <button
              type="button"
              onClick={() => setShowAllStrategies((prev) => !prev)}
              data-testid="toggle-all-strategies-btn"
              className="inline-flex items-center gap-1 text-accent font-semibold hover:underline cursor-pointer shrink-0 py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
            >
              <Layers size={12} />
              <span>{showAllStrategies ? 'Hide Overview' : 'All Strategies'}</span>
            </button>
          </div>

          {/* Mobile (< 640px): Native full-width selector — zero horizontal overflow */}
          <div className="sm:hidden">
            <label htmlFor="selectivity-strategy-mobile-select" className="sr-only">
              Select strategy to inspect
            </label>
            <select
              id="selectivity-strategy-mobile-select"
              data-testid="selectivity-strategy-mobile-select"
              value={activeStrategyName}
              onChange={(e) => handleSelectStrategy(e.target.value)}
              className="w-full min-h-[40px] rounded-xl bg-background border border-border px-3 py-2 text-xs font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {strategies.map((st) => {
                const stMeta = STATUS_META[st.status] || STATUS_META.BALANCED_EFFICIENCY;
                return (
                  <option key={st.strategyLabel} value={st.strategyLabel}>
                    {st.strategyLabel} ({st.sampleSize} trades · {stMeta.shortLabel})
                  </option>
                );
              })}
            </select>
          </div>

          {/* Tablet/Desktop (>= 640px): Clean wrapping strategy selector strip */}
          <div className="hidden sm:flex flex-wrap items-center gap-1.5 min-w-0" role="tablist" aria-label="Strategies">
            {strategies.map((st) => {
              const stMeta = STATUS_META[st.status] || STATUS_META.BALANCED_EFFICIENCY;
              const isActive = st.strategyLabel === activeStrategyName;
              return (
                <button
                  key={st.strategyLabel}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handleSelectStrategy(st.strategyLabel)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer max-w-full min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    isActive
                      ? 'bg-accent/10 border-accent/50 text-text font-semibold'
                      : 'bg-background/30 border-border/60 text-dim hover:text-text hover:border-border'
                  )}
                >
                  <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', stMeta.dotClass)} aria-hidden="true" />
                  <span className="truncate max-w-[180px]">{st.strategyLabel}</span>
                  <span className="font-mono tabular-nums text-[10.5px] opacity-75 shrink-0">{st.sampleSize}</span>
                </button>
              );
            })}
          </div>

          {/* Expandable Per-Strategy Quick Comparison Grid */}
          {showAllStrategies && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 min-w-0" data-testid="selectivity-all-strategies-grid">
              {strategies.map((st) => {
                const stMeta = STATUS_META[st.status] || STATUS_META.BALANCED_EFFICIENCY;
                const isActive = st.strategyLabel === activeStrategyName;
                return (
                  <button
                    key={st.strategyLabel}
                    type="button"
                    onClick={() => {
                      handleSelectStrategy(st.strategyLabel);
                      setShowAllStrategies(false);
                    }}
                    className={cn(
                      'w-full text-left rounded-xl border p-2.5 min-h-[44px] transition-colors cursor-pointer min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                      isActive
                        ? 'border-accent/60 bg-accent/8'
                        : 'border-border/60 bg-background/25 hover:bg-white/[0.03]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-text truncate min-w-0">
                        <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', stMeta.dotClass)} aria-hidden="true" />
                        <span className="truncate">{st.strategyLabel}</span>
                      </span>
                      <span className={cn('text-[10.5px] font-semibold shrink-0', stMeta.accentText)}>
                        {stMeta.shortLabel}
                      </span>
                    </div>
                    <div className="mt-1 grid grid-cols-3 gap-1.5 font-mono tabular-nums text-[11px] text-dim">
                      <span className="truncate">{fmtSignedR(st.baseline.expectancyR)}/tr</span>
                      <span className="text-center truncate">{st.baseline.feeDragPct.toFixed(0)}% fee</span>
                      <span
                        className={cn(
                          'text-right truncate',
                          st.bestCounterfactual && st.bestCounterfactual.pnlDelta > 0 ? 'text-green font-semibold' : 'text-dim'
                        )}
                      >
                        {st.bestCounterfactual ? fmtSignedUsd(st.bestCounterfactual.pnlDelta) : 'Spaced'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Plain-English Summary & Rationale */}
      <p className="mt-3 text-xs sm:text-[13px] text-text/90 leading-relaxed break-words">
        {activeAnalysis.summary}{' '}
        <span className="text-dim">{activeAnalysis.rationale}</span>
      </p>

      {/* 4-Column Efficiency Threshold Strip */}
      <div className="mt-3.5 pt-3.5 border-t border-border/50 grid grid-cols-2 md:grid-cols-4 gap-3 font-mono tabular-nums min-w-0">
        <Tooltip content="Average net R-multiple earned per closed trade for this strategy. Healthy target: >= +0.15R/trade. Below +0.08R usually indicates marginal setups or fee erosion.">
          <div className="cursor-help min-w-0">
            <span className="block font-sans text-[10.5px] text-dim font-medium truncate">Expectancy / Trade</span>
            <span className={cn('block text-sm font-bold truncate mt-0.5', expColor)}>
              {fmtSignedR(baseline.expectancyR)}
            </span>
            <span className="block font-sans text-[10px] text-dim/80 truncate">
              Target ≥ +0.15R · {fmtSignedUsd(baseline.avgPnl)}
            </span>
          </div>
        </Tooltip>

        <Tooltip content="Total realized exchange fees divided by gross winning profit for this strategy. Healthy target: < 20%. Above 30% is a classic overtrading signal.">
          <div className="cursor-help min-w-0">
            <span className="block font-sans text-[10.5px] text-dim font-medium truncate">Fee Drag Ratio</span>
            <span className={cn('block text-sm font-bold truncate mt-0.5', feeColor)}>
              {baseline.feeDragPct.toFixed(1)}%
            </span>
            <span className="block font-sans text-[10px] text-dim/80 truncate">
              Target &lt; 20% · ${baseline.totalFees.toFixed(2)} fees
            </span>
          </div>
        </Tooltip>

        <Tooltip content="Gross winning dollars divided by gross losing dollars for this strategy. Healthy active futures target: >= 1.40. Below 1.20 signals diluted setups.">
          <div className="cursor-help min-w-0">
            <span className="block font-sans text-[10.5px] text-dim font-medium truncate">Profit Factor</span>
            <span className={cn('block text-sm font-bold truncate mt-0.5', pfColor)}>
              {baseline.profitFactor.toFixed(2)}
            </span>
            <span className="block font-sans text-[10px] text-dim/80 truncate">
              Target ≥ 1.40 · {baseline.winRate.toFixed(1)}% WR
            </span>
          </div>
        </Tooltip>

        <Tooltip content="Best counterfactual 'fewer trades' simulation on this strategy's closed history (preserving at least 45% of its trades to prevent cherry-picking).">
          <div className="cursor-help min-w-0">
            <span className="block font-sans text-[10.5px] text-dim font-medium truncate">Best Fewer-Trades Δ</span>
            {bestCounterfactual ? (
              <>
                <span className={cn('block text-sm font-bold truncate mt-0.5', bestCounterfactual.pnlDelta > 0 ? 'text-green' : 'text-dim')}>
                  {fmtSignedUsd(bestCounterfactual.pnlDelta)}
                </span>
                <span className="block font-sans text-[10px] text-dim/80 truncate">
                  {bestCounterfactual.shortLabel} (-{bestCounterfactual.skippedCount} trades)
                </span>
              </>
            ) : (
              <>
                <span className="block text-sm font-bold text-dim truncate mt-0.5">No overlap</span>
                <span className="block font-sans text-[10px] text-dim/80 truncate">Entries well spaced</span>
              </>
            )}
          </div>
        </Tooltip>
      </div>

      {/* Sequence Decay Callout (only when 3rd+ burst entries exist for this strategy) */}
      {burstDecay.lateCount >= 2 && (
        <div className="mt-3 pt-2.5 border-t border-border/35 flex flex-wrap items-center justify-between gap-2 text-[11px] text-dim min-w-0">
          <span className="min-w-0 break-words">
            <strong className="text-text/90">Burst Sequence Check (60m):</strong>{' '}
            Initial trades (#1–2, {burstDecay.earlyCount}x) averaged{' '}
            <span className={cn('font-mono tabular-nums font-semibold', burstDecay.earlyExpectancyR >= 0 ? 'text-green' : 'text-red')}>
              {fmtSignedR(burstDecay.earlyExpectancyR)}
            </span>{' '}
            ({burstDecay.earlyWinRate.toFixed(0)}% WR) vs. rapid #3+ follow-ups ({burstDecay.lateCount}x) at{' '}
            <span className={cn('font-mono tabular-nums font-semibold', burstDecay.lateExpectancyR >= 0 ? 'text-green' : 'text-red')}>
              {fmtSignedR(burstDecay.lateExpectancyR)}
            </span>{' '}
            ({burstDecay.lateWinRate.toFixed(0)}% WR).
          </span>
        </div>
      )}

      {/* Optional Opt-In Action & Counterfactual Replay Toggle */}
      {scenarios.length > 0 && (
        <div className="mt-3.5 pt-3.5 border-t border-border/50 flex flex-col gap-3 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setShowReplayTable((prev) => !prev)}
              aria-expanded={showReplayTable}
              data-testid="toggle-selectivity-replay-btn"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline cursor-pointer w-fit min-h-[36px] py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
            >
              <SlidersHorizontal size={13} />
              <span>{showReplayTable ? 'Hide' : 'Compare'} {scenarios.length} Counterfactual Filters</span>
              <ChevronDown size={13} className={cn('transition-transform duration-150', showReplayTable && 'rotate-180')} />
            </button>

            {activeScenario && activeScenario.skippedCount > 0 && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
                <span className="text-[11px] font-mono tabular-nums text-dim truncate" title={`${activeStrategyName}: ${activeScenario.patchSummary}`}>
                  {activeScenario.patchSummary}
                </span>
                <button
                  type="button"
                  onClick={() => handleApplyScenario(activeScenario)}
                  data-testid="apply-selectivity-patch-btn"
                  className={cn(
                    'w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-[38px] rounded-xl text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer shrink-0',
                    isApplied
                      ? 'bg-green text-white'
                      : 'bg-accent text-white hover:bg-accent/90'
                  )}
                >
                  {isApplied ? <Check size={14} /> : <SlidersHorizontal size={14} />}
                  {isApplied ? 'Added to Draft' : `Apply ${activeScenario.shortLabel}`}
                </button>
              </div>
            )}
          </div>

          {showReplayTable && (
            <>
              {/* Mobile-first stacked scenario cards (< 640px): zero horizontal table scrubbing */}
              <div className="sm:hidden flex flex-col gap-2 min-w-0" data-testid="selectivity-replay-mobile">
                <div className="rounded-xl border border-border/70 bg-background/40 p-3 font-mono tabular-nums min-w-0">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="font-sans text-xs font-semibold text-text truncate">Actual ({activeStrategyName})</span>
                    <span className={cn('text-xs font-bold shrink-0', baseline.netPnl >= 0 ? 'text-green' : 'text-red')}>
                      {fmtSignedUsd(baseline.netPnl)}
                    </span>
                  </div>
                  <div className="mt-1.5 grid grid-cols-3 gap-2 text-[11px] text-dim">
                    <span>{baseline.count} trades</span>
                    <span className="text-center">{baseline.winRate.toFixed(1)}% WR</span>
                    <span className="text-right">{fmtSignedR(baseline.expectancyR)}</span>
                  </div>
                </div>

                {scenarios.map((sc) => {
                  const isSelected = activeScenario?.id === sc.id;
                  const selectable = sc.skippedCount > 0;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      disabled={!selectable}
                      onClick={(e) => {
                        if (shouldIgnoreTapClick(e)) return;
                        if (selectable) setSelectedScenarioId(sc.id);
                      }}
                      className={cn(
                        'w-full text-left rounded-xl border p-3 min-h-[44px] font-mono tabular-nums transition-colors min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent touch-manipulation',
                        isSelected
                          ? 'border-accent/60 bg-accent/8'
                          : 'border-border/60 bg-background/20',
                        selectable ? 'cursor-pointer sm:active:bg-white/[0.04]' : 'opacity-60 cursor-default'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <span className="font-sans text-xs font-semibold text-text truncate">
                          {sc.label}
                          {bestCounterfactual?.id === sc.id && sc.improvedNetPnl && (
                            <span className="ml-1.5 text-[10px] font-semibold text-green">· Best</span>
                          )}
                        </span>
                        <span
                          className={cn(
                            'text-xs font-bold shrink-0',
                            sc.pnlDelta > 0 ? 'text-green' : sc.pnlDelta < 0 ? 'text-red' : 'text-text'
                          )}
                        >
                          {fmtSignedUsd(sc.netPnl)} ({fmtSignedUsd(sc.pnlDelta)})
                        </span>
                      </div>
                      <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-dim">
                        <span>
                          {sc.keptCount} trades{sc.skippedCount > 0 ? ` (-${sc.skippedCount})` : ''}
                        </span>
                        <span className="text-right">
                          {sc.winRate.toFixed(1)}% WR
                          {sc.winRateDelta !== 0 && (
                            <span className={cn('ml-1', sc.winRateDelta > 0 ? 'text-green' : 'text-red')}>
                              ({sc.winRateDelta > 0 ? '+' : ''}{sc.winRateDelta.toFixed(1)}%)
                            </span>
                          )}
                        </span>
                        <span className={cn(sc.expectancyDelta > 0 ? 'text-green' : sc.expectancyDelta < 0 ? 'text-red' : 'text-dim')}>
                          Exp {fmtSignedR(sc.expectancyR)}
                        </span>
                        <span className="text-right">
                          Fees saved ${sc.feesSaved.toFixed(2)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Tablet & Desktop dense comparison table (>= 640px) */}
              <div className="hidden sm:block max-w-full overflow-x-auto border border-border/70 rounded-xl" data-testid="selectivity-replay-table">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="bg-background/60 border-b border-border/70 text-dim font-sans">
                      <th className="py-2 px-3 font-semibold whitespace-nowrap">Scenario ({activeStrategyName})</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Trades</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Win Rate</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Net PnL (Δ)</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Exp / Trade</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Fees Saved</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/40">
                    <tr className="bg-background/30 text-text">
                      <td className="py-2 px-3 font-sans font-semibold whitespace-nowrap">Actual (Baseline)</td>
                      <td className="py-2 px-3 text-right">{baseline.count}</td>
                      <td className="py-2 px-3 text-right">{baseline.winRate.toFixed(1)}%</td>
                      <td className={cn('py-2 px-3 text-right font-semibold', baseline.netPnl >= 0 ? 'text-green' : 'text-red')}>
                        {fmtSignedUsd(baseline.netPnl)}
                      </td>
                      <td className="py-2 px-3 text-right">{fmtSignedR(baseline.expectancyR)}</td>
                      <td className="py-2 px-3 text-right text-dim">—</td>
                    </tr>
                    {scenarios.map((sc) => {
                      const isSelected = activeScenario?.id === sc.id;
                      return (
                        <tr
                          key={sc.id}
                          onClick={(e) => {
                            if (shouldIgnoreTapClick(e)) return;
                            if (sc.skippedCount > 0) setSelectedScenarioId(sc.id);
                          }}
                          className={cn(
                            'transition-colors touch-manipulation',
                            sc.skippedCount > 0 ? 'cursor-pointer hover:bg-white/[0.03]' : 'opacity-60',
                            isSelected && 'bg-accent/8'
                          )}
                        >
                          <td className="py-2 px-3 font-sans font-medium text-text whitespace-nowrap">
                            {sc.label}
                            {bestCounterfactual?.id === sc.id && sc.improvedNetPnl && (
                              <span className="ml-1.5 text-[10px] font-semibold text-green">· Best</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {sc.keptCount}
                            {sc.skippedCount > 0 && <span className="text-dim ml-1">(-{sc.skippedCount})</span>}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {sc.winRate.toFixed(1)}%
                            {sc.winRateDelta !== 0 && (
                              <span className={cn('ml-1 text-[10.5px]', sc.winRateDelta > 0 ? 'text-green' : 'text-red')}>
                                ({sc.winRateDelta > 0 ? '+' : ''}{sc.winRateDelta.toFixed(1)}%)
                              </span>
                            )}
                          </td>
                          <td className={cn('py-2 px-3 text-right font-semibold whitespace-nowrap', sc.pnlDelta > 0 ? 'text-green' : sc.pnlDelta < 0 ? 'text-red' : 'text-text')}>
                            {fmtSignedUsd(sc.netPnl)}
                            {sc.pnlDelta !== 0 && (
                              <span className="ml-1 text-[10.5px] opacity-85">({fmtSignedUsd(sc.pnlDelta)})</span>
                            )}
                          </td>
                          <td className={cn('py-2 px-3 text-right whitespace-nowrap', sc.expectancyDelta > 0 ? 'text-green' : sc.expectancyDelta < 0 ? 'text-red' : 'text-text')}>
                            {fmtSignedR(sc.expectancyR)}
                          </td>
                          <td className="py-2 px-3 text-right text-dim whitespace-nowrap">
                            {sc.feesSaved > 0 ? `$${sc.feesSaved.toFixed(2)}` : '$0.00'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Honest Methodology Footer + Under-Sampled Strategies Note */}
      <div className="mt-3 pt-2.5 border-t border-border/35 text-[11px] text-dim leading-relaxed break-words space-y-1">
        <p>
          Evaluated strictly on <strong className="text-text/85">{activeStrategyName}</strong> closed trades (min {Math.max(4, Math.ceil(activeAnalysis.sampleSize * 0.45))} kept to prevent cherry-picking). Simulating <em>more</em> trades requires auditing blocked setups in Paper mode.
        </p>
        {underSampledStrategies.length > 0 && (
          <p className="text-[10.5px] text-dim/85">
            Gathering 5+ trades:{' '}
            <span className="font-mono tabular-nums">
              {underSampledStrategies
                .slice(0, 4)
                .map((u) => `${u.strategyLabel} (${u.tradeCount}/5)`)
                .join(' · ')}
              {underSampledStrategies.length > 4 ? ` +${underSampledStrategies.length - 4} more` : ''}
            </span>
          </p>
        )}
      </div>
    </section>
  );
});
