import React, { useId, useMemo, useState, useRef, useEffect, useCallback, Suspense } from 'react';
import { createPortal } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { motion, AnimatePresence } from 'framer-motion';
import { fmtUSD, solveSmoothing, pnlClass } from '../lib/theme';
import { extractTradeR, fmtR } from '../lib/analytics';
import { formatDuration } from '../lib/formatters';
import { cn, Tooltip } from '../components/ui/primitives';
import { MotionSegmentedPill, MOTION_EASE } from '../components/ui/SmoothMotion';
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon, X, List, Grid, Maximize2, Minimize2, Layers, ZoomIn, ZoomOut, RotateCcw, Flame, TrendingUp, TrendingDown, History, SlidersHorizontal, CandlestickChart, Loader2, FlaskConical, GitBranch } from 'lucide-react';
import { mapPromotionEventsToEquityCurve, clusterEquityCurveMarkers } from '../utils/promotionTimeline';
import { shouldIgnoreTapClick } from '../utils/tapGuard.js';
import {
  computeLinearYAxisTicks,
  computeDivergingYAxisScale,
  buildSeriesXAxisLayout,
  TOD_HOUR_GROUPS,
} from '../utils/chartAxes.js';
import { lazyWithRetry } from '../lib/lazy';
import { sessionAPI } from '../api/client';
import {
  DEFAULT_FILTER_WHAT_IF,
  isFilterWhatIfModified,
  extractWhatIfCapabilities,
  detectDrawdownForkPoints,
  computeFilterWhatIfSeries,
  buildMarketReplayOverlaySeries,
  parseConfigMarkerToWhatIf,
  buildMarketReplayDraftFromConfig,
  buildMarketReplayCacheSignature,
  WHAT_IF_SL_TYPES,
  WHAT_IF_TP_MODES,
} from '../utils/whatIfReplay';

const LazyTradeCandlestickChart = lazyWithRetry(() => import('./TradeCandlestickChart'));
const LazyWhatIfOverlayDrawer = lazyWithRetry(() => import('./WhatIfOverlayDrawer'));

const PINNED_TIMELINE_COLORS = ['#38bdf8', '#fbbf24', '#f472b6'];

function buildTimelineSnapshotName(mode, filterParams, marketDraft, forkPoint) {
  const parts = [];
  if (mode === 'market') {
    const sigCount = Array.isArray(marketDraft?.enabled_signals) ? marketDraft.enabled_signals.length : 0;
    parts.push(`Replay ${sigCount}sig`);
    if (marketDraft?.signal_logic) parts.push(String(marketDraft.signal_logic).toUpperCase());
    if (marketDraft?.sl_type && marketDraft.sl_type !== 'pct') {
      const slLbl = WHAT_IF_SL_TYPES.find((o) => o.id === marketDraft.sl_type)?.label;
      if (slLbl) parts.push(slLbl);
    }
    if (marketDraft?.tp_mode && marketDraft.tp_mode !== 'fixed') {
      const tpLbl = WHAT_IF_TP_MODES.find((o) => o.id === marketDraft.tp_mode)?.label;
      if (tpLbl) parts.push(tpLbl);
    } else if (Number.isFinite(Number(marketDraft?.tp_ratio))) {
      parts.push(`TP ${marketDraft.tp_ratio}R`);
    }
    if (marketDraft?.trailing_stop_enabled) parts.push('Trail');
  } else {
    if (filterParams?.signalLogic && filterParams.signalLogic !== 'actual') {
      parts.push(String(filterParams.signalLogic).toUpperCase());
    }
    if (filterParams?.entrySide && filterParams.entrySide !== 'actual') {
      parts.push(filterParams.entrySide);
    }
    if (filterParams?.tpCapR) parts.push(`TP ${filterParams.tpCapR}R`);
    if (filterParams?.slCapR) parts.push(`SL ${filterParams.slCapR}R`);
    if (filterParams?.breakevenTriggerR) parts.push(`BE ${filterParams.breakevenTriggerR}R`);
    if (filterParams?.minScore > 0) parts.push(`Score≥${filterParams.minScore}`);
    if (filterParams?.riskMultiplier && filterParams.riskMultiplier !== 1) parts.push(`${filterParams.riskMultiplier}x`);
    if (Array.isArray(filterParams?.requiredSignals) && filterParams.requiredSignals.length > 0) {
      parts.push(`+${filterParams.requiredSignals.length}req`);
    }
    if (Array.isArray(filterParams?.excludedSignals) && filterParams.excludedSignals.length > 0) {
      parts.push(`-${filterParams.excludedSignals.length}exc`);
    }
    if (parts.length === 0) parts.push('Filter Draft');
  }
  const suffix = forkPoint ? ` @#${(forkPoint.rawIndex ?? 0) + 1}` : '';
  return `${parts.slice(0, 3).join(' · ')}${suffix}`;
}

// Bounded 8-entry LRU cache for Market Replay responses (prevents redundant candle fetches)
const MARKET_REPLAY_LRU_CACHE = new Map();
const MAX_MARKET_REPLAY_CACHE = 8;

function getCachedMarketReplay(key) {
  if (!MARKET_REPLAY_LRU_CACHE.has(key)) return null;
  const val = MARKET_REPLAY_LRU_CACHE.get(key);
  MARKET_REPLAY_LRU_CACHE.delete(key);
  MARKET_REPLAY_LRU_CACHE.set(key, val);
  return val;
}

function setCachedMarketReplay(key, val) {
  if (MARKET_REPLAY_LRU_CACHE.has(key)) {
    MARKET_REPLAY_LRU_CACHE.delete(key);
  } else if (MARKET_REPLAY_LRU_CACHE.size >= MAX_MARKET_REPLAY_CACHE) {
    const oldestKey = MARKET_REPLAY_LRU_CACHE.keys().next().value;
    if (oldestKey !== undefined) MARKET_REPLAY_LRU_CACHE.delete(oldestKey);
  }
  MARKET_REPLAY_LRU_CACHE.set(key, val);
}

function buildMarketDraftFromConfig(cfg) {
  return buildMarketReplayDraftFromConfig(cfg);
}

