import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X, SlidersHorizontal, ArrowRight, ZoomIn, ZoomOut, RotateCcw, Flame } from 'lucide-react';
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
  if (abs >= 10000) return `${sign}$${(abs / 1000).toFixed(0)}k`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtCompactCount(v) {
  const n = Math.round(Number(v) || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function fmtSignedStreak(s) {
  const n = Math.round(Number(s) || 0);
  if (n > 0) return `+${n}W`;
  if (n < 0) return `${n}L`;
  return '0';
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

function clampWindow(start, end, minSpan) {
  const safeMin = Math.max(0.05, Math.min(1, minSpan));
  let span = Math.max(safeMin, Math.min(1, end - start));
  let s = start;
  let e = start + span;
  if (s < 0) {
    s = 0;
    e = span;
  }
  if (e > 1) {
    e = 1;
    s = Math.max(0, 1 - span);
  }
  return [s, e];
}

const COMPARE_COLOR = '#a855f7';
const WINRATE_COLOR = '#22d3ee';
const STREAK_WIN_COLOR = 'var(--color-green)';
const STREAK_LOSS_COLOR = 'var(--color-red)';

export const TradeActivityConfigChart = React.memo(function TradeActivityConfigChart({
  trades = [],
  promotionEvents = [],
  strategyLabel = null,
  mode = null,
}) {
  const uid = useId().replace(/:/g, '');
  const gradId = `ta-area-${uid}`;
  const clipId = `ta-clip-${uid}`;
  const isScopedSingle = typeof strategyLabel === 'string' && strategyLabel.trim().length > 0;
  const scopedLabel = isScopedSingle ? strategyLabel.trim() : null;

  const [selectedStrategy, setSelectedStrategy] = useState(null);
  const [compareStrategy, setCompareStrategy] = useState('');
  const [viewMode, setViewMode] = useState('period'); // 'period' | 'cumulative'
  const [rangePreset, setRangePreset] = useState('ALL'); // '1W' | '1M' | '3M' | 'ALL'

  // Selectable ON/OFF Overlays (clean default: Trades + Config ON; PnL / WR% / Streaks toggleable)
  const [showTrades, setShowTrades] = useState(true);
  const [showPnl, setShowPnl] = useState(false);
  const [showWinRate, setShowWinRate] = useState(false);
  const [showStreaks, setShowStreaks] = useState(false);
  const [showConfigMarkers, setShowConfigMarkers] = useState(true);

  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [selectedMarkerId, setSelectedMarkerId] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Smooth Zoom & Pan window over [0, 1] domain
  const [viewWindow, setViewWindow] = useState([0, 1]);
  const viewWindowRef = useRef(viewWindow);
  viewWindowRef.current = viewWindow;

  const chartBoxRef = useRef(null);
  const [chartSize, setChartSize] = useState({ width: 640, height: 220 });
  const [isPanning, setIsPanning] = useState(false);

  const rafPendingRef = useRef(null);
  const queuedWindowRef = useRef(null);
  const panStateRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startWindow: [0, 1],
    pointerId: null,
  });
  const pinchStateRef = useRef({
    mode: 'idle',
    startX: 0,
    startY: 0,
    holdTimer: 0,
    startDist: 0,
    startWindow: [0, 1],
    anchorFrac: 0.5,
  });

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

  const bucketCount = series?.buckets?.length || 1;
  const minWindowSpan = useMemo(
    () => Math.min(1, Math.max(0.06, 4 / Math.max(4, bucketCount))),
    [bucketCount]
  );

  const scheduleWindowUpdate = useCallback(
    (nextStart, nextEnd) => {
      const clamped = clampWindow(nextStart, nextEnd, minWindowSpan);
      queuedWindowRef.current = clamped;
      if (rafPendingRef.current !== null) return;
      rafPendingRef.current = requestAnimationFrame(() => {
        rafPendingRef.current = null;
        if (queuedWindowRef.current) {
          setViewWindow(queuedWindowRef.current);
          queuedWindowRef.current = null;
        }
      });
    },
    [minWindowSpan]
  );

  useEffect(() => {
    return () => {
      if (rafPendingRef.current !== null) cancelAnimationFrame(rafPendingRef.current);
    };
  }, []);

  // Measure plot container width & height smoothly via RAF-throttled ResizeObserver
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;

    let rafId = null;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      if (w >= 180) {
        setChartSize((prev) =>
          Math.abs(prev.width - w) >= 2 || (isFullscreen && Math.abs(prev.height - h) >= 2)
            ? { width: w, height: h > 120 ? h : prev.height }
            : prev
        );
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
    setViewWindow([0, 1]);
    setHoveredIdx(null);
    setSelectedMarkerId(null);
  }, []);

  const handleRangeChange = useCallback((nextRange) => {
    setRangePreset(nextRange);
    setViewWindow([0, 1]);
    setHoveredIdx(null);
    setSelectedMarkerId(null);
  }, []);

  const handleToggleConfigMarkers = useCallback(() => {
    setShowConfigMarkers((prev) => {
      if (prev) setSelectedMarkerId(null);
      return !prev;
    });
  }, []);

  const handleZoomByFactor = useCallback(
    (factor, anchorFrac = 0.5) => {
      const [s, e] = viewWindowRef.current;
      const curSpan = e - s;
      const nextSpan = Math.max(minWindowSpan, Math.min(1, curSpan * factor));
      const anchorVal = s + anchorFrac * curSpan;
      const nextStart = anchorVal - anchorFrac * nextSpan;
      scheduleWindowUpdate(nextStart, nextStart + nextSpan);
    },
    [minWindowSpan, scheduleWindowUpdate]
  );

  const handleResetZoom = useCallback(() => {
    setViewWindow([0, 1]);
  }, []);

  const chartWidth = chartSize.width;
  const isCompact = chartWidth < 460;
  const hasRightAxis = showPnl || showWinRate || (!showTrades && showStreaks);
  const hasLeftAxis = showTrades;
  const axisGap = isCompact ? 6 : 8; // Explicit breathing room between thin axis & chart plot
  const leftAxisW = hasLeftAxis ? (isCompact ? 24 : 28) : 2;
  const rightAxisW = hasRightAxis ? (isCompact ? 34 : 40) : 2;

  const padding = useMemo(
    () => ({
      top: showConfigMarkers ? 20 : 10,
      right: rightAxisW + (hasRightAxis ? axisGap : 4),
      bottom: 22,
      left: leftAxisW + (hasLeftAxis ? axisGap : 4),
    }),
    [showConfigMarkers, rightAxisW, hasRightAxis, leftAxisW, hasLeftAxis, axisGap]
  );

  const svgHeight = isFullscreen
    ? Math.max(220, chartSize.height > 160 ? chartSize.height : (typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.56) : 420))
    : isCompact
      ? (showStreaks ? 215 : 190)
      : (showStreaks ? 250 : 220);

  const plotW = Math.max(110, chartWidth - padding.left - padding.right);
  const fullPlotH = Math.max(84, svgHeight - padding.top - padding.bottom);

  // When Streaks is overlaid alongside Trades/PnL/WR%, give Streaks a crisp separated bottom sub-lane
  const hasMainSeries = showTrades || showPnl || showWinRate;
  const streakLaneGap = showStreaks && hasMainSeries ? 8 : 0;
  const streakLaneH = showStreaks
    ? (hasMainSeries ? Math.max(36, Math.min(62, Math.round(fullPlotH * 0.24))) : fullPlotH)
    : 0;
  const mainPlotH = Math.max(52, fullPlotH - streakLaneH - streakLaneGap);
  const streakTop = padding.top + (hasMainSeries ? mainPlotH + streakLaneGap : 0);
  const streakMidY = streakTop + streakLaneH / 2;

  const isZoomed = viewWindow[1] - viewWindow[0] < 0.995;

  // Non-passive wheel listener: zoom strictly via Ctrl/Meta/Shift+Wheel (never accidental plain wheel zoom); horizontal trackpad pans when zoomed
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return undefined;

    const onWheel = (e) => {
      if (!series || series.buckets.length < 3) return;
      const rect = el.getBoundingClientRect();
      const relX = (e.clientX - rect.left - padding.left) / Math.max(1, plotW);
      if (relX < -0.05 || relX > 1.05) return;

      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      const [s, en] = viewWindowRef.current;
      const span = en - s;

      // Horizontal wheel/trackpad scroll pans when zoomed
      if (absX > absY && span < 0.999) {
        e.preventDefault();
        const shift = (e.deltaX / Math.max(120, plotW)) * span;
        scheduleWindowUpdate(s + shift, en + shift);
        return;
      }

      // Vertical wheel zooms only with explicit pinch/modifier (ctrl/meta/shift)
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        const zoomFactor = Math.exp(Math.max(-180, Math.min(180, e.deltaY)) * 0.0022);
        const anchor = Math.max(0, Math.min(1, relX));
        handleZoomByFactor(zoomFactor, anchor);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [series, padding.left, plotW, scheduleWindowUpdate, handleZoomByFactor]);

  const geometry = useMemo(() => {
    if (!series || series.buckets.length === 0) return null;
    const { buckets } = series;
    const n = buckets.length;
    const [winStart, winEnd] = viewWindow;
    const winSpan = Math.max(0.01, winEnd - winStart);

    // Compute visible index range for dynamic Y auto-scaling while zoomed
    const visStartIdx = Math.max(0, Math.floor(winStart * n) - 1);
    const visEndIdx = Math.min(n - 1, Math.ceil(winEnd * n));

    let visMaxTrades = 1;
    let visMinPnl = 0;
    let visMaxPnl = 0;
    let visMaxStreak = 1;

    for (let i = visStartIdx; i <= visEndIdx; i++) {
      const b = buckets[i];
      const trVal = viewMode === 'cumulative' ? b.cumulative : b.count;
      if (trVal > visMaxTrades) visMaxTrades = trVal;
      if (b.cumPnl < visMinPnl) visMinPnl = b.cumPnl;
      if (b.cumPnl > visMaxPnl) visMaxPnl = b.cumPnl;
      const stAbs = Math.abs(b.peakSignedStreak || b.endStreak || 0);
      if (stAbs > visMaxStreak) visMaxStreak = stAbs;

      if (comparisonSeries && comparisonSeries.buckets[i]) {
        const cb = comparisonSeries.buckets[i];
        const cTr = viewMode === 'cumulative' ? cb.cumulative : cb.count;
        if (cTr > visMaxTrades) visMaxTrades = cTr;
        if (showPnl) {
          if (cb.cumPnl < visMinPnl) visMinPnl = cb.cumPnl;
          if (cb.cumPnl > visMaxPnl) visMaxPnl = cb.cumPnl;
        }
        if (showStreaks) {
          const cStAbs = Math.abs(cb.peakSignedStreak || cb.endStreak || 0);
          if (cStAbs > visMaxStreak) visMaxStreak = cStAbs;
        }
      }
    }

    const safeYMax = Math.max(1, visMaxTrades);
    const pnlSpan = Math.max(1, visMaxPnl - visMinPnl);
    const safeMaxStreak = Math.max(1, visMaxStreak);

    // Map full-domain ratio [0..1] into clipped viewport X [padding.left .. padding.left + plotW]
    const mapRatioToX = (ratio) => padding.left + ((ratio - winStart) / winSpan) * plotW;
    const slotW = plotW / Math.max(1, n * winSpan);
    const barW = Math.max(2, Math.min(28, slotW * 0.62));

    const mapPnlY = (val) => padding.top + mainPlotH - ((val - visMinPnl) / pnlSpan) * mainPlotH;
    const mapWrY = (pct) => padding.top + mainPlotH - (Math.max(0, Math.min(100, pct)) / 100) * mainPlotH;
    const mapStreakY = (signedVal) =>
      streakMidY - (signedVal / safeMaxStreak) * Math.max(8, streakLaneH / 2 - 3);

    const points = [];
    for (let i = visStartIdx; i <= visEndIdx; i++) {
      const b = buckets[i];
      const val = viewMode === 'cumulative' ? b.cumulative : b.count;
      const cx = mapRatioToX((i + 0.5) / n);
      const y = padding.top + mainPlotH - (val / safeYMax) * mainPlotH;
      const streakVal = b.peakSignedStreak || b.endStreak || 0;
      const yStreak = mapStreakY(streakVal);
      points.push({
        ...b,
        val,
        cx,
        y,
        yPnl: mapPnlY(b.cumPnl),
        yWr: mapWrY(b.cumWinRate),
        streakVal,
        yStreak,
        barX: cx - barW / 2,
        barH: Math.max(val > 0 ? 2 : 0, (val / safeYMax) * mainPlotH),
      });
    }

    const buildLine = (pts, yKey) => {
      if (pts.length === 0) return '';
      if (pts.length === 1) {
        const py = pts[0][yKey];
        return `M ${padding.left} ${py.toFixed(1)} L ${(padding.left + plotW).toFixed(1)} ${py.toFixed(1)}`;
      }
      return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.cx.toFixed(1)} ${p[yKey].toFixed(1)}`).join(' ');
    };

    let linePath = '';
    let areaPath = '';
    if (viewMode === 'cumulative' && showTrades && points.length > 0) {
      linePath = buildLine(points, 'y');
      if (points.length === 1) {
        const py = points[0].y;
        areaPath = `M ${padding.left} ${padding.top + mainPlotH} L ${padding.left} ${py} L ${padding.left + plotW} ${py} L ${padding.left + plotW} ${padding.top + mainPlotH} Z`;
      } else {
        const first = points[0];
        const last = points[points.length - 1];
        areaPath = `${linePath} L ${last.cx.toFixed(1)} ${(padding.top + mainPlotH).toFixed(1)} L ${first.cx.toFixed(1)} ${(padding.top + mainPlotH).toFixed(1)} Z`;
      }
    }

    const pnlPath = showPnl ? buildLine(points, 'yPnl') : '';
    const wrPath = showWinRate ? buildLine(points, 'yWr') : '';
    const pnlZeroY = showPnl && visMinPnl < 0 && visMaxPnl > 0 ? mapPnlY(0) : null;

    let comparePoints = null;
    let compareTradesPath = '';
    let comparePnlPath = '';
    let compareStreakPath = '';
    if (comparisonSeries && comparisonSeries.buckets.length === n) {
      comparePoints = points.map((pt) => {
        const cb = comparisonSeries.buckets[pt.index];
        const val = viewMode === 'cumulative' ? cb.cumulative : cb.count;
        const cStreakVal = cb.peakSignedStreak || cb.endStreak || 0;
        return {
          ...cb,
          val,
          cx: pt.cx,
          y: padding.top + mainPlotH - (val / safeYMax) * mainPlotH,
          yPnl: mapPnlY(cb.cumPnl),
          streakVal: cStreakVal,
          yStreak: mapStreakY(cStreakVal),
        };
      });
      if (showTrades) compareTradesPath = buildLine(comparePoints, 'y');
      if (showPnl) comparePnlPath = buildLine(comparePoints, 'yPnl');
      if (showStreaks) compareStreakPath = buildLine(comparePoints, 'yStreak');
    }

    // Minimal Left Y ticks (Trades)
    const midTickVal = safeYMax >= 2 ? Math.round(safeYMax / 2) : null;
    const yTicks = [
      { val: 0, label: '0', y: padding.top + mainPlotH },
      ...(midTickVal && midTickVal !== safeYMax
        ? [{ val: midTickVal, label: fmtCompactCount(midTickVal), y: padding.top + mainPlotH - (midTickVal / safeYMax) * mainPlotH }]
        : []),
      { val: safeYMax, label: fmtCompactCount(safeYMax), y: padding.top },
    ];

    // Minimal Right Y ticks (PnL $ > WR% > Streaks)
    const rightYTicks = showPnl
      ? [
          { label: fmtCompactUsd(visMinPnl), y: padding.top + mainPlotH },
          ...(visMinPnl < 0 && visMaxPnl > 0 ? [{ label: '$0', y: mapPnlY(0) }] : []),
          { label: fmtCompactUsd(visMaxPnl), y: padding.top },
        ]
      : showWinRate
        ? [
            { label: '0%', y: padding.top + mainPlotH },
            { label: '50%', y: padding.top + mainPlotH / 2 },
            { label: '100%', y: padding.top },
          ]
        : !showTrades && showStreaks
          ? [
              { label: `-${safeMaxStreak}L`, y: streakTop + streakLaneH - 2 },
              { label: '0', y: streakMidY },
              { label: `+${safeMaxStreak}W`, y: streakTop + 4 },
            ]
          : [];

    // Minimal non-overlapping X ticks over visible points
    const desiredXTicks = chartWidth < 380 ? 3 : chartWidth < 680 ? 4 : 6;
    const xTicks = [];
    if (points.length === 1) {
      xTicks.push({ label: points[0].label, x: Math.max(padding.left, Math.min(padding.left + plotW, points[0].cx)), anchor: 'middle' });
    } else if (points.length > 1) {
      const steps = Math.min(desiredXTicks, points.length);
      const seen = new Set();
      for (let s = 0; s < steps; s++) {
        const idx = Math.round((s * (points.length - 1)) / Math.max(1, steps - 1));
        if (seen.has(idx)) continue;
        seen.add(idx);
        const clampedX = Math.max(padding.left, Math.min(padding.left + plotW, points[idx].cx));
        xTicks.push({
          label: points[idx].label,
          x: clampedX,
          anchor: s === 0 ? 'start' : s === steps - 1 ? 'end' : 'middle',
        });
      }
    }

    const projectedMarkers = series.markers
      .map((m) => ({
        ...m,
        x: mapRatioToX(m.ratio),
      }))
      .filter((m) => m.x >= padding.left - 8 && m.x <= padding.left + plotW + 8);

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
      compareStreakPath,
      safeMaxStreak,
      yTicks,
      rightYTicks,
      xTicks,
      projectedMarkers,
    };
  }, [
    series,
    comparisonSeries,
    viewWindow,
    viewMode,
    showTrades,
    showPnl,
    showWinRate,
    showStreaks,
    plotW,
    mainPlotH,
    streakTop,
    streakLaneH,
    streakMidY,
    padding,
    chartWidth,
  ]);

  const handlePointerScrub = useCallback(
    (clientX, targetEl) => {
      if (!geometry || geometry.points.length === 0 || !targetEl) return;
      const rect = targetEl.getBoundingClientRect();
      const relX = clientX - rect.left;
      if (relX < padding.left || relX > padding.left + plotW) {
        setHoveredIdx(null);
        return;
      }
      // Binary-like nearest visible point lookup
      let best = geometry.points[0];
      let bestDist = Math.abs(best.cx - relX);
      for (let i = 1; i < geometry.points.length; i++) {
        const d = Math.abs(geometry.points[i].cx - relX);
        if (d < bestDist) {
          bestDist = d;
          best = geometry.points[i];
        }
      }
      setHoveredIdx(best.index);
    },
    [geometry, padding.left, plotW]
  );

  // Pointer drag-pan when zoomed (desktop mouse; click without >4px drag snaps crosshair)
  const handleCanvasPointerDown = useCallback(
    (e) => {
      if (e.pointerType === 'touch') return; // Handled by native non-passive touch listeners
      if (!isZoomed || e.button !== 0) return;
      panStateRef.current = {
        active: true,
        moved: false,
        startX: e.clientX,
        startWindow: [...viewWindowRef.current],
        pointerId: e.pointerId,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch (_) {}
    },
    [isZoomed]
  );

  const handleCanvasPointerMove = useCallback(
    (e) => {
      if (e.pointerType === 'touch') return;
      if (panStateRef.current.active) {
        const dx = e.clientX - panStateRef.current.startX;
        if (!panStateRef.current.moved && Math.abs(dx) <= 4) return;
        if (!panStateRef.current.moved) {
          panStateRef.current.moved = true;
          setIsPanning(true);
        }
        const [s0, e0] = panStateRef.current.startWindow;
        const span = e0 - s0;
        const deltaFrac = -(dx / Math.max(100, plotW)) * span;
        scheduleWindowUpdate(s0 + deltaFrac, e0 + deltaFrac);
        return;
      }
      handlePointerScrub(e.clientX, e.currentTarget);
    },
    [plotW, scheduleWindowUpdate, handlePointerScrub]
  );

  const handleCanvasPointerUp = useCallback(
    (e) => {
      if (panStateRef.current.active) {
        const wasMoved = panStateRef.current.moved;
        panStateRef.current.active = false;
        panStateRef.current.moved = false;
        setIsPanning(false);
        try {
          if (e.pointerId !== undefined) e.currentTarget.releasePointerCapture(e.pointerId);
        } catch (_) {}
        if (!wasMoved && e.pointerType !== 'touch') {
          handlePointerScrub(e.clientX, e.currentTarget);
        }
      }
    },
    [handlePointerScrub]
  );

  const handlePointerScrubRef = useRef(handlePointerScrub);
  handlePointerScrubRef.current = handlePointerScrub;
  const isZoomedRef = useRef(isZoomed);
  isZoomedRef.current = isZoomed;

  // Native non-passive touch listeners on chartBoxRef:
  // - 2-finger pinch zoom only (never 1-finger zoom)
  // - 1-finger tap or 220ms hold-scrub snaps/moves crosshair EVEN WHEN ZOOMED IN
  // - 1-finger horizontal drag pans when zoomed; vertical drag yields to native page scroll
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return undefined;

    const getTouchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);

    const startPinch = (t0, t1) => {
      const g = pinchStateRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }
      const rect = el.getBoundingClientRect();
      const midX = (t0.clientX + t1.clientX) / 2;
      g.mode = 'pinch';
      g.startDist = Math.max(12, getTouchDist(t0, t1));
      g.startWindow = [...viewWindowRef.current];
      g.anchorFrac = Math.max(0, Math.min(1, (midX - rect.left - padding.left) / Math.max(1, plotW)));
      setIsPanning(false);
    };

    const onTouchStart = (e) => {
      const g = pinchStateRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }
      if (e.touches.length >= 2) {
        e.preventDefault();
        startPinch(e.touches[0], e.touches[1]);
        return;
      }
      if (e.touches.length === 1) {
        const t = e.touches[0];
        g.mode = 'undecided';
        g.startX = t.clientX;
        g.startY = t.clientY;
        g.startWindow = [...viewWindowRef.current];
        g.holdTimer = window.setTimeout(() => {
          g.holdTimer = 0;
          if (g.mode === 'undecided') {
            g.mode = 'crosshair';
            setIsPanning(false);
            handlePointerScrubRef.current?.(g.startX, el);
          }
        }, 220);
      }
    };

    const onTouchMove = (e) => {
      const g = pinchStateRef.current;
      if (e.touches.length >= 2) {
        e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        if (g.mode !== 'pinch') {
          startPinch(t0, t1);
          return;
        }
        const dist = Math.max(12, getTouchDist(t0, t1));
        const scaleRatio = g.startDist / dist;
        const [s0, e0] = g.startWindow;
        const baseSpan = e0 - s0;
        const nextSpan = Math.max(minWindowSpan, Math.min(1, baseSpan * scaleRatio));
        const anchorVal = s0 + g.anchorFrac * baseSpan;
        const nextStart = anchorVal - g.anchorFrac * nextSpan;
        scheduleWindowUpdate(nextStart, nextStart + nextSpan);
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const dx = t.clientX - g.startX;
        const dy = t.clientY - g.startY;

        if (g.mode === 'crosshair') {
          e.preventDefault();
          handlePointerScrubRef.current?.(t.clientX, el);
          return;
        }

        if (g.mode === 'undecided') {
          if (Math.hypot(dx, dy) < 6) return;
          if (g.holdTimer) {
            clearTimeout(g.holdTimer);
            g.holdTimer = 0;
          }
          if (Math.abs(dx) >= Math.abs(dy) * 0.8) {
            if (isZoomedRef.current) {
              g.mode = 'pan';
              setIsPanning(true);
            } else {
              g.mode = 'crosshair';
              handlePointerScrubRef.current?.(t.clientX, el);
              return;
            }
          } else {
            g.mode = 'scroll';
            return;
          }
        }

        if (g.mode === 'pan') {
          e.preventDefault();
          const [s0, e0] = g.startWindow;
          const span = e0 - s0;
          const deltaFrac = -(dx / Math.max(100, plotW)) * span;
          scheduleWindowUpdate(s0 + deltaFrac, e0 + deltaFrac);
        }
      }
    };

    const onTouchEnd = (e) => {
      const g = pinchStateRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }
      if (g.mode === 'pinch' && e.touches.length === 1) {
        const t = e.touches[0];
        if (isZoomedRef.current) {
          g.mode = 'pan';
          g.startX = t.clientX;
          g.startY = t.clientY;
          g.startWindow = [...viewWindowRef.current];
          setIsPanning(true);
        } else {
          g.mode = 'idle';
        }
        return;
      }
      if (e.touches.length === 0) {
        if (g.mode === 'undecided' && e.changedTouches.length > 0) {
          setIsPanning(false);
          handlePointerScrubRef.current?.(e.changedTouches[0].clientX, el);
        } else if (g.mode === 'pan') {
          setIsPanning(false);
        }
        g.mode = 'idle';
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      if (pinchStateRef.current.holdTimer) {
        clearTimeout(pinchStateRef.current.holdTimer);
        pinchStateRef.current.holdTimer = 0;
      }
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [padding.left, plotW, minWindowSpan, scheduleWindowUpdate]);

  // Jump viewport smoothly to center a selected config marker (useful in fullscreen config strip!)
  const handleSelectConfigMarker = useCallback(
    (marker) => {
      setSelectedMarkerId((prev) => (prev === marker.id ? null : marker.id));
      const [s, e] = viewWindowRef.current;
      const span = e - s;
      if (span < 0.995 && (marker.ratio < s + span * 0.08 || marker.ratio > e - span * 0.08)) {
        const nextStart = marker.ratio - span / 2;
        scheduleWindowUpdate(nextStart, nextStart + span);
      }
    },
    [scheduleWindowUpdate]
  );

  if (!series || !geometry) return null;

  const activeBucket = hoveredIdx !== null ? geometry.points.find((p) => p.index === hoveredIdx) || null : null;
  const activeCompareBucket =
    hoveredIdx !== null && geometry.comparePoints
      ? geometry.comparePoints.find((p) => p.index === hoveredIdx) || null
      : null;
  const selectedMarker =
    showConfigMarkers && selectedMarkerId !== null
      ? series.markers.find((m) => m.id === selectedMarkerId) || null
      : null;

  const pnlLineColor = series.netPnl >= 0 ? 'var(--color-green)' : 'var(--color-red)';
  const hasAnyDataLayer = showTrades || showPnl || showWinRate || showStreaks;
  const compareCandidates = strategyList.filter((st) => st.strategyLabel !== activeStrategyLabel);
  const zoomPct = Math.round(100 / Math.max(0.05, viewWindow[1] - viewWindow[0]));
  const zoomAnchorFrac = activeBucket && Number.isFinite(activeBucket.cx)
    ? Math.max(0, Math.min(1, (activeBucket.cx - padding.left) / Math.max(1, plotW)))
    : 0.5;

  const chartBody = (
    <section
      data-testid="trade-activity-config-chart"
      aria-label={`Trade activity over time and config changes for ${series.strategyLabel}`}
      className={cn(
        'bg-surface border border-border shadow-sm overflow-hidden max-w-full min-w-0 [contain:layout_style]',
        isFullscreen
          ? 'w-full h-full max-w-none flex-1 min-h-0 rounded-xl p-2 sm:p-3.5 flex flex-col gap-2'
          : 'rounded-2xl p-3 sm:p-5 flex flex-col gap-2.5'
      )}
    >
      {/* Compact Header: Title + Mode + Range + Zoom + Fullscreen */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <h4 className="text-xs sm:text-sm font-bold text-text tracking-tight truncate">
              Trade Activity
            </h4>
            <span className="text-[11px] sm:text-xs text-dim font-medium truncate">
              · {series.strategyLabel}
            </span>
          </div>
          <p className="mt-0.5 text-[10.5px] font-mono tabular-nums text-dim truncate">
            {series.totalTrades} {series.totalTrades === 1 ? 'trade' : 'trades'} · {series.avgPerDay}/d
            {series.streaks
              ? ` · Max ${series.streaks.maxWinStreak}W/${series.streaks.maxLossStreak}L`
              : ''}
            {series.configChangeCount > 0
              ? ` · ${series.configChangeCount} cfg`
              : ''}
          </p>
        </div>

        {/* Mobile-friendly horizontally scrollable controls strip */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0 shrink-0">
          {/* Mode: Per Period vs Cumulative */}
          <div
            className="inline-flex items-center rounded-lg border border-border/70 bg-background/50 p-0.5 text-[10.5px] shrink-0"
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
              /{series.bucketUnitLabel}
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
              Cum
            </button>
          </div>

          {/* Range: 7D / 30D / 90D / All */}
          <div
            className="inline-flex items-center rounded-lg border border-border/70 bg-background/50 p-0.5 text-[10.5px] font-mono tabular-nums shrink-0"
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
                  'px-1.5 sm:px-2 py-1 min-h-[28px] rounded-md font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                  rangePreset === p.id ? 'bg-surface text-text shadow-xs' : 'text-dim hover:text-text'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Smooth Zoom Controls */}
          <div
            className="inline-flex items-center rounded-lg border border-border/70 bg-background/50 p-0.5 shrink-0"
            role="group"
            aria-label="Zoom controls"
          >
            <button
              type="button"
              onClick={() => handleZoomByFactor(1.4, zoomAnchorFrac)}
              disabled={!isZoomed}
              data-testid="activity-zoom-out"
              aria-label="Zoom out"
              title="Zoom out"
              className="w-7 h-7 rounded-md inline-flex items-center justify-center text-dim hover:text-text disabled:opacity-35 cursor-pointer disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              onClick={() => handleZoomByFactor(0.68, zoomAnchorFrac)}
              disabled={viewWindow[1] - viewWindow[0] <= minWindowSpan + 0.005}
              data-testid="activity-zoom-in"
              aria-label="Zoom in"
              title="Zoom in"
              className="w-7 h-7 rounded-md inline-flex items-center justify-center text-dim hover:text-text disabled:opacity-35 cursor-pointer disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ZoomIn size={12} />
            </button>
            {isZoomed && (
              <button
                type="button"
                onClick={handleResetZoom}
                data-testid="activity-zoom-reset"
                aria-label="Reset zoom"
                title={`Reset zoom (${zoomPct}%)`}
                className="px-1.5 h-7 rounded-md inline-flex items-center gap-0.5 text-[10px] font-mono font-bold text-accent hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <RotateCcw size={10} />
                <span>{zoomPct}%</span>
              </button>
            )}
          </div>

          {/* Fullscreen Toggle */}
          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            data-testid="activity-fullscreen-btn"
            aria-label={isFullscreen ? 'Exit fullscreen chart' : 'Expand chart fullscreen'}
            title={isFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
            className="w-8 h-8 rounded-lg border border-border/70 bg-background/40 hover:bg-white/[0.04] text-dim hover:text-text inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>

      {/* Per-Strategy Switcher (multi-strategy History mode when 2+ strategies exist) */}
      {!isScopedSingle && strategyList.length > 1 && (
        <div className="min-w-0 shrink-0" data-testid="activity-strategy-switcher">
          {/* Mobile (< 640px): compact native dropdown */}
          <div className="sm:hidden">
            <label htmlFor="activity-strategy-select" className="sr-only">
              Select strategy
            </label>
            <select
              id="activity-strategy-select"
              data-testid="activity-strategy-mobile-select"
              value={activeStrategyLabel || ''}
              onChange={(e) => handleSelectStrategy(e.target.value)}
              className="w-full min-h-[36px] rounded-xl bg-background border border-border px-2.5 py-1.5 text-xs font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {strategyList.map((st) => (
                <option key={st.strategyLabel} value={st.strategyLabel}>
                  {st.strategyLabel} ({st.tradeCount} trades{st.configChangeCount > 0 ? ` · ${st.configChangeCount} cfg` : ''})
                </option>
              ))}
            </select>
          </div>

          {/* Desktop (>= 640px): single-row scrollable tabs in fullscreen, wrap inline */}
          <div
            className={cn(
              'hidden sm:flex items-center gap-1.5 min-w-0',
              isFullscreen ? 'overflow-x-auto no-scrollbar' : 'flex-wrap'
            )}
            role="tablist"
            aria-label="Strategies"
          >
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
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition-colors cursor-pointer shrink-0 max-w-full min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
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
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2 pt-1.5 border-t border-border/35 min-w-0 shrink-0"
        data-testid="activity-overlay-toggles"
      >
        <div
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0"
          role="group"
          aria-label="Chart overlays"
        >
          <button
            type="button"
            onClick={() => setShowTrades((prev) => !prev)}
            data-testid="overlay-toggle-trades"
            aria-pressed={showTrades}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1 min-h-[28px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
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
              'inline-flex items-center gap-1 px-2 py-1 min-h-[28px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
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
              'inline-flex items-center gap-1 px-2 py-1 min-h-[28px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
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
            onClick={() => setShowStreaks((prev) => !prev)}
            data-testid="overlay-toggle-streaks"
            aria-pressed={showStreaks}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1 min-h-[28px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              showStreaks
                ? 'bg-background border-green/50 text-text'
                : 'bg-transparent border-border/50 text-dim/75 hover:text-text'
            )}
          >
            <Flame size={11} className={showStreaks ? 'text-amber' : 'text-dim/55'} aria-hidden="true" />
            Streaks
          </button>

          <button
            type="button"
            onClick={handleToggleConfigMarkers}
            data-testid="overlay-toggle-config"
            aria-pressed={showConfigMarkers}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1 min-h-[28px] rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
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

        {/* Optional Second-Strategy Compare Selector */}
        {!isScopedSingle && compareCandidates.length > 0 && (
          <div className="flex items-center gap-1.5 min-w-0 w-full sm:w-auto shrink-0">
            <label htmlFor="activity-compare-select" className="text-[10.5px] text-dim font-medium shrink-0">
              Compare:
            </label>
            <select
              id="activity-compare-select"
              data-testid="overlay-compare-strategy-select"
              value={effectiveCompareLabel}
              onChange={(e) => setCompareStrategy(e.target.value)}
              className={cn(
                'flex-1 sm:flex-initial min-h-[30px] max-w-full sm:max-w-[180px] rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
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

      {/* Compact Streak Analysis Comparison Strip (when Streaks overlay is ON) */}
      {showStreaks && series.streaks && (
        <div
          data-testid="activity-streak-summary"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-border/50 bg-background/40 px-2.5 py-1.5 text-[10.5px] font-mono tabular-nums shrink-0"
        >
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
            <span className="font-sans font-semibold text-text truncate max-w-[130px]">{series.strategyLabel}:</span>
            <span className="text-green font-semibold">Max {series.streaks.maxWinStreak}W</span>
            <span className="text-red font-semibold">Max {series.streaks.maxLossStreak}L</span>
            <span className="text-dim">Avg {series.streaks.avgWinStreak}W/{series.streaks.avgLossStreak}L</span>
            <span className={cn('font-semibold', series.streaks.currentStreak > 0 ? 'text-green' : series.streaks.currentStreak < 0 ? 'text-red' : 'text-dim')}>
              Now {fmtSignedStreak(series.streaks.currentStreak)}
            </span>
            {series.streaks.lossRuns3Plus > 0 && (
              <span className="text-amber">{series.streaks.lossRuns3Plus}× (3+L)</span>
            )}
          </div>
          {comparisonSeries?.streaks && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-purple min-w-0">
              <span className="font-sans font-semibold truncate max-w-[120px]">vs {comparisonSeries.strategyLabel}:</span>
              <span>Max {comparisonSeries.streaks.maxWinStreak}W/{comparisonSeries.streaks.maxLossStreak}L</span>
              <span className="opacity-85">Avg {comparisonSeries.streaks.avgWinStreak}W/{comparisonSeries.streaks.avgLossStreak}L</span>
              <span>Now {fmtSignedStreak(comparisonSeries.streaks.currentStreak)}</span>
            </div>
          )}
        </div>
      )}

      {/* Single-Line Inline Scrub Readout */}
      <div className="flex items-center justify-between gap-2 min-h-[18px] text-[10.5px] font-mono tabular-nums text-dim min-w-0 shrink-0">
        {activeBucket ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-text min-w-0">
            <span className="font-sans font-semibold">{activeBucket.label}</span>
            {showTrades && (
              <span className="text-accent font-bold">
                {activeBucket.count} tr (Cum {activeBucket.cumulative})
              </span>
            )}
            {showPnl && (
              <span className={activeBucket.cumPnl >= 0 ? 'text-green font-semibold' : 'text-red font-semibold'}>
                {fmtSignedUsd(activeBucket.cumPnl)}
              </span>
            )}
            {showWinRate && (
              <span className="text-cyan-400 font-semibold">
                WR {activeBucket.cumWinRate.toFixed(1)}%
              </span>
            )}
            {showStreaks && (
              <span className={activeBucket.streakVal > 0 ? 'text-green font-semibold' : activeBucket.streakVal < 0 ? 'text-red font-semibold' : 'text-dim'}>
                Streak {fmtSignedStreak(activeBucket.streakVal)}
              </span>
            )}
            {activeCompareBucket && comparisonSeries && (
              <span className="text-purple font-semibold">
                vs {comparisonSeries.strategyLabel}:{' '}
                {showTrades ? `${activeCompareBucket.count}tr` : ''}
                {showTrades && showPnl ? ' · ' : ''}
                {showPnl ? fmtSignedUsd(activeCompareBucket.cumPnl) : ''}
                {showStreaks ? `${showTrades || showPnl ? ' · ' : ''}${fmtSignedStreak(activeCompareBucket.streakVal)}` : ''}
              </span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-x-3 font-sans text-[10.5px] text-dim overflow-x-auto no-scrollbar min-w-0">
            {showTrades && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className="w-2 h-1.5 rounded-xs bg-accent/70 inline-block" aria-hidden="true" />
                {viewMode === 'cumulative' ? 'Cum trades' : `Trades/${series.bucketUnitLabel}`}
              </span>
            )}
            {showPnl && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className={cn('w-2.5 h-0.5 rounded-full inline-block', series.netPnl >= 0 ? 'bg-green' : 'bg-red')} aria-hidden="true" />
                PnL
              </span>
            )}
            {showWinRate && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className="w-2.5 h-0.5 rounded-full bg-cyan-400 inline-block" aria-hidden="true" />
                WR%
              </span>
            )}
            {showStreaks && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className="w-1.5 h-2 rounded-xs bg-green/80 inline-block" aria-hidden="true" />
                <span className="w-1.5 h-2 rounded-xs bg-red/80 inline-block" aria-hidden="true" />
                Win/Loss Streaks
              </span>
            )}
            {comparisonSeries && (
              <span className="inline-flex items-center gap-1 text-purple shrink-0">
                <span className="w-2.5 border-t border-dashed border-purple inline-block" aria-hidden="true" />
                {comparisonSeries.strategyLabel}
              </span>
            )}
            {showConfigMarkers && series.markers.length > 0 && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className="w-2.5 border-t border-dashed border-amber inline-block" aria-hidden="true" />
                Config ({series.markers.length})
              </span>
            )}
            <span className="text-[10px] text-dim/70 hidden sm:inline shrink-0 ml-auto">
              {isZoomed ? 'Drag to pan · Wheel/Pinch to zoom' : 'Pinch or scroll to zoom'}
            </span>
          </div>
        )}
      </div>

      {/* Minimal Pixel-Accurate SVG Canvas with Thin Separated Axes & Smooth Pan/Zoom */}
      {!hasAnyDataLayer ? (
        <div
          data-testid="activity-all-layers-hidden"
          className="rounded-xl border border-dashed border-border/60 bg-background/25 py-10 px-4 text-center text-xs text-dim"
        >
          All chart overlays are toggled off. Select <strong className="text-text">Trades</strong>,{' '}
          <strong className="text-text">PnL</strong>, <strong className="text-text">WR%</strong>, or{' '}
          <strong className="text-text">Streaks</strong> above to compare.
        </div>
      ) : (
        <div
          ref={chartBoxRef}
          data-testid="activity-svg-container"
          className={cn(
            'w-full max-w-full min-w-0 select-none',
            isFullscreen ? 'flex-1 min-h-[200px]' : '',
            isZoomed ? (isPanning ? 'cursor-grabbing touch-none' : 'cursor-grab touch-pan-y') : 'touch-pan-y'
          )}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <svg
            width={chartWidth}
            height={svgHeight}
            viewBox={`0 0 ${chartWidth} ${svgHeight}`}
            role="img"
            aria-label={`Trade count over time for ${series.strategyLabel}`}
            className="block w-full h-full overflow-visible"
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
          >
            <defs>
              <clipPath id={clipId}>
                <rect
                  x={padding.left}
                  y={padding.top - 2}
                  width={plotW}
                  height={fullPlotH + 4}
                />
              </clipPath>
              {showTrades && viewMode === 'cumulative' && (
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
                </linearGradient>
              )}
            </defs>

            {/* Razor-thin separated axis spines (strictly outside plot with breathing gap) */}
            {hasLeftAxis && (
              <line
                x1={padding.left - axisGap}
                y1={padding.top}
                x2={padding.left - axisGap}
                y2={padding.top + mainPlotH}
                stroke="currentColor"
                strokeOpacity={0.18}
                strokeWidth={0.75}
              />
            )}
            {hasRightAxis && (
              <line
                x1={padding.left + plotW + axisGap}
                y1={padding.top}
                x2={padding.left + plotW + axisGap}
                y2={padding.top + (hasMainSeries ? mainPlotH : fullPlotH)}
                stroke="currentColor"
                strokeOpacity={0.18}
                strokeWidth={0.75}
              />
            )}
            <line
              x1={padding.left}
              y1={padding.top + fullPlotH + 4}
              x2={padding.left + plotW}
              y2={padding.top + fullPlotH + 4}
              stroke="currentColor"
              strokeOpacity={0.16}
              strokeWidth={0.75}
            />

            {/* Faint Horizontal Gridlines & Ultra-Thin Left Y Ticks (Trades) */}
            {hasMainSeries &&
              geometry.yTicks.map((tick) => (
                <g key={`y-${tick.val}`}>
                  <line
                    x1={padding.left}
                    y1={tick.y}
                    x2={padding.left + plotW}
                    y2={tick.y}
                    stroke="currentColor"
                    strokeOpacity={tick.val === 0 ? 0.14 : 0.07}
                    strokeWidth={0.75}
                  />
                  {showTrades && (
                    <text
                      x={padding.left - axisGap - 4}
                      y={tick.y + 3}
                      textAnchor="end"
                      className="fill-dim text-[9px] font-mono tabular-nums"
                    >
                      {tick.label}
                    </text>
                  )}
                </g>
              ))}

            {/* Ultra-Thin Right Y-Axis Ticks (PnL $ / WR% / Streaks) */}
            {geometry.rightYTicks.map((tick, idx) => (
              <text
                key={`ry-${idx}`}
                x={padding.left + plotW + axisGap + 4}
                y={tick.y + 3}
                textAnchor="start"
                className="fill-dim text-[8.5px] font-mono tabular-nums"
              >
                {tick.label}
              </text>
            ))}

            {/* Clipped Plot Interior (guarantees zero bleed onto axes while panning/zooming) */}
            <g clipPath={`url(#${clipId})`}>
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
                  strokeWidth={0.85}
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
                          y={padding.top + mainPlotH - pt.barH}
                          width={geometry.barW}
                          height={pt.barH}
                          rx={Math.min(3, geometry.barW / 2)}
                          fill="var(--color-accent)"
                          fillOpacity={isActive ? 0.95 : showPnl || showWinRate ? 0.34 : 0.54}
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
                      strokeWidth={1.6}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {activeBucket && (
                      <circle
                        cx={activeBucket.cx}
                        cy={activeBucket.y}
                        r={3.2}
                        fill="var(--color-accent)"
                        stroke="var(--color-surface)"
                        strokeWidth={1.4}
                      />
                    )}
                  </g>
                )
              )}

              {/* Layer 2: Comparison Strategy Trades Overlay */}
              {showTrades && geometry.compareTradesPath && (
                <g data-testid="overlay-compare-trades-series">
                  <path
                    d={geometry.compareTradesPath}
                    fill="none"
                    stroke={COMPARE_COLOR}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {activeCompareBucket && (
                    <circle
                      cx={activeCompareBucket.cx}
                      cy={activeCompareBucket.y}
                      r={2.8}
                      fill={COMPARE_COLOR}
                      stroke="var(--color-surface)"
                      strokeWidth={1.2}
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
                    strokeWidth={1.65}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {activeBucket && (
                    <circle
                      cx={activeBucket.cx}
                      cy={activeBucket.yPnl}
                      r={3.2}
                      fill={pnlLineColor}
                      stroke="var(--color-surface)"
                      strokeWidth={1.4}
                    />
                  )}
                  {geometry.comparePnlPath && (
                    <path
                      d={geometry.comparePnlPath}
                      fill="none"
                      stroke={COMPARE_COLOR}
                      strokeWidth={1.3}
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
                    strokeWidth={1.45}
                    strokeOpacity={0.9}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {activeBucket && (
                    <circle
                      cx={activeBucket.cx}
                      cy={activeBucket.yWr}
                      r={2.8}
                      fill={WINRATE_COLOR}
                      stroke="var(--color-surface)"
                      strokeWidth={1.3}
                    />
                  )}
                </g>
              )}

              {/* Layer 5: Signed Win/Loss Streak Analysis Ribbon (Dedicated Non-Overlapping Sub-Lane) */}
              {showStreaks && (
                <g data-testid="overlay-streaks-series">
                  {hasMainSeries && (
                    <line
                      x1={padding.left}
                      y1={streakTop - streakLaneGap / 2}
                      x2={padding.left + plotW}
                      y2={streakTop - streakLaneGap / 2}
                      stroke="currentColor"
                      strokeOpacity={0.14}
                      strokeWidth={0.75}
                    />
                  )}
                  {/* Zero streak centerline */}
                  <line
                    x1={padding.left}
                    y1={streakMidY}
                    x2={padding.left + plotW}
                    y2={streakMidY}
                    stroke="currentColor"
                    strokeOpacity={0.2}
                    strokeDasharray="2 2"
                    strokeWidth={0.75}
                  />
                  {geometry.points.map((pt) => {
                    if (!pt.streakVal) return null;
                    const isWin = pt.streakVal > 0;
                    const topY = isWin ? pt.yStreak : streakMidY;
                    const h = Math.max(2, Math.abs(pt.yStreak - streakMidY));
                    const isActive = hoveredIdx === pt.index;
                    return (
                      <rect
                        key={`st-${pt.index}`}
                        x={pt.barX}
                        y={topY}
                        width={geometry.barW}
                        height={h}
                        rx={Math.min(2, geometry.barW / 2)}
                        fill={isWin ? STREAK_WIN_COLOR : STREAK_LOSS_COLOR}
                        fillOpacity={isActive ? 0.98 : 0.72}
                      />
                    );
                  })}
                  {geometry.compareStreakPath && (
                    <path
                      d={geometry.compareStreakPath}
                      fill="none"
                      stroke={COMPARE_COLOR}
                      strokeWidth={1.35}
                      strokeDasharray="3 2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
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
                  y2={padding.top + fullPlotH}
                  stroke="currentColor"
                  strokeOpacity={0.24}
                  strokeWidth={0.9}
                  pointerEvents="none"
                />
              )}
            </g>

            {/* Left mini streak scale label when Streaks sub-lane is visible alongside main series */}
            {showStreaks && hasMainSeries && hasLeftAxis && (
              <g pointerEvents="none">
                <text
                  x={padding.left - axisGap - 4}
                  y={streakTop + 7}
                  textAnchor="end"
                  className="fill-green text-[8px] font-mono tabular-nums opacity-85"
                >
                  +{geometry.safeMaxStreak}W
                </text>
                <text
                  x={padding.left - axisGap - 4}
                  y={streakTop + streakLaneH - 1}
                  textAnchor="end"
                  className="fill-red text-[8px] font-mono tabular-nums opacity-85"
                >
                  -{geometry.safeMaxStreak}L
                </text>
              </g>
            )}

            {/* Layer 6: Config-Change Vertical Dashed Lines & Top-Rail Markers */}
            {showConfigMarkers &&
              geometry.projectedMarkers.map((marker) => {
                const color = getMarkerColor(marker);
                const isSelected = selectedMarkerId === marker.id;
                const markerY = padding.top - 9;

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
                      handleSelectConfigMarker(marker);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectConfigMarker(marker);
                      }
                    }}
                  >
                    <rect
                      x={marker.x - 14}
                      y={0}
                      width={28}
                      height={padding.top + fullPlotH}
                      fill="transparent"
                    />
                    <line
                      x1={marker.x}
                      y1={padding.top - 3}
                      x2={marker.x}
                      y2={padding.top + fullPlotH}
                      stroke={color}
                      strokeWidth={isSelected ? 1.8 : 1.15}
                      strokeDasharray="3 3"
                      strokeOpacity={isSelected ? 1 : 0.8}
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
                        x={marker.x + 7}
                        y={markerY + 3}
                        className="fill-amber text-[9px] font-mono font-bold tabular-nums"
                      >
                        {marker.count}
                      </text>
                    )}
                  </g>
                );
              })}

            {/* Ultra-Thin Separated X-Axis Date Labels */}
            {geometry.xTicks.map((tick, idx) => (
              <text
                key={`x-${idx}`}
                x={tick.x}
                y={svgHeight - 4}
                textAnchor={tick.anchor}
                className="fill-dim text-[9px] font-mono tabular-nums"
              >
                {tick.label}
              </text>
            ))}
          </svg>
        </div>
      )}

      {/* Slim Pan Position Indicator Bar when zoomed in */}
      {isZoomed && (
        <div
          data-testid="activity-pan-bar"
          className="relative h-1.5 w-full rounded-full bg-background/70 border border-border/40 overflow-hidden shrink-0"
          aria-hidden="true"
        >
          <div
            className="absolute top-0 bottom-0 rounded-full bg-accent/65"
            style={{
              left: `${viewWindow[0] * 100}%`,
              width: `${Math.max(4, (viewWindow[1] - viewWindow[0]) * 100)}%`,
            }}
          />
        </div>
      )}

      {/* Fullscreen Always-Visible Config Changes Strip (tap any chip to inspect diff & pan to marker) */}
      {isFullscreen && showConfigMarkers && series.markers.length > 0 && (
        <div
          data-testid="activity-fullscreen-config-bar"
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1 border-t border-border/35 shrink-0"
        >
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-amber shrink-0 pr-1">
            <SlidersHorizontal size={11} />
            Config Changes ({series.totalMarkerEvents})
          </span>
          {series.markers.map((marker) => {
            const isSelected = selectedMarkerId === marker.id;
            const label =
              marker.count > 1
                ? `${marker.count} updates`
                : marker.events[0]?.summary || getEventBadgeLabel(marker.action);
            return (
              <button
                key={`fs-cfg-${marker.id}`}
                type="button"
                onClick={() => handleSelectConfigMarker(marker)}
                aria-pressed={isSelected}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2 py-1 min-h-[28px] rounded-lg border text-[10.5px] font-mono tabular-nums transition-colors cursor-pointer shrink-0 max-w-[240px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                  isSelected
                    ? 'bg-amber/15 border-amber text-text font-semibold'
                    : 'bg-background/60 border-border/60 text-dim hover:text-text hover:border-amber/50'
                )}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: getMarkerColor(marker) }}
                />
                <span className="shrink-0 text-amber/90">{marker.dateLabel}</span>
                <span className="font-sans truncate">{label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Pinned Minimal Config-Change Diff Inspector (appears when user taps a marker or fullscreen config chip) */}
      {selectedMarker && (
        <div
          data-testid="activity-marker-inspector"
          className="rounded-xl border border-amber/30 bg-background/75 p-2.5 sm:p-3 flex flex-col gap-2 min-w-0 shrink-0"
        >
          <div className="flex items-start justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <SlidersHorizontal size={13} className="text-amber shrink-0" />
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

          <div className={cn('flex flex-col gap-2 overflow-y-auto pr-0.5 min-w-0', isFullscreen ? 'max-h-[150px]' : 'max-h-[220px]')}>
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
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-[11px] min-w-0">
                    {ev.changes.slice(0, 8).map((c, idx) => (
                      <div
                        key={`${ev.id}-${c.field}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-surface/70 border border-border/40 px-2 py-1 min-w-0"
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
        className="fixed inset-0 z-[10125] w-screen h-[100dvh] bg-background/98 backdrop-blur-md p-1.5 sm:p-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] flex flex-col overflow-hidden"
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
