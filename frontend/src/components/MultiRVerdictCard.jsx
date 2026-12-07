import React, { useState, useMemo } from 'react';
import { TrendingUp, Layers, Target, Check, X, BookOpen, Download, RotateCcw } from 'lucide-react';
import { cn, Tooltip } from './ui/primitives';
import { resolveMultiRVerdict, formatStrategyArchetype } from '../utils/multiRVerdict';

const PROFILE_META = {
  RUNNER_WIDE_TRAIL: {
    Icon: TrendingUp,
    accentText: 'text-green',
    iconBg: 'bg-green/10 border-green/25 text-green',
  },
  HYBRID_RATCHET_LADDER: {
    Icon: Layers,
    accentText: 'text-accent',
    iconBg: 'bg-accent/10 border-accent/25 text-accent',
  },
  QUICK_HARVEST_TP: {
    Icon: Target,
    accentText: 'text-amber',
    iconBg: 'bg-amber/10 border-amber/25 text-amber',
  },
};

export const MultiRVerdictCard = React.memo(function MultiRVerdictCard({
  rrOptimization,
  onApplyPatch,
  onOpenGuide,
}) {
  const verdict = useMemo(() => resolveMultiRVerdict(rrOptimization), [rrOptimization]);
  const [dismissed, setDismissed] = useState(false);
  const [applied, setApplied] = useState(false);

  if (!verdict) return null;

  const meta = PROFILE_META[verdict.profile] || PROFILE_META.HYBRID_RATCHET_LADDER;
  const ProfileIcon = meta.Icon;
  const metrics = verdict.metrics || {};
  const sampleSize = Number(rrOptimization?.sampleSize || 0);
  const archetypeText = formatStrategyArchetype(metrics.strategyArchetype);
  const confidenceText =
    verdict.confidence === 'HIGH'
      ? `High confidence (${sampleSize} trades)`
      : verdict.confidence === 'MODERATE'
        ? `Moderate confidence (${sampleSize} trades)`
        : `Preliminary (${sampleSize} trades · 20+ recommended)`;

  if (dismissed) {
    return (
      <div
        data-testid="multi-r-verdict-dismissed"
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-surface border border-border rounded-xl text-xs text-dim"
      >
        <span className="flex items-center gap-2">
          <ProfileIcon size={14} className={meta.accentText} />
          <span>Optional Multi-R recommendation hidden ({verdict.label})</span>
        </span>
        <button
          type="button"
          onClick={() => setDismissed(false)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-1.5 py-0.5 cursor-pointer"
        >
          <RotateCcw size={12} />
          Show
        </button>
      </div>
    );
  }

  const handleApply = () => {
    if (typeof onApplyPatch === 'function' && verdict.optionalPatch) {
      onApplyPatch(verdict.optionalPatch, verdict);
      setApplied(true);
      setTimeout(() => setApplied(false), 2600);
    }
  };

  return (
    <section
      data-testid="multi-r-verdict-card"
      aria-label="Optional strategy-aware Multi-R recommendation"
      className="bg-surface border border-border rounded-2xl p-3.5 sm:p-5 shadow-sm overflow-hidden max-w-full min-w-0"
    >
      {/* Header Row: clean single-elevation layout, unboxed metadata with typographic separators */}
      <div className="flex items-start justify-between gap-2.5 sm:gap-3 min-w-0">
        <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
          <div className={cn('w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5', meta.iconBg)}>
            <ProfileIcon size={17} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-dim font-medium">
              <span className="font-semibold text-text/80">Optional Recommendation</span>
              <span aria-hidden="true">·</span>
              <span>{archetypeText}</span>
              <span aria-hidden="true">·</span>
              <span className={verdict.confidence === 'PRELIMINARY' ? 'text-amber' : 'text-dim'}>
                {confidenceText}
              </span>
            </div>
            <h4 className="text-sm sm:text-base font-bold text-text tracking-tight mt-0.5 break-words">
              {verdict.label}
            </h4>
          </div>
        </div>

        <Tooltip content="Dismiss optional recommendation for this view" side="left">
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss optional Multi-R recommendation"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-dim hover:text-text hover:bg-white/[0.04] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
          >
            <X size={15} />
          </button>
        </Tooltip>
      </div>

      {/* Data-backed explanation */}
      <p className="mt-2.5 text-xs sm:text-[13px] text-text/90 leading-relaxed break-words">
        {verdict.summary}{' '}
        <span className="text-dim">{verdict.rationale}</span>
      </p>

      {/* Hairline-separated tabular metrics + proposed optional draft patch */}
      <div className="mt-3.5 pt-3.5 border-t border-border/50 grid grid-cols-1 md:grid-cols-12 gap-3.5 items-center min-w-0">
        <div className="md:col-span-5 grid grid-cols-3 gap-2 font-mono tabular-nums min-w-0">
          <Tooltip content="Ratio of P90 MFE to Median (P50) MFE. Values >= 2.1x indicate a fat right tail where big trend runners drive expectancy.">
            <div className="cursor-help min-w-0">
              <span className="block font-sans text-[10px] sm:text-[10.5px] text-dim font-medium truncate">Tail Ratio</span>
              <span className={cn('block text-xs sm:text-sm font-bold truncate', Number(metrics.tailRatio) >= 2.1 ? 'text-green' : 'text-text')}>
                {Number(metrics.tailRatio || 0).toFixed(1)}x
              </span>
            </div>
          </Tooltip>
          <Tooltip content="90th percentile vs 50th percentile (median) Maximum Favorable Excursion across closed trades.">
            <div className="cursor-help min-w-0">
              <span className="block font-sans text-[10px] sm:text-[10.5px] text-dim font-medium truncate">P90 / P50</span>
              <span className="block text-xs sm:text-sm font-bold text-text truncate">
                {Number(metrics.p90Mfe || 0).toFixed(1)}R / {Number(metrics.medianMfe || 0).toFixed(1)}R
              </span>
            </div>
          </Tooltip>
          <Tooltip content="Percentage of total positive MFE contributed by trades reaching 3R or higher.">
            <div className="cursor-help min-w-0">
              <span className="block font-sans text-[10px] sm:text-[10.5px] text-dim font-medium truncate">≥3R Share</span>
              <span className={cn('block text-xs sm:text-sm font-bold truncate', Number(metrics.outlierSharePct) >= 45 ? 'text-green' : 'text-accent')}>
                {Number(metrics.outlierSharePct || 0).toFixed(0)}%
              </span>
            </div>
          </Tooltip>
        </div>

        <div className="md:col-span-7 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 md:pl-3 md:border-l md:border-border/40 min-w-0">
          <div className="min-w-0 flex-1">
            <span className="block text-[10.5px] text-dim font-medium">Optional draft config suggestion</span>
            <span className="block text-xs font-mono tabular-nums text-text font-semibold break-words sm:truncate" title={verdict.patchSummary}>
              {verdict.patchSummary}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleApply}
              data-testid="apply-multi-r-verdict-btn"
              className={cn(
                'w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer',
                applied
                  ? 'bg-green text-white'
                  : 'bg-accent text-white hover:bg-accent/90'
              )}
            >
              {applied ? <Check size={14} /> : <ProfileIcon size={14} />}
              {applied ? 'Added to Draft' : 'Apply to Draft'}
            </button>
          </div>
        </div>
      </div>

      {/* Footer note & quick Guide Book tutorial / download links */}
      <div className="mt-3 pt-2.5 border-t border-border/35 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-[11px] text-dim min-w-0">
        <span className="min-w-0 break-words">Opt-in only — apply if it matches this strategy&apos;s goal; never auto-saved to live sessions.</span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0">
          {typeof onOpenGuide === 'function' && (
            <button
              type="button"
              onClick={() => onOpenGuide('multi-r')}
              className="inline-flex items-center gap-1 text-accent hover:underline font-medium whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
            >
              <BookOpen size={12} />
              Multi-R Tutorial
            </button>
          )}
          <a
            href="/momentum-trading-guide-book.html"
            download="Momentum-Trading-Guide-Book.html"
            data-testid="review-guide-download-link"
            className="inline-flex items-center gap-1 text-dim hover:text-text hover:underline font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
          >
            <Download size={12} />
            Download Guide Book
          </a>
        </div>
      </div>
    </section>
  );
});