export const EquityCurve = ({
  data = [],
  height = 180,
  colorDrawdown = false,
  hideAxes = false,
  configChanges = [],
  promotionEvents = [],
  activePromotionEventId = null,
  onSelectPromotionEvent = null,
  onJumpToTimeline = null,
  avgR = null,
  totalR = null,
  rCount = 0,
  totalTrades = null,
  showTradeCount = true,
}) => {
  const gradientId = useId().replace(/:/g, '')
  const glowId = `${gradientId}-glow`
  const containerRef = useRef(null);
  const plotRef = useRef(null);
  const [hoverData, setHoverData] = useState(null);
  const [hoveredMarkerId, setHoveredMarkerId] = useState(null);
  const [showPromoMarkers, setShowPromoMarkers] = useState(true);
  const [showConfigMarkers, setShowConfigMarkers] = useState(true);
  const [metricMode, setMetricMode] = useState('pnl'); // 'pnl' | 'r'

  const hasRData = useMemo(() => {
    if (!Array.isArray(data) || data.length < 2) return false;
    for (let i = 0; i < data.length; i++) {
      const d = data[i];
      if (d && typeof d.cumR === 'number' && Number.isFinite(d.cumR) && (d.cumR !== 0 || (typeof d.r === 'number' && Number.isFinite(d.r)))) {
        return true;
      }
    }
    return false;
  }, [data]);

  const effectiveMode = metricMode === 'r' && hasRData ? 'r' : 'pnl';

  // BOLT OPTIMIZATION: Fused Single-Pass Downsampling, Extreme Tracking & Peak Path Generation
  // Consolidates downsampling, valid PnL filtering, scalar min/max tracking, cumulative trade count mapping,
  // and SVG peak/drawdown/trades path construction into fused single-pass loops, eliminating intermediate arrays
  // and redundant peak array iterations.
  const { points, viewMin, viewMax, viewRange, maxCumTrades, tradesPathD, tradesAreaD, peakPathD, drawdownPathD } = useMemo(() => {
    const safeData = Array.isArray(data) ? data : [];
    const len = safeData.length;
    if (len < 2) {
      return {
        points: [],
        viewMin: 0,
        viewMax: 0.1,
        viewRange: 0.1,
        maxCumTrades: 0,
        tradesPathD: '',
        tradesAreaD: '',
        peakPathD: '',
        drawdownPathD: '',
      };
    }

    const isRMode = effectiveMode === 'r';
    const getVal = (pt) => (isRMode ? (typeof pt.cumR === 'number' && Number.isFinite(pt.cumR) ? pt.cumR : 0) : pt.pnl);
    const hasExplicitTotalTrades = typeof totalTrades === 'number' && Number.isFinite(totalTrades) && totalTrades > 0;
    const resolveCumTrades = (pt, origIdx) => {
      if (typeof pt.cumTrades === 'number' && Number.isFinite(pt.cumTrades)) return Math.max(0, Math.round(pt.cumTrades));
      if (typeof pt.tradesCount === 'number' && Number.isFinite(pt.tradesCount)) return Math.max(0, Math.round(pt.tradesCount));
      if (typeof pt.tradeCount === 'number' && Number.isFinite(pt.tradeCount)) return Math.max(0, Math.round(pt.tradeCount));
      if (hasExplicitTotalTrades) {
        if (totalTrades === len) return origIdx + 1;
        return Math.max(1, Math.round(((origIdx + 1) / len) * totalTrades));
      }
      return origIdx + 1;
    };

    const threshold = 100;
    const factor = len > threshold ? Math.floor(len / threshold) : 1;
    const downsampled = [];
    const downsampledCumTrades = [];
    let min = 0;
    let max = 0.1;
    let maxTradesSeen = hasExplicitTotalTrades ? Math.round(totalTrades) : 0;

    for (let i = 0; i < len; i += factor) {
      const d = safeData[i];
      if (d && typeof d.pnl === 'number' && !Number.isNaN(d.pnl)) {
        const val = getVal(d);
        const ct = resolveCumTrades(d, i);
        downsampled.push(d);
        downsampledCumTrades.push(ct);
        if (val < min) min = val;
        if (val > max) max = val;
        if (ct > maxTradesSeen) maxTradesSeen = ct;
      }
    }

    // Always include the last valid point if step skipped it
    const lastPoint = safeData[len - 1];
    if (lastPoint && typeof lastPoint.pnl === 'number' && !Number.isNaN(lastPoint.pnl)) {
      if (downsampled.length === 0 || downsampled[downsampled.length - 1] !== lastPoint) {
        const val = getVal(lastPoint);
        const ct = resolveCumTrades(lastPoint, len - 1);
        downsampled.push(lastPoint);
        downsampledCumTrades.push(ct);
        if (val < min) min = val;
        if (val > max) max = val;
        if (ct > maxTradesSeen) maxTradesSeen = ct;
      }
    }

    const dsLen = downsampled.length;
    if (dsLen < 2) {
      return {
        points: [],
        viewMin: 0,
        viewMax: 0.1,
        viewRange: 0.1,
        maxCumTrades: 0,
        tradesPathD: '',
        tradesAreaD: '',
        peakPathD: '',
        drawdownPathD: '',
      };
    }

    const range = max - min;
    const padding = range * 0.15; // Slightly more padding
    const vMin = min - padding;
    const vMax = max + padding;
    const vRange = vMax - vMin;
    const safeMaxTrades = Math.max(1, maxTradesSeen);

    const pts = new Array(dsLen);
    let peakD = '';
    let peakRevD = '';
    let eqD = '';
    let tPathD = '';
    let currentMinY = Infinity;

    for (let i = 0; i < dsLen; i++) {
      const d = downsampled[i];
      const val = getVal(d);
      const x = (i / (dsLen - 1)) * 100;
      const y = 100 - ((val - vMin) / vRange) * 100;
      const cumTrades = downsampledCumTrades[i];
      // Map cumulative trades cleanly from y=97 (0 trades) to y=20 (max trades)
      const tradesY = 97 - (Math.min(cumTrades, safeMaxTrades) / safeMaxTrades) * 77;
      const cumRVal = typeof d.cumR === 'number' && Number.isFinite(d.cumR) ? d.cumR : null;
      const tradeRVal = typeof d.r === 'number' && Number.isFinite(d.r) ? d.r : null;
      pts[i] = {
        x,
        y,
        tradesY,
        cumTrades,
        pnl: d.pnl,
        cumR: cumRVal,
        r: tradeRVal,
        val,
        ts: d.ts,
        configChange: d.configChange,
      };

      // Inverted Y: max value corresponds to minimum Y coordinate
      if (y < currentMinY) {
        currentMinY = y;
      }

      if (i === 0) {
        peakD = `M ${x} ${currentMinY}`;
        peakRevD = ` L ${x} ${currentMinY}`;
        eqD = `M ${x} ${y}`;
        tPathD = `M ${x} ${tradesY}`;
      } else {
        peakD += ` L ${x} ${currentMinY}`;
        peakRevD = ` L ${x} ${currentMinY}` + peakRevD;
        eqD += ` L ${x} ${y}`;
        tPathD += ` L ${x} ${tradesY}`;
      }
    }

    const ddPathD = `${eqD}${peakRevD} Z`;
    const tAreaD = maxTradesSeen > 0 ? `${tPathD} L 100 97 L 0 97 Z` : '';

    return {
      points: pts,
      viewMin: vMin,
      viewMax: vMax,
      viewRange: vRange,
      maxCumTrades: maxTradesSeen,
      tradesPathD: maxTradesSeen > 0 ? tPathD : '',
      tradesAreaD: tAreaD,
      peakPathD: peakD,
      drawdownPathD: ddPathD
    };
  }, [data, effectiveMode, totalTrades]);

  // Derived list of config change markers on timeline
  const changeMarkers = useMemo(() => {
    if (!points || points.length < 2) return [];
    const markers = [];

    // 1) Markers embedded in points
    points.forEach(p => {
      if (p.configChange) {
        markers.push({
          x: p.x,
          y: p.y,
          ts: p.ts,
          label: p.configChange.label || 'Config Updated',
          diffs: Array.isArray(p.configChange.diffs) ? p.configChange.diffs : [p.configChange.message || 'Strategy config updated']
        });
      }
    });

    // 2) External configChanges array matched by timestamp
    if (Array.isArray(configChanges) && configChanges.length > 0) {
      const minTs = points[0].ts || 0;
      const maxTs = points[points.length - 1].ts || Date.now();
      const tsRange = Math.max(1, maxTs - minTs);

      configChanges.forEach(cc => {
        if (cc && cc.ts) {
          const clampedTs = Math.max(minTs, Math.min(maxTs, cc.ts));
          const x = ((clampedTs - minTs) / tsRange) * 100;
          markers.push({
            x,
            y: 50,
            ts: cc.ts,
            label: cc.label || 'Config Updated',
            diffs: Array.isArray(cc.diffs) ? cc.diffs : [cc.message || 'Strategy parameters updated']
          });
        }
      });
    }

    return markers;
  }, [points, configChanges]);

  // O(M log P) interpolated lifecycle markers (promotions, demotions & config edits) + epoch highlight spans
  const allMappedMarkers = useMemo(() => {
    if (hideAxes || !Array.isArray(promotionEvents) || promotionEvents.length === 0 || points.length < 2) {
      return [];
    }
    return mapPromotionEventsToEquityCurve(points, promotionEvents);
  }, [points, promotionEvents, hideAxes]);

  const promotionMarkerCounts = useMemo(() => {
    let promotes = 0;
    let demotes = 0;
    let configs = 0;
    for (let i = 0; i < allMappedMarkers.length; i++) {
      const a = allMappedMarkers[i].action;
      if (a === 'demote') demotes += 1;
      else if (a === 'config_change') configs += 1;
      else promotes += 1;
    }
    return { total: allMappedMarkers.length, promotes, demotes, configs };
  }, [allMappedMarkers]);

  const promotionMarkers = useMemo(() => {
    if (hideAxes || allMappedMarkers.length === 0) return [];
    return allMappedMarkers.filter((m) =>
      m.action === 'config_change' ? showConfigMarkers : showPromoMarkers
    );
  }, [allMappedMarkers, showPromoMarkers, showConfigMarkers, hideAxes]);

  // O(M) single-pass anti-overlap clustering for closely spaced chart markers
  const clusteredMarkers = useMemo(() => {
    return clusterEquityCurveMarkers(promotionMarkers, 2.6);
  }, [promotionMarkers]);

  const focusedMarker = useMemo(() => {
    if (promotionMarkers.length === 0) return null;
    if (hoveredMarkerId) {
      return promotionMarkers.find((m) => m.id === hoveredMarkerId) || null;
    }
    if (activePromotionEventId) {
      return promotionMarkers.find((m) => m.id === activePromotionEventId) || null;
    }
    return null;
  }, [promotionMarkers, hoveredMarkerId, activePromotionEventId]);

  const focusedCluster = useMemo(() => {
    if (!focusedMarker) return null;
    return (
      clusteredMarkers.find(
        (c) => c.isCluster && c.items.some((item) => item.id === focusedMarker.id)
      ) || null
    );
  }, [clusteredMarkers, focusedMarker]);

  const pathD = useMemo(() => solveSmoothing(points), [points]);

  const zeroY = useMemo(() => {
    return 100 - ((0 - viewMin) / viewRange) * 100;
  }, [viewMin, viewRange]);

  const areaAboveD = points.length >= 2 ? `${pathD} L 100 ${zeroY} L 0 ${zeroY} Z` : '';
  const areaBelowD = points.length >= 2 ? `${pathD} L 100 ${zeroY} L 0 ${zeroY} Z` : '';

  const handleInteraction = (clientX) => {
    const targetEl = plotRef.current || containerRef.current;
    if (!targetEl || points.length < 2) return;
    const rect = targetEl.getBoundingClientRect();
    const xPct = Math.max(0, Math.min(100, ((clientX - rect.left) / Math.max(1, rect.width)) * 100));

    // Find closest point
    let closest = points[0];
    let minDiff = Math.abs(points[0].x - xPct);

    for (const p of points) {
      const diff = Math.abs(p.x - xPct);
      if (diff < minDiff) {
        minDiff = diff;
        closest = p;
      }
    }

    setHoverData({ ...closest, clientX: clientX, clientY: rect.top + (closest.y * rect.height / 100) });
  };

  const handleMouseMove = (e) => handleInteraction(e.clientX);
  const handleTouchMove = (e) => {
    if (e.touches && e.touches[0]) {
      handleInteraction(e.touches[0].clientX);
    }
  };

  const handleMouseLeave = () => setHoverData(null);

  const safeData = Array.isArray(data) ? data : [];
  const lastDatum = safeData[safeData.length - 1];
  const currentPnl = lastDatum?.pnl ?? 0;
  const currentCumR = typeof totalR === 'number' && Number.isFinite(totalR)
    ? totalR
    : (typeof lastDatum?.cumR === 'number' && Number.isFinite(lastDatum.cumR) ? lastDatum.cumR : null);
  const displayAvgR = typeof avgR === 'number' && Number.isFinite(avgR) && (rCount > 0 || avgR !== 0)
    ? avgR
    : (hasRData && currentCumR !== null && safeData.length > 0 ? currentCumR / safeData.length : null);
  const activePrimaryVal = effectiveMode === 'r'
    ? (hoverData ? (hoverData.cumR ?? 0) : (currentCumR ?? 0))
    : (hoverData ? hoverData.pnl : currentPnl);
  const fmtPrimary = (v) => (effectiveMode === 'r' ? fmtR(v, 2) : fmtUSD(v));
  const showTradesOverlay = !hideAxes && showTradeCount && maxCumTrades > 0 && Boolean(tradesPathD);
  const activeCumTrades = hoverData ? (hoverData.cumTrades ?? 0) : maxCumTrades;

  const dateRangeLabel = useMemo(() => {
    if (points.length < 2) return '';
    const firstTs = points[0]?.ts;
    const lastTs = points[points.length - 1]?.ts;
    if (!firstTs || !lastTs) return '';
    const fmt = (ts) => {
      const d = new Date(ts);
      return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    };
    const startStr = fmt(firstTs);
    const endStr = fmt(lastTs);
    if (!startStr || !endStr) return '';
    return startStr === endStr ? startStr : `${startStr} – ${endStr}`;
  }, [points]);

  const equityYAxis = useMemo(
    () =>
      hideAxes
        ? { step: 1, ticks: [] }
        : computeLinearYAxisTicks({
            min: viewMin,
            max: viewMax,
            unit: effectiveMode === 'r' ? 'r' : 'usd',
            signed: true,
            targetSteps: 3,
          }),
    [hideAxes, viewMin, viewMax, effectiveMode]
  );

  const equityXAxis = useMemo(
    () => (hideAxes ? { axisUnit: 'Day', ticks: [], groups: [] } : buildSeriesXAxisLayout(points, { maxTicks: 5 })),
    [hideAxes, points]
  );

  // Fixed overhead when header + grouped axes are visible: 80px header + 12px mb-3 + 8px mt-2 + 38px X-axis = 138px
  const reservedTotalHeight = hideAxes ? undefined : `${height + 138}px`;

  if (safeData.length < 2) {
    return (
      <div
        className={cn(
          "flex flex-col items-center justify-center bg-surface/20 border border-border/40 rounded-2xl border-dashed w-full [contain:layout_style]",
          hideAxes ? "h-full" : ""
        )}
        style={hideAxes ? undefined : { height: reservedTotalHeight }}
      >
        <span className="text-[10px] text-dim font-bold uppercase tracking-widest">Insufficient Trade Data</span>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={cn("relative group cursor-crosshair select-none touch-pan-y w-full [contain:layout_style]", hideAxes ? "h-full" : "h-auto")}
      role="img"
      aria-label={`${effectiveMode === 'r' ? 'Cumulative R-multiple' : 'Cumulative profit and loss'} chart, latest value ${fmtPrimary(activePrimaryVal)}${maxCumTrades > 0 ? `, ${maxCumTrades} cumulative trades` : ''}.`}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onTouchMove={handleTouchMove}
      onTouchStart={handleTouchMove}
      onTouchEnd={handleMouseLeave}
    >
      {/* Header Info - Strictly fixed-height non-wrapping rows to guarantee 0px CLS during hover/scrub or mode switch */}
      {!hideAxes && (
        <div className="flex items-start justify-between gap-3 mb-3 min-h-[80px]">
          <div className="flex flex-col flex-1 min-w-0">
            <span className="h-[16px] leading-[16px] text-[10px] text-dim font-bold uppercase tracking-widest truncate">
              {effectiveMode === 'r' ? 'Cumulative R' : 'Cumulative P&L'}
            </span>
            <div className="h-[28px] leading-[28px] flex items-baseline overflow-hidden">
              <span className={cn("text-xl sm:text-2xl font-bold font-mono tracking-tighter tabular-nums whitespace-nowrap truncate", activePrimaryVal >= 0 ? "text-green" : "text-red")}>
                {fmtPrimary(activePrimaryVal)}
              </span>
            </div>
            <div className="h-[18px] leading-[18px] flex items-center gap-1.5 overflow-hidden text-[11px] font-mono tabular-nums font-semibold whitespace-nowrap">
              {hasRData && (
                <span className="text-dim truncate">
                  {hoverData ? (
                    effectiveMode === 'r' ? (
                      <>
                        {fmtUSD(hoverData.pnl)}
                        {hoverData.r !== null && (
                          <span className={cn("ml-1", hoverData.r >= 0 ? "text-green/90" : "text-red/90")}>
                            ({fmtR(hoverData.r, 2)})
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className={cn((hoverData.cumR ?? 0) >= 0 ? "text-green/90" : "text-red/90")}>
                          {fmtR(hoverData.cumR ?? 0, 2)}
                        </span>
                        {hoverData.r !== null && (
                          <span className="ml-1 text-dim">({fmtR(hoverData.r, 2)})</span>
                        )}
                      </>
                    )
                  ) : (
                    <>
                      {displayAvgR !== null && (
                        <span className={cn(displayAvgR >= 0 ? "text-green/90" : "text-red/90")}>
                          Avg {fmtR(displayAvgR, 2)}
                        </span>
                      )}
                      {effectiveMode === 'r' ? (
                        <span className="ml-1 text-dim">· {fmtUSD(currentPnl)}</span>
                      ) : (
                        currentCumR !== null && (
                          <span className="ml-1 text-dim">· {fmtR(currentCumR, 1)}</span>
                        )
                      )}
                    </>
                  )}
                </span>
              )}
              {showTradesOverlay && (
                <span
                  data-testid="equity-header-cum-trades"
                  className="inline-flex items-center gap-1 text-accent shrink-0"
                >
                  {hasRData && <span className="text-dim/50" aria-hidden="true">·</span>}
                  <span>
                    {hoverData ? `${activeCumTrades} / ${maxCumTrades}T` : `${maxCumTrades} trades`}
                  </span>
                </span>
              )}
            </div>
            <div className="h-[16px] leading-[16px] mt-0.5 overflow-hidden">
              <span className="text-[9.5px] text-dim font-mono uppercase tabular-nums truncate block">
                {hoverData?.ts
                  ? new Date(hoverData.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                  : (dateRangeLabel || '\u00A0')}
              </span>
            </div>
          </div>

          {/* High/Low Markers + Metric Mode Switch ($ / R) + Optional Promotion Markers Toggle */}
          <div className="flex flex-col items-end justify-start gap-1 shrink-0 min-h-[80px]">
            {hasRData && (
              <div
                className="h-[24px] inline-flex items-center bg-surface/60 border border-border/40 rounded-lg p-0.5 text-[10px] font-mono"
                onClick={(e) => e.stopPropagation()}
                onMouseMove={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  data-testid="equity-mode-pnl"
                  aria-pressed={effectiveMode === 'pnl'}
                  onClick={(e) => { e.stopPropagation(); setMetricMode('pnl'); }}
                  className={cn(
                    "px-1.5 py-0.5 rounded font-bold transition-colors cursor-pointer leading-none",
                    effectiveMode === 'pnl' ? "bg-accent/20 text-accent" : "text-dim hover:text-text"
                  )}
                >
                  $
                </button>
                <button
                  type="button"
                  data-testid="equity-mode-r"
                  aria-pressed={effectiveMode === 'r'}
                  onClick={(e) => { e.stopPropagation(); setMetricMode('r'); }}
                  className={cn(
                    "px-1.5 py-0.5 rounded font-bold transition-colors cursor-pointer leading-none",
                    effectiveMode === 'r' ? "bg-accent/20 text-accent" : "text-dim hover:text-text"
                  )}
                >
                  R
                </button>
              </div>
            )}
            <div className="h-[18px] leading-[18px] flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-[9px] text-dim font-bold uppercase tracking-tight">High</span>
              <span className="text-[11px] text-text font-bold font-mono tabular-nums">{fmtPrimary(viewMax)}</span>
            </div>
            <div className="h-[18px] leading-[18px] flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-[9px] text-dim font-bold uppercase tracking-tight">Low</span>
              <span className="text-[11px] text-text font-bold font-mono tabular-nums">{fmtPrimary(viewMin)}</span>
            </div>
            {promotionMarkerCounts.total > 0 && (
              <div className="flex items-center gap-1 mt-0.5 flex-wrap justify-end">
                {(promotionMarkerCounts.promotes > 0 || promotionMarkerCounts.demotes > 0) && (
                  <button
                    type="button"
                    data-testid="toggle-equity-promo-markers"
                    aria-pressed={showPromoMarkers}
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowPromoMarkers((prev) => !prev);
                    }}
                    className={cn(
                      'px-2 py-0.5 rounded-md border text-[10px] font-mono tabular-nums font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                      showPromoMarkers
                        ? 'border-accent/35 bg-accent/10 text-text'
                        : 'border-border/50 bg-background/40 text-dim hover:text-text'
                    )}
                  >
                    <span className="text-green">{promotionMarkerCounts.promotes}↑</span>
                    <span className="text-amber">{promotionMarkerCounts.demotes}↓</span>
                    <span className="font-sans text-dim">{showPromoMarkers ? 'On' : 'Off'}</span>
                  </button>
                )}
                {promotionMarkerCounts.configs > 0 && (
                  <button
                    type="button"
                    data-testid="toggle-equity-config-markers"
                    aria-pressed={showConfigMarkers}
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowConfigMarkers((prev) => !prev);
                    }}
                    className={cn(
                      'px-2 py-0.5 rounded-md border text-[10px] font-mono tabular-nums font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                      showConfigMarkers
                        ? 'border-accent/40 bg-accent/12 text-accent'
                        : 'border-border/50 bg-background/40 text-dim hover:text-text'
                    )}
                  >
                    <SlidersHorizontal size={9} className="shrink-0" />
                    <span>{promotionMarkerCounts.configs}</span>
                    <span className="font-sans text-dim">{showConfigMarkers ? 'On' : 'Off'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className={cn("flex items-stretch min-w-0 w-full", hideAxes ? "h-full" : "gap-1.5 sm:gap-2 mt-2")}>
        {!hideAxes && equityYAxis.ticks.length > 0 && (
          <div
            data-testid="equity-y-axis"
            aria-hidden="true"
            className="relative w-[48px] sm:w-[54px] shrink-0 font-mono tabular-nums text-[9.5px] sm:text-[10px] leading-none"
            style={{ height: `${height}px` }}
          >
            {equityYAxis.ticks.map((tick, tIdx) => (
              <span
                key={`eq-y-${tick.value}-${tIdx}`}
                style={{ top: `${tick.pctFromTop}%` }}
                className={cn(
                  'absolute right-0 whitespace-nowrap text-right pr-0.5',
                  tick.pctFromTop <= 6
                    ? 'translate-y-0'
                    : tick.pctFromTop >= 94
                      ? '-translate-y-full'
                      : '-translate-y-1/2',
                  tick.isZero ? 'text-text/90 font-semibold' : 'text-dim/85 font-medium',
                )}
              >
                {tick.label}
              </span>
            ))}
          </div>
        )}

      <div
        ref={plotRef}
        className={cn("relative flex-1 min-w-0 [contain:layout_paint]", hideAxes ? "h-full mt-0" : "")}
        style={hideAxes ? undefined : { height: `${height}px` }}
      >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="w-full h-full overflow-hidden block"
      >
        <defs>
          <linearGradient id={`${gradientId}-area-above`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-green)" stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--color-green)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${gradientId}-area-below`} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="var(--color-red)" stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--color-red)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${gradientId}-trades-area`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
          </linearGradient>

          <clipPath id={`${gradientId}-clip-above`}>
            <rect x="0" y="0" width="100" height={zeroY} />
          </clipPath>
          <clipPath id={`${gradientId}-clip-below`}>
            <rect x="0" y={zeroY} width="100" height={100 - zeroY} />
          </clipPath>

          <filter id={glowId}>
            <feGaussianBlur stdDeviation="0.15" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>
        </defs>

        {/* Grid Lines aligned to Y-Axis ticks (or minimal guides when hideAxes) */}
        {!hideAxes && equityYAxis.ticks.length > 0 ? (
          equityYAxis.ticks.map((tick, tIdx) => (
            <line
              key={`eq-grid-${tick.value}-${tIdx}`}
              x1="0"
              y1={tick.pctFromTop}
              x2="100"
              y2={tick.pctFromTop}
              stroke="currentColor"
              className={tick.isZero ? 'text-border/75' : 'text-border/30'}
              strokeWidth={tick.isZero ? '0.9' : '0.7'}
              strokeDasharray={tick.isZero ? undefined : '2.5,2.5'}
              vectorEffect="non-scaling-stroke"
            />
          ))
        ) : (
          <>
            <line x1="0" y1="25" x2="100" y2="25" stroke="currentColor" className="text-border/5" strokeWidth="0.1" />
            <line x1="0" y1="50" x2="100" y2="50" stroke="currentColor" className="text-border/5" strokeWidth="0.1" />
            <line x1="0" y1="75" x2="100" y2="75" stroke="currentColor" className="text-border/5" strokeWidth="0.1" />
          </>
        )}

        {/* Zero Baseline fallback if 0 wasn't emitted in ticks */}
        {!hideAxes && !equityYAxis.ticks.some((t) => t.isZero) && zeroY > 0 && zeroY < 100 && (
          <line x1="0" y1={zeroY} x2="100" y2={zeroY} stroke="currentColor" className="text-border/55" strokeWidth="0.8" strokeDasharray="2,2" vectorEffect="non-scaling-stroke" />
        )}

        {/* Drawdown Shading */}
        <path d={drawdownPathD} fill="var(--color-red)" fillOpacity="0.05" />

        {/* Peak Watermark */}
        {!hideAxes && (
           <path d={peakPathD} fill="none" stroke="var(--color-accent)" strokeWidth="0.1" strokeDasharray="1,2" opacity="0.2" />
        )}

        {/* Cumulative Number of Trades Secondary Overlay (0 -> maxCumTrades) */}
        {showTradesOverlay && (
          <g data-testid="equity-cum-trades-layer">
            <path d={tradesAreaD} fill={`url(#${gradientId}-trades-area)`} />
            <path
              data-testid="equity-cum-trades-path"
              d={tradesPathD}
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth="1.25"
              strokeDasharray="3 3"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.72"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        )}

        {/* Areas */}
        <path d={areaAboveD} fill={`url(#${gradientId}-area-above)`} clipPath={`url(#${gradientId}-clip-above)`} />
        <path d={areaBelowD} fill={`url(#${gradientId}-area-below)`} clipPath={`url(#${gradientId}-clip-below)`} />

        {/* Main Line - Positive */}
        <path
          d={pathD}
          fill="none"
          stroke="var(--color-green)"
          strokeWidth="0.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          clipPath={`url(#${gradientId}-clip-above)`}
          filter={`url(#${glowId})`}
        />

        {/* Main Line - Negative */}
        <path
          d={pathD}
          fill="none"
          stroke="var(--color-red)"
          strokeWidth="0.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          clipPath={`url(#${gradientId}-clip-below)`}
          filter={`url(#${glowId})`}
        />

        {/* Active Epoch Highlight Band (exact start -> next change span) */}
        {focusedMarker && (
          <rect
            x={focusedMarker.x}
            y="0"
            width={Math.max(0.6, focusedMarker.endX - focusedMarker.x)}
            height="100"
            fill={
              focusedMarker.action === 'demote'
                ? 'var(--color-amber)'
                : focusedMarker.action === 'config_change'
                  ? 'var(--color-accent)'
                  : 'var(--color-green)'
            }
            fillOpacity="0.1"
          />
        )}

        {/* Lifecycle Event Vertical Hairline Guides */}
        {promotionMarkers.map((marker) => {
          const isFocused = focusedMarker?.id === marker.id;
          const strokeColor =
            marker.action === 'demote'
              ? 'var(--color-amber)'
              : marker.action === 'config_change'
                ? 'var(--color-accent)'
                : 'var(--color-green)';
          return (
            <line
              key={`promo-line-${marker.id}`}
              x1={marker.x}
              y1="0"
              x2={marker.x}
              y2="100"
              stroke={strokeColor}
              strokeWidth={isFocused ? '1.25' : '0.8'}
              strokeDasharray={isFocused ? undefined : '2,2'}
              opacity={isFocused ? 0.85 : 0.4}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}

        {/* Config Change Timeline Markers */}
        {changeMarkers.map((marker, i) => (
          <g key={`cfg-marker-${i}`} className="cursor-pointer">
            <line
              x1={marker.x} y1="0" x2={marker.x} y2="100"
              stroke="var(--color-amber)" strokeWidth="0.3" strokeDasharray="1.5,1.5" opacity="0.7"
            />
            <circle cx={marker.x} cy={marker.y || 50} r="2" fill="var(--color-amber)"  vectorEffect="non-scaling-stroke" />
          </g>
        ))}

        {/* Interaction Crosshair */}
        {hoverData && (
          <g>
            <line
              x1={hoverData.x} y1="0" x2={hoverData.x} y2="100"
              stroke="var(--color-accent)" strokeWidth="0.2" strokeDasharray="1,2" className="opacity-40"
            />
            <circle
              cx={hoverData.x}
              cy={hoverData.y}
              r="1.2"
              fill="var(--color-accent)"
              filter={`url(#${glowId})`}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        )}

        {/* Current Value Dot (if not hovering) - Trend Matching Color */}
        {!hoverData && points.length > 0 && (
          <circle
            cx={points[points.length-1].x}
            cy={points[points.length-1].y}
            r="1"
            fill={(points[points.length-1].val ?? points[points.length-1].pnl) >= 0 ? "var(--color-green)" : "var(--color-red)"}
            filter={`url(#${glowId})`}
          />
        )}
      </svg>

      {/* Non-distorted HTML overlay for Cumulative Trades dot & in-chart readout (0px CLS) */}
      {showTradesOverlay && (
        <div className="absolute inset-0 pointer-events-none overflow-hidden">
          {/* Active or Terminal Dot on the Cumulative Trades Trace */}
          {(() => {
            const activePt = hoverData || points[points.length - 1];
            if (!activePt || typeof activePt.tradesY !== 'number') return null;
            return (
              <span
                style={{
                  left: `${activePt.x}%`,
                  top: `${activePt.tradesY}%`,
                  transform: 'translate(-50%, -50%)',
                }}
                className={cn(
                  "absolute rounded-full border border-background bg-accent",
                  hoverData ? "w-2 h-2" : "w-1.5 h-1.5 opacity-85"
                )}
              />
            );
          })()}

          {/* Compact In-Chart Cumulative Trades Legend / Live Counter */}
          <div
            data-testid="equity-cum-trades-badge"
            className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-surface/85 border border-border/50 text-[10px] font-mono tabular-nums text-dim"
          >
            <span className="w-3 border-t border-dashed border-accent shrink-0" aria-hidden="true" />
            <span className="font-sans text-[9.5px] font-medium text-dim">Cum Trades</span>
            <strong className="text-accent font-semibold">
              {hoverData ? `${activeCumTrades} / ${maxCumTrades}` : maxCumTrades}
            </strong>
          </div>
        </div>
      )}

      {/* Non-distorted HTML interactive pin markers (compositor-only, clustered to prevent overlap) */}
      {clusteredMarkers.length > 0 && (
        <div
          data-testid="equity-promo-markers-layer"
          className="absolute inset-0 pointer-events-none"
        >
          {clusteredMarkers.map((cluster) => {
            if (cluster.isCluster) {
              const containsFocused = Boolean(
                focusedMarker && cluster.items.some((item) => item.id === focusedMarker.id)
              );
              const containsSelected = Boolean(
                activePromotionEventId && cluster.items.some((item) => item.id === activePromotionEventId)
              );
              const targetMarker =
                cluster.items.find((item) => item.id === activePromotionEventId) || cluster.primary;
              return (
                <button
                  key={cluster.id}
                  type="button"
                  data-testid={`equity-cluster-marker-${cluster.count}`}
                  aria-label={`${cluster.count} strategy events near ${cluster.primary.timestampParts.dateTimeLabel}. Click to inspect each change.`}
                  aria-pressed={containsSelected}
                  style={{
                    left: `${cluster.x}%`,
                    top: `${cluster.y}%`,
                    transform: `translate(-50%, -50%) scale(${containsFocused ? 1.15 : 1})`,
                  }}
                  onMouseEnter={() => setHoveredMarkerId(targetMarker.id)}
                  onMouseLeave={() => setHoveredMarkerId(null)}
                  onFocus={() => setHoveredMarkerId(targetMarker.id)}
                  onBlur={() => setHoveredMarkerId(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (typeof onSelectPromotionEvent === 'function') {
                      if (containsSelected) {
                        const idx = cluster.items.findIndex((item) => item.id === activePromotionEventId);
                        const nextItem = cluster.items[(idx + 1) % cluster.items.length];
                        onSelectPromotionEvent(nextItem.id);
                      } else {
                        onSelectPromotionEvent(cluster.primary.id);
                      }
                    }
                  }}
                  className={cn(
                    'pointer-events-auto absolute min-w-[22px] h-[22px] px-1 rounded-full border font-mono tabular-nums text-[10px] font-bold flex items-center justify-center transition-transform duration-150 cursor-pointer shadow-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    containsFocused
                      ? 'bg-accent text-white border-accent z-20'
                      : 'bg-surface/95 text-accent border-accent/75 hover:bg-accent hover:text-white z-10'
                  )}
                >
                  {cluster.count}
                </button>
              );
            }

            const marker = cluster.primary;
            const isDemote = marker.action === 'demote';
            const isConfig = marker.action === 'config_change';
            const isFocused = focusedMarker?.id === marker.id;
            const isSelected = activePromotionEventId === marker.id;
            const ariaDesc = isConfig
              ? `Config Edit ${marker.strategyLabel} (${marker.diffSummary}) on ${marker.timestampParts.dateTimeLabel}`
              : `${isDemote ? 'Demoted 0.5×' : 'Promoted 2×'} ${marker.strategyLabel} (${marker.riskStepLabel}) on ${marker.timestampParts.dateTimeLabel}`;

            return (
              <button
                key={`promo-pin-${marker.id}`}
                type="button"
                data-testid={`equity-promo-marker-${marker.id}`}
                aria-label={ariaDesc}
                aria-pressed={isSelected}
                style={{
                  left: `${marker.x}%`,
                  top: `${marker.y}%`,
                  transform: `translate(-50%, -50%) scale(${isFocused ? 1.18 : 1})`,
                }}
                onMouseEnter={() => setHoveredMarkerId(marker.id)}
                onMouseLeave={() => setHoveredMarkerId(null)}
                onFocus={() => setHoveredMarkerId(marker.id)}
                onBlur={() => setHoveredMarkerId(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (typeof onSelectPromotionEvent === 'function') {
                    onSelectPromotionEvent(isSelected ? null : marker.id);
                  }
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (typeof onJumpToTimeline === 'function') {
                    onJumpToTimeline(marker.id);
                  }
                }}
                className={cn(
                  'pointer-events-auto absolute w-5 h-5 rounded-full border flex items-center justify-center transition-transform duration-150 cursor-pointer shadow-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                  isConfig
                    ? isFocused
                      ? 'bg-accent text-white border-accent z-20'
                      : 'bg-surface/95 text-accent border-accent/75 hover:bg-accent hover:text-white z-10'
                    : isDemote
                      ? isFocused
                        ? 'bg-amber text-black border-amber z-20'
                        : 'bg-surface/95 text-amber border-amber/75 hover:bg-amber hover:text-black z-10'
                      : isFocused
                        ? 'bg-green text-black border-green z-20'
                        : 'bg-surface/95 text-green border-green/75 hover:bg-green hover:text-black z-10'
                )}
              >
                {isConfig ? (
                  <SlidersHorizontal size={10} strokeWidth={2.4} />
                ) : isDemote ? (
                  <TrendingDown size={10} strokeWidth={2.5} />
                ) : (
                  <TrendingUp size={10} strokeWidth={2.5} />
                )}
              </button>
            );
          })}
        </div>
      )}
      </div>
      </div>

      {/* Two-Tier Grouped X-Axis for EquityCurve */}
      {!hideAxes && equityXAxis.ticks.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-0.5 min-w-0" data-testid="equity-x-axis">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="w-[48px] sm:w-[54px] shrink-0 text-right pr-0.5 font-mono text-[9.5px] font-semibold text-dim/75 tracking-tight">
              {equityXAxis.axisUnit}
            </span>
            <div className="relative flex-1 min-w-0 h-[15px] font-mono tabular-nums text-[9.5px] sm:text-[10px] text-dim font-medium leading-none">
              {equityXAxis.ticks.map((tick) => (
                <span
                  key={tick.key}
                  style={{ left: `${tick.xPct}%` }}
                  className={cn(
                    'absolute top-0.5 whitespace-nowrap',
                    tick.align === 'start'
                      ? 'translate-x-0'
                      : tick.align === 'end'
                        ? '-translate-x-full'
                        : '-translate-x-1/2',
                  )}
                >
                  {tick.label}
                </span>
              ))}
            </div>
          </div>

          {equityXAxis.groups.length > 0 && (
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0" data-testid="equity-x-axis-groups">
              <span className="w-[48px] sm:w-[54px] shrink-0" aria-hidden="true" />
              <div className="relative flex-1 min-w-0 h-[17px]">
                {equityXAxis.groups.map((grp, gIdx) => (
                  <div
                    key={grp.key}
                    style={{ left: `${grp.startPct}%`, width: `${grp.widthPct}%` }}
                    className={cn(
                      'absolute top-0 bottom-0 border-t border-border/40 pt-0.5 px-0.5 flex items-center justify-center overflow-hidden',
                      gIdx > 0 && 'border-l border-border/45',
                    )}
                  >
                    <span className="font-mono text-[9.5px] font-medium text-dim/80 tracking-tight leading-tight truncate">
                      {grp.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Zero-CLS Pre-Reserved Marker Inspection Strip (rendered whenever any lifecycle markers exist & enabled) */}
      {!hideAxes && promotionMarkerCounts.total > 0 && (showPromoMarkers || showConfigMarkers) && (
        <div
          data-testid="equity-promo-inspector"
          className="mt-3 pt-2.5 border-t border-border/35 min-h-[36px] flex flex-col gap-2 text-[11px] font-mono tabular-nums"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            {focusedMarker ? (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center gap-y-1 sm:gap-x-1.5 sm:flex-wrap min-w-0">
                  <div className="flex items-center gap-x-1.5 flex-wrap min-w-0">
                    <span
                      className={cn(
                        'font-sans font-semibold whitespace-nowrap',
                        focusedMarker.action === 'config_change'
                          ? 'text-accent'
                          : focusedMarker.action === 'demote'
                            ? 'text-amber'
                            : 'text-green'
                      )}
                    >
                      {focusedMarker.action === 'config_change'
                        ? `Config Edit${focusedMarker.editCount > 1 ? ` ×${focusedMarker.editCount}` : ''}`
                        : focusedMarker.action === 'demote'
                          ? 'Demoted 0.5×'
                          : 'Promoted 2×'}
                    </span>
                    <span aria-hidden="true" className="text-dim/40">·</span>
                    <span className="font-sans font-bold text-text break-words sm:truncate sm:max-w-[220px]">
                      {focusedMarker.strategyLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap min-w-0 text-[10.5px] sm:text-[11px]">
                    <span aria-hidden="true" className="text-dim/40 hidden sm:inline">·</span>
                    {focusedMarker.action === 'config_change' ? (
                      <span className="text-text break-words sm:truncate sm:max-w-[340px]">
                        {focusedMarker.diffSummary}
                      </span>
                    ) : (
                      <>
                        <span className="text-text">{focusedMarker.riskStepLabel}</span>
                        <span className="text-dim">({focusedMarker.capStepLabel} cap)</span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-dim/40">·</span>
                    <span className="text-dim">{focusedMarker.timestampParts.dateTimeLabel}</span>
                    <span aria-hidden="true" className="text-dim/40">·</span>
                    <span className="text-text">
                      {focusedMarker.isCurrentTier ? 'Active' : 'Held'} {focusedMarker.durationLabel}
                    </span>
                    <span aria-hidden="true" className="text-dim/40">·</span>
                    <span className={cn('font-semibold', pnlClass(focusedMarker.curvePnl))}>
                      Eq {fmtUSD(focusedMarker.curvePnl)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 font-sans">
                  {typeof onJumpToTimeline === 'function' && (
                    <button
                      type="button"
                      data-testid="equity-jump-to-timeline-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToTimeline(focusedMarker.id);
                      }}
                      className="min-h-[34px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded-lg sm:rounded-md border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 text-[11px] sm:text-[10.5px] font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                    >
                      <History size={11} />
                      <span>Timeline</span>
                    </button>
                  )}
                  {activePromotionEventId === focusedMarker.id && typeof onSelectPromotionEvent === 'function' && (
                    <button
                      type="button"
                      aria-label="Clear selected chart marker"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectPromotionEvent(null);
                      }}
                      className="min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 p-1.5 sm:p-1 rounded-lg sm:rounded-md inline-flex items-center justify-center text-dim hover:text-text hover:bg-white/5 transition-colors cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </>
            ) : (
              <span className="font-sans text-dim text-[11px] leading-snug">
                {[
                  promotionMarkerCounts.promotes > 0
                    ? `${promotionMarkerCounts.promotes} promotion${promotionMarkerCounts.promotes === 1 ? '' : 's'}`
                    : null,
                  promotionMarkerCounts.demotes > 0
                    ? `${promotionMarkerCounts.demotes} demotion${promotionMarkerCounts.demotes === 1 ? '' : 's'}`
                    : null,
                  promotionMarkerCounts.configs > 0
                    ? `${promotionMarkerCounts.configs} config edit${promotionMarkerCounts.configs === 1 ? '' : 's'}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}{' '}
                on curve — tap or hover any marker to inspect epoch span
              </span>
            )}
          </div>

          {/* Cluster event selector strip when inspecting an overlapped cluster pin */}
          {focusedCluster && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1.5 border-t border-border/25">
              <span className="font-sans text-[10px] text-dim">Cluster ({focusedCluster.count}):</span>
              {focusedCluster.items.map((item) => {
                const isActive = focusedMarker?.id === item.id;
                const labelText =
                  item.action === 'config_change'
                    ? `Config · ${item.timestampParts.shortDateLabel}`
                    : item.action === 'demote'
                      ? `0.5× · ${item.timestampParts.shortDateLabel}`
                      : `2× · ${item.timestampParts.shortDateLabel}`;
                return (
                  <button
                    key={`cluster-chip-${item.id}`}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (typeof onSelectPromotionEvent === 'function') {
                        onSelectPromotionEvent(item.id);
                      } else {
                        setHoveredMarkerId(item.id);
                      }
                    }}
                    className={cn(
                      'min-h-[32px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded-lg sm:rounded-md border text-[10.5px] sm:text-[10px] font-mono transition-colors cursor-pointer',
                      isActive
                        ? 'border-accent/50 bg-accent/15 text-text font-semibold'
                        : 'border-border/45 bg-background/40 text-dim hover:text-text'
                    )}
                  >
                    {labelText}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const StrategyCalendarPnL = ({ trades = [], strategyFilter = 'ALL', sessionFilter = 'ALL', strategyConfig = null }) => {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewMode, setViewMode] = useState('GRID'); // 'GRID' | 'LIST'
  const [selectedDayDetail, setSelectedDayDetail] = useState(null);
  const [chartTradeKey, setChartTradeKey] = useState(null);

  const handlePrevMonth = () => {
    setCurrentDate(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  };

  const handleNextMonth = () => {
    setCurrentDate(prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  };

  // Filter trades by strategy and session
  const filteredTrades = useMemo(() => {
    if (!Array.isArray(trades)) return [];
    return trades.filter((t) => {
      if (!t || t.status === 'OPEN' || !t.exit_ts) return false;
      if (sessionFilter !== 'ALL' && t.sessionId !== sessionFilter) return false;
      if (strategyFilter !== 'ALL') {
        const label = t.strategy_label || 'Momentum Strategy';
        if (label !== strategyFilter) return false;
      }
      return true;
    });
  }, [trades, strategyFilter, sessionFilter]);

  // Aggregate daily stats: Map key 'YYYY-MM-DD' => { pnl, wins, losses, count, trades }
  const dailyStatsMap = useMemo(() => {
    const map = new Map();
    const len = filteredTrades.length;
    for (let i = 0; i < len; i++) {
      const t = filteredTrades[i];
      const d = new Date(t.exit_ts);
      if (isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      let entry = map.get(key);
      if (!entry) {
        entry = { pnl: 0, wins: 0, losses: 0, count: 0, trades: [] };
        map.set(key, entry);
      }
      const pnl = Number(t.pnl || 0);
      entry.pnl += pnl;
      entry.count += 1;
      entry.trades.push(t);
      if (pnl > 0) entry.wins += 1;
      else if (pnl < 0) entry.losses += 1;
    }
    return map;
  }, [filteredTrades]);

  // Calendar Grid metadata
  const { daysInMonth, startDayOfWeek, monthLabel, year, mNum } = useMemo(() => {
    const y = currentDate.getFullYear();
    const m = currentDate.getMonth();
    const firstDay = new Date(y, m, 1);
    const lastDay = new Date(y, m + 1, 0);

    return {
      daysInMonth: lastDay.getDate(),
      startDayOfWeek: firstDay.getDay(),
      monthLabel: currentDate.toLocaleString('default', { month: 'long' }),
      year: y,
      mNum: m + 1
    };
  }, [currentDate]);

  // Monthly aggregated totals
  const monthlySummary = useMemo(() => {
    let monthlyPnl = 0;
    let monthlyWins = 0;
    let monthlyTrades = 0;

    dailyStatsMap.forEach((stats, key) => {
      const [yStr, mStr] = key.split('-');
      if (Number(yStr) === year && Number(mStr) === mNum) {
        monthlyPnl += stats.pnl;
        monthlyWins += stats.wins;
        monthlyTrades += stats.count;
      }
    });

    const winRate = monthlyTrades > 0 ? (monthlyWins / monthlyTrades) * 100 : 0;
    return { monthlyPnl, monthlyWins, monthlyTrades, winRate };
  }, [dailyStatsMap, year, mNum]);

  // Active Month Days List for Agenda View
  const monthActiveDaysList = useMemo(() => {
    const list = [];
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const key = `${year}-${String(mNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const stats = dailyStatsMap.get(key);
      if (stats && stats.count > 0) {
        list.push({ key, dayNum, ...stats });
      }
    }
    return list;
  }, [daysInMonth, year, mNum, dailyStatsMap]);

  const daysOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  return (
    <div className="flex flex-col gap-3.5 sm:gap-4 bg-surface/30 border border-border/60 rounded-2xl p-3.5 sm:p-6 relative shadow-md shadow-black/20" role="region" aria-label="Strategy calendar profit and loss breakdown">
      {/* Header controls & monthly totals */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4 border-b border-border/20 pb-3.5 sm:pb-4">
        <div className="flex items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent shrink-0">
              <CalendarIcon size={16} />
            </div>
            <div className="min-w-0">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-sm sm:text-base font-black text-text uppercase tracking-tight">{monthLabel} {year}</span>
                <span className="text-[10px] text-dim font-bold uppercase tracking-wider font-mono tabular-nums">({monthlySummary.monthlyTrades} Trades)</span>
              </div>
              <p className="text-[10px] text-dim/80 font-medium truncate">Daily PnL breakdown filtered by strategy &amp; session</p>
            </div>
          </div>

          {/* Mobile Month Navigation right-aligned beside month title */}
          <div className="flex sm:hidden items-center gap-1 bg-background/50 border border-border/40 p-1 rounded-xl shrink-0">
            <button
              type="button"
              onClick={handlePrevMonth}
              aria-label="Previous Month"
              className="hover:bg-surface text-dim hover:text-text rounded-lg transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer min-h-[38px] min-w-[38px] flex items-center justify-center"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              onClick={handleNextMonth}
              aria-label="Next Month"
              className="hover:bg-surface text-dim hover:text-text rounded-lg transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer min-h-[38px] min-w-[38px] flex items-center justify-center"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-3 w-full lg:w-auto flex-wrap">
          <div className="flex items-center gap-3 font-mono tabular-nums">
            <div className="flex flex-col items-start sm:items-end">
              <span className="text-[9px] font-sans text-dim/70 font-bold uppercase tracking-wider">Monthly P&amp;L</span>
              <span className={cn("text-sm sm:text-lg font-black tracking-tight", monthlySummary.monthlyPnl >= 0 ? "text-green" : "text-red")}>
                {fmtUSD(monthlySummary.monthlyPnl)}
              </span>
            </div>
            <div className="flex flex-col items-start sm:items-end pl-3 border-l border-border/30">
              <span className="text-[9px] font-sans text-dim/70 font-bold uppercase tracking-wider">Win Rate</span>
              <span className="text-sm sm:text-lg font-black text-text">
                {monthlySummary.winRate.toFixed(0)}%
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* View Toggle (Grid / Agenda) */}
            <div className="flex items-center bg-background/60 border border-border/40 p-0.5 rounded-xl" role="tablist" aria-label="Strategy calendar view mode selection">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'GRID'}
                aria-controls="strategy-calendar-view-container"
                onClick={() => setViewMode('GRID')}
                aria-label="Grid View"
                title="Calendar Grid View"
                className={cn(
                  "relative overflow-hidden min-h-[36px] sm:min-h-[30px] px-2.5 sm:px-2 py-1.5 rounded-lg transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center gap-1 text-[10px] font-bold uppercase",
                  viewMode === 'GRID' ? "text-white" : "text-dim hover:text-text"
                )}
              >
                {viewMode === 'GRID' && (
                  <MotionSegmentedPill layoutId="analytics-calendar-view-mode" className="rounded-lg bg-accent shadow-sm z-0" />
                )}
                <span className="relative z-10 flex items-center gap-1">
                  <Grid size={13} />
                  <span>Grid</span>
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'LIST'}
                aria-controls="strategy-calendar-view-container"
                onClick={() => setViewMode('LIST')}
                aria-label="Agenda View"
                title="Daily Agenda List View"
                className={cn(
                  "relative overflow-hidden min-h-[36px] sm:min-h-[30px] px-2.5 sm:px-2 py-1.5 rounded-lg transition-colors duration-200 ease-[var(--ease-out-expo)] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer flex items-center gap-1 text-[10px] font-bold uppercase",
                  viewMode === 'LIST' ? "text-white" : "text-dim hover:text-text"
                )}
              >
                {viewMode === 'LIST' && (
                  <MotionSegmentedPill layoutId="analytics-calendar-view-mode" className="rounded-lg bg-accent shadow-sm z-0" />
                )}
                <span className="relative z-10 flex items-center gap-1">
                  <List size={13} />
                  <span>Agenda</span>
                </span>
              </button>
            </div>

            {/* Desktop Month Navigation */}
            <div className="hidden sm:flex items-center gap-1 bg-background/50 border border-border/40 p-1 rounded-xl">
              <button
                type="button"
                onClick={handlePrevMonth}
                aria-label="Previous Month"
                className="p-1.5 hover:bg-surface text-dim hover:text-text rounded-lg transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer min-h-[32px] min-w-[32px] flex items-center justify-center"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                onClick={handleNextMonth}
                aria-label="Next Month"
                className="p-1.5 hover:bg-surface text-dim hover:text-text rounded-lg transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer min-h-[32px] min-w-[32px] flex items-center justify-center"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main Calendar Render (Grid vs. Agenda) — initial={false} prevents mount CLS */}
      <motion.div
        key={viewMode}
        id="strategy-calendar-view-container"
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: MOTION_EASE.outExpo }}
      >
          {viewMode === 'GRID' ? (
            <div className="grid grid-cols-7 gap-1 sm:gap-2">
              {daysOfWeek.map((day) => (
                <div key={day} className="text-center text-[9px] text-dim font-bold uppercase tracking-wider py-1 truncate">
                  {day}
                </div>
              ))}

              {/* Empty cells before month start */}
              {Array.from({ length: startDayOfWeek }).map((_, i) => (
                <div key={`empty-${i}`} className="min-h-[54px] sm:min-h-[72px] rounded-xl bg-surface/10 border border-border/10 opacity-30" />
              ))}

              {/* Days of month */}
              {Array.from({ length: daysInMonth }).map((_, i) => {
                const dayNum = i + 1;
                const key = `${year}-${String(mNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                const stats = dailyStatsMap.get(key);
                const hasTrades = stats && stats.count > 0;
                const isProfitable = hasTrades && stats.pnl >= 0;

                const tooltipContent = hasTrades
                  ? `${key}: PnL ${fmtUSD(stats.pnl)}, ${stats.wins}W / ${stats.losses}L (${stats.count} total trades). Tap for details.`
                  : `${key}: No trades recorded`;

                return (
                  <Tooltip key={key} content={tooltipContent}>
                    <button
                      type="button"
                      tabIndex={0}
                      onClick={(e) => {
                        if (shouldIgnoreTapClick(e)) return;
                        if (hasTrades) {
                          setSelectedDayDetail({ dateKey: key, dayNum, ...stats });
                        }
                      }}
                      aria-label={tooltipContent}
                      className={cn(
                        "min-h-[54px] sm:min-h-[72px] p-1 sm:p-2 rounded-xl border flex flex-col justify-between transition-[transform,background-color,border-color] duration-150 ease-[var(--ease-out-expo)] relative group cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none overflow-hidden text-left w-full touch-manipulation",
                        hasTrades
                          ? isProfitable
                            ? "bg-green/10 border-green/30 hover:border-green/60 hover:scale-[1.02] sm:active:scale-95"
                            : "bg-red/10 border-red/30 hover:border-red/60 hover:scale-[1.02] sm:active:scale-95"
                          : "bg-surface/20 border-border/20 hover:border-border/40"
                      )}
                    >
                      <div className="flex items-center justify-between gap-0.5 w-full min-w-0">
                        <span className="text-[10px] sm:text-[11px] font-mono tabular-nums font-bold text-dim group-hover:text-text shrink-0">{dayNum}</span>
                        {hasTrades && (
                          <>
                            <span className="sm:hidden text-[8.5px] font-mono tabular-nums font-semibold text-dim/90 shrink-0">
                              {stats.count}t
                            </span>
                            <span className="hidden sm:inline-block text-[7.5px] font-black uppercase font-mono tabular-nums px-1 py-0.2 rounded bg-background/60 border border-border/20 text-dim truncate">
                              {stats.wins}W/{stats.losses}L
                            </span>
                          </>
                        )}
                      </div>

                      {hasTrades ? (
                        <div className="flex flex-col items-end w-full min-w-0 mt-1">
                          <span className={cn("text-[9.5px] sm:text-xs font-black font-mono tabular-nums tracking-tight truncate w-full text-right leading-tight", isProfitable ? "text-green" : "text-red")}>
                            {Math.abs(stats.pnl) >= 1000
                              ? `${stats.pnl >= 0 ? '+' : '-'}$${(Math.abs(stats.pnl) / 1000).toFixed(1)}k`
                              : fmtUSD(stats.pnl)}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center w-full my-auto">
                          <span className="w-1 h-1 rounded-full bg-dim/20" />
                        </div>
                      )}
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          ) : (
            /* Agenda List View for Small Viewports & Accessibility */
            <div className="flex flex-col gap-2">
              {monthActiveDaysList.length === 0 ? (
                <div className="p-8 text-center text-dim font-mono text-[10px] uppercase tracking-widest border border-dashed border-border/30 rounded-xl">
                  No Trades Recorded in {monthLabel} {year}
                </div>
              ) : (
                monthActiveDaysList.map((day) => {
                  const isProfitable = day.pnl >= 0;
                  const winRate = day.count > 0 ? ((day.wins / day.count) * 100).toFixed(0) : 0;

                  return (
                    <button
                      key={day.key}
                      type="button"
                      onClick={(e) => {
                        if (shouldIgnoreTapClick(e)) return;
                        setSelectedDayDetail({ dateKey: day.key, ...day });
                      }}
                      className="w-full min-h-[60px] text-left p-3 rounded-xl bg-surface/40 hover:bg-surface border border-border/30 hover:border-accent/40 transition-[background-color,border-color] duration-150 flex items-center justify-between gap-3 group focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer touch-manipulation"
                      aria-label={`${day.key}: ${fmtUSD(day.pnl)}, ${day.wins} Wins, ${day.losses} Losses (${winRate}% Win Rate). Tap for full trade details.`}
                    >
                      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                        <div className={cn(
                          "w-10 h-10 rounded-xl flex flex-col items-center justify-center font-mono tabular-nums shrink-0 border",
                          isProfitable ? "bg-green/10 border-green/30 text-green" : "bg-red/10 border-red/30 text-red"
                        )}>
                          <span className="text-[9px] uppercase font-bold text-dim">{monthLabel.substring(0, 3)}</span>
                          <span className="text-sm font-black leading-none">{day.dayNum}</span>
                        </div>

                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-black font-mono tabular-nums text-text uppercase">{day.key}</span>
                            <span className="text-[9.5px] bg-background border border-border/30 font-bold px-1.5 py-0.5 rounded text-dim font-mono tabular-nums">
                              {day.wins}W / {day.losses}L ({winRate}%)
                            </span>
                          </div>
                          <span className="text-[10px] text-dim/80 font-medium">
                            {day.count} {day.count === 1 ? 'Trade' : 'Trades'} executed
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                        <div className="flex flex-col items-end font-mono tabular-nums">
                          <span className={cn("text-xs sm:text-sm font-black tracking-tight", isProfitable ? "text-green" : "text-red")}>
                            {fmtUSD(day.pnl)}
                          </span>
                          <span className="text-[9px] font-sans text-dim uppercase tracking-wider font-bold">Daily PnL</span>
                        </div>
                        <ChevronRight size={16} className="text-dim group-hover:text-accent group-hover:translate-x-0.5 transition-[transform,color] duration-150" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
      </motion.div>

      {/* Daily Detail Interactive Modal — Portaled via Radix Dialog.Portal to escape ancestor transform / contain:layout */}
      <Dialog.Root
        open={Boolean(selectedDayDetail)}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedDayDetail(null);
            setChartTradeKey(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[10120] bg-black/75 backdrop-blur-sm" />
          <Dialog.Content
            data-testid="calendar-day-detail-modal"
            className={cn(
              'fixed bottom-0 top-auto left-0 right-0 sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:-translate-y-1/2 z-[10130] w-full sm:w-[calc(100%-2rem)] max-h-[92dvh] sm:max-h-[88dvh] outline-none transition-[max-width] duration-200',
              chartTradeKey ? 'sm:max-w-2xl' : 'sm:max-w-lg'
            )}
          >
            {selectedDayDetail && (
              <div className="bg-surface border-t sm:border border-border/70 rounded-t-3xl sm:rounded-2xl p-3.5 sm:p-5 pb-[calc(1rem+env(safe-area-inset-bottom))] w-full max-h-[92dvh] sm:max-h-[88dvh] flex flex-col gap-2.5 sm:gap-3.5 shadow-2xl overflow-hidden">
                {/* Modal Header */}
                <div className="flex items-start justify-between gap-3 border-b border-border/30 pb-3 shrink-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border',
                        selectedDayDetail.pnl >= 0
                          ? 'bg-green/10 border-green/30 text-green'
                          : 'bg-red/10 border-red/30 text-red'
                      )}
                    >
                      <CalendarIcon size={16} />
                    </div>
                    <div className="flex flex-col min-w-0">
                      <Dialog.Title className="text-sm sm:text-base font-bold text-text font-mono tabular-nums tracking-tight truncate">
                        {selectedDayDetail.dateKey || selectedDayDetail.key} Details
                      </Dialog.Title>
                      <Dialog.Description className="text-[11px] text-dim font-mono tabular-nums">
                        {selectedDayDetail.count} {selectedDayDetail.count === 1 ? 'trade' : 'trades'} closed
                      </Dialog.Description>
                    </div>
                  </div>

                  <Dialog.Close asChild>
                    <button
                      type="button"
                      onClick={() => setChartTradeKey(null)}
                      aria-label="Close daily details"
                      className="p-2 sm:p-1.5 rounded-lg bg-background/50 border border-border/45 text-dim hover:text-text hover:bg-background transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center shrink-0"
                    >
                      <X size={16} />
                    </button>
                  </Dialog.Close>
                </div>

                {/* Summary Stat Grid */}
                <div className="grid grid-cols-3 divide-x divide-border/35 bg-background/50 py-2.5 rounded-xl border border-border/40 shrink-0 font-mono tabular-nums">
                  <div className="flex flex-col items-center justify-center text-center px-2">
                    <span className="font-sans text-[10px] text-dim font-medium">Daily P&amp;L</span>
                    <span
                      className={cn(
                        'text-xs sm:text-sm font-bold mt-0.5',
                        selectedDayDetail.pnl >= 0 ? 'text-green' : 'text-red'
                      )}
                    >
                      {selectedDayDetail.pnl > 0 ? `+${fmtUSD(selectedDayDetail.pnl)}` : fmtUSD(selectedDayDetail.pnl)}
                    </span>
                  </div>
                  <div className="flex flex-col items-center justify-center text-center px-2">
                    <span className="font-sans text-[10px] text-dim font-medium">Wins / Losses</span>
                    <span className="text-xs sm:text-sm font-bold text-text mt-0.5">
                      {selectedDayDetail.wins}W / {selectedDayDetail.losses}L
                    </span>
                  </div>
                  <div className="flex flex-col items-center justify-center text-center px-2">
                    <span className="font-sans text-[10px] text-dim font-medium">Win Rate</span>
                    <span className="text-xs sm:text-sm font-bold text-accent mt-0.5">
                      {selectedDayDetail.count > 0
                        ? ((selectedDayDetail.wins / selectedDayDetail.count) * 100).toFixed(0)
                        : 0}
                      %
                    </span>
                  </div>
                </div>

                {/* Daily Executed Trades List */}
                <div className="flex flex-col gap-2 overflow-y-auto min-h-0 flex-1 pr-1 overscroll-contain">
                  <span className="text-[10px] text-dim font-semibold uppercase tracking-wider shrink-0">
                    Executed Trades
                  </span>
                  {!selectedDayDetail.trades || selectedDayDetail.trades.length === 0 ? (
                    <div className="p-4 text-center text-dim font-mono text-[11px] shrink-0">
                      No trade items recorded
                    </div>
                  ) : (
                    selectedDayDetail.trades.map((t, idx) => {
                      const rowKey = String(t.id || `trade-${idx}`);
                      const isChartOpen = chartTradeKey === rowKey;
                      const pnl = Number(t.pnl || 0);
                      const dirRaw = String(t.direction || t.side || '').toUpperCase();
                      const isLong = dirRaw === 'LONG' || dirRaw === 'BUY';
                      const exitTimeStr = t.exit_ts
                        ? new Date(t.exit_ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        : '';

                      return (
                        <div
                          key={rowKey}
                          className="rounded-xl bg-background/55 border border-border/35 overflow-hidden shrink-0"
                        >
                          <div className="p-2.5 flex items-center justify-between gap-2.5 text-xs font-mono tabular-nums">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={cn(
                                  'text-[10px] font-bold uppercase shrink-0',
                                  isLong ? 'text-green' : 'text-red'
                                )}
                              >
                                {isLong ? 'LONG' : 'SHORT'}
                              </span>
                              <div className="flex flex-col min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-bold text-text truncate uppercase">{t.symbol}</span>
                                  {t.is_knife && (
                                    <span className="text-[9px] text-red font-bold uppercase shrink-0">
                                      · KNIFE
                                    </span>
                                  )}
                                </div>
                                <span className="text-[10px] text-dim font-sans truncate">
                                  {exitTimeStr}
                                  {t.exit_reason ? ` · ${t.exit_reason}` : ''}
                                  {t.strategy_label ? ` · ${t.strategy_label}` : ''}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <div className="flex flex-col items-end">
                                <span className={cn('font-bold text-xs', pnl >= 0 ? 'text-green' : 'text-red')}>
                                  {pnl > 0 ? `+${fmtUSD(pnl)}` : fmtUSD(pnl)}
                                </span>
                                {t.entry_price && t.exit_price && (
                                  <span className="text-[10px] text-dim/75">
                                    ${t.entry_price} → ${t.exit_price}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setChartTradeKey(isChartOpen ? null : rowKey)}
                                aria-expanded={isChartOpen}
                                title={isChartOpen ? 'Hide chart' : `Open ${t.symbol} candlestick chart`}
                                className={cn(
                                  'p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0',
                                  isChartOpen
                                    ? 'bg-[#f0b90b]/15 border-[#f0b90b]/45 text-[#f0b90b]'
                                    : 'bg-surface/70 border-border/45 text-dim hover:text-text hover:border-border'
                                )}
                              >
                                <CandlestickChart size={13} />
                              </button>
                            </div>
                          </div>
                          {isChartOpen && t.symbol && (
                            <div className="p-2 pt-0 border-t border-border/25">
                              <Suspense
                                fallback={
                                  <div className="rounded-lg bg-[#0b0e11] h-[240px] flex items-center justify-center gap-2 text-xs font-mono text-dim">
                                    <Loader2 size={13} className="animate-spin text-accent" />
                                    <span>Loading {t.symbol} chart…</span>
                                  </div>
                                }
                              >
                                <LazyTradeCandlestickChart
                                  symbol={t.symbol}
                                  trade={t}
                                  strategyConfig={strategyConfig || t.strategy_config}
                                  contextLabel="Closed Trade"
                                  defaultHeight={240}
                                  onClose={() => setChartTradeKey(null)}
                                />
                              </Suspense>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
};

export const RrOptimizationChart = ({ data = [], recommendedRr = 0 }) => {
  const safeData = Array.isArray(data) ? data : [];
  const containerRef = useRef(null);
  const [hoverData, setHoverData] = useState(null);
  const [hoverPos, setHoverDataPos] = useState(null);

  // BOLT OPTIMIZATION: Fused Single-Pass Calculation for RrOptimizationChart
  // Eliminates safeData.map, Math.max(...) array spreading, and secondary pointsPF map allocation
  const { maxPF, rangePF, pointsPF } = useMemo(() => {
    const len = safeData.length;
    if (len < 2) return { maxPF: 1, rangePF: 1, pointsPF: [] };
    let max = 1;
    for (let i = 0; i < len; i++) {
      if (safeData[i].profitFactor > max) max = safeData[i].profitFactor;
    }

    const range = max; // min is 0
    const pts = new Array(len);
    for (let i = 0; i < len; i++) {
      const d = safeData[i];
      const x = (i / (len - 1)) * 100;
      const y = 100 - ((d.profitFactor) / (range || 1)) * 100;
      pts[i] = { x, y, ...d };
    }
    return { maxPF: max, rangePF: range, pointsPF: pts };
  }, [safeData]);

  const pathPF = useMemo(() => solveSmoothing(pointsPF), [pointsPF]);

  const rrYAxis = useMemo(
    () => computeLinearYAxisTicks({ min: 0, max: maxPF, unit: 'pf', signed: false, targetSteps: 3 }),
    [maxPF]
  );

  const rrXTicks = useMemo(() => {
    const len = safeData.length;
    if (len < 2) return [];
    const count = Math.min(5, len);
    const out = [];
    for (let i = 0; i < count; i++) {
      const idx = Math.round((i / (count - 1)) * (len - 1));
      if (out.length > 0 && out[out.length - 1].idx === idx) continue;
      out.push({
        idx,
        xPct: (idx / (len - 1)) * 100,
        label: Number(safeData[idx]?.threshold || 0).toFixed(1),
        align: i === 0 ? 'start' : i === count - 1 ? 'end' : 'center',
      });
    }
    return out;
  }, [safeData]);

  if (safeData.length < 5) return null;

  const handleInteraction = (clientX) => {
    if (!containerRef.current || !pointsPF.length) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xPct = ((clientX - rect.left) / rect.width) * 100;

    let closest = pointsPF[0];
    let minDiff = Math.abs(pointsPF[0].x - xPct);

    for (const p of pointsPF) {
      const diff = Math.abs(p.x - xPct);
      if (diff < minDiff) {
        minDiff = diff;
        closest = p;
      }
    }

    setHoverData(closest);
    setHoverDataPos({ x: closest.x, y: closest.y });
  };

  const currentStats = hoverData || safeData.find(d => d.threshold === recommendedRr) || safeData[Math.floor(safeData.length / 2)];
  const breakevenPctFromTop = rangePF > 1 ? Math.min(100, Math.max(0, ((rangePF - 1) / rangePF) * 100)) : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 min-h-[54px]">
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] text-dim font-bold uppercase tracking-widest text-left">Edge Optimization Curve</span>
          <div className="flex items-baseline gap-2.5 sm:gap-3">
            <span className={cn("text-2xl font-black font-mono tabular-nums tracking-tighter", hoverData ? "text-accent" : "text-text")}>
              {Number(currentStats.threshold || 0).toFixed(1)}R
            </span>
            <span className="text-[10px] text-dim font-bold uppercase tracking-wider">
              Target Selection
            </span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-6 sm:gap-x-8 gap-y-1 font-mono tabular-nums">
           <div className="flex flex-col">
              <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider">Profit Factor</span>
              <span className="text-xs sm:text-sm font-black text-accent">{Number(currentStats.profitFactor || 0).toFixed(2)}</span>
           </div>
           <div className="flex flex-col">
              <span className="text-[9.5px] font-sans text-dim font-bold uppercase tracking-wider">Win Rate</span>
              <span className="text-xs sm:text-sm font-black text-text">{Number(currentStats.winRate || 0).toFixed(0)}%</span>
           </div>
        </div>
      </div>

      <div className="flex flex-col min-w-0">
        <div className="flex items-stretch gap-1.5 sm:gap-2 min-w-0">
          {/* Left Y-Axis (Profit Factor) */}
          <div
            data-testid="rr-y-axis"
            aria-hidden="true"
            className="relative w-[36px] sm:w-[42px] shrink-0 h-[156px] font-mono tabular-nums text-[9.5px] sm:text-[10px] leading-none"
          >
            {rrYAxis.ticks.map((tick, tIdx) => (
              <span
                key={`rr-y-${tick.value}-${tIdx}`}
                style={{ top: `${tick.pctFromTop}%` }}
                className={cn(
                  'absolute right-0 whitespace-nowrap text-right pr-0.5',
                  tick.pctFromTop <= 6
                    ? 'translate-y-0'
                    : tick.pctFromTop >= 94
                      ? '-translate-y-full'
                      : '-translate-y-1/2',
                  Math.abs(tick.value - 1) < 1e-6 ? 'text-text/90 font-semibold' : 'text-dim/85 font-medium',
                )}
              >
                {tick.label}
              </span>
            ))}
          </div>

          <div
            ref={containerRef}
            onMouseMove={(e) => handleInteraction(e.clientX)}
            onMouseLeave={() => { setHoverData(null); setHoverDataPos(null); }}
            onTouchStart={(e) => e.touches?.[0] && handleInteraction(e.touches[0].clientX)}
            onTouchMove={(e) => e.touches?.[0] && handleInteraction(e.touches[0].clientX)}
            onTouchEnd={() => { setHoverData(null); setHoverDataPos(null); }}
            className="relative h-[156px] flex-1 min-w-0 cursor-crosshair select-none touch-pan-y"
          >
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full overflow-visible block">
              <defs>
                <linearGradient id="pf-gradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.15" />
                  <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Grid aligned to Y-Axis PF ticks */}
              {rrYAxis.ticks.map((tick, tIdx) => {
                const isBreakeven = Math.abs(tick.value - 1) < 1e-6;
                return (
                  <line
                    key={`rr-grid-${tick.value}-${tIdx}`}
                    x1="0"
                    y1={tick.pctFromTop}
                    x2="100"
                    y2={tick.pctFromTop}
                    stroke="currentColor"
                    className={isBreakeven ? 'text-border/70' : 'text-border/30'}
                    strokeWidth={isBreakeven ? '0.9' : '0.7'}
                    strokeDasharray={isBreakeven ? undefined : '2.5,2.5'}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
              {breakevenPctFromTop !== null && !rrYAxis.ticks.some((t) => Math.abs(t.value - 1) < 1e-6) && (
                <line
                  x1="0"
                  y1={breakevenPctFromTop}
                  x2="100"
                  y2={breakevenPctFromTop}
                  stroke="currentColor"
                  className="text-border/55"
                  strokeWidth="0.8"
                  strokeDasharray="2,2"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {/* Area */}
              <path
                d={`${pathPF} L 100 100 L 0 100 Z`}
                fill="url(#pf-gradient)"
                className="transition-all duration-700"
              />

              {/* PF Line */}
              <path
                d={pathPF}
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth="0.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="transition-all duration-700"
              />

              {/* Vertical line at recommended RR */}
              {!hoverPos && recommendedRr > 0 && (
                <g>
                  <line
                    x1={((safeData.findIndex(d => d.threshold === recommendedRr) || 0) / (safeData.length - 1)) * 100}
                    y1="0"
                    x2={((safeData.findIndex(d => d.threshold === recommendedRr) || 0) / (safeData.length - 1)) * 100}
                    y2="100"
                    stroke="var(--color-accent)"
                    strokeWidth="0.4"
                    strokeDasharray="2,2"
                    className="opacity-40"
                  />
                  <circle
                    cx={((safeData.findIndex(d => d.threshold === recommendedRr) || 0) / (safeData.length - 1)) * 100}
                    cy={100 - ((safeData.find(d => d.threshold === recommendedRr)?.profitFactor || 0) / (rangePF || 1)) * 100}
                    r="1.5"
                    fill="var(--color-accent)"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              )}

              {/* Hover Crosshair */}
              {hoverPos && (
                <g>
                  <line x1={hoverPos.x} y1="0" x2={hoverPos.x} y2="100" stroke="var(--color-accent)" strokeWidth="0.3" strokeDasharray="1,2" />
                  <circle cx={hoverPos.x} cy={hoverPos.y} r="2.5" fill="var(--color-accent)" className="animate-pulse" vectorEffect="non-scaling-stroke" />
                </g>
              )}
            </svg>
          </div>
        </div>

        {/* Two-Tier Grouped X-Axis for R:R Multiples */}
        <div className="mt-1.5 flex flex-col gap-0.5 min-w-0" data-testid="rr-x-axis">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="w-[36px] sm:w-[42px] shrink-0 text-right pr-0.5 font-mono text-[9.5px] font-semibold text-dim/75 tracking-tight">
              R:R
            </span>
            <div className="relative flex-1 min-w-0 h-[15px] font-mono tabular-nums text-[9.5px] sm:text-[10px] text-dim font-medium leading-none">
              {rrXTicks.map((tick) => (
                <span
                  key={`rr-x-${tick.idx}`}
                  style={{ left: `${tick.xPct}%` }}
                  className={cn(
                    'absolute top-0.5 whitespace-nowrap',
                    tick.align === 'start'
                      ? 'translate-x-0'
                      : tick.align === 'end'
                        ? '-translate-x-full'
                        : '-translate-x-1/2',
                  )}
                >
                  {tick.label}
                </span>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="w-[36px] sm:w-[42px] shrink-0 text-right pr-0.5 font-mono text-[9px] text-dim/65">
              PF
            </span>
            <div className="flex-1 min-w-0 border-t border-border/40 pt-0.5 text-center font-mono text-[9.5px] text-dim/80 tracking-tight leading-tight">
              Target Risk-Reward Multiple (R)
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

function fmtThinAxisUsd(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 10000) return `${sign}$${(abs / 1000).toFixed(0)}k`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtSignedStreakLabel(s) {
  const n = Math.round(Number(s) || 0);
  if (n > 0) return `+${n}W`;
  if (n < 0) return `${n}L`;
  return '0';
}

export const StrategyPerformanceOverlayChart = ({
  trades = [],
  height = 280,
  showPnl = true,
  showHitRate = true,
  showPf = false,
  showSharpe = false,
  showSortino = false,
  showAvgR = false,
  showStreaks = false,
  showConfigMarkers = true,
  showWhatIf = false,
  totalConfigChangesCount = null,
  startingBalance,
  configChanges = [],
  strategyConfig = null,
  strategyLabel = '',
  onApplyWhatIfPatch = null,
  onToggleSeries,
}) => {
  const containerRef = useRef(null);
  const plotRef = useRef(null);
  const brushRef = useRef(null);
  const chartId = useId().replace(/:/g, '');
  const pnlGradientId = `pnl-grad-${chartId}`;

  const [rawHoverData, setHoverData] = useState(null);
  const [focusedIndex, setFocusedIndex] = useState(null);
  const [activeConfigDiff, setActiveConfigDiff] = useState(null);
  const [localShowStreaks, setLocalShowStreaks] = useState(false);
  const [localShowAvgR, setLocalShowAvgR] = useState(false);
  const [localShowWhatIf, setLocalShowWhatIf] = useState(false);

  // What-If Simulator State (lazy-evaluated: zero work when closed)
  const [whatIfMode, setWhatIfMode] = useState('filter'); // 'filter' | 'market'
  const [filterWhatIfParams, setFilterWhatIfParams] = useState(DEFAULT_FILTER_WHAT_IF);
  const [forkPoint, setForkPoint] = useState(null); // null | { ts, rawIndex, label }
  const [pickForkOnChart, setPickForkOnChart] = useState(false);
  const [pinnedTimelines, setPinnedTimelines] = useState([]); // up to 3 pinned alternate timelines
  const [focusedTimelineId, setFocusedTimelineId] = useState('live');
  const [inspectedDiff, setInspectedDiff] = useState(null);
  const [marketReplayState, setMarketReplayState] = useState(() => ({
    status: 'idle', // 'idle' | 'running' | 'done' | 'error'
    progress: null,
    error: null,
    result: null,
    fromCache: false,
    symbolLimit: 8,
    configDraft: buildMarketDraftFromConfig(strategyConfig),
  }));
  const marketReplayAbortRef = useRef(null);

  // Expanded UX & Controls
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [groupingMode, setGroupingMode] = useState('auto'); // 'auto' | 'raw' | 'grouped'
  const [axisMode, setAxisMode] = useState('trade'); // Default to 'trade' as requested to prevent time-axis distortion
  const [activePreset, setActivePreset] = useState('ALL'); // '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL' | 'Custom'
  const [rangeSpan, setRangeSpan] = useState([0, 100]); // percentage [minX, maxX]
  const rangeSpanRef = useRef(rangeSpan);
  rangeSpanRef.current = rangeSpan;
  const [isDraggingBrush, setIsDraggingBrush] = useState(false);
  const [isPanningPlot, setIsPanningPlot] = useState(false);

  const effectiveShowStreaks = onToggleSeries ? Boolean(showStreaks) : (Boolean(showStreaks) || localShowStreaks);
  const effectiveShowAvgR = onToggleSeries ? Boolean(showAvgR) : (Boolean(showAvgR) || localShowAvgR);
  const effectiveShowWhatIf = onToggleSeries ? Boolean(showWhatIf) : (Boolean(showWhatIf) || localShowWhatIf);

  const handleToggleWhatIf = useCallback(() => {
    if (onToggleSeries) onToggleSeries('showWhatIf');
    else setLocalShowWhatIf((v) => !v);
  }, [onToggleSeries]);

  // Reset Market Replay draft & alternate timelines when switching strategies & abort any in-flight stream
  useEffect(() => {
    marketReplayAbortRef.current?.abort();
    marketReplayAbortRef.current = null;
    setForkPoint(null);
    setPickForkOnChart(false);
    setPinnedTimelines([]);
    setFocusedTimelineId('live');
    setInspectedDiff(null);
    setMarketReplayState((prev) => ({
      ...prev,
      status: 'idle',
      progress: null,
      error: null,
      result: null,
      fromCache: false,
      configDraft: buildMarketDraftFromConfig(strategyConfig),
    }));
  }, [strategyLabel]);

  // Keep draft hydrated if baseConfig loads asynchronously while idle & untouched
  useEffect(() => {
    if (!strategyConfig) return;
    setMarketReplayState((prev) => {
      if (prev.status !== 'idle' || (Array.isArray(prev.configDraft?.enabled_signals) && prev.configDraft.enabled_signals.length > 0)) {
        return prev;
      }
      return { ...prev, configDraft: buildMarketDraftFromConfig(strategyConfig) };
    });
  }, [strategyConfig]);

  // Abort any in-flight Market Replay on unmount
  useEffect(() => {
    return () => {
      marketReplayAbortRef.current?.abort();
    };
  }, []);

  // Drag state for brush slider
  const dragStateRef = useRef({
    isDragging: false,
    type: null,
    startX: 0,
    startY: 0,
    startSpan: [0, 100],
    pointerId: null,
    isTouch: false,
    didDrag: false,
    abortedScroll: false,
  });
  const suppressBrushClickRef = useRef(false);

  // Smooth RAF-throttled pan & pinch state for direct chart interaction
  const rafZoomRef = useRef(null);
  const queuedSpanRef = useRef(null);
  const plotPanRef = useRef({ active: false, moved: false, startX: 0, startSpan: [0, 100], pointerId: null });
  const plotTouchRef = useRef({
    mode: 'idle',
    startX: 0,
    startY: 0,
    holdTimer: 0,
    panStartSpan: [0, 100],
    pinchStartDist: 0,
    pinchStartSpan: [0, 100],
    pinchAnchorFrac: 0.5,
  });

  const scheduleRangeSpan = useCallback((nextStart, nextEnd, preset = 'Custom') => {
    const MIN_SPAN = 2.5;
    let span = Math.max(MIN_SPAN, Math.min(100, nextEnd - nextStart));
    let s = nextStart;
    let e = nextStart + span;
    if (s < 0) { s = 0; e = span; }
    if (e > 100) { e = 100; s = Math.max(0, 100 - span); }
    queuedSpanRef.current = { span: [s, e], preset };
    if (rafZoomRef.current !== null) return;
    rafZoomRef.current = requestAnimationFrame(() => {
      rafZoomRef.current = null;
      if (queuedSpanRef.current) {
        setRangeSpan(queuedSpanRef.current.span);
        setActivePreset(queuedSpanRef.current.preset);
        queuedSpanRef.current = null;
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafZoomRef.current !== null) cancelAnimationFrame(rafZoomRef.current);
    };
  }, []);

  const handleZoomByFactor = useCallback((factor, anchorFrac = 0.5) => {
    const [s, e] = rangeSpanRef.current;
    const curSpan = e - s;
    const nextSpan = Math.max(2.5, Math.min(100, curSpan * factor));
    const anchorVal = s + anchorFrac * curSpan;
    const nextStart = anchorVal - anchorFrac * nextSpan;
    scheduleRangeSpan(nextStart, nextStart + nextSpan, nextSpan >= 99.8 ? 'ALL' : 'Custom');
  }, [scheduleRangeSpan]);

  const handleResetZoom = useCallback(() => {
    setRangeSpan([0, 100]);
    setActivePreset('ALL');
  }, []);

  // Handle ESC key + body scroll lock in fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullscreen]);

  // Pre-process and sort all raw trades chronologically
  const sortedRawTrades = useMemo(() => {
    const raw = Array.isArray(trades) ? trades : [];
    if (raw.length === 0) return [];

    const safe = raw.map((t, i) => {
      const exitTs = t?.exit_ts_ms !== undefined
        ? t.exit_ts_ms
        : (t?.exit_ts || t?.createdAt ? new Date(t.exit_ts || t.createdAt).getTime() : i);
      const entryTs = t?.entry_ts_ms !== undefined
        ? t.entry_ts_ms
        : (t?.entry_ts ? new Date(t.entry_ts).getTime() : exitTs);
      return { trade: t, exitTs, entryTs };
    });

    safe.sort((a, b) => a.exitTs - b.exitTs);
    return safe;
  }, [trades]);

  // Handle Preset Time Selection
  const handlePresetSelect = (preset) => {
    setActivePreset(preset);
    if (preset === 'ALL' || sortedRawTrades.length < 2) {
      setRangeSpan([0, 100]);
      return;
    }

    const maxTs = sortedRawTrades[sortedRawTrades.length - 1].exitTs;
    const minTs = sortedRawTrades[0].exitTs;
    const totalDuration = maxTs - minTs;
    if (totalDuration <= 0) {
      setRangeSpan([0, 100]);
      return;
    }

    const now = maxTs;
    let cutoffTs = minTs;

    const DAY = 86400000;
    if (preset === '1W') cutoffTs = now - 7 * DAY;
    else if (preset === '1M') cutoffTs = now - 30 * DAY;
    else if (preset === '3M') cutoffTs = now - 90 * DAY;
    else if (preset === '6M') cutoffTs = now - 180 * DAY;
    else if (preset === 'YTD') cutoffTs = new Date(new Date(now).getFullYear(), 0, 1).getTime();
    else if (preset === '1Y') cutoffTs = now - 365 * DAY;

    cutoffTs = Math.max(minTs, cutoffTs);
    const startPct = Math.max(0, Math.min(95, ((cutoffTs - minTs) / totalDuration) * 100));
    setRangeSpan([startPct, 100]);
  };

  // Filter trades based on rangeSpan
  const filteredTradeItems = useMemo(() => {
    if (sortedRawTrades.length === 0) return [];
    if (rangeSpan[0] <= 0 && rangeSpan[1] >= 100) return sortedRawTrades;

    const minTs = sortedRawTrades[0].exitTs;
    const maxTs = sortedRawTrades[sortedRawTrades.length - 1].exitTs;
    const totalDuration = maxTs - minTs;

    if (totalDuration <= 0) return sortedRawTrades;

    const startTs = minTs + (rangeSpan[0] / 100) * totalDuration;
    const endTs = minTs + (rangeSpan[1] / 100) * totalDuration;

    const res = sortedRawTrades.filter(item => item.exitTs >= startTs && item.exitTs <= endTs);
    return res.length >= 2 ? res : sortedRawTrades.slice(-2);
  }, [sortedRawTrades, rangeSpan]);

  // Determine whether to activate trade grouping (bucketing)
  const isGrouped = useMemo(() => {
    if (groupingMode === 'grouped') return true;
    if (groupingMode === 'raw') return false;
    return filteredTradeItems.length > 35; // Auto group if > 35 trades
  }, [groupingMode, filteredTradeItems.length]);

  // Compute base series, bucket boundaries, streaks, and X-positions over filtered trades
  const baseChartData = useMemo(() => {
    const rawItems = filteredTradeItems;
    if (rawItems.length < 2) {
      return {
        series: [],
        bucketBounds: null,
        minTs: 0,
        maxTs: 0,
        maxRatio: 3.0,
        hasRData: false,
        adaptiveTicks: [],
        streakSummary: { currentStreak: 0, maxWinStreak: 0, maxLossStreak: 0, avgWinStreak: 0, avgLossStreak: 0, maxAbsStreak: 1 }
      };
    }

    const count = rawItems.length;

    // Single-pass streak calculation across all raw filtered trades (exact even when grouped!)
    const rawStreaks = new Int16Array(count);
    let runningStreak = 0;
    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let winRunCount = 0;
    let winRunSum = 0;
    let lossRunCount = 0;
    let lossRunSum = 0;
    const closeRun = (s) => {
      if (s > 0) { winRunCount++; winRunSum += s; }
      else if (s < 0) { lossRunCount++; lossRunSum += -s; }
    };
    for (let i = 0; i < count; i++) {
      const p = Number(rawItems[i].trade?.pnl || 0);
      if (p > 0) {
        if (runningStreak < 0) closeRun(runningStreak);
        runningStreak = runningStreak > 0 ? runningStreak + 1 : 1;
        if (runningStreak > maxWinStreak) maxWinStreak = runningStreak;
      } else if (p < 0) {
        if (runningStreak > 0) closeRun(runningStreak);
        runningStreak = runningStreak < 0 ? runningStreak - 1 : -1;
        if (-runningStreak > maxLossStreak) maxLossStreak = -runningStreak;
      }
      rawStreaks[i] = runningStreak;
    }
    closeRun(runningStreak);
    const computedStreakSummary = {
      currentStreak: runningStreak,
      maxWinStreak,
      maxLossStreak,
      avgWinStreak: winRunCount > 0 ? Math.round((winRunSum / winRunCount) * 10) / 10 : 0,
      avgLossStreak: lossRunCount > 0 ? Math.round((lossRunSum / lossRunCount) * 10) / 10 : 0,
      maxAbsStreak: Math.max(1, maxWinStreak, maxLossStreak),
    };

    // Apply Smart Grouping / Bucketing when enabled (recording bucketBounds for 1-to-1 What-If alignment)
    let displayItems = rawItems;
    let bucketBounds = null;
    if (isGrouped && count > 20) {
      const bucketCount = Math.min(30, Math.max(12, Math.floor(count / 3)));
      const groupSize = count / bucketCount;
      const grouped = [];
      bucketBounds = [];

      for (let g = 0; g < bucketCount; g++) {
        const startIdx = Math.floor(g * groupSize);
        const endIdx = g === bucketCount - 1 ? count : Math.floor((g + 1) * groupSize);
        const chunkLength = endIdx - startIdx;
        if (chunkLength === 0) continue;

        const lastItem = rawItems[endIdx - 1];
        let chunkPnl = 0;
        let chunkWins = 0;
        let chunkLosses = 0;
        let chunkRSum = 0;
        let chunkRCount = 0;
        let peakSignedStreak = 0;
        const symbolSet = new Set();

        for (let idx = startIdx; idx < endIdx; idx++) {
          const ci = rawItems[idx];
          const p = Number(ci.trade?.pnl || 0);
          chunkPnl += p;
          if (p > 0) chunkWins++;
          else if (p < 0) chunkLosses++;
          const rVal = extractTradeR(ci.trade);
          if (rVal !== null) {
            chunkRSum += rVal;
            chunkRCount += 1;
          }
          if (ci.trade?.symbol) symbolSet.add(ci.trade.symbol);
          const st = rawStreaks[idx];
          if (Math.abs(st) >= Math.abs(peakSignedStreak)) peakSignedStreak = st;
        }

        bucketBounds.push({ startIdx, endIdx });
        grouped.push({
          trade: {
            ...lastItem.trade,
            pnl: chunkPnl,
            symbol: symbolSet.size === 1 ? Array.from(symbolSet)[0] : `${symbolSet.size} Pairs`,
            strategy: `${chunkLength} Trades Group`
          },
          exitTs: lastItem.exitTs,
          entryTs: rawItems[startIdx].entryTs,
          isBucket: true,
          bucketTradeCount: chunkLength,
          bucketWins: chunkWins,
          bucketLosses: chunkLosses,
          bucketPnl: chunkPnl,
          bucketRSum: chunkRSum,
          bucketRCount: chunkRCount,
          streakSigned: peakSignedStreak,
          endStreak: rawStreaks[endIdx - 1],
        });
      }
      displayItems = grouped;
    }

    const dCount = displayItems.length;
    let totalNetPnl = 0;
    for (let i = 0; i < dCount; i++) {
      totalNetPnl += Number(displayItems[i].trade?.pnl || 0);
    }

    let cumPnl = 0;
    let cumR = 0;
    let cumRCount = 0;
    let totalWins = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let cumulativeTradeCount = 0;

    let rollingBal = startingBalance ? Math.max(1, startingBalance - totalNetPnl) : 10000;
    let sumReturnPct = 0;
    let sumSqReturnPct = 0;
    let downsideSumSqReturnPct = 0;

    const series = new Array(dCount);
    const minTs = displayItems[0].exitTs;
    const maxTs = displayItems[dCount - 1].exitTs;
    const timeSpanMs = Math.max(1, maxTs - minTs);

    let peakRatio = 0;
    for (let idx = 0; idx < dCount; idx++) {
      const item = displayItems[idx];
      const t = item.trade;
      const pnl = Number(t?.pnl || 0);
      cumPnl += pnl;

      let itemR = null;
      if (item.isBucket) {
        if (item.bucketRCount > 0) {
          cumR += item.bucketRSum;
          cumRCount += item.bucketRCount;
          itemR = item.bucketRSum / item.bucketRCount;
        }
      } else {
        const rVal = extractTradeR(t);
        if (rVal !== null) {
          cumR += rVal;
          cumRCount += 1;
          itemR = rVal;
        }
      }
      const avgRVal = cumRCount > 0 ? cumR / cumRCount : 0;

      const retPct = rollingBal > 0 ? (pnl / rollingBal) * 100 : 0;
      rollingBal = Math.max(1, rollingBal + pnl);

      sumReturnPct += retPct;
      sumSqReturnPct += retPct * retPct;

      const winsInItem = item.isBucket ? item.bucketWins : (pnl > 0 ? 1 : 0);
      const tradesInItem = item.isBucket ? item.bucketTradeCount : 1;

      totalWins += winsInItem;
      cumulativeTradeCount += tradesInItem;

      if (pnl > 0) {
        grossWin += pnl;
      } else if (pnl < 0) {
        grossLoss += Math.abs(pnl);
        downsideSumSqReturnPct += retPct * retPct;
      }

      const tradeNum = idx + 1;
      const rawHitRate = (totalWins / Math.max(1, cumulativeTradeCount)) * 100;
      const hitRate = Math.min(100, Math.max(0, rawHitRate));
      const pf = grossLoss > 0 ? (grossWin / grossLoss) : (grossWin > 0 ? 10 : 0);

      let sharpe = 0;
      let sortino = 0;

      if (tradeNum > 1) {
        const meanReturn = sumReturnPct / tradeNum;
        const variance = Math.max(0, (sumSqReturnPct / tradeNum) - (meanReturn * meanReturn));
        const stdDev = Math.sqrt(variance);
        const downsideStdDev = Math.sqrt(downsideSumSqReturnPct / tradeNum);

        if (stdDev > 0) sharpe = meanReturn / stdDev;
        if (downsideStdDev > 0) sortino = meanReturn / downsideStdDev;
      }

      if (pf > 0 && pf < 50 && pf > peakRatio) peakRatio = pf;
      if (sharpe > peakRatio) peakRatio = sharpe;
      if (sortino > peakRatio) peakRatio = sortino;

      let x = 0;
      if (axisMode === 'time' && timeSpanMs > 0) {
        x = ((item.exitTs - minTs) / timeSpanMs) * 100;
      } else {
        x = (idx / (dCount - 1)) * 100;
      }
      if (idx > 0 && axisMode === 'time') {
        const prevX = series[idx - 1]?.x ?? 0;
        if (x <= prevX) x = prevX + 0.01;
      }

      const durMs = Math.max(0, item.exitTs - item.entryTs);
      const streakSigned = item.isBucket ? (item.streakSigned || 0) : rawStreaks[idx];

      series[idx] = {
        x,
        tradeIndex: tradeNum,
        rawIndex: idx,
        symbol: t.symbol || '---',
        direction: (t.direction || 'LONG').toUpperCase(),
        entryPrice: Number(t.entry_price || t.price || 0),
        exitPrice: Number(t.exit_price || 0),
        strategy: t.strategy_label || t.strategy || 'Base Strategy',
        durationMs: durMs,
        pnl,
        cumPnl,
        r: itemR,
        cumR,
        avgR: avgRVal,
        rCount: cumRCount,
        hitRate,
        pf,
        sharpe,
        sortino,
        streakSigned,
        ts: item.exitTs,
        isBucket: item.isBucket || false,
        bucketTradeCount: item.bucketTradeCount || 1,
        bucketWins: item.bucketWins,
        bucketLosses: item.bucketLosses
      };
    }

    const ratioScaleMax = Math.max(3.0, (peakRatio > 0 ? peakRatio : 2.5) * 1.15);

    // Compute Smart Hierarchical Non-Overlapping X-Axis Ticks
    const tickCount = Math.min(8, Math.max(4, Math.floor(dCount / 10) + 4));
    const ticks = [];

    if (axisMode === 'time') {
      const DAY_MS = 86400000;
      const HOUR_MS = 3600000;
      let lastDayStr = '';
      let shownAmPm = false;

      for (let k = 0; k < tickCount; k++) {
        const frac = k / (tickCount - 1);
        const tickTs = minTs + frac * timeSpanMs;
        const tickX = frac * 100;
        const d = new Date(tickTs);

        let primaryLabel = '';
        let secondaryLabel = '';
        let isDayBoundary = false;

        if (timeSpanMs > 60 * DAY_MS) {
          primaryLabel = d.toLocaleDateString([], { month: 'short', year: '2-digit' });
        } else if (timeSpanMs > 7 * DAY_MS) {
          primaryLabel = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
        } else {
          const dayStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
          if (dayStr !== lastDayStr) {
            lastDayStr = dayStr;
            isDayBoundary = true;
            primaryLabel = dayStr;
            shownAmPm = false;
          }

          const hours = d.getHours();
          if (timeSpanMs <= 6 * HOUR_MS) {
            secondaryLabel = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
          } else {
            if (!shownAmPm || hours === 0 || hours === 12) {
              secondaryLabel = d.toLocaleTimeString([], { hour: 'numeric', hour12: true });
              shownAmPm = true;
            } else {
              const h12 = hours % 12 || 12;
              secondaryLabel = `${h12}`;
            }
          }
        }

        ticks.push({
          x: tickX,
          label: primaryLabel || secondaryLabel,
          primaryLabel,
          secondaryLabel,
          isDayBoundary,
          ts: tickTs,
          align: k === 0 ? 'start' : (k === tickCount - 1 ? 'end' : 'center')
        });
      }
    } else {
      for (let k = 0; k < tickCount; k++) {
        const frac = k / (tickCount - 1);
        const tradeIdx = Math.round(1 + frac * (count - 1));
        const tickX = frac * 100;
        ticks.push({
          x: tickX,
          label: `#${tradeIdx}`,
          primaryLabel: '',
          secondaryLabel: `#${tradeIdx}`,
          tradeIdx,
          align: k === 0 ? 'start' : (k === tickCount - 1 ? 'end' : 'center')
        });
      }
    }

    return {
      series,
      bucketBounds,
      minTs,
      maxTs,
      maxRatio: ratioScaleMax,
      hasRData: cumRCount > 0,
      adaptiveTicks: ticks,
      streakSummary: computedStreakSummary,
    };
  }, [filteredTradeItems, startingBalance, axisMode, isGrouped]);

  // Lazy What-If capability discovery & drawdown fork presets (0 work when What-If is closed)
  const whatIfCapabilities = useMemo(
    () => (effectiveShowWhatIf ? extractWhatIfCapabilities(trades) : null),
    [effectiveShowWhatIf, trades]
  );

  const drawdownForkPoints = useMemo(
    () => (effectiveShowWhatIf && filteredTradeItems.length >= 2 ? detectDrawdownForkPoints(filteredTradeItems) : null),
    [effectiveShowWhatIf, filteredTradeItems]
  );

  const windowRange = useMemo(() => {
    if (filteredTradeItems.length < 2) return null;
    const first = filteredTradeItems[0];
    const last = filteredTradeItems[filteredTradeItems.length - 1];
    const startTs = Number.isFinite(first.entryTs) ? Math.min(first.entryTs, first.exitTs) : first.exitTs;
    const endTs = last.exitTs;
    return Number.isFinite(startTs) && Number.isFinite(endTs) ? { startTs, endTs } : null;
  }, [filteredTradeItems]);

  const isFilterWhatIfActive = useMemo(
    () => whatIfMode === 'filter' && isFilterWhatIfModified(filterWhatIfParams),
    [whatIfMode, filterWhatIfParams]
  );

  // Instant O(N) Filter & Replay What-If computation (runs ONLY when filter params deviate)
  const filterWhatIfData = useMemo(() => {
    if (!isFilterWhatIfActive || filteredTradeItems.length < 2) return null;
    return computeFilterWhatIfSeries(filteredTradeItems, filterWhatIfParams, baseChartData.bucketBounds, {
      forkTs: forkPoint?.ts ?? null,
      collectDetails: effectiveShowWhatIf,
    });
  }, [isFilterWhatIfActive, filteredTradeItems, filterWhatIfParams, baseChartData.bucketBounds, forkPoint?.ts, effectiveShowWhatIf]);

  // Timestamp-aligned Market Replay What-If series (runs ONLY when Market Replay completed)
  const marketWhatIfData = useMemo(() => {
    if (whatIfMode !== 'market' || marketReplayState.status !== 'done' || !marketReplayState.result) return null;
    if (baseChartData.series.length < 2) return null;
    return buildMarketReplayOverlaySeries(
      marketReplayState.result,
      baseChartData.series,
      baseChartData.minTs,
      baseChartData.maxTs,
      axisMode,
      {
        forkTs: forkPoint?.ts ?? null,
        actualRawItems: filteredTradeItems,
      }
    );
  }, [whatIfMode, marketReplayState.status, marketReplayState.result, baseChartData.series, baseChartData.minTs, baseChartData.maxTs, axisMode, forkPoint?.ts, filteredTradeItems]);

  const activeWhatIfOverlay = useMemo(() => {
    if (whatIfMode === 'filter' && filterWhatIfData && filterWhatIfData.alignedPoints.length === baseChartData.series.length) {
      return {
        kind: 'filter',
        plotPoints: filterWhatIfData.alignedPoints.map((p, idx) => ({
          ...p,
          x: baseChartData.series[idx].x,
        })),
        alignedAtActual: filterWhatIfData.alignedPoints,
        summary: filterWhatIfData.summary,
        symbolBreakdown: filterWhatIfData.symbolBreakdown || [],
        tradeDiffs: filterWhatIfData.tradeDiffs || [],
        forkTs: forkPoint?.ts ?? null,
        forkLabel: forkPoint?.label || 'Full Window',
      };
    }
    if (whatIfMode === 'market' && marketWhatIfData && marketWhatIfData.plotPoints.length >= 2) {
      return {
        kind: 'market',
        plotPoints: marketWhatIfData.plotPoints,
        alignedAtActual: marketWhatIfData.alignedAtActual,
        summary: marketWhatIfData.summary,
        symbolBreakdown: marketWhatIfData.symbolBreakdown || [],
        tradeDiffs: marketWhatIfData.tradeDiffs || [],
        forkTs: forkPoint?.ts ?? null,
        forkLabel: forkPoint?.label || 'Full Window',
      };
    }
    return null;
  }, [whatIfMode, filterWhatIfData, marketWhatIfData, baseChartData.series, forkPoint?.ts, forkPoint?.label]);

  const visiblePinnedTimelines = useMemo(
    () => pinnedTimelines.filter((tl) => tl.visible),
    [pinnedTimelines]
  );

  // Unified Y-axis projection across Actual + Live What-If + Visible Pinned Timelines (guarantees zero clipping!)
  const {
    points,
    pnlMin,
    pnlMax,
    pnlRange,
    hrMin,
    hrMax,
    hrRange,
    avgRMin,
    avgRMax,
    whatIfPlotPoints,
    whatIfAlignedPoints,
    projectedPinnedTimelines,
    forkMarker,
  } = useMemo(() => {
    const series = baseChartData.series;
    if (series.length < 2) {
      return {
        points: [],
        pnlMin: 0,
        pnlMax: 10,
        pnlRange: 10,
        hrMin: 0,
        hrMax: 100,
        hrRange: 100,
        avgRMin: -1,
        avgRMax: 1,
        whatIfPlotPoints: [],
        whatIfAlignedPoints: null,
        projectedPinnedTimelines: [],
        forkMarker: null,
      };
    }

    let rawPnlMin = 0;
    let rawPnlMax = 0.1;
    let rawHrLow = 100;
    let rawHrHigh = 0;
    let rawAvgRMin = 0;
    let rawAvgRMax = 0.2;

    const scanBounds = (arr) => {
      if (!Array.isArray(arr)) return;
      for (let i = 0; i < arr.length; i++) {
        const w = arr[i];
        if (Number.isFinite(w.cumPnl)) {
          if (w.cumPnl < rawPnlMin) rawPnlMin = w.cumPnl;
          if (w.cumPnl > rawPnlMax) rawPnlMax = w.cumPnl;
        }
        if (Number.isFinite(w.hitRate)) {
          if (w.hitRate < rawHrLow) rawHrLow = w.hitRate;
          if (w.hitRate > rawHrHigh) rawHrHigh = w.hitRate;
        }
        if (Number.isFinite(w.avgR) && (w.rCount === undefined || w.rCount > 0)) {
          if (w.avgR < rawAvgRMin) rawAvgRMin = w.avgR;
          if (w.avgR > rawAvgRMax) rawAvgRMax = w.avgR;
        }
      }
    };

    scanBounds(series);
    if (activeWhatIfOverlay) {
      scanBounds(activeWhatIfOverlay.plotPoints);
    }
    for (let i = 0; i < visiblePinnedTimelines.length; i++) {
      scanBounds(visiblePinnedTimelines[i].plotPoints);
    }

    const rawPnlRange = rawPnlMax - rawPnlMin;
    const pnlPad = rawPnlRange * 0.15;
    const minPnl = rawPnlMin - pnlPad;
    const maxPnl = rawPnlMax + pnlPad;
    const rangePnl = Math.max(0.01, maxPnl - minPnl);

    const minHr = Math.max(0, rawHrLow - 5);
    const maxHr = Math.min(100, rawHrHigh + 5);
    const rangeHr = Math.max(10, maxHr - minHr);

    const rawAvgRSpan = Math.max(0.4, rawAvgRMax - rawAvgRMin);
    const avgRPad = rawAvgRSpan * 0.15;
    const minAvgR = rawAvgRMin - avgRPad;
    const maxAvgR = rawAvgRMax + avgRPad;
    const rangeAvgR = Math.max(0.2, maxAvgR - minAvgR);
    const ratioScaleMax = baseChartData.maxRatio;

    const projectPnlY = (val) => 100 - ((val - minPnl) / rangePnl) * 100;
    const projectHrY = (val) => 100 - ((val - minHr) / rangeHr) * 100;
    const projectAvgRY = (val) => 100 - ((val - minAvgR) / rangeAvgR) * 100;

    const pts = series.map((d) => ({
      ...d,
      yPnl: projectPnlY(d.cumPnl),
      yHr: projectHrY(d.hitRate),
      yPf: 100 - (Math.min(ratioScaleMax, Math.max(0, d.pf)) / ratioScaleMax) * 100,
      ySharpe: 100 - (Math.min(ratioScaleMax, Math.max(0, d.sharpe)) / ratioScaleMax) * 100,
      ySortino: 100 - (Math.min(ratioScaleMax, Math.max(0, d.sortino)) / ratioScaleMax) * 100,
      yAvgR: projectAvgRY(d.avgR),
    }));

    let projectedWiPlot = [];
    let projectedWiAligned = null;
    if (activeWhatIfOverlay) {
      projectedWiPlot = activeWhatIfOverlay.plotPoints.map((w) => ({
        ...w,
        yPnl: projectPnlY(w.cumPnl),
        yHr: projectHrY(w.hitRate),
        yAvgR: projectAvgRY(w.avgR || 0),
      }));
      projectedWiAligned = activeWhatIfOverlay.alignedAtActual.map((w) => ({
        ...w,
        yPnl: projectPnlY(w.cumPnl),
        yHr: projectHrY(w.hitRate),
        yAvgR: projectAvgRY(w.avgR || 0),
      }));
    }

    const projectedPinned = visiblePinnedTimelines.map((tl) => ({
      ...tl,
      projectedPlotPoints: (tl.plotPoints || []).map((w) => ({
        ...w,
        yPnl: projectPnlY(w.cumPnl),
        yHr: projectHrY(w.hitRate),
        yAvgR: projectAvgRY(w.avgR || 0),
      })),
      projectedAligned: Array.isArray(tl.alignedAtActual)
        ? tl.alignedAtActual.map((w) => ({
            ...w,
            yPnl: projectPnlY(w.cumPnl),
            yHr: projectHrY(w.hitRate),
            yAvgR: projectAvgRY(w.avgR || 0),
          }))
        : null,
    }));

    let computedForkMarker = null;
    if (forkPoint && Number.isFinite(forkPoint.ts) && pts.length >= 2) {
      let bestIdx = 0;
      let bestDiff = Math.abs(pts[0].ts - forkPoint.ts);
      for (let i = 1; i < pts.length; i++) {
        const diff = Math.abs(pts[i].ts - forkPoint.ts);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      const anchor = pts[bestIdx];
      computedForkMarker = {
        x: anchor.x,
        yPnl: anchor.yPnl,
        cumPnl: anchor.cumPnl,
        ts: forkPoint.ts,
        label: forkPoint.label || `Trade #${anchor.tradeIndex}`,
      };
    }

    return {
      points: pts,
      pnlMin: minPnl,
      pnlMax: maxPnl,
      pnlRange: rangePnl,
      hrMin: minHr,
      hrMax: maxHr,
      hrRange: rangeHr,
      avgRMin: minAvgR,
      avgRMax: maxAvgR,
      whatIfPlotPoints: projectedWiPlot,
      whatIfAlignedPoints: projectedWiAligned,
      projectedPinnedTimelines: projectedPinned,
      forkMarker: computedForkMarker,
    };
  }, [baseChartData, activeWhatIfOverlay, visiblePinnedTimelines, forkPoint]);

  const maxRatio = baseChartData.maxRatio;
  const hasRData = baseChartData.hasRData;
  const adaptiveTicks = baseChartData.adaptiveTicks;
  const streakSummary = baseChartData.streakSummary;

  const pnlPathD = useMemo(() => {
    if (!points.length) return '';
    return solveSmoothing(points.map(p => ({ x: p.x, y: p.yPnl })));
  }, [points]);

  const hrPathD = useMemo(() => {
    if (!points.length) return '';
    return solveSmoothing(points.map(p => ({ x: p.x, y: p.yHr })));
  }, [points]);

  const pfPathD = useMemo(() => {
    if (!points.length) return '';
    return solveSmoothing(points.map(p => ({ x: p.x, y: p.yPf })));
  }, [points]);

  const sharpePathD = useMemo(() => {
    if (!points.length) return '';
    return solveSmoothing(points.map(p => ({ x: p.x, y: p.ySharpe })));
  }, [points]);

  const sortinoPathD = useMemo(() => {
    if (!points.length) return '';
    return solveSmoothing(points.map(p => ({ x: p.x, y: p.ySortino })));
  }, [points]);

  const avgRPathD = useMemo(() => {
    if (!points.length || !hasRData) return '';
    return solveSmoothing(points.map(p => ({ x: p.x, y: p.yAvgR })));
  }, [points, hasRData]);

  const whatIfPnlPathD = useMemo(() => {
    if (!whatIfPlotPoints || whatIfPlotPoints.length < 2) return '';
    return solveSmoothing(whatIfPlotPoints.map((p) => ({ x: p.x, y: p.yPnl })));
  }, [whatIfPlotPoints]);

  const whatIfHrPathD = useMemo(() => {
    if (!whatIfPlotPoints || whatIfPlotPoints.length < 2) return '';
    return solveSmoothing(whatIfPlotPoints.map((p) => ({ x: p.x, y: p.yHr })));
  }, [whatIfPlotPoints]);

  const whatIfAvgRPathD = useMemo(() => {
    if (!whatIfPlotPoints || whatIfPlotPoints.length < 2 || !hasRData) return '';
    return solveSmoothing(whatIfPlotPoints.map((p) => ({ x: p.x, y: p.yAvgR })));
  }, [whatIfPlotPoints, hasRData]);

  const pinnedTimelinePaths = useMemo(() => {
    return projectedPinnedTimelines.map((tl) => {
      const pts = tl.projectedPlotPoints || [];
      return {
        id: tl.id,
        name: tl.name,
        color: tl.color,
        pnlD: pts.length >= 2 ? solveSmoothing(pts.map((p) => ({ x: p.x, y: p.yPnl }))) : '',
        hrD: pts.length >= 2 ? solveSmoothing(pts.map((p) => ({ x: p.x, y: p.yHr }))) : '',
      };
    });
  }, [projectedPinnedTimelines]);

  const zeroPnlY = useMemo(() => {
    return 100 - ((0 - pnlMin) / pnlRange) * 100;
  }, [pnlMin, pnlRange]);

  const pnlAreaD = useMemo(() => {
    if (points.length < 2 || !pnlPathD) return '';
    return `${pnlPathD} L 100 ${zeroPnlY} L 0 ${zeroPnlY} Z`;
  }, [pnlPathD, points, zeroPnlY]);

  // Multi-timeline pinning, visibility, removal, and custom fork point callbacks
  const handleSelectForkPoint = useCallback((nextFork) => {
    setForkPoint(nextFork || null);
    setPickForkOnChart(false);
    setInspectedDiff(null);
  }, []);

  const handlePinCurrentTimeline = useCallback(() => {
    if (!activeWhatIfOverlay || pinnedTimelines.length >= 3) return;
    const usedColors = new Set(pinnedTimelines.map((t) => t.color));
    const color =
      PINNED_TIMELINE_COLORS.find((c) => !usedColors.has(c)) ||
      PINNED_TIMELINE_COLORS[pinnedTimelines.length % PINNED_TIMELINE_COLORS.length];
    const id = `tl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const name = buildTimelineSnapshotName(
      whatIfMode,
      filterWhatIfParams,
      marketReplayState.configDraft,
      forkPoint
    );
    const snapshot = {
      id,
      name,
      color,
      visible: true,
      mode: whatIfMode,
      kind: activeWhatIfOverlay.kind,
      forkTs: activeWhatIfOverlay.forkTs,
      forkLabel: activeWhatIfOverlay.forkLabel,
      summary: activeWhatIfOverlay.summary,
      plotPoints: activeWhatIfOverlay.plotPoints,
      alignedAtActual: activeWhatIfOverlay.alignedAtActual,
      symbolBreakdown: activeWhatIfOverlay.symbolBreakdown || [],
      tradeDiffs: activeWhatIfOverlay.tradeDiffs || [],
    };
    setPinnedTimelines((prev) => (prev.length >= 3 ? prev : [...prev, snapshot]));
  }, [activeWhatIfOverlay, pinnedTimelines, whatIfMode, filterWhatIfParams, marketReplayState.configDraft, forkPoint]);

  const handleTogglePinnedVisibility = useCallback((id) => {
    setPinnedTimelines((prev) =>
      prev.map((t) => (t.id === id ? { ...t, visible: !t.visible } : t))
    );
  }, []);

  const handleRemovePinnedTimeline = useCallback((id) => {
    setPinnedTimelines((prev) => prev.filter((t) => t.id !== id));
    setFocusedTimelineId((prev) => (prev === id ? 'live' : prev));
    setInspectedDiff(null);
  }, []);

  const handleFocusTimeline = useCallback((id) => {
    setFocusedTimelineId(id);
    setInspectedDiff(null);
  }, []);

  // Market Replay Runner (compact window, fork-scoped when branched, bounded pairs, AbortController, LRU cache)
  const handleRunMarketReplay = useCallback(async () => {
    const draft = marketReplayState.configDraft || {};
    if (!Array.isArray(draft.enabled_signals) || draft.enabled_signals.length === 0) return;

    const caps = whatIfCapabilities || extractWhatIfCapabilities(trades);
    const limit = Math.max(1, Math.min(15, Number(marketReplayState.symbolLimit || 8)));
    const sourceSymbols =
      Array.isArray(caps.topSymbols) && caps.topSymbols.length > 0
        ? caps.topSymbols
        : (Array.isArray(strategyConfig?.symbols) ? strategyConfig.symbols : []);
    const symbols = sourceSymbols.slice(0, limit);
    if (symbols.length === 0) {
      setMarketReplayState((prev) => ({
        ...prev,
        status: 'error',
        error: 'No traded symbols available to replay for this strategy.',
      }));
      return;
    }

    const baseStartTs = windowRange?.startTs ?? caps.minTs ?? (Date.now() - 14 * 86400000);
    const startTs =
      forkPoint && Number.isFinite(forkPoint.ts) && forkPoint.ts > baseStartTs
        ? forkPoint.ts
        : baseStartTs;
    const endTs = windowRange?.endTs ?? caps.maxTs ?? Date.now();
    const days = Math.max(1, Math.min(180, Math.ceil((Math.max(endTs, Date.now()) - startTs) / 86400000) + 1));

    const mergedConfig = {
      ...(strategyConfig || {}),
      ...draft,
      strategy_variants: [],
      paper_starting_balance: startingBalance || strategyConfig?.paper_starting_balance || 10000,
    };

    const cacheKey = JSON.stringify([
      strategyLabel || '',
      symbols,
      Math.floor(startTs / 60000),
      Math.floor(endTs / 60000),
      forkPoint?.ts ? Math.floor(forkPoint.ts / 60000) : 0,
      buildMarketReplayCacheSignature(draft),
    ]);

    const cached = getCachedMarketReplay(cacheKey);
    if (cached) {
      setAxisMode('time');
      setMarketReplayState((prev) => ({
        ...prev,
        status: 'done',
        progress: null,
        error: null,
        result: cached,
        fromCache: true,
      }));
      return;
    }

    marketReplayAbortRef.current?.abort();
    const controller = new AbortController();
    marketReplayAbortRef.current = controller;

    setMarketReplayState((prev) => ({
      ...prev,
      status: 'running',
      progress: {
        phase: 'fetching',
        pct: 2,
        symbol: symbols[0] || null,
        symbolsDone: 0,
        symbolsTotal: symbols.length,
        message: symbols[0]
          ? `Fetching ${symbols[0]} (1/${symbols.length})…`
          : `Fetching ${symbols.length} pairs…`,
      },
      error: null,
      fromCache: false,
    }));

    try {
      const data = await sessionAPI.backtestStream(
        {
          symbols,
          days,
          startTs,
          endTs,
          includeTradeCandles: false,
          config: mergedConfig,
        },
        {
          signal: controller.signal,
          onProgress: (frame) => {
            if (controller.signal.aborted) return;
            setMarketReplayState((prev) => ({
              ...prev,
              progress: frame,
            }));
          },
        }
      );

      if (controller.signal.aborted) return;
      const compactResult = {
        trades: Array.isArray(data?.trades) ? data.trades : [],
        maxDrawdown: Number(data?.maxDrawdown || 0),
        executionTimeMs: Number(data?.executionTimeMs || 0),
      };
      setCachedMarketReplay(cacheKey, compactResult);
      setAxisMode('time');
      setMarketReplayState((prev) => ({
        ...prev,
        status: 'done',
        progress: null,
        error: null,
        result: compactResult,
        fromCache: false,
      }));
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        setMarketReplayState((prev) => ({
          ...prev,
          status: prev.result ? 'done' : 'idle',
          progress: null,
        }));
        return;
      }
      setMarketReplayState((prev) => ({
        ...prev,
        status: 'error',
        progress: null,
        error: err?.response?.data?.message || err?.message || 'Market replay failed',
      }));
    } finally {
      if (marketReplayAbortRef.current === controller) {
        marketReplayAbortRef.current = null;
      }
    }
  }, [marketReplayState.configDraft, marketReplayState.symbolLimit, whatIfCapabilities, trades, strategyConfig, windowRange, startingBalance, strategyLabel, forkPoint?.ts]);

  const handleCancelMarketReplay = useCallback(() => {
    marketReplayAbortRef.current?.abort();
    marketReplayAbortRef.current = null;
    setMarketReplayState((prev) => ({
      ...prev,
      status: prev.result ? 'done' : 'idle',
      progress: null,
    }));
  }, []);

  const handleClearMarketReplay = useCallback(() => {
    marketReplayAbortRef.current?.abort();
    marketReplayAbortRef.current = null;
    setMarketReplayState((prev) => ({
      ...prev,
      status: 'idle',
      progress: null,
      error: null,
      result: null,
      fromCache: false,
    }));
  }, []);

  const handleResetMarketDraft = useCallback(() => {
    marketReplayAbortRef.current?.abort();
    marketReplayAbortRef.current = null;
    setMarketReplayState((prev) => ({
      ...prev,
      status: 'idle',
      progress: null,
      error: null,
      result: null,
      fromCache: false,
      configDraft: buildMarketDraftFromConfig(strategyConfig),
    }));
  }, [strategyConfig]);

  const handleWhatIfFromConfigMarker = useCallback((marker) => {
    const { filterPatch, configPatch } = parseConfigMarkerToWhatIf(marker);
    if (!effectiveShowWhatIf) {
      handleToggleWhatIf();
    }
    if (Object.keys(filterPatch).length > 0) {
      setFilterWhatIfParams({ ...DEFAULT_FILTER_WHAT_IF, ...filterPatch });
    }
    if (Object.keys(configPatch).length > 0) {
      setMarketReplayState((prev) => ({
        ...prev,
        configDraft: {
          ...buildMarketDraftFromConfig(strategyConfig),
          ...configPatch,
        },
      }));
    }
    const needsMarketReplay =
      Array.isArray(configPatch.enabled_signals) ||
      (Object.keys(filterPatch).length === 0 && Object.keys(configPatch).length > 0);
    setWhatIfMode(needsMarketReplay ? 'market' : 'filter');
  }, [effectiveShowWhatIf, handleToggleWhatIf, strategyConfig]);

  // Exact Point Crosshair Interaction Handler (measured strictly against SVG plotRef)
  const handleInteraction = (clientX) => {
    if (!plotRef.current || points.length < 2) return;
    const rect = plotRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;

    const xPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));

    let closestIdx = 0;
    let minDiff = Math.abs(points[0].x - xPct);

    for (let i = 1; i < points.length; i++) {
      const diff = Math.abs(points[i].x - xPct);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }
    setHoverData(points[closestIdx]);
    setFocusedIndex(closestIdx);
  };

  const handleKeyDown = (e) => {
    if (points.length < 2) return;
    const currentIdx = focusedIndex !== null ? focusedIndex : points.length - 1;

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const nextIdx = Math.min(points.length - 1, currentIdx + 1);
      setFocusedIndex(nextIdx);
      setHoverData(points[nextIdx]);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prevIdx = Math.max(0, currentIdx - 1);
      setFocusedIndex(prevIdx);
      setHoverData(points[prevIdx]);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setFocusedIndex(0);
      setHoverData(points[0]);
    } else if (e.key === 'End') {
      e.preventDefault();
      const lastIdx = points.length - 1;
      setFocusedIndex(lastIdx);
      setHoverData(points[lastIdx]);
    } else if (e.key === 'Escape') {
      setHoverData(null);
      setFocusedIndex(null);
    }
  };

  // Modern PointerEvent / Mobile Touch Drag Handlers for Zoom Slider (with Mouse fallback)
  const handleBrushMouseDown = (e, type) => handlePointerDown(e, type);
  const handlePointerDown = (e, type) => {
    e.stopPropagation();
    if (!brushRef.current) return;
    if (e.pointerType !== 'touch' && e.button !== undefined && e.button !== 0) return;

    const pointerId = e.pointerId;
    const isTouch = e.pointerType === 'touch';
    try {
      e.currentTarget.setPointerCapture(pointerId);
    } catch (_) {}

    dragStateRef.current = {
      isDragging: true,
      type,
      startX: e.clientX,
      startY: e.clientY,
      startSpan: [...rangeSpan],
      pointerId,
      isTouch,
      didDrag: !isTouch,
      abortedScroll: false,
    };
    if (!isTouch) {
      setIsDraggingBrush(type);
    }
  };

  const handlePointerMove = (e) => {
    const ds = dragStateRef.current;
    if (!ds.isDragging || ds.abortedScroll || !brushRef.current) return;
    const rect = brushRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;

    const deltaX = e.clientX - ds.startX;
    const deltaY = e.clientY - ds.startY;
    if (!ds.didDrag) {
      if (Math.abs(deltaY) > 6 && Math.abs(deltaY) > Math.abs(deltaX) * 1.2) {
        ds.abortedScroll = true;
        ds.isDragging = false;
        setIsDraggingBrush(false);
        try {
          if (e.currentTarget && ds.pointerId !== null && ds.pointerId !== undefined) {
            e.currentTarget.releasePointerCapture(ds.pointerId);
          }
        } catch (_) {}
        return;
      }
      if (Math.abs(deltaX) < 5) return;
      ds.didDrag = true;
      suppressBrushClickRef.current = true;
      setIsDraggingBrush(ds.type);
    }

    const deltaPct = (deltaX / rect.width) * 100;
    const [start0, start1] = ds.startSpan;
    const type = ds.type;
    const MIN_SPAN = 2.0;

    if (type === 'left') {
      const newStart = Math.max(0, Math.min(start1 - MIN_SPAN, start0 + deltaPct));
      setRangeSpan([newStart, start1]);
      setActivePreset('Custom');
    } else if (type === 'right') {
      const newEnd = Math.min(100, Math.max(start0 + MIN_SPAN, start1 + deltaPct));
      setRangeSpan([start0, newEnd]);
      setActivePreset('Custom');
    } else if (type === 'move') {
      const spanWidth = start1 - start0;
      let newStart = start0 + deltaPct;
      let newEnd = start1 + deltaPct;

      if (newStart < 0) {
        newStart = 0;
        newEnd = spanWidth;
      }
      if (newEnd > 100) {
        newEnd = 100;
        newStart = 100 - spanWidth;
      }
      setRangeSpan([newStart, newEnd]);
      setActivePreset('Custom');
    }
  };

  const handlePointerUp = (e) => {
    if (dragStateRef.current.isDragging) {
      if (dragStateRef.current.didDrag) {
        suppressBrushClickRef.current = true;
        setTimeout(() => { suppressBrushClickRef.current = false; }, 120);
      }
      try {
        if (e.currentTarget && e.pointerId !== undefined) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch (_) {}
      dragStateRef.current.isDragging = false;
      dragStateRef.current.didDrag = false;
      setIsDraggingBrush(false);
    }
  };

  const handleTrackClick = (e) => {
    if (dragStateRef.current.isDragging || suppressBrushClickRef.current || !brushRef.current) return;
    const currentWidth = rangeSpan[1] - rangeSpan[0];
    if (currentWidth >= 99.5) return;
    const rect = brushRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;

    const clickX = e.clientX - rect.left;
    const clickPct = (clickX / rect.width) * 100;

    let newStart = clickPct - currentWidth / 2;
    let newEnd = clickPct + currentWidth / 2;

    if (newStart < 0) {
      newStart = 0;
      newEnd = Math.min(100, currentWidth);
    }
    if (newEnd > 100) {
      newEnd = 100;
      newStart = Math.max(0, 100 - currentWidth);
    }
    setRangeSpan([newStart, newEnd]);
    setActivePreset('Custom');
  };

  // Project configChanges accurately onto BOTH 'time' and 'trade' axis coordinates
  const projectedConfigChanges = useMemo(() => {
    if (!Array.isArray(configChanges) || configChanges.length === 0 || points.length < 2) return [];
    const minTs = points[0].ts || 0;
    const maxTs = points[points.length - 1].ts || Date.now();
    const tsRange = Math.max(1, maxTs - minTs);

    return configChanges
      .filter((cc) => cc && Number.isFinite(cc.ts) && cc.ts >= minTs && cc.ts <= maxTs)
      .map((cc, idx) => {
        let x;
        if (axisMode === 'time') {
          x = ((cc.ts - minTs) / tsRange) * 100;
        } else {
          // Interpolate between surrounding trade points in By Trade mode
          let insertIdx = points.findIndex((pt) => pt.ts >= cc.ts);
          if (insertIdx <= 0) {
            x = points[0].x;
          } else {
            const prevPt = points[insertIdx - 1];
            const nextPt = points[insertIdx];
            const seg = Math.max(1, nextPt.ts - prevPt.ts);
            const t = Math.max(0, Math.min(1, (cc.ts - prevPt.ts) / seg));
            x = prevPt.x + t * (nextPt.x - prevPt.x);
          }
        }
        return { ...cc, _id: cc.id || `cc-${cc.ts}-${idx}`, x: Math.max(0.5, Math.min(99.5, x)) };
      });
  }, [configChanges, points, axisMode]);

  const isZoomed = rangeSpan[1] - rangeSpan[0] < 99.5;
  const zoomPct = Math.round(10000 / Math.max(2.5, rangeSpan[1] - rangeSpan[0]));
  const hasRightAxis = showHitRate || showPf || showSharpe || showSortino || (effectiveShowAvgR && hasRData);

  const handleInteractionRef = useRef(handleInteraction);
  handleInteractionRef.current = handleInteraction;
  const isZoomedRef = useRef(isZoomed);
  isZoomedRef.current = isZoomed;
  const pickForkOnChartRef = useRef(pickForkOnChart);
  pickForkOnChartRef.current = pickForkOnChart;

  // Non-passive wheel listener: zoom strictly via Ctrl/Meta/Shift+Wheel (never accidental plain wheel zoom); horizontal trackpad pans when zoomed
  useEffect(() => {
    const el = plotRef.current;
    if (!el || sortedRawTrades.length < 3) return undefined;
    const onWheel = (e) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const relX = (e.clientX - rect.left) / rect.width;
      const [s, en] = rangeSpanRef.current;
      const span = en - s;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && span < 99.8) {
        e.preventDefault();
        const shift = (e.deltaX / Math.max(120, rect.width)) * span;
        scheduleRangeSpan(s + shift, en + shift, 'Custom');
        return;
      }
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        const factor = Math.exp(Math.max(-180, Math.min(180, e.deltaY)) * 0.0022);
        handleZoomByFactor(factor, Math.max(0, Math.min(1, relX)));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [sortedRawTrades.length, scheduleRangeSpan, handleZoomByFactor]);

  // Native non-passive touch handlers on plotRef:
  // - 2-finger pinch zoom (never 1-finger zoom)
  // - 1-finger tap or 220ms hold-scrub sets/moves crosshair EVEN WHEN ZOOMED IN
  // - 1-finger horizontal drag pans when zoomed; vertical drag yields smoothly to page scroll
  useEffect(() => {
    const el = plotRef.current;
    if (!el || sortedRawTrades.length < 2) return undefined;

    const getTouchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);

    const startPinch = (t0, t1) => {
      const g = plotTouchRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }
      const rect = el.getBoundingClientRect();
      const midX = (t0.clientX + t1.clientX) / 2;
      g.mode = 'pinch';
      g.pinchStartDist = Math.max(12, getTouchDist(t0, t1));
      g.pinchStartSpan = [...rangeSpanRef.current];
      g.pinchAnchorFrac = Math.max(0, Math.min(1, (midX - rect.left) / Math.max(1, rect.width)));
      setIsPanningPlot(false);
    };

    const onTouchStart = (e) => {
      const g = plotTouchRef.current;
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
        g.panStartSpan = [...rangeSpanRef.current];

        g.holdTimer = window.setTimeout(() => {
          g.holdTimer = 0;
          if (g.mode === 'undecided') {
            g.mode = 'crosshair';
            setIsPanningPlot(false);
            handleInteractionRef.current?.(g.startX);
          }
        }, 220);
      }
    };

    const onTouchMove = (e) => {
      const g = plotTouchRef.current;
      if (e.touches.length >= 2) {
        e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        if (g.mode !== 'pinch') {
          startPinch(t0, t1);
          return;
        }
        const dist = Math.max(12, getTouchDist(t0, t1));
        const scaleRatio = g.pinchStartDist / dist;
        const [s0, e0] = g.pinchStartSpan;
        const baseSpan = e0 - s0;
        const nextSpan = Math.max(2.5, Math.min(100, baseSpan * scaleRatio));
        const anchorVal = s0 + g.pinchAnchorFrac * baseSpan;
        const nextStart = anchorVal - g.pinchAnchorFrac * nextSpan;
        scheduleRangeSpan(nextStart, nextStart + nextSpan, nextSpan >= 99.8 ? 'ALL' : 'Custom');
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const dx = t.clientX - g.startX;
        const dy = t.clientY - g.startY;

        if (g.mode === 'crosshair') {
          e.preventDefault();
          handleInteractionRef.current?.(t.clientX);
          return;
        }

        if (g.mode === 'undecided') {
          if (Math.hypot(dx, dy) < 6) return;
          if (g.holdTimer) {
            clearTimeout(g.holdTimer);
            g.holdTimer = 0;
          }
          if (Math.abs(dx) >= Math.abs(dy) * 0.8) {
            if (isZoomedRef.current && !pickForkOnChartRef.current) {
              g.mode = 'pan';
              setIsPanningPlot(true);
            } else {
              g.mode = 'crosshair';
              handleInteractionRef.current?.(t.clientX);
              return;
            }
          } else {
            g.mode = 'scroll';
            return;
          }
        }

        if (g.mode === 'pan') {
          e.preventDefault();
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0) return;
          const [s0, e0] = g.panStartSpan;
          const span = e0 - s0;
          const deltaPct = -(dx / rect.width) * span;
          scheduleRangeSpan(s0 + deltaPct, e0 + deltaPct, 'Custom');
        }
      }
    };

    const onTouchEnd = (e) => {
      const g = plotTouchRef.current;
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
          g.panStartSpan = [...rangeSpanRef.current];
          setIsPanningPlot(true);
        } else {
          g.mode = 'idle';
        }
        return;
      }

      if (e.touches.length === 0) {
        if (g.mode === 'undecided' && e.changedTouches.length > 0) {
          setIsPanningPlot(false);
          handleInteractionRef.current?.(e.changedTouches[0].clientX);
        } else if (g.mode === 'pan') {
          setIsPanningPlot(false);
        }
        g.mode = 'idle';
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      if (plotTouchRef.current.holdTimer) {
        clearTimeout(plotTouchRef.current.holdTimer);
        plotTouchRef.current.holdTimer = 0;
      }
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [sortedRawTrades.length, scheduleRangeSpan]);

  // Direct pointer drag-to-pan on plot when zoomed in (desktop; click without drag snaps crosshair)
  const handlePlotPointerDown = (e) => {
    if (e.pointerType === 'touch' || !isZoomed || e.button !== 0) return;
    plotPanRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startSpan: [...rangeSpanRef.current],
      pointerId: e.pointerId,
    };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
  };

  const handlePlotPointerMove = (e) => {
    if (e.pointerType === 'touch') return;
    if (plotPanRef.current.active && plotRef.current) {
      const rect = plotRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const dx = e.clientX - plotPanRef.current.startX;
      if (!plotPanRef.current.moved && Math.abs(dx) <= 4) {
        return;
      }
      if (!plotPanRef.current.moved) {
        plotPanRef.current.moved = true;
        setIsPanningPlot(true);
      }
      const [s0, e0] = plotPanRef.current.startSpan;
      const span = e0 - s0;
      const deltaPct = -(dx / rect.width) * span;
      scheduleRangeSpan(s0 + deltaPct, e0 + deltaPct, 'Custom');
      return;
    }
    handleInteraction(e.clientX);
  };

  const handlePlotPointerUp = (e) => {
    if (plotPanRef.current.active) {
      const wasMoved = plotPanRef.current.moved;
      plotPanRef.current.active = false;
      plotPanRef.current.moved = false;
      setIsPanningPlot(false);
      try {
        if (e.pointerId !== undefined) e.currentTarget.releasePointerCapture(e.pointerId);
      } catch (_) {}
      if (!wasMoved && e.pointerType !== 'touch') {
        handleInteraction(e.clientX);
      }
    }
  };

  // Click on chart plot to drop custom What-If branch anchor when Pick mode is active
  const handlePlotClick = (e) => {
    if (!pickForkOnChart || !plotRef.current || points.length < 2) return;
    if (shouldIgnoreTapClick(e)) return;
    const rect = plotRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    let closestIdx = 0;
    let minDiff = Math.abs(points[0].x - xPct);
    for (let i = 1; i < points.length; i++) {
      const diff = Math.abs(points[i].x - xPct);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }
    const pt = points[closestIdx];
    let resolvedRawIdx = pt.rawIndex;
    if (filteredTradeItems.length > 0 && Number.isFinite(pt.ts)) {
      const foundRaw = filteredTradeItems.findIndex((item) => item.exitTs >= pt.ts);
      if (foundRaw >= 0) resolvedRawIdx = foundRaw;
    }
    handleSelectForkPoint({
      ts: pt.ts,
      rawIndex: resolvedRawIdx,
      label: pt.isBucket
        ? `Bucket #${pt.tradeIndex}`
        : `Trade #${resolvedRawIdx + 1} (${pt.symbol})`,
    });
  };

  // Keep hoverData aligned dynamically to zoomed/filtered points instead of stale snapshot coordinates
  const hoverData = useMemo(() => {
    if (!rawHoverData || points.length === 0) return null;
    const exactIdx = points[rawHoverData.rawIndex];
    if (exactIdx && exactIdx.ts === rawHoverData.ts && exactIdx.tradeIndex === rawHoverData.tradeIndex) {
      return exactIdx;
    }
    const minTs = points[0].ts;
    const maxTs = points[points.length - 1].ts;
    if (Number.isFinite(rawHoverData.ts) && (rawHoverData.ts < minTs || rawHoverData.ts > maxTs)) {
      return null;
    }
    let closest = points[0];
    let minDiff = Math.abs((closest.ts || 0) - (rawHoverData.ts || 0));
    for (let i = 1; i < points.length; i++) {
      const diff = Math.abs((points[i].ts || 0) - (rawHoverData.ts || 0));
      if (diff < minDiff) {
        minDiff = diff;
        closest = points[i];
      }
    }
    return closest;
  }, [rawHoverData, points]);

  if (!trades || trades.length < 2) {
    return (
      <div style={{ height: `${height}px` }} className="flex flex-col items-center justify-center bg-surface/20 border border-border/40 rounded-2xl border-dashed">
        <span className="text-[10px] text-dim font-bold uppercase tracking-widest">Insufficient Trade History for Performance Overlay</span>
      </div>
    );
  }

  const safeFocusedIndex = focusedIndex !== null && points.length > 0
    ? Math.max(0, Math.min(points.length - 1, focusedIndex))
    : null;
  const activePointIndex = hoverData
    ? hoverData.rawIndex
    : (safeFocusedIndex !== null ? safeFocusedIndex : points.length - 1);
  const activePoint = hoverData || (safeFocusedIndex !== null ? points[safeFocusedIndex] : points[points.length - 1]);
  const zoomAnchorFrac = (hoverData || safeFocusedIndex !== null) && activePoint && Number.isFinite(activePoint.x)
    ? Math.max(0, Math.min(1, activePoint.x / 100))
    : 0.5;

  // Resolve active focused alternate timeline (Live draft or one of the pinned timelines)
  const focusedPinned =
    focusedTimelineId !== 'live'
      ? projectedPinnedTimelines.find((t) => t.id === focusedTimelineId) || null
      : null;
  const focusedAlignedPoints = focusedPinned ? focusedPinned.projectedAligned : whatIfAlignedPoints;
  const focusedTimelineColor = focusedPinned ? focusedPinned.color : '#a78bfa';
  const focusedTimelineKind = focusedPinned ? focusedPinned.kind : activeWhatIfOverlay?.kind;
  const focusedTimelineLabel = focusedPinned ? focusedPinned.name : 'What-If';
  const focusedTradeDiffs = focusedPinned
    ? (focusedPinned.tradeDiffs || [])
    : (activeWhatIfOverlay?.tradeDiffs || []);

  const activeWhatIfPoint =
    focusedAlignedPoints && activePointIndex !== undefined && activePointIndex !== null
      ? focusedAlignedPoints[activePointIndex] || null
      : null;

  // Match currently hovered/selected single trade to a What-If diff for instant candlestick jump
  const activeMatchedDiff =
    effectiveShowWhatIf && activePoint && !activePoint.isBucket && focusedTradeDiffs.length > 0
      ? focusedTradeDiffs.find(
          (d) =>
            d.symbol === activePoint.symbol &&
            Number.isFinite(d.exitTs) &&
            Math.abs(d.exitTs - activePoint.ts) < 60000
        ) || null
      : null;

  const cfgCount = totalConfigChangesCount ?? configChanges.length;

  const mainChartContent = (
    <div className={cn("flex flex-col gap-1.5 sm:gap-2 w-full select-none min-w-0", isFullscreen && "h-full min-h-0")}>
      {/* Top Controls Bar: Mobile-friendly single-row scrollable controls */}
      <div className="flex items-center justify-between gap-2 px-0.5 overflow-x-auto no-scrollbar text-xs font-mono shrink-0">
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Axis Mode Switcher */}
          <div className="flex items-center bg-surface/60 border border-border/40 rounded-lg p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setAxisMode('time')}
              className={cn(
                "px-2 py-0.5 min-h-[26px] rounded text-[10px] font-bold uppercase transition-all cursor-pointer whitespace-nowrap",
                axisMode === 'time' ? "bg-accent/20 text-accent font-black" : "text-dim hover:text-text"
              )}
            >
              By Time
            </button>
            <button
              type="button"
              onClick={() => setAxisMode('trade')}
              className={cn(
                "px-2 py-0.5 min-h-[26px] rounded text-[10px] font-bold uppercase transition-all cursor-pointer whitespace-nowrap",
                axisMode === 'trade' ? "bg-accent/20 text-accent font-black" : "text-dim hover:text-text"
              )}
            >
              By Trade
            </button>
          </div>

          {/* Grouping Mode Switcher */}
          <div className="flex items-center bg-surface/40 border border-border/30 rounded-lg p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setGroupingMode(groupingMode === 'grouped' ? 'raw' : 'grouped')}
              title={isGrouped ? "Grouped Points Active (Click for All Raw Points)" : "Show Grouped Points"}
              className={cn(
                "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded text-[9.5px] font-bold transition-all cursor-pointer whitespace-nowrap",
                isGrouped ? "bg-accent/20 text-accent font-black border border-accent/30" : "text-dim/60 hover:text-text"
              )}
            >
              <Layers size={11} /> {isGrouped ? "Grouped" : "Raw"}
            </button>
          </div>

          {/* Time Zoom Range Presets */}
          <div className="flex items-center bg-surface/40 border border-border/30 rounded-lg p-0.5 shrink-0">
            {['1W', '1M', '3M', '6M', 'YTD', '1Y', 'ALL'].map(p => (
              <button
                key={p}
                type="button"
                onClick={() => handlePresetSelect(p)}
                className={cn(
                  "px-1.5 py-0.5 min-h-[26px] rounded text-[9.5px] font-bold transition-all cursor-pointer",
                  activePreset === p ? "bg-surface border border-border/40 text-text font-black" : "text-dim/60 hover:text-text"
                )}
              >
                {p}
              </button>
            ))}
          </div>

          {/* Smooth Zoom Controls */}
          <div className="flex items-center bg-surface/40 border border-border/30 rounded-lg p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => handleZoomByFactor(1.4, zoomAnchorFrac)}
              disabled={!isZoomed}
              data-testid="perf-zoom-out"
              aria-label="Zoom out chart"
              className="w-6 h-6 rounded inline-flex items-center justify-center text-dim hover:text-text disabled:opacity-35 cursor-pointer disabled:cursor-default"
            >
              <ZoomOut size={11} />
            </button>
            <button
              type="button"
              onClick={() => handleZoomByFactor(0.68, zoomAnchorFrac)}
              disabled={rangeSpan[1] - rangeSpan[0] <= 2.6}
              data-testid="perf-zoom-in"
              aria-label="Zoom in chart"
              className="w-6 h-6 rounded inline-flex items-center justify-center text-dim hover:text-text disabled:opacity-35 cursor-pointer disabled:cursor-default"
            >
              <ZoomIn size={11} />
            </button>
            {isZoomed && (
              <button
                type="button"
                onClick={handleResetZoom}
                data-testid="perf-zoom-reset"
                aria-label="Reset chart zoom"
                className="px-1 h-6 rounded inline-flex items-center gap-0.5 text-[9.5px] font-bold text-accent hover:bg-surface cursor-pointer"
              >
                <RotateCcw size={10} />
                <span>{zoomPct}%</span>
              </button>
            )}
          </div>
        </div>

        {/* Action controls & Interactive Series Toggles (works inline AND inside Fullscreen) */}
        <div className="flex items-center gap-1.5 shrink-0 text-[10px]">
          {onToggleSeries ? (
            <>
              <button
                type="button"
                onClick={() => onToggleSeries('showPnl')}
                aria-label="Toggle PnL series"
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                  showPnl ? "bg-green/10 border-green/30 text-green font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                <span className="w-2 h-0.5 bg-green rounded-full inline-block" /> PnL
              </button>
              <button
                type="button"
                onClick={() => onToggleSeries('showHitRate')}
                aria-label="Toggle Hit Rate series"
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                  showHitRate ? "bg-accent/10 border-accent/30 text-accent font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                <span className="w-2 h-0.5 bg-accent rounded-full inline-block" /> WR%
              </button>
              {isFullscreen && (
                <>
                  <button
                    type="button"
                    onClick={() => onToggleSeries('showPf')}
                    aria-label="Toggle Profit Factor series"
                    className={cn(
                      "px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                      showPf ? "bg-purple/10 border-purple/40 text-purple font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                    )}
                  >
                    PF
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleSeries('showSharpe')}
                    aria-label="Toggle Sharpe series"
                    className={cn(
                      "px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                      showSharpe ? "bg-amber/10 border-amber/40 text-amber font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                    )}
                  >
                    Sh
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleSeries('showSortino')}
                    aria-label="Toggle Sortino series"
                    className={cn(
                      "px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                      showSortino ? "bg-accent/10 border-accent/40 text-accent font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                    )}
                  >
                    So
                  </button>
                </>
              )}
              {hasRData && (
                <button
                  type="button"
                  onClick={() => onToggleSeries('showAvgR')}
                  data-testid="perf-overlay-toggle-avgr"
                  aria-label="Toggle Average R series"
                  aria-pressed={effectiveShowAvgR}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                    effectiveShowAvgR ? "bg-accent/10 border-accent/40 text-accent font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                  )}
                >
                  <span className="w-2 h-0.5 bg-accent rounded-full inline-block" /> Avg R
                </button>
              )}
              <button
                type="button"
                onClick={() => onToggleSeries('showStreaks')}
                data-testid="perf-overlay-toggle-streaks"
                aria-label="Toggle Streaks overlay"
                aria-pressed={effectiveShowStreaks}
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                  effectiveShowStreaks ? "bg-green/10 border-green/40 text-text font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                <Flame size={10} className={effectiveShowStreaks ? "text-amber" : "text-dim/60"} /> Streaks
              </button>
              <button
                type="button"
                onClick={() => onToggleSeries('showConfigMarkers')}
                data-testid="perf-fullscreen-toggle-cfg"
                aria-label="Toggle Config Changes overlay"
                aria-pressed={showConfigMarkers}
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                  showConfigMarkers ? "bg-amber/10 border-amber/45 text-amber font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                Cfg{cfgCount > 0 ? ` (${cfgCount})` : ''}
              </button>
              <button
                type="button"
                onClick={handleToggleWhatIf}
                data-testid="perf-overlay-toggle-whatif"
                aria-label="Toggle What-If simulator"
                aria-pressed={effectiveShowWhatIf}
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                  effectiveShowWhatIf || activeWhatIfOverlay
                    ? "bg-purple/15 border-purple/50 text-accent font-bold"
                    : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                <FlaskConical size={10} /> What-If
              </button>
            </>
          ) : (
            <>
              {showPnl && <span className="flex items-center gap-1 whitespace-nowrap"><span className="w-2 h-0.5 bg-green rounded-full inline-block" /> PnL</span>}
              {showHitRate && <span className="flex items-center gap-1 whitespace-nowrap"><span className="w-2 h-0.5 bg-accent rounded-full inline-block" /> WR%</span>}
              {showPf && <span className="flex items-center gap-1 whitespace-nowrap"><span className="w-2 h-0.5 bg-purple rounded-full inline-block" /> PF</span>}
              {showSharpe && <span className="flex items-center gap-1 whitespace-nowrap"><span className="w-2 h-0.5 bg-amber rounded-full inline-block" /> Sh</span>}
              {showSortino && <span className="flex items-center gap-1 whitespace-nowrap"><span className="w-2 h-0.5 bg-accent rounded-full inline-block" /> So</span>}
              {hasRData && (
                <button
                  type="button"
                  onClick={() => setLocalShowAvgR((v) => !v)}
                  data-testid="perf-overlay-toggle-avgr"
                  aria-pressed={effectiveShowAvgR}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                    effectiveShowAvgR ? "bg-accent/10 border-accent/40 text-accent font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                  )}
                >
                  <span className="w-2 h-0.5 bg-accent rounded-full inline-block" /> Avg R
                </button>
              )}
              <button
                type="button"
                onClick={() => setLocalShowStreaks((v) => !v)}
                data-testid="perf-overlay-toggle-streaks"
                aria-pressed={effectiveShowStreaks}
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                  effectiveShowStreaks ? "bg-green/10 border-green/40 text-text font-bold" : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                <Flame size={10} className={effectiveShowStreaks ? "text-amber" : "text-dim/60"} /> Streaks
              </button>
              <button
                type="button"
                onClick={handleToggleWhatIf}
                data-testid="perf-overlay-toggle-whatif"
                aria-pressed={effectiveShowWhatIf}
                className={cn(
                  "flex items-center gap-1 px-1.5 py-0.5 min-h-[26px] rounded border transition-all cursor-pointer whitespace-nowrap",
                  effectiveShowWhatIf || activeWhatIfOverlay
                    ? "bg-purple/15 border-purple/50 text-accent font-bold"
                    : "bg-surface/30 border-border/20 text-dim/60 hover:text-text"
                )}
              >
                <FlaskConical size={10} /> What-If
              </button>
            </>
          )}

          {/* Fullscreen Expansion Toggle */}
          <button
            type="button"
            onClick={() => setIsFullscreen(!isFullscreen)}
            aria-label="Toggle full screen chart view"
            title="Toggle Fullscreen Chart View"
            className="w-7 h-7 rounded-lg bg-surface/60 border border-border/40 text-dim hover:text-text hover:bg-surface inline-flex items-center justify-center transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none shrink-0"
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>

      {/* Compact Active Point + Streak Readout Strip */}
      <div className="flex items-center justify-between gap-2 px-0.5 overflow-x-auto no-scrollbar text-[10.5px] font-mono tabular-nums shrink-0">
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[9.5px] text-dim/85 uppercase tracking-wider font-sans font-bold bg-surface/50 border border-border/30 px-1.5 py-0.5 rounded-md whitespace-nowrap">
            {hoverData || focusedIndex !== null
              ? (activePoint?.isBucket ? `Bucket (${activePoint?.bucketTradeCount})` : `Trade #${activePoint?.tradeIndex} (${activePoint?.symbol})`)
              : 'Totals'}
          </span>
          {showPnl && (
            <span className={cn("font-bold whitespace-nowrap", (activePoint?.cumPnl || 0) >= 0 ? "text-green" : "text-red")}>
              PnL: {fmtUSD(activePoint?.cumPnl)}
            </span>
          )}
          {showHitRate && (
            <span className="font-bold text-accent whitespace-nowrap">
              WR: {Number(activePoint?.hitRate || 0).toFixed(1)}%
            </span>
          )}
          {showPf && (
            <span className="font-bold text-accent whitespace-nowrap">
              PF: {Number(activePoint?.pf || 0).toFixed(2)}
            </span>
          )}
          {showSharpe && (
            <span className="font-bold text-amber whitespace-nowrap">
              Sh: {Number(activePoint?.sharpe || 0).toFixed(2)}
            </span>
          )}
          {showSortino && (
            <span className="font-bold text-accent whitespace-nowrap">
              So: {Number(activePoint?.sortino || 0).toFixed(2)}
            </span>
          )}
          {effectiveShowAvgR && hasRData && (
            <span className="font-bold text-accent whitespace-nowrap">
              Avg R: {fmtR(activePoint?.avgR || 0, 2)} ({fmtR(activePoint?.cumR || 0, 1)})
            </span>
          )}
          {effectiveShowStreaks && (
            <span className={cn("font-bold whitespace-nowrap", (activePoint?.streakSigned || 0) > 0 ? "text-green" : (activePoint?.streakSigned || 0) < 0 ? "text-red" : "text-dim")}>
              Streak: {fmtSignedStreakLabel(activePoint?.streakSigned)}
            </span>
          )}
          {activeWhatIfPoint && showPnl && (
            <span
              data-testid="perf-whatif-readout"
              className="font-bold whitespace-nowrap"
              style={{ color: focusedTimelineColor }}
            >
              {focusedTimelineLabel}: {fmtUSD(activeWhatIfPoint.cumPnl)}
              <span className={cn("ml-1 text-[9.5px]", (activeWhatIfPoint.cumPnl - (activePoint?.cumPnl || 0)) >= 0 ? "text-green" : "text-red")}>
                ({(activeWhatIfPoint.cumPnl - (activePoint?.cumPnl || 0)) >= 0 ? '+' : ''}{fmtUSD(activeWhatIfPoint.cumPnl - (activePoint?.cumPnl || 0))})
              </span>
            </span>
          )}
          {activeMatchedDiff && (
            <button
              type="button"
              data-testid="perf-whatif-open-candles"
              onClick={() => setInspectedDiff(activeMatchedDiff)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-purple/40 bg-purple/15 hover:bg-purple/25 text-text text-[9.5px] font-sans font-semibold cursor-pointer whitespace-nowrap"
              title="Inspect entry & exit candlestick diff for this trade"
            >
              <CandlestickChart size={10} />
              Candles
            </button>
          )}
        </div>
        {effectiveShowStreaks && streakSummary && (
          <div data-testid="perf-streak-summary" className="flex items-center gap-2 text-[10px] shrink-0">
            <span className="text-green font-semibold whitespace-nowrap">Max {streakSummary.maxWinStreak}W</span>
            <span className="text-red font-semibold whitespace-nowrap">Max {streakSummary.maxLossStreak}L</span>
            <span className="text-dim whitespace-nowrap hidden sm:inline">Avg {streakSummary.avgWinStreak}W/{streakSummary.avgLossStreak}L</span>
            <span className={cn("font-semibold whitespace-nowrap", streakSummary.currentStreak > 0 ? "text-green" : streakSummary.currentStreak < 0 ? "text-red" : "text-dim")}>
              Now {fmtSignedStreakLabel(streakSummary.currentStreak)}
            </span>
          </div>
        )}
      </div>

      {/* Chart Frame: Thin Separated Y-Axis Gutters + Unobstructed Center Plot (ZERO overlay!) */}
      <div
        ref={containerRef}
        className={cn(
          "relative w-full overflow-hidden rounded-xl border border-border/30 bg-surface/20 px-1.5 py-2 sm:px-2 flex items-stretch gap-2 sm:gap-2.5 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none tab-focus-ring",
          isFullscreen && "flex-1 min-h-[200px]"
        )}
        style={{ height: isFullscreen ? undefined : `${height}px` }}
        onMouseLeave={() => { setHoverData(null); }}
        onKeyDown={handleKeyDown}
        tabIndex={0}
        role="region"
        aria-label={`Strategy Performance Overlay chart with ${points.length} points. Active Trade #${activePoint?.tradeIndex}: Cumulative PnL ${fmtUSD(activePoint?.cumPnl)}, Hit Rate ${Number(activePoint?.hitRate || 0).toFixed(1)}%. Use Left and Right arrow keys to step through trade points.`}
      >
        {/* Ultra-Thin Left Y-Axis Gutter (Outside plot, separated by gap) */}
        <div
          data-testid="perf-y-axis-left"
          className="shrink-0 w-[38px] sm:w-[44px] pr-1.5 border-r border-border/25 flex flex-col justify-between text-right text-[8.5px] font-mono tabular-nums text-dim/85 leading-none pointer-events-none select-none py-0.5"
        >
          <span>{fmtThinAxisUsd(pnlMax)}</span>
          <span>{fmtThinAxisUsd((pnlMax + pnlMin) / 2)}</span>
          <span>{fmtThinAxisUsd(pnlMin)}</span>
        </div>

        {/* Center Plot Area (100% Unobstructed — smooth pan/zoom/pinch/crosshair/fork-pick) */}
        <div
          ref={plotRef}
          onClick={handlePlotClick}
          className={cn(
            "relative flex-1 min-w-0 h-full",
            pickForkOnChart
              ? "cursor-crosshair touch-none"
              : isZoomed
                ? (isPanningPlot ? "cursor-grabbing touch-none" : "cursor-grab touch-pan-y")
                : "touch-pan-y"
          )}
          onPointerDown={handlePlotPointerDown}
          onPointerMove={handlePlotPointerMove}
          onPointerUp={handlePlotPointerUp}
          onPointerCancel={handlePlotPointerUp}
        >
          {pickForkOnChart && (
            <div
              data-testid="perf-whatif-pick-banner"
              className="absolute top-1.5 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-surface/95 border border-purple/55 shadow-lg text-[10px] font-sans text-text whitespace-nowrap"
              onClick={(e) => e.stopPropagation()}
            >
              <GitBranch size={11} className="text-accent shrink-0" />
              <span>Click any point on the curve to set branch point</span>
              <button
                type="button"
                onClick={() => setPickForkOnChart(false)}
                className="text-dim hover:text-text underline text-[9.5px] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
          <svg className="w-full h-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
            <defs>
              <linearGradient id={`${pnlGradientId}-pos`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-green)" stopOpacity="0.18" />
                <stop offset="100%" stopColor="var(--color-green)" stopOpacity="0.0" />
              </linearGradient>
              <linearGradient id={`${pnlGradientId}-neg`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-red)" stopOpacity="0.18" />
                <stop offset="100%" stopColor="var(--color-red)" stopOpacity="0.0" />
              </linearGradient>
              <filter id={`${chartId}-glow`} x="-10%" y="-10%" width="120%" height="120%">
                <feGaussianBlur stdDeviation="0.15" result="blur" />
                <feComposite in="SourceGraphic" in2="blur" operator="over" />
              </filter>
            </defs>

            {/* Background Grid Lines */}
            {[0, 25, 50, 75, 100].map(y => (
              <g key={y}>
                <line
                  x1="0" y1={y} x2="100" y2={y}
                  stroke="var(--color-border)"
                  strokeWidth="0.25"
                  strokeDasharray="1,3"
                  opacity="0.35"
                />
              </g>
            ))}

            {showPnl && (
              <line
                x1="0" y1={zeroPnlY} x2="100" y2={zeroPnlY}
                stroke="var(--color-text)"
                strokeWidth="0.4"
                strokeDasharray="2,2"
                opacity="0.3"
              />
            )}

            {showPnl && pnlAreaD && (
              <path
                d={pnlAreaD}
                fill={`url(#${pnlGradientId}-${(activePoint?.cumPnl || 0) >= 0 ? 'pos' : 'neg'})`}
              />
            )}

            {showPnl && pnlPathD && (
              <path
                d={pnlPathD}
                fill="none"
                stroke={(activePoint?.cumPnl || 0) >= 0 ? 'var(--color-green)' : 'var(--color-red)'}
                strokeWidth="0.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {showPf && pfPathD && (
              <path
                d={pfPathD}
                fill="none"
                stroke="var(--color-purple)"
                strokeWidth="0.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {showSharpe && sharpePathD && (
              <path
                d={sharpePathD}
                fill="none"
                stroke="var(--color-amber)"
                strokeWidth="0.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {showSortino && sortinoPathD && (
              <path
                d={sortinoPathD}
                fill="none"
                stroke="#06b6d4"
                strokeWidth="0.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {showHitRate && hrPathD && (
              <path
                d={hrPathD}
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth="0.6"
                strokeDasharray={showPnl ? '2.5,2' : 'none'}
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {effectiveShowAvgR && avgRPathD && (
              <path
                d={avgRPathD}
                fill="none"
                stroke="#ec4899"
                strokeWidth="0.55"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {/* Pinned Alternate Timelines (up to 3 distinct restrained dashed curves) */}
            {pinnedTimelinePaths.map((tl) => {
              const isFocused = focusedTimelineId === tl.id;
              return (
                <g key={tl.id} data-testid={`perf-whatif-pinned-path-${tl.id}`}>
                  {showPnl && tl.pnlD && (
                    <path
                      d={tl.pnlD}
                      fill="none"
                      stroke={tl.color}
                      strokeWidth={isFocused ? "0.7" : "0.5"}
                      strokeDasharray="2.4,1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={isFocused ? "0.98" : "0.74"}
                    />
                  )}
                  {showHitRate && tl.hrD && isFocused && (
                    <path
                      d={tl.hrD}
                      fill="none"
                      stroke={tl.color}
                      strokeWidth="0.4"
                      strokeDasharray="1.2,1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity="0.6"
                    />
                  )}
                </g>
              );
            })}

            {/* What-If Live Draft Ghost Curves (Dashed Purple) */}
            {showPnl && whatIfPnlPathD && (
              <path
                data-testid="perf-whatif-pnl-path"
                d={whatIfPnlPathD}
                fill="none"
                stroke="#a78bfa"
                strokeWidth={focusedTimelineId === 'live' ? "0.68" : "0.48"}
                strokeDasharray="2.2,1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={focusedTimelineId === 'live' ? "1" : "0.72"}
                filter={`url(#${chartId}-glow)`}
              />
            )}

            {showHitRate && whatIfHrPathD && (
              <path
                data-testid="perf-whatif-hr-path"
                d={whatIfHrPathD}
                fill="none"
                stroke="#c4b5fd"
                strokeWidth="0.45"
                strokeDasharray="1.4,1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={focusedTimelineId === 'live' ? "0.82" : "0.45"}
              />
            )}

            {effectiveShowAvgR && whatIfAvgRPathD && (
              <path
                data-testid="perf-whatif-avgr-path"
                d={whatIfAvgRPathD}
                fill="none"
                stroke="#d8b4fe"
                strokeWidth="0.45"
                strokeDasharray="1.4,1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={focusedTimelineId === 'live' ? "0.85" : "0.45"}
              />
            )}

            {/* Custom Branch / Fork Anchor Guide Line */}
            {forkMarker && (
              <line
                data-testid="perf-whatif-fork-line"
                x1={forkMarker.x}
                y1="0"
                x2={forkMarker.x}
                y2="100"
                stroke="#a78bfa"
                strokeWidth="0.55"
                strokeDasharray="1.6,1.6"
                opacity="0.9"
              />
            )}

            {/* Dedicated Bottom Streak Analysis Polarity Ribbon (when Streaks ON) */}
            {effectiveShowStreaks && (
              <g data-testid="perf-streak-bars">
                <line x1="0" y1="88" x2="100" y2="88" stroke="var(--color-border)" strokeWidth="0.25" strokeDasharray="1,2" opacity="0.5" />
                {points.map((pt, i) => {
                  const st = pt.streakSigned || 0;
                  if (st === 0) return null;
                  const maxAbs = streakSummary?.maxAbsStreak || 1;
                  const mag = Math.max(1.8, (Math.abs(st) / maxAbs) * 9.5);
                  const w = Math.max(0.45, Math.min(2.2, 72 / Math.max(10, points.length)));
                  const yTop = st > 0 ? 88 - mag : 88;
                  return (
                    <rect
                      key={`streak-bar-${i}`}
                      x={Math.max(0, pt.x - w / 2)}
                      y={yTop}
                      width={w}
                      height={mag}
                      fill={st > 0 ? "var(--color-green)" : "var(--color-red)"}
                      opacity={activePoint?.tradeIndex === pt.tradeIndex ? "1" : "0.68"}
                    />
                  );
                })}
              </g>
            )}

            {/* Bottom Baseline Win/Loss Markers */}
            {!effectiveShowStreaks && points.map((pt, i) => {
              const isWin = pt.pnl > 0;
              const isLoss = pt.pnl < 0;
              if (!isWin && !isLoss) return null;

              return (
                <circle
                  key={`wl-marker-${i}`}
                  cx={pt.x}
                  cy={96}
                  r={points.length > 300 ? "0.8" : "1.2"}
                  fill={isWin ? "var(--color-green)" : "var(--color-red)"}
                  opacity={activePoint?.tradeIndex === pt.tradeIndex ? "1" : "0.6"}
                />
              );
            })}

            {/* Config Change Event Markers (accurately projected in both By Time & By Trade) */}
            {projectedConfigChanges.map((cc) => {
              const isSelected = activeConfigDiff?.ts === cc.ts;
              return (
                <g
                  key={cc._id}
                  data-testid={`perf-config-marker-${cc._id}`}
                  className="cursor-pointer group/marker"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (shouldIgnoreTapClick(e)) return;
                    setActiveConfigDiff(isSelected ? null : cc);
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`Config change at ${new Date(cc.ts).toLocaleTimeString()}: ${cc.label || 'Parameters updated'}. Click to view diff.`}
                >
                  <line
                    x1={cc.x} y1="0" x2={cc.x} y2="100"
                    stroke="var(--color-amber)"
                    strokeWidth={isSelected ? "0.8" : "0.45"}
                    strokeDasharray="2,2"
                    className="opacity-85 group-hover/marker:opacity-100"
                  />
                </g>
              );
            })}

            {/* Vertical & Horizontal Crosshair Guide Lines */}
            {activePoint && (
              <g>
                <line x1={activePoint.x} y1="0" x2={activePoint.x} y2="100" stroke="var(--color-accent)" strokeWidth="0.4" strokeDasharray="1.5,1.5" opacity="0.8" />
                {showPnl && (
                  <line x1="0" y1={activePoint.yPnl} x2="100" y2={activePoint.yPnl} stroke="var(--color-accent)" strokeWidth="0.25" strokeDasharray="1,2" opacity="0.4" />
                )}
              </g>
            )}
          </svg>

          {/* Crisp Non-Distorted Config Change Pins on Top Rail */}
          {projectedConfigChanges.length > 0 && (
            <div className="absolute inset-x-0 top-0 h-5 pointer-events-none z-20">
              {projectedConfigChanges.map((cc) => {
                const isSelected = activeConfigDiff?.ts === cc.ts;
                return (
                  <button
                    key={`pin-${cc._id}`}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (shouldIgnoreTapClick(e)) return;
                      setActiveConfigDiff(isSelected ? null : cc);
                    }}
                    title={`${cc.label || 'Config change'} (${new Date(cc.ts).toLocaleDateString()})`}
                    aria-label={`Inspect config change ${cc.label || ''}`}
                    className={cn(
                      "pointer-events-auto absolute top-0 -translate-x-1/2 w-3.5 h-3.5 rotate-45 rounded-[2px] border transition-transform cursor-pointer focus-visible:ring-2 focus-visible:ring-accent touch-manipulation",
                      isSelected
                        ? "bg-amber border-amber scale-110 shadow-md"
                        : "bg-background/95 border-amber/85 hover:bg-amber/30 hover:scale-110"
                    )}
                    style={{ left: `${cc.x}%` }}
                  />
                );
              })}
            </div>
          )}

          {/* Crisp Non-Distorted Branch Point Anchor Diamond */}
          {forkMarker && showPnl && (
            <div className="absolute inset-0 pointer-events-none z-20">
              <div
                data-testid="perf-whatif-fork-marker"
                title={`Branch point: ${forkMarker.label}`}
                className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rotate-45 rounded-[2px] bg-accent border border-background shadow-md"
                style={{
                  left: `${forkMarker.x}%`,
                  top: `${forkMarker.yPnl}%`,
                }}
              />
            </div>
          )}

          {/* Perfectly Circular Crosshair Target Markers */}
          {activePoint && (
            <div className="absolute inset-0 pointer-events-none">
              {showPnl && (
                <div
                  className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border border-surface shadow-md transition-all duration-75 flex items-center justify-center"
                  style={{
                    left: `${activePoint.x}%`,
                    top: `${activePoint.yPnl}%`,
                    backgroundColor: activePoint.cumPnl >= 0 ? 'var(--color-green)' : 'var(--color-red)'
                  }}
                >
                  <div
                    className="w-5 h-5 -ml-1 -mt-1 rounded-full border animate-ping"
                    style={{ borderColor: activePoint.cumPnl >= 0 ? 'var(--color-green)' : 'var(--color-red)' }}
                  />
                </div>
              )}
              {showHitRate && (
                <div
                  className="absolute w-2.5 h-2.5 -ml-1.25 -mt-1.25 rounded-full bg-accent border border-surface shadow-md transition-all duration-75"
                  style={{
                    left: `${activePoint.x}%`,
                    top: `${activePoint.yHr}%`
                  }}
                />
              )}
              {effectiveShowAvgR && hasRData && (
                <div
                  className="absolute w-2.5 h-2.5 -ml-1.25 -mt-1.25 rounded-full bg-accent border border-surface shadow-md transition-all duration-75"
                  style={{
                    left: `${activePoint.x}%`,
                    top: `${activePoint.yAvgR}%`
                  }}
                />
              )}
              {showPnl && activeWhatIfPoint && Number.isFinite(activeWhatIfPoint.yPnl) && (
                <div
                  className="absolute w-2.5 h-2.5 -ml-1.25 -mt-1.25 rounded-full border border-surface shadow-md transition-all duration-75"
                  style={{
                    left: `${activePoint.x}%`,
                    top: `${activeWhatIfPoint.yPnl}%`,
                    backgroundColor: focusedTimelineColor,
                  }}
                />
              )}
            </div>
          )}

          {/* Rich Floating Tooltip */}
          {hoverData && !isPanningPlot && (
            <div
              className="absolute top-2 z-30 bg-surface/95 border border-border/80 backdrop-blur-md p-2 rounded-xl shadow-2xl flex flex-col gap-1 text-[10px] font-mono pointer-events-none transition-all duration-75 max-w-[230px]"
              style={{
                left: hoverData.x > 58 ? 'auto' : `${Math.max(2, hoverData.x + 2)}%`,
                right: hoverData.x > 58 ? `${Math.max(2, 100 - hoverData.x + 2)}%` : 'auto'
              }}
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/30 pb-1 font-bold">
                <span className="text-text truncate">
                  {hoverData.isBucket ? `Bucket (${hoverData.bucketTradeCount} Trades)` : <>Trade #{hoverData.tradeIndex}</>}
                </span>
                <span className="text-accent shrink-0">{hoverData.symbol} ({hoverData.direction})</span>
              </div>
              <div className="grid grid-cols-2 gap-x-2.5 gap-y-0.5 pt-0.5">
                {hoverData.isBucket ? (
                  <>
                    <div>
                      <span className="text-dim text-[8.5px]">W/L: </span>
                      <span className="text-text font-bold">{hoverData.bucketWins}W/{hoverData.bucketLosses}L</span>
                    </div>
                    <div>
                      <span className="text-dim text-[8.5px]">P&L: </span>
                      <span className={cn("font-bold", pnlClass(hoverData.pnl))}>{fmtUSD(hoverData.pnl)}</span>
                    </div>
                    {hoverData.r !== null && (
                      <div className="col-span-2">
                        <span className="text-dim text-[8.5px]">Bucket Avg R: </span>
                        <span className={cn("font-bold", hoverData.r >= 0 ? "text-green" : "text-red")}>{fmtR(hoverData.r, 2)}</span>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div>
                      <span className="text-dim text-[8.5px]">Entry: </span>
                      <span className="text-text font-bold">${hoverData.entryPrice ? hoverData.entryPrice.toLocaleString() : '---'}</span>
                    </div>
                    <div>
                      <span className="text-dim text-[8.5px]">Exit: </span>
                      <span className="text-text font-bold">${hoverData.exitPrice ? hoverData.exitPrice.toLocaleString() : '---'}</span>
                    </div>
                    <div>
                      <span className="text-dim text-[8.5px]">P&L: </span>
                      <span className={cn("font-bold", pnlClass(hoverData.pnl))}>{fmtUSD(hoverData.pnl)}</span>
                    </div>
                    <div>
                      <span className="text-dim text-[8.5px]">{hoverData.r !== null ? 'R-Mult: ' : 'Dur: '}</span>
                      {hoverData.r !== null ? (
                        <span className={cn("font-bold", hoverData.r >= 0 ? "text-green" : "text-red")}>{fmtR(hoverData.r, 2)}</span>
                      ) : (
                        <span className="text-text font-bold">{hoverData.durationMs ? formatDuration(hoverData.durationMs) : '---'}</span>
                      )}
                    </div>
                  </>
                )}
              </div>
              <div className="border-t border-border/20 pt-1 text-[8.5px] text-dim flex items-center justify-between gap-2">
                <span>
                  {hoverData.rCount > 0 ? (
                    <>Avg R: <span className="font-bold text-accent">{fmtR(hoverData.avgR, 2)}</span></>
                  ) : (
                    <>Streak:{' '}
                      <span className={cn("font-bold", hoverData.streakSigned > 0 ? "text-green" : hoverData.streakSigned < 0 ? "text-red" : "text-text")}>
                        {fmtSignedStreakLabel(hoverData.streakSigned)}
                      </span>
                    </>
                  )}
                </span>
                <span>Cum: <span className={cn("font-bold", pnlClass(hoverData.cumPnl))}>{fmtUSD(hoverData.cumPnl)}</span></span>
              </div>
              {activeWhatIfPoint && (
                <div
                  className="border-t border-purple/30 pt-1 text-[8.5px] flex items-center justify-between gap-2"
                  style={{ color: focusedTimelineColor }}
                >
                  <span className="truncate">
                    {focusedTimelineKind === 'filter'
                      ? (activeWhatIfPoint.chunkKept === 0
                          ? `${focusedTimelineLabel}: Skipped`
                          : `${focusedTimelineLabel} (${activeWhatIfPoint.chunkKept} kept${activeWhatIfPoint.chunkDropped > 0 ? `, -${activeWhatIfPoint.chunkDropped}` : ''})`)
                      : `${focusedTimelineLabel} (${activeWhatIfPoint.tradeCount || 0} trades)`}
                  </span>
                  <span className="font-bold shrink-0">
                    {fmtUSD(activeWhatIfPoint.cumPnl)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Ultra-Thin Right Y-Axis Gutter (Outside plot, separated by gap) */}
        {hasRightAxis && (
          <div
            data-testid="perf-y-axis-right"
            className="shrink-0 w-[30px] sm:w-[34px] pl-1.5 border-l border-border/25 flex flex-col justify-between text-left text-[8.5px] font-mono tabular-nums text-accent/90 leading-none pointer-events-none select-none py-0.5"
          >
            {showHitRate ? (
              <>
                <span>{Math.round(hrMax)}%</span>
                <span>{Math.round((hrMax + hrMin) / 2)}%</span>
                <span>{Math.round(hrMin)}%</span>
              </>
            ) : (effectiveShowAvgR && hasRData && !showPf && !showSharpe && !showSortino) ? (
              <>
                <span className="text-accent">{fmtR(avgRMax, 1)}</span>
                <span className="text-accent">{fmtR((avgRMax + avgRMin) / 2, 1)}</span>
                <span className="text-accent">{fmtR(avgRMin, 1)}</span>
              </>
            ) : (
              <>
                <span>{maxRatio.toFixed(1)}R</span>
                <span>{(maxRatio / 2).toFixed(1)}R</span>
                <span>0.0R</span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Ultra-Thin Separated X-Axis Labels (aligned strictly to center plot width) */}
      {adaptiveTicks.length > 0 && (
        <div className="flex items-start gap-2 sm:gap-2.5 px-1.5 sm:px-2 shrink-0">
          <div className="shrink-0 w-[38px] sm:w-[44px]" aria-hidden="true" />
          <div className="relative flex-1 min-w-0 min-h-[22px] pt-1 border-t border-border/20 font-mono text-[8px] text-dim/85 select-none overflow-visible">
            {adaptiveTicks.map((tick, idx) => {
              const hasTime = !!tick.secondaryLabel;
              const hasDate = !!tick.primaryLabel;

              return (
                <div
                  key={idx}
                  className="absolute flex flex-col items-center justify-start text-center pointer-events-none"
                  style={{
                    left: `${tick.x}%`,
                    transform: tick.align === 'start' ? 'translateX(0%)' : (tick.align === 'end' ? 'translateX(-100%)' : 'translateX(-50%)')
                  }}
                >
                  {hasTime ? (
                    <span className="font-semibold text-[8px] text-dim/90 leading-tight whitespace-nowrap">
                      {tick.secondaryLabel}
                    </span>
                  ) : (
                    hasDate && (
                      <span className="font-bold text-[8px] text-text/90 leading-none whitespace-nowrap">
                        {tick.primaryLabel}
                      </span>
                    )
                  )}
                  {hasTime && hasDate && (
                    <span className="font-bold text-[7.5px] text-accent leading-none whitespace-nowrap mt-0.5">
                      {tick.primaryLabel}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {hasRightAxis && <div className="shrink-0 w-[28px] sm:w-[32px]" aria-hidden="true" />}
        </div>
      )}

      {/* Touch-Friendly Draggable Range Brush Slider */}
      {sortedRawTrades.length >= 2 && (
        <div className="flex flex-col gap-1 px-0.5 shrink-0">
          <div
            ref={brushRef}
            className="relative h-3.5 bg-surface/40 border border-border/30 rounded-md overflow-hidden cursor-pointer select-none touch-pan-y"
            onClick={handleTrackClick}
          >
            <div className="absolute inset-0 opacity-20 bg-accent/20 pointer-events-none" />

            {/* Selected Zoom Window */}
            <div
              className="absolute top-0 bottom-0 bg-accent/25 border-x-2 border-accent transition-none cursor-grab active:cursor-grabbing touch-pan-y"
              style={{
                left: `${rangeSpan[0]}%`,
                width: `${rangeSpan[1] - rangeSpan[0]}%`
              }}
              onPointerDown={(e) => handleBrushMouseDown(e, 'move')}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              {/* Left Handle */}
              <div
                className="absolute left-0 top-0 bottom-0 w-3.5 bg-accent/80 hover:bg-accent cursor-ew-resize flex items-center justify-center -ml-1.5 z-10 touch-pan-y"
                onPointerDown={(e) => handleBrushMouseDown(e, 'left')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                tabIndex={0}
                role="slider"
                aria-label="Zoom range left boundary handle"
                aria-valuenow={Math.round(rangeSpan[0])}
              >
                <div className="w-0.5 h-2 bg-background rounded-full pointer-events-none" />
              </div>

              {/* Right Handle */}
              <div
                className="absolute right-0 top-0 bottom-0 w-3.5 bg-accent/80 hover:bg-accent cursor-ew-resize flex items-center justify-center -mr-1.5 z-10 touch-pan-y"
                onPointerDown={(e) => handleBrushMouseDown(e, 'right')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                tabIndex={0}
                role="slider"
                aria-label="Zoom range right boundary handle"
                aria-valuenow={Math.round(rangeSpan[1])}
              >
                <div className="w-0.5 h-2 bg-background rounded-full pointer-events-none" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Always-Visible Config Changes Strip */}
      {isFullscreen && projectedConfigChanges.length > 0 && (
        <div
          data-testid="perf-fullscreen-config-bar"
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1 border-t border-border/35 shrink-0"
        >
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-amber shrink-0 pr-1">
            <SlidersHorizontal size={11} />
            Config Changes ({projectedConfigChanges.length})
          </span>
          {projectedConfigChanges.map((cc) => {
            const isSelected = activeConfigDiff?.ts === cc.ts;
            const dateStr = new Date(cc.ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
            return (
              <button
                key={`fs-cc-${cc._id}`}
                type="button"
                onClick={() => setActiveConfigDiff(isSelected ? null : cc)}
                aria-pressed={isSelected}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2 py-1 min-h-[26px] rounded-lg border text-[10px] font-mono tabular-nums transition-colors cursor-pointer shrink-0 max-w-[240px]",
                  isSelected
                    ? "bg-amber/15 border-amber text-text font-semibold"
                    : "bg-surface/60 border-border/50 text-dim hover:text-text hover:border-amber/50"
                )}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-amber shrink-0" />
                <span className="text-amber/90 shrink-0">{dateStr}</span>
                <span className="font-sans truncate">{cc.label || 'Config Updated'}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Lazy-Loaded What-If Simulator Drawer (0 bytes until opened) */}
      {effectiveShowWhatIf && (
        <div className={cn("shrink-0", isFullscreen && "max-h-[38vh] overflow-y-auto")}>
          <Suspense
            fallback={
              <div className="border border-purple/30 bg-surface/40 rounded-xl p-3 flex items-center gap-2 text-xs text-dim">
                <Loader2 size={13} className="animate-spin text-accent" />
                <span>Loading What-If simulator...</span>
              </div>
            }
          >
            <LazyWhatIfOverlayDrawer
              mode={whatIfMode}
              onModeChange={setWhatIfMode}
              filterParams={filterWhatIfParams}
              onFilterParamsChange={setFilterWhatIfParams}
              onResetFilter={() => setFilterWhatIfParams(DEFAULT_FILTER_WHAT_IF)}
              capabilities={whatIfCapabilities}
              baseConfig={strategyConfig}
              strategyLabel={strategyLabel}
              windowRange={windowRange}
              activeSummary={activeWhatIfOverlay?.summary || null}
              activeTimelineDetails={activeWhatIfOverlay}
              forkPoint={forkPoint}
              drawdownForkPoints={drawdownForkPoints}
              pickForkOnChart={pickForkOnChart}
              onTogglePickForkOnChart={() => setPickForkOnChart((v) => !v)}
              onSelectForkPoint={handleSelectForkPoint}
              pinnedTimelines={pinnedTimelines}
              focusedTimelineId={focusedTimelineId}
              onFocusTimeline={handleFocusTimeline}
              onPinCurrentTimeline={handlePinCurrentTimeline}
              onTogglePinnedVisibility={handleTogglePinnedVisibility}
              onRemovePinnedTimeline={handleRemovePinnedTimeline}
              inspectedDiff={inspectedDiff}
              onInspectDiff={setInspectedDiff}
              marketReplayState={marketReplayState}
              onMarketConfigDraftChange={(nextDraft, nextSymbolLimit) =>
                setMarketReplayState((prev) => ({
                  ...prev,
                  configDraft: nextDraft,
                  symbolLimit: nextSymbolLimit ?? prev.symbolLimit,
                }))
              }
              onResetMarketDraft={handleResetMarketDraft}
              onRunMarketReplay={handleRunMarketReplay}
              onCancelMarketReplay={handleCancelMarketReplay}
              onClearMarketReplay={handleClearMarketReplay}
              onApplyPatch={onApplyWhatIfPatch}
              onClose={handleToggleWhatIf}
            />
          </Suspense>
        </div>
      )}

      {/* Config Diff Details Popover (never clipped in fullscreen) */}
      {activeConfigDiff && (
        <div
          data-testid="perf-config-diff-inspector"
          className="bg-surface/95 border border-amber/40 p-2.5 rounded-xl shadow-xl flex flex-col gap-1.5 text-xs font-mono text-left shrink-0 max-h-[160px] overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-2 border-b border-amber/20 pb-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-amber shrink-0" />
              <span className="font-bold uppercase tracking-wider text-amber truncate text-[11px]">
                {activeConfigDiff.label || 'Strategy Config Updated'}
              </span>
              <span className="text-[10px] text-dim/80 shrink-0">
                {activeConfigDiff.ts ? new Date(activeConfigDiff.ts).toLocaleString() : 'Recent Update'}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid="perf-config-diff-whatif"
                onClick={() => handleWhatIfFromConfigMarker(activeConfigDiff)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple/15 hover:bg-purple/25 border border-purple/45 text-text font-sans text-[10px] font-semibold transition-colors cursor-pointer"
                title="Simulate this config change across the full chart window"
              >
                <FlaskConical size={10} />
                What-If
              </button>
              <button
                type="button"
                onClick={() => setActiveConfigDiff(null)}
                className="text-dim hover:text-text p-1 rounded transition-colors cursor-pointer shrink-0"
                aria-label="Close diff details"
              >
                <X size={13} />
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1">
            {(Array.isArray(activeConfigDiff.diffs) ? activeConfigDiff.diffs : [activeConfigDiff.message || 'Parameters synchronized']).map((d, idx) => (
              <div key={idx} className="flex items-center gap-1.5 text-[10.5px] font-semibold text-text bg-background/50 px-2 py-1 rounded border border-border/30 truncate">
                <span className="text-amber shrink-0">•</span>
                <span className="truncate">{d}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  if (isFullscreen) {
    const fullscreenOverlay = (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Strategy Performance Overlay Fullscreen"
        data-testid="perf-fullscreen-overlay"
        className="fixed inset-0 z-[10120] w-screen h-[100dvh] bg-background/98 backdrop-blur-2xl p-2 sm:p-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] flex flex-col gap-2 overflow-hidden select-none"
      >
        <div className="flex items-center justify-between border-b border-border/40 pb-1.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
            <span className="font-bold text-xs sm:text-sm uppercase tracking-wider text-text font-mono truncate">
              Performance Overlay
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIsFullscreen(false)}
            className="w-8 h-8 rounded-lg bg-surface border border-border/50 text-dim hover:text-text hover:bg-surface/80 inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none shrink-0"
            aria-label="Close fullscreen chart view"
          >
            <X size={15} />
          </button>
        </div>
        <div className="flex-1 w-full min-h-0 flex flex-col overflow-hidden">
          {mainChartContent}
        </div>
      </div>
    );
    return typeof document !== 'undefined'
      ? createPortal(fullscreenOverlay, document.body)
      : fullscreenOverlay;
  }

  return mainChartContent;
};

export const HitRateTrend = ({ trades = [], height = 180 }) => {
  const containerRef = useRef(null);
  const [hoverData, setHoverData] = useState(null);

  const { points, viewMin, viewMax, viewRange } = useMemo(() => {
    const rawTrades = Array.isArray(trades) ? trades : [];
    if (rawTrades.length < 2) return { points: [], viewMin: 0, viewMax: 100, viewRange: 100 };

    const count = rawTrades.length;
    const safeTrades = new Array(count);
    for (let i = 0; i < count; i++) {
      const t = rawTrades[i];
      const exitTs = t?.exit_ts_ms !== undefined ? t.exit_ts_ms : (t?.exit_ts || t?.createdAt ? new Date(t.exit_ts || t.createdAt).getTime() : 0);
      safeTrades[i] = { trade: t, exitTs };
    }

    let isSortedAsc = true;
    let isSortedDesc = true;
    for (let i = 1; i < count; i++) {
      const current = safeTrades[i].exitTs;
      const prev = safeTrades[i - 1].exitTs;
      if (current < prev) isSortedAsc = false;
      if (current > prev) isSortedDesc = false;
    }

    if (isSortedDesc) {
      safeTrades.reverse();
    } else if (!isSortedAsc) {
      safeTrades.sort((a, b) => a.exitTs - b.exitTs);
    }

    let totalWins = 0;
    const rollingData = safeTrades.map(({ trade: t }, idx) => {
      const isWin = Number(t?.pnl || 0) > 0;
      if (isWin) totalWins++;
      const currentHitRate = (totalWins / (idx + 1)) * 100;
      return {
        tradeIndex: idx + 1,
        hitRate: currentHitRate,
        pnl: Number(t?.pnl || 0),
        symbol: t?.symbol,
        ts: t?.exit_ts_ms || (t?.exit_ts ? new Date(t.exit_ts).getTime() : 0)
      };
    });

    const values = rollingData.map(d => d.hitRate);
    const min = Math.max(0, Math.min(...values) - 5);
    const max = Math.min(100, Math.max(...values) + 5);
    const range = Math.max(10, max - min);

    const pts = rollingData.map((d, i) => {
      const x = (i / (rollingData.length - 1)) * 100;
      const y = 100 - ((d.hitRate - min) / range) * 100;
      return { x, y, hitRate: d.hitRate, tradeIndex: d.tradeIndex, symbol: d.symbol, pnl: d.pnl, ts: d.ts };
    });

    return { points: pts, viewMin: min, viewMax: max, viewRange: range };
  }, [trades]);

  const pathD = useMemo(() => solveSmoothing(points), [points]);

  const hitRateYAxis = useMemo(
    () => computeLinearYAxisTicks({ min: viewMin, max: viewMax, unit: 'pct', signed: false, targetSteps: 3 }),
    [viewMin, viewMax]
  );

  const hitRateXAxis = useMemo(
    () => buildSeriesXAxisLayout(points, { maxTicks: 5 }),
    [points]
  );

  const handleInteraction = (clientX) => {
    if (!containerRef.current || points.length < 2) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xPct = ((clientX - rect.left) / rect.width) * 100;

    let closest = points[0];
    let minDiff = Math.abs(points[0].x - xPct);

    for (let i = 1; i < points.length; i++) {
      const diff = Math.abs(points[i].x - xPct);
      if (diff < minDiff) {
        minDiff = diff;
        closest = points[i];
      }
    }
    setHoverData(closest);
  };

  if (!trades || trades.length < 2) {
    return (
      <div style={{ height: `${height}px` }} className="flex flex-col items-center justify-center bg-surface/20 border border-border/40 rounded-2xl border-dashed">
        <span className="text-[10px] text-dim font-bold uppercase tracking-widest">Insufficient Trade Data for Hit Rate Trend</span>
      </div>
    );
  }

  const latestPoint = hoverData || points[points.length - 1];
  const plotHeight = Math.max(110, height - 36);
  const baseline50Y = 100 - ((50 - viewMin) / viewRange) * 100;
  const show50Line = baseline50Y >= 0 && baseline50Y <= 100;

  return (
    <div
      className="flex flex-col min-w-0 w-full select-none"
      role="region"
      aria-label={`Hit Rate Trend chart, latest value ${Number(latestPoint?.hitRate || 0).toFixed(1)}%.`}
    >
      {/* Compact Top Readout Strip (zero overlap with plot) */}
      <div className="flex items-center justify-between gap-2 mb-1.5 text-xs font-mono tabular-nums min-h-[22px]">
        <div className="flex items-center gap-2 min-w-0 truncate">
          <span className="text-dim text-[10px] uppercase tracking-wider font-sans font-bold">
            {hoverData ? `Trade #${hoverData.tradeIndex}` : 'Overall Hit Rate'}
          </span>
          <span className="font-bold text-accent">
            {Number(latestPoint?.hitRate || 0).toFixed(1)}%
          </span>
          {hoverData && (
            <span className={cn("text-[10px] font-mono", hoverData.pnl >= 0 ? "text-green" : "text-red")}>
              ({hoverData.symbol} {fmtUSD(hoverData.pnl)})
            </span>
          )}
        </div>
        <span className="text-[9.5px] font-mono text-dim/75 shrink-0">50% Baseline</span>
      </div>

      <div className="flex items-stretch gap-1.5 sm:gap-2 min-w-0">
        {/* Left Y-Axis (%) */}
        <div
          data-testid="hitrate-y-axis"
          aria-hidden="true"
          className="relative w-[36px] sm:w-[42px] shrink-0 font-mono tabular-nums text-[9.5px] sm:text-[10px] leading-none"
          style={{ height: `${plotHeight}px` }}
        >
          {hitRateYAxis.ticks.map((tick, tIdx) => (
            <span
              key={`hr-y-${tick.value}-${tIdx}`}
              style={{ top: `${tick.pctFromTop}%` }}
              className={cn(
                'absolute right-0 whitespace-nowrap text-right pr-0.5',
                tick.pctFromTop <= 6
                  ? 'translate-y-0'
                  : tick.pctFromTop >= 94
                    ? '-translate-y-full'
                    : '-translate-y-1/2',
                Math.abs(tick.value - 50) < 1e-6 ? 'text-text/90 font-semibold' : 'text-dim/85 font-medium',
              )}
            >
              {tick.label}
            </span>
          ))}
        </div>

        <div
          ref={containerRef}
          className="relative flex-1 min-w-0 overflow-hidden cursor-crosshair touch-pan-y"
          style={{ height: `${plotHeight}px` }}
          onMouseMove={(e) => handleInteraction(e.clientX)}
          onTouchMove={(e) => e.touches[0] && handleInteraction(e.touches[0].clientX)}
          onMouseLeave={() => setHoverData(null)}
        >
          <svg className="w-full h-full overflow-visible block" viewBox="0 0 100 100" preserveAspectRatio="none">
            {hitRateYAxis.ticks.map((tick, tIdx) => {
              const isMid = Math.abs(tick.value - 50) < 1e-6;
              return (
                <line
                  key={`hr-grid-${tick.value}-${tIdx}`}
                  x1="0"
                  y1={tick.pctFromTop}
                  x2="100"
                  y2={tick.pctFromTop}
                  stroke="currentColor"
                  className={isMid ? 'text-border/75' : 'text-border/30'}
                  strokeWidth={isMid ? '0.9' : '0.7'}
                  strokeDasharray={isMid ? '3,2' : '2.5,2.5'}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}

            {show50Line && !hitRateYAxis.ticks.some((t) => Math.abs(t.value - 50) < 1e-6) && (
              <line
                x1="0"
                y1={baseline50Y}
                x2="100"
                y2={baseline50Y}
                stroke="var(--color-border)"
                strokeWidth="0.9"
                strokeDasharray="3,2"
                vectorEffect="non-scaling-stroke"
              />
            )}

            <path
              d={pathD}
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth="0.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {latestPoint && (
              <g>
                <line x1={latestPoint.x} y1="0" x2={latestPoint.x} y2="100" stroke="var(--color-accent)" strokeWidth="0.4" strokeDasharray="1,2" />
                <circle cx={latestPoint.x} cy={latestPoint.y} r="2.5" fill="var(--color-accent)" className="animate-pulse" vectorEffect="non-scaling-stroke" />
              </g>
            )}
          </svg>
        </div>
      </div>

      {/* Two-Tier Grouped X-Axis for HitRateTrend */}
      {hitRateXAxis.ticks.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-0.5 min-w-0" data-testid="hitrate-x-axis">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="w-[36px] sm:w-[42px] shrink-0 text-right pr-0.5 font-mono text-[9.5px] font-semibold text-dim/75 tracking-tight">
              {hitRateXAxis.axisUnit}
            </span>
            <div className="relative flex-1 min-w-0 h-[15px] font-mono tabular-nums text-[9.5px] sm:text-[10px] text-dim font-medium leading-none">
              {hitRateXAxis.ticks.map((tick) => (
                <span
                  key={tick.key}
                  style={{ left: `${tick.xPct}%` }}
                  className={cn(
                    'absolute top-0.5 whitespace-nowrap',
                    tick.align === 'start'
                      ? 'translate-x-0'
                      : tick.align === 'end'
                        ? '-translate-x-full'
                        : '-translate-x-1/2',
                  )}
                >
                  {tick.label}
                </span>
              ))}
            </div>
          </div>

          {hitRateXAxis.groups.length > 0 && (
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0" data-testid="hitrate-x-axis-groups">
              <span className="w-[36px] sm:w-[42px] shrink-0" aria-hidden="true" />
              <div className="relative flex-1 min-w-0 h-[17px]">
                {hitRateXAxis.groups.map((grp, gIdx) => (
                  <div
                    key={grp.key}
                    style={{ left: `${grp.startPct}%`, width: `${grp.widthPct}%` }}
                    className={cn(
                      'absolute top-0 bottom-0 border-t border-border/40 pt-0.5 px-0.5 flex items-center justify-center overflow-hidden',
                      gIdx > 0 && 'border-l border-border/45',
                    )}
                  >
                    <span className="font-mono text-[9.5px] font-medium text-dim/80 tracking-tight leading-tight truncate">
                      {grp.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const TODPerformance = ({ data = [] }) => {
  const [hoverData, setHoverData] = useState(null);
  const [hoverHour, setHoverHour] = useState(null);
  const [metricMode, setMetricMode] = useState('pnl'); // 'pnl' | 'avgR'
  const containerRef = useRef(null);

  // BOLT OPTIMIZATION: Single-pass loop-fused data aggregation for TODPerformance
  // Consolidates filtering, max metric lookup, and average positive/negative calculations
  // into a single traversal, eliminating intermediate array allocations (.filter(), .map()).
  const { validData, avgPos, avgNeg, hasRData, effectiveMode, yScale } = useMemo(() => {
    const safeData = Array.isArray(data) ? data : [];
    const valid = [];
    let anyR = false;

    const len = safeData.length;
    for (let i = 0; i < len; i++) {
      const d = safeData[i];
      if (d && typeof d.pnl === 'number' && !isNaN(d.pnl)) {
        valid.push(d);
        if (!anyR && typeof d.avgR === 'number' && Number.isFinite(d.avgR) && (d.rCount > 0 || d.totalR !== 0 || d.avgR !== 0)) {
          anyR = true;
        }
      }
    }

    const mode = metricMode === 'avgR' && anyR ? 'avgR' : 'pnl';
    const values = new Array(valid.length);
    let posSum = 0;
    let posCount = 0;
    let negSum = 0;
    let negCount = 0;

    for (let i = 0; i < valid.length; i++) {
      const d = valid[i];
      const val = mode === 'avgR' ? Number(d.avgR || 0) : d.pnl;
      values[i] = val;
      if (val > 0) {
        posSum += val;
        posCount++;
      } else if (val < 0) {
        negSum += Math.abs(val);
        negCount++;
      }
    }

    return {
      validData: valid,
      avgPos: posCount > 0 ? posSum / posCount : 0,
      avgNeg: negCount > 0 ? negSum / negCount : 0,
      hasRData: anyR,
      effectiveMode: mode,
      yScale: computeDivergingYAxisScale(values, { unit: mode === 'avgR' ? 'r' : 'usd' }),
    };
  }, [data, metricMode]);

  if (!data || data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[140px] md:h-[120px] bg-surface/20 border border-border/40 rounded-2xl border-dashed">
        <span className="text-[10px] text-dim font-bold uppercase tracking-widest">No Hourly Data</span>
      </div>
    );
  }

  const fmtMetric = (v) => (effectiveMode === 'avgR' ? fmtR(v, 2) : fmtUSD(v));
  const valToPctFromTop = (v) => Math.min(100, Math.max(0, ((yScale.max - v) / yScale.span) * 100));
  const avgPosTopPct = avgPos > 0 ? valToPctFromTop(avgPos) : null;
  const avgNegTopPct = avgNeg > 0 ? valToPctFromTop(-avgNeg) : null;

  const handleInteraction = (clientX) => {
    if (!containerRef.current || !validData.length) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xPct = Math.min(0.9999, Math.max(0, (clientX - rect.left) / rect.width));
    const hourIndex = Math.min(Math.floor(xPct * validData.length), validData.length - 1);
    const item = validData[hourIndex];

    const val = effectiveMode === 'avgR' ? Number(item.avgR || 0) : item.pnl;
    const yPct = val === 0 ? yScale.zeroPctFromTop : valToPctFromTop(val);

    setHoverHour(item);
    setHoverData({ x: (hourIndex + 0.5) * (100 / validData.length), y: yPct });
  };

  const currentHourStats = hoverHour || validData.find(h => h.hour === new Date().getHours()) || validData[0] || { pnl: 0, hour: 0, winRate: 0, wins: 0, total: 0, avgR: 0, rCount: 0 };
  const activeHourVal = effectiveMode === 'avgR' ? Number(currentHourStats?.avgR || 0) : Number(currentHourStats?.pnl || 0);
  const hourHasR = typeof currentHourStats?.avgR === 'number' && Number.isFinite(currentHourStats.avgR) && (currentHourStats.rCount > 0 || currentHourStats.totalR !== 0);
  const is24HourGrid = validData.length === 24;

  return (
    <div className="flex flex-col gap-4" role="region" aria-label="Time of day performance histogram">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-4 min-h-[68px] sm:min-h-[60px]">
        <div className="flex flex-col gap-0.5 font-mono tabular-nums">
          <span className="text-[10px] font-sans text-dim font-bold uppercase tracking-widest">
            Time-of-Day Performance ({effectiveMode === 'avgR' ? 'Avg R' : 'Local'})
          </span>
          <div className="flex items-baseline gap-2.5 sm:gap-3 flex-wrap">
            <span className={cn("text-2xl font-bold tracking-tighter", activeHourVal >= 0 ? "text-green" : "text-red")}>
              {fmtMetric(activeHourVal)}
            </span>
            <span className="text-[11px] text-dim font-bold uppercase">{String(currentHourStats?.hour || 0).padStart(2, '0')}:00</span>
            {hourHasR && (
              <span className="text-[11px] text-dim font-semibold">
                {effectiveMode === 'avgR'
                  ? fmtUSD(currentHourStats?.pnl || 0)
                  : <>Avg <span className={cn((currentHourStats.avgR || 0) >= 0 ? "text-green/90" : "text-red/90")}>{fmtR(currentHourStats.avgR, 2)}</span></>}
              </span>
            )}
          </div>
          <div className="min-h-[16px] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-dim">
            {currentHourStats && (
              <span className="uppercase">
                {Number(currentHourStats.winRate || 0).toFixed(0)}% Win Rate · {currentHourStats.wins || 0}/{currentHourStats.total || 0} Trades
              </span>
            )}
            {avgPos > 0 && (
              <span className="text-green/85 whitespace-nowrap">
                Avg+ {fmtMetric(avgPos)}
              </span>
            )}
            {avgNeg > 0 && (
              <span className="text-red/85 whitespace-nowrap">
                Avg- {fmtMetric(-avgNeg)}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-row sm:flex-col items-center sm:items-end gap-3 sm:gap-1.5 pt-0.5">
          {hasRData && (
            <div className="inline-flex items-center bg-surface/60 border border-border/40 rounded-lg p-0.5 text-[10px] font-mono">
              <button
                type="button"
                data-testid="tod-mode-pnl"
                aria-pressed={effectiveMode === 'pnl'}
                onClick={() => setMetricMode('pnl')}
                className={cn(
                  "px-1.5 py-0.5 rounded font-bold transition-colors cursor-pointer",
                  effectiveMode === 'pnl' ? "bg-accent/20 text-accent" : "text-dim hover:text-text"
                )}
              >
                $
              </button>
              <button
                type="button"
                data-testid="tod-mode-avgr"
                aria-pressed={effectiveMode === 'avgR'}
                onClick={() => setMetricMode('avgR')}
                className={cn(
                  "px-1.5 py-0.5 rounded font-bold transition-colors cursor-pointer",
                  effectiveMode === 'avgR' ? "bg-accent/20 text-accent" : "text-dim hover:text-text"
                )}
              >
                Avg R
              </button>
            </div>
          )}
          <div className="flex items-center gap-3 sm:flex-col sm:items-end sm:gap-1 text-[9.5px] text-dim font-semibold">
            <span className="text-green/90">Profit ↑</span>
            <span className="text-red/90">Loss ↓</span>
          </div>
        </div>
      </div>

      {/* Main Plot: Left Y-Axis Rail + Linear Diverging Hourly Bars */}
      <div className="flex flex-col min-w-0">
        <div className="flex items-stretch gap-1.5 sm:gap-2 min-w-0">
          <div
            data-testid="tod-y-axis"
            aria-hidden="true"
            className="relative w-[48px] sm:w-[54px] shrink-0 h-[142px] md:h-[132px] font-mono tabular-nums text-[9.5px] sm:text-[10px] leading-none"
          >
            {yScale.ticks.map((tick, tIdx) => (
              <span
                key={`tod-y-${tick.value}-${tIdx}`}
                style={{ top: `${tick.pctFromTop}%` }}
                className={cn(
                  'absolute right-0 -translate-y-1/2 whitespace-nowrap text-right pr-0.5',
                  tick.isZero
                    ? 'text-text/90 font-semibold'
                    : yScale.isAllZero
                      ? 'text-dim/55 font-normal'
                      : 'text-dim/85 font-medium',
                )}
              >
                {tick.label}
              </span>
            ))}
          </div>

          <div
            ref={containerRef}
            onMouseMove={(e) => handleInteraction(e.clientX)}
            onMouseLeave={() => { setHoverHour(null); setHoverData(null); }}
            onTouchStart={(e) => e.touches?.[0] && handleInteraction(e.touches[0].clientX)}
            onTouchMove={(e) => e.touches?.[0] && handleInteraction(e.touches[0].clientX)}
            onTouchEnd={() => { setHoverHour(null); setHoverData(null); }}
            className="relative flex-1 min-w-0 h-[142px] md:h-[132px] cursor-crosshair select-none touch-pan-y"
          >
            {/* Horizontal Y-Axis Gridlines + Crisp $0 / 0R Baseline */}
            <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
              {yScale.ticks.map((tick, tIdx) => (
                <div
                  key={`tod-grid-${tick.value}-${tIdx}`}
                  style={{ top: `${tick.pctFromTop}%` }}
                  className={cn(
                    'absolute inset-x-0 border-t',
                    tick.isZero ? 'border-border/85 z-10' : 'border-dashed border-border/35',
                  )}
                />
              ))}
              {avgPosTopPct !== null && (
                <div
                  style={{ top: `${avgPosTopPct}%` }}
                  className="absolute inset-x-0 border-t border-dashed border-green/35 z-10"
                />
              )}
              {avgNegTopPct !== null && (
                <div
                  style={{ top: `${avgNegTopPct}%` }}
                  className="absolute inset-x-0 border-t border-dashed border-red/35 z-10"
                />
              )}
            </div>

            {/* Hover Crosshair SVG */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none z-20" viewBox="0 0 100 100" preserveAspectRatio="none">
              {hoverData && (
                <g>
                  <line
                    x1={hoverData.x} y1="0" x2={hoverData.x} y2="100"
                    stroke="var(--color-accent)" strokeWidth="0.5" strokeDasharray="1,2" className="opacity-65"
                  />
                  <circle
                    cx={hoverData.x}
                    cy={hoverData.y}
                    r="3"
                    fill="var(--color-accent)"
                    className="animate-pulse"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              )}
            </svg>

            {/* 24 Hourly Diverging Bars */}
            <div className="absolute inset-0 flex items-stretch gap-px sm:gap-0.5 z-10">
              {validData.map((h, idx) => {
                const val = effectiveMode === 'avgR' ? Number(h.avgR || 0) : h.pnl;
                const isFlat = Math.abs(val) < 1e-9;
                const isPos = val > 0;
                const isActive = hoverHour?.hour === h.hour;
                const isSessionStart = is24HourGrid && idx > 0 && idx % 6 === 0;
                const maxAllowedPct = isPos ? yScale.zeroPctFromTop : (100 - yScale.zeroPctFromTop);
                const rawBarPct = yScale.span > 0 ? (Math.abs(val) / yScale.span) * 100 : 0;
                const barHeightPct = isFlat ? 0 : Math.min(maxAllowedPct, Math.max(3, rawBarPct));

                return (
                  <div
                    key={h.hour}
                    className={cn(
                      'flex-1 relative flex justify-center transition-colors duration-150',
                      isSessionStart && 'border-l border-border/25',
                      isActive && 'bg-surface-elevated/45',
                    )}
                  >
                    {isFlat ? (
                      <div
                        style={{ top: `${yScale.zeroPctFromTop}%` }}
                        className={cn(
                          'absolute -translate-y-1/2 w-[55%] h-[2px] rounded-full',
                          isActive ? 'bg-accent/85' : 'bg-border/65',
                        )}
                      />
                    ) : isPos ? (
                      <div
                        role="img"
                        aria-label={`${h.hour}:00, positive performance, ${fmtMetric(val)}, ${Number(h.winRate || 0).toFixed(0)}% win rate`}
                        style={{
                          bottom: `${100 - yScale.zeroPctFromTop}%`,
                          height: `${barHeightPct}%`,
                        }}
                        className={cn(
                          'absolute w-[78%] rounded-t-[3px] rounded-b-[1px] bg-gradient-to-t from-accent/75 to-green transition-opacity duration-150',
                          isActive ? 'opacity-100 ring-1 ring-green/50' : 'opacity-80',
                        )}
                      />
                    ) : (
                      <div
                        role="img"
                        aria-label={`${h.hour}:00, negative performance, ${fmtMetric(val)}, ${Number(h.winRate || 0).toFixed(0)}% win rate`}
                        style={{
                          top: `${yScale.zeroPctFromTop}%`,
                          height: `${barHeightPct}%`,
                        }}
                        className={cn(
                          'absolute w-[78%] rounded-b-[3px] rounded-t-[1px] bg-gradient-to-b from-red/75 to-red transition-opacity duration-150',
                          isActive ? 'opacity-100 ring-1 ring-red/50' : 'opacity-80',
                        )}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Two-Tier Grouped X-Axis: Hr + Clean 3h/6h Ticks + Day-Part Group Spans */}
        <div className="mt-1.5 flex flex-col gap-0.5 min-w-0" data-testid="tod-x-axis">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="w-[48px] sm:w-[54px] shrink-0 text-right pr-0.5 font-mono text-[9.5px] font-semibold text-dim/75 tracking-tight">
              Hr
            </span>
            <div className="flex flex-1 min-w-0 gap-px sm:gap-0.5">
              {validData.map((h, idx) => {
                const isActive = hoverHour?.hour === h.hour;
                const showDesktopTick = !is24HourGrid || h.hour % 3 === 0;
                const showMobileTick = !is24HourGrid || h.hour % 6 === 0;
                const isSessionStart = is24HourGrid && idx > 0 && idx % 6 === 0;
                return (
                  <div
                    key={`tod-x-${h.hour}`}
                    className={cn(
                      'flex-1 min-w-0 flex items-center justify-center font-mono tabular-nums text-[9.5px] leading-none py-0.5',
                      isSessionStart && 'border-l border-border/25',
                      isActive ? 'text-text font-bold' : 'text-dim font-medium',
                    )}
                  >
                    {isActive ? (
                      <span className="whitespace-nowrap">{h.hour}</span>
                    ) : (
                      <>
                        <span className="hidden sm:inline whitespace-nowrap">
                          {showDesktopTick ? h.hour : <span className="text-dim/35" aria-hidden="true">·</span>}
                        </span>
                        <span className="inline sm:hidden whitespace-nowrap">
                          {showMobileTick ? h.hour : ''}
                        </span>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {is24HourGrid && (
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0" data-testid="tod-x-axis-groups">
              <span className="w-[48px] sm:w-[54px] shrink-0" aria-hidden="true" />
              <div className="grid grid-cols-4 flex-1 min-w-0">
                {TOD_HOUR_GROUPS.map((grp, gIdx) => (
                  <div
                    key={grp.key}
                    className={cn(
                      'border-t border-border/40 pt-0.5 px-0.5 flex items-center justify-center min-w-0',
                      gIdx > 0 && 'border-l border-border/45',
                    )}
                  >
                    <span className="hidden sm:inline font-mono text-[9.5px] font-medium text-dim/80 tracking-tight leading-tight truncate">
                      {grp.label}
                    </span>
                    <span className="inline sm:hidden font-mono text-[9px] font-medium text-dim/80 tracking-tight leading-tight truncate">
                      {grp.shortLabel}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
