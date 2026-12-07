import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X, SlidersHorizontal, ArrowRight } from 'lucide-react';
import { cn } from './ui/primitives';
import {
  ACTIVITY_RANGE_PRESETS,
  alignComparisonStrategySeries,
  buildStrategyTradeActivitySeries,
  summarizeActivityStrategies,
} from '../utils/tradeActivitySeries';

function fmtSignedUsd(v) {
  const n = Number(v) || 0;
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
}

function fmtCompactUsd(v) {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : n > 0 ? '+' : '';
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function getMarkerColor(marker) {
  if (marker.hasConfigChange || marker.action === 'config_change') return 'var(--color-amber)';
  if (marker.action === 'promote') return 'var(--color-green)';
  return 'var(--color-red)';
}

function getEventBadgeLabel(action) {
  if (action === 'config_change') return 'Config Change';
  if (action === 'promote') return 'Risk Promoted';
  return 'Risk Demoted';
}

const COMPARE_COLOR = '#a855f7';
const WINRATE_COLOR = '#22d3ee';

export const TradeActivityConfigChart = React.memo(function TradeActivityConfigChart({
  trades = [],
  promotionEvents = [],
  strategyLabel = null,
  mode = null,
}) {
  const gradId = `ta-area-${useId().replace(/:/g, '')}`;
  const isScopedSingle = typeof strategyLabel === 'string' && strategyLabel.trim().length > 0;
  const scopedLabel = isScopedSingle ? strategyLabel.trim() : null;

  const [selectedStrategy, setSelectedStrategy] = useState(null);
  const [compareStrategy, setCompareStrategy] = useState('');
  const [viewMode, setViewMode] = useState('period'); // 'period' | 'cumulative'
  const [rangePreset, setRangePreset] = useState('ALL'); // '1W' | '1M' | '3M' | 'ALL'

  // Selectable ON/OFF Overlays (default keeps chart clean & focused: Trades + Config ON, PnL/WR OFF)
  const [showTrades, setShowTrades] = useState(true);
  const [showPnl, setShowPnl] = useState(false);
  const [showWinRate, setShowWinRate] = useState(false);
  const [showConfigMarkers, setShowConfigMarkers] = useState(true);

  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [selectedMarkerId, setSelectedMarkerId] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const chartBoxRef = useRef(null);
  const [chartWidth, setChartWidth] = useState(640);

  // Strategy list (only needed in multi-strategy History mode)
  const strategyList = useMemo(
    () => (isScopedSingle ? [] : summarizeActivityStrategies(trades, promotionEvents, mode)),
    [isScopedSingle, trades, promotionEvents, mode]
  );

  const activeStrategyLabel = useMemo(() => {
    if (isScopedSingle) return scopedLabel;
    if (selectedStrategy && strategyList.some((s) => s.strategyLabel === selectedStrategy)) {
      return selectedStrategy;
    }
    return strategyList[0]?.strategyLabel || null;
  }, [isScopedSingle, scopedLabel, selectedStrategy, strategyList]);

  const effectiveCompareLabel =
    !isScopedSingle &&
    compareStrategy &&
    compareStrategy !== activeStrategyLabel &&
    strategyList.some((s) => s.strategyLabel === compareStrategy)
      ? compareStrategy
      : '';

  const series = useMemo(() => {
    if (!activeStrategyLabel) return null;
    return buildStrategyTradeActivitySeries({
      trades,
      promotionEvents,
      strategyLabel: activeStrategyLabel,
      mode,
      rangePreset,
      granularity: 'auto',
      includeRiskEvents: true,
    });
  }, [trades, promotionEvents, activeStrategyLabel, mode, rangePreset]);

  const comparisonSeries = useMemo(() => {
    if (!effectiveCompareLabel || !series) return null;
    return alignComparisonStrategySeries({
      trades,
      strategyLabel: effectiveCompareLabel,
      primarySeries: series,
    });
  }, [trades, effectiveCompareLabel, series]);

  // Measure plot container width smoothly via RAF-throttled ResizeObserver
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;

    let rafId = null;
    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w >= 180) {
        setChartWidth((prev) => (Math.abs(prev - w) >= 2 ? w : prev));
      }
    };

    measure();
    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    });
    observer.observe(el);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isFullscreen, activeStrategyLabel]);

  // Fullscreen Escape-to-close + body scroll lock
  useEffect(() => {
    if (!isFullscreen) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen]);

  const handleSelectStrategy = useCallback((nextLabel) => {
    setSelectedStrategy(nextLabel);
    setCompareStrategy((prev) => (prev === nextLabel ? '' : prev));
    setHoveredIdx(null);
    setSelectedMarkerId(null);
  }, []);

  const handleRangeChange = useCallback((nextRange) => {
    setRangePreset(nextRange);
    setHoveredIdx(null);
    setSelectedMarkerId(null);
  }, []);

  const handleToggleConfigMarkers = useCallback(() => {
    setShowConfigMarkers((prev) => {
      if (prev) setSelectedMarkerId(null);
      return !prev;
    });
  }, []);

  const hasRightAxis = showPnl || showWinRate;
  const padding = useMemo(
    () => ({
      top: 24,
      right: hasRightAxis ? (chartWidth < 420 ? 38 : 48) : 12,
      bottom: 26,
      left: 34,
    }),
    [hasRightAxis, chartWidth]
  );

  const svgHeight = isFullscreen
    ? Math.max(320, Math.min(540, typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.52) : 420))
    : chartWidth < 460
      ? 195
      : 220;

  const plotW = Math.max(120, chartWidth - padding.left - padding.right);
  const plotH = Math.max(90, svgHeight - padding.top - padding.bottom);

  const geometry = useMemo(() => {
    if (!series || series.buckets.length === 0) return null;
    const { buckets, maxBucketCount, maxCumulative, minCumPnl, maxCumPnl } = series;
    const n = buckets.length;

    const compMaxTrades = comparisonSeries
      ? viewMode === 'cumulative'
        ? comparisonSeries.maxCumulative
        : comparisonSeries.maxBucketCount
      : 0;
    const primaryMaxTrades = viewMode === 'cumulative' ? maxCumulative : maxBucketCount;
    const safeYMax = Math.max(1, primaryMaxTrades, compMaxTrades);

    const slotW = plotW / n;
    const barW = Math.max(2, Math.min(28, slotW * 0.62));

    // Shared PnL domain (includes comparison strategy PnL if both active)
    const pnlMinVal = Math.min(0, minCumPnl, comparisonSeries && showPnl ? comparisonSeries.minCumPnl : 0);
    const pnlMaxVal = Math.max(0, maxCumPnl, comparisonSeries && showPnl ? comparisonSeries.maxCumPnl : 0);
    const pnlSpan = Math.max(1, pnlMaxVal - pnlMinVal);

    const mapPnlY = (val) => padding.top + plotH - ((val - pnlMinVal) / pnlSpan) * plotH;
    const mapWrY = (pct) => padding.top + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

    const points = buckets.map((b, i) => {
      const val = viewMode === 'cumulative' ? b.cumulative : b.count;
      const cx = padding.left + (i + 0.5) * slotW;
      const y = padding.top + plotH - (val / safeYMax) * plotH;
      return {
        ...b,
        val,
        cx,
        y,
        yPnl: mapPnlY(b.cumPnl),
        yWr: mapWrY(b.cumWinRate),
        barX: cx - barW / 2,
        barH: Math.max(val > 0 ? 2 : 0, (val / safeYMax) * plotH),
      };
    });

    const buildLine = (pts, yKey) => {
      if (pts.length === 0) return '';
      if (pts.length === 1) {
        const py = pts[0][yKey];
        return `M ${padding.left} ${py.toFixed(1)} L ${(padding.left + plotW).toFixed(1)} ${py.toFixed(1)}`;
      }
      return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.cx.toFixed(1)} ${p[yKey].toFixed(1)}`).join(' ');
    };

    // Cumulative Trades line + wash
    let linePath = '';
    let areaPath = '';
    if (viewMode === 'cumulative') {
      linePath = buildLine(points, 'y');
      if (points.length === 1) {
        const py = points[0].y;
        areaPath = `M ${padding.left} ${padding.top + plotH} L ${padding.left} ${py} L ${padding.left + plotW} ${py} L ${padding.left + plotW} ${padding.top + plotH} Z`;
      } else {
        const first = points[0];
        const last = points[points.length - 1];
        areaPath = `${linePath} L ${last.cx.toFixed(1)} ${(padding.top + plotH).toFixed(1)} L ${first.cx.toFixed(1)} ${(padding.top + plotH).toFixed(1)} Z`;
      }
    }

    // Optional overlay paths
    const pnlPath = showPnl ? buildLine(points, 'yPnl') : '';
    const wrPath = showWinRate ? buildLine(points, 'yWr') : '';
    const pnlZeroY = showPnl && pnlMinVal < 0 && pnlMaxVal > 0 ? mapPnlY(0) : null;

    // Optional comparison strategy overlay path
    let comparePoints = null;
    let compareTradesPath = '';
    let comparePnlPath = '';
    if (comparisonSeries && comparisonSeries.buckets.length === n) {
      comparePoints = comparisonSeries.buckets.map((cb, i) => {
        const val = viewMode === 'cumulative' ? cb.cumulative : cb.count;
        return {
          ...cb,
          val,
          cx: points[i].cx,
          y: padding.top + plotH - (val / safeYMax) * plotH,
          yPnl: mapPnlY(cb.cumPnl),
        };
      });
      if (showTrades) compareTradesPath = buildLine(comparePoints, 'y');
      if (showPnl) comparePnlPath = buildLine(comparePoints, 'yPnl');
    }

    // Minimal 3 Left Y ticks (Trades)
    const midTickVal = safeYMax >= 2 ? Math.round(safeYMax / 2) : null;
    const yTicks = [
      { val: 0, y: padding.top + plotH },
      ...(midTickVal && midTickVal !== safeYMax
        ? [{ val: midTickVal, y: padding.top + plotH - (midTickVal / safeYMax) * plotH }]
        : []),
      { val: safeYMax, y: padding.top },
    ];

    // Minimal Right Y ticks (PnL $ if PnL ON, else WR% if WR ON)
    const rightYTicks = showPnl
      ? [
          { label: fmtCompactUsd(pnlMinVal), y: padding.top + plotH },
          ...(pnlMinVal < 0 && pnlMaxVal > 0 ? [{ label: '$0', y: mapPnlY(0) }] : []),
          { label: fmtCompactUsd(pnlMaxVal), y: padding.top },
        ]
      : showWinRate
        ? [
            { label: '0%', y: padding.top + plotH },
            { label: '50%', y: padding.top + plotH / 2 },
            { label: '100%', y: padding.top },
          ]
        : [];

    // Minimal 3-5 X ticks depending on width
    const desiredXTicks = chartWidth < 420 ? 3 : chartWidth < 720 ? 4 : 5;
    const xTicks = [];
    if (n === 1) {
      xTicks.push({ label: points[0].label, x: points[0].cx, anchor: 'middle' });
    } else {
      const steps = Math.min(desiredXTicks, n);
      const seen = new Set();
      for (let s = 0; s < steps; s++) {
        const idx = Math.round((s * (n - 1)) / Math.max(1, steps - 1));
        if (seen.has(idx)) continue;
        seen.add(idx);
        xTicks.push({
          label: points[idx].label,
          x: points[idx].cx,
          anchor: s === 0 ? 'start' : s === steps - 1 ? 'end' : 'middle',
        });
      }
    }

    const projectedMarkers = series.markers.map((m) => ({
      ...m,
      x: padding.left + m.ratio * plotW,
    }));

    return {
      points,
      comparePoints,
      barW,
      slotW,
      linePath,
      areaPath,
      pnlPath,
      wrPath,
      pnlZeroY,
      compareTradesPath,
      comparePnlPath,
      yTicks,
      rightYTicks,
      xTicks,
      projectedMarkers,
    };
  }, [series, comparisonSeries, viewMode, showTrades, showPnl, showWinRate, plotW, plotH, padding, chartWidth]);

  const handlePointerScrub = useCallback(
    (clientX, targetEl) => {
      if (!series || series.buckets.length === 0 || !targetEl) return;
      const rect = targetEl.getBoundingClientRect();
      const relX = clientX - rect.left - padding.left;
      if (relX < 0 || relX > plotW) {
        setHoveredIdx(null);
        return;
      }
      const idx = Math.max(
        0,
        Math.min(series.buckets.length - 1, Math.floor((relX / plotW) * series.buckets.length))
      );
      setHoveredIdx(idx);
    },
    [series, padding.left, plotW]
  );

  if (!series || !geometry) return null;

  const activeBucket = hoveredIdx !== null ? geometry.points[hoveredIdx] : null;
  const activeCompareBucket =
    hoveredIdx !== null && geometry.comparePoints ? geometry.comparePoints[hoveredIdx] : null;
  const selectedMarker =
    showConfigMarkers && selectedMarkerId !== null
      ? geometry.projectedMarkers.find((m) => m.id === selectedMarkerId) || null
      : null;

  const pnlLineColor = series.netPnl >= 0 ? 'var(--color-green)' : 'var(--color-red)';
  const hasAnyDataLayer = showTrades || showPnl || showWinRate;
  const compareCandidates = strategyList.filter((st) => st.strategyLabel !== activeStrategyLabel);

  const chartBody = (
    <section
      data-testid="trade-activity-config-chart"
      aria-label={`Trade activity over time and config changes for ${series.strategyLabel}`}
      className={cn(
        'bg-surface border border-border shadow-sm overflow-hidden max-w-full min-w-0 [contain:layout_style]',
        isFullscreen
          ? 'w-full max-w-6xl mx-auto rounded-2xl p-4 sm:p-6 flex flex-col gap-3'
          : 'rounded-2xl p-3.5 sm:p-5 flex flex-col gap-3'
      )}
    >
      {/* Clean Header: Title + Range + Mode + Fullscreen */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <h4 className="text-sm sm:text-base font-bold text-text tracking-tight truncate">
              Trade Activity
            </h4>
            <span className="text-xs text-dim font-medium truncate">
              · {series.strategyLabel}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] font-mono tabular-nums text-dim truncate">
            {series.totalTrades} {series.totalTrades === 1 ? 'trade' : 'trades'} · {series.avgPerDay}/day avg
            {series.configChangeCount > 0
              ? ` · ${series.configChangeCount} config ${series.configChangeCount === 1 ? 'change' : 'changes'}`
              : ' · No config changes in range'}
          </p>
        </div>

        {/* Minimal Time/Scale Controls */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Mode: Per Period vs Cumulative */}
          <div
            className="inline-flex items-center rounded-lg border border-border/70 bg-background/50 p-0.5 text-[11px]"
            role="group"
            aria-label="Chart display mode"
          >
            <button
              type="button"
              onClick={() => setViewMode('period')}
              data-testid="activity-mode-period"
              aria-pressed={viewMode === 'period'}
              className={cn(
                'px-2 py-1 min-h-[28px] rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                viewMode === 'period' ? 'bg-surface text-text shadow-xs' : 'text-dim hover:text-text'
              )}
            >
              Per {series.bucketUnitLabel}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cumulative')}
              data-testid="activity-mode-cumulative"
              aria-pressed={viewMode === 'cumulative'}
              className={cn(
                'px-2 py-1 min-h-[28px] rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                viewMode === 'cumulative' ? 'bg-surface text-text shadow-xs' : 'text-dim hover:text-text'
              )}
            >
              Cumulative
            </button>
          </div>

          {/* Range: 7D / 30D / 90D / All */}
          <div
            className="inline-flex items-center rounded-lg border border-border/70 bg-background/50 p-0.5 text-[11px] font-mono tabular-nums"
            role="group"
            aria-label="Time range"
          >
            {ACTIVITY_RANGE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleRangeChange(p.id)}
                aria-pressed={rangePreset === p.id}
                className={cn(
                  'px-2 py-1 min-h-[28px] rounded-md font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                  rangePreset === p.id ? 'bg-surface text-text shadow-xs' : 'text-dim hover:text-text'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Fullscreen Toggle */}
          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            data-testid="activity-fullscreen-btn"
            aria-label={isFullscreen ? 'Exit fullscreen chart' : 'Expand chart fullscreen'}
            title={isFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg border border-border/70 bg-background/40 hover:bg-white/[0.04] text-dim hover:text-text inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>

      {/* Per-Strategy Switcher (only shown in multi-strategy History mode when 2+ strategies exist) */}
      {!isScopedSingle && strategyList.length > 1 && (
        <div className="min-w-0" data-testid="activity-strategy-switcher">
          {/* Mobile (< 640px): native dropdown */}
          <div className="sm:hidden">
            <label htmlFor="activity-strategy-select" className="sr-only">
              Select strategy
            </label>
            <select
              id="activity-strategy-select"
              data-testid="activity-strategy-mobile-select"
              value={activeStrategyLabel || ''}
              onChange={(e) => handleSelectStrategy(e.target.value)}
              className="w-full min-h-[40px] rounded-xl bg-background border border-border px-3 py-2 text-xs font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {strategyList.map((st) => (
                <option key={st.strategyLabel} value={st.strategyLabel}>
                  {st.strategyLabel} ({st.tradeCount} trades{st.configChangeCount > 0 ? ` · ${st.configChangeCount} cfg` : ''})
                </option>
              ))}
            </select>
          </div>

          {/* Desktop (>= 640px): clean minimal tabs */}
          <div className="hidden sm:flex flex-wrap items-center gap-1.5 min-w-0" role="tablist" aria-label="Strategies">
            {strategyList.map((st) => {
              const isActive = st.strategyLabel === activeStrategyLabel;
              return (
                <button
                  key={st.strategyLabel}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handleSelectStrategy(st.strategyLabel)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition-colors cursor-pointer max-w-full min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    isActive
                      ? 'bg-accent/10 border-accent/50 text-text font-semibold'
                      : 'bg-background/30 border-border/60 text-dim hover:text-text hover:border-border'
                  )}
                >
                  <span className="truncate max-w-[180px]">{st.strategyLabel}</span>
                  <span className="font-mono tabular-nums text-[10.5px] opacity-75 shrink-0">{st.tradeCount}</span>
                  {st.configChangeCount > 0 && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-amber shrink-0"
                      title={`${st.configChangeCount} config changes`}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Selectable ON/OFF Overlay Layer Toggles + Optional Strategy Compare */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/35 min-w-0"
        data-testid="activity-overlay-toggles"
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0" role="group" aria-label="Chart overlays">
          <button
            type="button"
            onClick={() => setShowTrades((prev) => !prev)}
            data-testid="overlay-toggle-trades"
            aria-pressed={showTrades}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[30px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              showTrades
                ? 'bg-background border-accent/50 text-text'
                : 'bg-transparent border-border/50 text-dim/75 hover:text-text'
            )}
          >
            <span className={cn('w-2 h-2 rounded-xs shrink-0', showTrades ? 'bg-accent' : 'bg-dim/35')} aria-hidden="true" />
            Trades
          </button>

          <button
            type="button"
            onClick={() => setShowPnl((prev) => !prev)}
            data-testid="overlay-toggle-pnl"
            aria-pressed={showPnl}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[30px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              showPnl
                ? 'bg-background border-green/50 text-text'
                : 'bg-transparent border-border/50 text-dim/75 hover:text-text'
            )}
          >
            <span
              className={cn('w-2 h-0.5 rounded-full shrink-0', showPnl ? (series.netPnl >= 0 ? 'bg-green' : 'bg-red') : 'bg-dim/35')}
              aria-hidden="true"
            />
            PnL
          </button>

          <button
            type="button"
            onClick={() => setShowWinRate((prev) => !prev)}
            data-testid="overlay-toggle-winrate"
            aria-pressed={showWinRate}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[30px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              showWinRate
                ? 'bg-background border-cyan-400/50 text-text'
                : 'bg-transparent border-border/50 text-dim/75 hover:text-text'
            )}
          >
            <span
              className={cn('w-2 h-0.5 rounded-full shrink-0', showWinRate ? 'bg-cyan-400' : 'bg-dim/35')}
              aria-hidden="true"
            />
            WR%
          </button>

          <button
            type="button"
            onClick={handleToggleConfigMarkers}
            data-testid="overlay-toggle-config"
            aria-pressed={showConfigMarkers}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[30px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              showConfigMarkers
                ? 'bg-background border-amber/50 text-text'
                : 'bg-transparent border-border/50 text-dim/75 hover:text-text'
            )}
          >
            <span
              className={cn('w-2.5 border-t border-dashed shrink-0', showConfigMarkers ? 'border-amber' : 'border-dim/40')}
              aria-hidden="true"
            />
            Config{series.totalMarkerEvents > 0 ? ` (${series.totalMarkerEvents})` : ''}
          </button>
        </div>

        {/* Optional Second-Strategy Compare Selector (only in multi-strategy mode with 2+ strategies) */}
        {!isScopedSingle && compareCandidates.length > 0 && (
          <div className="flex items-center gap-1.5 min-w-0 w-full sm:w-auto">
            <label htmlFor="activity-compare-select" className="text-[11px] text-dim font-medium shrink-0">
              Compare:
            </label>
            <select
              id="activity-compare-select"
              data-testid="overlay-compare-strategy-select"
              value={effectiveCompareLabel}
              onChange={(e) => setCompareStrategy(e.target.value)}
              className={cn(
                'flex-1 sm:flex-initial min-h-[32px] max-w-full sm:max-w-[190px] rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                effectiveCompareLabel
                  ? 'bg-background border-purple/50 text-text'
                  : 'bg-background/40 border-border/60 text-dim'
              )}
            >
              <option value="">Off</option>
              {compareCandidates.map((st) => (
                <option key={st.strategyLabel} value={st.strategyLabel}>
                  {st.strategyLabel} ({st.tradeCount})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Single-Line Inline Scrub Readout (zero floating tooltip clutter) */}
      <div className="flex items-center justify-between gap-2 min-h-[20px] text-[11px] font-mono tabular-nums text-dim min-w-0">
        {activeBucket ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-text min-w-0">
            <span className="font-sans font-semibold">{activeBucket.label}</span>
            {showTrades && (
              <span className="text-accent font-bold">
                {activeBucket.count} {activeBucket.count === 1 ? 'trade' : 'trades'} (Cum {activeBucket.cumulative})
              </span>
            )}
            {showPnl && (
              <span className={activeBucket.cumPnl >= 0 ? 'text-green font-semibold' : 'text-red font-semibold'}>
                PnL {fmtSignedUsd(activeBucket.cumPnl)}
              </span>
            )}
            {showWinRate && (
              <span className="text-cyan-400 font-semibold">
                WR {activeBucket.cumWinRate.toFixed(1)}%
              </span>
            )}
            {activeCompareBucket && comparisonSeries && (
              <span className="text-purple font-semibold">
                vs {comparisonSeries.strategyLabel}:{' '}
                {showTrades ? `${activeCompareBucket.count} tr` : ''}
                {showTrades && showPnl ? ' · ' : ''}
                {showPnl ? fmtSignedUsd(activeCompareBucket.cumPnl) : ''}
              </span>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-sans text-[11px] text-dim min-w-0">
            {showTrades && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-1.5 rounded-xs bg-accent/70 inline-block" aria-hidden="true" />
                {viewMode === 'cumulative' ? 'Cumulative trades' : `Trades / ${series.bucketUnitLabel}`}
              </span>
            )}
            {showPnl && (
              <span className="inline-flex items-center gap-1.5">
                <span className={cn('w-3 h-0.5 rounded-full inline-block', series.netPnl >= 0 ? 'bg-green' : 'bg-red')} aria-hidden="true" />
                Cum PnL
              </span>
            )}
            {showWinRate && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 rounded-full bg-cyan-400 inline-block" aria-hidden="true" />
                Cum WR%
              </span>
            )}
            {comparisonSeries && (
              <span className="inline-flex items-center gap-1.5 text-purple">
                <span className="w-3 border-t border-dashed border-purple inline-block" aria-hidden="true" />
                {comparisonSeries.strategyLabel}
              </span>
            )}
            {showConfigMarkers && geometry.projectedMarkers.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 border-t border-dashed border-amber inline-block" aria-hidden="true" />
                Config change (tap marker)
              </span>
            )}
          </div>
        )}
      </div>

      {/* Minimal Pixel-Accurate SVG Canvas */}
      {!hasAnyDataLayer ? (
        <div
          data-testid="activity-all-layers-hidden"
          className="rounded-xl border border-dashed border-border/60 bg-background/25 py-10 px-4 text-center text-xs text-dim"
        >
          All chart overlays are toggled off. Select <strong className="text-text">Trades</strong>,{' '}
          <strong className="text-text">PnL</strong>, or <strong className="text-text">WR%</strong> above to compare.
        </div>
      ) : (
        <div
          ref={chartBoxRef}
          className="w-full max-w-full min-w-0 select-none touch-pan-y"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <svg
            width={chartWidth}
            height={svgHeight}
            viewBox={`0 0 ${chartWidth} ${svgHeight}`}
            role="img"
            aria-label={`Trade count over time for ${series.strategyLabel}`}
            className="block w-full overflow-visible"
            onMouseMove={(e) => handlePointerScrub(e.clientX, e.currentTarget)}
            onTouchMove={(e) => {
              if (e.touches?.[0]) handlePointerScrub(e.touches[0].clientX, e.currentTarget);
            }}
            onTouchStart={(e) => {
              if (e.touches?.[0]) handlePointerScrub(e.touches[0].clientX, e.currentTarget);
            }}
          >
            {showTrades && viewMode === 'cumulative' && (
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
                </linearGradient>
              </defs>
            )}

            {/* 3 Faint Horizontal Gridlines & Left Y Ticks (Trades) */}
            {geometry.yTicks.map((tick) => (
              <g key={`y-${tick.val}`}>
                <line
                  x1={padding.left}
                  y1={tick.y}
                  x2={padding.left + plotW}
                  y2={tick.y}
                  stroke="currentColor"
                  strokeOpacity={tick.val === 0 ? 0.16 : 0.08}
                  strokeWidth={1}
                />
                {showTrades && (
                  <text
                    x={padding.left - 8}
                    y={tick.y + 3.5}
                    textAnchor="end"
                    className="fill-dim text-[10px] font-mono tabular-nums"
                  >
                    {tick.val}
                  </text>
                )}
              </g>
            ))}

            {/* Right Y-Axis Ticks (PnL $ or WR% when toggled ON) */}
            {geometry.rightYTicks.map((tick, idx) => (
              <text
                key={`ry-${idx}`}
                x={padding.left + plotW + 6}
                y={tick.y + 3.5}
                textAnchor="start"
                className="fill-dim text-[9.5px] font-mono tabular-nums"
              >
                {tick.label}
              </text>
            ))}

            {/* Subtle $0 baseline when PnL spans negative & positive */}
            {geometry.pnlZeroY !== null && (
              <line
                x1={padding.left}
                y1={geometry.pnlZeroY}
                x2={padding.left + plotW}
                y2={geometry.pnlZeroY}
                stroke="currentColor"
                strokeOpacity={0.2}
                strokeDasharray="2 3"
                strokeWidth={1}
              />
            )}

            {/* Layer 1: Primary Trades Series */}
            {showTrades && (
              viewMode === 'period' ? (
                <g>
                  {geometry.points.map((pt) => {
                    const isActive = hoveredIdx === pt.index;
                    if (pt.barH <= 0) return null;
                    return (
                      <rect
                        key={pt.index}
                        x={pt.barX}
                        y={padding.top + plotH - pt.barH}
                        width={geometry.barW}
                        height={pt.barH}
                        rx={Math.min(3, geometry.barW / 2)}
                        fill="var(--color-accent)"
                        fillOpacity={isActive ? 0.95 : showPnl || showWinRate ? 0.34 : 0.52}
                      />
                    );
                  })}
                </g>
              ) : (
                <g>
                  <path d={geometry.areaPath} fill={`url(#${gradId})`} />
                  <path
                    d={geometry.linePath}
                    fill="none"
                    stroke="var(--color-accent)"
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {activeBucket && (
                    <circle
                      cx={activeBucket.cx}
                      cy={activeBucket.y}
                      r={3.5}
                      fill="var(--color-accent)"
                      stroke="var(--color-surface)"
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              )
            )}

            {/* Layer 2: Comparison Strategy Trades Overlay (dashed purple curve) */}
            {showTrades && geometry.compareTradesPath && (
              <g data-testid="overlay-compare-trades-series">
                <path
                  d={geometry.compareTradesPath}
                  fill="none"
                  stroke={COMPARE_COLOR}
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {activeCompareBucket && (
                  <circle
                    cx={activeCompareBucket.cx}
                    cy={activeCompareBucket.y}
                    r={3}
                    fill={COMPARE_COLOR}
                    stroke="var(--color-surface)"
                    strokeWidth={1.3}
                  />
                )}
              </g>
            )}

            {/* Layer 3: Cumulative Net PnL Overlay */}
            {showPnl && geometry.pnlPath && (
              <g data-testid="overlay-pnl-series">
                <path
                  d={geometry.pnlPath}
                  fill="none"
                  stroke={pnlLineColor}
                  strokeWidth={1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {activeBucket && (
                  <circle
                    cx={activeBucket.cx}
                    cy={activeBucket.yPnl}
                    r={3.5}
                    fill={pnlLineColor}
                    stroke="var(--color-surface)"
                    strokeWidth={1.5}
                  />
                )}
                {geometry.comparePnlPath && (
                  <path
                    d={geometry.comparePnlPath}
                    fill="none"
                    stroke={COMPARE_COLOR}
                    strokeWidth={1.35}
                    strokeDasharray="3 3"
                    strokeOpacity={0.85}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </g>
            )}

            {/* Layer 4: Cumulative Win Rate % Overlay */}
            {showWinRate && geometry.wrPath && (
              <g data-testid="overlay-winrate-series">
                <path
                  d={geometry.wrPath}
                  fill="none"
                  stroke={WINRATE_COLOR}
                  strokeWidth={1.5}
                  strokeOpacity={0.9}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {activeBucket && (
                  <circle
                    cx={activeBucket.cx}
                    cy={activeBucket.yWr}
                    r={3}
                    fill={WINRATE_COLOR}
                    stroke="var(--color-surface)"
                    strokeWidth={1.4}
                  />
                )}
              </g>
            )}

            {/* Subtle Vertical Scrub Hairline */}
            {activeBucket && (
              <line
                x1={activeBucket.cx}
                y1={padding.top}
                x2={activeBucket.cx}
                y2={padding.top + plotH}
                stroke="currentColor"
                strokeOpacity={0.22}
                strokeWidth={1}
                pointerEvents="none"
              />
            )}

            {/* Layer 5: Config-Change Vertical Dashed Lines & Top-Rail Markers */}
            {showConfigMarkers &&
              geometry.projectedMarkers.map((marker) => {
                const color = getMarkerColor(marker);
                const isSelected = selectedMarkerId === marker.id;
                const markerY = padding.top - 10;

                return (
                  <g
                    key={marker.id}
                    data-testid={`activity-config-marker-${marker.id}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${marker.count > 1 ? `${marker.count} config changes` : marker.events[0].summary} on ${marker.dateLabel}. Press to inspect details.`}
                    aria-pressed={isSelected}
                    className="cursor-pointer focus:outline-none"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedMarkerId((prev) => (prev === marker.id ? null : marker.id));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedMarkerId((prev) => (prev === marker.id ? null : marker.id));
                      }
                    }}
                  >
                    <rect
                      x={marker.x - 14}
                      y={0}
                      width={28}
                      height={padding.top + plotH}
                      fill="transparent"
                    />
                    <line
                      x1={marker.x}
                      y1={padding.top - 4}
                      x2={marker.x}
                      y2={padding.top + plotH}
                      stroke={color}
                      strokeWidth={isSelected ? 1.8 : 1.15}
                      strokeDasharray="3 3"
                      strokeOpacity={isSelected ? 1 : 0.78}
                    />
                    {marker.hasConfigChange ? (
                      <polygon
                        points={`${marker.x},${markerY - 5} ${marker.x + 5},${markerY} ${marker.x},${markerY + 5} ${marker.x - 5},${markerY}`}
                        fill={isSelected ? color : 'var(--color-surface)'}
                        stroke={color}
                        strokeWidth={1.6}
                      />
                    ) : (
                      <circle
                        cx={marker.x}
                        cy={markerY}
                        r={4}
                        fill={isSelected ? color : 'var(--color-surface)'}
                        stroke={color}
                        strokeWidth={1.6}
                      />
                    )}
                    {marker.count > 1 && (
                      <text
                        x={marker.x + 8}
                        y={markerY + 3}
                        className="fill-amber text-[9.5px] font-mono font-bold tabular-nums"
                      >
                        {marker.count}
                      </text>
                    )}
                  </g>
                );
              })}

            {/* Minimal X-Axis Date Labels */}
            {geometry.xTicks.map((tick, idx) => (
              <text
                key={`x-${idx}`}
                x={tick.x}
                y={svgHeight - 6}
                textAnchor={tick.anchor}
                className="fill-dim text-[10px] font-mono tabular-nums"
              >
                {tick.label}
              </text>
            ))}
          </svg>
        </div>
      )}

      {/* Pinned Minimal Config-Change Diff Inspector (only appears when user taps a marker) */}
      {selectedMarker && (
        <div
          data-testid="activity-marker-inspector"
          className="rounded-xl border border-amber/30 bg-background/60 p-3 flex flex-col gap-2.5 min-w-0"
        >
          <div className="flex items-start justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <SlidersHorizontal size={14} className="text-amber shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-text truncate">
                  {selectedMarker.count > 1
                    ? `${selectedMarker.count} Events · ${selectedMarker.dateLabel}`
                    : `${getEventBadgeLabel(selectedMarker.events[0].action)} · ${selectedMarker.dateLabel}`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedMarkerId(null)}
              aria-label="Close config change details"
              className="w-7 h-7 rounded-md flex items-center justify-center text-dim hover:text-text hover:bg-white/[0.05] cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X size={14} />
            </button>
          </div>

          <div className="flex flex-col gap-2.5 max-h-[220px] overflow-y-auto pr-0.5 min-w-0">
            {selectedMarker.events.map((ev) => (
              <div key={ev.id} className="flex flex-col gap-1.5 border-t first:border-t-0 border-border/40 pt-2 first:pt-0 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
                  <span className="font-medium text-text/90 break-words">{ev.summary}</span>
                  {ev.rateShift && (
                    <span className="font-mono tabular-nums text-[11px] text-dim shrink-0">
                      Rate: {ev.rateShift.beforePerDay}/d →{' '}
                      <strong className="text-text">{ev.rateShift.afterPerDay}/d</strong>
                      {ev.rateShift.pctChange !== null && (
                        <span className={cn('ml-1', ev.rateShift.pctChange <= 0 ? 'text-accent' : 'text-amber')}>
                          ({ev.rateShift.pctChange > 0 ? '+' : ''}{ev.rateShift.pctChange}%)
                        </span>
                      )}
                    </span>
                  )}
                </div>

                {ev.changes.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] min-w-0">
                    {ev.changes.slice(0, 8).map((c, idx) => (
                      <div
                        key={`${ev.id}-${c.field}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-surface/70 border border-border/40 px-2.5 py-1.5 min-w-0"
                      >
                        <span className="text-dim truncate">{c.label}</span>
                        <span className="font-mono tabular-nums text-text inline-flex items-center gap-1 shrink-0">
                          <span className="text-dim">{c.before}</span>
                          <ArrowRight size={10} className="text-amber shrink-0" />
                          <span className="font-semibold">{c.after}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {ev.changes.length === 0 && (ev.action === 'promote' || ev.action === 'demote') && (ev.prevRisk > 0 || ev.nextRisk > 0) && (
                  <p className="text-[11px] font-mono tabular-nums text-dim">
                    Risk / Trade: {ev.prevRisk}% → <strong className="text-text">{ev.nextRisk}%</strong>
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(
      <div
        data-testid="activity-fullscreen-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={`Fullscreen Trade Activity chart for ${series.strategyLabel}`}
        className="fixed inset-0 z-[90] bg-background/95 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center overflow-y-auto"
        onClick={(e) => {
          if (e.target === e.currentTarget) setIsFullscreen(false);
        }}
      >
        {chartBody}
      </div>,
      document.body
    );
  }

  return chartBody;
});
