import React, { useEffect, useMemo, useState } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Clock,
  ChevronDown,
  ArrowRight,
  History,
  PauseCircle,
  LineChart,
  SlidersHorizontal,
} from 'lucide-react';
import { cn } from './ui/primitives';
import { MotionSegmentedPill } from './ui/SmoothMotion';
import { fmtUSD, pnlClass } from '../lib/theme';
import { formatRiskPct } from '../utils/strategyPromotion';
import { CONFIG_CATEGORY_META } from '../utils/configDiff';
import {
  buildPromotionTimelineModel,
  formatDurationDays,
  formatTradesPerDay,
} from '../utils/promotionTimeline';

const PAGE_STEP = 12;

const formatSignedUSD = (val) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return n > 0 ? `+${fmtUSD(n)}` : fmtUSD(n);
};

const formatPF = (val) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  if (n >= 99) return '∞';
  return n.toFixed(2);
};

const formatSignedDelta = (val, suffix = '', digits = 1) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n) < 0.05) return `0${suffix}`;
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}${suffix}`;
};

export const PromotionTimelinePanel = ({
  events = [],
  trades = [],
  sessions = [],
  mode = 'paper',
  loading = false,
  compact = false,
  onSwitchToReview = null,
  selectedEventId = null,
  onSelectEvent = null,
  onJumpToChart = null,
}) => {
  const [actionFilter, setActionFilter] = useState('all'); // 'all' | 'promote' | 'demote' | 'config_change'
  const [strategyFilter, setStrategyFilter] = useState('all');
  const [expandedId, setExpandedId] = useState(selectedEventId || null);
  const [hoveredSegId, setHoveredSegId] = useState(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);

  const normalizedMode = String(mode || 'paper').toLowerCase();

  // Compute unified evolution model in a single memoized pass (zero work on unrelated ticker/WS renders)
  const model = useMemo(
    () =>
      buildPromotionTimelineModel({
        events,
        trades,
        sessions,
        mode: normalizedMode,
        actionFilter,
        strategyFilter,
      }),
    [events, trades, sessions, normalizedMode, actionFilter, strategyFilter]
  );

  // Reset invalid filters cleanly when switching modes
  useEffect(() => {
    if (
      strategyFilter !== 'all' &&
      !model.strategyOptions.some((opt) => opt.key === strategyFilter)
    ) {
      setStrategyFilter('all');
    }
  }, [strategyFilter, model.strategyOptions]);

  useEffect(() => {
    setVisibleCount(PAGE_STEP);
  }, [normalizedMode, actionFilter, strategyFilter]);

  // Sync external selection from Overall PnL Chart markers into expanded timeline row
  useEffect(() => {
    if (!selectedEventId) return;
    setExpandedId(selectedEventId);
    const idx = model.events.findIndex((e) => e.id === selectedEventId);
    if (idx === -1 && (actionFilter !== 'all' || strategyFilter !== 'all')) {
      setActionFilter('all');
      setStrategyFilter('all');
    } else if (idx >= visibleCount) {
      setVisibleCount(idx + PAGE_STEP);
    }
  }, [selectedEventId, model.events, actionFilter, strategyFilter, visibleCount]);

  const handleToggleEvent = (eventId) => {
    setExpandedId((prev) => {
      const next = prev === eventId ? null : eventId;
      if (typeof onSelectEvent === 'function') {
        onSelectEvent(next);
      }
      return next;
    });
  };

  const { summary, activeStrategyTimeline } = model;
  const visibleEvents = useMemo(
    () => model.events.slice(0, visibleCount),
    [model.events, visibleCount]
  );
  const remainingCount = Math.max(0, model.events.length - visibleEvents.length);

  // Focused segment for the pre-reserved inspection line below the dwell bar (zero CLS)
  const inspectedSegment = useMemo(() => {
    if (!activeStrategyTimeline?.segments?.length) return null;
    if (hoveredSegId) {
      return activeStrategyTimeline.segments.find((s) => s.id === hoveredSegId) || null;
    }
    if (expandedId) {
      return activeStrategyTimeline.segments.find((s) => s.eventId === expandedId) || null;
    }
    return activeStrategyTimeline.segments[activeStrategyTimeline.segments.length - 1] || null;
  }, [activeStrategyTimeline, hoveredSegId, expandedId]);

  // Loading Skeleton (geometry-matched, zero CLS)
  if (loading && model.allEventsCount === 0) {
    return (
      <div
        data-testid="promotion-timeline-loading"
        className="flex flex-col gap-2.5 animate-pulse"
        aria-busy="true"
        aria-label="Loading strategy evolution timeline"
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-[52px] rounded-xl border border-border/35 bg-surface/40"
            />
          ))}
        </div>
        <div className="h-[68px] rounded-xl border border-border/35 bg-surface/35" />
        <div className="h-[68px] rounded-xl border border-border/35 bg-surface/35" />
      </div>
    );
  }

  // Empty State (clear explanation + direct action)
  if (model.allEventsCount === 0) {
    return (
      <div
        data-testid="promotion-timeline-empty"
        className="rounded-xl border border-border/45 bg-surface/35 px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <History size={16} className="text-dim shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-text">
              No promotions, demotions, or config changes recorded yet
            </div>
            <p className="text-[11px] text-dim mt-0.5 leading-relaxed">
              Every 2× promotion, 0.5× demotion, and strategy parameter update logs its timestamp, exact diff, dwell duration, and before/after performance automatically.
            </p>
          </div>
        </div>
        {typeof onSwitchToReview === 'function' && (
          <button
            type="button"
            onClick={onSwitchToReview}
            className="min-h-[34px] px-3 rounded-lg text-xs font-semibold border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            Open 7D Review
          </button>
        )}
      </div>
    );
  }

  const filterEmptyLabel =
    actionFilter === 'promote'
      ? 'promotions'
      : actionFilter === 'demote'
        ? 'demotions'
        : actionFilter === 'config_change'
          ? 'config edits'
          : 'events';

  return (
    <div
      data-testid="promotion-timeline-panel"
      className="flex flex-col gap-2.5 min-w-0"
    >
      {/* 1. Single-Elevation 4-Metric Summary Strip (clean 2x2 on mobile, 4x1 on desktop) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border/35 rounded-xl border border-border/45 overflow-hidden">
        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Strategy Changes</span>
          <div className="flex items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums flex-wrap">
            <span className="text-sm font-bold text-text">{summary.totalChanges}</span>
            <span className="text-[11px] text-green font-semibold">{summary.promotionsCount}↑</span>
            <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
            <span className="text-[11px] text-amber font-semibold">{summary.demotionsCount}↓</span>
            {summary.configChangesCount > 0 && (
              <>
                <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
                <span className="text-[11px] text-accent font-semibold">{summary.configChangesCount} cfg</span>
              </>
            )}
          </div>
        </div>

        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Current Epoch</span>
          <div className="flex items-baseline gap-1.5 font-mono tabular-nums min-w-0">
            <span className="text-sm font-bold text-text whitespace-nowrap">
              {summary.activeTierDurationLabel || '—'}
            </span>
            {summary.lastChangeAgeLabel && (
              <span className="text-[10.5px] text-dim truncate">
                {summary.activeTierStrategy}
              </span>
            )}
          </div>
        </div>

        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Avg Cadence · Max</span>
          <div className="flex items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums flex-wrap min-w-0">
            <span className="text-sm font-bold text-text whitespace-nowrap">
              {summary.avgCadenceLabel || 'First step'}
            </span>
            {summary.longestTierLabel && (
              <>
                <span aria-hidden="true" className="text-dim/40 text-[10px]">·</span>
                <span className="text-[10.5px] text-dim whitespace-nowrap">
                  max {summary.longestTierLabel}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="bg-surface/90 px-3 py-2.5 sm:py-2 min-w-0 flex flex-col justify-between gap-0.5">
          <span className="text-[10.5px] sm:text-[10px] font-medium text-dim truncate">Post-Change Realized</span>
          <div className="flex items-baseline gap-x-1.5 gap-y-0.5 font-mono tabular-nums flex-wrap min-w-0">
            <span
              className={cn(
                'text-sm font-bold whitespace-nowrap',
                summary.totalPostChangeTrades > 0 ? pnlClass(summary.totalPostChangePnl) : 'text-dim'
              )}
            >
              {summary.totalPostChangeTrades > 0
                ? formatSignedUSD(summary.totalPostChangePnl)
                : 'No trades yet'}
            </span>
            {summary.totalPostChangeTrades > 0 && (
              <span className="text-[10.5px] text-dim whitespace-nowrap">
                {summary.postChangeWinRate !== null ? `${summary.postChangeWinRate.toFixed(0)}%` : '—'} · {summary.totalPostChangeTrades}t
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Proportional Stage Dwell-Time Bar (Pure CSS/Flex, Interactive, Zero Chart Bundle) */}
      {activeStrategyTimeline && activeStrategyTimeline.segments.length > 0 && (
        <div
          data-testid="promotion-dwell-bar"
          className="rounded-xl border border-border/45 bg-surface/35 px-3 py-2.5 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock size={12} className="text-dim shrink-0" />
              <span className="font-semibold text-text truncate">
                {activeStrategyTimeline.strategyLabel}
              </span>
              <span aria-hidden="true" className="text-dim/40">·</span>
              <span className="font-mono tabular-nums text-dim whitespace-nowrap">
                Now {activeStrategyTimeline.currentRiskLabel}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono tabular-nums text-[10.5px] text-dim whitespace-nowrap">
              <span>{activeStrategyTimeline.startParts.shortDateLabel}</span>
              <span aria-hidden="true" className="opacity-45">→</span>
              <span>Now</span>
              <span aria-hidden="true" className="opacity-45">·</span>
              <span className="text-text font-semibold">
                {activeStrategyTimeline.totalSpanLabel} span
              </span>
            </div>
          </div>

          {/* Horizontal proportional segments */}
          <div
            role="list"
            aria-label={`Strategy evolution dwell timeline for ${activeStrategyTimeline.strategyLabel}`}
            className="flex items-stretch gap-1 h-9 sm:h-7 w-full rounded-lg overflow-hidden bg-background/60 p-0.5 border border-border/35"
          >
            {activeStrategyTimeline.segments.map((seg) => {
              const isSelected = Boolean(seg.eventId && seg.eventId === expandedId);
              const isHovered = seg.id === hoveredSegId;
              const flexGrow = Math.max(seg.sharePct, 6);
              const colorCls =
                seg.kind === 'promote'
                  ? 'bg-green/20 hover:bg-green/30 text-green border-green/35'
                  : seg.kind === 'demote'
                    ? 'bg-amber/20 hover:bg-amber/30 text-amber border-amber/35'
                    : seg.kind === 'config_change'
                      ? 'bg-accent/20 hover:bg-accent/30 text-accent border-accent/40'
                      : 'bg-surface/80 hover:bg-surface text-dim border-border/45';

              return (
                <button
                  key={seg.id}
                  type="button"
                  role="listitem"
                  style={{ flexGrow, flexBasis: 0 }}
                  onMouseEnter={() => setHoveredSegId(seg.id)}
                  onMouseLeave={() => setHoveredSegId(null)}
                  onFocus={() => setHoveredSegId(seg.id)}
                  onBlur={() => setHoveredSegId(null)}
                  onClick={() => {
                    if (seg.eventId) {
                      handleToggleEvent(seg.eventId);
                    }
                  }}
                  title={`${seg.label} (${seg.diffSummary || seg.riskLabel}) · ${seg.durationLabel}`}
                  className={cn(
                    'min-w-[24px] sm:min-w-[20px] rounded-md border px-1.5 flex items-center justify-center gap-1 text-[10px] font-mono tabular-nums font-semibold transition-colors overflow-hidden cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    colorCls,
                    (isSelected || isHovered) && 'ring-1 ring-inset ring-white/30'
                  )}
                >
                  <span className="truncate">{seg.riskLabel}</span>
                  {seg.sharePct >= 18 && (
                    <span className="opacity-75 hidden sm:inline shrink-0">
                      {seg.durationLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Pre-reserved inspection readout (clean 2-line orientation on mobile, single line on sm+) */}
          <div className="min-h-[20px] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 text-[11px] font-mono tabular-nums text-dim">
            {inspectedSegment ? (
              <>
                <div className="flex items-center gap-x-1.5 gap-y-0.5 min-w-0 flex-wrap">
                  <span
                    className={cn(
                      'font-sans font-semibold',
                      inspectedSegment.kind === 'promote'
                        ? 'text-green'
                        : inspectedSegment.kind === 'demote'
                          ? 'text-amber'
                          : inspectedSegment.kind === 'config_change'
                            ? 'text-accent'
                            : 'text-text'
                    )}
                  >
                    {inspectedSegment.label}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span className="text-text font-semibold break-words sm:truncate sm:max-w-[240px]">
                    {inspectedSegment.diffSummary || inspectedSegment.riskLabel}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span>
                    {inspectedSegment.isCurrent ? 'Active' : 'Held'} {inspectedSegment.durationLabel}
                    {inspectedSegment.durationMs >= 86400000
                      ? ` (${formatDurationDays(inspectedSegment.durationMs)})`
                      : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span>{inspectedSegment.tradesCount}t</span>
                  {Number.isFinite(inspectedSegment.tradesPerDay) && (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span>{formatTradesPerDay(inspectedSegment.tradesPerDay)}</span>
                    </>
                  )}
                  {inspectedSegment.tradesCount > 0 && (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <span className={cn('font-semibold', pnlClass(inspectedSegment.netPnl))}>
                        {formatSignedUSD(inspectedSegment.netPnl)}
                      </span>
                    </>
                  )}
                </div>
              </>
            ) : (
              <span>Tap or hover a segment to inspect epoch duration and outcome</span>
            )}
          </div>
        </div>
      )}

      {/* 3. Filter Controls Row (clean 2x2 grid + full-width select on mobile, single row on sm+) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div
          className="grid grid-cols-2 sm:flex sm:items-center gap-1.5 sm:gap-1 w-full sm:w-auto"
          role="group"
          aria-label="Filter timeline by change type"
        >
          {[
            { id: 'all', label: `All (${summary.totalChanges})` },
            { id: 'promote', label: `Promoted (${summary.promotionsCount})` },
            { id: 'demote', label: `Demoted (${summary.demotionsCount})` },
            { id: 'config_change', label: `Config (${summary.configChangesCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`timeline-filter-${tab.id}`}
              onClick={() => setActionFilter(tab.id)}
              aria-pressed={actionFilter === tab.id}
              className={cn(
                'relative overflow-hidden min-h-[38px] sm:min-h-[26px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                actionFilter === tab.id
                  ? 'border-accent/40 text-accent'
                  : 'bg-background/50 border-border/50 text-dim hover:text-text'
              )}
            >
              {actionFilter === tab.id && (
                <MotionSegmentedPill
                  layoutId="promotion-timeline-action-filter"
                  className="rounded-lg bg-accent/15 z-0"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          ))}
        </div>

        {model.strategyOptions.length > 1 && (
          <select
            aria-label="Filter timeline by strategy"
            value={strategyFilter}
            onChange={(e) => setStrategyFilter(e.target.value)}
            className="min-h-[40px] sm:min-h-[26px] w-full sm:w-auto sm:max-w-[220px] px-2.5 sm:px-2 rounded-lg text-xs sm:text-[11px] font-medium bg-background/60 border border-border/55 text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
          >
            <option value="all">All Strategies ({model.strategyOptions.length})</option>
            {model.strategyOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label} ({opt.count})
              </option>
            ))}
          </select>
        )}
      </div>

      {/* 4. Chronological Timeline Rail */}
      {visibleEvents.length === 0 ? (
        <div className="rounded-xl border border-border/40 bg-surface/30 px-3 py-4 text-center text-xs text-dim">
          No {filterEmptyLabel} match this filter.
        </div>
      ) : (
        <ol
          data-testid="promotion-timeline-list"
          className="flex flex-col rounded-xl border border-border/45 bg-surface/35 divide-y divide-border/30 overflow-hidden"
        >
          {visibleEvents.map((ev, idx) => {
            const isDemote = ev.action === 'demote';
            const isConfig = ev.action === 'config_change';
            const isOpen = expandedId === ev.id;
            const isLast = idx === visibleEvents.length - 1;
            const m = ev.metrics || {};
            const post = ev.postOutcome;
            const prior = ev.priorOutcome;
            const deltas = ev.deltas || {};
            const wrDeltaStr = formatSignedDelta(deltas.winRateDelta, '%', 0);
            const rateDir = deltas.tradeRateDirection;
            const rateToneCls =
              rateDir === 'increased'
                ? 'text-cyan-300'
                : rateDir === 'reduced'
                  ? 'text-amber'
                  : 'text-dim';

            return (
              <li key={ev.id} className="min-w-0">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  data-testid={`promotion-timeline-row-${idx}`}
                  onClick={() => handleToggleEvent(ev.id)}
                  className={cn(
                    'w-full text-left px-3 py-3 sm:py-2.5 flex items-start gap-2.5 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:outline-none',
                    isOpen ? 'bg-background/45' : 'hover:bg-background/30',
                    selectedEventId === ev.id && 'ring-1 ring-inset ring-accent/35'
                  )}
                >
                  {/* Vertical hairline rail + circular node */}
                  <div className="flex flex-col items-center shrink-0 pt-0.5 self-stretch">
                    <span
                      className={cn(
                        'w-5 h-5 rounded-full border flex items-center justify-center shrink-0',
                        isConfig
                          ? 'border-accent/45 bg-accent/15 text-accent'
                          : isDemote
                            ? 'border-amber/40 bg-amber/12 text-amber'
                            : 'border-green/40 bg-green/12 text-green'
                      )}
                    >
                      {isConfig ? (
                        <SlidersHorizontal size={10} />
                      ) : isDemote ? (
                        <TrendingDown size={11} />
                      ) : (
                        <TrendingUp size={11} />
                      )}
                    </span>
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className="w-px flex-1 min-h-[14px] bg-border/45 mt-1"
                      />
                    )}
                  </div>

                  {/* Row content (clean mobile vertical hierarchy, compact desktop rows) */}
                  <div className="min-w-0 flex-1 flex flex-col gap-1.5 sm:gap-1">
                    {/* Line 1: Strategy Name + Timestamp & Disclosure */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center sm:flex-wrap gap-x-1.5 gap-y-0.5 text-xs">
                        <span className="font-bold text-text leading-snug break-words sm:truncate sm:max-w-[240px]">
                          {ev.strategyLabel}
                        </span>
                        <span aria-hidden="true" className="text-dim/40 hidden sm:inline">·</span>
                        {isConfig ? (
                          <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap min-w-0">
                            <span className="font-semibold text-accent whitespace-nowrap">
                              Config Edit{ev.editCount > 1 ? ` (${ev.editCount} edits)` : ''}
                            </span>
                            {ev.categories.length > 0 && (
                              <>
                                <span aria-hidden="true" className="text-dim/40">·</span>
                                <span className="text-[11px] text-dim whitespace-nowrap">
                                  {ev.categories
                                    .map((c) => CONFIG_CATEGORY_META[c]?.shortLabel || c)
                                    .join(' · ')}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-dim/40 hidden sm:inline">·</span>
                            <span className="font-mono tabular-nums text-[11px] text-text/90 break-words sm:truncate sm:max-w-[360px]">
                              {ev.diffSummary || ev.note}
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap min-w-0">
                            <span
                              className={cn(
                                'font-semibold whitespace-nowrap',
                                isDemote ? 'text-amber' : 'text-green'
                              )}
                            >
                              {isDemote ? 'Demoted 0.5×' : 'Promoted 2×'}
                            </span>
                            <span aria-hidden="true" className="text-dim/40">·</span>
                            <span className="font-mono tabular-nums text-[11px] inline-flex items-center gap-1 flex-wrap">
                              <span className="text-dim">{formatRiskPct(ev.prevRiskPerTrade)}</span>
                              <ArrowRight size={10} className={isDemote ? 'text-amber' : 'text-accent'} />
                              <span className={cn('font-semibold', isDemote ? 'text-amber' : 'text-accent')}>
                                {formatRiskPct(ev.nextRiskPerTrade)}
                              </span>
                              <span className="text-dim/75">
                                ({formatRiskPct(ev.prevMaxTotalRisk)}→{formatRiskPct(ev.nextMaxTotalRisk)} cap)
                              </span>
                            </span>
                            {ev.pausedStrategy && (
                              <>
                                <span aria-hidden="true" className="text-dim/40">·</span>
                                <span className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-amber whitespace-nowrap">
                                  <PauseCircle size={11} />
                                  Paused
                                </span>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10.5px] sm:text-[11px] text-dim pt-0.5 sm:pt-0">
                        <span className="text-text/90 whitespace-nowrap">
                          {ev.timestampParts.dateTimeLabel}
                        </span>
                        <span aria-hidden="true" className="opacity-40 hidden sm:inline">·</span>
                        <span className="hidden sm:inline whitespace-nowrap">
                          {ev.timestampParts.relativeLabel}
                        </span>
                        <ChevronDown
                          size={13}
                          className={cn(
                            'transition-transform duration-150 shrink-0',
                            isOpen && 'rotate-180 text-accent'
                          )}
                        />
                      </div>
                    </div>

                    {/* Line 2: Epoch Duration / Prior Context + Post-Change Outcome & Trade Rate Delta */}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-dim">
                      <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap">
                        <span className={cn('font-semibold', ev.isCurrentTier ? 'text-text' : 'text-dim')}>
                          {ev.isCurrentTier ? `Active ${ev.tierDurationLabel}` : `Held ${ev.tierDurationLabel}`}
                        </span>
                        {ev.prevTierDurationLabel && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span>after {ev.prevTierDurationLabel}</span>
                          </>
                        )}
                        {!isConfig && m.netPnl !== null && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span className="text-dim/80">{ev.windowDays}D:</span>
                            <span className={cn('font-semibold', pnlClass(m.netPnl))}>
                              {formatSignedUSD(m.netPnl)}
                            </span>
                            {m.winRate !== null && <span>{m.winRate.toFixed(0)}% WR</span>}
                            {m.profitFactor !== null && !compact && (
                              <span className="hidden sm:inline">{formatPF(m.profitFactor)} PF</span>
                            )}
                            {m.tradesCount !== null && <span>{m.tradesCount}t</span>}
                          </>
                        )}
                        {isConfig && prior && prior.tradesCount > 0 && (
                          <>
                            <span aria-hidden="true" className="opacity-40">·</span>
                            <span className="text-dim/80">Prior:</span>
                            <span className={cn('font-semibold', pnlClass(prior.netPnl))}>
                              {formatSignedUSD(prior.netPnl)}
                            </span>
                            {prior.winRate !== null && <span>{prior.winRate.toFixed(0)}%</span>}
                            <span>({prior.tradesCount}t)</span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap sm:shrink-0">
                        {post.tradesCount > 0 ? (
                          <>
                            <span className="text-dim/80">Since:</span>
                            <span className={cn('font-semibold', pnlClass(post.netPnl))}>
                              {formatSignedUSD(post.netPnl)}
                            </span>
                            {post.winRate !== null && <span>{post.winRate.toFixed(0)}%</span>}
                            {wrDeltaStr && (
                              <span
                                className={cn(
                                  'font-semibold',
                                  deltas.winRateDelta > 0
                                    ? 'text-green'
                                    : deltas.winRateDelta < 0
                                      ? 'text-red'
                                      : 'text-dim'
                                )}
                              >
                                ({wrDeltaStr} WR)
                              </span>
                            )}
                            <span>{post.tradesCount}t</span>
                            {post.tradesPerDay !== null && (
                              <>
                                <span aria-hidden="true" className="opacity-40">·</span>
                                <span className="text-text/90">{formatTradesPerDay(post.tradesPerDay)}</span>
                                {deltas.tradeRateShortLabel && (
                                  <span
                                    data-testid={`timeline-row-rate-delta-${idx}`}
                                    className={cn('font-semibold', rateToneCls)}
                                  >
                                    ({deltas.tradeRateShortLabel} rate)
                                  </span>
                                )}
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <span className="text-dim/70">
                              {ev.isCurrentTier ? 'Awaiting post-change trades' : '0 trades in epoch'}
                            </span>
                            {post.tradesPerDay === 0 && deltas.tradeRateShortLabel && (
                              <>
                                <span aria-hidden="true" className="opacity-40">·</span>
                                <span
                                  data-testid={`timeline-row-rate-delta-${idx}`}
                                  className={cn('font-semibold', rateToneCls)}
                                >
                                  0/d ({deltas.tradeRateShortLabel} rate)
                                </span>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </button>

                {/* Lazy-Mounted Detailed Breakdown (full-width on mobile, indented under rail on sm+) */}
                {isOpen && (
                  <div
                    data-testid={`promotion-timeline-detail-${idx}`}
                    className="px-3 sm:pl-10 pb-3.5 pt-3 bg-background/40 border-t border-border/30 grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-3 text-[11px]"
                  >
                    {/* Left Column: Config Diff Table (for config_change) OR Decision Snapshot (for promote/demote) */}
                    {isConfig ? (
                      <div className="flex flex-col gap-1.5 min-w-0">
                        <div className="text-[10.5px] sm:text-[10px] font-semibold tracking-wide text-dim">
                          Parameter Changes · {ev.changes.length} field{ev.changes.length === 1 ? '' : 's'} · Step #{ev.stepIndex}/{ev.totalStrategySteps}
                        </div>
                        {ev.changes.length > 0 ? (
                          <div className="rounded-lg border border-border/35 bg-surface/40 divide-y divide-border/25 overflow-hidden">
                            {ev.changes.map((c) => (
                              <div
                                key={c.field}
                                className="px-2.5 py-2 sm:py-1.5 flex flex-col xs:flex-row xs:items-center justify-between gap-1 xs:gap-2 text-[11px]"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-medium text-text truncate">{c.label}</span>
                                  <span aria-hidden="true" className="text-dim/35">·</span>
                                  <span className="text-[10px] text-dim shrink-0">
                                    {CONFIG_CATEGORY_META[c.category]?.shortLabel || c.category}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 font-mono tabular-nums shrink-0 flex-wrap">
                                  <span className="text-dim break-all xs:max-w-[90px] xs:truncate">{c.before}</span>
                                  <ArrowRight size={10} className="text-accent shrink-0" />
                                  <span className="text-text font-semibold break-all xs:max-w-[110px] xs:truncate">{c.after}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-dim">{ev.note || 'Strategy parameters updated'}</div>
                        )}
                        {(ev.appliedTargets.length > 0 || ev.editCount > 1) && (
                          <div className="text-[10.5px] text-dim pt-1 flex items-center gap-1.5 flex-wrap">
                            {ev.appliedTargets.length > 0 && (
                              <span>Scope: {ev.appliedTargets.join(', ')}</span>
                            )}
                            {ev.appliedTargets.length > 0 && ev.editCount > 1 && (
                              <span aria-hidden="true" className="opacity-40">·</span>
                            )}
                            {ev.editCount > 1 && (
                              <span>Coalesced from {ev.editCount} saves within 10m</span>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5 min-w-0">
                        <div className="text-[10.5px] sm:text-[10px] font-semibold tracking-wide text-dim">
                          Decision Snapshot · {ev.windowDays}D Window · Step #{ev.stepIndex}/{ev.totalStrategySteps}
                        </div>
                        <dl className="grid grid-cols-1 xs:grid-cols-2 gap-x-3 gap-y-1.5 sm:gap-y-1 font-mono tabular-nums">
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Net P&amp;L</dt>
                            <dd className={cn('font-semibold', m.netPnl !== null ? pnlClass(m.netPnl) : 'text-dim')}>
                              {m.netPnl !== null ? formatSignedUSD(m.netPnl) : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Win Rate</dt>
                            <dd className="text-text font-semibold">
                              {m.winRate !== null
                                ? `${m.winRate.toFixed(1)}%${m.wins !== null && m.losses !== null ? ` (${m.wins}W/${m.losses}L)` : ''}`
                                : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Profit Factor</dt>
                            <dd className="text-text font-semibold">{formatPF(m.profitFactor)}</dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Avg R</dt>
                            <dd className="text-text font-semibold">
                              {m.avgR !== null ? `${m.avgR >= 0 ? '+' : ''}${m.avgR.toFixed(2)}R` : '—'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Scale vs Init</dt>
                            <dd className="text-text font-semibold">{ev.cumulativeScale}×</dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="font-sans text-dim">Slots</dt>
                            <dd className="text-text font-semibold">
                              {ev.prevConcurrentSlots !== null && ev.nextConcurrentSlots !== null
                                ? `${ev.prevConcurrentSlots} → ${ev.nextConcurrentSlots}`
                                : '—'}
                            </dd>
                          </div>
                        </dl>
                        {(ev.appliedTargets.length > 0 || ev.note) && (
                          <div className="text-[10.5px] text-dim pt-1 border-t border-border/25 flex items-center gap-1.5 flex-wrap">
                            {ev.appliedTargets.length > 0 && (
                              <span>Applied: {ev.appliedTargets.join(', ')}</span>
                            )}
                            {ev.appliedTargets.length > 0 && ev.note && (
                              <span aria-hidden="true" className="opacity-40">·</span>
                            )}
                            {ev.note && <span>{ev.note}</span>}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Right Column: Exact Epoch Span + Before vs. After Performance & Trade Rate Comparison */}
                    <div className="flex flex-col gap-2 sm:gap-1.5 min-w-0 pt-3 border-t border-border/30 sm:pt-0 sm:border-t-0 sm:border-l sm:border-border/30 sm:pl-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-[10.5px] sm:text-[10px] font-semibold tracking-wide text-dim">
                          Before vs. After Performance
                        </div>
                        {typeof onJumpToChart === 'function' && (
                          <button
                            type="button"
                            data-testid={`promotion-jump-to-chart-${idx}`}
                            onClick={() => onJumpToChart(ev.id)}
                            className="min-h-[32px] sm:min-h-[24px] px-2.5 sm:px-2 py-0.5 rounded-md border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 text-[10.5px] sm:text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                          >
                            <LineChart size={11} />
                            <span>On PnL Chart</span>
                          </button>
                        )}
                      </div>
                      <dl className="grid grid-cols-1 xs:grid-cols-2 gap-x-3 gap-y-1.5 sm:gap-y-1 font-mono tabular-nums">
                        <div className="xs:col-span-2 flex flex-col xs:flex-row xs:justify-between gap-0.5 xs:gap-2">
                          <dt className="font-sans text-dim">Epoch Span</dt>
                          <dd className="text-text font-semibold xs:text-right">
                            {ev.timestampParts.fullDateTimeLabel} → {ev.isCurrentTier ? 'Present' : ev.tierEndParts?.fullDateTimeLabel}
                          </dd>
                        </div>
                        <div
                          data-testid={`promotion-trade-rate-${idx}`}
                          className="xs:col-span-2 flex flex-col xs:flex-row xs:justify-between gap-0.5 xs:gap-2 pt-1 pb-1 border-y border-border/25"
                        >
                          <dt className="font-sans text-dim">Trade Rate</dt>
                          <dd className="text-text font-semibold xs:text-right flex items-center xs:justify-end gap-1.5 flex-wrap">
                            <span>
                              {post.tradesPerDay !== null ? formatTradesPerDay(post.tradesPerDay) : '—'}
                              {prior && prior.tradesPerDay !== null && (
                                <span className="text-dim font-normal"> vs {formatTradesPerDay(prior.tradesPerDay)} prior</span>
                              )}
                            </span>
                            {deltas.tradeRateLabel && (
                              <span className={cn('font-semibold', rateToneCls)}>
                                · {rateDir === 'increased' ? '↑ ' : rateDir === 'reduced' ? '↓ ' : '≈ '}
                                {deltas.tradeRateLabel}
                              </span>
                            )}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Epoch Length</dt>
                          <dd className="text-text font-semibold">
                            {ev.tierDurationLabel} ({ev.tierDays.toFixed(1)}d)
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Prior Length</dt>
                          <dd className="text-text font-semibold">
                            {ev.prevTierDurationLabel || 'Initial'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Realized P&amp;L</dt>
                          <dd className={cn('font-semibold', post.tradesCount > 0 ? pnlClass(post.netPnl) : 'text-dim')}>
                            {post.tradesCount > 0 ? formatSignedUSD(post.netPnl) : '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">P&amp;L / Day</dt>
                          <dd className={cn('font-semibold', post.pnlPerDay !== null ? pnlClass(post.pnlPerDay) : 'text-dim')}>
                            {post.pnlPerDay !== null ? `${formatSignedUSD(post.pnlPerDay)}/d` : '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">Win Rate</dt>
                          <dd className="text-text font-semibold">
                            {post.tradesCount > 0 ? `${post.winRate.toFixed(0)}%` : '—'}
                            {prior && prior.tradesCount > 0 && prior.winRate !== null && (
                              <span className="text-dim font-normal"> vs {prior.winRate.toFixed(0)}%</span>
                            )}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-sans text-dim">PF · Avg R</dt>
                          <dd className="text-text font-semibold">
                            {post.tradesCount > 0
                              ? `${formatPF(post.profitFactor)} · ${post.avgR !== null ? `${post.avgR >= 0 ? '+' : ''}${post.avgR.toFixed(2)}R` : '—'}`
                              : '—'}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {/* Progressive Pagination */}
      {remainingCount > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount((prev) => prev + PAGE_STEP)}
          className="min-h-[34px] w-full rounded-xl border border-border/50 bg-background/45 hover:bg-background/70 text-xs font-semibold text-dim hover:text-text transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
        >
          Show {Math.min(PAGE_STEP, remainingCount)} more ({remainingCount} remaining)
        </button>
      )}
    </div>
  );
};
